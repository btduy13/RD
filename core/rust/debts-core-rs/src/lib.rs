//! JS bindings for `debts-core.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `isUnmatchedDebt`.
#[napi(js_name = "isUnmatchedDebt")]
pub fn is_unmatched_debt(d: String) -> napi::Result<String> {
    run(move || {
        let d = crate::js::from_json(&d)?;
        let out = port::is_unmatched_debt(d)?;
        crate::js::to_json(&out)
    })
}

/// `unmatchedPartnerLabel`.
#[napi(js_name = "unmatchedPartnerLabel")]
pub fn unmatched_partner_label(id: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let out = port::unmatched_partner_label(id)?;
        crate::js::to_json(&out)
    })
}

/// `isPartnerAuditVoucher`.
#[napi(js_name = "isPartnerAuditVoucher")]
pub fn is_partner_audit_voucher(v: String) -> napi::Result<String> {
    run(move || {
        let v = crate::js::from_json(&v)?;
        let out = port::is_partner_audit_voucher(v)?;
        crate::js::to_json(&out)
    })
}

/// `createEmptyDebtCounters`.
#[napi(js_name = "createEmptyDebtCounters")]
pub fn create_empty_debt_counters() -> napi::Result<String> {
    run(move || {
        let out = port::create_empty_debt_counters()?;
        crate::js::to_json(&out)
    })
}

/// `getDebtOpeningBasis`.
#[napi(js_name = "getDebtOpeningBasis")]
pub fn get_debt_opening_basis(partner_type: String, op: String) -> napi::Result<String> {
    run(move || {
        let partner_type = crate::js::from_json(&partner_type)?;
        let op = crate::js::from_json(&op)?;
        let out = port::get_debt_opening_basis(partner_type, op)?;
        crate::js::to_json(&out)
    })
}

