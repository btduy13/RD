//! JS bindings for `month-close.js`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;
pub mod utf16;

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

#[allow(dead_code)]
fn run<T>(f: impl FnOnce() -> Result<T, String>) -> napi::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

/// `pickCloseMonth`.
#[napi(js_name = "pickCloseMonth")]
pub fn pick_close_month(st: String, today_iso: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let today_iso = crate::js::from_json(&today_iso)?;
        let out = port::pick_close_month(st, today_iso)?;
        crate::js::to_json(&out)
    })
}

/// `summarizeMonthClose`.
#[napi(js_name = "summarizeMonthClose")]
pub fn summarize_month_close(steps: String) -> napi::Result<String> {
    run(move || {
        let steps = crate::js::from_json(&steps)?;
        let out = port::summarize_month_close(steps)?;
        crate::js::to_json(&out)
    })
}

/// `monthBounds`.
#[napi(js_name = "monthBounds")]
pub fn month_bounds(month: String) -> napi::Result<String> {
    run(move || {
        let month = crate::js::from_json(&month)?;
        let out = port::month_bounds(month)?;
        crate::js::to_json(&out)
    })
}

/// `addMonths`.
#[napi(js_name = "addMonths")]
pub fn add_months(month: String, delta: String) -> napi::Result<String> {
    run(move || {
        let month = crate::js::from_json(&month)?;
        let delta = crate::js::from_json(&delta)?;
        let out = port::add_months(month, delta)?;
        crate::js::to_json(&out)
    })
}

/// `monthLabel`.
#[napi(js_name = "monthLabel")]
pub fn month_label(month: String) -> napi::Result<String> {
    run(move || {
        let month = crate::js::from_json(&month)?;
        let out = port::month_label(month)?;
        crate::js::to_json(&out)
    })
}

/// `isLockedThrough`.
#[napi(js_name = "isLockedThrough")]
pub fn is_locked_through(st: String, month: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let month = crate::js::from_json(&month)?;
        let out = port::is_locked_through(st, month)?;
        crate::js::to_json(&out)
    })
}

/// `provisionStatus`.
#[napi(js_name = "provisionStatus")]
pub fn provision_status(st: String, year: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let year = crate::js::from_json(&year)?;
        let out = port::provision_status(st, year)?;
        crate::js::to_json(&out)
    })
}

// ---- the binary wire ------------------------------------------------------------------------

type WireBuffers = (
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint32Array,
);

thread_local! {
    static WIRE: std::cell::RefCell<Option<WireBuffers>> = const { std::cell::RefCell::new(None) };
    static PENDING: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    static SCRATCH: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Registers the argument, result and argument-length buffers `index.cjs` uses.
#[napi(js_name = "rustAnythingWireInit")]
pub fn rust_anything_wire_init(
    input: napi::bindgen_prelude::Uint8Array,
    output: napi::bindgen_prelude::Uint8Array,
    len: napi::bindgen_prelude::Uint32Array,
) {
    WIRE.with(|w| *w.borrow_mut() = Some((input, output, len)));
}

/// Copies a result that did not fit into the (now larger) result buffer.
#[napi(js_name = "rustAnythingWireFlush")]
pub fn rust_anything_wire_flush() -> f64 {
    let bytes = PENDING.with(|p| std::mem::take(&mut *p.borrow_mut()));
    WIRE.with(|w| {
        let mut w = w.borrow_mut();
        let Some((_, output, _)) = w.as_mut() else {
            return -1.0;
        };
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = bytes.len().min(out.len());
        out[..n].copy_from_slice(&bytes[..n]);
        n as f64
    })
}

/// Reads the argument bytes (`wLen[0]` of them), runs `f`, and writes its result; a negative
/// return is the size of a result that did not fit, kept for `rustAnythingWireFlush`.
fn wire_io(
    f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>,
) -> napi::Result<f64> {
    WIRE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some((input, output, len)) = guard.as_mut() else {
            return Err(napi::Error::from_reason(
                "rust-anything: the wire buffers are not registered",
            ));
        };
        let len = (len.first().copied().unwrap_or(0) as usize).min(input.len());
        let mut w = wire::Writer(SCRATCH.with(|s| std::mem::take(&mut *s.borrow_mut())));
        w.0.clear();
        let result = run(|| f(&mut wire::Reader::new(&input[..len]), &mut w));
        let keep = |w: wire::Writer| SCRATCH.with(|s| *s.borrow_mut() = w.0);
        match result {
            // A result of another shape than the TS type: JS runs the call through JSON.
            Err(e) if e.reason.starts_with(wire::MISMATCH) => {
                keep(w);
                return Ok(f64::NAN);
            }
            Err(e) => {
                keep(w);
                let mut m = wire::Writer::default();
                m.string16(&e.reason);
                // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
                let out = unsafe { output.as_mut() };
                if m.0.len() > out.len() {
                    return Err(e);
                }
                out[..m.0.len()].copy_from_slice(&m.0);
                return Ok(f64::INFINITY);
            }
            Ok(()) => {}
        }
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = w.0.len();
        if n > out.len() {
            PENDING.with(|p| *p.borrow_mut() = w.0);
            return Ok(-(n as f64));
        }
        out[..n].copy_from_slice(&w.0);
        keep(w);
        Ok(n as f64)
    })
}

