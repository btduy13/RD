//! The Rust port of `js/core/printer-job.js`.
//!
//! Values arrive as JSON, the way the page sends them, and each function treats them the way the
//! JS does (`== null`, `typeof`, `Number()`, `parseInt`). The Tauri shell includes this file as a
//! module and calls the typed functions (`parse_print_request`, `resolve_device_name`,
//! `print_failure`); the exported `serde_json::Value` functions are the ones `rust-anything diff`
//! checks against the JS.

#![forbid(unsafe_code)]

use serde_json::{json, Map, Value};

pub const MODE_DIALOG: &str = "dialog";
pub const MODE_DIRECT: &str = "direct";

pub const INVALID_OPTIONS: &str = "INVALID_PRINT_OPTIONS";
pub const ENUMERATION_FAILED: &str = "PRINTER_ENUMERATION_FAILED";
pub const NO_PRINTERS: &str = "NO_PRINTERS";
pub const NO_DEFAULT_PRINTER: &str = "NO_DEFAULT_PRINTER";
pub const PRINTER_NOT_FOUND: &str = "PRINTER_NOT_FOUND";
pub const CANCELLED: &str = "PRINT_CANCELLED";
pub const INVALID_SETTINGS: &str = "INVALID_PRINTER_SETTINGS";
pub const FAILED: &str = "PRINT_FAILED";

/// `PrinterJobError`: a code from the constants above and the Vietnamese message the page shows.
#[derive(Debug, Clone, PartialEq)]
pub struct PrinterJobError {
    pub code: &'static str,
    pub message: String,
}

impl PrinterJobError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl From<PrinterJobError> for String {
    fn from(e: PrinterJobError) -> Self {
        e.message
    }
}

/// The result of `normalizePrintRequest`. `copies` is `None` only for a null request, which the JS
/// returns without a `copies` key.
#[derive(Debug, Clone, PartialEq)]
pub struct PrintRequest {
    pub mode: &'static str,
    pub direct_print: bool,
    pub device_name: String,
    pub copies: Option<u32>,
}

impl PrintRequest {
    pub fn to_value(&self) -> Value {
        let mut out = json!({ "mode": self.mode, "directPrint": self.direct_print, "deviceName": self.device_name });
        if let Some(copies) = self.copies {
            out["copies"] = json!(copies);
        }
        out
    }
}

/// How a JSON value from JS behaves under `typeof`, with the bridge's `$undefined` / `$num` markers.
enum Js<'a> {
    Nullish,
    Bool(bool),
    Num(f64),
    Str(&'a str),
    Arr(&'a [Value]),
    Obj(&'a Map<String, Value>),
}

fn js(v: &Value) -> Js<'_> {
    match v {
        Value::Null => Js::Nullish,
        Value::Bool(b) => Js::Bool(*b),
        Value::Number(n) => Js::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => Js::Str(s),
        Value::Array(a) => Js::Arr(a),
        Value::Object(o) => {
            if o.len() == 1 && o.get("$undefined") == Some(&Value::Bool(true)) {
                return Js::Nullish;
            }
            match o.get("$num").and_then(Value::as_str).filter(|_| o.len() == 1) {
                Some("Infinity") => Js::Num(f64::INFINITY),
                Some("-Infinity") => Js::Num(f64::NEG_INFINITY),
                Some("-0") => Js::Num(-0.0),
                Some(_) => Js::Num(f64::NAN),
                None => Js::Obj(o),
            }
        }
    }
}

fn is_nullish(v: Option<&Value>) -> bool {
    v.is_none_or(|v| matches!(js(v), Js::Nullish))
}

/// JS truthiness.
pub fn js_truthy(v: Option<&Value>) -> bool {
    match v.map(js) {
        None | Some(Js::Nullish) => false,
        Some(Js::Bool(b)) => b,
        Some(Js::Num(n)) => n != 0.0 && !n.is_nan(),
        Some(Js::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// JS `String.prototype.trim` whitespace: WhiteSpace and LineTerminator (U+FEFF yes, U+0085 no).
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// `s.trim()` in JS.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, max)` counted in UTF-16 units. A pair that would be cut is dropped whole: a Rust
/// string cannot hold the lone surrogate JS would keep.
pub fn utf16_prefix(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..i];
        }
    }
    s
}

fn clean_printer_text(value: Option<&Value>, max_length: usize) -> String {
    let Some(Value::String(s)) = value else { return String::new() };
    let kept: String = s.chars().filter(|c| !matches!(*c, '\u{0}'..='\u{1f}' | '\u{7f}')).collect();
    utf16_prefix(js_trim(&kept), max_length).to_string()
}

/// JS `Number.prototype.toString` for the digits `parseInt` and `Number()` read back.
fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.abs() >= 1e21 || x.abs() < 1e-6 {
        let s = format!("{x:e}");
        return match s.split_once('e') {
            Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
            _ => s,
        };
    }
    format!("{x}")
}

