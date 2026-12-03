//! Glue between the page and the outside: the Tauri command, the 150 ms search debounce, the Ctrl+F shortcut,
//! and `window.__rd`, the handle the measurement scenario drives (it is not part of the screen).

use std::cell::Cell;

use cash_core::Snapshot;
use js_sys::{Object, Promise, Reflect, Uint8Array};
use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{future_to_promise, spawn_local, JsFuture};
use web_sys::{HtmlInputElement, KeyboardEvent};

use crate::Cash;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = ["__TAURI__", "core"], catch)]
    async fn invoke(cmd: &str, args: JsValue) -> Result<JsValue, JsValue>;
}

pub fn now() -> f64 {
    web_sys::window().and_then(|w| w.performance()).map(|p| p.now()).unwrap_or(0.0)
}

/// js/utils.js `debounceCall(fn, ms = 150)`.
const DEBOUNCE_MS: i32 = 150;

thread_local! {
    static TIMER: Cell<Option<i32>> = const { Cell::new(None) };
}

fn clear_timer() {
    if let Some(id) = TIMER.take() {
        if let Some(w) = web_sys::window() {
            w.clear_timeout_with_handle(id);
        }
    }
}

/// `oninput="debounceCall(filterCash)"`.
pub fn debounce_apply(cash: Cash) {
    clear_timer();
    let cb = Closure::once_into_js(move || {
        TIMER.set(None);
        cash.apply();
    });
    let id = web_sys::window()
        .expect("window")
        .set_timeout_with_callback_and_timeout_and_arguments_0(cb.unchecked_ref(), DEBOUNCE_MS)
        .expect("setTimeout");
    TIMER.set(Some(id));
}

/// Resolves after the next frame has been produced (two animation frames).
async fn next_paint() {
    let p = Promise::new(&mut |resolve, _| {
        let w = web_sys::window().expect("window");
        let w2 = w.clone();
        let second = Closure::once_into_js(move |_t: f64| {
            let _ = resolve.call0(&JsValue::NULL);
        });
        let first = Closure::once_into_js(move |_t: f64| {
            let _ = w2.request_animation_frame(second.unchecked_ref());
        });
        let _ = w.request_animation_frame(first.unchecked_ref());
    });
    let _ = JsFuture::from(p).await;
}

fn set(o: &Object, k: &str, v: f64) {
    let _ = Reflect::set(o, &JsValue::from_str(k), &JsValue::from_f64(v));
}

/// Calls `cash_snapshot` and parses the answer. Returns the timings of each step.
async fn fetch(fill_to: usize) -> Result<(Snapshot, f64, f64, f64, usize), String> {
    let args = Object::new();
    let _ = Reflect::set(&args, &JsValue::from_str("fillTo"), &JsValue::from_f64(fill_to as f64));
    let t0 = now();
    let res = invoke("cash_snapshot", args.into()).await.map_err(|e| format!("{e:?}"))?;
    let t1 = now();
    let bytes = Uint8Array::new(&res).to_vec();
    let t2 = now();
    let snap: Snapshot = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let t3 = now();
    Ok((snap, t1 - t0, t2 - t1, t3 - t2, bytes.len()))
}

/// Loads a snapshot into the screen and reports where the time went (all in ms, `performance.now()` deltas).
async fn reload(cash: Cash, fill_to: usize) -> Result<JsValue, JsValue> {
    let t_start = now();
    let (snap, invoke_ms, copy_ms, parse_ms, bytes) = fetch(fill_to).await.map_err(|e| JsValue::from_str(&e))?;
    let vouchers = snap.vouchers.len();
    let t_load = now();
    cash.load(snap);
    let load_ms = now() - t_load;
    let t_paint = now();
    next_paint().await;
    let paint_ms = now() - t_paint;
    let out = Object::new();
    set(&out, "invoke_ms", invoke_ms);
    set(&out, "copy_ms", copy_ms);
    set(&out, "parse_ms", parse_ms);
    set(&out, "load_ms", load_ms);
    set(&out, "paint_ms", paint_ms);
    set(&out, "total_ms", now() - t_start);
    set(&out, "json_bytes", bytes as f64);
    set(&out, "vouchers", vouchers as f64);
    set(&out, "cash_rows", cash.filtered.get_untracked().ids.len() as f64);
    Ok(out.into())
}

fn dom_rows() -> f64 {
    web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.get_element_by_id("cash-table-body"))
        .map(|tb| tb.children().length() as f64)
        .unwrap_or(0.0)
}

/// Ctrl+F in the JS app (ui-interactions.js L423): focus and select the search box unless a field has focus.
fn install_ctrl_f() {
    let doc = web_sys::window().and_then(|w| w.document()).expect("document");
    let handler = Closure::<dyn FnMut(KeyboardEvent)>::new(move |e: KeyboardEvent| {
        if !((e.ctrl_key() || e.meta_key()) && e.key() == "f") {
            return;
        }
        let active = web_sys::window().and_then(|w| w.document()).and_then(|d| d.active_element());
        if let Some(a) = active {
            if matches!(a.tag_name().as_str(), "INPUT" | "TEXTAREA" | "SELECT") {
                return;
            }
        }
        if let Some(input) = web_sys::window()
            .and_then(|w| w.document())
            .and_then(|d| d.get_element_by_id("cash-search-input"))
            .and_then(|el| el.dyn_into::<HtmlInputElement>().ok())
        {
            e.prevent_default();
            let _ = input.focus();
            input.select();
        }
    });
    let _ = doc.add_event_listener_with_callback("keydown", handler.as_ref().unchecked_ref());
    handler.forget();
}

