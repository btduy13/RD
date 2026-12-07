//! A small JS-semantics layer over `serde_json::Value`.
//!
//! Held-out inputs are untyped, so the port has to agree with JS on wrong-typed arguments too:
//! which `TypeError` is thrown and where. These helpers give the source's primitives — property
//! reads, truthiness, `ToNumber`, `ToString`, own-key order, `JSON.stringify` — so `port.rs` can
//! be read next to `debts-core.js` statement by statement. Copied verbatim from `reports-core-rs`.

#![allow(dead_code)]

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::{Map, Value, json};

use crate::js;

pub fn type_error(what: &str) -> String {
    format!("TypeError: {what}")
}

pub fn read_of(v: &Value, key: &str) -> String {
    let what = if v.is_null() { "null" } else { "undefined" };
    type_error(&format!(
        "Cannot read properties of {what} (reading '{key}')"
    ))
}

// ---------------------------------------------------------------- markers

pub fn undefined() -> Value {
    json!({"$undefined": true})
}

fn marker<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object()
        .filter(|o| o.len() == 1)
        .and_then(|o| o.get(key))
}

pub fn is_undefined(v: &Value) -> bool {
    marker(v, "$undefined") == Some(&Value::Bool(true))
}

pub fn is_nullish(v: &Value) -> bool {
    v.is_null() || is_undefined(v)
}

/// `{"$num": ...}`: the numbers JSON cannot hold.
pub fn num_marker(v: &Value) -> Option<f64> {
    // The marker holds what `String(n)` gave, which Rust's own parser reads back,
    // negative zero and the two infinities included.
    marker(v, "$num")?.as_str()?.parse::<f64>().ok()
}

pub fn utf16_marker(v: &Value) -> Option<Vec<u16>> {
    marker(v, "$utf16")?
        .as_array()?
        .iter()
        .map(|u| u.as_u64().and_then(|u| u16::try_from(u).ok()))
        .collect()
}

pub fn date_marker(v: &Value) -> Option<&str> {
    marker(v, "$date")?.as_str()
}

pub fn bigint_marker(v: &Value) -> Option<&str> {
    marker(v, "$bigint")?.as_str()
}

fn map_marker(v: &Value) -> Option<&Vec<Value>> {
    marker(v, "$map")?.as_array()
}

fn set_marker(v: &Value) -> Option<&Vec<Value>> {
    marker(v, "$set")?.as_array()
}

fn bytes_marker(v: &Value) -> Option<&Vec<Value>> {
    marker(v, "$bytes")
        .or_else(|| marker(v, "$buffer"))
        .and_then(Value::as_array)
}

// The two functions below are the only addition to the copy: `reports-core.js` calls `.forEach`
// on, and reads `.entries` off, values of any shape, and both answers depend on the prototype the
// value came with, which the markers above are the only record of.

/// The values `x.forEach(cb)` visits: the elements of an `Array`, a `Set` or a typed array, and
/// the *values* of a `Map`. `None` when `x` inherits no `forEach`, so calling it throws.
pub fn for_each_values(v: &Value) -> Option<Vec<Value>> {
    if let Value::Array(items) = v {
        return Some(items.clone());
    }
    if let Some(pairs) = map_marker(v) {
        return Some(
            pairs
                .iter()
                .map(|pair| {
                    pair.as_array()
                        .and_then(|p| p.get(1))
                        .cloned()
                        .unwrap_or_else(undefined)
                })
                .collect(),
        );
    }
    set_marker(v).or_else(|| bytes_marker(v)).cloned()
}

/// True when `x` inherits an `entries` method (`Array`, `Map`, `Set`, typed arrays), so reading
/// `x.entries` finds a function and not `undefined`, even on an empty one.
pub fn inherits_entries(v: &Value) -> bool {
    matches!(v, Value::Array(_))
        || map_marker(v).is_some()
        || set_marker(v).is_some()
        || bytes_marker(v).is_some()
}