static S_PICK_CLOSE_MONTH_0: wire::Schema = wire::Schema::Dyn;
static S_PICK_CLOSE_MONTH_1: wire::Schema = wire::Schema::Dyn;
static S_PICK_CLOSE_MONTH_OUT: wire::Schema = wire::Schema::Dyn;

/// `pickCloseMonth` over the binary wire.
#[napi(js_name = "pickCloseMonthWire")]
pub fn pick_close_month_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PICK_CLOSE_MONTH_0)?;
        let today_iso: serde_json::Value = wire::read_value(r, &S_PICK_CLOSE_MONTH_1)?;
        let out = &port::pick_close_month(st, today_iso)?;
        wire::write_value(w, out, &S_PICK_CLOSE_MONTH_OUT)?;
        Ok(())
    })
}

static S_SUMMARIZE_MONTH_CLOSE_0: wire::Schema = wire::Schema::Dyn;
static S_SUMMARIZE_MONTH_CLOSE_OUT: wire::Schema = wire::Schema::Dyn;

/// `summarizeMonthClose` over the binary wire.
#[napi(js_name = "summarizeMonthCloseWire")]
pub fn summarize_month_close_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let steps: serde_json::Value = wire::read_value(r, &S_SUMMARIZE_MONTH_CLOSE_0)?;
        let out = &port::summarize_month_close(steps)?;
        wire::write_value(w, out, &S_SUMMARIZE_MONTH_CLOSE_OUT)?;
        Ok(())
    })
}

static S_MONTH_BOUNDS_0: wire::Schema = wire::Schema::Dyn;
static S_MONTH_BOUNDS_OUT: wire::Schema = wire::Schema::Dyn;

/// `monthBounds` over the binary wire.
#[napi(js_name = "monthBoundsWire")]
pub fn month_bounds_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let month: serde_json::Value = wire::read_value(r, &S_MONTH_BOUNDS_0)?;
        let out = &port::month_bounds(month)?;
        wire::write_value(w, out, &S_MONTH_BOUNDS_OUT)?;
        Ok(())
    })
}

static S_ADD_MONTHS_0: wire::Schema = wire::Schema::Dyn;
static S_ADD_MONTHS_1: wire::Schema = wire::Schema::Dyn;
static S_ADD_MONTHS_OUT: wire::Schema = wire::Schema::Dyn;

/// `addMonths` over the binary wire.
#[napi(js_name = "addMonthsWire")]
pub fn add_months_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let month: serde_json::Value = wire::read_value(r, &S_ADD_MONTHS_0)?;
        let delta: serde_json::Value = wire::read_value(r, &S_ADD_MONTHS_1)?;
        let out = &port::add_months(month, delta)?;
        wire::write_value(w, out, &S_ADD_MONTHS_OUT)?;
        Ok(())
    })
}

static S_MONTH_LABEL_0: wire::Schema = wire::Schema::Dyn;
static S_MONTH_LABEL_OUT: wire::Schema = wire::Schema::Dyn;

/// `monthLabel` over the binary wire.
#[napi(js_name = "monthLabelWire")]
pub fn month_label_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let month: serde_json::Value = wire::read_value(r, &S_MONTH_LABEL_0)?;
        let out = &port::month_label(month)?;
        wire::write_value(w, out, &S_MONTH_LABEL_OUT)?;
        Ok(())
    })
}

static S_IS_LOCKED_THROUGH_0: wire::Schema = wire::Schema::Dyn;
static S_IS_LOCKED_THROUGH_1: wire::Schema = wire::Schema::Dyn;
static S_IS_LOCKED_THROUGH_OUT: wire::Schema = wire::Schema::Dyn;

/// `isLockedThrough` over the binary wire.
#[napi(js_name = "isLockedThroughWire")]
pub fn is_locked_through_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_IS_LOCKED_THROUGH_0)?;
        let month: serde_json::Value = wire::read_value(r, &S_IS_LOCKED_THROUGH_1)?;
        let out = &port::is_locked_through(st, month)?;
        wire::write_value(w, out, &S_IS_LOCKED_THROUGH_OUT)?;
        Ok(())
    })
}

static S_PROVISION_STATUS_0: wire::Schema = wire::Schema::Dyn;
static S_PROVISION_STATUS_1: wire::Schema = wire::Schema::Dyn;
static S_PROVISION_STATUS_OUT: wire::Schema = wire::Schema::Dyn;

/// `provisionStatus` over the binary wire.
#[napi(js_name = "provisionStatusWire")]
pub fn provision_status_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PROVISION_STATUS_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_PROVISION_STATUS_1)?;
        let out = &port::provision_status(st, year)?;
        wire::write_value(w, out, &S_PROVISION_STATUS_OUT)?;
        Ok(())
    })
}