/// `accumulateDebtEntryLines`.
#[napi(js_name = "accumulateDebtEntryLines")]
pub fn accumulate_debt_entry_lines(
    e: String,
    counters: String,
    voucher_type: String,
) -> napi::Result<String> {
    run(move || {
        let e = crate::js::from_json(&e)?;
        let mut counters = crate::js::from_json(&counters)?;
        let voucher_type = crate::js::from_json(&voucher_type)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::accumulate_debt_entry_lines(e, &mut counters, voucher_type) {
                Ok(_) => (crate::js::undefined(), None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "1".to_string(),
            serde_json::to_value(&counters).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `hasGenuine331Activity`.
#[napi(js_name = "hasGenuine331Activity")]
pub fn has_genuine331_activity(
    basis: String,
    prior_counters: String,
    period_counters: String,
) -> napi::Result<String> {
    run(move || {
        let basis = crate::js::from_json(&basis)?;
        let prior_counters = crate::js::from_json(&prior_counters)?;
        let period_counters = crate::js::from_json(&period_counters)?;
        let out = port::has_genuine331_activity(basis, prior_counters, period_counters)?;
        crate::js::to_json(&out)
    })
}

/// `computeDebtSides`.
#[napi(js_name = "computeDebtSides")]
pub fn compute_debt_sides(
    initial_opening: String,
    prior_counters_raw: String,
    period_counters_raw: String,
    partner_type: String,
) -> napi::Result<String> {
    run(move || {
        let initial_opening = crate::js::from_json(&initial_opening)?;
        let prior_counters_raw = crate::js::from_json(&prior_counters_raw)?;
        let period_counters_raw = crate::js::from_json(&period_counters_raw)?;
        let partner_type = crate::js::from_json(&partner_type)?;
        let out = port::compute_debt_sides(
            initial_opening,
            prior_counters_raw,
            period_counters_raw,
            partner_type,
        )?;
        crate::js::to_json(&out)
    })
}

/// `inferPartnerDebtRole`.
#[napi(js_name = "inferPartnerDebtRole")]
pub fn infer_partner_debt_role(
    partner_type: String,
    has131: String,
    has331: String,
) -> napi::Result<String> {
    run(move || {
        let partner_type = crate::js::from_json(&partner_type)?;
        let has131 = crate::js::from_json(&has131)?;
        let has331 = crate::js::from_json(&has331)?;
        let out = port::infer_partner_debt_role(partner_type, has131, has331)?;
        crate::js::to_json(&out)
    })
}

/// `voucherDebtEntries`.
#[napi(js_name = "voucherDebtEntries")]
pub fn voucher_debt_entries(st: String, v: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let mut v = crate::js::from_json(&v)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::voucher_debt_entries(st, &mut v) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "1".to_string(),
            serde_json::to_value(&v).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `voucherLedgerAmounts`.
#[napi(js_name = "voucherLedgerAmounts")]
pub fn voucher_ledger_amounts(st: String, v: String, debt_role: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let mut v = crate::js::from_json(&v)?;
        let debt_role = crate::js::from_json(&debt_role)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::voucher_ledger_amounts(st, &mut v, debt_role) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "1".to_string(),
            serde_json::to_value(&v).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `priorDebtCountersFor`.
#[napi(js_name = "priorDebtCountersFor")]
pub fn prior_debt_counters_for(
    st: String,
    partner_id: String,
    partner_type: String,
    from_date: String,
) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let partner_type = crate::js::from_json(&partner_type)?;
        let from_date = crate::js::from_json(&from_date)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::prior_debt_counters_for(&mut st, partner_id, partner_type, from_date) {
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

/// `debtDateRangeFor`.
#[napi(js_name = "debtDateRangeFor")]
pub fn debt_date_range_for(
    period: String,
    month_value: String,
    year_value: String,
    start_value: String,
    end_value: String,
) -> napi::Result<String> {
    run(move || {
        let period = crate::js::from_json(&period)?;
        let month_value = crate::js::from_json(&month_value)?;
        let year_value = crate::js::from_json(&year_value)?;
        let start_value = crate::js::from_json(&start_value)?;
        let end_value = crate::js::from_json(&end_value)?;
        let out =
            port::debt_date_range_for(period, month_value, year_value, start_value, end_value)?;
        crate::js::to_json(&out)
    })
}

/// `partnerDebtBalances`.
#[napi(js_name = "partnerDebtBalances")]
pub fn partner_debt_balances(
    st: String,
    from_date: String,
    to_date: String,
) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let from_date = crate::js::from_json(&from_date)?;
        let to_date = crate::js::from_json(&to_date)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::partner_debt_balances(&mut st, from_date, to_date) {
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

/// `debtBalanceSize`.
#[napi(js_name = "debtBalanceSize")]
pub fn debt_balance_size(row: String) -> napi::Result<String> {
    run(move || {
        let row = crate::js::from_json(&row)?;
        let out = port::debt_balance_size(row)?;
        crate::js::to_json(&out)
    })
}

/// `classifyPartnerCategory`.
#[napi(js_name = "classifyPartnerCategory")]
pub fn classify_partner_category(partner: String) -> napi::Result<String> {
    run(move || {
        let partner = crate::js::from_json(&partner)?;
        let out = port::classify_partner_category(partner)?;
        crate::js::to_json(&out)
    })
}

/// `isDebtKpiReceivableRow`.
#[napi(js_name = "isDebtKpiReceivableRow")]
pub fn is_debt_kpi_receivable_row(d: String) -> napi::Result<String> {
    run(move || {
        let d = crate::js::from_json(&d)?;
        let out = port::is_debt_kpi_receivable_row(d)?;
        crate::js::to_json(&out)
    })
}

/// `getDebtKpiParts`.
#[napi(js_name = "getDebtKpiParts")]
pub fn get_debt_kpi_parts(d: String) -> napi::Result<String> {
    run(move || {
        let d = crate::js::from_json(&d)?;
        let out = port::get_debt_kpi_parts(d)?;
        crate::js::to_json(&out)
    })
}

/// `getPreviousIsoDate`.
#[napi(js_name = "getPreviousIsoDate")]
pub fn get_previous_iso_date(iso_date: String) -> napi::Result<String> {
    run(move || {
        let iso_date = crate::js::from_json(&iso_date)?;
        let out = port::get_previous_iso_date(iso_date)?;
        crate::js::to_json(&out)
    })
}

/// `ledgerNetDebitBalance`.
#[napi(js_name = "ledgerNetDebitBalance")]
pub fn ledger_net_debit_balance(
    st: String,
    acct_code: String,
    to_date: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let acct_code = crate::js::from_json(&acct_code)?;
        let to_date = crate::js::from_json(&to_date)?;
        let out = port::ledger_net_debit_balance(st, acct_code, to_date)?;
        crate::js::to_json(&out)
    })
}

/// `isBankPartner`.
#[napi(js_name = "isBankPartner")]
pub fn is_bank_partner(partner: String, partner_id: String) -> napi::Result<String> {
    run(move || {
        let partner = crate::js::from_json(&partner)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let out = port::is_bank_partner(partner, partner_id)?;
        crate::js::to_json(&out)
    })
}

/// `classifyCashWithoutDebt`.
#[napi(js_name = "classifyCashWithoutDebt")]
pub fn classify_cash_without_debt(
    r#type: String,
    accounts: String,
    partner: String,
    partner_id: String,
) -> napi::Result<String> {
    run(move || {
        let r#type = crate::js::from_json(&r#type)?;
        let accounts = crate::js::from_json(&accounts)?;
        let partner = crate::js::from_json(&partner)?;
        let partner_id = crate::js::from_json(&partner_id)?;
        let out = port::classify_cash_without_debt(r#type, accounts, partner, partner_id)?;
        crate::js::to_json(&out)
    })
}

/// `getDebtAuditDayNumber`.
#[napi(js_name = "getDebtAuditDayNumber")]
pub fn get_debt_audit_day_number(iso_date: String) -> napi::Result<String> {
    run(move || {
        let iso_date = crate::js::from_json(&iso_date)?;
        let out = port::get_debt_audit_day_number(iso_date)?;
        crate::js::to_json(&out)
    })
}

/// `debtOverviewStats`.
#[napi(js_name = "debtOverviewStats")]
pub fn debt_overview_stats(st: String, all_debts: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let all_debts = crate::js::from_json(&all_debts)?;
        let out = port::debt_overview_stats(st, all_debts)?;
        crate::js::to_json(&out)
    })
}

/// `debtBreakdownTotals`.
#[napi(js_name = "debtBreakdownTotals")]
pub fn debt_breakdown_totals(cats: String) -> napi::Result<String> {
    run(move || {
        let cats = crate::js::from_json(&cats)?;
        let out = port::debt_breakdown_totals(cats)?;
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

static S_IS_UNMATCHED_DEBT_0: wire::Schema = wire::Schema::Dyn;
static S_IS_UNMATCHED_DEBT_OUT: wire::Schema = wire::Schema::Dyn;

/// `isUnmatchedDebt` over the binary wire.
#[napi(js_name = "isUnmatchedDebtWire")]
pub fn is_unmatched_debt_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let d: serde_json::Value = wire::read_value(r, &S_IS_UNMATCHED_DEBT_0)?;
        let out = &port::is_unmatched_debt(d)?;
        wire::write_value(w, out, &S_IS_UNMATCHED_DEBT_OUT)?;
        Ok(())
    })
}

static S_UNMATCHED_PARTNER_LABEL_0: wire::Schema = wire::Schema::Dyn;
static S_UNMATCHED_PARTNER_LABEL_OUT: wire::Schema = wire::Schema::Dyn;

/// `unmatchedPartnerLabel` over the binary wire.
#[napi(js_name = "unmatchedPartnerLabelWire")]
pub fn unmatched_partner_label_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_UNMATCHED_PARTNER_LABEL_0)?;
        let out = &port::unmatched_partner_label(id)?;
        wire::write_value(w, out, &S_UNMATCHED_PARTNER_LABEL_OUT)?;
        Ok(())
    })
}

static S_IS_PARTNER_AUDIT_VOUCHER_0: wire::Schema = wire::Schema::Dyn;
static S_IS_PARTNER_AUDIT_VOUCHER_OUT: wire::Schema = wire::Schema::Dyn;

/// `isPartnerAuditVoucher` over the binary wire.
#[napi(js_name = "isPartnerAuditVoucherWire")]
pub fn is_partner_audit_voucher_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let v: serde_json::Value = wire::read_value(r, &S_IS_PARTNER_AUDIT_VOUCHER_0)?;
        let out = &port::is_partner_audit_voucher(v)?;
        wire::write_value(w, out, &S_IS_PARTNER_AUDIT_VOUCHER_OUT)?;
        Ok(())
    })
}

