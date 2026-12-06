//! JS bindings for `utils-core.js`: generated from the signatures in `port.rs` by rust-anything.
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

/// `safeParseFloat`.
#[napi(js_name = "safeParseFloat")]
pub fn safe_parse_float(val: String) -> napi::Result<String> {
    run(move || {
        let val = crate::js::from_json(&val)?;
        let out = port::safe_parse_float(val)?;
        crate::js::to_json(&out)
    })
}

/// `escapeHtmlText`.
#[napi(js_name = "escapeHtmlText")]
pub fn escape_html_text(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::escape_html_text(value)?;
        crate::js::to_json(&out)
    })
}

/// `normalizePartnerCode`.
#[napi(js_name = "normalizePartnerCode")]
pub fn normalize_partner_code(id: String) -> napi::Result<String> {
    run(move || {
        let id = crate::js::from_json(&id)?;
        let out = port::normalize_partner_code(id)?;
        crate::js::to_json(&out)
    })
}

/// `extractIdFromParentheses`.
#[napi(js_name = "extractIdFromParentheses")]
pub fn extract_id_from_parentheses(val: String) -> napi::Result<String> {
    run(move || {
        let val = crate::js::from_json(&val)?;
        let out = port::extract_id_from_parentheses(val)?;
        crate::js::to_json(&out)
    })
}

/// `getVoucherLineGrossAmount`.
#[napi(js_name = "getVoucherLineGrossAmount")]
pub fn get_voucher_line_gross_amount(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::get_voucher_line_gross_amount(item)?;
        crate::js::to_json(&out)
    })
}

/// `getVoucherLineDiscountPercent`.
#[napi(js_name = "getVoucherLineDiscountPercent")]
pub fn get_voucher_line_discount_percent(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::get_voucher_line_discount_percent(item)?;
        crate::js::to_json(&out)
    })
}

/// `getVoucherLineDiscountAmount`.
#[napi(js_name = "getVoucherLineDiscountAmount")]
pub fn get_voucher_line_discount_amount(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::get_voucher_line_discount_amount(item)?;
        crate::js::to_json(&out)
    })
}

/// `getVoucherLineNetAmount`.
#[napi(js_name = "getVoucherLineNetAmount")]
pub fn get_voucher_line_net_amount(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::get_voucher_line_net_amount(item)?;
        crate::js::to_json(&out)
    })
}

/// `escapeHtmlAttr`.
#[napi(js_name = "escapeHtmlAttr")]
pub fn escape_html_attr(str: String) -> napi::Result<String> {
    run(move || {
        let str = crate::js::from_json(&str)?;
        let out = port::escape_html_attr(str)?;
        crate::js::to_json(&out)
    })
}

/// `buildPartnerLookup`.
#[napi(js_name = "buildPartnerLookup")]
pub fn build_partner_lookup(partners: String) -> napi::Result<String> {
    run(move || {
        let partners = crate::js::from_json(&partners)?;
        let out = port::build_partner_lookup(partners)?;
        crate::js::to_json(&out)
    })
}

/// `findPartnerForVoucher`.
#[napi(js_name = "findPartnerForVoucher")]
pub fn find_partner_for_voucher(
    st: String,
    v: String,
    options: String,
    lookup: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let v = crate::js::from_json(&v)?;
        let options = crate::js::from_json(&options)?;
        let lookup = crate::js::from_json(&lookup)?;
        let out = port::find_partner_for_voucher(st, v, options, lookup)?;
        crate::js::to_json(&out)
    })
}

/// `partnerNameForVoucher`.
#[napi(js_name = "partnerNameForVoucher")]
pub fn partner_name_for_voucher(st: String, v: String, lookup: String) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let v = crate::js::from_json(&v)?;
        let lookup = crate::js::from_json(&lookup)?;
        let out = port::partner_name_for_voucher(st, v, lookup)?;
        crate::js::to_json(&out)
    })
}

