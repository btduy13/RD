//! JS bindings for `tax-reports-core.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `taxReportPeriod`.
#[napi(js_name = "taxReportPeriod")]
pub fn tax_report_period(kind: String, year: String, n: String) -> napi::Result<String> {
    run(move || {
        let kind = crate::js::from_json(&kind)?;
        let year = crate::js::from_json(&year)?;
        let n = crate::js::from_json(&n)?;
        let out = port::tax_report_period(kind, year, n)?;
        crate::js::to_json(&out)
    })
}

/// `shiftTaxReportPeriod`.
#[napi(js_name = "shiftTaxReportPeriod")]
pub fn shift_tax_report_period(p: String, delta: String) -> napi::Result<String> {
    run(move || {
        let p = crate::js::from_json(&p)?;
        let delta = crate::js::from_json(&delta)?;
        let out = port::shift_tax_report_period(p, delta)?;
        crate::js::to_json(&out)
    })
}

/// `buildVatInvoiceList`.
#[napi(js_name = "buildVatInvoiceList")]
pub fn build_vat_invoice_list(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_vat_invoice_list(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `computeVat01`.
#[napi(js_name = "computeVat01")]
pub fn compute_vat01(st: String, from: String, to: String, inputs: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let inputs = crate::js::from_json(&inputs)?;
        let out = port::compute_vat01(st, from, to, inputs)?;
        crate::js::to_json(&out)
    })
}

/// `suggestVatCarryForward`.
#[napi(js_name = "suggestVatCarryForward")]
pub fn suggest_vat_carry_forward(st: String, period: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let period = crate::js::from_json(&period)?;
        let out = port::suggest_vat_carry_forward(st, period)?;
        crate::js::to_json(&out)
    })
}

/// `buildVatReductionAppendix`.
#[napi(js_name = "buildVatReductionAppendix")]
pub fn build_vat_reduction_appendix(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_vat_reduction_appendix(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `computeProfitLoss`.
#[napi(js_name = "computeProfitLoss")]
pub fn compute_profit_loss(
    st: String,
    from: String,
    to: String,
    exclude_id: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let exclude_id = crate::js::from_json(&exclude_id)?;
        let out = port::compute_profit_loss(st, from, to, exclude_id)?;
        crate::js::to_json(&out)
    })
}

/// `computeCitEstimate`.
#[napi(js_name = "computeCitEstimate")]
pub fn compute_cit_estimate(st: String, year: String, quarter: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let year = crate::js::from_json(&year)?;
        let quarter = crate::js::from_json(&quarter)?;
        let out = port::compute_cit_estimate(st, year, quarter)?;
        crate::js::to_json(&out)
    })
}

/// `buildCitProvisionVoucher`.
#[napi(js_name = "buildCitProvisionVoucher")]
pub fn build_cit_provision_voucher(
    st: String,
    year: String,
    quarter: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let year = crate::js::from_json(&year)?;
        let quarter = crate::js::from_json(&quarter)?;
        let out = port::build_cit_provision_voucher(st, year, quarter)?;
        crate::js::to_json(&out)
    })
}

/// `buildPeriodCloseVoucher`.
#[napi(js_name = "buildPeriodCloseVoucher")]
pub fn build_period_close_voucher(from: String, to: String) -> napi::Result<String> {
    run(move || {
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_period_close_voucher(from, to)?;
        crate::js::to_json(&out)
    })
}

/// `trClosingNets`.
#[napi(js_name = "trClosingNets")]
pub fn tr_closing_nets(st: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let to = crate::js::from_json(&to)?;
        let out = port::tr_closing_nets(st, to)?;
        crate::js::to_json(&out)
    })
}