static S_CREATE_EMPTY_DEBT_COUNTERS_OUT: wire::Schema = wire::Schema::Dyn;

/// `createEmptyDebtCounters` over the binary wire.
#[napi(js_name = "createEmptyDebtCountersWire")]
pub fn create_empty_debt_counters_wire() -> napi::Result<f64> {
    wire_io(|_r, w| {
        let out = &port::create_empty_debt_counters()?;
        wire::write_value(w, out, &S_CREATE_EMPTY_DEBT_COUNTERS_OUT)?;
        Ok(())
    })
}

static S_GET_DEBT_OPENING_BASIS_0: wire::Schema = wire::Schema::Dyn;
static S_GET_DEBT_OPENING_BASIS_1: wire::Schema = wire::Schema::Dyn;
static S_GET_DEBT_OPENING_BASIS_OUT: wire::Schema = wire::Schema::Dyn;

/// `getDebtOpeningBasis` over the binary wire.
#[napi(js_name = "getDebtOpeningBasisWire")]
pub fn get_debt_opening_basis_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner_type: serde_json::Value = wire::read_value(r, &S_GET_DEBT_OPENING_BASIS_0)?;
        let op: serde_json::Value = wire::read_value(r, &S_GET_DEBT_OPENING_BASIS_1)?;
        let out = &port::get_debt_opening_basis(partner_type, op)?;
        wire::write_value(w, out, &S_GET_DEBT_OPENING_BASIS_OUT)?;
        Ok(())
    })
}

