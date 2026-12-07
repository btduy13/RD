//! JS bindings for `payroll-calc.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `computePit`.
#[napi(js_name = "computePit")]
pub fn compute_pit(taxable: String, pay_date: String, months: String) -> napi::Result<String> {
    run(move || {
        let taxable = crate::js::from_json(&taxable)?;
        let pay_date = crate::js::from_json(&pay_date)?;
        let months = crate::js::from_json(&months)?;
        let out = port::compute_pit(taxable, pay_date, months)?;
        crate::js::to_json(&out)
    })
}

/// `computeInsurance`.
#[napi(js_name = "computeInsurance")]
pub fn compute_insurance(
    ins_salary: String,
    region: String,
    date: String,
    opts: String,
) -> napi::Result<String> {
    run(move || {
        let ins_salary = crate::js::from_json(&ins_salary)?;
        let region = crate::js::from_json(&region)?;
        let date = crate::js::from_json(&date)?;
        let opts = crate::js::from_json(&opts)?;
        let out = port::compute_insurance(ins_salary, region, date, opts)?;
        crate::js::to_json(&out)
    })
}

/// `computePayslip`.
#[napi(js_name = "computePayslip")]
pub fn compute_payslip(employee: String, arg1: String) -> napi::Result<String> {
    run(move || {
        let employee = crate::js::from_json(&employee)?;
        let arg1 = crate::js::from_json(&arg1)?;
        let out = port::compute_payslip(employee, arg1)?;
        crate::js::to_json(&out)
    })
}

/// `buildPayrollEntries`.
#[napi(js_name = "buildPayrollEntries")]
pub fn build_payroll_entries(payroll: String, std: String) -> napi::Result<String> {
    run(move || {
        let payroll = crate::js::from_json(&payroll)?;
        let std = crate::js::from_json(&std)?;
        let out = port::build_payroll_entries(payroll, std)?;
        crate::js::to_json(&out)
    })
}

/// `computeAnnualSettlement`.
#[napi(js_name = "computeAnnualSettlement")]
pub fn compute_annual_settlement(
    employee: String,
    lines: String,
    year: String,
) -> napi::Result<String> {
    run(move || {
        let employee = crate::js::from_json(&employee)?;
        let lines = crate::js::from_json(&lines)?;
        let year = crate::js::from_json(&year)?;
        let out = port::compute_annual_settlement(employee, lines, year)?;
        crate::js::to_json(&out)
    })
}

/// `computePayrollLine`.
#[napi(js_name = "computePayrollLine")]
pub fn compute_payroll_line(
    st: String,
    line: String,
    pay_date: String,
    period: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let line = crate::js::from_json(&line)?;
        let pay_date = crate::js::from_json(&pay_date)?;
        let period = crate::js::from_json(&period)?;
        let out = port::compute_payroll_line(st, line, pay_date, period)?;
        crate::js::to_json(&out)
    })
}

/// `payrollLinesPaidBetween`.
#[napi(js_name = "payrollLinesPaidBetween")]
pub fn payroll_lines_paid_between(st: String, from: String, to: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let from = crate::js::from_json(&from)?;
        let to = crate::js::from_json(&to)?;
        let out = port::payroll_lines_paid_between(st, from, to)?;
        crate::js::to_json(&out)
    })
}

/// `findPayrollEmployee`.
#[napi(js_name = "findPayrollEmployee")]
pub fn find_payroll_employee(st: String, id: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let id = crate::js::from_json(&id)?;
        let out = port::find_payroll_employee(st, id)?;
        crate::js::to_json(&out)
    })
}

/// `payrollQuarterSummaryAoa`.
#[napi(js_name = "payrollQuarterSummaryAoa")]
pub fn payroll_quarter_summary_aoa(st: String, year: String, q: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let year = crate::js::from_json(&year)?;
        let q = crate::js::from_json(&q)?;
        let out = port::payroll_quarter_summary_aoa(st, year, q)?;
        crate::js::to_json(&out)
    })
}

/// `payrollAnnualSettlementAoa`.
#[napi(js_name = "payrollAnnualSettlementAoa")]
pub fn payroll_annual_settlement_aoa(st: String, year: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let year = crate::js::from_json(&year)?;
        let out = port::payroll_annual_settlement_aoa(st, year)?;
        crate::js::to_json(&out)
    })
}