/// `removeAccents`.
#[napi(js_name = "removeAccents")]
pub fn remove_accents(str: String) -> napi::Result<String> {
    run(move || {
        let str = crate::js::from_json(&str)?;
        let out = port::remove_accents(str)?;
        crate::js::to_json(&out)
    })
}

/// `matchStr`.
#[napi(js_name = "matchStr")]
pub fn match_str(text_value: String, query: String) -> napi::Result<String> {
    run(move || {
        let text_value = crate::js::from_json(&text_value)?;
        let query = crate::js::from_json(&query)?;
        let out = port::match_str(text_value, query)?;
        crate::js::to_json(&out)
    })
}

/// `ensureRemainingDebt`.
#[napi(js_name = "ensureRemainingDebt")]
pub fn ensure_remaining_debt(v: String) -> napi::Result<String> {
    run(move || {
        let mut v = crate::js::from_json(&v)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::ensure_remaining_debt(&mut v) {
                Ok(_) => (crate::js::undefined(), None),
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

/// `matchAdvancedQuery`.
#[napi(js_name = "matchAdvancedQuery")]
pub fn match_advanced_query(
    target_text: String,
    query_text: String,
    numeric_value: String,
) -> napi::Result<String> {
    run(move || {
        let target_text = crate::js::from_json(&target_text)?;
        let query_text = crate::js::from_json(&query_text)?;
        let numeric_value = crate::js::from_json(&numeric_value)?;
        let out = port::match_advanced_query(target_text, query_text, numeric_value)?;
        crate::js::to_json(&out)
    })
}

/// `formatVND`.
#[napi(js_name = "formatVND")]
pub fn format_vnd(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::format_vnd(value)?;
        crate::js::to_json(&out)
    })
}

/// `formatVNDNoSymbol`.
#[napi(js_name = "formatVNDNoSymbol")]
pub fn format_vnd_no_symbol(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::format_vnd_no_symbol(value)?;
        crate::js::to_json(&out)
    })
}

/// `numberToVietnameseWords`.
#[napi(js_name = "numberToVietnameseWords")]
pub fn number_to_vietnamese_words(number: String) -> napi::Result<String> {
    run(move || {
        let number = crate::js::from_json(&number)?;
        let out = port::number_to_vietnamese_words(number)?;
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

static S_SAFE_PARSE_FLOAT_0: wire::Schema = wire::Schema::Dyn;
static S_SAFE_PARSE_FLOAT_OUT: wire::Schema = wire::Schema::Dyn;

/// `safeParseFloat` over the binary wire.
#[napi(js_name = "safeParseFloatWire")]
pub fn safe_parse_float_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let val: serde_json::Value = wire::read_value(r, &S_SAFE_PARSE_FLOAT_0)?;
        let out = &port::safe_parse_float(val)?;
        wire::write_value(w, out, &S_SAFE_PARSE_FLOAT_OUT)?;
        Ok(())
    })
}

static S_ESCAPE_HTML_TEXT_0: wire::Schema = wire::Schema::Dyn;
static S_ESCAPE_HTML_TEXT_OUT: wire::Schema = wire::Schema::Dyn;

/// `escapeHtmlText` over the binary wire.
#[napi(js_name = "escapeHtmlTextWire")]
pub fn escape_html_text_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_ESCAPE_HTML_TEXT_0)?;
        let out = &port::escape_html_text(value)?;
        wire::write_value(w, out, &S_ESCAPE_HTML_TEXT_OUT)?;
        Ok(())
    })
}

static S_NORMALIZE_PARTNER_CODE_0: wire::Schema = wire::Schema::Dyn;
static S_NORMALIZE_PARTNER_CODE_OUT: wire::Schema = wire::Schema::Dyn;