static S_HAS_GENUINE331_ACTIVITY_0: wire::Schema = wire::Schema::Dyn;
static S_HAS_GENUINE331_ACTIVITY_1: wire::Schema = wire::Schema::Dyn;
static S_HAS_GENUINE331_ACTIVITY_2: wire::Schema = wire::Schema::Dyn;
static S_HAS_GENUINE331_ACTIVITY_OUT: wire::Schema = wire::Schema::Dyn;

/// `hasGenuine331Activity` over the binary wire.
#[napi(js_name = "hasGenuine331ActivityWire")]
pub fn has_genuine331_activity_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let basis: serde_json::Value = wire::read_value(r, &S_HAS_GENUINE331_ACTIVITY_0)?;
        let prior_counters: serde_json::Value = wire::read_value(r, &S_HAS_GENUINE331_ACTIVITY_1)?;
        let period_counters: serde_json::Value = wire::read_value(r, &S_HAS_GENUINE331_ACTIVITY_2)?;
        let out = &port::has_genuine331_activity(basis, prior_counters, period_counters)?;
        wire::write_value(w, out, &S_HAS_GENUINE331_ACTIVITY_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_DEBT_SIDES_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_DEBT_SIDES_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_DEBT_SIDES_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_DEBT_SIDES_3: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_DEBT_SIDES_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeDebtSides` over the binary wire.
#[napi(js_name = "computeDebtSidesWire")]
pub fn compute_debt_sides_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let initial_opening: serde_json::Value = wire::read_value(r, &S_COMPUTE_DEBT_SIDES_0)?;
        let prior_counters_raw: serde_json::Value = wire::read_value(r, &S_COMPUTE_DEBT_SIDES_1)?;
        let period_counters_raw: serde_json::Value = wire::read_value(r, &S_COMPUTE_DEBT_SIDES_2)?;
        let partner_type: serde_json::Value = wire::read_value(r, &S_COMPUTE_DEBT_SIDES_3)?;
        let out = &port::compute_debt_sides(
            initial_opening,
            prior_counters_raw,
            period_counters_raw,
            partner_type,
        )?;
        wire::write_value(w, out, &S_COMPUTE_DEBT_SIDES_OUT)?;
        Ok(())
    })
}

static S_INFER_PARTNER_DEBT_ROLE_0: wire::Schema = wire::Schema::Dyn;
static S_INFER_PARTNER_DEBT_ROLE_1: wire::Schema = wire::Schema::Dyn;
static S_INFER_PARTNER_DEBT_ROLE_2: wire::Schema = wire::Schema::Dyn;
static S_INFER_PARTNER_DEBT_ROLE_OUT: wire::Schema = wire::Schema::Dyn;

/// `inferPartnerDebtRole` over the binary wire.
#[napi(js_name = "inferPartnerDebtRoleWire")]
pub fn infer_partner_debt_role_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner_type: serde_json::Value = wire::read_value(r, &S_INFER_PARTNER_DEBT_ROLE_0)?;
        let has131: serde_json::Value = wire::read_value(r, &S_INFER_PARTNER_DEBT_ROLE_1)?;
        let has331: serde_json::Value = wire::read_value(r, &S_INFER_PARTNER_DEBT_ROLE_2)?;
        let out = &port::infer_partner_debt_role(partner_type, has131, has331)?;
        wire::write_value(w, out, &S_INFER_PARTNER_DEBT_ROLE_OUT)?;
        Ok(())
    })
}

static S_DEBT_DATE_RANGE_FOR_0: wire::Schema = wire::Schema::Dyn;
static S_DEBT_DATE_RANGE_FOR_1: wire::Schema = wire::Schema::Dyn;
static S_DEBT_DATE_RANGE_FOR_2: wire::Schema = wire::Schema::Dyn;
static S_DEBT_DATE_RANGE_FOR_3: wire::Schema = wire::Schema::Dyn;
static S_DEBT_DATE_RANGE_FOR_4: wire::Schema = wire::Schema::Dyn;
static S_DEBT_DATE_RANGE_FOR_OUT: wire::Schema = wire::Schema::Dyn;

/// `debtDateRangeFor` over the binary wire.
#[napi(js_name = "debtDateRangeForWire")]
pub fn debt_date_range_for_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let period: serde_json::Value = wire::read_value(r, &S_DEBT_DATE_RANGE_FOR_0)?;
        let month_value: serde_json::Value = wire::read_value(r, &S_DEBT_DATE_RANGE_FOR_1)?;
        let year_value: serde_json::Value = wire::read_value(r, &S_DEBT_DATE_RANGE_FOR_2)?;
        let start_value: serde_json::Value = wire::read_value(r, &S_DEBT_DATE_RANGE_FOR_3)?;
        let end_value: serde_json::Value = wire::read_value(r, &S_DEBT_DATE_RANGE_FOR_4)?;
        let out =
            &port::debt_date_range_for(period, month_value, year_value, start_value, end_value)?;
        wire::write_value(w, out, &S_DEBT_DATE_RANGE_FOR_OUT)?;
        Ok(())
    })
}

static S_DEBT_BALANCE_SIZE_0: wire::Schema = wire::Schema::Dyn;
static S_DEBT_BALANCE_SIZE_OUT: wire::Schema = wire::Schema::Dyn;

/// `debtBalanceSize` over the binary wire.
#[napi(js_name = "debtBalanceSizeWire")]
pub fn debt_balance_size_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let row: serde_json::Value = wire::read_value(r, &S_DEBT_BALANCE_SIZE_0)?;
        let out = &port::debt_balance_size(row)?;
        wire::write_value(w, out, &S_DEBT_BALANCE_SIZE_OUT)?;
        Ok(())
    })
}

static S_CLASSIFY_PARTNER_CATEGORY_0: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_PARTNER_CATEGORY_OUT: wire::Schema = wire::Schema::Dyn;

/// `classifyPartnerCategory` over the binary wire.
#[napi(js_name = "classifyPartnerCategoryWire")]
pub fn classify_partner_category_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner: serde_json::Value = wire::read_value(r, &S_CLASSIFY_PARTNER_CATEGORY_0)?;
        let out = &port::classify_partner_category(partner)?;
        wire::write_value(w, out, &S_CLASSIFY_PARTNER_CATEGORY_OUT)?;
        Ok(())
    })
}

static S_IS_DEBT_KPI_RECEIVABLE_ROW_0: wire::Schema = wire::Schema::Dyn;
static S_IS_DEBT_KPI_RECEIVABLE_ROW_OUT: wire::Schema = wire::Schema::Dyn;

/// `isDebtKpiReceivableRow` over the binary wire.
#[napi(js_name = "isDebtKpiReceivableRowWire")]
pub fn is_debt_kpi_receivable_row_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let d: serde_json::Value = wire::read_value(r, &S_IS_DEBT_KPI_RECEIVABLE_ROW_0)?;
        let out = &port::is_debt_kpi_receivable_row(d)?;
        wire::write_value(w, out, &S_IS_DEBT_KPI_RECEIVABLE_ROW_OUT)?;
        Ok(())
    })
}

static S_GET_DEBT_KPI_PARTS_0: wire::Schema = wire::Schema::Dyn;
static S_GET_DEBT_KPI_PARTS_OUT: wire::Schema = wire::Schema::Dyn;

/// `getDebtKpiParts` over the binary wire.
#[napi(js_name = "getDebtKpiPartsWire")]
pub fn get_debt_kpi_parts_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let d: serde_json::Value = wire::read_value(r, &S_GET_DEBT_KPI_PARTS_0)?;
        let out = &port::get_debt_kpi_parts(d)?;
        wire::write_value(w, out, &S_GET_DEBT_KPI_PARTS_OUT)?;
        Ok(())
    })
}

static S_GET_PREVIOUS_ISO_DATE_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PREVIOUS_ISO_DATE_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPreviousIsoDate` over the binary wire.
#[napi(js_name = "getPreviousIsoDateWire")]
pub fn get_previous_iso_date_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let iso_date: serde_json::Value = wire::read_value(r, &S_GET_PREVIOUS_ISO_DATE_0)?;
        let out = &port::get_previous_iso_date(iso_date)?;
        wire::write_value(w, out, &S_GET_PREVIOUS_ISO_DATE_OUT)?;
        Ok(())
    })
}

