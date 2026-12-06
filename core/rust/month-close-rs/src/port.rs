//! The Rust port of `month-close.js`.
//!
//! `computeMonthCloseSteps` and `depreciationStatus` stay in JS. They read the UI-module globals
//! `root.computeDashboardHealth`, `root.computePayrollAccrualSuggestions` and `root.faDepEntries`,
//! which no file of `core/` defines, so `core/rust/RULES.md` rule 1 does not make them present and
//! Rust cannot reach them (ADR-016, `rust/MAP.md` open question 5).
//!
//! No export here declares a parameter type, so each one carries JS's own coercions: `String(x)`,
//! `Number(x)`, `+`, truthiness and property access. A call can hold null, a boolean, a number, a
//! string, an array, a plain object, `undefined` or a `Date`, which is what the app stores and
//! what `record` generates; the other wire markers (`$map`, `$set`, `$bigint`, `$bytes`) reach
//! neither, so they read here as the plain objects their JSON spells.
//!
//! An error's message is not part of the contract, only its class is (ADR-005), so the messages
//! below name the class and say enough to place the throw.

#![forbid(unsafe_code)]

use serde_json::{Map, Value};

use crate::js;

const DAY_MS: i64 = 86_400_000;
/// The largest magnitude of a JS time value; `TimeClip` turns anything past it into NaN.
const MAX_TIME: f64 = 8.64e15;

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// The `$name` and payload of a marker object, the form `index.cjs` gives a JS value that JSON
/// has no shape for.
fn marker(value: &Value) -> Option<(&str, &Value)> {
    let (key, payload) = value.as_object().filter(|o| o.len() == 1)?.iter().next()?;
    key.starts_with('$').then_some((key.as_str(), payload))
}

/// JS truthiness.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::String(s) => !s.is_empty(),
        Value::Array(_) => true,
        _ => js::as_number(value).map_or(!js::is_undefined(value), |n| n != 0.0 && !n.is_nan()),
    }
}

/// `value.key`: only a plain object carries own keys, so every other value answers `undefined`.
/// The callers that can meet null or `undefined` check for them first, as JS throws there.
fn prop(value: &Value, key: &str) -> Value {
    match value.as_object().filter(|_| marker(value).is_none()) {
        Some(object) => object.get(key).cloned().unwrap_or_else(js::undefined),
        None => js::undefined(),
    }
}

/// Whether `value` is exactly the JS string `text`.
fn is_string(value: &Value, text: &str) -> bool {
    js::string_units(value).as_deref() == Some(units(text).as_slice())
}

// ---- the coercions --------------------------------------------------------------------------

/// `String(value)` as UTF-16 code units.
fn to_string_units(value: &Value) -> Vec<u16> {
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
        // `String(date)` opens with a weekday name, so it holds no `-` in its first seven code
        // units and sorts above any date string. Those two facts are the whole of what this unit
        // reads from a `Date`: it reaches a `>=` against a string that starts with a digit or a
        // sign, a `split("-")` of those seven units, and a concatenation that `Number` then
        // turns into NaN. The rest of V8's format never shows, so the port leaves it unwritten.
        _ if matches!(marker(value), Some(("$date", _))) => units("Www Mmm 00 0000 00:00:00"),
        _ => units("[object Object]"),
    }
}

