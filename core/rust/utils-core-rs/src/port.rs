//! The Rust port of `utils-core.js`.
//!
//! Everything here works on UTF-16 code units, because the source indexes, slices and matches
//! strings the way JS does. `naturalCompare`, `getLocalDateString` and `formatDateDisplay` stay
//! in JS; see the crate README and `rust/MAP.md`.

#![forbid(unsafe_code)]

mod nfd;

use crate::js;
use serde_json::{Map, Value};

type Units = Vec<u16>;

fn units(s: &str) -> Units {
    s.encode_utf16().collect()
}

fn text(u: &[u16]) -> Value {
    js::utf16_string(u)
}

fn type_error(message: &str) -> String {
    format!("TypeError: {message}")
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

// ---- JS values --------------------------------------------------------------------------------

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

/// `String(value == null ? "" : value)`, the guard three of the exports share.
fn nullish_as_empty(value: &Value) -> Units {
    if value.is_null() || js::is_undefined(value) {
        Units::new()
    } else {
        js_string(value)
    }
}

/// JS `String(value)` as UTF-16 code units.
fn js_string(value: &Value) -> Units {
    if let Some(u) = js::string_units(value) {
        return u;
    }
    if let Some(n) = js::as_number(value) {
        return units(&js::number_to_string(n));
    }
    match value {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        // `Array.prototype.join(",")`, where null and undefined items read as empty.
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                _ if item.is_null() || js::is_undefined(item) => Units::new(),
                _ => js_string(item),
            })
            .collect::<Vec<_>>()
            .join(&u16::from(b',')),
        _ if js::is_undefined(value) => units("undefined"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$bigint") => {
            units(o.get("$bigint").and_then(Value::as_str).unwrap_or_default())
        }
        Value::Object(o) if o.len() == 1 && o.contains_key("$map") => units("[object Map]"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$set") => units("[object Set]"),
        _ => units("[object Object]"),
    }
}

/// JS `ToNumber`.
fn to_number(value: &Value) -> f64 {
    if let Some(n) = js::as_number(value) {
        return n;
    }
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        // A string or an array goes through its text; every other object reads as NaN.
        Value::String(_) | Value::Array(_) => string_to_number(&js_string(value)),
        _ if js::string_units(value).is_some() => string_to_number(&js_string(value)),
        _ => f64::NAN,
    }
}

/// What JS `SameValueZero` compares, as a key that hashes: two values are the same key exactly
/// when this is equal for both. `None` is a key equal to nothing, its own copy included: an
/// object is the same key only when it is the same object, and every object a call carries is a
/// distinct one.
fn svz_key(v: &Value) -> Option<(u8, u64, Units)> {
    // Every NaN is one key and `-0` is the key `0`, which is what `x == y || both NaN` says.
    let fold = |n: f64| if n.is_nan() { f64::NAN } else { n + 0.0 }.to_bits();
    match (js::as_number(v), js::string_units(v), v) {
        (Some(n), _, _) => Some((0, fold(n), Units::new())),
        (_, Some(u), _) => Some((1, 0, u)),
        (_, _, Value::Null) => Some((2, 0, Units::new())),
        (_, _, Value::Bool(b)) => Some((3, u64::from(*b), Units::new())),
        _ => js::is_undefined(v).then(|| (4, 0, Units::new())),
    }
}

/// JS `SameValueZero`, the equality `Map` keys use.
fn same_value_zero(a: &Value, b: &Value) -> bool {
    matches!((svz_key(a), svz_key(b)), (Some(x), Some(y)) if x == y)
}

// ---- strings ----------------------------------------------------------------------------------

/// JS `WhiteSpace` and `LineTerminator`: what `trim`, `\s` and `ToNumber` skip. U+FEFF counts and
/// U+0085 does not, the other way round from Rust's `char::is_whitespace`.
const SPACES: [u16; 14] = [
    0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000,
    0xFEFF,
];

fn is_space(unit: u16) -> bool {
    SPACES.contains(&unit) || (0x2000..=0x200A).contains(&unit)
}

fn trim(u: &[u16]) -> &[u16] {
    let keep = |&c: &u16| !is_space(c);
    let start = u.iter().position(keep).unwrap_or(u.len());
    &u[start..u.iter().rposition(keep).map_or(start, |i| i + 1)]
}

/// JS `toLowerCase`/`toUpperCase`, which are Unicode's full case mappings. Lone surrogates pass
/// through, so the conversion runs over the well-formed stretches between them.
fn map_case(u: &[u16], upper: bool) -> Units {
    let convert = |s: &str| {
        if upper {
            s.to_uppercase()
        } else {
            s.to_lowercase()
        }
    };
    if let Ok(s) = String::from_utf16(u) {
        return units(&convert(&s));
    }
    let mut out = Units::new();
    let mut run = String::new();
    for decoded in char::decode_utf16(u.iter().copied()) {
        match decoded {
            Ok(c) => run.push(c),
            Err(lone) => {
                out.extend(units(&convert(&run)));
                run.clear();
                out.push(lone.unpaired_surrogate());
            }
        }
    }
    out.extend(units(&convert(&run)));
    out
}

fn lower(u: &[u16]) -> Units {
    map_case(u, false)
}

fn upper(u: &[u16]) -> Units {
    map_case(u, true)
}

fn contains(haystack: &[u16], needle: &[u16]) -> bool {
    needle.is_empty() || haystack.windows(needle.len()).any(|w| w == needle)
}