static S_LEDGER_NET_DEBIT_BALANCE_0: wire::Schema = wire::Schema::Dyn;
static S_LEDGER_NET_DEBIT_BALANCE_1: wire::Schema = wire::Schema::Dyn;
static S_LEDGER_NET_DEBIT_BALANCE_2: wire::Schema = wire::Schema::Dyn;
static S_LEDGER_NET_DEBIT_BALANCE_OUT: wire::Schema = wire::Schema::Dyn;

/// `ledgerNetDebitBalance` over the binary wire.
#[napi(js_name = "ledgerNetDebitBalanceWire")]
pub fn ledger_net_debit_balance_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_LEDGER_NET_DEBIT_BALANCE_0)?;
        let acct_code: serde_json::Value = wire::read_value(r, &S_LEDGER_NET_DEBIT_BALANCE_1)?;
        let to_date: serde_json::Value = wire::read_value(r, &S_LEDGER_NET_DEBIT_BALANCE_2)?;
        let out = &port::ledger_net_debit_balance(st, acct_code, to_date)?;
        wire::write_value(w, out, &S_LEDGER_NET_DEBIT_BALANCE_OUT)?;
        Ok(())
    })
}

static S_IS_BANK_PARTNER_0: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_PARTNER_1: wire::Schema = wire::Schema::Dyn;
static S_IS_BANK_PARTNER_OUT: wire::Schema = wire::Schema::Dyn;

