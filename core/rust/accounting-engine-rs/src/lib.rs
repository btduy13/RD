//! JS bindings for `accounting-engine.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `accountingTypeRank`.
#[napi(js_name = "accountingTypeRank")]
pub fn accounting_type_rank(voucher: String) -> napi::Result<String> {
    run(move || {
        let voucher = crate::js::from_json(&voucher)?;
        let out = port::accounting_type_rank(voucher)?;
        crate::js::to_json(&out)
    })
}

/// `compareVouchersForAccounting`.
#[napi(js_name = "compareVouchersForAccounting")]
pub fn compare_vouchers_for_accounting(a: String, b: String) -> napi::Result<String> {
    run(move || {
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::compare_vouchers_for_accounting(a, b)?;
        crate::js::to_json(&out)
    })
}

/// `stockDirection`.
#[napi(js_name = "stockDirection")]
pub fn stock_direction(r#type: String, item: String) -> napi::Result<String> {
    run(move || {
        let r#type = crate::js::from_json(&r#type)?;
        let item = crate::js::from_json(&item)?;
        let out = port::stock_direction(r#type, item)?;
        crate::js::to_json(&out)
    })
}

/// `stockOpening`.
#[napi(js_name = "stockOpening")]
pub fn stock_opening(p: String, purchase_price: String) -> napi::Result<String> {
    run(move || {
        let p = crate::js::from_json(&p)?;
        let purchase_price = crate::js::from_json(&purchase_price)?;
        let out = port::stock_opening(p, purchase_price)?;
        crate::js::to_json(&out)
    })
}

/// `applyStockItem`.
#[napi(js_name = "applyStockItem")]
pub fn apply_stock_item(b: String, r#type: String, item: String) -> napi::Result<String> {
    run(move || {
        let mut b = crate::js::from_json(&b)?;
        let r#type = crate::js::from_json(&r#type)?;
        let item = crate::js::from_json(&item)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::apply_stock_item(&mut b, r#type, item) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&b).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `findNegativeStockProducts`.
#[napi(js_name = "findNegativeStockProducts")]
pub fn find_negative_stock_products(st: String, voucher: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let voucher = crate::js::from_json(&voucher)?;
        let out = port::find_negative_stock_products(st, voucher)?;
        crate::js::to_json(&out)
    })
}

/// `negativeStockProductsAt`.
#[napi(js_name = "negativeStockProductsAt")]
pub fn negative_stock_products_at(st: String, date: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let date = crate::js::from_json(&date)?;
        let out = port::negative_stock_products_at(st, date)?;
        crate::js::to_json(&out)
    })
}

/// `calculateInventoryValueAt`.
#[napi(js_name = "calculateInventoryValueAt")]
pub fn calculate_inventory_value_at(
    products: String,
    vouchers: String,
    to_date: String,
) -> napi::Result<String> {
    run(move || {
        let products = crate::js::from_json(&products)?;
        let vouchers = crate::js::from_json(&vouchers)?;
        let to_date = crate::js::from_json(&to_date)?;
        let out = port::calculate_inventory_value_at(products, vouchers, to_date)?;
        crate::js::to_json(&out)
    })
}

/// `foldAccountingText`.
#[napi(js_name = "foldAccountingText")]
pub fn fold_accounting_text(text: String) -> napi::Result<String> {
    run(move || {
        let text = crate::js::from_json(&text)?;
        let out = port::fold_accounting_text(text)?;
        crate::js::to_json(&out)
    })
}

/// `isBankLikePartner`.
#[napi(js_name = "isBankLikePartner")]
pub fn is_bank_like_partner(partner: String, partner_id: String) -> napi::Result<String> {
    run(move || {
        let partner = crate::js::from_json(&partner)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let out = port::is_bank_like_partner(partner, partner_id)?;
        crate::js::to_json(&out)
    })
}

/// `isWalkInBucketPartner`.
#[napi(js_name = "isWalkInBucketPartner")]
pub fn is_walk_in_bucket_partner(partner: String) -> napi::Result<String> {
    run(move || {
        let partner = crate::js::from_json(&partner)?;
        let out = port::is_walk_in_bucket_partner(partner)?;
        crate::js::to_json(&out)
    })
}

/// `buildPartnerDebtVoucherStats`.
#[napi(js_name = "buildPartnerDebtVoucherStats")]
pub fn build_partner_debt_voucher_stats(vouchers: String) -> napi::Result<String> {
    run(move || {
        let vouchers = crate::js::from_json(&vouchers)?;
        let out = port::build_partner_debt_voucher_stats(vouchers)?;
        crate::js::to_json(&out)
    })
}

/// `suggestCashAccountFix`.
#[napi(js_name = "suggestCashAccountFix")]
pub fn suggest_cash_account_fix(
    r#type: String,
    account: String,
    description: String,
    partner: String,
    partner_id: String,
    stats: String,
    date: String,
) -> napi::Result<String> {
    run(move || {
        let r#type = crate::js::from_json(&r#type)?;
        let account = crate::js::from_json(&account)?;
        let description = crate::js::from_json(&description)?;
        let partner = crate::js::from_json(&partner)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let stats = crate::js::from_json(&stats)?;
        let date = crate::js::from_json(&date)?;
        let out = port::suggest_cash_account_fix(
            r#type,
            account,
            description,
            partner,
            partner_id,
            stats,
            date,
        )?;
        crate::js::to_json(&out)
    })
}

/// `isBankChannelDescription`.
#[napi(js_name = "isBankChannelDescription")]
pub fn is_bank_channel_description(
    description: String,
    partner: String,
    partner_id: String,
) -> napi::Result<String> {
    run(move || {
        let description = crate::js::from_json(&description)?;
        let partner = crate::js::from_json(&partner)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let out = port::is_bank_channel_description(description, partner, partner_id)?;
        crate::js::to_json(&out)
    })
}

/// `suggestCashVoucherAccountFixes`.
#[napi(js_name = "suggestCashVoucherAccountFixes")]
pub fn suggest_cash_voucher_account_fixes(
    v: String,
    partner: String,
    stats: String,
) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let partner = crate::js::from_json(&partner)?;
        let stats = crate::js::from_json(&stats)?;
        let out = port::suggest_cash_voucher_account_fixes(v, partner, stats)?;
        crate::js::to_json(&out)
    })
}