/// JS `String(value)` as `parseInt` and `Number()` see it (arrays join with commas).
pub fn to_js_string(v: &Value) -> String {
    match js(v) {
        Js::Nullish if v.is_null() => "null".into(),
        Js::Nullish => "undefined".into(),
        Js::Bool(b) => b.to_string(),
        Js::Num(n) => number_to_string(n),
        Js::Str(s) => s.to_string(),
        Js::Arr(items) => items
            .iter()
            .map(|x| if is_nullish(Some(x)) { String::new() } else { to_js_string(x) })
            .collect::<Vec<_>>()
            .join(","),
        Js::Obj(_) => "[object Object]".into(),
    }
}

/// JS `StringToNumber`: trimmed, empty is 0, `Infinity`, `0x`/`0o`/`0b`, decimal literals.
fn string_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = t.strip_prefix(prefix) {
            if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
                return f64::NAN;
            }
            return digits
                .chars()
                .fold(0.0, |acc, c| acc * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0)));
        }
    }
    match t.trim_start_matches(['+', '-']) {
        "Infinity" if t.len() - "Infinity".len() <= 1 => {
            return if t.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
        }
        _ => {}
    }
    if !t.chars().all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | '.' | 'e' | 'E')) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// JS `Number(value)`.
pub fn to_number(v: &Value) -> f64 {
    match js(v) {
        Js::Nullish if v.is_null() => 0.0,
        Js::Nullish | Js::Obj(_) => f64::NAN,
        Js::Bool(b) => f64::from(u8::from(b)),
        Js::Num(n) => n,
        Js::Str(s) => string_to_number(s),
        Js::Arr(_) => string_to_number(&to_js_string(v)),
    }
}

/// JS `parseInt(value, 10)`.
fn parse_int(v: &Value) -> f64 {
    let s = to_js_string(v);
    let t = s.trim_start_matches(is_js_space);
    let (sign, rest) = match t.as_bytes().first() {
        Some(b'-') => (-1.0, &t[1..]),
        Some(b'+') => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    let digits: &str = &rest[..rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len())];
    if digits.is_empty() {
        return f64::NAN;
    }
    sign * digits.parse::<f64>().unwrap_or(f64::NAN)
}

/// A JS number as JSON the way `JSON.stringify` writes it: integral values without a fraction.
fn number_value(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 2f64.powi(53) {
        json!(n as i64)
    } else {
        json!(n)
    }
}