/// The own properties of a plain JS object, with a `$object` escape unwrapped. `None` for
/// everything else: arrays, primitives and the marker objects above.
/// `plain_object` for a write: the same object, through the `$object` escape when there is one.
pub fn plain_object_mut(v: &mut Value) -> Option<&mut Map<String, Value>> {
    plain_object(v)?;
    let escaped = v
        .as_object()
        .is_some_and(|o| o.len() == 1 && o.get("$object").is_some_and(Value::is_object));
    let o = v.as_object_mut()?;
    if escaped {
        return o.get_mut("$object").and_then(Value::as_object_mut);
    }
    Some(o)
}

pub fn plain_object(v: &Value) -> Option<&Map<String, Value>> {
    let o = v.as_object()?;
    if o.len() == 1 {
        if let Some(inner) = o.get("$object").and_then(Value::as_object) {
            return Some(inner);
        }
        if is_undefined(v)
            || num_marker(v).is_some()
            || utf16_marker(v).is_some()
            || date_marker(v).is_some()
            || bigint_marker(v).is_some()
            || map_marker(v).is_some()
            || set_marker(v).is_some()
            || bytes_marker(v).is_some()
        {
            return None;
        }
    }
    Some(o)
}

/// `typeof v === "object"`: null, arrays, plain objects, Date, Map, Set and byte views.
pub fn typeof_object(v: &Value) -> bool {
    match v {
        Value::Null | Value::Array(_) => true,
        Value::Object(_) => {
            !(is_undefined(v)
                || num_marker(v).is_some()
                || utf16_marker(v).is_some()
                || bigint_marker(v).is_some())
        }
        _ => false,
    }
}

pub fn is_js_string(v: &Value) -> bool {
    v.is_string() || utf16_marker(v).is_some()
}

pub fn string_units(v: &Value) -> Option<Vec<u16>> {
    match v {
        Value::String(s) => Some(units(s)),
        _ => utf16_marker(v),
    }
}

pub fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub fn units_str(u: &[u16]) -> String {
    String::from_utf16_lossy(u)
}

pub fn js_string(u: &[u16]) -> Value {
    js::utf16_string(u)
}

pub fn eq_str(u: &[u16], s: &str) -> bool {
    u.iter().copied().eq(s.encode_utf16())
}

// ---------------------------------------------------------------- coercion

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) => true,
        Value::Object(_) => {
            if is_undefined(v) {
                return false;
            }
            if let Some(f) = num_marker(v) {
                return f != 0.0 && !f.is_nan();
            }
            if let Some(u) = utf16_marker(v) {
                return !u.is_empty();
            }
            if let Some(d) = bigint_marker(v) {
                return d != "0";
            }
            true
        }
    }
}

/// `String(v)`, in UTF-16 code units.
/// `Object.prototype.toString`: `"[object " + builtinTag + "]"`.
pub fn object_tag(tag: &str) -> Vec<u16> {
    let mut out = units("[object ");
    out.extend(units(tag));
    out.extend(units("]"));
    out
}

pub fn to_string_units(v: &Value) -> Vec<u16> {
    match v {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        Value::Number(n) => units(&js::number_to_string(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => units(s),
        Value::Array(items) => join_units(items),
        Value::Object(_) => {
            if is_undefined(v) {
                units("undefined")
            } else if let Some(f) = num_marker(v) {
                units(&js::number_to_string(f))
            } else if let Some(u) = utf16_marker(v) {
                u
            } else if let Some(d) = bigint_marker(v) {
                units(d)
            } else if let Some(d) = date_marker(v) {
                units(&date_to_string(d))
            } else if map_marker(v).is_some() {
                object_tag("Map")
            } else if set_marker(v).is_some() {
                object_tag("Set")
            } else if let Some(b) = bytes_marker(v) {
                join_units(b)
            } else {
                object_tag("Object")
            }
        }
    }
}

fn join_units(items: &[Value]) -> Vec<u16> {
    let mut out: Vec<u16> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(u16::from(b','));
        }
        if !is_nullish(item) {
            out.extend(to_string_units(item));
        }
    }
    out
}