/// `suggestBankChannelFixes`.
#[napi(js_name = "suggestBankChannelFixes")]
pub fn suggest_bank_channel_fixes(v: String, partner: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let partner = crate::js::from_json(&partner)?;
        let out = port::suggest_bank_channel_fixes(v, partner)?;
        crate::js::to_json(&out)
    })
}

/// `isHiddenOpeningAlias`.
#[napi(js_name = "isHiddenOpeningAlias")]
pub fn is_hidden_opening_alias(code: String, standard: String) -> napi::Result<String> {
    run(move || {
        let code = crate::js::from_json(&code)?;
        let standard = crate::js::from_json(&standard)?;
        let out = port::is_hidden_opening_alias(code, standard)?;
        crate::js::to_json(&out)
    })
}

/// `getOpeningBalanceForAccount`.
#[napi(js_name = "getOpeningBalanceForAccount")]
pub fn get_opening_balance_for_account(
    initial_balances: String,
    code: String,
    standard: String,
) -> napi::Result<String> {
    run(move || {
        let initial_balances = crate::js::from_json(&initial_balances)?;
        let code = crate::js::from_json(&code)?;
        let standard = crate::js::from_json(&standard)?;
        let out = port::get_opening_balance_for_account(initial_balances, code, standard)?;
        crate::js::to_json(&out)
    })
}

/// `computePartnerOpeningTotals`.
#[napi(js_name = "computePartnerOpeningTotals")]
pub fn compute_partner_opening_totals(partners: String, openings: String) -> napi::Result<String> {
    run(move || {
        let partners = crate::js::from_json(&partners)?;
        let openings = crate::js::from_json(&openings)?;
        let out = port::compute_partner_opening_totals(partners, openings)?;
        crate::js::to_json(&out)
    })
}