/// `normalizePrintRequest`, typed.
pub fn parse_print_request(value: &Value) -> Result<PrintRequest, PrinterJobError> {
    let invalid = |message: &str| PrinterJobError::new(INVALID_OPTIONS, message);
    let obj = match js(value) {
        Js::Nullish => {
            return Ok(PrintRequest {
                mode: MODE_DIALOG,
                direct_print: false,
                device_name: String::new(),
                copies: None,
            });
        }
        Js::Obj(o) => o,
        _ => return Err(invalid("Tùy chọn máy in không hợp lệ")),
    };

    let mut direct_print = false;
    if let Some(direct) = obj.get("directPrint") {
        match direct {
            Value::Bool(b) => direct_print = *b,
            _ => return Err(invalid("Chế độ in trực tiếp không hợp lệ")),
        }
    } else if let Some(mode) = obj.get("mode") {
        direct_print = match mode.as_str() {
            Some(MODE_DIRECT) => true,
            Some(MODE_DIALOG) => false,
            _ => return Err(invalid("Chế độ in không hợp lệ")),
        };
    }

    let device = obj.get("deviceName");
    match device {
        Some(Value::String(s)) if utf16_len(s) > 512 => return Err(invalid("Tên máy in quá dài")),
        Some(Value::String(_)) => {}
        _ if is_nullish(device) => {}
        _ => return Err(invalid("Tên máy in không hợp lệ")),
    }

    let mut copies = 1;
    if !is_nullish(obj.get("copies")) {
        let parsed = parse_int(&obj["copies"]);
        if parsed >= 1.0 {
            copies = parsed.min(99.0) as u32;
        }
    }

    Ok(PrintRequest {
        mode: if direct_print { MODE_DIRECT } else { MODE_DIALOG },
        direct_print,
        device_name: clean_printer_text(device, 512),
        copies: Some(copies),
    })
}

/// Port of `normalizePrintRequest` (`js/core/printer-job.js:32`).
pub fn normalize_print_request(value: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(parse_print_request(&value)?.to_value())
}

/// Port of `sanitizePrinterInfo` (`js/core/printer-job.js:76`).
pub fn sanitize_printer_info(value: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(printer_info(&value).unwrap_or(Value::Null))
}

fn printer_info(value: &Value) -> Option<Value> {
    let Js::Obj(obj) = js(value) else { return None };
    let name = clean_printer_text(obj.get("name"), 512);
    if name.is_empty() {
        return None;
    }
    let status = obj.get("status").map_or(f64::NAN, to_number);
    let mut display_name = clean_printer_text(obj.get("displayName"), 512);
    if display_name.is_empty() {
        display_name.clone_from(&name);
    }
    Some(json!({
        "name": name,
        "displayName": display_name,
        "description": clean_printer_text(obj.get("description"), 1024),
        "status": if status.is_finite() { number_value(status) } else { json!(0) },
        "isDefault": obj.get("isDefault") == Some(&Value::Bool(true)),
    }))
}

/// Port of `sanitizePrinterList` (`js/core/printer-job.js:90`).
pub fn sanitize_printer_list(list: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(Value::Array(printer_list(&list)))
}

fn printer_list(list: &Value) -> Vec<Value> {
    let Value::Array(items) = list else { return Vec::new() };
    let mut printers: Vec<Value> = Vec::new();
    for printer in items.iter().filter_map(printer_info) {
        if !printers.iter().any(|p| p["name"] == printer["name"]) {
            printers.push(printer);
        }
    }
    printers
}

/// `resolvePrinterDeviceName`, typed: the printer name to send the job to, or "" for the system dialog.
pub fn resolve_device_name(printers: &Value, request: &Value) -> Result<String, PrinterJobError> {
    let printers = printer_list(printers);
    let request = parse_print_request(request)?;
    if printers.is_empty() {
        return Err(PrinterJobError::new(NO_PRINTERS, "Không tìm thấy máy in nào trên hệ thống"));
    }
    let name_of = |p: &Value| p["name"].as_str().unwrap_or_default().to_string();

    if !request.device_name.is_empty() {
        return printers.iter().find(|p| p["name"] == request.device_name.as_str()).map(name_of).ok_or_else(|| {
            PrinterJobError::new(PRINTER_NOT_FOUND, format!("Không tìm thấy máy in \"{}\"", request.device_name))
        });
    }
    if !request.direct_print {
        return Ok(String::new());
    }
    printers
        .iter()
        .find(|p| p["isDefault"] == true)
        .map(name_of)
        .ok_or_else(|| PrinterJobError::new(NO_DEFAULT_PRINTER, "Chưa có máy in mặc định để in trực tiếp"))
}