/// `buildBalanceSheet`.
#[napi(js_name = "buildBalanceSheet")]
pub fn build_balance_sheet(st: String, to: String) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let to = crate::js::from_json(&to)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::build_balance_sheet(&mut st, to) {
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

/// `buildIncomeStatement`.
#[napi(js_name = "buildIncomeStatement")]
pub fn build_income_statement(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_income_statement(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `buildCashFlowStatement`.
#[napi(js_name = "buildCashFlowStatement")]
pub fn build_cash_flow_statement(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_cash_flow_statement(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `buildAccountBalanceTable`.
#[napi(js_name = "buildAccountBalanceTable")]
pub fn build_account_balance_table(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_account_balance_table(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `buildFinancialNotes`.
#[napi(js_name = "buildFinancialNotes")]
pub fn build_financial_notes(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::build_financial_notes(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `trMoney`.
#[napi(js_name = "trMoney")]
pub fn tr_money(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::tr_money(value)?;
        crate::js::to_json(&out)
    })
}

/// `trDmy`.
#[napi(js_name = "trDmy")]
pub fn tr_dmy(iso: String) -> napi::Result<String> {
    run(move || {
        let iso = crate::js::from_json(&iso)?;
        let out = port::tr_dmy(iso)?;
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

static S_TAX_REPORT_PERIOD_0: wire::Schema = wire::Schema::Dyn;
static S_TAX_REPORT_PERIOD_1: wire::Schema = wire::Schema::Dyn;
static S_TAX_REPORT_PERIOD_2: wire::Schema = wire::Schema::Dyn;
static S_TAX_REPORT_PERIOD_OUT: wire::Schema = wire::Schema::Dyn;

/// `taxReportPeriod` over the binary wire.
#[napi(js_name = "taxReportPeriodWire")]
pub fn tax_report_period_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let kind: serde_json::Value = wire::read_value(r, &S_TAX_REPORT_PERIOD_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_TAX_REPORT_PERIOD_1)?;
        let n: serde_json::Value = wire::read_value(r, &S_TAX_REPORT_PERIOD_2)?;
        let out = &port::tax_report_period(kind, year, n)?;
        wire::write_value(w, out, &S_TAX_REPORT_PERIOD_OUT)?;
        Ok(())
    })
}

static S_SHIFT_TAX_REPORT_PERIOD_0: wire::Schema = wire::Schema::Dyn;
static S_SHIFT_TAX_REPORT_PERIOD_1: wire::Schema = wire::Schema::Dyn;
static S_SHIFT_TAX_REPORT_PERIOD_OUT: wire::Schema = wire::Schema::Dyn;

/// `shiftTaxReportPeriod` over the binary wire.
#[napi(js_name = "shiftTaxReportPeriodWire")]
pub fn shift_tax_report_period_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let p: serde_json::Value = wire::read_value(r, &S_SHIFT_TAX_REPORT_PERIOD_0)?;
        let delta: serde_json::Value = wire::read_value(r, &S_SHIFT_TAX_REPORT_PERIOD_1)?;
        let out = &port::shift_tax_report_period(p, delta)?;
        wire::write_value(w, out, &S_SHIFT_TAX_REPORT_PERIOD_OUT)?;
        Ok(())
    })
}

static S_BUILD_VAT_INVOICE_LIST_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_INVOICE_LIST_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_INVOICE_LIST_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_INVOICE_LIST_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildVatInvoiceList` over the binary wire.
#[napi(js_name = "buildVatInvoiceListWire")]
pub fn build_vat_invoice_list_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_INVOICE_LIST_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_INVOICE_LIST_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_INVOICE_LIST_2)?;
        let out = &port::build_vat_invoice_list(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_VAT_INVOICE_LIST_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_VAT01_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT01_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT01_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT01_3: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_VAT01_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeVat01` over the binary wire.
#[napi(js_name = "computeVat01Wire")]
pub fn compute_vat01_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT01_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT01_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT01_2)?;
        let inputs: serde_json::Value = wire::read_value(r, &S_COMPUTE_VAT01_3)?;
        let out = &port::compute_vat01(st, from, to, inputs)?;
        wire::write_value(w, out, &S_COMPUTE_VAT01_OUT)?;
        Ok(())
    })
}

static S_SUGGEST_VAT_CARRY_FORWARD_0: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_VAT_CARRY_FORWARD_1: wire::Schema = wire::Schema::Dyn;
static S_SUGGEST_VAT_CARRY_FORWARD_OUT: wire::Schema = wire::Schema::Dyn;