/// `applyPartnerOpeningTotals`.
#[napi(js_name = "applyPartnerOpeningTotals")]
pub fn apply_partner_opening_totals(target_state: String) -> napi::Result<String> {
    run(move || {
        let mut target_state = crate::js::from_json(&target_state)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::apply_partner_opening_totals(&mut target_state) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&target_state).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `partnerOpeningTotalsInputKey`.
#[napi(js_name = "partnerOpeningTotalsInputKey")]
pub fn partner_opening_totals_input_key(st: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let out = port::partner_opening_totals_input_key(st)?;
        crate::js::to_json(&out)
    })
}

/// `vatRateKey`.
#[napi(js_name = "vatRateKey")]
pub fn vat_rate_key(rate: String) -> napi::Result<String> {
    run(move || {
        let rate = crate::js::from_json(&rate)?;
        let out = port::vat_rate_key(rate)?;
        crate::js::to_json(&out)
    })
}

/// `computeVatBreakdown`.
#[napi(js_name = "computeVatBreakdown")]
pub fn compute_vat_breakdown(items: String, default_rate: String) -> napi::Result<String> {
    run(move || {
        let items = crate::js::from_json(&items)?;
        let default_rate = crate::js::from_json(&default_rate)?;
        let out = port::compute_vat_breakdown(items, default_rate)?;
        crate::js::to_json(&out)
    })
}

/// `getAccountTurnover`.
#[napi(js_name = "getAccountTurnover")]
pub fn get_account_turnover(
    st: String,
    code: String,
    from: String,
    to: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let code = crate::js::from_json(&code)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::get_account_turnover(st, code, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `buildPeriodCloseEntries`.
#[napi(js_name = "buildPeriodCloseEntries")]
pub fn build_period_close_entries(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_period_close_entries(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `isVoucherInLockedPeriod`.
#[napi(js_name = "isVoucherInLockedPeriod")]
pub fn is_voucher_in_locked_period(st: String, v: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let v = crate::js::from_json(&v)?;
        let out = port::is_voucher_in_locked_period(st, v)?;
        crate::js::to_json(&out)
    })
}

/// `getNonDeductibleCashSettlements`.
#[napi(js_name = "getNonDeductibleCashSettlements")]
pub fn get_non_deductible_cash_settlements(st: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let out = port::get_non_deductible_cash_settlements(st)?;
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

static S_ACCOUNTING_TYPE_RANK_0: wire::Schema = wire::Schema::Dyn;
static S_ACCOUNTING_TYPE_RANK_OUT: wire::Schema = wire::Schema::Dyn;

/// `accountingTypeRank` over the binary wire.
#[napi(js_name = "accountingTypeRankWire")]
pub fn accounting_type_rank_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let voucher: serde_json::Value = wire::read_value(r, &S_ACCOUNTING_TYPE_RANK_0)?;
        let out = &port::accounting_type_rank(voucher)?;
        wire::write_value(w, out, &S_ACCOUNTING_TYPE_RANK_OUT)?;
        Ok(())
    })
}

static S_COMPARE_VOUCHERS_FOR_ACCOUNTING_0: wire::Schema = wire::Schema::Dyn;
static S_COMPARE_VOUCHERS_FOR_ACCOUNTING_1: wire::Schema = wire::Schema::Dyn;
static S_COMPARE_VOUCHERS_FOR_ACCOUNTING_OUT: wire::Schema = wire::Schema::Dyn;

/// `compareVouchersForAccounting` over the binary wire.
#[napi(js_name = "compareVouchersForAccountingWire")]
pub fn compare_vouchers_for_accounting_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let a: serde_json::Value = wire::read_value(r, &S_COMPARE_VOUCHERS_FOR_ACCOUNTING_0)?;
        let b: serde_json::Value = wire::read_value(r, &S_COMPARE_VOUCHERS_FOR_ACCOUNTING_1)?;
        let out = &port::compare_vouchers_for_accounting(a, b)?;
        wire::write_value(w, out, &S_COMPARE_VOUCHERS_FOR_ACCOUNTING_OUT)?;
        Ok(())
    })
}