/// Port of `resolvePrinterDeviceName` (`js/core/printer-job.js:103`).
pub fn resolve_printer_device_name(
    printers_value: serde_json::Value,
    request_value: serde_json::Value,
) -> Result<serde_json::Value, String> {
    Ok(Value::String(resolve_device_name(&printers_value, &request_value)?))
}

/// `normalizePaperSize`, typed: "A4" or "A5".
pub fn paper_size(value: &Value) -> &'static str {
    if value.as_str() == Some("A4") {
        "A4"
    } else {
        "A5"
    }
}

/// Port of `normalizePaperSize` (`js/core/printer-job.js:127`).
pub fn normalize_paper_size(value: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(json!(paper_size(&value)))
}

/// Port of `buildElectronPrintOptions` (`js/core/printer-job.js:131`).
pub fn build_electron_print_options(arg0: serde_json::Value) -> Result<serde_json::Value, String> {
    if is_nullish(Some(&arg0)) {
        let what = if arg0.is_null() { "'object null' as it is null" } else { "'undefined' as it is undefined" };
        return Err(format!("TypeError: Cannot destructure property 'paperSize' of {what}."));
    }
    let field = |k: &str| arg0.as_object().and_then(|o| o.get(k));
    let request = parse_print_request(field("request").unwrap_or(&Value::Null))?;
    let mut options = json!({
        "silent": request.direct_print,
        "printBackground": true,
        "color": true,
        "landscape": false,
        "pageSize": paper_size(field("paperSize").unwrap_or(&Value::Null)),
        "copies": request.copies.unwrap_or(1),
    });
    for key in ["deviceName", "margins"] {
        if js_truthy(field(key)) {
            options[key] = field(key).cloned().unwrap_or_default();
        }
    }
    Ok(options)
}

/// `classifyPrintFailure`, typed.
pub fn print_failure(failure_reason: &Value) -> PrinterJobError {
    let reason = clean_printer_text(Some(failure_reason), 1024);
    // The JS regexes are /i without /u: ASCII case folding only.
    let folded = reason.to_ascii_lowercase();
    if folded.contains("cancel") {
        return PrinterJobError::new(CANCELLED, "Hủy in");
    }
    if folded.contains("invalid printer settings") || folded.contains("invalid settings") {
        return PrinterJobError::new(INVALID_SETTINGS, "Thiết lập máy in không hợp lệ");
    }
    let message = if reason.is_empty() { "In thất bại".to_string() } else { reason };
    PrinterJobError::new(FAILED, message)
}