/// `Array.prototype.join(",")`, which `String(array)` calls: null and `undefined` join as empty.
fn join_units(items: &[Value]) -> Vec<u16> {
    let empty = |v: &Value| v.is_null() || js::is_undefined(v);
    let piece = |v: &Value| {
        if empty(v) {
            Vec::new()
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

/// The time value of a `$date`, which is what `Number(date)` and `date.valueOf()` give.
fn date_millis(iso: &Value) -> f64 {
    match iso.as_str() {
        Some("Invalid") | None => f64::NAN,
        Some(text) => parse_iso_millis(text).map_or(f64::NAN, |ms| ms as f64),
    }
}

/// JS whitespace, which `Number(string)` trims from both ends.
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

/// `left + right` with `left` a number: `+` concatenates as soon as ToPrimitive gives a string,
/// and only these right-hand values stay numbers.
fn js_add(left: f64, right: &Value) -> f64 {
    let numeric = right.is_null()
        || right.is_boolean()
        || js::is_undefined(right)
        || js::as_number(right).is_some();
    if numeric {
        return left + to_number(right);
    }
    let mut text = units(&js::number_to_string(left));
    text.extend(to_string_units(right));
    string_to_number(&text)
}

// ---- dates ----------------------------------------------------------------------------------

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
fn iso_prefix(ms: f64, n: usize) -> Result<Vec<u16>, String> {
    Ok(units(&to_iso_string(ms)?).into_iter().take(n).collect())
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

// ---- pieces the exports share ---------------------------------------------------------------

/// The string `month.split("-")` needs, which only a string answers. `destructured` is true where
/// the source destructures the call directly (`const [y, m] = month.split("-")`), which changes
/// V8's message for a non-string.
fn month_string(value: &Value, destructured: bool) -> Result<Vec<u16>, String> {
    if let Some(text) = js::string_units(value) {
        return Ok(text);
    }
    Err(if value.is_null() {
        "TypeError: Cannot read properties of null (reading 'split')".into()
    } else if js::is_undefined(value) {
        "TypeError: Cannot read properties of undefined (reading 'split')".into()
    } else if destructured {
        "TypeError: month.split is not a function or its return value is not iterable".into()
    } else {
        "TypeError: month.split is not a function".into()
    })
}

/// `month.split("-")`, which always yields at least one part.
fn split_month(month: &[u16]) -> Vec<&[u16]> {
    month.split(|unit| *unit == u16::from(b'-')).collect()
}

/// `const [y, m] = month.split("-").map(Number)`. One part leaves `m` undefined, which every
/// caller then hands to `Date.UTC` as NaN.
fn month_numbers(month: &[u16]) -> (f64, f64) {
    let parts = split_month(month);
    let m = parts.get(1).map_or(f64::NAN, |p| string_to_number(p));
    (string_to_number(parts[0]), m)
}

/// `monthBounds(month).end`.
fn bounds_end(month: &[u16]) -> Result<Vec<u16>, String> {
    let (y, m) = month_numbers(month);
    iso_prefix(date_utc(y, m, 0.0), 10)
}

/// `addMonths(month, delta)` with the delta already a number, as `pickCloseMonth` passes it.
fn add_months_by(month: &[u16], delta: f64) -> Result<Vec<u16>, String> {
    let (y, m) = month_numbers(month);
    iso_prefix(date_utc(y, m - 1.0 + delta, 1.0), 7)
}

/// `String((st && st.lockedThrough) || "")`.
fn locked_through(st: &Value) -> Vec<u16> {
    // `st && st.lockedThrough` is falsy whenever either side is, and `|| ""` empties it.
    let locked = prop(st, "lockedThrough");
    if !truthy(st) || !truthy(&locked) {
        return Vec::new();
    }
    to_string_units(&locked)
}

/// `MONTH_RE.test(text)` for `/^\d{4}-\d{2}$/`, whose `\d` is ASCII only.
fn is_month_string(text: &[u16]) -> bool {
    let digit = |u: &u16| (0x30..=0x39).contains(u);
    text.len() == 7
        && text[..4].iter().all(digit)
        && text[4] == u16::from(b'-')
        && text[5..].iter().all(digit)
}

/// The elements of a value that answers `.some` or `.filter`, which only an array does.
fn elements<'a>(value: &'a Value, method: &str) -> Result<&'a Vec<Value>, String> {
    let fail = || format!("TypeError: value.{method} is not a function");
    value.as_array().ok_or_else(fail)
}

// ---- the exports ----------------------------------------------------------------------------

/// Port of `pickCloseMonth` (`month-close.js:30`).
pub fn pick_close_month(st: Value, today_iso: Value) -> Result<Value, String> {
    let blank = Value::String(String::new());
    let today = if truthy(&today_iso) {
        &today_iso
    } else {
        &blank
    };
    let current: Vec<u16> = to_string_units(today).into_iter().take(7).collect();
    if !is_month_string(&current) {
        return Ok(Value::String(String::new()));
    }
    let previous = add_months_by(&current, -1.0)?;
    let locked = locked_through(&st);
    if locked.is_empty() {
        return Ok(js::utf16_string(&previous));
    }
    let head: Vec<u16> = locked.iter().copied().take(7).collect();
    // A `lockedThrough` that ends its month moves the answer on to the next one.
    let delta = f64::from(u8::from(bounds_end(&head)? == locked));
    let month = add_months_by(&head, delta)?;
    Ok(js::utf16_string(&month.min(previous)))
}

/// Port of `summarizeMonthClose` (`month-close.js:131`).
pub fn summarize_month_close(steps: Value) -> Result<Value, String> {
    let empty = Vec::new();
    let list = if truthy(&steps) {
        elements(&steps, "filter")?
    } else {
        &empty
    };
    let mut done = 0_i64;
    for item in list {
        if item.is_null() {
            return Err("TypeError: Cannot read properties of null (reading 'status')".into());
        }
        if js::is_undefined(item) {
            return Err("TypeError: Cannot read properties of undefined (reading 'status')".into());
        }
        done += i64::from(!is_string(&prop(item, "status"), "todo"));
    }
    let total = list.len() as i64;
    let mut out = Map::new();
    out.insert("done".into(), Value::from(done));
    out.insert("total".into(), Value::from(total));
    out.insert("complete".into(), Value::Bool(total > 0 && done == total));
    Ok(Value::Object(out))
}

/// Port of `monthBounds` (`month-close.js:12`).
pub fn month_bounds(month: Value) -> Result<Value, String> {
    let text = month_string(&month, false)?;
    let (y, m) = month_numbers(&text);
    // `toISOString` throws before the object is built when either number is not a date.
    let end = iso_prefix(date_utc(y, m, 0.0), 10)?;
    let mut start = text;
    start.extend(units("-01"));
    let mut out = Map::new();
    out.insert("start".into(), js::utf16_string(&start));
    out.insert("end".into(), js::utf16_string(&end));
    out.insert("year".into(), js::number(y));
    out.insert("monthNo".into(), js::number(m));
    Ok(Value::Object(out))
}

/// Port of `addMonths` (`month-close.js:18`).
pub fn add_months(month: Value, delta: Value) -> Result<Value, String> {
    let (y, m) = month_numbers(&month_string(&month, false)?);
    // `m - 1` is a number, but `+ delta` concatenates once ToPrimitive gives a string.
    let shifted = js_add(m - 1.0, &delta);
    Ok(js::utf16_string(&iso_prefix(date_utc(y, shifted, 1.0), 7)?))
}

/// Port of `monthLabel` (`month-close.js:24`).
pub fn month_label(month: Value) -> Result<Value, String> {
    let text = month_string(&month, true)?;
    let parts = split_month(&text);
    let number = parts.get(1).map_or(f64::NAN, |p| string_to_number(p));
    let mut out = units(&js::number_to_string(number));
    out.push(u16::from(b'/'));
    out.extend_from_slice(parts[0]);
    Ok(js::utf16_string(&out))
}

/// Port of `isLockedThrough` (`month-close.js:41`).
pub fn is_locked_through(st: Value, month: Value) -> Result<Value, String> {
    let locked = locked_through(&st);
    if locked.is_empty() {
        return Ok(Value::Bool(false));
    }
    Ok(Value::Bool(
        locked >= bounds_end(&month_string(&month, false)?)?,
    ))
}

/// Port of `provisionStatus` (`month-close.js:62`).
pub fn provision_status(st: Value, year: Value) -> Result<Value, String> {
    let y = to_number(&year);
    // `st && st.vouchers || []`: an absent or falsy list leaves nothing to look through.
    let vouchers = prop(&st, "vouchers");
    let empty = Vec::new();
    let list = if truthy(&st) && truthy(&vouchers) {
        elements(&vouchers, "some")?
    } else {
        &empty
    };
    let posted = |v: &Value| {
        truthy(v)
            && is_string(&prop(v, "type"), "general_journal")
            && js::as_number(&prop(v, "provisionYear")) == Some(y)
    };
    Ok(Value::String(
        if list.iter().any(posted) {
            "done"
        } else {
            "todo"
        }
        .into(),
    ))
}