/// `normalizePartnerCode` over the binary wire.
#[napi(js_name = "normalizePartnerCodeWire")]
pub fn normalize_partner_code_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let id: serde_json::Value = wire::read_value(r, &S_NORMALIZE_PARTNER_CODE_0)?;
        let out = &port::normalize_partner_code(id)?;
        wire::write_value(w, out, &S_NORMALIZE_PARTNER_CODE_OUT)?;
        Ok(())
    })
}

static S_EXTRACT_ID_FROM_PARENTHESES_0: wire::Schema = wire::Schema::Dyn;
static S_EXTRACT_ID_FROM_PARENTHESES_OUT: wire::Schema = wire::Schema::Dyn;

/// `extractIdFromParentheses` over the binary wire.
#[napi(js_name = "extractIdFromParenthesesWire")]
pub fn extract_id_from_parentheses_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let val: serde_json::Value = wire::read_value(r, &S_EXTRACT_ID_FROM_PARENTHESES_0)?;
        let out = &port::extract_id_from_parentheses(val)?;
        wire::write_value(w, out, &S_EXTRACT_ID_FROM_PARENTHESES_OUT)?;
        Ok(())
    })
}

static S_GET_VOUCHER_LINE_GROSS_AMOUNT_0: wire::Schema = wire::Schema::Dyn;
static S_GET_VOUCHER_LINE_GROSS_AMOUNT_OUT: wire::Schema = wire::Schema::Dyn;

/// `getVoucherLineGrossAmount` over the binary wire.
#[napi(js_name = "getVoucherLineGrossAmountWire")]
pub fn get_voucher_line_gross_amount_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_GET_VOUCHER_LINE_GROSS_AMOUNT_0)?;
        let out = &port::get_voucher_line_gross_amount(item)?;
        wire::write_value(w, out, &S_GET_VOUCHER_LINE_GROSS_AMOUNT_OUT)?;
        Ok(())
    })
}

static S_GET_VOUCHER_LINE_DISCOUNT_PERCENT_0: wire::Schema = wire::Schema::Dyn;
static S_GET_VOUCHER_LINE_DISCOUNT_PERCENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `getVoucherLineDiscountPercent` over the binary wire.
#[napi(js_name = "getVoucherLineDiscountPercentWire")]
pub fn get_voucher_line_discount_percent_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_GET_VOUCHER_LINE_DISCOUNT_PERCENT_0)?;
        let out = &port::get_voucher_line_discount_percent(item)?;
        wire::write_value(w, out, &S_GET_VOUCHER_LINE_DISCOUNT_PERCENT_OUT)?;
        Ok(())
    })
}

static S_GET_VOUCHER_LINE_DISCOUNT_AMOUNT_0: wire::Schema = wire::Schema::Dyn;
static S_GET_VOUCHER_LINE_DISCOUNT_AMOUNT_OUT: wire::Schema = wire::Schema::Dyn;

/// `getVoucherLineDiscountAmount` over the binary wire.
#[napi(js_name = "getVoucherLineDiscountAmountWire")]
pub fn get_voucher_line_discount_amount_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_GET_VOUCHER_LINE_DISCOUNT_AMOUNT_0)?;
        let out = &port::get_voucher_line_discount_amount(item)?;
        wire::write_value(w, out, &S_GET_VOUCHER_LINE_DISCOUNT_AMOUNT_OUT)?;
        Ok(())
    })
}

static S_GET_VOUCHER_LINE_NET_AMOUNT_0: wire::Schema = wire::Schema::Dyn;
static S_GET_VOUCHER_LINE_NET_AMOUNT_OUT: wire::Schema = wire::Schema::Dyn;

/// `getVoucherLineNetAmount` over the binary wire.
#[napi(js_name = "getVoucherLineNetAmountWire")]
pub fn get_voucher_line_net_amount_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_GET_VOUCHER_LINE_NET_AMOUNT_0)?;
        let out = &port::get_voucher_line_net_amount(item)?;
        wire::write_value(w, out, &S_GET_VOUCHER_LINE_NET_AMOUNT_OUT)?;
        Ok(())
    })
}

