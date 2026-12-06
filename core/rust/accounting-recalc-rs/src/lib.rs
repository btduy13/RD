//! JS bindings for `accounting-recalc.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `recalculateAccountingState`.
#[napi(js_name = "recalculateAccountingState")]
pub fn recalculate_accounting_state(st: String) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::recalculate_accounting_state(&mut st) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&st).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `computeAccountBalance`.
#[napi(js_name = "computeAccountBalance")]
pub fn compute_account_balance(
    st: String,
    acct_code: String,
    to_date: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let acct_code = crate::js::from_json(&acct_code)?;
        let to_date = crate::js::from_json(&to_date)?;
        let out = port::compute_account_balance(st, acct_code, to_date)?;
        crate::js::to_json(&out)
    })
}

/// `salesReturnAccount`.
#[napi(js_name = "salesReturnAccount")]
pub fn sales_return_account(standard: String) -> napi::Result<String> {
    run(move || {
        let standard = crate::js::from_json(&standard)?;
        let out = port::sales_return_account(standard)?;
        crate::js::to_json(&out)
    })
}

/// `mapCashDepositEntries`.
#[napi(js_name = "mapCashDepositEntries")]
pub fn map_cash_deposit_entries(v: String, standard: String) -> napi::Result<String> {
    run(move || {
        let mut v = crate::js::from_json(&v)?;
        let standard = crate::js::from_json(&standard)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::map_cash_deposit_entries(&mut v, standard) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&v).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `isCashOverVatThreshold`.
#[napi(js_name = "isCashOverVatThreshold")]
pub fn is_cash_over_vat_threshold(v: String, total_amount: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let total_amount = crate::js::from_json(&total_amount)?;
        let out = port::is_cash_over_vat_threshold(v, total_amount)?;
        crate::js::to_json(&out)
    })
}

/// `isWalkInSupplier`.
#[napi(js_name = "isWalkInSupplier")]
pub fn is_walk_in_supplier(v: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let out = port::is_walk_in_supplier(v)?;
        crate::js::to_json(&out)
    })
}

/// `cashPurchaseDayKey`.
#[napi(js_name = "cashPurchaseDayKey")]
pub fn cash_purchase_day_key(v: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let out = port::cash_purchase_day_key(v)?;
        crate::js::to_json(&out)
    })
}

/// `negativeStockEntry`.
#[napi(js_name = "negativeStockEntry")]
pub fn negative_stock_entry(adjust: String) -> napi::Result<String> {
    run(move || {
        let adjust = crate::js::from_json(&adjust)?;
        let out = port::negative_stock_entry(adjust)?;
        crate::js::to_json(&out)
    })
}

