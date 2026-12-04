//! JS bindings for `js/core/url-security.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `isAllowedExternalUrl`.
#[napi(js_name = "isAllowedExternalUrl")]
pub fn is_allowed_external_url(raw_url: String) -> napi::Result<String> {
    run(move || {
        let raw_url = crate::js::from_json(&raw_url)?;
        let out = port::is_allowed_external_url(raw_url)?;
        crate::js::to_json(&out)
    })
}

/// `isAllowedUpdateRequestUrl`.
#[napi(js_name = "isAllowedUpdateRequestUrl")]
pub fn is_allowed_update_request_url(raw_url: String) -> napi::Result<String> {
    run(move || {
        let raw_url = crate::js::from_json(&raw_url)?;
        let out = port::is_allowed_update_request_url(raw_url)?;
        crate::js::to_json(&out)
    })
}

/// `isAllowedUpdateRedirectUrl`.
#[napi(js_name = "isAllowedUpdateRedirectUrl")]
pub fn is_allowed_update_redirect_url(raw_url: String) -> napi::Result<String> {
    run(move || {
        let raw_url = crate::js::from_json(&raw_url)?;
        let out = port::is_allowed_update_redirect_url(raw_url)?;
        crate::js::to_json(&out)
    })
}

/// `parseReleaseAssetUrl`.
#[napi(js_name = "parseReleaseAssetUrl")]
pub fn parse_release_asset_url(raw_url: String) -> napi::Result<String> {
    run(move || {
        let raw_url = crate::js::from_json(&raw_url)?;
        let out = port::parse_release_asset_url(raw_url)?;
        crate::js::to_json(&out)
    })
}

/// `expectedSha256FromRelease`.
#[napi(js_name = "expectedSha256FromRelease")]
pub fn expected_sha256_from_release(release: String, asset_name: String) -> napi::Result<String> {
    run(move || {
        let release = crate::js::from_json(&release)?;
        let asset_name = crate::js::from_json(&asset_name)?;
        let out = port::expected_sha256_from_release(release, asset_name)?;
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

static S_IS_ALLOWED_EXTERNAL_URL_0: wire::Schema = wire::Schema::Dyn;
static S_IS_ALLOWED_EXTERNAL_URL_OUT: wire::Schema = wire::Schema::Dyn;

/// `isAllowedExternalUrl` over the binary wire.
#[napi(js_name = "isAllowedExternalUrlWire")]
pub fn is_allowed_external_url_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let raw_url: serde_json::Value = wire::read_value(r, &S_IS_ALLOWED_EXTERNAL_URL_0)?;
        let out = &port::is_allowed_external_url(raw_url)?;
        wire::write_value(w, out, &S_IS_ALLOWED_EXTERNAL_URL_OUT)?;
        Ok(())
    })
}

static S_IS_ALLOWED_UPDATE_REQUEST_URL_0: wire::Schema = wire::Schema::Dyn;
static S_IS_ALLOWED_UPDATE_REQUEST_URL_OUT: wire::Schema = wire::Schema::Dyn;

/// `isAllowedUpdateRequestUrl` over the binary wire.
#[napi(js_name = "isAllowedUpdateRequestUrlWire")]
pub fn is_allowed_update_request_url_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let raw_url: serde_json::Value = wire::read_value(r, &S_IS_ALLOWED_UPDATE_REQUEST_URL_0)?;
        let out = &port::is_allowed_update_request_url(raw_url)?;
        wire::write_value(w, out, &S_IS_ALLOWED_UPDATE_REQUEST_URL_OUT)?;
        Ok(())
    })
}

static S_IS_ALLOWED_UPDATE_REDIRECT_URL_0: wire::Schema = wire::Schema::Dyn;
static S_IS_ALLOWED_UPDATE_REDIRECT_URL_OUT: wire::Schema = wire::Schema::Dyn;

/// `isAllowedUpdateRedirectUrl` over the binary wire.
#[napi(js_name = "isAllowedUpdateRedirectUrlWire")]
pub fn is_allowed_update_redirect_url_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let raw_url: serde_json::Value = wire::read_value(r, &S_IS_ALLOWED_UPDATE_REDIRECT_URL_0)?;
        let out = &port::is_allowed_update_redirect_url(raw_url)?;
        wire::write_value(w, out, &S_IS_ALLOWED_UPDATE_REDIRECT_URL_OUT)?;
        Ok(())
    })
}

static S_PARSE_RELEASE_ASSET_URL_0: wire::Schema = wire::Schema::Dyn;
static S_PARSE_RELEASE_ASSET_URL_OUT: wire::Schema = wire::Schema::Dyn;

/// `parseReleaseAssetUrl` over the binary wire.
#[napi(js_name = "parseReleaseAssetUrlWire")]
pub fn parse_release_asset_url_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let raw_url: serde_json::Value = wire::read_value(r, &S_PARSE_RELEASE_ASSET_URL_0)?;
        let out = &port::parse_release_asset_url(raw_url)?;
        wire::write_value(w, out, &S_PARSE_RELEASE_ASSET_URL_OUT)?;
        Ok(())
    })
}

static S_EXPECTED_SHA256_FROM_RELEASE_0: wire::Schema = wire::Schema::Dyn;
static S_EXPECTED_SHA256_FROM_RELEASE_1: wire::Schema = wire::Schema::Dyn;
static S_EXPECTED_SHA256_FROM_RELEASE_OUT: wire::Schema = wire::Schema::Dyn;

/// `expectedSha256FromRelease` over the binary wire.
#[napi(js_name = "expectedSha256FromReleaseWire")]
pub fn expected_sha256_from_release_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let release: serde_json::Value = wire::read_value(r, &S_EXPECTED_SHA256_FROM_RELEASE_0)?;
        let asset_name: serde_json::Value = wire::read_value(r, &S_EXPECTED_SHA256_FROM_RELEASE_1)?;
        let out = &port::expected_sha256_from_release(release, asset_name)?;
        wire::write_value(w, out, &S_EXPECTED_SHA256_FROM_RELEASE_OUT)?;
        Ok(())
    })
}