/// `suggestVatCarryForward` over the binary wire.
#[napi(js_name = "suggestVatCarryForwardWire")]
pub fn suggest_vat_carry_forward_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_SUGGEST_VAT_CARRY_FORWARD_0)?;
        let period: serde_json::Value = wire::read_value(r, &S_SUGGEST_VAT_CARRY_FORWARD_1)?;
        let out = &port::suggest_vat_carry_forward(st, period)?;
        wire::write_value(w, out, &S_SUGGEST_VAT_CARRY_FORWARD_OUT)?;
        Ok(())
    })
}

static S_BUILD_VAT_REDUCTION_APPENDIX_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_REDUCTION_APPENDIX_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_REDUCTION_APPENDIX_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_VAT_REDUCTION_APPENDIX_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildVatReductionAppendix` over the binary wire.
#[napi(js_name = "buildVatReductionAppendixWire")]
pub fn build_vat_reduction_appendix_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_REDUCTION_APPENDIX_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_REDUCTION_APPENDIX_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_VAT_REDUCTION_APPENDIX_2)?;
        let out = &port::build_vat_reduction_appendix(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_VAT_REDUCTION_APPENDIX_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_PROFIT_LOSS_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PROFIT_LOSS_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PROFIT_LOSS_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PROFIT_LOSS_3: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PROFIT_LOSS_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeProfitLoss` over the binary wire.
#[napi(js_name = "computeProfitLossWire")]
pub fn compute_profit_loss_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_COMPUTE_PROFIT_LOSS_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_COMPUTE_PROFIT_LOSS_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_COMPUTE_PROFIT_LOSS_2)?;
        let exclude_id: serde_json::Value = wire::read_value(r, &S_COMPUTE_PROFIT_LOSS_3)?;
        let out = &port::compute_profit_loss(st, from, to, exclude_id)?;
        wire::write_value(w, out, &S_COMPUTE_PROFIT_LOSS_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_CIT_ESTIMATE_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_CIT_ESTIMATE_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_CIT_ESTIMATE_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_CIT_ESTIMATE_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeCitEstimate` over the binary wire.
#[napi(js_name = "computeCitEstimateWire")]
pub fn compute_cit_estimate_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_COMPUTE_CIT_ESTIMATE_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_COMPUTE_CIT_ESTIMATE_1)?;
        let quarter: serde_json::Value = wire::read_value(r, &S_COMPUTE_CIT_ESTIMATE_2)?;
        let out = &port::compute_cit_estimate(st, year, quarter)?;
        wire::write_value(w, out, &S_COMPUTE_CIT_ESTIMATE_OUT)?;
        Ok(())
    })
}

static S_BUILD_CIT_PROVISION_VOUCHER_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CIT_PROVISION_VOUCHER_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CIT_PROVISION_VOUCHER_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CIT_PROVISION_VOUCHER_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildCitProvisionVoucher` over the binary wire.
#[napi(js_name = "buildCitProvisionVoucherWire")]
pub fn build_cit_provision_voucher_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_CIT_PROVISION_VOUCHER_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_BUILD_CIT_PROVISION_VOUCHER_1)?;
        let quarter: serde_json::Value = wire::read_value(r, &S_BUILD_CIT_PROVISION_VOUCHER_2)?;
        let out = &port::build_cit_provision_voucher(st, year, quarter)?;
        wire::write_value(w, out, &S_BUILD_CIT_PROVISION_VOUCHER_OUT)?;
        Ok(())
    })
}