pub fn to_js_string(v: &Value) -> String {
    units_str(&to_string_units(v))
}

/// `Number(v)`.
pub fn to_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => string_to_number(s),
        Value::Array(items) => string_to_number(&units_str(&join_units(items))),
        Value::Object(_) => {
            if let Some(f) = num_marker(v) {
                f
            } else if let Some(u) = utf16_marker(v) {
                string_to_number(&units_str(&u))
            } else if let Some(d) = bigint_marker(v) {
                d.parse::<f64>().unwrap_or(f64::NAN)
            } else if let Some(d) = date_marker(v) {
                date_millis(d)
            } else if let Some(b) = bytes_marker(v) {
                string_to_number(&units_str(&join_units(b)))
            } else {
                f64::NAN
            }
        }
    }
}

/// The JS `WhiteSpace` and `LineTerminator` sets, which are not Rust's `char::is_whitespace`
/// (JS trims U+FEFF and does not trim U+0085).
fn js_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | '\u{20}' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn string_to_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |p: &str, r: u32| -> Option<f64> {
        let digits = t.strip_prefix(p)?;
        if digits.is_empty() || !digits.chars().all(|c| c.is_digit(r)) {
            return Some(f64::NAN);
        }
        let mut acc = 0.0_f64;
        for c in digits.chars() {
            acc = acc * f64::from(r) + f64::from(c.to_digit(r).unwrap_or(0));
        }
        Some(acc)
    };
    for (p, r) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(n) = radix(p, r) {
            return n;
        }
    }
    let body = t.strip_prefix(['+', '-']).unwrap_or(t);
    let sign = if t.starts_with('-') { -1.0 } else { 1.0 };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    if !is_decimal_literal(body) {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `StrDecimalDigits [. StrDecimalDigits] [e[+-]StrDecimalDigits]`, with at least one digit in
/// the mantissa. Rust's parser also takes `inf` and `nan`, which JS does not.
fn is_decimal_literal(body: &str) -> bool {
    let b = body.as_bytes();
    let mut i = 0;
    let mut digits = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    i == b.len()
}

pub fn math_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a > b {
        a
    } else if b > a {
        b
    } else if a == 0.0 && a.is_sign_negative() && b.is_sign_negative() {
        -0.0
    } else {
        b
    }
}

/// `ToIntegerOrInfinity`, for `String.prototype.slice`.
pub fn to_integer(v: &Value) -> f64 {
    let n = to_number(v);
    if n.is_nan() { 0.0 } else { n.trunc() }
}

// ---------------------------------------------------------------- equality

/// A key two values share exactly when `SameValueZero` holds. `None` for objects, which JS
/// compares by reference: the transport cannot carry sharing, so each one is its own identity.
pub fn svz_key(v: &Value) -> Option<String> {
    if is_undefined(v) {
        return Some("u".to_string());
    }
    match v {
        Value::Null => Some("z".to_string()),
        Value::Bool(b) => Some(format!("b{b}")),
        Value::Number(n) => n.as_f64().map(num_key),
        Value::String(s) => Some(format!("s{s}")),
        Value::Array(_) => None,
        Value::Object(_) => {
            if let Some(f) = num_marker(v) {
                Some(num_key(f))
            } else if let Some(u) = utf16_marker(v) {
                Some(format!("s{}", units_str(&u)))
            } else {
                bigint_marker(v).map(|d| format!("g{d}"))
            }
        }
    }
}

fn num_key(f: f64) -> String {
    if f.is_nan() {
        "nNaN".to_string()
    } else if f == 0.0 {
        "n0".to_string()
    } else {
        format!("n{}", js::number_to_string(f))
    }
}