static S_STOCK_DIRECTION_0: wire::Schema = wire::Schema::Dyn;
static S_STOCK_DIRECTION_1: wire::Schema = wire::Schema::Dyn;
static S_STOCK_DIRECTION_OUT: wire::Schema = wire::Schema::Dyn;

/// `stockDirection` over the binary wire.
#[napi(js_name = "stockDirectionWire")]
pub fn stock_direction_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let r#type: serde_json::Value = wire::read_value(r, &S_STOCK_DIRECTION_0)?;
        let item: serde_json::Value = wire::read_value(r, &S_STOCK_DIRECTION_1)?;
        let out = &port::stock_direction(r#type, item)?;
        wire::write_value(w, out, &S_STOCK_DIRECTION_OUT)?;
        Ok(())
    })
}

static S_STOCK_OPENING_0: wire::Schema = wire::Schema::Dyn;
static S_STOCK_OPENING_1: wire::Schema = wire::Schema::Dyn;
static S_STOCK_OPENING_OUT: wire::Schema = wire::Schema::Dyn;

/// `stockOpening` over the binary wire.
#[napi(js_name = "stockOpeningWire")]
pub fn stock_opening_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let p: serde_json::Value = wire::read_value(r, &S_STOCK_OPENING_0)?;
        let purchase_price: serde_json::Value = wire::read_value(r, &S_STOCK_OPENING_1)?;
        let out = &port::stock_opening(p, purchase_price)?;
        wire::write_value(w, out, &S_STOCK_OPENING_OUT)?;
        Ok(())
    })
}

static S_FIND_NEGATIVE_STOCK_PRODUCTS_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_NEGATIVE_STOCK_PRODUCTS_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_NEGATIVE_STOCK_PRODUCTS_OUT: wire::Schema = wire::Schema::Dyn;

/// `findNegativeStockProducts` over the binary wire.
#[napi(js_name = "findNegativeStockProductsWire")]
pub fn find_negative_stock_products_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_FIND_NEGATIVE_STOCK_PRODUCTS_0)?;
        let voucher: serde_json::Value = wire::read_value(r, &S_FIND_NEGATIVE_STOCK_PRODUCTS_1)?;
        let out = &port::find_negative_stock_products(st, voucher)?;
        wire::write_value(w, out, &S_FIND_NEGATIVE_STOCK_PRODUCTS_OUT)?;
        Ok(())
    })
}

static S_NEGATIVE_STOCK_PRODUCTS_AT_0: wire::Schema = wire::Schema::Dyn;
static S_NEGATIVE_STOCK_PRODUCTS_AT_1: wire::Schema = wire::Schema::Dyn;
static S_NEGATIVE_STOCK_PRODUCTS_AT_OUT: wire::Schema = wire::Schema::Dyn;

/// `negativeStockProductsAt` over the binary wire.
#[napi(js_name = "negativeStockProductsAtWire")]
pub fn negative_stock_products_at_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_NEGATIVE_STOCK_PRODUCTS_AT_0)?;
        let date: serde_json::Value = wire::read_value(r, &S_NEGATIVE_STOCK_PRODUCTS_AT_1)?;
        let out = &port::negative_stock_products_at(st, date)?;
        wire::write_value(w, out, &S_NEGATIVE_STOCK_PRODUCTS_AT_OUT)?;
        Ok(())
    })
}

static S_CALCULATE_INVENTORY_VALUE_AT_0: wire::Schema = wire::Schema::Dyn;
static S_CALCULATE_INVENTORY_VALUE_AT_1: wire::Schema = wire::Schema::Dyn;
static S_CALCULATE_INVENTORY_VALUE_AT_2: wire::Schema = wire::Schema::Dyn;
static S_CALCULATE_INVENTORY_VALUE_AT_OUT: wire::Schema = wire::Schema::Dyn;