/// `inventoryAdjustEntry`.
#[napi(js_name = "inventoryAdjustEntry")]
pub fn inventory_adjust_entry(v: String, dir_in: String, amount: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let dir_in = crate::js::from_json(&dir_in)?;
        let amount = crate::js::from_json(&amount)?;
        let out = port::inventory_adjust_entry(v, dir_in, amount)?;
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

static S_COMPUTE_ACCOUNT_BALANCE_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ACCOUNT_BALANCE_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ACCOUNT_BALANCE_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ACCOUNT_BALANCE_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeAccountBalance` over the binary wire.
#[napi(js_name = "computeAccountBalanceWire")]
pub fn compute_account_balance_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_COMPUTE_ACCOUNT_BALANCE_0)?;
        let acct_code: serde_json::Value = wire::read_value(r, &S_COMPUTE_ACCOUNT_BALANCE_1)?;
        let to_date: serde_json::Value = wire::read_value(r, &S_COMPUTE_ACCOUNT_BALANCE_2)?;
        let out = &port::compute_account_balance(st, acct_code, to_date)?;
        wire::write_value(w, out, &S_COMPUTE_ACCOUNT_BALANCE_OUT)?;
        Ok(())
    })
}

static S_SALES_RETURN_ACCOUNT_0: wire::Schema = wire::Schema::Dyn;
static S_SALES_RETURN_ACCOUNT_OUT: wire::Schema = wire::Schema::Dyn;

/// `salesReturnAccount` over the binary wire.
#[napi(js_name = "salesReturnAccountWire")]
pub fn sales_return_account_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let standard: serde_json::Value = wire::read_value(r, &S_SALES_RETURN_ACCOUNT_0)?;
        let out = &port::sales_return_account(standard)?;
        wire::write_value(w, out, &S_SALES_RETURN_ACCOUNT_OUT)?;
        Ok(())
    })
}

static S_IS_CASH_OVER_VAT_THRESHOLD_0: wire::Schema = wire::Schema::Dyn;
static S_IS_CASH_OVER_VAT_THRESHOLD_1: wire::Schema = wire::Schema::Dyn;
static S_IS_CASH_OVER_VAT_THRESHOLD_OUT: wire::Schema = wire::Schema::Dyn;

/// `isCashOverVatThreshold` over the binary wire.
#[napi(js_name = "isCashOverVatThresholdWire")]
pub fn is_cash_over_vat_threshold_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_IS_CASH_OVER_VAT_THRESHOLD_0)?;
        let total_amount: serde_json::Value = wire::read_value(r, &S_IS_CASH_OVER_VAT_THRESHOLD_1)?;
        let out = &port::is_cash_over_vat_threshold(v, total_amount)?;
        wire::write_value(w, out, &S_IS_CASH_OVER_VAT_THRESHOLD_OUT)?;
        Ok(())
    })
}

static S_IS_WALK_IN_SUPPLIER_0: wire::Schema = wire::Schema::Dyn;
static S_IS_WALK_IN_SUPPLIER_OUT: wire::Schema = wire::Schema::Dyn;

/// `isWalkInSupplier` over the binary wire.
#[napi(js_name = "isWalkInSupplierWire")]
pub fn is_walk_in_supplier_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_IS_WALK_IN_SUPPLIER_0)?;
        let out = &port::is_walk_in_supplier(v)?;
        wire::write_value(w, out, &S_IS_WALK_IN_SUPPLIER_OUT)?;
        Ok(())
    })
}

static S_CASH_PURCHASE_DAY_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_CASH_PURCHASE_DAY_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cashPurchaseDayKey` over the binary wire.
#[napi(js_name = "cashPurchaseDayKeyWire")]
pub fn cash_purchase_day_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_CASH_PURCHASE_DAY_KEY_0)?;
        let out = &port::cash_purchase_day_key(v)?;
        wire::write_value(w, out, &S_CASH_PURCHASE_DAY_KEY_OUT)?;
        Ok(())
    })
}

static S_NEGATIVE_STOCK_ENTRY_0: wire::Schema = wire::Schema::Dyn;
static S_NEGATIVE_STOCK_ENTRY_OUT: wire::Schema = wire::Schema::Dyn;

/// `negativeStockEntry` over the binary wire.
#[napi(js_name = "negativeStockEntryWire")]
pub fn negative_stock_entry_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let adjust: serde_json::Value = wire::read_value(r, &S_NEGATIVE_STOCK_ENTRY_0)?;
        let out = &port::negative_stock_entry(adjust)?;
        wire::write_value(w, out, &S_NEGATIVE_STOCK_ENTRY_OUT)?;
        Ok(())
    })
}

static S_INVENTORY_ADJUST_ENTRY_0: wire::Schema = wire::Schema::Dyn;
static S_INVENTORY_ADJUST_ENTRY_1: wire::Schema = wire::Schema::Dyn;
static S_INVENTORY_ADJUST_ENTRY_2: wire::Schema = wire::Schema::Dyn;
static S_INVENTORY_ADJUST_ENTRY_OUT: wire::Schema = wire::Schema::Dyn;

/// `inventoryAdjustEntry` over the binary wire.
#[napi(js_name = "inventoryAdjustEntryWire")]
pub fn inventory_adjust_entry_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_INVENTORY_ADJUST_ENTRY_0)?;
        let dir_in: serde_json::Value = wire::read_value(r, &S_INVENTORY_ADJUST_ENTRY_1)?;
        let amount: serde_json::Value = wire::read_value(r, &S_INVENTORY_ADJUST_ENTRY_2)?;
        let out = &port::inventory_adjust_entry(v, dir_in, amount)?;
        wire::write_value(w, out, &S_INVENTORY_ADJUST_ENTRY_OUT)?;
        Ok(())
    })
}
