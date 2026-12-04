//! JS bindings for `js/core/printer-job.js`: generated from the signatures in `port.rs` by rust-anything.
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
        Err(payload) => Err(napi::Error::from_reason(format!("Rust panic: {}", panic_message(&*payload)))),
    }
}

/// `buildElectronPrintOptions`.
#[napi(js_name = "buildElectronPrintOptions")]
pub fn build_electron_print_options(arg0: String) -> napi::Result<String> {
    run(move || {
        let arg0 = crate::js::from_json(&arg0)?;
        let out = port::build_electron_print_options(arg0)?;
        crate::js::to_json(&out)
    })
}

/// `classifyPrintFailure`.
#[napi(js_name = "classifyPrintFailure")]
pub fn classify_print_failure(failure_reason: String) -> napi::Result<String> {
    run(move || {
        let failure_reason = crate::js::from_json(&failure_reason)?;
        let out = port::classify_print_failure(failure_reason)?;
        crate::js::to_json(&out)
    })
}

/// `normalizePaperSize`.
#[napi(js_name = "normalizePaperSize")]
pub fn normalize_paper_size(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::normalize_paper_size(value)?;
        crate::js::to_json(&out)
    })
}

/// `normalizePrintRequest`.
#[napi(js_name = "normalizePrintRequest")]
pub fn normalize_print_request(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::normalize_print_request(value)?;
        crate::js::to_json(&out)
    })
}

/// `resolvePrinterDeviceName`.
#[napi(js_name = "resolvePrinterDeviceName")]
pub fn resolve_printer_device_name(printers_value: String, request_value: String) -> napi::Result<String> {
    run(move || {
        let printers_value = crate::js::from_json(&printers_value)?;
        let request_value = crate::js::from_json(&request_value)?;
        let out = port::resolve_printer_device_name(printers_value, request_value)?;
        crate::js::to_json(&out)
    })
}

/// `sanitizePrinterInfo`.
#[napi(js_name = "sanitizePrinterInfo")]
pub fn sanitize_printer_info(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::sanitize_printer_info(value)?;
        crate::js::to_json(&out)
    })
}

/// `sanitizePrinterList`.
#[napi(js_name = "sanitizePrinterList")]
pub fn sanitize_printer_list(list: String) -> napi::Result<String> {
    run(move || {
        let list = crate::js::from_json(&list)?;
        let out = port::sanitize_printer_list(list)?;
        crate::js::to_json(&out)
    })
}

// ---- the binary wire ------------------------------------------------------------------------