static S_BUILD_PERIOD_CLOSE_VOUCHER_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PERIOD_CLOSE_VOUCHER_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PERIOD_CLOSE_VOUCHER_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildPeriodCloseVoucher` over the binary wire.
#[napi(js_name = "buildPeriodCloseVoucherWire")]
pub fn build_period_close_voucher_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_PERIOD_CLOSE_VOUCHER_0)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_PERIOD_CLOSE_VOUCHER_1)?;
        let out = &port::build_period_close_voucher(from, to)?;
        wire::write_value(w, out, &S_BUILD_PERIOD_CLOSE_VOUCHER_OUT)?;
        Ok(())
    })
}

static S_TR_CLOSING_NETS_0: wire::Schema = wire::Schema::Dyn;
static S_TR_CLOSING_NETS_1: wire::Schema = wire::Schema::Dyn;
static S_TR_CLOSING_NETS_OUT: wire::Schema = wire::Schema::Dyn;

/// `trClosingNets` over the binary wire.
#[napi(js_name = "trClosingNetsWire")]
pub fn tr_closing_nets_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_TR_CLOSING_NETS_0)?;
        let to: serde_json::Value = wire::read_value(r, &S_TR_CLOSING_NETS_1)?;
        let out = &port::tr_closing_nets(st, to)?;
        wire::write_value(w, out, &S_TR_CLOSING_NETS_OUT)?;
        Ok(())
    })
}

static S_BUILD_INCOME_STATEMENT_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_INCOME_STATEMENT_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_INCOME_STATEMENT_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_INCOME_STATEMENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildIncomeStatement` over the binary wire.
#[napi(js_name = "buildIncomeStatementWire")]
pub fn build_income_statement_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_INCOME_STATEMENT_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_INCOME_STATEMENT_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_INCOME_STATEMENT_2)?;
        let out = &port::build_income_statement(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_INCOME_STATEMENT_OUT)?;
        Ok(())
    })
}

static S_BUILD_CASH_FLOW_STATEMENT_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CASH_FLOW_STATEMENT_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CASH_FLOW_STATEMENT_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_CASH_FLOW_STATEMENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildCashFlowStatement` over the binary wire.
#[napi(js_name = "buildCashFlowStatementWire")]
pub fn build_cash_flow_statement_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_CASH_FLOW_STATEMENT_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_CASH_FLOW_STATEMENT_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_CASH_FLOW_STATEMENT_2)?;
        let out = &port::build_cash_flow_statement(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_CASH_FLOW_STATEMENT_OUT)?;
        Ok(())
    })
}

static S_BUILD_ACCOUNT_BALANCE_TABLE_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_ACCOUNT_BALANCE_TABLE_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_ACCOUNT_BALANCE_TABLE_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_ACCOUNT_BALANCE_TABLE_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildAccountBalanceTable` over the binary wire.
#[napi(js_name = "buildAccountBalanceTableWire")]
pub fn build_account_balance_table_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_ACCOUNT_BALANCE_TABLE_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_ACCOUNT_BALANCE_TABLE_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_ACCOUNT_BALANCE_TABLE_2)?;
        let out = &port::build_account_balance_table(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_ACCOUNT_BALANCE_TABLE_OUT)?;
        Ok(())
    })
}

static S_BUILD_FINANCIAL_NOTES_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_FINANCIAL_NOTES_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_FINANCIAL_NOTES_2: wire::Schema = wire::Schema::Dyn;
static S_BUILD_FINANCIAL_NOTES_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildFinancialNotes` over the binary wire.
#[napi(js_name = "buildFinancialNotesWire")]
pub fn build_financial_notes_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_BUILD_FINANCIAL_NOTES_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_BUILD_FINANCIAL_NOTES_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_BUILD_FINANCIAL_NOTES_2)?;
        let out = &port::build_financial_notes(st, from, to)?;
        wire::write_value(w, out, &S_BUILD_FINANCIAL_NOTES_OUT)?;
        Ok(())
    })
}

static S_TR_MONEY_0: wire::Schema = wire::Schema::Dyn;
static S_TR_MONEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `trMoney` over the binary wire.
#[napi(js_name = "trMoneyWire")]
pub fn tr_money_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_TR_MONEY_0)?;
        let out = &port::tr_money(value)?;
        wire::write_value(w, out, &S_TR_MONEY_OUT)?;
        Ok(())
    })
}

static S_TR_DMY_0: wire::Schema = wire::Schema::Dyn;
static S_TR_DMY_OUT: wire::Schema = wire::Schema::Dyn;

/// `trDmy` over the binary wire.
#[napi(js_name = "trDmyWire")]
pub fn tr_dmy_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let iso: serde_json::Value = wire::read_value(r, &S_TR_DMY_0)?;
        let out = &port::tr_dmy(iso)?;
        wire::write_value(w, out, &S_TR_DMY_OUT)?;
        Ok(())
    })
}