/// `arr.includes(x)`, which uses `SameValueZero`: NaN matches NaN, +0 matches -0.
pub fn same_value_zero(a: &Value, b: &Value) -> bool {
    match (svz_key(a), svz_key(b)) {
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

/// `a === b`.
pub fn strict_eq(a: &Value, b: &Value) -> bool {
    match (svz_key(a), svz_key(b)) {
        (Some(x), Some(y)) => x != "nNaN" && x == y,
        _ => false,
    }
}

pub fn eq_literal(v: &Value, s: &str) -> bool {
    string_units(v).is_some_and(|u| eq_str(&u, s))
}

// ---------------------------------------------------------------- objects

/// A canonical array index: `ToString(ToUint32(key)) === key` and below 2^32-1.
pub fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    if b.is_empty() || b.len() > 10 || !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if b.len() > 1 && b[0] == b'0' {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    if n >= 4_294_967_295 {
        return None;
    }
    u32::try_from(n).ok()
}

/// `o[key] = value`, keeping JS own-key order: index keys first, ascending, then the rest in
/// insertion order.
pub fn js_set(o: &mut Map<String, Value>, key: &str, value: Value) {
    if o.contains_key(key) {
        o.insert(key.to_string(), value);
        return;
    }
    let Some(idx) = array_index(key) else {
        o.insert(key.to_string(), value);
        return;
    };
    let after = o.keys().any(|k| array_index(k).is_none_or(|i| i > idx));
    if !after {
        o.insert(key.to_string(), value);
        return;
    }
    let mut out = Map::new();
    let mut pending = Some(value);
    for (k, v) in std::mem::take(o) {
        if pending.is_some() && !array_index(&k).is_some_and(|i| i < idx) {
            out.insert(key.to_string(), pending.take().unwrap_or(Value::Null));
        }
        out.insert(k, v);
    }
    if let Some(v) = pending {
        out.insert(key.to_string(), v);
    }
    *o = out;
}

/// `delete o[key]`: `Map::remove` is a swap-remove under `preserve_order` and would reorder.
pub fn js_delete(o: &mut Map<String, Value>, key: &str) {
    o.shift_remove(key);
}

/// `Object.keys(v)`.
pub fn own_keys(v: &Value) -> Result<Vec<String>, String> {
    if is_nullish(v) {
        return Err(type_error("Cannot convert undefined or null to object"));
    }
    Ok(match v {
        Value::Array(items) => (0..items.len()).map(|i| i.to_string()).collect(),
        Value::String(s) => (0..s.encode_utf16().count())
            .map(|i| i.to_string())
            .collect(),
        _ => {
            if let Some(u) = utf16_marker(v) {
                (0..u.len()).map(|i| i.to_string()).collect()
            } else if let Some(b) = bytes_marker(v) {
                (0..b.len()).map(|i| i.to_string()).collect()
            } else if let Some(o) = plain_object(v) {
                o.keys().cloned().collect()
            } else {
                Vec::new()
            }
        }
    })
}

/// `key in v` / `Object.prototype.hasOwnProperty.call(v, key)`.
pub fn has_own(v: &Value, key: &str) -> bool {
    own_keys(v).is_ok_and(|keys| keys.iter().any(|k| k == key))
}

/// The own property names of `Object.prototype`, which every object inherits: `"valueOf" in {}` is
/// true. Reading one still gives `undefined` here rather than the inherited function, which agrees
/// with JS wherever the port compares the value, because `JSON.stringify` drops both.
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

/// `key in v`. A primitive on the right is a `TypeError`, which is how a truthy non-object reaches
/// the caller as a thrown error rather than a `false`. Only `Object.prototype` is on the chain
/// here: the values that cross the bridge are plain objects and arrays, and no caller asks an
/// array for an `Array.prototype` name.
pub fn in_operator(v: &Value, key: &str) -> Result<bool, String> {
    if !typeof_object(v) || v.is_null() {
        return Err(type_error(&format!(
            "Cannot use 'in' operator to search for '{key}' in {}",
            to_js_string(v)
        )));
    }
    Ok(has_own(v, key) || OBJECT_PROTOTYPE_KEYS.contains(&key))
}

/// `v[key]`.
pub fn get(v: &Value, key: &str) -> Result<Value, String> {
    if is_nullish(v) {
        return Err(read_of(v, key));
    }
    Ok(match v {
        Value::Array(items) => {
            if key == "length" {
                Value::from(items.len())
            } else {
                index_or_undefined(items, key)
            }
        }
        Value::String(s) => unit_get(&units(s), key),
        _ => {
            if let Some(u) = utf16_marker(v) {
                unit_get(&u, key)
            } else if let Some(items) = set_marker(v).or_else(|| map_marker(v)) {
                if key == "size" {
                    Value::from(items.len())
                } else {
                    undefined()
                }
            } else if let Some(b) = bytes_marker(v) {
                if key == "length" || key == "byteLength" {
                    Value::from(b.len())
                } else {
                    index_or_undefined(b, key)
                }
            } else if let Some(o) = plain_object(v) {
                o.get(key).cloned().unwrap_or_else(undefined)
            } else {
                undefined()
            }
        }
    })
}

fn index_or_undefined(items: &[Value], key: &str) -> Value {
    array_index(key)
        .and_then(|i| items.get(i as usize))
        .cloned()
        .unwrap_or_else(undefined)
}

/// The one `undefined`, for a read that hands back a borrow.
pub fn undefined_ref() -> &'static Value {
    static UNDEFINED: OnceLock<Value> = OnceLock::new();
    UNDEFINED.get_or_init(undefined)
}

/// `get`, lending the value where it is already one of `v`'s own rather than copying the subtree.
/// A read that has to build its answer (a `length`, a string index, a marker) goes through `get`,
/// so the two agree value for value.
pub fn get_ref<'a>(v: &'a Value, key: &str) -> Result<Cow<'a, Value>, String> {
    if is_nullish(v) {
        return Err(read_of(v, key));
    }
    let found = match v {
        Value::Array(items) if key != "length" => {
            array_index(key).and_then(|i| items.get(i as usize))
        }
        Value::Object(_) => match plain_object(v) {
            Some(o) => o.get(key),
            None => return get(v, key).map(Cow::Owned),
        },
        _ => return get(v, key).map(Cow::Owned),
    };
    Ok(Cow::Borrowed(found.unwrap_or_else(|| undefined_ref())))
}

