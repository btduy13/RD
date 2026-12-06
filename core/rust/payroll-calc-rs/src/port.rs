//! The Rust port of `payroll-calc.js`.
//!
//! The unit reads two other core files: `getTaxRule` (`tax-rules.js`) and `isTT99Family`
//! (`chart-of-accounts.js`). Both are ported here, as `payroll_rule` and `is_tt133`, rather than
//! taken from the sibling crates: a Cargo path dependency drags in their `build.rs`, which gate's
//! `runtime` check refuses. `tax_rules()` is `TAX_RULES` in source order, because `getTaxRule`
//! returns the first rule whose window holds the date.
//!
//! Every `typeof X === "function"` test in the source names another core file, and the app loads
//! them all, so the port takes the true branch (`core/rust/RULES.md`).

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use serde_json::{Map, Value, json};

use crate::js;

type Units = Vec<u16>;

const DAY_MS: i64 = 86_400_000;
/// The largest magnitude of a JS time value; `TimeClip` turns anything past it into NaN.
const MAX_TIME: f64 = 8.64e15;

fn units(s: &str) -> Units {
    s.encode_utf16().collect()
}

fn text(u: &[u16]) -> Value {
    js::utf16_string(u)
}

fn type_error(message: &str) -> String {
    format!("TypeError: {message}")
}

/// `x.y is not a function`, the message V8 gives when a property call misses.
fn not_a_function(expr: &str) -> String {
    type_error(&format!("{expr} is not a function"))
}

/// The `$name` and payload of a marker object, the form `index.cjs` gives a JS value that JSON
/// has no shape for.
fn marker(value: &Value) -> Option<(&str, &Value)> {
    let (key, payload) = value.as_object().filter(|o| o.len() == 1)?.iter().next()?;
    key.starts_with('$').then_some((key.as_str(), payload))
}

/// `Cannot read properties of null (reading 'x')`, the message V8 gives for `null.x`.
fn nullish_read(value: &Value, key: &str) -> Option<String> {
    let kind = if value.is_null() {
        "null"
    } else if js::is_undefined(value) {
        "undefined"
    } else {
        return None;
    };
    Some(type_error(&format!(
        "Cannot read properties of {kind} (reading '{key}')"
    )))
}

/// The properties of a JS object, or `None` when the value is a primitive. A one-key marker is
/// the primitive it stands for, except `$object`, which escapes a plain object shaped like one.
fn object_of(value: &Value) -> Option<&Map<String, Value>> {
    let map = value.as_object()?;
    if map.len() == 1 {
        if let Some(inner) = map.get("$object") {
            return inner.as_object();
        }
        for marker in ["$undefined", "$num", "$utf16", "$bigint"] {
            if map.contains_key(marker) {
                return None;
            }
        }
    }
    Some(map)
}

/// JS `value.key` for the values a call can carry. Reading a missing property gives `undefined`,
/// and so does reading one off a primitive.
fn prop(value: &Value, key: &str) -> Value {
    object_of(value)
        .and_then(|o| o.get(key))
        .cloned()
        .unwrap_or_else(js::undefined)
}

/// `value.key`, as a throw when `value` is `null` or `undefined`.
fn read_prop(value: &Value, key: &str) -> Result<Value, String> {
    match nullish_read(value, key) {
        Some(message) => Err(message),
        None => Ok(prop(value, key)),
    }
}

/// The elements of `value.method(...)`, which only an array answers. `expr` is the source text
/// V8 puts in the message.
fn method_target<'a>(value: &'a Value, expr: &str, method: &str) -> Result<&'a Vec<Value>, String> {
    if let Some(message) = nullish_read(value, method) {
        return Err(message);
    }
    value
        .as_array()
        .ok_or_else(|| not_a_function(&format!("{expr}.{method}")))
}

/// JS truthiness.
fn truthy(value: &Value) -> bool {
    if let Some(n) = js::as_number(value) {
        return n != 0.0 && !n.is_nan();
    }
    if let Some(u) = js::string_units(value) {
        return !u.is_empty();
    }
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        // Arrays and objects are truthy; `undefined` is the only other falsy value a call carries.
        _ => !js::is_undefined(value),
    }
}

/// Whether `value` is exactly the JS string `text`.
fn is_string(value: &Value, text: &str) -> bool {
    js::string_units(value).as_deref() == Some(units(text).as_slice())
}

/// JS `===` for the values a call can carry. Two objects are never the same one: each crossed the
/// bridge as its own copy.
fn strict_eq(a: &Value, b: &Value) -> bool {
    if let (Some(x), Some(y)) = (js::as_number(a), js::as_number(b)) {
        return x == y;
    }
    if let (Some(x), Some(y)) = (js::string_units(a), js::string_units(b)) {
        return x == y;
    }
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        _ => js::is_undefined(a) && js::is_undefined(b),
    }
}

/// JS `SameValueZero`, the equality `Map` keys and `Set` members use: NaN matches NaN.
fn same_value_zero(a: &Value, b: &Value) -> bool {
    if let (Some(x), Some(y)) = (js::as_number(a), js::as_number(b)) {
        return x == y || (x.is_nan() && y.is_nan());
    }
    strict_eq(a, b)
}

/// `value !== false`, the test two exports make against a raw property.
fn not_false(value: &Value) -> bool {
    *value != Value::Bool(false)
}

// ---- the coercions ------------------------------------------------------------------------------

/// `Array.prototype.join(",")`, which `String(array)` calls: null and `undefined` join as empty.
fn join_units(items: &[Value]) -> Units {
    let empty = |v: &Value| v.is_null() || js::is_undefined(v);
    let piece = |v: &Value| {
        if empty(v) {
            Units::new()
        } else {
            to_string_units(v)
        }
    };
    items
        .iter()
        .map(piece)
        .collect::<Vec<_>>()
        .join(&u16::from(b','))
}

/// `String(value)` as UTF-16 code units.
fn to_string_units(value: &Value) -> Units {
    if let Some(u) = js::string_units(value) {
        return u;
    }
    if let Some(n) = js::as_number(value) {
        return units(&js::number_to_string(n));
    }
    match value {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        Value::Array(items) => join_units(items),
        _ if js::is_undefined(value) => units("undefined"),
        _ => match marker(value) {
            Some(("$date", iso)) => units(&date_to_string(date_millis(iso))),
            Some(("$bigint", digits)) => units(digits.as_str().unwrap_or_default()),
            Some(("$map", _)) => units("[object Map]"),
            Some(("$set", _)) => units("[object Set]"),
            _ => units("[object Object]"),
        },
    }
}

/// The time value of a `$date`, which is what `Number(date)` and `date.valueOf()` give.
fn date_millis(iso: &Value) -> f64 {
    match iso.as_str() {
        Some("Invalid") | None => f64::NAN,
        Some(text) => parse_iso_millis(text).map_or(f64::NAN, |ms| ms as f64),
    }
}