/// `isBankPartner` over the binary wire.
#[napi(js_name = "isBankPartnerWire")]
pub fn is_bank_partner_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partner: serde_json::Value = wire::read_value(r, &S_IS_BANK_PARTNER_0)?;
        let partner_id: serde_json::Value = wire::read_value(r, &S_IS_BANK_PARTNER_1)?;
        let out = &port::is_bank_partner(partner, partner_id)?;
        wire::write_value(w, out, &S_IS_BANK_PARTNER_OUT)?;
        Ok(())
    })
}

static S_CLASSIFY_CASH_WITHOUT_DEBT_0: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_CASH_WITHOUT_DEBT_1: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_CASH_WITHOUT_DEBT_2: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_CASH_WITHOUT_DEBT_3: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_CASH_WITHOUT_DEBT_OUT: wire::Schema = wire::Schema::Dyn;

/// `classifyCashWithoutDebt` over the binary wire.
#[napi(js_name = "classifyCashWithoutDebtWire")]
pub fn classify_cash_without_debt_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let r#type: serde_json::Value = wire::read_value(r, &S_CLASSIFY_CASH_WITHOUT_DEBT_0)?;
        let accounts: serde_json::Value = wire::read_value(r, &S_CLASSIFY_CASH_WITHOUT_DEBT_1)?;
        let partner: serde_json::Value = wire::read_value(r, &S_CLASSIFY_CASH_WITHOUT_DEBT_2)?;
        let partner_id: serde_json::Value = wire::read_value(r, &S_CLASSIFY_CASH_WITHOUT_DEBT_3)?;
        let out = &port::classify_cash_without_debt(r#type, accounts, partner, partner_id)?;
        wire::write_value(w, out, &S_CLASSIFY_CASH_WITHOUT_DEBT_OUT)?;
        Ok(())
    })
}