fn index_of(haystack: &[u16], needle: u16) -> Option<usize> {
    haystack.iter().position(|&c| c == needle)
}

fn count_of(haystack: &[u16], needle: u16) -> usize {
    haystack.iter().filter(|&&c| c == needle).count()
}

fn without(u: &[u16], drop: u16) -> Units {
    u.iter().copied().filter(|&c| c != drop).collect()
}

/// `str.replace(ch, with)`: the first occurrence only.
fn replace_first(u: &[u16], from: u16, to: u16) -> Units {
    let mut out = u.to_vec();
    if let Some(i) = index_of(u, from) {
        out[i] = to;
    }
    out
}

fn is_ascii_digit(unit: u16) -> bool {
    (0x30..=0x39).contains(&unit)
}

/// Splits on runs of `\s` and drops the empty pieces, as `split(/\s+/).filter(Boolean)` does.
fn split_spaces(u: &[u16]) -> Vec<Units> {
    u.split(|&c| is_space(c))
        .filter(|part| !part.is_empty())
        .map(<[u16]>::to_vec)
        .collect()
}

// ---- numbers ----------------------------------------------------------------------------------

/// The length of the longest `StrDecimalLiteral` at the start of `u`, with its sign, or `None`
/// when there is none. Hexadecimal is not part of this grammar.
fn decimal_prefix(u: &[u16]) -> Option<usize> {
    let mut i = 0;
    if i < u.len() && (u[i] == u16::from(b'+') || u[i] == u16::from(b'-')) {
        i += 1;
    }
    let int_digits = u[i..].iter().take_while(|&&c| is_ascii_digit(c)).count();
    i += int_digits;
    let mut frac_digits = 0;
    if i < u.len() && u[i] == u16::from(b'.') {
        frac_digits = u[i + 1..]
            .iter()
            .take_while(|&&c| is_ascii_digit(c))
            .count();
        i += 1 + frac_digits;
    }
    if int_digits == 0 && frac_digits == 0 {
        return None;
    }
    if i < u.len() && (u[i] == u16::from(b'e') || u[i] == u16::from(b'E')) {
        let mut j = i + 1;
        if j < u.len() && (u[j] == u16::from(b'+') || u[j] == u16::from(b'-')) {
            j += 1;
        }
        let exp_digits = u[j..].iter().take_while(|&&c| is_ascii_digit(c)).count();
        if exp_digits > 0 {
            i = j + exp_digits;
        }
    }
    Some(i)
}

/// Splits off a leading `+` or `-`, as both numeric grammars start by doing.
fn signed(u: &[u16]) -> (f64, &[u16]) {
    match u.first().map(|&c| u8::try_from(c).unwrap_or(0)) {
        Some(b'-') => (-1.0, &u[1..]),
        Some(b'+') => (1.0, &u[1..]),
        _ => (1.0, u),
    }
}