/// `iterable_or_empty` over the array itself, without copying it.
pub fn iterable_or_empty_ref<'a>(v: &'a Value, what: &str) -> Result<&'a [Value], String> {
    if !truthy(v) {
        return Ok(&[]);
    }
    match v {
        Value::Array(items) => Ok(items),
        _ => Err(type_error(&format!("{what} is not a function"))),
    }
}

fn unit_get(u: &[u16], key: &str) -> Value {
    if key == "length" {
        return Value::from(u.len());
    }
    match array_index(key).and_then(|i| u.get(i as usize)) {
        Some(&c) => js_string(&[c]),
        None => undefined(),
    }
}

/// `a && a.key`, which reads the property only when `a` is truthy.
pub fn get_if_truthy(v: &Value, key: &str) -> Result<Value, String> {
    if truthy(v) {
        get(v, key)
    } else {
        Ok(v.clone())
    }
}

// ---------------------------------------------------------------- JSON

/// `JSON.stringify(v)`; `None` where JS gives `undefined`.
pub fn json_stringify(v: &Value) -> Result<Option<Vec<u16>>, String> {
    if is_undefined(v) {
        return Ok(None);
    }
    if bigint_marker(v).is_some() {
        return Err(type_error("Do not know how to serialize a BigInt"));
    }
    let number = |f: f64| {
        if f.is_finite() {
            units(&js::number_to_string(f))
        } else {
            units("null")
        }
    };
    Ok(Some(match v {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        Value::Number(n) => number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => quote(&units(s)),
        Value::Array(items) => {
            let mut out = vec![u16::from(b'[')];
            for (i, x) in items.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                out.extend(json_stringify(x)?.unwrap_or_else(|| units("null")));
            }
            out.push(u16::from(b']'));
            out
        }
        Value::Object(_) => {
            if let Some(f) = num_marker(v) {
                number(f)
            } else if let Some(u) = utf16_marker(v) {
                quote(&u)
            } else if let Some(d) = date_marker(v) {
                if d == "Invalid" {
                    units("null")
                } else {
                    quote(&units(d))
                }
            } else if set_marker(v).is_some() || map_marker(v).is_some() {
                units("{}")
            } else {
                let mut out = vec![u16::from(b'{')];
                let mut first = true;
                for k in own_keys(v)? {
                    let Some(text) = json_stringify(&get(v, &k)?)? else {
                        continue;
                    };
                    if !first {
                        out.push(u16::from(b','));
                    }
                    first = false;
                    out.extend(quote(&units(&k)));
                    out.push(u16::from(b':'));
                    out.extend(text);
                }
                out.push(u16::from(b'}'));
                out
            }
        }
    }))
}