static S_ESCAPE_HTML_ATTR_0: wire::Schema = wire::Schema::Dyn;
static S_ESCAPE_HTML_ATTR_OUT: wire::Schema = wire::Schema::Dyn;

/// `escapeHtmlAttr` over the binary wire.
#[napi(js_name = "escapeHtmlAttrWire")]
pub fn escape_html_attr_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let str: serde_json::Value = wire::read_value(r, &S_ESCAPE_HTML_ATTR_0)?;
        let out = &port::escape_html_attr(str)?;
        wire::write_value(w, out, &S_ESCAPE_HTML_ATTR_OUT)?;
        Ok(())
    })
}

static S_BUILD_PARTNER_LOOKUP_0: wire::Schema = wire::Schema::Dyn;
static S_BUILD_PARTNER_LOOKUP_OUT: wire::Schema = wire::Schema::Dyn;

/// `buildPartnerLookup` over the binary wire.
#[napi(js_name = "buildPartnerLookupWire")]
pub fn build_partner_lookup_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let partners: serde_json::Value = wire::read_value(r, &S_BUILD_PARTNER_LOOKUP_0)?;
        let out = &port::build_partner_lookup(partners)?;
        wire::write_value(w, out, &S_BUILD_PARTNER_LOOKUP_OUT)?;
        Ok(())
    })
}

static S_FIND_PARTNER_FOR_VOUCHER_0: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_FOR_VOUCHER_1: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_FOR_VOUCHER_2: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_FOR_VOUCHER_3: wire::Schema = wire::Schema::Dyn;
static S_FIND_PARTNER_FOR_VOUCHER_OUT: wire::Schema = wire::Schema::Dyn;

/// `findPartnerForVoucher` over the binary wire.
#[napi(js_name = "findPartnerForVoucherWire")]
pub fn find_partner_for_voucher_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_FOR_VOUCHER_0)?;
        let v: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_FOR_VOUCHER_1)?;
        let options: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_FOR_VOUCHER_2)?;
        let lookup: serde_json::Value = wire::read_value(r, &S_FIND_PARTNER_FOR_VOUCHER_3)?;
        let out = &port::find_partner_for_voucher(st, v, options, lookup)?;
        wire::write_value(w, out, &S_FIND_PARTNER_FOR_VOUCHER_OUT)?;
        Ok(())
    })
}

static S_PARTNER_NAME_FOR_VOUCHER_0: wire::Schema = wire::Schema::Dyn;
static S_PARTNER_NAME_FOR_VOUCHER_1: wire::Schema = wire::Schema::Dyn;
static S_PARTNER_NAME_FOR_VOUCHER_2: wire::Schema = wire::Schema::Dyn;
static S_PARTNER_NAME_FOR_VOUCHER_OUT: wire::Schema = wire::Schema::Dyn;

/// `partnerNameForVoucher` over the binary wire.
#[napi(js_name = "partnerNameForVoucherWire")]
pub fn partner_name_for_voucher_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_PARTNER_NAME_FOR_VOUCHER_0)?;
        let v: serde_json::Value = wire::read_value(r, &S_PARTNER_NAME_FOR_VOUCHER_1)?;
        let lookup: serde_json::Value = wire::read_value(r, &S_PARTNER_NAME_FOR_VOUCHER_2)?;
        let out = &port::partner_name_for_voucher(st, v, lookup)?;
        wire::write_value(w, out, &S_PARTNER_NAME_FOR_VOUCHER_OUT)?;
        Ok(())
    })
}

static S_REMOVE_ACCENTS_0: wire::Schema = wire::Schema::Dyn;
static S_REMOVE_ACCENTS_OUT: wire::Schema = wire::Schema::Dyn;