/// JS whitespace, which `Number(string)` and `trim` take from both ends.
fn is_js_space(c: char) -> bool {
    matches!(c,
        '\u{9}'..='\u{D}' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `Number("0x1f")` and its octal and binary siblings.
fn radix_number(digits: &str, radix: u32) -> f64 {
    let mut value = 0.0_f64;
    for c in digits.chars() {
        let Some(d) = c.to_digit(radix) else {
            return f64::NAN;
        };
        value = value * f64::from(radix) + f64::from(d);
    }
    if digits.is_empty() { f64::NAN } else { value }
}

/// `Number(string)`: the StringNumericLiteral grammar, NaN for anything outside it. A lone
/// surrogate becomes U+FFFD here, which no literal holds, so it reaches NaN either way.
fn string_to_number(text: &[u16]) -> f64 {
    let owned = String::from_utf16_lossy(text);
    let trimmed = owned.trim_matches(is_js_space);
    match trimmed.get(..2) {
        Some("0x" | "0X") => return radix_number(&trimmed[2..], 16),
        Some("0o" | "0O") => return radix_number(&trimmed[2..], 8),
        Some("0b" | "0B") => return radix_number(&trimmed[2..], 2),
        _ => {}
    }
    let unsigned = trimmed.trim_start_matches(['+', '-']);
    match trimmed {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        // Rust's parser takes the same literals as JS, and also `inf`, `infinity` and `nan`:
        // asking for a digit or a `.` after the sign rules those three out.
        _ if unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') => {
            trimmed.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// `Number(value)`.
fn to_number(value: &Value) -> f64 {
    if let Some(n) = js::as_number(value) {
        return n;
    }
    if let Some(u) = js::string_units(value) {
        return string_to_number(&u);
    }
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        _ if js::is_undefined(value) => f64::NAN,
        // A `Date` answers ToPrimitive with its time value, every other object with its text.
        _ => match marker(value) {
            Some(("$date", iso)) => date_millis(iso),
            _ => string_to_number(&to_string_units(value)),
        },
    }
}

/// `Number(value) || 0`, the guard the source puts on nearly every amount it reads.
fn amount(value: &Value) -> f64 {
    let n = to_number(value);
    if n != 0.0 && !n.is_nan() { n } else { 0.0 }
}

/// The UTF-16 text of `ToPrimitive(value)`, or `None` when that primitive is not a string.
/// `hint_string` is what `+` asks for, where a `Date` answers with its text; a relational
/// operator asks for a number, where it answers with its time value.
fn primitive_text(value: &Value, hint_string: bool) -> Option<Units> {
    if let Some(u) = js::string_units(value) {
        return Some(u);
    }
    if js::as_number(value).is_some()
        || value.is_null()
        || value.is_boolean()
        || js::is_undefined(value)
    {
        return None;
    }
    match marker(value) {
        Some(("$bigint", _)) => None,
        Some(("$date", _)) if !hint_string => None,
        _ => Some(to_string_units(value)),
    }
}

/// Whether `ToPrimitive(value)` is a BigInt, which `+` refuses to mix with a number.
fn is_bigint(value: &Value) -> bool {
    matches!(marker(value), Some(("$bigint", _)))
}

/// JS `left + right`: a string on either side concatenates, a BigInt beside a non-BigInt throws,
/// everything else adds as numbers.
fn js_plus(left: &Value, right: &Value) -> Result<Value, String> {
    let (ls, rs) = (primitive_text(left, true), primitive_text(right, true));
    if ls.is_some() || rs.is_some() {
        let mut out = ls.unwrap_or_else(|| to_string_units(left));
        out.extend(rs.unwrap_or_else(|| to_string_units(right)));
        return Ok(text(&out));
    }
    if is_bigint(left) != is_bigint(right) {
        return Err(type_error(
            "Cannot mix BigInt and other types, use explicit conversions",
        ));
    }
    Ok(js::number(to_number(left) + to_number(right)))
}

/// JS `<` and friends: two strings compare by code unit, anything else through `ToNumber`.
/// `None` is the undefined result NaN gives, where every comparison is false.
fn relational(left: &Value, right: &Value) -> Option<std::cmp::Ordering> {
    if let (Some(x), Some(y)) = (primitive_text(left, false), primitive_text(right, false)) {
        return Some(x.cmp(&y));
    }
    let (x, y) = (to_number(left), to_number(right));
    x.partial_cmp(&y)
}

fn js_ge(left: &Value, right: &Value) -> bool {
    matches!(
        relational(left, right),
        Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal)
    )
}

fn js_le(left: &Value, right: &Value) -> bool {
    matches!(
        relational(left, right),
        Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal)
    )
}

/// JS `Math.min`: NaN wins over everything and `-0` sorts below `+0`, neither of which Rust's
/// `f64::min` does.
fn math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == b {
        return if a.is_sign_negative() { a } else { b };
    }
    if a < b { a } else { b }
}

/// JS `Math.max`, the mirror of `math_min`.
fn math_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == b {
        return if a.is_sign_positive() { a } else { b };
    }
    if a > b { a } else { b }
}

/// `String.prototype.padStart(len, "0")`.
fn pad_start(u: &[u16], len: usize) -> Units {
    if u.len() >= len {
        return u.to_vec();
    }
    let mut out = vec![u16::from(b'0'); len - u.len()];
    out.extend_from_slice(u);
    out
}

/// A template literal: `String(value)` followed by `suffix`.
fn template(value: &Value, suffix: &str) -> Value {
    let mut out = to_string_units(value);
    out.extend(units(suffix));
    text(&out)
}

// ---- dates --------------------------------------------------------------------------------------

/// `Date.UTC(year, month, date)` with the hours and below left at zero: `MakeFullYear`,
/// `MakeDay`, `MakeDate` and `TimeClip` in one.
fn date_utc(year: f64, month: f64, date: f64) -> f64 {
    if !year.is_finite() || !month.is_finite() || !date.is_finite() {
        return f64::NAN;
    }
    // V8 turns away a month past ten million either way before it folds months into years, and
    // it weighs the number whole: 10000000.5 is already too far. It sets no reachable bound on
    // the year, because any year that large needs a month this one refuses to come back in range.
    if !(-10_000_000.0..=10_000_000.0).contains(&month) {
        return f64::NAN;
    }
    let truncated = year.trunc();
    // A year of 0 to 99 means 19xx.
    let y = truncated
        + if (0.0..=99.0).contains(&truncated) {
            1900.0
        } else {
            0.0
        };
    let (m, dt) = (month.trunc(), date.trunc());
    let ym = y + (m / 12.0).floor();
    // No time value falls in these years, so the spec's "find such a t" finds none.
    if !(-300_000.0..=300_000.0).contains(&ym) {
        return f64::NAN;
    }
    let day = days_from_civil(ym as i64, m.rem_euclid(12.0) as i64 + 1, 1) as f64 + dt - 1.0;
    let t = day * DAY_MS as f64;
    if t.abs() > MAX_TIME { f64::NAN } else { t }
}

/// `new Date(ms).toISOString()`, which throws when the time value is not a date.
fn to_iso_string(ms: f64) -> Result<String, String> {
    if ms.is_nan() {
        return Err("RangeError: Invalid time value".into());
    }
    let ms = ms as i64;
    let (days, rest) = (ms.div_euclid(DAY_MS), ms.rem_euclid(DAY_MS));
    let (y, mo, d) = civil_from_days(days);
    // A year outside four digits is written with a sign and six.
    let year = match y {
        0..=9999 => format!("{y:04}"),
        _ => format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs()),
    };
    let (h, mi, s) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    Ok(format!(
        "{year}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{:03}Z",
        rest % 1000
    ))
}