fn quote(u: &[u16]) -> Vec<u16> {
    let mut out = vec![u16::from(b'"')];
    for (i, &c) in u.iter().enumerate() {
        match c {
            0x22 => out.extend(units("\\\"")),
            0x5c => out.extend(units("\\\\")),
            0x08 => out.extend(units("\\b")),
            0x0c => out.extend(units("\\f")),
            0x0a => out.extend(units("\\n")),
            0x0d => out.extend(units("\\r")),
            0x09 => out.extend(units("\\t")),
            c if c < 0x20 => out.extend(units(&format!("\\u{c:04x}"))),
            0xd800..=0xdfff => {
                let paired = if c < 0xdc00 {
                    u.get(i + 1).is_some_and(|&n| (0xdc00..0xe000).contains(&n))
                } else {
                    i > 0 && (0xd800..0xdc00).contains(&u[i - 1])
                };
                if paired {
                    out.push(c);
                } else {
                    out.extend(units(&format!("\\u{c:04x}")));
                }
            }
            c => out.push(c),
        }
    }
    out.push(u16::from(b'"'));
    out
}

/// `JSON.parse(JSON.stringify(v))`, without the round trip through text.
pub fn json_clone(v: &Value) -> Result<Option<Value>, String> {
    if is_undefined(v) {
        return Ok(None);
    }
    if bigint_marker(v).is_some() {
        return Err(type_error("Do not know how to serialize a BigInt"));
    }
    let number = |f: f64| {
        if f.is_finite() {
            serde_json::Number::from_f64(if f == 0.0 { 0.0 } else { f })
                .map_or(Value::Null, Value::Number)
        } else {
            Value::Null
        }
    };
    Ok(Some(match v {
        Value::Null | Value::Bool(_) | Value::String(_) => v.clone(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            if f.is_finite() && f != 0.0 {
                v.clone()
            } else {
                number(f)
            }
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|x| Ok(json_clone(x)?.unwrap_or(Value::Null)))
                .collect::<Result<Vec<_>, String>>()?,
        ),
        Value::Object(_) => {
            if let Some(f) = num_marker(v) {
                number(f)
            } else if utf16_marker(v).is_some() {
                v.clone()
            } else if let Some(d) = date_marker(v) {
                if d == "Invalid" {
                    Value::Null
                } else {
                    Value::String(d.to_string())
                }
            } else if set_marker(v).is_some() || map_marker(v).is_some() {
                Value::Object(Map::new())
            } else {
                let mut out = Map::new();
                for k in own_keys(v)? {
                    if let Some(x) = json_clone(&get(v, &k)?)? {
                        js_set(&mut out, &k, x);
                    }
                }
                Value::Object(out)
            }
        }
    }))
}

// ---------------------------------------------------------------- collections

/// A JS `Set` of values, in insertion order.
#[derive(Default, Clone)]
pub struct JsSet {
    items: Vec<Value>,
    index: HashMap<String, ()>,
}