/// `calculateInventoryValueAt` over the binary wire.
#[napi(js_name = "calculateInventoryValueAtWire")]
pub fn calculate_inventory_value_at_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let products: serde_json::Value = wire::read_value(r, &S_CALCULATE_INVENTORY_VALUE_AT_0)?;
        let vouchers: serde_json::Value = wire::read_value(r, &S_CALCULATE_INVENTORY_VALUE_AT_1)?;
        let to_date: serde_json::Value = wire::read_value(r, &S_CALCULATE_INVENTORY_VALUE_AT_2)?;
        let out = &port::calculate_inventory_value_at(products, vouchers, to_date)?;
        wire::write_value(w, out, &S_CALCULATE_INVENTORY_VALUE_AT_OUT)?;
        Ok(())
    })
}

static S_FOLD_ACCOUNTING_TEXT_0: wire::Schema = wire::Schema::Dyn;
static S_FOLD_ACCOUNTING_TEXT_OUT: wire::Schema = wire::Schema::Dyn;

/// `foldAccountingText` over the binary wire.
#[napi(js_name = "foldAccountingTextWire")]
pub fn fold_accounting_text_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let text: serde_json::Value = wire::read_value(r, &S_FOLD_ACCOUNTING_TEXT_0)?;
        let out = &port::fold_accounting_text(text)?;
        wire::write_value(w, out, &S_FOLD_ACCOUNTING_TEXT_OUT)?;
        Ok(())
    })
}

static S_IS_BANK_LIKE_PARTNER_0: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_LIKE_PARTNER_1: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_LIKE_PARTNER_OUT: wire::Schema = wire::Schema::Dyn;

/// `isBankLikePartner` over the binary wire.
#[napi(js_name = "isBankLikePartnerWire")]
pub fn is_bank_like_partner_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner: serde_json::Value = wire::read_value(r, &S_IS_BANK_LIKE_PARTNER_0)?;
        let partner_id: serde_json::Value = wire::read_value(r, &S_IS_BANK_LIKE_PARTNER_1)?;
        let out = &port::is_bank_like_partner(partner, partner_id)?;
        wire::write_value(w, out, &S_IS_BANK_LIKE_PARTNER_OUT)?;
        Ok(())
    })
}

static S_IS_WALK_IN_BUCKET_PARTNER_0: wire::Schema = wire::Schema::Dyn;
static S_IS_WALK_IN_BUCKET_PARTNER_OUT: wire::Schema = wire::Schema::Dyn;

/// `isWalkInBucketPartner` over the binary wire.
#[napi(js_name = "isWalkInBucketPartnerWire")]
pub fn is_walk_in_bucket_partner_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner: serde_json::Value = wire::read_value(r, &S_IS_WALK_IN_BUCKET_PARTNER_0)?;
        let out = &port::is_walk_in_bucket_partner(partner)?;
        wire::write_value(w, out, &S_IS_WALK_IN_BUCKET_PARTNER_OUT)?;
        Ok(())
    })
}