/// `payrollSheetAoa`.
#[napi(js_name = "payrollSheetAoa")]
pub fn payroll_sheet_aoa(p: String) -> napi::Result<String> {
    run(move || {
        let p = crate::js::from_json(&p)?;
        let out = port::payroll_sheet_aoa(p)?;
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

static S_COMPUTE_PIT_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PIT_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PIT_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PIT_OUT: wire::Schema = wire::Schema::Dyn;

/// `computePit` over the binary wire.
#[napi(js_name = "computePitWire")]
pub fn compute_pit_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let taxable: serde_json::Value = wire::read_value(r, &S_COMPUTE_PIT_0)?;
        let pay_date: serde_json::Value = wire::read_value(r, &S_COMPUTE_PIT_1)?;
        let months: serde_json::Value = wire::read_value(r, &S_COMPUTE_PIT_2)?;
        let out = &port::compute_pit(taxable, pay_date, months)?;
        wire::write_value(w, out, &S_COMPUTE_PIT_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_INSURANCE_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_INSURANCE_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_INSURANCE_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_INSURANCE_3: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_INSURANCE_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeInsurance` over the binary wire.
#[napi(js_name = "computeInsuranceWire")]
pub fn compute_insurance_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let ins_salary: serde_json::Value = wire::read_value(r, &S_COMPUTE_INSURANCE_0)?;
        let region: serde_json::Value = wire::read_value(r, &S_COMPUTE_INSURANCE_1)?;
        let date: serde_json::Value = wire::read_value(r, &S_COMPUTE_INSURANCE_2)?;
        let opts: serde_json::Value = wire::read_value(r, &S_COMPUTE_INSURANCE_3)?;
        let out = &port::compute_insurance(ins_salary, region, date, opts)?;
        wire::write_value(w, out, &S_COMPUTE_INSURANCE_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_PAYSLIP_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYSLIP_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYSLIP_OUT: wire::Schema = wire::Schema::Dyn;

/// `computePayslip` over the binary wire.
#[napi(js_name = "computePayslipWire")]
pub fn compute_payslip_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let employee: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYSLIP_0)?;
        let arg1: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYSLIP_1)?;
        let out = &port::compute_payslip(employee, arg1)?;
        wire::write_value(w, out, &S_COMPUTE_PAYSLIP_OUT)?;
        Ok(())
    })
}

static S_BUILD_PAYROLL_ENTRIES_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PAYROLL_ENTRIES_1: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PAYROLL_ENTRIES_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildPayrollEntries` over the binary wire.
#[napi(js_name = "buildPayrollEntriesWire")]
pub fn build_payroll_entries_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let payroll: serde_json::Value = wire::read_value(r, &S_BUILD_PAYROLL_ENTRIES_0)?;
        let std: serde_json::Value = wire::read_value(r, &S_BUILD_PAYROLL_ENTRIES_1)?;
        let out = &port::build_payroll_entries(payroll, std)?;
        wire::write_value(w, out, &S_BUILD_PAYROLL_ENTRIES_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_ANNUAL_SETTLEMENT_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ANNUAL_SETTLEMENT_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ANNUAL_SETTLEMENT_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_ANNUAL_SETTLEMENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `computeAnnualSettlement` over the binary wire.
#[napi(js_name = "computeAnnualSettlementWire")]
pub fn compute_annual_settlement_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let employee: serde_json::Value = wire::read_value(r, &S_COMPUTE_ANNUAL_SETTLEMENT_0)?;
        let lines: serde_json::Value = wire::read_value(r, &S_COMPUTE_ANNUAL_SETTLEMENT_1)?;
        let year: serde_json::Value = wire::read_value(r, &S_COMPUTE_ANNUAL_SETTLEMENT_2)?;
        let out = &port::compute_annual_settlement(employee, lines, year)?;
        wire::write_value(w, out, &S_COMPUTE_ANNUAL_SETTLEMENT_OUT)?;
        Ok(())
    })
}

static S_COMPUTE_PAYROLL_LINE_0: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYROLL_LINE_1: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYROLL_LINE_2: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYROLL_LINE_3: wire::Schema = wire::Schema::Dyn;
static S_COMPUTE_PAYROLL_LINE_OUT: wire::Schema = wire::Schema::Dyn;

/// `computePayrollLine` over the binary wire.
#[napi(js_name = "computePayrollLineWire")]
pub fn compute_payroll_line_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYROLL_LINE_0)?;
        let line: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYROLL_LINE_1)?;
        let pay_date: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYROLL_LINE_2)?;
        let period: serde_json::Value = wire::read_value(r, &S_COMPUTE_PAYROLL_LINE_3)?;
        let out = &port::compute_payroll_line(st, line, pay_date, period)?;
        wire::write_value(w, out, &S_COMPUTE_PAYROLL_LINE_OUT)?;
        Ok(())
    })
}