impl JsSet {
    pub fn add(&mut self, v: Value) {
        match svz_key(&v) {
            Some(k) => {
                if self.index.insert(k, ()).is_none() {
                    self.items.push(v);
                }
            }
            None => self.items.push(v),
        }
    }

    pub fn has(&self, v: &Value) -> bool {
        svz_key(v).is_some_and(|k| self.index.contains_key(&k))
    }

    pub fn items(&self) -> &[Value] {
        &self.items
    }
}

/// A JS `Map`, in insertion order.
#[derive(Default)]
pub struct JsMap {
    entries: Vec<(Value, Value)>,
    index: HashMap<String, usize>,
}

impl JsMap {
    pub fn set(&mut self, k: Value, v: Value) {
        match svz_key(&k) {
            Some(s) => match self.index.get(&s) {
                Some(&i) => self.entries[i].1 = v,
                None => {
                    self.index.insert(s, self.entries.len());
                    self.entries.push((k, v));
                }
            },
            None => self.entries.push((k, v)),
        }
    }

    pub fn get(&self, k: &Value) -> Option<&Value> {
        svz_key(k)
            .and_then(|s| self.index.get(&s).copied())
            .map(|i| &self.entries[i].1)
    }

    pub fn delete(&mut self, k: &Value) {
        let Some(s) = svz_key(k) else { return };
        let Some(i) = self.index.remove(&s) else {
            return;
        };
        self.entries.remove(i);
        for slot in self.index.values_mut() {
            if *slot > i {
                *slot -= 1;
            }
        }
    }

    pub fn values(&self) -> Vec<Value> {
        self.entries.iter().map(|(_, v)| v.clone()).collect()
    }
}

/// A set of strings in insertion order, for the many `new Set([...keys])` in the source.
#[derive(Default)]
pub struct KeySet {
    keys: Vec<String>,
    seen: HashMap<String, ()>,
}

impl KeySet {
    pub fn add(&mut self, key: &str) {
        if self.seen.insert(key.to_string(), ()).is_none() {
            self.keys.push(key.to_string());
        }
    }

    pub fn extend(&mut self, keys: impl IntoIterator<Item = String>) {
        for k in keys {
            self.add(&k);
        }
    }

    pub fn keys(&self) -> &[String] {
        &self.keys
    }
}

// ---------------------------------------------------------------- arrays

/// `(x || []).forEach(...)` and friends: JS needs an array for them.
pub fn iterable_or_empty(v: &Value, what: &str) -> Result<Vec<Value>, String> {
    if !truthy(v) {
        return Ok(Vec::new());
    }
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ => Err(type_error(&format!("{what} is not a function"))),
    }
}

pub fn require_array(v: &Value, what: &str) -> Result<Vec<Value>, String> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ if is_nullish(v) => Err(read_of(v, what)),
        _ => Err(type_error(&format!("x.{what} is not a function"))),
    }
}

/// `x.indexOf(needle)` on an array (strict equality) or a string (substring search).
pub fn index_of(haystack: &Value, needle: &Value, name: &str) -> Result<f64, String> {
    if is_nullish(haystack) {
        return Err(read_of(haystack, "indexOf"));
    }
    if let Value::Array(items) = haystack {
        return Ok(items
            .iter()
            .position(|x| strict_eq(x, needle))
            .map_or(-1.0, |i| i as f64));
    }
    if let Some(u) = string_units(haystack) {
        let n = to_string_units(needle);
        if n.is_empty() {
            return Ok(0.0);
        }
        return Ok(u
            .windows(n.len().max(1))
            .position(|w| w == n.as_slice())
            .map_or(-1.0, |i| i as f64));
    }
    Err(type_error(&format!("{name}.indexOf is not a function")))
}

/// `s.startsWith(prefix)`, which only strings have.
pub fn starts_with(v: &Value, prefix: &str, name: &str) -> Result<bool, String> {
    match string_units(v) {
        Some(u) => Ok(units_start_with(&u, prefix)),
        None if is_nullish(v) => Err(read_of(v, "startsWith")),
        None => Err(type_error(&format!("{name}.startsWith is not a function"))),
    }
}