static S_BUILD_PARTNER_DEBT_VOUCHER_STATS_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PARTNER_DEBT_VOUCHER_STATS_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildPartnerDebtVoucherStats` over the binary wire.
#[napi(js_name = "buildPartnerDebtVoucherStatsWire")]
pub fn build_partner_debt_voucher_stats_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let vouchers: serde_json::Value =
            wire::read_value(r, &S_BUILD_PARTNER_DEBT_VOUCHER_STATS_0)?;
        let out = &port::build_partner_debt_voucher_stats(vouchers)?;
        wire::write_value(w, out, &S_BUILD_PARTNER_DEBT_VOUCHER_STATS_OUT)?;
        Ok(())
    })
}

static S_SUGGEST_CASH_ACCOUNT_FIX_0: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_1: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_2: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_3: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_4: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_5: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_6: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_ACCOUNT_FIX_OUT: wire::Schema = wire::Schema::Dyn;

/// `suggestCashAccountFix` over the binary wire.
#[napi(js_name = "suggestCashAccountFixWire")]
pub fn suggest_cash_account_fix_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let r#type: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_0)?;
        let account: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_1)?;
        let description: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_2)?;
        let partner: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_3)?;
        let partner_id: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_4)?;
        let stats: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_5)?;
        let date: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_ACCOUNT_FIX_6)?;
        let out = &port::suggest_cash_account_fix(
            r#type,
            account,
            description,
            partner,
            partner_id,
            stats,
            date,
        )?;
        wire::write_value(w, out, &S_SUGGEST_CASH_ACCOUNT_FIX_OUT)?;
        Ok(())
    })
}

static S_IS_BANK_CHANNEL_DESCRIPTION_0: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_CHANNEL_DESCRIPTION_1: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_CHANNEL_DESCRIPTION_2: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_CHANNEL_DESCRIPTION_OUT: wire::Schema = wire::Schema::Dyn;

/// `isBankChannelDescription` over the binary wire.
#[napi(js_name = "isBankChannelDescriptionWire")]
pub fn is_bank_channel_description_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let description: serde_json::Value = wire::read_value(r, &S_IS_BANK_CHANNEL_DESCRIPTION_0)?;
        let partner: serde_json::Value = wire::read_value(r, &S_IS_BANK_CHANNEL_DESCRIPTION_1)?;
        let partner_id: serde_json::Value = wire::read_value(r, &S_IS_BANK_CHANNEL_DESCRIPTION_2)?;
        let out = &port::is_bank_channel_description(description, partner, partner_id)?;
        wire::write_value(w, out, &S_IS_BANK_CHANNEL_DESCRIPTION_OUT)?;
        Ok(())
    })
}

static S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_0: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_1: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_2: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_OUT: wire::Schema = wire::Schema::Dyn;

/// `suggestCashVoucherAccountFixes` over the binary wire.
#[napi(js_name = "suggestCashVoucherAccountFixesWire")]
pub fn suggest_cash_voucher_account_fixes_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_0)?;
        let partner: serde_json::Value =
            wire::read_value(r, &S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_1)?;
        let stats: serde_json::Value =
            wire::read_value(r, &S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_2)?;
        let out = &port::suggest_cash_voucher_account_fixes(v, partner, stats)?;
        wire::write_value(w, out, &S_SUGGEST_CASH_VOUCHER_ACCOUNT_FIXES_OUT)?;
        Ok(())
    })
}

static S_SUGGEST_BANK_CHANNEL_FIXES_0: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_BANK_CHANNEL_FIXES_1: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_BANK_CHANNEL_FIXES_OUT: wire::Schema = wire::Schema::Dyn;

/// `suggestBankChannelFixes` over the binary wire.
#[napi(js_name = "suggestBankChannelFixesWire")]
pub fn suggest_bank_channel_fixes_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_SUGGEST_BANK_CHANNEL_FIXES_0)?;
        let partner: serde_json::Value = wire::read_value(r, &S_SUGGEST_BANK_CHANNEL_FIXES_1)?;
        let out = &port::suggest_bank_channel_fixes(v, partner)?;
        wire::write_value(w, out, &S_SUGGEST_BANK_CHANNEL_FIXES_OUT)?;
        Ok(())
    })
}

static S_IS_HIDDEN_OPENING_ALIAS_0: wire::Schema = wire::Schema::Dyn;
static S_IS_HIDDEN_OPENING_ALIAS_1: wire::Schema = wire::Schema::Dyn;
static S_IS_HIDDEN_OPENING_ALIAS_OUT: wire::Schema = wire::Schema::Dyn;

/// `isHiddenOpeningAlias` over the binary wire.
#[napi(js_name = "isHiddenOpeningAliasWire")]
pub fn is_hidden_opening_alias_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let code: serde_json::Value = wire::read_value(r, &S_IS_HIDDEN_OPENING_ALIAS_0)?;
        let standard: serde_json::Value = wire::read_value(r, &S_IS_HIDDEN_OPENING_ALIAS_1)?;
        let out = &port::is_hidden_opening_alias(code, standard)?;
        wire::write_value(w, out, &S_IS_HIDDEN_OPENING_ALIAS_OUT)?;
        Ok(())
    })
}

static S_GET_OPENING_BALANCE_FOR_ACCOUNT_0: wire::Schema = wire::Schema::Dyn;
static S_GET_OPENING_BALANCE_FOR_ACCOUNT_1: wire::Schema = wire::Schema::Dyn;
static S_GET_OPENING_BALANCE_FOR_ACCOUNT_2: wire::Schema = wire::Schema::Dyn;
static S_GET_OPENING_BALANCE_FOR_ACCOUNT_OUT: wire::Schema = wire::Schema::Dyn;

/// `getOpeningBalanceForAccount` over the binary wire.
#[napi(js_name = "getOpeningBalanceForAccountWire")]
pub fn get_opening_balance_for_account_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let initial_balances: serde_json::Value =
            wire::read_value(r, &S_GET_OPENING_BALANCE_FOR_ACCOUNT_0)?;
        let code: serde_json::Value = wire::read_value(r, &S_GET_OPENING_BALANCE_FOR_ACCOUNT_1)?;
        let standard: serde_json::Value =
            wire::read_value(r, &S_GET_OPENING_BALANCE_FOR_ACCOUNT_2)?;
        let out = &port::get_opening_balance_for_account(initial_balances, code, standard)?;
        wire::write_value(w, out, &S_GET_OPENING_BALANCE_FOR_ACCOUNT_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_PARTNER_OPENING_TOTALS_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PARTNER_OPENING_TOTALS_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PARTNER_OPENING_TOTALS_OUT: wire::Schema = wire::Schema::Dyn;

/// `computePartnerOpeningTotals` over the binary wire.
#[napi(js_name = "computePartnerOpeningTotalsWire")]
pub fn compute_partner_opening_totals_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partners: serde_json::Value = wire::read_value(r, &S_COMPUTE_PARTNER_OPENING_TOTALS_0)?;
        let openings: serde_json::Value = wire::read_value(r, &S_COMPUTE_PARTNER_OPENING_TOTALS_1)?;
        let out = &port::compute_partner_opening_totals(partners, openings)?;
        wire::write_value(w, out, &S_COMPUTE_PARTNER_OPENING_TOTALS_OUT)?;
        Ok(())
    })
}

static S_PARTNER_OPENING_TOTALS_INPUT_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_PARTNER_OPENING_TOTALS_INPUT_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `partnerOpeningTotalsInputKey` over the binary wire.
#[napi(js_name = "partnerOpeningTotalsInputKeyWire")]
pub fn partner_opening_totals_input_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PARTNER_OPENING_TOTALS_INPUT_KEY_0)?;
        let out = &port::partner_opening_totals_input_key(st)?;
        wire::write_value(w, out, &S_PARTNER_OPENING_TOTALS_INPUT_KEY_OUT)?;
        Ok(())
    })
}

static S_VAT_RATE_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_VAT_RATE_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `vatRateKey` over the binary wire.
#[napi(js_name = "vatRateKeyWire")]
pub fn vat_rate_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let rate: serde_json::Value = wire::read_value(r, &S_VAT_RATE_KEY_0)?;
        let out = &port::vat_rate_key(rate)?;
        wire::write_value(w, out, &S_VAT_RATE_KEY_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_VAT_BREAKDOWN_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT_BREAKDOWN_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT_BREAKDOWN_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeVatBreakdown` over the binary wire.