/// JS `Number(string)`: the whole string after trimming, empty meaning zero. This grammar, unlike
/// `parseFloat`'s, also takes `0x`, `0o` and `0b` literals.
fn string_to_number(u: &[u16]) -> f64 {
    let t = trim(u);
    if t.is_empty() {
        return 0.0;
    }
    let radix = match t
        .get(1)
        .map(|&c| u8::try_from(u32::from(c) | 0x20).unwrap_or(0))
    {
        _ if t.len() < 3 || t[0] != u16::from(b'0') => None,
        Some(b'x') => Some(16),
        Some(b'o') => Some(8),
        Some(b'b') => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = String::from_utf16_lossy(&t[2..]);
        return u128::from_str_radix(&digits, radix).map_or(f64::NAN, |n| n as f64);
    }
    let (sign, rest) = signed(t);
    if rest == units("Infinity") {
        return sign * f64::INFINITY;
    }
    match decimal_prefix(t) {
        Some(len) if len == t.len() => String::from_utf16_lossy(t).parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// JS `parseFloat`: the longest valid prefix after the leading whitespace.
fn parse_float(u: &[u16]) -> f64 {
    let start = u.iter().position(|&c| !is_space(c)).unwrap_or(u.len());
    let t = &u[start..];
    let (sign, rest) = signed(t);
    if rest.starts_with(&units("Infinity")) {
        return sign * f64::INFINITY;
    }
    decimal_prefix(t).map_or(f64::NAN, |len| {
        String::from_utf16_lossy(&t[..len])
            .parse()
            .unwrap_or(f64::NAN)
    })
}

// ---- JS object key order ------------------------------------------------------------------------

/// Whether a key is an array index, which a JS object lists first, in ascending order.
fn array_index(key: &str) -> Option<u32> {
    let n: u32 = key.parse().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

/// Reorders a map into JS property order: array indexes ascending, then the rest as inserted.
fn js_order(map: Map<String, Value>) -> Map<String, Value> {
    if !map.keys().any(|key| array_index(key).is_some()) {
        return map;
    }
    let mut entries: Vec<(String, Value)> = map.into_iter().collect();
    // A stable sort by "is not an index, then the index" leaves the named keys as inserted.
    entries.sort_by_key(|(key, _)| (array_index(key).is_none(), array_index(key).unwrap_or(0)));
    entries.into_iter().collect()
}

// ---- the port -----------------------------------------------------------------------------------

/// Port of `safeParseFloat` (`utils-core.js:7`).
pub fn safe_parse_float(val: Value) -> Result<Value, String> {
    if js::is_undefined(&val) || val.is_null() || val.as_str() == Some("") {
        return Ok(js::number(0.0));
    }
    if js::as_number(&val).is_some() {
        return Ok(val);
    }
    let s = trim(&js_string(&val)).to_vec();
    if s.is_empty() {
        return Ok(js::number(0.0));
    }
    let comma = u16::from(b',');
    let dot = u16::from(b'.');
    let has_comma = index_of(&s, comma).is_some();
    let has_dot = index_of(&s, dot).is_some();

    let cleaned = if has_comma && has_dot {
        if index_of(&s, comma) > index_of(&s, dot) {
            replace_first(&without(&s, dot), comma, dot)
        } else {
            without(&s, comma)
        }
    } else if has_comma {
        if count_of(&s, comma) > 1 {
            without(&s, comma)
        } else {
            let after = s[index_of(&s, comma).unwrap_or(0) + 1..]
                .iter()
                .filter(|&&c| is_ascii_digit(c))
                .count();
            if after == 3 {
                without(&s, comma)
            } else {
                replace_first(&s, comma, dot)
            }
        }
    } else if has_dot && count_of(&s, dot) > 1 {
        without(&s, dot)
    } else {
        s
    };

    let parsed = parse_float(&cleaned);
    Ok(js::number(if parsed.is_nan() { 0.0 } else { parsed }))
}

/// A run of `String.prototype.replace(/x/g, "…")` calls, each pair one replacement.
fn replace_each(u: &[u16], pairs: &[(u8, &str)]) -> Units {
    let mut out = Units::new();
    for &c in u {
        match pairs.iter().find(|(from, _)| u8::try_from(c) == Ok(*from)) {
            Some((_, to)) => out.extend(units(to)),
            None => out.push(c),
        }
    }
    out
}

/// The five replacements of `escapeHtmlText`, in source order.
const HTML_TEXT: [(u8, &str); 5] = [
    (b'&', "&amp;"),
    (b'<', "&lt;"),
    (b'>', "&gt;"),
    (b'"', "&quot;"),
    (b'\'', "&#039;"),
];

/// Port of `escapeHtmlText` (`utils-core.js:51`).
pub fn escape_html_text(value: Value) -> Result<Value, String> {
    Ok(text(&replace_each(&nullish_as_empty(&value), &HTML_TEXT)))
}

/// Port of `normalizePartnerCode` (`utils-core.js:64`).
pub fn normalize_partner_code(id: Value) -> Result<Value, String> {
    Ok(text(&upper(trim(&nullish_as_empty(&id)))))
}

/// Port of `extractIdFromParentheses` (`utils-core.js:69`).
pub fn extract_id_from_parentheses(val: Value) -> Result<Value, String> {
    if !truthy(&val) {
        return Ok(Value::String(String::new()));
    }
    let s = trim(&js_string(&val)).to_vec();
    let open = u16::from(b'(');
    let close = u16::from(b')');
    if s.last() != Some(&close) {
        return Ok(Value::String(String::new()));
    }
    let mut depth = 0i64;
    let mut last_open = None;
    for i in (0..s.len()).rev() {
        if s[i] == close {
            depth += 1;
        } else if s[i] == open {
            depth -= 1;
            if depth == 0 {
                last_open = Some(i);
                break;
            }
        }
    }
    Ok(match last_open {
        Some(i) => text(trim(&s[i + 1..s.len() - 1])),
        None => Value::String(String::new()),
    })
}

/// `Number(item && item.field) || 0`, the way all four line-amount functions read a field.
fn line_number(item: &Value, field: &str) -> f64 {
    let raw = if truthy(item) {
        prop(item, field)
    } else {
        item.clone()
    };
    let n = to_number(&raw);
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

fn gross_amount(item: &Value) -> f64 {
    js::math_round(line_number(item, "qty") * line_number(item, "price"))
}

fn discount_percent(item: &Value) -> f64 {
    let gross = gross_amount(item);
    let raw = line_number(item, "discount");
    if raw <= 0.0 {
        return 0.0;
    }
    if raw > 100.0 && gross > 0.0 {
        (raw / gross) * 100.0
    } else {
        raw
    }
}

fn discount_amount(item: &Value) -> f64 {
    gross_amount(item) * (discount_percent(item) / 100.0)
}

/// Port of `getVoucherLineGrossAmount` (`utils-core.js:125`).
pub fn get_voucher_line_gross_amount(item: Value) -> Result<Value, String> {
    Ok(js::number(gross_amount(&item)))
}

/// Port of `getVoucherLineDiscountPercent` (`utils-core.js:131`).
pub fn get_voucher_line_discount_percent(item: Value) -> Result<Value, String> {
    Ok(js::number(discount_percent(&item)))
}

/// Port of `getVoucherLineDiscountAmount` (`utils-core.js:138`).
pub fn get_voucher_line_discount_amount(item: Value) -> Result<Value, String> {
    Ok(js::number(discount_amount(&item)))
}

/// Port of `getVoucherLineNetAmount` (`utils-core.js:142`).
pub fn get_voucher_line_net_amount(item: Value) -> Result<Value, String> {
    if truthy(&item) {
        let amount = prop(&item, "amount");
        let booked = !js::is_undefined(&amount)
            && !amount.is_null()
            && amount.as_str() != Some("")
            && to_number(&amount).is_finite();
        if booked {
            return Ok(js::number(to_number(&amount)));
        }
    }
    Ok(js::number(js::math_round(
        gross_amount(&item) - discount_amount(&item),
    )))
}

/// Port of `escapeHtmlAttr` (`utils-core.js:149`).
pub fn escape_html_attr(str: Value) -> Result<Value, String> {
    if js::is_undefined(&str) || str.is_null() {
        return Ok(Value::String(String::new()));
    }
    let js_escaped = replace_each(&js_string(&str), &[(b'\\', "\\\\"), (b'\'', "\\'")]);
    let attr = [
        (b'&', "&amp;"),
        (b'"', "&quot;"),
        (b'<', "&lt;"),
        (b'>', "&gt;"),
    ];
    Ok(text(&replace_each(&js_escaped, &attr)))
}

/// Port of `buildPartnerLookup` (`utils-core.js:163`).
pub fn build_partner_lookup(partners: Value) -> Result<Value, String> {
    let mut by_id: Map<String, Value> = Map::new();
    let mut by_name: Map<String, Value> = Map::new();
    let mut by_exact_id: Vec<(Value, Value)> = Vec::new();
    // `new Map()` keeps the first entry for a key and answers `has` in constant time. The set
    // only answers that question; `by_exact_id` stays the list the result is written from, and a
    // key no `Map` entry can hold (`None`) is kept out of it, so it collides with nothing.
    let mut seen_exact = std::collections::HashSet::new();

    if let Value::Array(items) = &partners {
        for x in items {
            if truthy(x) {
                let id = prop(x, "id");
                if svz_key(&id).is_none_or(|k| seen_exact.insert(k)) {
                    by_exact_id.push((id, x.clone()));
                }
            }
            if let Some(message) = nullish_read(x, "id") {
                return Err(message);
            }
            let raw_id = prop(x, "id");
            let id_key = if js::is_undefined(&raw_id) || raw_id.is_null() {
                Units::new()
            } else {
                trim(&js_string(&raw_id)).to_vec()
            };
            let raw_name = prop(x, "name");
            let name_key = if js::is_undefined(&raw_name) || raw_name.is_null() {
                Units::new()
            } else {
                lower(trim(&js_string(&raw_name)))
            };
            let store = |map: &mut Map<String, Value>, key: &[u16]| {
                if key.is_empty() {
                    return;
                }
                let key = String::from_utf16_lossy(key);
                if !map.contains_key(&key) {
                    map.insert(key, x.clone());
                }
            };
            store(&mut by_id, &id_key);
            store(&mut by_id, &upper(&id_key));
            store(&mut by_name, &name_key);
        }
    }

    let pairs: Vec<Value> = by_exact_id
        .into_iter()
        .map(|(k, v)| Value::Array(vec![k, v]))
        .collect();
    let mut out = Map::new();
    out.insert("byId".into(), Value::Object(js_order(by_id)));
    out.insert("byName".into(), Value::Object(js_order(by_name)));
    out.insert(
        "byExactId".into(),
        serde_json::json!({ "$map": Value::Array(pairs) }),
    );
    Ok(Value::Object(out))
}

/// Every `(...)` group of a string, as `str.match(/\(([^)]+)\)/g)` finds them.
fn paren_groups(u: &[u16]) -> Vec<Units> {
    let open = u16::from(b'(');
    let close = u16::from(b')');
    let mut out = Vec::new();
    let mut i = 0;
    while i < u.len() {
        if u[i] != open {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < u.len() && u[j] != close {
            j += 1;
        }
        if j < u.len() && j > i + 1 {
            out.push(u[i + 1..j].to_vec());
            i = j + 1;
        } else {
            i += 1;
        }
    }
    out
}

/// `String(value).trim()` for a property that may be missing.
fn trimmed_prop(v: &Value, key: &str) -> Units {
    trim(&nullish_as_empty(&prop(v, key))).to_vec()
}

/// `table[key]` on one of the lookup's plain objects, throwing when the table itself is missing.
fn table_get(table: &Value, key: &[u16]) -> Result<Value, String> {
    let name = String::from_utf16_lossy(key);
    match nullish_read(table, &name) {
        Some(message) => Err(message),
        None => Ok(prop(table, &name)),
    }
}

struct Lookup {
    by_id: Value,
    by_name: Value,
}

fn lookup_tables(st: &Value, lookup: &Value) -> Result<Lookup, String> {
    let table = if truthy(lookup) {
        lookup.clone()
    } else {
        if let Some(message) = nullish_read(st, "partners") {
            return Err(message);
        }
        build_partner_lookup(prop(st, "partners"))?
    };
    Ok(Lookup {
        by_id: prop(&table, "byId"),
        by_name: prop(&table, "byName"),
    })
}

/// Port of `findPartnerForVoucher` (`utils-core.js:192`).
pub fn find_partner_for_voucher(
    st: Value,
    v: Value,
    options: Value,
    lookup: Value,
) -> Result<Value, String> {
    if !truthy(&v) {
        return Ok(Value::Null);
    }
    let options = if js::is_undefined(&options) {
        Value::Object(Map::new())
    } else {
        options
    };
    let tables = lookup_tables(&st, &lookup)?;
    let partner_id = trimmed_prop(&v, "partnerId");
    let partner_name = trimmed_prop(&v, "partnerName");
    let mut p = Value::Null;

    if !partner_id.is_empty() {
        p = table_get(&tables.by_id, &partner_id)?;
        if !truthy(&p) {
            p = table_get(&tables.by_id, &upper(&partner_id))?;
        }
        if !truthy(&p) {
            let extracted = extract_id_from_parentheses(text(&partner_id))?;
            let extracted = js_string(&extracted);
            if !extracted.is_empty() {
                p = table_get(&tables.by_id, &extracted)?;
            }
        }
    }

    if !truthy(&p) && !partner_name.is_empty() {
        p = table_get(&tables.by_name, &lower(&partner_name))?;
        if !truthy(&p) {
            let extracted = extract_id_from_parentheses(text(&partner_name))?;
            let extracted = js_string(&extracted);
            if !extracted.is_empty() {
                p = table_get(&tables.by_id, &extracted)?;
            }
        }
    }

    if !truthy(&p) && !partner_id.is_empty() {
        let lowered = lower(&partner_id);
        p = table_get(&tables.by_name, &lowered)?;
        if !truthy(&p) {
            p = table_get(&tables.by_id, &lowered)?;
        }
    }

    if let Some(message) = nullish_read(&options, "strict") {
        return Err(message);
    }
    if truthy(&prop(&options, "strict")) {
        return Ok(if truthy(&p) { p } else { Value::Null });
    }

    if !truthy(&p) {
        'outer: for source in [&partner_id, &partner_name] {
            if source.is_empty() {
                continue;
            }
            for group in paren_groups(source) {
                let inner = trim(&group).to_vec();
                if inner.is_empty() {
                    continue;
                }
                let inner_lower = lower(&inner);
                p = table_get(&tables.by_id, &inner_lower)?;
                if !truthy(&p) {
                    p = find_in_list(&partner_list(&st)?, |item| {
                        let id = read_prop(item, "id")?;
                        Ok(lower(&js_string(&id)) == inner_lower)
                    })?;
                }
                if truthy(&p) {
                    break 'outer;
                }
                if inner_lower.len() >= 4 {
                    p = find_in_list(&partner_list(&st)?, |item| {
                        let name = read_prop(item, "name")?;
                        if truthy(&name) {
                            let lowered = lower(&require_string(&name, "item.name.toLowerCase")?);
                            if contains(&lowered, &inner_lower) {
                                return Ok(true);
                            }
                        }
                        let id = read_prop(item, "id")?;
                        Ok(truthy(&id) && contains(&lower(&js_string(&id)), &inner_lower))
                    })?;
                    if truthy(&p) {
                        break 'outer;
                    }
                }
            }
        }
    }

    Ok(p)
}

/// `(st.partners || [])`, which the source reads inside the fallback loop, not before it: with a
/// `lookup` supplied, a nullish `st` reaches here unread and throws only once a `(...)` group and
/// a missed table lookup take the call this far.
fn partner_list(st: &Value) -> Result<Value, String> {
    let partners = read_prop(st, "partners")?;
    Ok(if truthy(&partners) {
        partners
    } else {
        Value::Array(Vec::new())
    })
}

/// `Array.prototype.find`, which gives `undefined` when nothing matches.
fn find_in_list(
    list: &Value,
    mut matches: impl FnMut(&Value) -> Result<bool, String>,
) -> Result<Value, String> {
    if let Value::Array(items) = list {
        for item in items {
            if matches(item)? {
                return Ok(item.clone());
            }
        }
    }
    Ok(js::undefined())
}

/// Port of `partnerNameForVoucher` (`utils-core.js:267`).
pub fn partner_name_for_voucher(st: Value, v: Value, lookup: Value) -> Result<Value, String> {
    let table = if truthy(&lookup) {
        lookup
    } else if truthy(&v) {
        if let Some(message) = nullish_read(&st, "partners") {
            return Err(message);
        }
        build_partner_lookup(prop(&st, "partners"))?
    } else {
        Value::Null
    };
    let p = find_partner_for_voucher(st, v.clone(), Value::Object(Map::new()), table.clone())?;
    if truthy(&p) {
        if prop(&p, "type").as_str() == Some("project") && truthy(&prop(&p, "parentId")) {
            let parent_id = prop(&p, "parentId");
            let parent = map_get(&prop(&table, "byExactId"), &parent_id);
            if truthy(&parent) {
                let mut out = js_string(&prop(&p, "name"));
                out.extend(units(" ("));
                out.extend(js_string(&prop(&parent, "name")));
                out.push(u16::from(b')'));
                return Ok(text(&out));
            }
        }
        return Ok(prop(&p, "name"));
    }
    let name = prop(&v, "partnerName");
    if truthy(&v) && truthy(&name) {
        return Ok(name);
    }
    Ok(Value::String("Khách hàng vãng lai".into()))
}

/// `map.get(key)` on a `{"$map": [[key, value], ...]}` marker.
fn map_get(map: &Value, key: &Value) -> Value {
    map.as_object()
        .and_then(|o| o.get("$map"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find_map(|pair| {
            let entry = pair.as_array()?;
            same_value_zero(entry.first()?, key).then(|| entry.get(1).cloned())?
        })
        .unwrap_or_else(js::undefined)
}

/// `removeAccents` over code units: NFD, drop U+0300..U+036F, then `đ`/`Đ` to `d`/`D`.
fn strip_accents(u: &[u16]) -> Units {
    let code_points: Vec<u32> = char::decode_utf16(u.iter().copied())
        .map(|d| d.map_or_else(|lone| u32::from(lone.unpaired_surrogate()), u32::from))
        .collect();
    let mut out = Units::new();
    let mut buffer = [0u16; 2];
    for cp in nfd::nfd(&code_points) {
        if (0x0300..=0x036F).contains(&cp) {
            continue;
        }
        let cp = match cp {
            0x0111 => u32::from(b'd'),
            0x0110 => u32::from(b'D'),
            other => other,
        };
        match char::from_u32(cp) {
            Some(c) => out.extend_from_slice(c.encode_utf16(&mut buffer)),
            None => out.push(cp as u16),
        }
    }
    out
}

/// The code units of a value that must be a string, as `str.normalize` demands.
fn require_string(value: &Value, expression: &str) -> Result<Units, String> {
    js::string_units(value).ok_or_else(|| type_error(&format!("{expression} is not a function")))
}

/// Port of `removeAccents` (`utils-core.js:280`).
pub fn remove_accents(str: Value) -> Result<Value, String> {
    if !truthy(&str) {
        return Ok(Value::String(String::new()));
    }
    let u = require_string(&str, "str.normalize")?;
    Ok(text(&strip_accents(&u)))
}

/// Port of `matchStr` (`utils-core.js:291`).
pub fn match_str(text_value: Value, query: Value) -> Result<Value, String> {
    if !truthy(&query) {
        return Ok(Value::Bool(true));
    }
    if !truthy(&text_value) {
        return Ok(Value::Bool(false));
    }
    let haystack = strip_accents(&lower(&require_string(&text_value, "text.toLowerCase")?));
    let needle = strip_accents(trim(&lower(&require_string(&query, "query.toLowerCase")?)));
    Ok(Value::Bool(contains(&haystack, &needle)))
}

/// Port of `ensureRemainingDebt` (`utils-core.js:298`).
pub fn ensure_remaining_debt(v: &mut Value) -> Result<(), String> {
    if let Some(message) = nullish_read(v, "remainingDebt") {
        return Err(message);
    }
    if !js::is_undefined(&prop(v, "remainingDebt")) {
        return Ok(());
    }
    let total = prop(v, "totalAmount");
    let amount = prop(v, "amount");
    let total_amt = if truthy(&total) {
        total
    } else if truthy(&amount) {
        amount
    } else {
        js::number(0.0)
    };
    let method = prop(v, "paymentMethod");
    let on_credit = method.as_str() == Some("131") || method.as_str() == Some("331");
    let remaining = if on_credit {
        total_amt
    } else {
        js::number(0.0)
    };
    // Only a real object keeps the new property: assigning to a primitive or an array index-less
    // slot is dropped, exactly as sloppy-mode JS drops it.
    if let Value::Object(map) = v {
        map.insert("remainingDebt".into(), remaining);
    }
    Ok(())
}

/// `[><=]=?` at the start of a query.
/// `([0-9.]+)([kmM]?)` at `at`: the value it stands for and where the match ends. `[0-9.]+` is
/// greedy over characters no unit letter can match, so this never has to backtrack.
fn scaled_number(u: &[u16], at: usize) -> Option<(f64, usize)> {
    let digits = u[at..]
        .iter()
        .take_while(|&&c| is_ascii_digit(c) || c == u16::from(b'.'))
        .count();
    if digits == 0 {
        return None;
    }
    let value = parse_float(&u[at..at + digits]);
    let end = at + digits;
    Some(
        match u.get(end).map(|&c| u8::try_from(u32::from(c) | 0x20)) {
            Some(Ok(b'k')) => (value * 1000.0, end + 1),
            Some(Ok(b'm')) => (value * 1_000_000.0, end + 1),
            _ => (value, end),
        },
    )
}

fn comparison_match(q: &[u16]) -> Option<(Units, f64)> {
    if !b"><=".contains(&u8::try_from(*q.first()?).unwrap_or(0)) {
        return None;
    }
    let op_len = if q.get(1) == Some(&u16::from(b'=')) {
        2
    } else {
        1
    };
    let mut i = op_len;
    while i < q.len() && is_space(q[i]) {
        i += 1;
    }
    let (value, end) = scaled_number(q, i)?;
    (end == q.len()).then(|| (q[..op_len].to_vec(), value))
}

/// `/^([0-9.]+)([kmM]?)-([0-9.]+)([kmM]?)$/` applied to the cleaned query.
fn range_match(q: &[u16]) -> Option<(f64, f64)> {
    let (min, after_min) = scaled_number(q, 0)?;
    if q.get(after_min) != Some(&u16::from(b'-')) {
        return None;
    }
    let (max, end) = scaled_number(q, after_min + 1)?;
    (end == q.len()).then_some((min, max))
}

/// `Array.prototype.includes`, which `matchAdvancedQuery` reaches when the target is an array.
fn array_includes(items: &[Value], needle: &Value) -> bool {
    items.iter().any(|item| same_value_zero(item, needle))
}

/// Port of `matchAdvancedQuery` (`utils-core.js:307`).
pub fn match_advanced_query(
    target_text: Value,
    query_text: Value,
    numeric_value: Option<Value>,
) -> Result<Value, String> {
    if !truthy(&query_text) {
        return Ok(Value::Bool(true));
    }
    let target = if truthy(&target_text) {
        target_text
    } else {
        Value::String(String::new())
    };
    let tab = units("\t");
    let is_multi_field = match (&target, js::string_units(&target)) {
        (_, Some(u)) => contains(&u, &tab),
        (Value::Array(items), None) => array_includes(items, &Value::String("\t".into())),
        _ => return Err(type_error("targetText.includes is not a function")),
    };
    let target_units = match js::string_units(&target) {
        Some(u) => u,
        None => {
            if is_multi_field {
                return Err(type_error("targetText.split is not a function"));
            }
            return Err(type_error("targetText.toLowerCase is not a function"));
        }
    };
    let fields: Vec<Units> = if is_multi_field {
        target_units
            .split(|&c| c == tab[0])
            .map(<[u16]>::to_vec)
            .collect()
    } else {
        vec![target_units.clone()]
    };
    let clean_target = strip_accents(&lower(&target_units));
    let clean_query = strip_accents(trim(&lower(&require_string(
        &query_text,
        "queryText.toLowerCase",
    )?)));

    let numeric = numeric_value.unwrap_or(Value::Null);
    // `numericValue !== null && typeof numericValue === "number"`: a number and nothing else.
    if let Some(n) = js::as_number(&numeric) {
        if let Some((op, val)) = comparison_match(&clean_query) {
            let verdict = match String::from_utf16_lossy(&op).as_str() {
                ">" => Some(n > val),
                ">=" => Some(n >= val),
                "<" => Some(n < val),
                "<=" => Some(n <= val),
                "=" | "==" => Some(n == val),
                _ => None,
            };
            if let Some(verdict) = verdict {
                return Ok(Value::Bool(verdict));
            }
        }
        if let Some((min, max)) = range_match(&clean_query) {
            return Ok(Value::Bool(n >= min && n <= max));
        }
    }

    let bar = u16::from(b'|');
    let comma = u16::from(b',');
    if index_of(&clean_query, bar).is_some() || index_of(&clean_query, comma).is_some() {
        let parts: Vec<Units> = clean_query
            .split(|&c| c == bar || c == comma)
            .map(|part| trim(part).to_vec())
            .filter(|part| !part.is_empty())
            .collect();
        if !parts.is_empty() {
            for part in parts {
                let hit = match_advanced_query(target.clone(), text(&part), Some(numeric.clone()))?;
                if hit == Value::Bool(true) {
                    return Ok(Value::Bool(true));
                }
            }
            return Ok(Value::Bool(false));
        }
    }

    let tokens = split_spaces(&clean_query);
    let dash = u16::from(b'-');
    let is_negative = |t: &Units| t.first() == Some(&dash) && t.len() > 1;
    let pos_tokens: Vec<Units> = tokens.iter().filter(|t| !is_negative(t)).cloned().collect();
    let neg_tokens: Vec<Units> = tokens
        .iter()
        .filter(|t| is_negative(t))
        .map(|t| t[1..].to_vec())
        .collect();
    let clean_fields: Vec<Units> = fields.iter().map(|f| strip_accents(&lower(f))).collect();

    for neg in &neg_tokens {
        if clean_fields.iter().any(|f| contains(f, neg)) {
            return Ok(Value::Bool(false));
        }
    }
    if pos_tokens.is_empty() {
        return Ok(Value::Bool(true));
    }

    let phrase = pos_tokens.join(&u16::from(b' '));
    if !is_multi_field {
        return Ok(Value::Bool(contains(&clean_target, &phrase)));
    }
    let name_field = if clean_fields.len() > 1 {
        &clean_fields[1]
    } else {
        &clean_fields[0]
    };
    if pos_tokens.len() > 1 {
        if contains(name_field, &phrase) {
            return Ok(Value::Bool(true));
        }
        return Ok(Value::Bool(contains(&clean_target, &phrase)));
    }
    let single = &pos_tokens[0];
    Ok(Value::Bool(
        clean_fields.iter().any(|f| contains(f, single)),
    ))
}

// ---- Intl.NumberFormat("vi-VN") ------------------------------------------------------------------

/// A finite value as exact decimal digits, or an infinity. `Intl.NumberFormat` keeps every digit
/// The whole number `Intl.NumberFormat` prints, with the sign it keeps even for a negative value
/// that rounds to zero. A string argument keeps every digit, so it never goes through `f64`.
enum Amount {
    Whole(bool, Vec<u8>),
    Infinite(bool),
}

/// Places the decimal point of `<int>.<frac>e<exponent>` and rounds there, ties away from zero,
/// which is the `halfExpand` mode `Intl.NumberFormat` resolves to.
fn amount_from_digits(negative: bool, int: &str, frac: &str, exponent: i32) -> Amount {
    let mut digits: Vec<u8> = int.bytes().chain(frac.bytes()).collect();
    let point = i32::try_from(int.len()).unwrap_or(0) + exponent;
    // Below 0.1 the whole part is zero and so is the first fractional digit: this rounds to zero.
    if point < 0 {
        return Amount::Whole(negative, vec![b'0']);
    }
    let point = usize::try_from(point).unwrap_or(0);
    digits.resize(digits.len().max(point), b'0');
    let round_up = digits.get(point).is_some_and(|&b| b >= b'5');
    digits.truncate(point);
    if round_up {
        let mut i = digits.len();
        while i > 0 && digits[i - 1] == b'9' {
            digits[i - 1] = b'0';
            i -= 1;
        }
        match i {
            0 => digits.insert(0, b'1'),
            _ => digits[i - 1] += 1,
        }
    }
    let lead = digits.iter().position(|&b| b != b'0');
    Amount::Whole(
        negative,
        lead.map_or_else(|| vec![b'0'], |at| digits.split_off(at)),
    )
}

/// Reads a decimal literal, the mantissa and exponent of `1.5e3`, as exact digits.
fn amount_from_literal(negative: bool, body: &str) -> Option<Amount> {
    let (mantissa, exponent) = match body.find(['e', 'E']) {
        Some(i) => (&body[..i], body[i + 1..].parse::<i32>().ok()?),
        None => (body, 0),
    };
    let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let shape_ok = int.bytes().chain(frac.bytes()).all(|b| b.is_ascii_digit())
        && !(int.is_empty() && frac.is_empty());
    // An exponent past this is not worth expanding digit by digit, and no call carries one.
    (shape_ok && (-10_000..=10_000).contains(&exponent))
        .then(|| amount_from_digits(negative, int, frac, exponent))
}

fn amount_of_f64(x: f64) -> Amount {
    if x.is_infinite() {
        return Amount::Infinite(x < 0.0);
    }
    let negative = x.is_sign_negative();
    amount_from_literal(negative, &js::number_to_string(x.abs()))
        .unwrap_or(Amount::Whole(negative, vec![b'0']))
}

/// `ToIntlMathematicalValue`, for the values that survive the `isNaN` guard.
fn amount_of(value: &Value) -> Amount {
    if let Some(n) = js::as_number(value) {
        return amount_of_f64(n);
    }
    if js::string_units(value).is_none() && !matches!(value, Value::Array(_)) {
        return amount_of_f64(to_number(value));
    }
    let s = String::from_utf16_lossy(trim(&js_string(value)));
    let (negative, body) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s.strip_prefix('+').unwrap_or(&s)),
    };
    match body {
        "Infinity" => Amount::Infinite(negative),
        "" => amount_of_f64(0.0),
        _ => amount_from_literal(negative, body)
            .unwrap_or_else(|| amount_of_f64(string_to_number(&js_string(value)))),
    }
}

/// Groups the digits by thousands with `.`, the vi-VN separator.
fn render_amount(amount: &Amount) -> String {
    let (negative, digits) = match amount {
        Amount::Infinite(negative) => {
            return format!("{}\u{221E}", if *negative { "-" } else { "" });
        }
        Amount::Whole(negative, digits) => (*negative, digits),
    };
    let mut out = String::from(if negative { "-" } else { "" });
    for (i, &b) in digits.iter().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(char::from(b));
    }
    out
}

fn format_money(value: &Value, symbol: bool) -> Value {
    let guarded = if js::is_undefined(value) || value.is_null() || to_number(value).is_nan() {
        js::number(0.0)
    } else {
        value.clone()
    };
    let rendered = render_amount(&amount_of(&guarded));
    Value::String(if symbol {
        format!("{rendered}\u{00A0}\u{20AB}")
    } else {
        rendered
    })
}

/// Port of `formatVND` (`utils-core.js:405`).
pub fn format_vnd(value: Value) -> Result<Value, String> {
    Ok(format_money(&value, true))
}

/// Port of `formatVNDNoSymbol` (`utils-core.js:412`).
pub fn format_vnd_no_symbol(value: Value) -> Result<Value, String> {
    Ok(format_money(&value, false))
}

// ---- numberToVietnameseWords -----------------------------------------------------------------------

const UNIT_WORDS: [&str; 6] = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ", "triệu tỷ"];
const DIGIT_WORDS: [&str; 10] = [
    "không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín",
];

fn read_group_three(n: f64, show_zero_hundreds: bool) -> String {
    let hundred = (n / 100.0).floor();
    let ten = ((n % 100.0) / 10.0).floor();
    let unit = n % 10.0;
    let word = |x: f64| DIGIT_WORDS[(x as usize).min(9)];
    let mut res = String::new();
    if hundred > 0.0 || show_zero_hundreds {
        res.push_str(word(hundred));
        res.push_str(" trăm ");
    }
    if ten > 0.0 {
        if ten == 1.0 {
            res.push_str("mười ");
        } else {
            res.push_str(word(ten));
            res.push_str(" mươi ");
        }
    } else if hundred > 0.0 && unit > 0.0 {
        res.push_str("linh ");
    }
    if unit > 0.0 {
        if unit == 1.0 && ten > 1.0 {
            res.push_str("mốt");
        } else if unit == 5.0 && ten > 0.0 {
            res.push_str("lăm");
        } else {
            res.push_str(word(unit));
        }
    }
    res.trim().to_string()
}

/// Port of `numberToVietnameseWords` (`utils-core.js:418`).
pub fn number_to_vietnamese_words(number: Value) -> Result<Value, String> {
    let raw = to_number(&number);
    let is_negative = raw < 0.0;
    let number = js::math_round(raw).abs();
    if number == 0.0 {
        return Ok(Value::String("Không đồng.".into()));
    }

    let mut groups: Vec<f64> = Vec::new();
    let mut temp = number;
    while temp > 0.0 {
        groups.push(temp % 1000.0);
        temp = (temp / 1000.0).floor();
    }

    let mut str = String::new();
    for i in (0..groups.len()).rev() {
        let g = groups[i];
        if g > 0.0 {
            let g_read = read_group_three(g, i < groups.len() - 1);
            if !g_read.is_empty() {
                str.push_str(&g_read);
                str.push(' ');
                str.push_str(UNIT_WORDS.get(i).copied().unwrap_or("undefined"));
                str.push(' ');
            }
        }
    }

    let trimmed = units(str.trim());
    let mut result = upper(&trimmed[..trimmed.len().min(1)]);
    result.extend_from_slice(&trimmed[trimmed.len().min(1)..]);
    result.extend(units(" đồng chẵn."));
    if !is_negative {
        return Ok(text(&result));
    }
    let mut out = units("Âm ");
    out.extend(lower(&result[..result.len().min(1)]));
    out.extend_from_slice(&result[result.len().min(1)..]);
    Ok(text(&out))
}