/// `removeAccents` over the binary wire.
#[napi(js_name = "removeAccentsWire")]
pub fn remove_accents_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let str: serde_json::Value = wire::read_value(r, &S_REMOVE_ACCENTS_0)?;
        let out = &port::remove_accents(str)?;
        wire::write_value(w, out, &S_REMOVE_ACCENTS_OUT)?;
        Ok(())
    })
}

static S_MATCH_STR_0: wire::Schema = wire::Schema::Dyn;
static S_MATCH_STR_1: wire::Schema = wire::Schema::Dyn;
static S_MATCH_STR_OUT: wire::Schema = wire::Schema::Dyn;

/// `matchStr` over the binary wire.
#[napi(js_name = "matchStrWire")]
pub fn match_str_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let text_value: serde_json::Value = wire::read_value(r, &S_MATCH_STR_0)?;
        let query: serde_json::Value = wire::read_value(r, &S_MATCH_STR_1)?;
        let out = &port::match_str(text_value, query)?;
        wire::write_value(w, out, &S_MATCH_STR_OUT)?;
        Ok(())
    })
}

static S_MATCH_ADVANCED_QUERY_0: wire::Schema = wire::Schema::Dyn;
static S_MATCH_ADVANCED_QUERY_1: wire::Schema = wire::Schema::Dyn;
static S_MATCH_ADVANCED_QUERY_OUT: wire::Schema = wire::Schema::Dyn;

/// `matchAdvancedQuery` over the binary wire.
#[napi(js_name = "matchAdvancedQueryWire")]
pub fn match_advanced_query_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let target_text: serde_json::Value = wire::read_value(r, &S_MATCH_ADVANCED_QUERY_0)?;
        let query_text: serde_json::Value = wire::read_value(r, &S_MATCH_ADVANCED_QUERY_1)?;
        let numeric_value: Option<serde_json::Value> = wire::read_dyn_opt(r)?;
        let out = &port::match_advanced_query(target_text, query_text, numeric_value)?;
        wire::write_value(w, out, &S_MATCH_ADVANCED_QUERY_OUT)?;
        Ok(())
    })
}

static S_FORMAT_VND_0: wire::Schema = wire::Schema::Dyn;
static S_FORMAT_VND_OUT: wire::Schema = wire::Schema::Dyn;

/// `formatVND` over the binary wire.
#[napi(js_name = "formatVNDWire")]
pub fn format_vnd_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_FORMAT_VND_0)?;
        let out = &port::format_vnd(value)?;
        wire::write_value(w, out, &S_FORMAT_VND_OUT)?;
        Ok(())
    })
}

static S_FORMAT_VND_NO_SYMBOL_0: wire::Schema = wire::Schema::Dyn;
static S_FORMAT_VND_NO_SYMBOL_OUT: wire::Schema = wire::Schema::Dyn;

/// `formatVNDNoSymbol` over the binary wire.
#[napi(js_name = "formatVNDNoSymbolWire")]
pub fn format_vnd_no_symbol_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_FORMAT_VND_NO_SYMBOL_0)?;
        let out = &port::format_vnd_no_symbol(value)?;
        wire::write_value(w, out, &S_FORMAT_VND_NO_SYMBOL_OUT)?;
        Ok(())
    })
}

static S_NUMBER_TO_VIETNAMESE_WORDS_0: wire::Schema = wire::Schema::Dyn;
static S_NUMBER_TO_VIETNAMESE_WORDS_OUT: wire::Schema = wire::Schema::Dyn;

/// `numberToVietnameseWords` over the binary wire.
#[napi(js_name = "numberToVietnameseWordsWire")]
pub fn number_to_vietnamese_words_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let number: serde_json::Value = wire::read_value(r, &S_NUMBER_TO_VIETNAMESE_WORDS_0)?;
        let out = &port::number_to_vietnamese_words(number)?;
        wire::write_value(w, out, &S_NUMBER_TO_VIETNAMESE_WORDS_OUT)?;
        Ok(())
    })
}
