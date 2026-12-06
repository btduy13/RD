//! JS bindings for `inventory-core.js`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;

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

/// `generateUniqueInventoryVoucherIdIn`.
#[napi(js_name = "generateUniqueInventoryVoucherIdIn")]
pub fn generate_unique_inventory_voucher_id_in(
    st: String,
    prefix: String,
    timestamp: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let prefix = crate::js::from_json(&prefix)?;
        let timestamp = crate::js::from_json(&timestamp)?;
        let out = port::generate_unique_inventory_voucher_id_in(st, prefix, timestamp)?;
        crate::js::to_json(&out)
    })
}

/// `getInventoryOpeningDateLabel`.
#[napi(js_name = "getInventoryOpeningDateLabel")]
pub fn get_inventory_opening_date_label() -> napi::Result<String> {
    run(move || {
        let out = port::get_inventory_opening_date_label()?;
        crate::js::to_json(&out)
    })
}

/// `sumProductOpeningValue`.
#[napi(js_name = "sumProductOpeningValue")]
pub fn sum_product_opening_value(st: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let out = port::sum_product_opening_value(st)?;
        crate::js::to_json(&out)
    })
}

/// `computeStockAdjustment`.
#[napi(js_name = "computeStockAdjustment")]
pub fn compute_stock_adjustment(p: String, new_qty: String) -> napi::Result<String> {
    run(move || {
        let p = crate::js::from_json(&p)?;
        let new_qty = crate::js::from_json(&new_qty)?;
        let out = port::compute_stock_adjustment(p, new_qty)?;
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

static S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_0: wire::Schema = wire::Schema::Dyn;
static S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_1: wire::Schema = wire::Schema::Dyn;
static S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_2: wire::Schema = wire::Schema::Dyn;
static S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_OUT: wire::Schema = wire::Schema::Dyn;

/// `generateUniqueInventoryVoucherIdIn` over the binary wire.
#[napi(js_name = "generateUniqueInventoryVoucherIdInWire")]
pub fn generate_unique_inventory_voucher_id_in_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value =
            wire::read_value(r, &S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_0)?;
        let prefix: serde_json::Value =
            wire::read_value(r, &S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_1)?;
        let timestamp: serde_json::Value =
            wire::read_value(r, &S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_2)?;
        let out = &port::generate_unique_inventory_voucher_id_in(st, prefix, timestamp)?;
        wire::write_value(w, out, &S_GENERATE_UNIQUE_INVENTORY_VOUCHER_ID_IN_OUT)?;
        Ok(())
    })
}

static S_GET_INVENTORY_OPENING_DATE_LABEL_OUT: wire::Schema = wire::Schema::Dyn;

/// `getInventoryOpeningDateLabel` over the binary wire.
#[napi(js_name = "getInventoryOpeningDateLabelWire")]
pub fn get_inventory_opening_date_label_wire() -> napi::Result<f64> {
    wire_io(|_r, w| {
        let out = &port::get_inventory_opening_date_label()?;
        wire::write_value(w, out, &S_GET_INVENTORY_OPENING_DATE_LABEL_OUT)?;
        Ok(())
    })
}

static S_SUM_PRODUCT_OPENING_VALUE_0: wire::Schema = wire::Schema::Dyn;
static S_SUM_PRODUCT_OPENING_VALUE_OUT: wire::Schema = wire::Schema::Dyn;

/// `sumProductOpeningValue` over the binary wire.
#[napi(js_name = "sumProductOpeningValueWire")]
pub fn sum_product_opening_value_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_SUM_PRODUCT_OPENING_VALUE_0)?;
        let out = &port::sum_product_opening_value(st)?;
        wire::write_value(w, out, &S_SUM_PRODUCT_OPENING_VALUE_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_STOCK_ADJUSTMENT_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_STOCK_ADJUSTMENT_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_STOCK_ADJUSTMENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeStockAdjustment` over the binary wire.
#[napi(js_name = "computeStockAdjustmentWire")]
pub fn compute_stock_adjustment_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let p: serde_json::Value = wire::read_value(r, &S_COMPUTE_STOCK_ADJUSTMENT_0)?;
        let new_qty: serde_json::Value = wire::read_value(r, &S_COMPUTE_STOCK_ADJUSTMENT_1)?;
        let out = &port::compute_stock_adjustment(p, new_qty)?;
        wire::write_value(w, out, &S_COMPUTE_STOCK_ADJUSTMENT_OUT)?;
        Ok(())
    })
}