/// `window.__rd`: reload, filterNow, setPerPage, info. Used by the scenario only.
pub fn install(cash: Cash) {
    install_ctrl_f();
    let rd = Object::new();

    let reload_fn = Closure::<dyn FnMut(JsValue) -> Promise>::new(move |fill: JsValue| {
        let fill_to = fill.as_f64().unwrap_or(0.0) as usize;
        future_to_promise(reload(cash, fill_to))
    });
    let _ = Reflect::set(&rd, &"reload".into(), reload_fn.as_ref());
    reload_fn.forget();

    // What the debounce callback does, without waiting for the timer; resolves with the cost up to the next paint.
    let filter_fn = Closure::<dyn FnMut() -> Promise>::new(move || {
        future_to_promise(async move {
            clear_timer();
            let t0 = now();
            cash.apply();
            let sync_ms = now() - t0;
            next_paint().await;
            let out = Object::new();
            set(&out, "sync_ms", sync_ms);
            set(&out, "total_ms", now() - t0);
            set(&out, "filtered", cash.filtered.get_untracked().ids.len() as f64);
            set(&out, "dom_rows", dom_rows());
            Ok(out.into())
        })
    });
    let _ = Reflect::set(&rd, &"filterNow".into(), filter_fn.as_ref());
    filter_fn.forget();

    // Same as filterNow but returns at once: the caller times to layout itself (no frame clock involved).
    let apply_now_fn = Closure::<dyn FnMut()>::new(move || {
        clear_timer();
        cash.apply();
    });
    let _ = Reflect::set(&rd, &"applyNow".into(), apply_now_fn.as_ref());
    apply_now_fn.forget();

    let per_page_now_fn = Closure::<dyn FnMut(JsValue)>::new(move |n: JsValue| {
        cash.per_page.set((n.as_f64().unwrap_or(50.0) as usize).max(1));
        cash.page.set(1);
    });
    let _ = Reflect::set(&rd, &"setPerPageNow".into(), per_page_now_fn.as_ref());
    per_page_now_fn.forget();

    let per_page_fn = Closure::<dyn FnMut(JsValue) -> Promise>::new(move |n: JsValue| {
        let n = (n.as_f64().unwrap_or(50.0) as usize).max(1);
        future_to_promise(async move {
            let t0 = now();
            cash.per_page.set(n);
            cash.page.set(1);
            next_paint().await;
            let out = Object::new();
            set(&out, "total_ms", now() - t0);
            set(&out, "dom_rows", dom_rows());
            Ok(out.into())
        })
    });
    let _ = Reflect::set(&rd, &"setPerPage".into(), per_page_fn.as_ref());
    per_page_fn.forget();

    let info_fn = Closure::<dyn FnMut() -> JsValue>::new(move || {
        let out = Object::new();
        set(&out, "filtered", cash.filtered.get_untracked().ids.len() as f64);
        set(&out, "page", cash.page.get_untracked() as f64);
        set(&out, "per_page", cash.per_page.get_untracked() as f64);
        set(&out, "dom_rows", dom_rows());
        out.into()
    });
    let _ = Reflect::set(&rd, &"info".into(), info_fn.as_ref());
    info_fn.forget();

    // Filter and sort only, no DOM: average ms of the cached index filter and of the straight port of filterCash.
    let only_fn = Closure::<dyn FnMut(JsValue, JsValue) -> JsValue>::new(move |q: JsValue, n: JsValue| {
        let query = q.as_string().unwrap_or_default();
        let n = (n.as_f64().unwrap_or(10.0) as usize).max(1);
        let out = Object::new();
        if let Some(idx) = cash.index.get_untracked() {
            let f = cash_core::Filter { query, ..Default::default() };
            let mut rows = 0;
            let t = now();
            for _ in 0..n {
                rows = std::hint::black_box(idx.filter(&f)).len();
            }
            set(&out, "ms", (now() - t) / n as f64);
            let t = now();
            for _ in 0..n {
                std::hint::black_box(cash_core::filter_uncached(&idx.vouchers, &f));
            }
            set(&out, "uncached_ms", (now() - t) / n as f64);
            set(&out, "rows", rows as f64);
        }
        out.into()
    });
    let _ = Reflect::set(&rd, &"filterOnly".into(), only_fn.as_ref());
    only_fn.forget();

    let ids_fn = Closure::<dyn FnMut() -> JsValue>::new(move || {
        // Ids of the filtered list in order, for the parity check against the JS screen.
        let f = cash.filtered.get_untracked();
        let idx = cash.index.get_untracked();
        let arr = js_sys::Array::new();
        if let Some(idx) = idx {
            for &i in &f.ids {
                arr.push(&JsValue::from_str(&idx.vouchers[i as usize].id));
            }
        }
        arr.into()
    });
    let _ = Reflect::set(&rd, &"ids".into(), ids_fn.as_ref());
    ids_fn.forget();

    let _ = Reflect::set(&web_sys::window().expect("window"), &"__rd".into(), &rd);
}

/// First load when the page opens, the same as the JS app loading its state at startup.
pub fn first_load(cash: Cash) {
    spawn_local(async move {
        let t0 = now();
        match reload(cash, 0).await {
            Ok(stats) => {
                let _ = Reflect::set(&stats, &"since_navigation_ms".into(), &JsValue::from_f64(t0));
                if let Some(w) = web_sys::window() {
                    let _ = Reflect::set(&w, &"__rd_first_load".into(), &stats);
                    let rd = Reflect::get(&w, &"__rd".into()).unwrap_or(JsValue::UNDEFINED);
                    let _ = Reflect::set(&rd, &"ready".into(), &JsValue::TRUE);
                }
            }
            Err(e) => {
                if let Some(w) = web_sys::window() {
                    let _ = Reflect::set(&w, &"__rd_error".into(), &e);
                }
            }
        }
    });
}