/// Port of `classifyPrintFailure` (`js/core/printer-job.js:146`).
pub fn classify_print_failure(failure_reason: serde_json::Value) -> Result<serde_json::Value, String> {
    let e = print_failure(&failure_reason);
    Ok(json!({ "code": e.code, "error": e.message }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_follow_parse_int() {
        let copies = |v: Value| parse_print_request(&json!({ "copies": v })).map(|r| r.copies);
        assert_eq!(copies(json!("12px")), Ok(Some(12)));
        assert_eq!(copies(json!(2.7)), Ok(Some(2)));
        assert_eq!(copies(json!(150)), Ok(Some(99)));
        assert_eq!(copies(json!(0)), Ok(Some(1)));
        assert_eq!(copies(json!("abc")), Ok(Some(1)));
        assert_eq!(copies(json!(1e-7)), Ok(Some(1)), "String(1e-7) is \"1e-7\"");
        assert_eq!(copies(json!([3, 4])), Ok(Some(3)));
        assert_eq!(parse_print_request(&Value::Null).map(|r| r.copies), Ok(None));
    }

    #[test]
    fn direct_print_wins_over_mode_and_must_be_boolean() {
        let r = parse_print_request(&json!({ "directPrint": false, "mode": "direct" })).expect("valid");
        assert_eq!((r.mode, r.direct_print), (MODE_DIALOG, false));
        let e = parse_print_request(&json!({ "directPrint": "yes" })).expect_err("invalid");
        assert_eq!((e.code, e.message.as_str()), (INVALID_OPTIONS, "Chế độ in trực tiếp không hợp lệ"));
        assert!(parse_print_request(&json!({ "mode": "DIRECT" })).is_err());
        assert!(parse_print_request(&json!([])).is_err());
    }

    #[test]
    fn device_name_is_checked_then_cleaned() {
        assert!(parse_print_request(&json!({ "deviceName": 5 })).is_err());
        let long = "a".repeat(513);
        assert_eq!(
            parse_print_request(&json!({ "deviceName": long })).expect_err("long").message,
            "Tên máy in quá dài"
        );
        let r = parse_print_request(&json!({ "deviceName": " HP\u{7} LaserJet\u{feff}" })).expect("valid");
        assert_eq!(r.device_name, "HP LaserJet");
    }

    #[test]
    fn resolve_follows_name_then_default() {
        let printers = json!([{ "name": "HP" }, { "name": "Canon", "isDefault": true }]);
        assert_eq!(resolve_device_name(&printers, &json!({ "deviceName": "HP" })), Ok("HP".into()));
        assert_eq!(resolve_device_name(&printers, &json!({ "directPrint": true })), Ok("Canon".into()));
        assert_eq!(resolve_device_name(&printers, &json!({})), Ok(String::new()));
        assert_eq!(
            resolve_device_name(&printers, &json!({ "deviceName": "X" })).expect_err("missing").code,
            PRINTER_NOT_FOUND
        );
        let no_default = json!([{ "name": "HP" }]);
        assert_eq!(
            resolve_device_name(&no_default, &json!({ "mode": "direct" })).expect_err("none").code,
            NO_DEFAULT_PRINTER
        );
        assert_eq!(resolve_device_name(&json!([]), &json!({})).expect_err("empty").code, NO_PRINTERS);
        assert_eq!(resolve_device_name(&json!([]), &json!(1)).expect_err("bad request").code, INVALID_OPTIONS);
    }

    #[test]
    fn printers_are_sanitized_and_deduplicated() {
        let list = json!([
            { "name": "HP", "status": "3", "isDefault": "true", "displayName": "" },
            { "name": "HP", "isDefault": true },
            { "name": " \u{7} " },
            null
        ]);
        let out = printer_list(&list);
        assert_eq!(
            out,
            vec![json!({ "name": "HP", "displayName": "HP", "description": "", "status": 3, "isDefault": false })]
        );
        assert_eq!(printer_info(&json!({ "name": "F", "status": "0x10" })).expect("ok")["status"], 16);
        assert_eq!(printer_info(&json!({ "name": "F", "status": "Infinity" })).expect("ok")["status"], 0);
    }

    #[test]
    fn failures_are_classified_ascii_case_insensitively() {
        assert_eq!(print_failure(&json!("Print job CANCELED")).code, CANCELLED);
        assert_eq!(print_failure(&json!("Invalid printer settings")).code, INVALID_SETTINGS);
        assert_eq!(print_failure(&json!("ſettings")).code, FAILED);
        assert_eq!(print_failure(&Value::Null).message, "In thất bại");
    }

    #[test]
    fn options_copy_truthy_device_and_margins() {
        let o = build_electron_print_options(
            json!({ "paperSize": "A4", "request": { "directPrint": true }, "deviceName": "HP" }),
        )
        .expect("options");
        assert_eq!(o["pageSize"], "A4");
        assert_eq!(o["silent"], true);
        assert_eq!(o["deviceName"], "HP");
        assert!(o.get("margins").is_none());
        assert!(build_electron_print_options(Value::Null).expect_err("null").starts_with("TypeError: "));
    }
}
