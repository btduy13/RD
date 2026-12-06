//! JS bindings for `product-case-dedupe.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `normalizeProductId`.
#[napi(js_name = "normalizeProductId")]
pub fn normalize_product_id(id: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let out = port::normalize_product_id(id)?;
        crate::js::to_json(&out)
    })
}

/// `productIdKey`.
#[napi(js_name = "productIdKey")]
pub fn product_id_key(id: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let out = port::product_id_key(id)?;
        crate::js::to_json(&out)
    })
}

/// `findProductIndexById`.
#[napi(js_name = "findProductIndexById")]
pub fn find_product_index_by_id(id: String, products: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let products = crate::js::from_json(&products)?;
        let out = port::find_product_index_by_id(id, products)?;
        crate::js::to_json(&out)
    })
}

/// `findProductById`.
#[napi(js_name = "findProductById")]
pub fn find_product_by_id(id: String, products: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let products = crate::js::from_json(&products)?;
        let out = port::find_product_by_id(id, products)?;
        crate::js::to_json(&out)
    })
}

/// `dedupeProductCatalogOnState`.
#[napi(js_name = "dedupeProductCatalogOnState")]
pub fn dedupe_product_catalog_on_state(state_obj: String, options: String) -> napi::Result<String> {
    run(move || {
        let mut state_obj = crate::js::from_json(&state_obj)?;
        let options = crate::js::from_json(&options)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::dedupe_product_catalog_on_state(&mut state_obj, options) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&state_obj).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `cleanGarbageProducts`.
#[napi(js_name = "cleanGarbageProducts")]
pub fn clean_garbage_products(state_obj: String, options: String) -> napi::Result<String> {
    run(move || {
        let mut state_obj = crate::js::from_json(&state_obj)?;
        let options = crate::js::from_json(&options)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::clean_garbage_products(&mut state_obj, options) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&state_obj).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `findMissingProductRefs`.
#[napi(js_name = "findMissingProductRefs")]
pub fn find_missing_product_refs(state_obj: String, sources: String) -> napi::Result<String> {
    run(move || {
        let state_obj = crate::js::from_json(&state_obj)?;
        let sources = crate::js::from_json(&sources)?;
        let out = port::find_missing_product_refs(state_obj, sources)?;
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

static S_NORMALIZE_PRODUCT_ID_0: wire::Schema = wire::Schema::Dyn;
static S_NORMALIZE_PRODUCT_ID_OUT: wire::Schema = wire::Schema::Dyn;

/// `normalizeProductId` over the binary wire.
#[napi(js_name = "normalizeProductIdWire")]
pub fn normalize_product_id_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_NORMALIZE_PRODUCT_ID_0)?;
        let out = &port::normalize_product_id(id)?;
        wire::write_value(w, out, &S_NORMALIZE_PRODUCT_ID_OUT)?;
        Ok(())
    })
}

static S_PRODUCT_ID_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_PRODUCT_ID_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `productIdKey` over the binary wire.
#[napi(js_name = "productIdKeyWire")]
pub fn product_id_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_PRODUCT_ID_KEY_0)?;
        let out = &port::product_id_key(id)?;
        wire::write_value(w, out, &S_PRODUCT_ID_KEY_OUT)?;
        Ok(())
    })
}

static S_FIND_PRODUCT_INDEX_BY_ID_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_PRODUCT_INDEX_BY_ID_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_PRODUCT_INDEX_BY_ID_OUT: wire::Schema = wire::Schema::Dyn;

/// `findProductIndexById` over the binary wire.
#[napi(js_name = "findProductIndexByIdWire")]
pub fn find_product_index_by_id_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_FIND_PRODUCT_INDEX_BY_ID_0)?;
        let products: serde_json::Value = wire::read_value(r, &S_FIND_PRODUCT_INDEX_BY_ID_1)?;
        let out = &port::find_product_index_by_id(id, products)?;
        wire::write_value(w, out, &S_FIND_PRODUCT_INDEX_BY_ID_OUT)?;
        Ok(())
    })
}

static S_FIND_PRODUCT_BY_ID_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_PRODUCT_BY_ID_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_PRODUCT_BY_ID_OUT: wire::Schema = wire::Schema::Dyn;

/// `findProductById` over the binary wire.
#[napi(js_name = "findProductByIdWire")]
pub fn find_product_by_id_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_FIND_PRODUCT_BY_ID_0)?;
        let products: serde_json::Value = wire::read_value(r, &S_FIND_PRODUCT_BY_ID_1)?;
        let out = &port::find_product_by_id(id, products)?;
        wire::write_value(w, out, &S_FIND_PRODUCT_BY_ID_OUT)?;
        Ok(())
    })
}

static S_FIND_MISSING_PRODUCT_REFS_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_MISSING_PRODUCT_REFS_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_MISSING_PRODUCT_REFS_OUT: wire::Schema = wire::Schema::Dyn;

/// `findMissingProductRefs` over the binary wire.
#[napi(js_name = "findMissingProductRefsWire")]
pub fn find_missing_product_refs_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let state_obj: serde_json::Value = wire::read_value(r, &S_FIND_MISSING_PRODUCT_REFS_0)?;
        let sources: serde_json::Value = wire::read_value(r, &S_FIND_MISSING_PRODUCT_REFS_1)?;
        let out = &port::find_missing_product_refs(state_obj, sources)?;
        wire::write_value(w, out, &S_FIND_MISSING_PRODUCT_REFS_OUT)?;
        Ok(())
    })
}