/// The first `n` code units of `new Date(ms).toISOString()`.
fn iso_prefix(ms: f64, n: usize) -> Result<Units, String> {
    Ok(units(&to_iso_string(ms)?).into_iter().take(n).collect())
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// `String(date)`, which is `Date.prototype.toString`.
fn date_to_string(ms: f64) -> String {
    if ms.is_nan() {
        return "Invalid Date".into();
    }
    // Asia/Saigon's offset has history (`core/rust/RULES.md` rule 11): +7:06:30 before 1911,
    // then +7, +8, +9, +7, +8, +7, +8 and +7 again from 1975-06-13.
    let offset = saigon_offset_at(ms);
    let local = ms as i64 + offset;
    let (days, rest) = (local.div_euclid(DAY_MS), local.rem_euclid(DAY_MS));
    let (y, mo, d) = civil_from_days(days);
    // 1970-01-01 was a Thursday, which is index 4.
    let weekday = WEEKDAYS[((days + 4).rem_euclid(7)) as usize];
    let month = MONTHS[(mo - 1) as usize];
    let (h, mi, s) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    let year = if y < 0 {
        format!("-{:04}", -y)
    } else {
        format!("{y:04}")
    };
    // V8 prints the offset as hours and minutes, dropping the LMT seconds.
    let total_min = offset / 60_000;
    let (osign, total_min) = if total_min < 0 {
        ('-', -total_min)
    } else {
        ('+', total_min)
    };
    let (oh, om) = (total_min / 60, total_min % 60);
    format!(
        "{weekday} {month} {d:02} {year} {h:02}:{mi:02}:{s:02} GMT{osign}{oh:02}{om:02} (Indochina Time)"
    )
}

/// The time value of an ISO string as `Date.prototype.toISOString` writes it.
fn parse_iso_millis(iso: &str) -> Option<i64> {
    let negative = iso.starts_with('-');
    let body = iso.trim_start_matches(['+', '-']).trim_end_matches('Z');
    let mut parts = body.split(['-', 'T', ':', '.']);
    let mut next = || parts.next()?.parse::<i64>().ok();
    let (y, mo, d) = (next()?, next()?, next()?);
    let (h, mi, s, ms) = (next()?, next()?, next()?, next()?);
    let day = days_from_civil(if negative { -y } else { y }, mo, d);
    Some((((day * 24 + h) * 60 + mi) * 60 + s) * 1000 + ms)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

// ---- tax-rules.js -------------------------------------------------------------------------------

/// `TAX_RULES` (`tax-rules.js:8`), copied verbatim from the gated `tax-rules-rs` port.
/// Only the six `pit.*` and `ins.*` keys are reachable from here; the rest keep the table whole.
fn tax_rules() -> &'static [Value] {
    static RULES: OnceLock<Vec<Value>> = OnceLock::new();
    RULES.get_or_init(|| {
        let Value::Array(rules) = serde_json::json!([
        {"key": "vat.reduced8.window", "value": {"rate": 8, "baseRate": 10, "from": "2025-07-01", "to": "2026-12-31"}, "from": "2025-07-01", "to": "2026-12-31", "ref": "NĐ 174/2025/NĐ-CP Điều 1 (NQ 204/2025/QH15) — giảm 10% → 8% đến hết 31/12/2026, chưa thấy văn bản gia hạn"},
        {"key": "vat.cashThreshold", "value": 20000000, "from": null, "to": "2025-06-30", "ref": "TT 219/2013/TT-BTC Điều 15 — từ 20 triệu đồng trở lên"},
        {"key": "vat.cashThreshold", "value": 5000000, "from": "2025-07-01", "to": null, "ref": "NĐ 181/2025/NĐ-CP Điều 26; NĐ 320/2025 Điều 9.1.c (chi phí TNDN) — từ 05 triệu đồng trở lên đã gồm thuế"},
        {"key": "cit.rateTiers", "value": [{"maxRevenue": 3000000000_i64, "rate": 15}, {"maxRevenue": 50000000000_i64, "rate": 17}, {"maxRevenue": null, "rate": 20}], "from": "2025-01-01", "to": null, "ref": "Luật Thuế TNDN 67/2025/QH15; NĐ 320/2025/NĐ-CP Điều 11 — ≤3 tỷ 15%, >3 đến 50 tỷ 17%, còn lại 20%"},
        {"key": "cit.reduction30", "value": {"percent": 30, "maxRevenue": 10000000000_i64}, "from": "2026-01-01", "to": "2027-12-31", "ref": "NĐ 398/2026/NĐ-CP Điều 3 (NQ 43/2026/QH16) — giảm 30% thuế TNDN năm 2026, 2027 nếu doanh thu chính năm đó ≤ 10 tỷ"},
        {"key": "cit.exemptRevenue", "value": 1000000000, "from": "2026-01-01", "to": null, "ref": "NĐ 141/2026/NĐ-CP Điều 2 (thêm khoản 15 Điều 4 NĐ 320/2025) — DN tổng doanh thu năm ≤ 01 tỷ được miễn thuế TNDN, không tạm nộp"},
        {"key": "pit.brackets", "value": [{"upTo": 5000000, "rate": 5}, {"upTo": 10000000, "rate": 10}, {"upTo": 18000000, "rate": 15}, {"upTo": 32000000, "rate": 20}, {"upTo": 52000000, "rate": 25}, {"upTo": 80000000, "rate": 30}, {"upTo": null, "rate": 35}], "from": null, "to": "2025-12-31", "ref": "Luật Thuế TNCN 04/2007/QH12 (sửa bởi Luật 26/2012/QH13) Điều 22 — biểu 7 bậc"},
        {"key": "pit.brackets", "value": [{"upTo": 10000000, "rate": 5}, {"upTo": 30000000, "rate": 10}, {"upTo": 60000000, "rate": 20}, {"upTo": 100000000, "rate": 30}, {"upTo": null, "rate": 35}], "from": "2026-01-01", "to": null, "ref": "Luật Thuế TNCN 109/2025/QH15 Điều 9, Điều 29.2 — biểu 5 bậc từ kỳ tính thuế 2026"},
        {"key": "pit.deductions", "value": {"self": 11000000, "dependent": 4400000}, "from": null, "to": "2025-12-31", "ref": "NQ 954/2020/UBTVQH14"},
        {"key": "pit.deductions", "value": {"self": 15500000, "dependent": 6200000}, "from": "2026-01-01", "to": null, "ref": "NQ 110/2025/UBTVQH15"},
        {"key": "pit.casualThreshold", "value": {"threshold": 2000000, "rate": 10}, "from": null, "to": "2026-06-30", "ref": "TT 111/2013/TT-BTC Điều 25.1.i — khấu trừ 10% khoản chi từ 2 triệu đồng/lần"},
        {"key": "pit.casualThreshold", "value": {"threshold": 5000000, "rate": 10}, "from": "2026-07-01", "to": null, "ref": "NĐ 253/2026/NĐ-CP Điều 50.2 — khấu trừ 10% khoản chi từ 5 triệu đồng/lần"},
        {"key": "ins.rates", "value": {"employer": {"bhxh": 17.5, "bhyt": 3, "bhtn": 1, "kpcd": 2}, "employee": {"bhxh": 8, "bhyt": 1.5, "bhtn": 1}}, "from": null, "to": null, "ref": "Luật BHXH 41/2024/QH15; Luật BHYT; Luật Việc làm; Luật Công đoàn — tổng 32% (+ KPCĐ 2%); lao động nước ngoài không đóng BHTN"},
        {"key": "ins.caps", "value": {"bhxhBhyt": 46800000, "bhtnRegionMultiplier": 20}, "from": null, "to": "2026-06-30", "ref": "NĐ 73/2024/NĐ-CP (lương cơ sở 2,34 triệu) × 20"},
        {"key": "ins.caps", "value": {"bhxhBhyt": 50600000, "bhtnRegionMultiplier": 20}, "from": "2026-07-01", "to": null, "ref": "NĐ 161/2026/NĐ-CP (lương cơ sở 2,53 triệu) × 20"},
        {"key": "ins.regionMinWage", "value": {"I": 4960000, "II": 4410000, "III": 3860000, "IV": 3450000}, "from": "2024-07-01", "to": "2025-12-31", "ref": "NĐ 74/2024/NĐ-CP"},
        {"key": "ins.regionMinWage", "value": {"I": 5310000, "II": 4730000, "III": 4140000, "IV": 3700000}, "from": "2026-01-01", "to": "2026-12-31", "ref": "NĐ 293/2025/NĐ-CP"},
        {"key": "ins.regionMinWage", "value": {"I": 5700000, "II": 5080000, "III": 4450000, "IV": 4040000}, "from": "2027-01-01", "to": null, "ref": "NĐ 399/2026/NĐ-CP"},
        {"key": "holidays", "from": "2025-01-01", "to": "2025-12-31", "ref": "Bộ luật Lao động 2019 Điều 112; thông báo nghỉ lễ 2025", "value": [{"date": "2025-01-01", "name": "Tết Dương lịch"}, {"date": "2025-01-27", "name": "Tết Nguyên đán"}, {"date": "2025-01-28", "name": "Tết Nguyên đán"}, {"date": "2025-01-29", "name": "Tết Nguyên đán (mùng 1)"}, {"date": "2025-01-30", "name": "Tết Nguyên đán"}, {"date": "2025-01-31", "name": "Tết Nguyên đán"}, {"date": "2025-04-07", "name": "Giỗ Tổ Hùng Vương (10/3 âm lịch)"}, {"date": "2025-04-30", "name": "Ngày Chiến thắng"}, {"date": "2025-05-01", "name": "Quốc tế Lao động"}, {"date": "2025-09-01", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2025-09-02", "name": "Quốc khánh"}]},
        {"key": "holidays", "from": "2026-01-01", "to": "2026-12-31", "ref": "BLLĐ 2019 Điều 112; NQ 28/2026/QH16 Điều 2 (24/11); lịch nghỉ công chức 2026 (01–04/01, Tết 14–22/02, Quốc khánh 29/8–02/9)", "value": [{"date": "2026-01-01", "name": "Tết Dương lịch"}, {"date": "2026-01-02", "name": "Nghỉ hoán đổi Tết Dương lịch (làm bù thứ Bảy 10/01)"}, {"date": "2026-02-16", "name": "Tết Nguyên đán"}, {"date": "2026-02-17", "name": "Tết Nguyên đán (mùng 1)"}, {"date": "2026-02-18", "name": "Tết Nguyên đán"}, {"date": "2026-02-19", "name": "Tết Nguyên đán"}, {"date": "2026-02-20", "name": "Tết Nguyên đán"}, {"date": "2026-04-27", "name": "Nghỉ bù Giỗ Tổ Hùng Vương"}, {"date": "2026-04-30", "name": "Ngày Chiến thắng"}, {"date": "2026-05-01", "name": "Quốc tế Lao động"}, {"date": "2026-08-31", "name": "Nghỉ hoán đổi Quốc khánh (làm bù thứ Bảy 22/08)"}, {"date": "2026-09-01", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2026-09-02", "name": "Quốc khánh"}, {"date": "2026-11-24", "name": "Ngày Văn hóa Việt Nam"}]},
        {"key": "holidays", "from": "2027-01-01", "to": "2027-12-31", "ref": "BLLĐ 2019 Điều 112; NQ 28/2026/QH16 Điều 2; Bộ Nội vụ thông báo lịch nghỉ Tết, Quốc khánh 2027 (10/2026)", "value": [{"date": "2027-01-01", "name": "Tết Dương lịch"}, {"date": "2027-02-04", "name": "Tết Nguyên đán"}, {"date": "2027-02-05", "name": "Tết Nguyên đán"}, {"date": "2027-02-08", "name": "Tết Nguyên đán"}, {"date": "2027-02-09", "name": "Tết Nguyên đán"}, {"date": "2027-02-10", "name": "Tết Nguyên đán"}, {"date": "2027-04-16", "name": "Giỗ Tổ Hùng Vương (10/3 âm lịch — tính theo âm lịch, chưa có thông báo)"}, {"date": "2027-04-30", "name": "Ngày Chiến thắng"}, {"date": "2027-05-03", "name": "Nghỉ bù Quốc tế Lao động (01/5 là thứ Bảy)"}, {"date": "2027-09-02", "name": "Quốc khánh"}, {"date": "2027-09-03", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2027-11-24", "name": "Ngày Văn hóa Việt Nam"}]}
        ]) else {
            // INFALLIBLE: the literal above is a `json!` array, so the pattern always binds.
            unreachable!("a json! array")
        };
        rules
    })
}

/// `toRuleDate` (`tax-rules.js:110`): a `Date` as its local day, anything else as the first 10
/// UTF-16 units of `String(date ?? "")`.
fn to_rule_date(date: &Value) -> Units {
    if let Some(("$date", iso)) = marker(date) {
        let ms = date_millis(iso);
        if ms.is_nan() {
            return units("NaN-NaN-NaN");
        }
        // `getFullYear`/`getMonth`/`getDate` read in Asia/Saigon, whose offset has history
        // (`core/rust/RULES.md` rule 11), so a pre-1976 date is not a fixed +7 away from UTC.
        let (y, m, d) = civil_from_days((ms as i64 + saigon_offset_at(ms)).div_euclid(DAY_MS));
        return units(&format!("{y}-{m:02}-{d:02}"));
    }
    let all = if date.is_null() || js::is_undefined(date) {
        Units::new()
    } else {
        to_string_units(date)
    };
    all.into_iter().take(10).collect()
}

/// A rule's `from` or `to`; `None` when the source's `!r.from` holds (null or empty).
fn bound(rule: &Value, field: &str) -> Option<Units> {
    rule.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(units)
}

/// `payrollRule` (`payroll-calc.js:10`): the value of the first rule whose window holds the date.
fn payroll_rule(key: &str, date: &Value) -> Option<&'static Value> {
    let d = to_rule_date(date);
    let key = units(key);
    tax_rules()
        .iter()
        .find(|r| {
            r.get("key").and_then(Value::as_str).map(units).as_ref() == Some(&key)
                && bound(r, "from").is_none_or(|from| from <= d)
                && bound(r, "to").is_none_or(|to| d <= to)
        })
        .map(|r| &r["value"])
}

/// `payrollRule(...)` where the source then reads a property off it: a missing rule is `null`,
/// which throws there.
fn rule_value(key: &str, date: &Value) -> Value {
    payroll_rule(key, date).cloned().unwrap_or(Value::Null)
}

/// `payrollRule(...) || {}`, the shape two of the insurance reads take.
fn rule_object(key: &str, date: &Value) -> Value {
    match payroll_rule(key, date) {
        Some(value) if truthy(value) => value.clone(),
        _ => json!({}),
    }
}

// ---- chart-of-accounts.js -----------------------------------------------------------------------

/// What a plain object literal inherits, and so what `wages[region]` finds when the rule's value
/// has no such key of its own.
const OBJECT_PROTOTYPE_KEYS: [&str; 12] = [
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__proto__",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// `normalizeAccountingStandard(std) === "TT133"` (`chart-of-accounts.js:9`). Everything else,
/// `"TT200"` and the empty string included, reads as TT99.
fn is_tt133(std: &Value) -> bool {
    let nullish = std.is_null() || js::is_undefined(std);
    let s = if nullish {
        String::new()
    } else {
        String::from_utf16_lossy(&to_string_units(std))
    };
    s.trim_matches(is_js_space).to_uppercase() == "TT133"
}

// ---- the literals the source spells out ----------------------------------------------------------

/// `buildPayrollEntries` descriptions, in the order the `add` calls make them.
const DESCRIPTIONS: [&str; 9] = [
    "Tiền lương phải trả",
    "BHXH doanh nghiệp đóng",
    "BHYT doanh nghiệp đóng",
    "BHTN doanh nghiệp đóng",
    "Kinh phí công đoàn",
    "BHXH trừ lương người lao động",
    "BHYT trừ lương người lao động",
    "BHTN trừ lương người lao động",
    "Thuế TNCN khấu trừ",
];

/// `payrollQuarterSummaryAoa`: the header row, then one label per row.
const QUARTER_HEADER: [&str; 2] = ["Chỉ tiêu", "Giá trị"];
const QUARTER_LABELS: [&str; 10] = [
    "Tổng số người lao động",
    "Trong đó: cá nhân cư trú có hợp đồng lao động",
    "Tổng số cá nhân đã khấu trừ thuế",
    "Tổng thu nhập chịu thuế trả cho cá nhân",
    "Trong đó: cá nhân cư trú",
    "Trong đó: cá nhân không cư trú",
    "Tổng TNCT trả cho cá nhân thuộc diện khấu trừ",
    "Tổng số thuế TNCN đã khấu trừ",
    "Trong đó: cá nhân cư trú",
    "Trong đó: cá nhân không cư trú",
];

/// `payrollAnnualSettlementAoa`: the header row and the two `Diện` values.
const ANNUAL_HEADER: [&str; 11] = [
    "Mã NV",
    "Họ tên",
    "MST",
    "Diện",
    "TNCT",
    "BH bắt buộc",
    "Giảm trừ gia cảnh",
    "Thu nhập tính thuế",
    "Thuế phải nộp",
    "Đã khấu trừ",
    "Chênh lệch (+ nộp thêm)",
];
const SETTLED_FOR: &str = "Quyết toán thay";
const NOT_SETTLED_FOR: &str = "Không quyết toán thay";

/// `payrollSheetAoa`: the header row.
const SHEET_HEADER: [&str; 10] = [
    "Mã NV",
    "Họ tên",
    "Tổng thu nhập",
    "Phụ cấp miễn thuế",
    "BH người LĐ",
    "BH doanh nghiệp",
    "Giảm trừ",
    "Thu nhập tính thuế",
    "Thuế TNCN",
    "Thực lĩnh",
];

// ---- the exports ----------------------------------------------------------------------------------

/// `computePit`, as the number the other exports go on using.
fn pit(taxable: &Value, pay_date: &Value, months: &Value) -> f64 {
    let months = if js::is_undefined(months) {
        1.0
    } else {
        to_number(months)
    };
    let empty: Vec<Value> = Vec::new();
    let brackets = match payroll_rule("pit.brackets", pay_date) {
        Some(value) if truthy(value) => value.as_array().unwrap_or(&empty),
        _ => &empty,
    };
    let taxable = to_number(taxable);
    let (mut tax, mut lower) = (0.0_f64, 0.0_f64);
    for b in brackets {
        let up_to = prop(b, "upTo");
        let upper = if up_to.is_null() || js::is_undefined(&up_to) {
            f64::INFINITY
        } else {
            to_number(&up_to) * months
        };
        if taxable <= lower {
            break;
        }
        tax += (math_min(taxable, upper) - lower) * to_number(&prop(b, "rate")) / 100.0;
        lower = upper;
    }
    js::math_round(tax)
}

/// Port of `computePit` (`payroll-calc.js:22`).
pub fn compute_pit(taxable: Value, pay_date: Value, months: Value) -> Result<Value, String> {
    Ok(js::number(pit(&taxable, &pay_date, &months)))
}

/// `computeInsurance`, as the object the payslip then reads.
fn insurance(
    ins_salary: &Value,
    region: &Value,
    date: &Value,
    opts: &Value,
) -> Result<Value, String> {
    let opts = if js::is_undefined(opts) {
        json!({})
    } else {
        opts.clone()
    };
    let rates = rule_value("ins.rates", date);
    let caps = rule_object("ins.caps", date);
    let wages = rule_object("ins.regionMinWage", date);
    let region_key = if truthy(region) {
        String::from_utf16_lossy(&to_string_units(region))
    } else {
        "I".to_string()
    };
    let looked_up = prop(&wages, &region_key);
    // The lookup walks the prototype, so a region named after an `Object.prototype` member finds
    // one. Each of those is truthy and reads as NaN, which is all the three uses below tell apart.
    let (min_wage, min_wage_truthy) = if truthy(&looked_up) {
        (to_number(&looked_up), true)
    } else if js::is_undefined(&looked_up) && OBJECT_PROTOTYPE_KEYS.contains(&region_key.as_str()) {
        (f64::NAN, true)
    } else {
        (0.0, false)
    };

    let salary = to_number(ins_salary);
    let base = if salary > 0.0 {
        // `opts.partTime` is only read once the salary clears zero.
        if truthy(&read_prop(&opts, "partTime")?) && salary < min_wage {
            0.0
        } else {
            math_max(salary, min_wage)
        }
    } else {
        0.0
    };

    let cap = prop(&caps, "bhxhBhyt");
    let bhxh_base = math_min(
        base,
        if truthy(&cap) {
            to_number(&cap)
        } else {
            f64::INFINITY
        },
    );
    let bhtn_base = if truthy(&read_prop(&opts, "foreign")?) {
        0.0
    } else {
        let limit = if min_wage_truthy {
            min_wage * to_number(&prop(&caps, "bhtnRegionMultiplier"))
        } else {
            f64::INFINITY
        };
        math_min(base, limit)
    };

    let pct = |b: f64, r: &Value| js::math_round(b * to_number(r) / 100.0);
    let er = read_prop(&rates, "employer")?;
    let (er_bhxh, er_bhyt) = (
        pct(bhxh_base, &read_prop(&er, "bhxh")?),
        pct(bhxh_base, &read_prop(&er, "bhyt")?),
    );
    let (er_bhtn, er_kpcd) = (
        pct(bhtn_base, &read_prop(&er, "bhtn")?),
        pct(bhxh_base, &read_prop(&er, "kpcd")?),
    );
    let ee = read_prop(&rates, "employee")?;
    let (ee_bhxh, ee_bhyt, ee_bhtn) = (
        pct(bhxh_base, &read_prop(&ee, "bhxh")?),
        pct(bhxh_base, &read_prop(&ee, "bhyt")?),
        pct(bhtn_base, &read_prop(&ee, "bhtn")?),
    );

    let mut employer = Map::new();
    employer.insert("bhxh".into(), js::number(er_bhxh));
    employer.insert("bhyt".into(), js::number(er_bhyt));
    employer.insert("bhtn".into(), js::number(er_bhtn));
    employer.insert("kpcd".into(), js::number(er_kpcd));
    employer.insert(
        "total".into(),
        js::number(er_bhxh + er_bhyt + er_bhtn + er_kpcd),
    );
    let mut employee = Map::new();
    employee.insert("bhxh".into(), js::number(ee_bhxh));
    employee.insert("bhyt".into(), js::number(ee_bhyt));
    employee.insert("bhtn".into(), js::number(ee_bhtn));
    employee.insert("total".into(), js::number(ee_bhxh + ee_bhyt + ee_bhtn));

    let mut out = Map::new();
    out.insert("base".into(), js::number(base));
    out.insert("employer".into(), Value::Object(employer));
    out.insert("employee".into(), Value::Object(employee));
    Ok(Value::Object(out))
}

/// Port of `computeInsurance` (`payroll-calc.js:35`).
pub fn compute_insurance(
    ins_salary: Value,
    region: Value,
    date: Value,
    opts: Value,
) -> Result<Value, String> {
    insurance(&ins_salary, &region, &date, &opts)
}

/// `computePayslip`, as the object `computePayrollLine` then spreads.
fn payslip(employee: &Value, options: &Value) -> Result<Map<String, Value>, String> {
    let options = if js::is_undefined(options) {
        json!({})
    } else {
        options.clone()
    };
    // The destructuring reads `gross` first, so that is the property a null receiver names.
    let gross_raw = read_prop(&options, "gross")?;
    let allowances_raw = prop(&options, "allowancesTaxFree");
    let pay_date = prop(&options, "payDate");
    let period = prop(&options, "period");

    let gross = if js::is_undefined(&gross_raw) {
        0.0
    } else {
        amount(&gross_raw)
    };
    let allowances = math_min(
        if js::is_undefined(&allowances_raw) {
            0.0
        } else {
            amount(&allowances_raw)
        },
        gross,
    );

    let tested = if truthy(&period) {
        to_string_units(&period)
    } else {
        Units::new()
    };
    let ins_date = if is_month_string(&tested) {
        // Only a string or an array can read as `dddd-dd`; `.slice` then means a different method
        // on each, and an array's pieces reach `+` as their joined text.
        let (y, m) = if let Some(p) = js::string_units(&period) {
            (string_to_number(&p[..4]), string_to_number(&p[5..7]))
        } else if let Some(items) = period.as_array() {
            let piece = |from: usize, to: usize| {
                let end = to.min(items.len());
                let slice = if from >= end {
                    &[][..]
                } else {
                    &items[from..end]
                };
                string_to_number(&join_units(slice))
            };
            (piece(0, 4), piece(5, 7))
        } else {
            return Err(not_a_function("period.slice"));
        };
        text(&iso_prefix(date_utc(y, m, 0.0), 10)?)
    } else {
        pay_date.clone()
    };

    let emp = if truthy(employee) {
        employee.clone()
    } else {
        json!({})
    };
    let casual = truthy(&prop(&emp, "casual"));
    let ins = if casual {
        insurance(
            &json!(0),
            &prop(&emp, "region"),
            &ins_date,
            &js::undefined(),
        )?
    } else {
        let opts = json!({
            "foreign": truthy(&prop(&emp, "foreign")),
            "partTime": truthy(&prop(&emp, "partTime")),
        });
        insurance(
            &js::number(amount(&prop(&emp, "insSalary"))),
            &prop(&emp, "region"),
            &ins_date,
            &opts,
        )?
    };
    let ins_employee = to_number(&prop(&prop(&ins, "employee"), "total"));
    let ins_employer = to_number(&prop(&prop(&ins, "employer"), "total"));

    let mut r = Map::new();
    r.insert("gross".into(), js::number(gross));
    r.insert("allowancesTaxFree".into(), js::number(allowances));
    r.insert("ins".into(), ins);
    r.insert("insEmployee".into(), js::number(ins_employee));
    r.insert("insEmployer".into(), js::number(ins_employer));
    r.insert("deductionSelf".into(), json!(0));
    r.insert("deductionDependants".into(), json!(0));
    r.insert("taxable".into(), json!(0));
    r.insert("pit".into(), json!(0));

    let (taxable, tax) = if casual || truthy(&prop(&emp, "shortContract")) {
        let c = rule_value("pit.casualThreshold", &pay_date);
        let taxable = gross - allowances;
        let threshold = read_prop(&c, "threshold")?;
        let tax = if js_ge(&js::number(gross), &threshold) {
            js::math_round(taxable * to_number(&read_prop(&c, "rate")?) / 100.0)
        } else {
            0.0
        };
        (taxable, tax)
    } else if !not_false(&prop(&emp, "resident")) {
        let taxable = gross - allowances;
        (taxable, js::math_round(taxable * 0.2))
    } else {
        let d = rule_value("pit.deductions", &pay_date);
        let deduction_self = read_prop(&d, "self")?;
        let dependent = read_prop(&d, "dependent")?;
        let deduction_dependants = amount(&prop(&emp, "dependants")) * to_number(&dependent);
        r.insert("deductionSelf".into(), deduction_self.clone());
        r.insert(
            "deductionDependants".into(),
            js::number(deduction_dependants),
        );
        let taxable = math_max(
            0.0,
            gross - allowances - ins_employee - to_number(&deduction_self) - deduction_dependants,
        );
        (
            taxable,
            pit(&js::number(taxable), &pay_date, &js::undefined()),
        )
    };
    r.insert("taxable".into(), js::number(taxable));
    r.insert("pit".into(), js::number(tax));
    r.insert("net".into(), js::number(gross - ins_employee - tax));
    Ok(r)
}

/// `MONTH_RE.test(text)` for `/^\d{4}-\d{2}$/`, whose `\d` is ASCII only.
fn is_month_string(text: &[u16]) -> bool {
    let digit = |u: &u16| (0x30..=0x39).contains(u);
    text.len() == 7
        && text[..4].iter().all(digit)
        && text[4] == u16::from(b'-')
        && text[5..].iter().all(digit)
}

/// Port of `computePayslip` (`payroll-calc.js:55`).
pub fn compute_payslip(employee: Value, arg1: Value) -> Result<Value, String> {
    Ok(Value::Object(payslip(&employee, &arg1)?))
}

/// Port of `buildPayrollEntries` (`payroll-calc.js:84`).
pub fn build_payroll_entries(payroll: Value, std: Value) -> Result<Value, String> {
    let tt99 = !is_tt133(&std);
    let bhtn = if tt99 { "3386" } else { "3385" };
    let lines = if truthy(&payroll) {
        prop(&payroll, "lines")
    } else {
        payroll.clone()
    };
    let lines = if truthy(&lines) { lines } else { json!([]) };
    let items = lines
        .as_array()
        .ok_or_else(|| not_a_function("((payroll && payroll.lines) || []).forEach"))?;

    let mut sums: Map<String, Value> = Map::new();
    let mut add = |debit: &str, credit: &str, value: &Value, desc: &str| {
        let key = format!("{debit}|{credit}");
        let entry = sums.entry(key).or_insert_with(
            || json!({"debit": debit, "credit": credit, "amount": 0, "desc": desc}),
        );
        let total = to_number(&entry["amount"]) + amount(value);
        entry["amount"] = js::number(total);
    };

    for l in items {
        // `tt99 &&` short-circuits, so `l.dept` is only read under TT99.
        let exp = if tt99 && is_string(&read_prop(l, "dept")?, "sales") {
            "641"
        } else {
            "642"
        };
        let ins = read_prop(l, "ins")?;
        let side = |name: &str| {
            let v = if truthy(&ins) {
                prop(&ins, name)
            } else {
                ins.clone()
            };
            if truthy(&v) { v } else { json!({}) }
        };
        let (er, ee) = (side("employer"), side("employee"));
        add(exp, "334", &prop(l, "gross"), DESCRIPTIONS[0]);
        add(exp, "3383", &prop(&er, "bhxh"), DESCRIPTIONS[1]);
        add(exp, "3384", &prop(&er, "bhyt"), DESCRIPTIONS[2]);
        add(exp, bhtn, &prop(&er, "bhtn"), DESCRIPTIONS[3]);
        add(exp, "3382", &prop(&er, "kpcd"), DESCRIPTIONS[4]);
        add("334", "3383", &prop(&ee, "bhxh"), DESCRIPTIONS[5]);
        add("334", "3384", &prop(&ee, "bhyt"), DESCRIPTIONS[6]);
        add("334", bhtn, &prop(&ee, "bhtn"), DESCRIPTIONS[7]);
        add("334", "3335", &prop(l, "pit"), DESCRIPTIONS[8]);
    }
    let kept = sums
        .into_iter()
        .map(|(_, entry)| entry)
        .filter(|entry| to_number(&entry["amount"]) > 0.0)
        .collect();
    Ok(Value::Array(kept))
}

/// `computeAnnualSettlement`, as the map `payrollAnnualSettlementAoa` then reads.
fn annual_settlement(
    employee: &Value,
    lines: &Value,
    year: &Value,
) -> Result<Map<String, Value>, String> {
    let items = method_target(lines, "lines", "reduce")?;
    let sum = |key: &str| -> Result<f64, String> {
        let mut total = 0.0;
        for l in items {
            total += amount(&read_prop(l, key)?);
        }
        Ok(total)
    };
    let (gross, allowances) = (sum("gross")?, sum("allowancesTaxFree")?);
    let (ins_employee, withheld) = (sum("insEmployee")?, sum("pit")?);

    let mut r = Map::new();
    r.insert("gross".into(), js::number(gross));
    r.insert("allowancesTaxFree".into(), js::number(allowances));
    r.insert("insEmployee".into(), js::number(ins_employee));
    r.insert("withheld".into(), js::number(withheld));

    let eligible = truthy(employee)
        && not_false(&prop(employee, "resident"))
        && !truthy(&prop(employee, "casual"))
        && !truthy(&prop(employee, "shortContract"));
    if !eligible {
        r.insert("eligible".into(), Value::Bool(false));
        r.insert("taxable".into(), js::number(gross - allowances));
        r.insert("pitDue".into(), js::number(withheld));
        r.insert("diff".into(), json!(0));
        return Ok(r);
    }

    let year_end = template(year, "-12-31");
    let d = rule_value("pit.deductions", &year_end);
    let mut dep_months = 0.0;
    for l in items {
        let given = read_prop(l, "deductionDependants")?;
        dep_months += if given.is_null() || js::is_undefined(&given) {
            amount(&prop(employee, "dependants"))
        } else {
            js::math_round(to_number(&given) / to_number(&read_prop(&d, "dependent")?))
        };
    }
    let deduction = 12.0 * to_number(&read_prop(&d, "self")?)
        + dep_months * to_number(&read_prop(&d, "dependent")?);
    let taxable = math_max(0.0, gross - allowances - ins_employee - deduction);
    let pit_due = pit(&js::number(taxable), &year_end, &json!(12));
    r.insert("deduction".into(), js::number(deduction));
    r.insert("taxable".into(), js::number(taxable));
    r.insert("pitDue".into(), js::number(pit_due));
    r.insert("diff".into(), js::number(pit_due - withheld));
    r.insert("eligible".into(), Value::Bool(true));
    Ok(r)
}

/// Port of `computeAnnualSettlement` (`payroll-calc.js:112`).
pub fn compute_annual_settlement(
    employee: Value,
    lines: Value,
    year: Value,
) -> Result<Value, String> {
    Ok(Value::Object(annual_settlement(&employee, &lines, &year)?))
}

/// `st.employees.find(e => e.id === id) || {}`, which three exports share.
fn find_employee(st: &Value, id: &Value) -> Result<Value, String> {
    let employees = read_prop(st, "employees")?;
    let list = method_target(&employees, "st.employees", "find")?;
    for e in list {
        if strict_eq(&read_prop(e, "id")?, id) {
            return Ok(if truthy(e) { e.clone() } else { json!({}) });
        }
    }
    Ok(json!({}))
}

/// Port of `computePayrollLine` (`payroll-calc.js:128`).
pub fn compute_payroll_line(
    st: Value,
    line: Value,
    pay_date: Value,
    period: Value,
) -> Result<Value, String> {
    let employees = read_prop(&st, "employees")?;
    let list = method_target(&employees, "st.employees", "find")?;
    let mut emp = json!({});
    for e in list {
        // `line.employeeId` is read inside the callback, so an empty list never reaches it.
        if strict_eq(&read_prop(e, "id")?, &read_prop(&line, "employeeId")?) {
            emp = if truthy(e) { e.clone() } else { json!({}) };
            break;
        }
    }
    let options = json!({
        "gross": read_prop(&line, "gross")?,
        "allowancesTaxFree": read_prop(&line, "allowancesTaxFree")?,
        "payDate": pay_date,
        "period": period,
    });
    let slip = payslip(&emp, &options)?;

    let first_truthy = |a: Value, b: Value, fallback: Value| {
        if truthy(&a) {
            a
        } else if truthy(&b) {
            b
        } else {
            fallback
        }
    };
    let mut out = Map::new();
    out.insert("employeeId".into(), read_prop(&line, "employeeId")?);
    out.insert(
        "name".into(),
        first_truthy(prop(&emp, "name"), prop(&line, "name"), json!("")),
    );
    out.insert(
        "dept".into(),
        first_truthy(prop(&emp, "dept"), prop(&line, "dept"), json!("admin")),
    );
    out.extend(slip);
    Ok(Value::Object(out))
}

/// `payrollLinesPaidBetween`, as the list the report exports then group.
fn lines_paid_between(st: &Value, from: &Value, to: &Value) -> Result<Vec<Value>, String> {
    let payrolls = read_prop(st, "payrolls")?;
    let list = method_target(&payrolls, "st.payrolls", "filter")?;
    let mut out = Vec::new();
    for p in list {
        let pay_date = read_prop(p, "payDate")?;
        if !(js_ge(&pay_date, from) && js_le(&pay_date, to)) {
            continue;
        }
        let lines = prop(p, "lines");
        let lines = if truthy(&lines) { lines } else { json!([]) };
        // `flatMap` spreads an array and appends anything else whole.
        match lines.as_array() {
            Some(items) => out.extend(items.iter().cloned()),
            None => out.push(lines),
        }
    }
    Ok(out)
}

/// Port of `payrollLinesPaidBetween` (`payroll-calc.js:134`).
pub fn payroll_lines_paid_between(st: Value, from: Value, to: Value) -> Result<Value, String> {
    Ok(Value::Array(lines_paid_between(&st, &from, &to)?))
}

/// Port of `findPayrollEmployee` (`payroll-calc.js:138`).
pub fn find_payroll_employee(st: Value, id: Value) -> Result<Value, String> {
    find_employee(&st, &id)
}

/// Port of `payrollQuarterSummaryAoa` (`payroll-calc.js:143`).
pub fn payroll_quarter_summary_aoa(st: Value, year: Value, q: Value) -> Result<Value, String> {
    let quarter = to_number(&q);
    let from = {
        let mut u = to_string_units(&year);
        u.push(u16::from(b'-'));
        u.extend(pad_start(
            &units(&js::number_to_string(quarter * 3.0 - 2.0)),
            2,
        ));
        u.extend(units("-01"));
        text(&u)
    };
    let to = text(&iso_prefix(
        date_utc(to_number(&year), quarter * 3.0, 0.0),
        10,
    )?);
    let lines = lines_paid_between(&st, &from, &to)?;
    // The first row is `ids(all)`, whose `.map(l => l.employeeId)` runs over every line before
    // anything else reads one, so a null line throws there.
    for l in &lines {
        read_prop(l, "employeeId")?;
    }

    let is_resident = |l: &Value| -> Result<bool, String> {
        let employee = find_employee(&st, &prop(l, "employeeId"))?;
        Ok(not_false(&prop(&employee, "resident")))
    };
    // `new Set(...).size` counts by SameValueZero.
    let count = |kept: &[&Value]| {
        let mut seen: Vec<Value> = Vec::new();
        for l in kept {
            let id = prop(l, "employeeId");
            if !seen.iter().any(|other| same_value_zero(other, &id)) {
                seen.push(id);
            }
        }
        js::number(seen.len() as f64)
    };
    let sum = |kept: &[&Value], key: &str| {
        let mut total = 0.0;
        for l in kept {
            total += if key == "tnct" {
                to_number(&prop(l, "gross")) - to_number(&prop(l, "allowancesTaxFree"))
            } else {
                amount(&prop(l, key))
            };
        }
        js::number(total)
    };

    let all: Vec<&Value> = lines.iter().collect();
    let mut residents: Vec<&Value> = Vec::new();
    let mut non_residents: Vec<&Value> = Vec::new();
    let mut contracted: Vec<&Value> = Vec::new();
    for l in &lines {
        if is_resident(l)? {
            residents.push(l);
            if !truthy(&prop(
                &find_employee(&st, &prop(l, "employeeId"))?,
                "casual",
            )) {
                contracted.push(l);
            }
        } else {
            non_residents.push(l);
        }
    }
    let withheld: Vec<&Value> = lines
        .iter()
        .filter(|l| relational(&prop(l, "pit"), &json!(0)) == Some(std::cmp::Ordering::Greater))
        .collect();

    let values = [
        count(&all),
        count(&contracted),
        count(&withheld),
        sum(&all, "tnct"),
        sum(&residents, "tnct"),
        sum(&non_residents, "tnct"),
        sum(&withheld, "tnct"),
        sum(&all, "pit"),
        sum(&residents, "pit"),
        sum(&non_residents, "pit"),
    ];
    let mut rows = vec![Value::Array(
        QUARTER_HEADER.iter().map(|s| json!(s)).collect(),
    )];
    for (label, value) in QUARTER_LABELS.iter().zip(values) {
        rows.push(json!([label, value]));
    }
    Ok(Value::Array(rows))
}

/// Port of `payrollAnnualSettlementAoa` (`payroll-calc.js:165`).
pub fn payroll_annual_settlement_aoa(st: Value, year: Value) -> Result<Value, String> {
    let lines = lines_paid_between(&st, &template(&year, "-01-01"), &template(&year, "-12-31"))?;
    // A `Map` keyed by SameValueZero, in the order the keys first appear.
    let mut by_employee: Vec<(Value, Vec<Value>)> = Vec::new();
    for l in lines {
        let id = read_prop(&l, "employeeId")?;
        match by_employee
            .iter_mut()
            .find(|(key, _)| same_value_zero(key, &id))
        {
            Some((_, group)) => group.push(l),
            None => by_employee.push((id, vec![l])),
        }
    }

    let mut rows = vec![Value::Array(
        ANNUAL_HEADER.iter().map(|s| json!(s)).collect(),
    )];
    for (id, group) in by_employee {
        let e = find_employee(&st, &id)?;
        let r = annual_settlement(&e, &Value::Array(group.clone()), &year)?;
        let name = prop(&e, "name");
        let name = if truthy(&name) {
            name
        } else {
            let fallback = prop(&group[0], "name");
            if truthy(&fallback) {
                fallback
            } else {
                json!("")
            }
        };
        let tax_code = prop(&e, "taxCode");
        let deduction = r.get("deduction").cloned().unwrap_or_else(js::undefined);
        rows.push(Value::Array(vec![
            id,
            name,
            if truthy(&tax_code) {
                tax_code
            } else {
                json!("")
            },
            json!(if r["eligible"] == Value::Bool(true) {
                SETTLED_FOR
            } else {
                NOT_SETTLED_FOR
            }),
            js::number(to_number(&r["gross"]) - to_number(&r["allowancesTaxFree"])),
            r["insEmployee"].clone(),
            if truthy(&deduction) {
                deduction
            } else {
                json!(0)
            },
            r["taxable"].clone(),
            r["pitDue"].clone(),
            r["withheld"].clone(),
            r["diff"].clone(),
        ]));
    }
    Ok(Value::Array(rows))
}

/// Port of `payrollSheetAoa` (`payroll-calc.js:177`).
pub fn payroll_sheet_aoa(p: Value) -> Result<Value, String> {
    let lines = read_prop(&p, "lines")?;
    let items = lines.as_array().ok_or_else(|| {
        type_error("p.lines.map is not a function or its return value is not iterable")
    })?;
    let mut rows = vec![Value::Array(
        SHEET_HEADER.iter().map(|s| json!(s)).collect(),
    )];
    for l in items {
        rows.push(Value::Array(vec![
            read_prop(l, "employeeId")?,
            prop(l, "name"),
            prop(l, "gross"),
            prop(l, "allowancesTaxFree"),
            prop(l, "insEmployee"),
            prop(l, "insEmployer"),
            js_plus(&prop(l, "deductionSelf"), &prop(l, "deductionDependants"))?,
            prop(l, "taxable"),
            prop(l, "pit"),
            prop(l, "net"),
        ]));
    }
    Ok(Value::Array(rows))
}

// ================================================================= Asia/Saigon

/// Asia/Saigon as node's ICU knows it: `(first UTC instant of the segment, offset east in ms)`.
/// The zone is UTC+7 today but was not always, so `core/rust/RULES.md` rule 11 forbids a fixed
/// offset wherever a result can depend on it. The first segment runs from the beginning of time;
/// LMT and PLMT share one offset, +7:06:30.
const SAIGON: [(f64, i64); 9] = [
    (f64::NEG_INFINITY, 25_590_000),
    (-1_851_577_590_000.0, 25_200_000),
    (-852_105_600_000.0, 28_800_000),
    (-782_643_600_000.0, 32_400_000),
    (-767_869_200_000.0, 25_200_000),
    (-718_095_600_000.0, 28_800_000),
    (-457_772_400_000.0, 25_200_000),
    (-315_648_000_000.0, 28_800_000),
    (171_820_800_000.0, 25_200_000),
];

/// `LocalTZA(t, true)`: the offset in force at a UTC instant.
fn saigon_offset_at(utc_ms: f64) -> i64 {
    let mut offset = SAIGON[0].1;
    for (start, value) in &SAIGON[1..] {
        if utc_ms >= *start {
            offset = *value;
        } else {
            break;
        }
    }
    offset
}