#[napi(js_name = "computeVatBreakdownWire")]
pub fn compute_vat_breakdown_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let items: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT_BREAKDOWN_0)?;
        let default_rate: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT_BREAKDOWN_1)?;
        let out = &port::compute_vat_breakdown(items, default_rate)?;
        wire::write_value(w, out, &S_COMPUTE_VAT_BREAKDOWN_OUT)?;
        Ok(())
    })
}

static S_GET_ACCOUNT_TURNOVER_0: wire::Schema = wire::Schema::Dyn;
static S_GET_ACCOUNT_TURNOVER_1: wire::Schema = wire::Schema::Dyn;
static S_GET_ACCOUNT_TURNOVER_2: wire::Schema = wire::Schema::Dyn;
static S_GET_ACCOUNT_TURNOVER_3: wire::Schema = wire::Schema::Dyn;
static S_GET_ACCOUNT_TURNOVER_OUT: wire::Schema = wire::Schema::Dyn;

/// `getAccountTurnover` over the binary wire.
#[napi(js_name = "getAccountTurnoverWire")]
pub fn get_account_turnover_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_GET_ACCOUNT_TURNOVER_0)?;
        let code: serde_json::Value = wire::read_value(r, &S_GET_ACCOUNT_TURNOVER_1)?;
        let from: serde_json::Value = wire::read_value(r, &S_GET_ACCOUNT_TURNOVER_2)?;
        let to: serde_json::Value = wire::read_value(r, &S_GET_ACCOUNT_TURNOVER_3)?;
        let out = &port::get_account_turnover(st, code, from, to)?;
        wire::write_value(w, out, &S_GET_ACCOUNT_TURNOVER_OUT)?;
        Ok(())
    })
}