static S_PAYROLL_LINES_PAID_BETWEEN_0: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_LINES_PAID_BETWEEN_1: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_LINES_PAID_BETWEEN_2: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_LINES_PAID_BETWEEN_OUT: wire::Schema = wire::Schema::Dyn;

/// `payrollLinesPaidBetween` over the binary wire.
#[napi(js_name = "payrollLinesPaidBetweenWire")]
pub fn payroll_lines_paid_between_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PAYROLL_LINES_PAID_BETWEEN_0)?;
        let from: serde_json::Value = wire::read_value(r, &S_PAYROLL_LINES_PAID_BETWEEN_1)?;
        let to: serde_json::Value = wire::read_value(r, &S_PAYROLL_LINES_PAID_BETWEEN_2)?;
        let out = &port::payroll_lines_paid_between(st, from, to)?;
        wire::write_value(w, out, &S_PAYROLL_LINES_PAID_BETWEEN_OUT)?;
        Ok(())
    })
}

static S_FIND_PAYROLL_EMPLOYEE_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_PAYROLL_EMPLOYEE_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_PAYROLL_EMPLOYEE_OUT: wire::Schema = wire::Schema::Dyn;

/// `findPayrollEmployee` over the binary wire.
#[napi(js_name = "findPayrollEmployeeWire")]
pub fn find_payroll_employee_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_FIND_PAYROLL_EMPLOYEE_0)?;
        let id: serde_json::Value = wire::read_value(r, &S_FIND_PAYROLL_EMPLOYEE_1)?;
        let out = &port::find_payroll_employee(st, id)?;
        wire::write_value(w, out, &S_FIND_PAYROLL_EMPLOYEE_OUT)?;
        Ok(())
    })
}

static S_PAYROLL_QUARTER_SUMMARY_AOA_0: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_QUARTER_SUMMARY_AOA_1: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_QUARTER_SUMMARY_AOA_2: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_QUARTER_SUMMARY_AOA_OUT: wire::Schema = wire::Schema::Dyn;

/// `payrollQuarterSummaryAoa` over the binary wire.
#[napi(js_name = "payrollQuarterSummaryAoaWire")]
pub fn payroll_quarter_summary_aoa_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PAYROLL_QUARTER_SUMMARY_AOA_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_PAYROLL_QUARTER_SUMMARY_AOA_1)?;
        let q: serde_json::Value = wire::read_value(r, &S_PAYROLL_QUARTER_SUMMARY_AOA_2)?;
        let out = &port::payroll_quarter_summary_aoa(st, year, q)?;
        wire::write_value(w, out, &S_PAYROLL_QUARTER_SUMMARY_AOA_OUT)?;
        Ok(())
    })
}

static S_PAYROLL_ANNUAL_SETTLEMENT_AOA_0: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_ANNUAL_SETTLEMENT_AOA_1: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_ANNUAL_SETTLEMENT_AOA_OUT: wire::Schema = wire::Schema::Dyn;

/// `payrollAnnualSettlementAoa` over the binary wire.
#[napi(js_name = "payrollAnnualSettlementAoaWire")]
pub fn payroll_annual_settlement_aoa_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PAYROLL_ANNUAL_SETTLEMENT_AOA_0)?;
        let year: serde_json::Value = wire::read_value(r, &S_PAYROLL_ANNUAL_SETTLEMENT_AOA_1)?;
        let out = &port::payroll_annual_settlement_aoa(st, year)?;
        wire::write_value(w, out, &S_PAYROLL_ANNUAL_SETTLEMENT_AOA_OUT)?;
        Ok(())
    })
}

static S_PAYROLL_SHEET_AOA_0: wire::Schema = wire::Schema::Dyn;
static S_PAYROLL_SHEET_AOA_OUT: wire::Schema = wire::Schema::Dyn;

/// `payrollSheetAoa` over the binary wire.
#[napi(js_name = "payrollSheetAoaWire")]
pub fn payroll_sheet_aoa_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let p: serde_json::Value = wire::read_value(r, &S_PAYROLL_SHEET_AOA_0)?;
        let out = &port::payroll_sheet_aoa(p)?;
        wire::write_value(w, out, &S_PAYROLL_SHEET_AOA_OUT)?;
        Ok(())
    })
}