static S_GET_DEBT_AUDIT_DAY_NUMBER_0: wire::Schema = wire::Schema::Dyn;
static S_GET_DEBT_AUDIT_DAY_NUMBER_OUT: wire::Schema = wire::Schema::Dyn;

/// `getDebtAuditDayNumber` over the binary wire.
#[napi(js_name = "getDebtAuditDayNumberWire")]
pub fn get_debt_audit_day_number_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let iso_date: serde_json::Value = wire::read_value(r, &S_GET_DEBT_AUDIT_DAY_NUMBER_0)?;
        let out = &port::get_debt_audit_day_number(iso_date)?;
        wire::write_value(w, out, &S_GET_DEBT_AUDIT_DAY_NUMBER_OUT)?;
        Ok(())
    })
}

static S_DEBT_OVERVIEW_STATS_0: wire::Schema = wire::Schema::Dyn;
static S_DEBT_OVERVIEW_STATS_1: wire::Schema = wire::Schema::Dyn;
static S_DEBT_OVERVIEW_STATS_OUT: wire::Schema = wire::Schema::Dyn;

/// `debtOverviewStats` over the binary wire.
#[napi(js_name = "debtOverviewStatsWire")]
pub fn debt_overview_stats_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_DEBT_OVERVIEW_STATS_0)?;
        let all_debts: serde_json::Value = wire::read_value(r, &S_DEBT_OVERVIEW_STATS_1)?;
        let out = &port::debt_overview_stats(st, all_debts)?;
        wire::write_value(w, out, &S_DEBT_OVERVIEW_STATS_OUT)?;
        Ok(())
    })
}

static S_DEBT_BREAKDOWN_TOTALS_0: wire::Schema = wire::Schema::Dyn;
static S_DEBT_BREAKDOWN_TOTALS_OUT: wire::Schema = wire::Schema::Dyn;

/// `debtBreakdownTotals` over the binary wire.
#[napi(js_name = "debtBreakdownTotalsWire")]
pub fn debt_breakdown_totals_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let cats: serde_json::Value = wire::read_value(r, &S_DEBT_BREAKDOWN_TOTALS_0)?;
        let out = &port::debt_breakdown_totals(cats)?;
        wire::write_value(w, out, &S_DEBT_BREAKDOWN_TOTALS_OUT)?;
        Ok(())
    })
}
