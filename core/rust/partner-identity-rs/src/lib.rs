//! JS bindings for `partner-identity.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `normalizePartnerNameForIdentity`.
#[napi(js_name = "normalizePartnerNameForIdentity")]
pub fn normalize_partner_name_for_identity(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::normalize_partner_name_for_identity(name)?;
        crate::js::to_json(&out)
    })
}

/// `getPartnerIdentityRule`.
#[napi(js_name = "getPartnerIdentityRule")]
pub fn get_partner_identity_rule(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::get_partner_identity_rule(name)?;
        crate::js::to_json(&out)
    })
}

/// `getPartnerIdentityKey`.
#[napi(js_name = "getPartnerIdentityKey")]
pub fn get_partner_identity_key(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::get_partner_identity_key(name)?;
        crate::js::to_json(&out)
    })
}

/// `getPartnerIdentityDisplayName`.
#[napi(js_name = "getPartnerIdentityDisplayName")]
pub fn get_partner_identity_display_name(name: String, fallback: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let fallback = crate::js::from_json(&fallback)?;
        let out = port::get_partner_identity_display_name(name, fallback)?;
        crate::js::to_json(&out)
    })
}

/// `stripPartnerSuffixForGroupKey`.
#[napi(js_name = "stripPartnerSuffixForGroupKey")]
pub fn strip_partner_suffix_for_group_key(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::strip_partner_suffix_for_group_key(name)?;
        crate::js::to_json(&out)
    })
}

/// `getPartnerGroupKey`.
#[napi(js_name = "getPartnerGroupKey")]
pub fn get_partner_group_key(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::get_partner_group_key(name)?;
        crate::js::to_json(&out)
    })
}

/// `getPartnerGroupDisplayName`.
#[napi(js_name = "getPartnerGroupDisplayName")]
pub fn get_partner_group_display_name(name: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let out = port::get_partner_group_display_name(name)?;
        crate::js::to_json(&out)
    })
}

/// `findPartnerByIdentity`.
#[napi(js_name = "findPartnerByIdentity")]
pub fn find_partner_by_identity(name: String, partners: String) -> napi::Result<String> {
    run(move || {
        let name = crate::js::from_json(&name)?;
        let partners = crate::js::from_json(&partners)?;
        let out = port::find_partner_by_identity(name, partners)?;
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

static S_NORMALIZE_PARTNER_NAME_FOR_IDENTITY_0: wire::Schema = wire::Schema::Dyn;
static S_NORMALIZE_PARTNER_NAME_FOR_IDENTITY_OUT: wire::Schema = wire::Schema::Dyn;

/// `normalizePartnerNameForIdentity` over the binary wire.
#[napi(js_name = "normalizePartnerNameForIdentityWire")]
pub fn normalize_partner_name_for_identity_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value =
            wire::read_value(r, &S_NORMALIZE_PARTNER_NAME_FOR_IDENTITY_0)?;
        let out = &port::normalize_partner_name_for_identity(name)?;
        wire::write_value(w, out, &S_NORMALIZE_PARTNER_NAME_FOR_IDENTITY_OUT)?;
        Ok(())
    })
}

static S_GET_PARTNER_IDENTITY_RULE_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_IDENTITY_RULE_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPartnerIdentityRule` over the binary wire.
#[napi(js_name = "getPartnerIdentityRuleWire")]
pub fn get_partner_identity_rule_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_GET_PARTNER_IDENTITY_RULE_0)?;
        let out = &port::get_partner_identity_rule(name)?;
        wire::write_value(w, out, &S_GET_PARTNER_IDENTITY_RULE_OUT)?;
        Ok(())
    })
}

static S_GET_PARTNER_IDENTITY_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_IDENTITY_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPartnerIdentityKey` over the binary wire.
#[napi(js_name = "getPartnerIdentityKeyWire")]
pub fn get_partner_identity_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_GET_PARTNER_IDENTITY_KEY_0)?;
        let out = &port::get_partner_identity_key(name)?;
        wire::write_value(w, out, &S_GET_PARTNER_IDENTITY_KEY_OUT)?;
        Ok(())
    })
}

static S_GET_PARTNER_IDENTITY_DISPLAY_NAME_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_IDENTITY_DISPLAY_NAME_1: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_IDENTITY_DISPLAY_NAME_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPartnerIdentityDisplayName` over the binary wire.
#[napi(js_name = "getPartnerIdentityDisplayNameWire")]
pub fn get_partner_identity_display_name_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_GET_PARTNER_IDENTITY_DISPLAY_NAME_0)?;
        let fallback: serde_json::Value =
            wire::read_value(r, &S_GET_PARTNER_IDENTITY_DISPLAY_NAME_1)?;
        let out = &port::get_partner_identity_display_name(name, fallback)?;
        wire::write_value(w, out, &S_GET_PARTNER_IDENTITY_DISPLAY_NAME_OUT)?;
        Ok(())
    })
}

static S_STRIP_PARTNER_SUFFIX_FOR_GROUP_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_STRIP_PARTNER_SUFFIX_FOR_GROUP_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `stripPartnerSuffixForGroupKey` over the binary wire.
#[napi(js_name = "stripPartnerSuffixForGroupKeyWire")]
pub fn strip_partner_suffix_for_group_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_STRIP_PARTNER_SUFFIX_FOR_GROUP_KEY_0)?;
        let out = &port::strip_partner_suffix_for_group_key(name)?;
        wire::write_value(w, out, &S_STRIP_PARTNER_SUFFIX_FOR_GROUP_KEY_OUT)?;
        Ok(())
    })
}

static S_GET_PARTNER_GROUP_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_GROUP_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPartnerGroupKey` over the binary wire.
#[napi(js_name = "getPartnerGroupKeyWire")]
pub fn get_partner_group_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_GET_PARTNER_GROUP_KEY_0)?;
        let out = &port::get_partner_group_key(name)?;
        wire::write_value(w, out, &S_GET_PARTNER_GROUP_KEY_OUT)?;
        Ok(())
    })
}

static S_GET_PARTNER_GROUP_DISPLAY_NAME_0: wire::Schema = wire::Schema::Dyn;
static S_GET_PARTNER_GROUP_DISPLAY_NAME_OUT: wire::Schema = wire::Schema::Dyn;

/// `getPartnerGroupDisplayName` over the binary wire.
#[napi(js_name = "getPartnerGroupDisplayNameWire")]
pub fn get_partner_group_display_name_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_GET_PARTNER_GROUP_DISPLAY_NAME_0)?;
        let out = &port::get_partner_group_display_name(name)?;
        wire::write_value(w, out, &S_GET_PARTNER_GROUP_DISPLAY_NAME_OUT)?;
        Ok(())
    })
}

static S_FIND_PARTNER_BY_IDENTITY_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_BY_IDENTITY_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_BY_IDENTITY_OUT: wire::Schema = wire::Schema::Dyn;

/// `findPartnerByIdentity` over the binary wire.
#[napi(js_name = "findPartnerByIdentityWire")]
pub fn find_partner_by_identity_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let name: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_BY_IDENTITY_0)?;
        let partners: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_BY_IDENTITY_1)?;
        let out = &port::find_partner_by_identity(name, partners)?;
        wire::write_value(w, out, &S_FIND_PARTNER_BY_IDENTITY_OUT)?;
        Ok(())
    })
}