static S_BUILD_PERIOD_CLOSE_ENTRIES_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PERIOD_CLOSE_ENTRIES_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PERIOD_CLOSE_ENTRIES_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PERIOD_CLOSE_ENTRIES_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildPeriodCloseEntries` over the binary wire.
#[napi(js_name = "buildPeriodCloseEntriesWire")]
pub fn build_period_close_entries_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_PERIOD_CLOSE_ENTRIES_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_PERIOD_CLOSE_ENTRIES_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_PERIOD_CLOSE_ENTRIES_2)?;
        let out = &port::build_period_close_entries(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_PERIOD_CLOSE_ENTRIES_OUT)?;
        Ok(())
    })
}

static S_IS_VOUCHER_IN_LOCKED_PERIOD_0: wire::Schema = wire::Schema::Dyn;
static S_IS_VOUCHER_IN_LOCKED_PERIOD_1: wire::Schema = wire::Schema::Dyn;
static S_IS_VOUCHER_IN_LOCKED_PERIOD_OUT: wire::Schema = wire::Schema::Dyn;

/// `isVoucherInLockedPeriod` over the binary wire.
#[napi(js_name = "isVoucherInLockedPeriodWire")]
pub fn is_voucher_in_locked_period_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_IS_VOUCHER_IN_LOCKED_PERIOD_0)?;
        let v: serde_json::Value = wire::read_value(r, &S_IS_VOUCHER_IN_LOCKED_PERIOD_1)?;
        let out = &port::is_voucher_in_locked_period(st, v)?;
        wire::write_value(w, out, &S_IS_VOUCHER_IN_LOCKED_PERIOD_OUT)?;
        Ok(())
    })
}

static S_GET_NON_DEDUCTIBLE_CASH_SETTLEMENTS_0: wire::Schema = wire::Schema::Dyn;
static S_GET_NON_DEDUCTIBLE_CASH_SETTLEMENTS_OUT: wire::Schema = wire::Schema::Dyn;

/// `getNonDeductibleCashSettlements` over the binary wire.
#[napi(js_name = "getNonDeductibleCashSettlementsWire")]
pub fn get_non_deductible_cash_settlements_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_GET_NON_DEDUCTIBLE_CASH_SETTLEMENTS_0)?;
        let out = &port::get_non_deductible_cash_settlements(st)?;
        wire::write_value(w, out, &S_GET_NON_DEDUCTIBLE_CASH_SETTLEMENTS_OUT)?;
        Ok(())
    })
}