/// `text.startsWith(prefix)` for text already in UTF-16 units, without building the prefix: the
/// row-prefix tests run once per stored key per row, so the allocation showed up in a profile.
pub fn units_start_with(text: &[u16], prefix: &str) -> bool {
    prefix
        .encode_utf16()
        .enumerate()
        .all(|(i, want)| text.get(i) == Some(&want))
}

/// `String.prototype.slice(start)`.
pub fn slice_from(u: &[u16], start: f64) -> Vec<u16> {
    let len = u.len() as f64;
    let from = if start < 0.0 {
        (len + start).max(0.0)
    } else {
        start.min(len)
    };
    u[from as usize..].to_vec()
}

/// `Array.prototype.sort()` with no comparator: the string forms in code-unit order.
pub fn sort_default(items: &mut [Value]) {
    items.sort_by_key(to_string_units);
}

// ---------------------------------------------------------------- dates

/// Only reachable when a `Date` is passed where the source expects data; no recorded or
/// held-out input does that, but `String(date)` and `Number(date)` still need an answer.
fn date_millis(iso: &str) -> f64 {
    if iso == "Invalid" {
        return f64::NAN;
    }
    parse_iso(iso).map_or(f64::NAN, |ms| ms as f64)
}

fn date_to_string(iso: &str) -> String {
    if iso == "Invalid" {
        return "Invalid Date".to_string();
    }
    let Some(ms) = parse_iso(iso) else {
        return "Invalid Date".to_string();
    };
    // Asia/Saigon's offset has history (`core/rust/RULES.md` rule 11): +7:06:30 before 1911,
    // then +7, +8, +9, +7, +8, +7, +8 and +7 again from 1975-06-13.
    let offset = super::saigon_offset_at(ms as f64);
    let local = ms + offset;
    let days = local.div_euclid(86_400_000);
    let rest = local.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let names = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let weekdays = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    let wd = weekdays[days.rem_euclid(7) as usize];
    // V8 prints the offset as hours and minutes, dropping the LMT seconds.
    let total_min = offset / 60_000;
    let (sign, total_min) = if total_min < 0 {
        ('-', -total_min)
    } else {
        ('+', total_min)
    };
    let year = if y < 0 {
        format!("-{:04}", -y)
    } else {
        format!("{y:04}")
    };
    format!(
        "{wd} {} {d:02} {year} {:02}:{:02}:{:02} GMT{sign}{:02}{:02} (Indochina Time)",
        names[(m - 1) as usize],
        rest / 3_600_000,
        (rest / 60_000) % 60,
        (rest / 1000) % 60,
        total_min / 60,
        total_min % 60
    )
}

fn parse_iso(s: &str) -> Option<i64> {
    let (date, time) = s.split_once('T')?;
    let time = time.strip_suffix('Z')?;
    // `toISOString` writes a year outside 0000-9999 as `+YYYYYY` or `-YYYYYY`.
    let (sign, date) = match date.as_bytes().first()? {
        b'+' => (1, &date[1..]),
        b'-' => (-1, &date[1..]),
        _ => (1, date),
    };
    let mut dp = date.splitn(3, '-');
    let y: i64 = sign * dp.next()?.parse::<i64>().ok()?;
    let mo: i64 = dp.next()?.parse().ok()?;
    let d: i64 = dp.next()?.parse().ok()?;
    let (hms, frac) = time.split_once('.').unwrap_or((time, "0"));
    let mut tp = hms.splitn(3, ':');
    let h: i64 = tp.next()?.parse().ok()?;
    let mi: i64 = tp.next()?.parse().ok()?;
    let sec: i64 = tp.next()?.parse().ok()?;
    let ms: i64 = frac.parse().ok()?;
    Some(days_from_civil(y, mo, d) * 86_400_000 + h * 3_600_000 + mi * 60_000 + sec * 1000 + ms)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