type WireBuffers =
    (napi::bindgen_prelude::Uint8Array, napi::bindgen_prelude::Uint8Array, napi::bindgen_prelude::Uint32Array);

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
    mut len: napi::bindgen_prelude::Uint32Array,
) {
    WIRE.with(|w| {
        let mut w = w.borrow_mut();
        if let Some((_, _, old)) = w.as_mut() {
            // SAFETY: the call is synchronous; JS does not touch `wLen` until it returns.
            let old = unsafe { old.as_mut() };
            if let Some(owner) = old.get_mut(1) {
                *owner = 0;
            }
        }
        // SAFETY: the call is synchronous; JS does not touch `wLen` until it returns.
        if let Some(owner) = unsafe { len.as_mut() }.get_mut(1) {
            *owner = 1;
        }
        *w = Some((input, output, len));
    });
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
fn wire_io(f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>) -> napi::Result<f64> {
    WIRE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some((input, output, len)) = guard.as_mut() else {
            return Err(napi::Error::from_reason("rust-anything: the wire buffers are not registered"));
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

static S_BUILD_ELECTRON_PRINT_OPTIONS_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_ELECTRON_PRINT_OPTIONS_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildElectronPrintOptions` over the binary wire.
#[napi(js_name = "buildElectronPrintOptionsWire")]
pub fn build_electron_print_options_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let arg0: serde_json::Value = wire::read_value(r, &S_BUILD_ELECTRON_PRINT_OPTIONS_0)?;
        let out = &port::build_electron_print_options(arg0)?;
        wire::write_value(w, out, &S_BUILD_ELECTRON_PRINT_OPTIONS_OUT)?;
        Ok(())
    })
}

static S_CLASSIFY_PRINT_FAILURE_0: wire::Schema = wire::Schema::Dyn;
static S_CLASSIFY_PRINT_FAILURE_OUT: wire::Schema = wire::Schema::Dyn;

/// `classifyPrintFailure` over the binary wire.
#[napi(js_name = "classifyPrintFailureWire")]
pub fn classify_print_failure_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let failure_reason: serde_json::Value = wire::read_value(r, &S_CLASSIFY_PRINT_FAILURE_0)?;
        let out = &port::classify_print_failure(failure_reason)?;
        wire::write_value(w, out, &S_CLASSIFY_PRINT_FAILURE_OUT)?;
        Ok(())
    })
}

static S_NORMALIZE_PAPER_SIZE_0: wire::Schema = wire::Schema::Dyn;
static S_NORMALIZE_PAPER_SIZE_OUT: wire::Schema = wire::Schema::Dyn;

/// `normalizePaperSize` over the binary wire.
#[napi(js_name = "normalizePaperSizeWire")]
pub fn normalize_paper_size_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_NORMALIZE_PAPER_SIZE_0)?;
        let out = &port::normalize_paper_size(value)?;
        wire::write_value(w, out, &S_NORMALIZE_PAPER_SIZE_OUT)?;
        Ok(())
    })
}

static S_NORMALIZE_PRINT_REQUEST_0: wire::Schema = wire::Schema::Dyn;
static S_NORMALIZE_PRINT_REQUEST_OUT: wire::Schema = wire::Schema::Dyn;

/// `normalizePrintRequest` over the binary wire.
#[napi(js_name = "normalizePrintRequestWire")]
pub fn normalize_print_request_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_NORMALIZE_PRINT_REQUEST_0)?;
        let out = &port::normalize_print_request(value)?;
        wire::write_value(w, out, &S_NORMALIZE_PRINT_REQUEST_OUT)?;
        Ok(())
    })
}

static S_RESOLVE_PRINTER_DEVICE_NAME_0: wire::Schema = wire::Schema::Dyn;
static S_RESOLVE_PRINTER_DEVICE_NAME_1: wire::Schema = wire::Schema::Dyn;
static S_RESOLVE_PRINTER_DEVICE_NAME_OUT: wire::Schema = wire::Schema::Dyn;

/// `resolvePrinterDeviceName` over the binary wire.
#[napi(js_name = "resolvePrinterDeviceNameWire")]
pub fn resolve_printer_device_name_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let printers_value: serde_json::Value = wire::read_value(r, &S_RESOLVE_PRINTER_DEVICE_NAME_0)?;
        let request_value: serde_json::Value = wire::read_value(r, &S_RESOLVE_PRINTER_DEVICE_NAME_1)?;
        let out = &port::resolve_printer_device_name(printers_value, request_value)?;
        wire::write_value(w, out, &S_RESOLVE_PRINTER_DEVICE_NAME_OUT)?;
        Ok(())
    })
}

static S_SANITIZE_PRINTER_INFO_0: wire::Schema = wire::Schema::Dyn;
static S_SANITIZE_PRINTER_INFO_OUT: wire::Schema = wire::Schema::Dyn;

/// `sanitizePrinterInfo` over the binary wire.
#[napi(js_name = "sanitizePrinterInfoWire")]
pub fn sanitize_printer_info_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_SANITIZE_PRINTER_INFO_0)?;
        let out = &port::sanitize_printer_info(value)?;
        wire::write_value(w, out, &S_SANITIZE_PRINTER_INFO_OUT)?;
        Ok(())
    })
}

static S_SANITIZE_PRINTER_LIST_0: wire::Schema = wire::Schema::Dyn;
static S_SANITIZE_PRINTER_LIST_OUT: wire::Schema = wire::Schema::Dyn;

/// `sanitizePrinterList` over the binary wire.
#[napi(js_name = "sanitizePrinterListWire")]
pub fn sanitize_printer_list_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let list: serde_json::Value = wire::read_value(r, &S_SANITIZE_PRINTER_LIST_0)?;
        let out = &port::sanitize_printer_list(list)?;
        wire::write_value(w, out, &S_SANITIZE_PRINTER_LIST_OUT)?;
        Ok(())
    })
}
