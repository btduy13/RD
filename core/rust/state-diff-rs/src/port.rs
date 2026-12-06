//! The Rust port of `state-diff.js`.
//!
//! `buildStateDelta` and `applyDeltaToSnapshot` stay in JS (Map snapshot argument).

#![forbid(unsafe_code)]

use crate::js;
#[path = "port/pinned.rs"]
mod pinned;
use serde_json::{Map, Value};
use std::collections::HashSet;

const TOMBSTONE_LOCAL_KEEP_MS: f64 = 180.0 * 24.0 * 60.0 * 60.0 * 1000.0;

/// A JS value seen through its type, `undefined` and wrapped objects resolved.
enum Kind<'a> {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    Arr(&'a Vec<Value>),
    Obj(&'a Map<String, Value>),
    /// Date, Map, Set: typeof object, no own enumerable keys.
    Opaque(&'a str),
    /// A BigInt, as its decimal digits.
    Big(&'a str),
}

fn marker_key(o: &Map<String, Value>) -> Option<&str> {
    if o.len() != 1 {
        return None;
    }
    o.keys()
        .next()
        .map(String::as_str)
        .filter(|k| k.starts_with('$'))
}

fn kind(v: Option<&Value>) -> Kind<'_> {
    let Some(v) = v else { return Kind::Undef };
    match v {
        Value::Null => Kind::Null,
        Value::Bool(b) => Kind::Bool(*b),
        Value::Number(n) => Kind::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => Kind::Str(s.encode_utf16().collect()),
        Value::Array(a) => Kind::Arr(a),
        Value::Object(o) => match marker_key(o) {
            Some("$undefined") => Kind::Undef,
            Some("$num") => Kind::Num(js::as_number(v).unwrap_or(f64::NAN)),
            Some("$utf16") => Kind::Str(js::string_units(v).unwrap_or_default()),
            Some("$object") => kind(o.get("$object")),
            Some("$date") => Kind::Opaque("$date"),
            Some("$map") => Kind::Opaque("$map"),
            Some("$set") => Kind::Opaque("$set"),
            Some("$bigint") if o.get("$bigint").is_some_and(Value::is_string) => {
                Kind::Big(o.get("$bigint").and_then(Value::as_str).unwrap_or("0"))
            }
            _ => Kind::Obj(o),
        },
    }
}

fn is_undef(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Undef)
}

/// A property of a value; `undefined` (None) when absent or not an object.
fn prop<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    let Kind::Obj(o) = kind(v) else { return None };
    o.get(key).filter(|p| !is_undef(Some(p)))
}

fn truthy(v: Option<&Value>) -> bool {
    match kind(v) {
        Kind::Undef | Kind::Null => false,
        Kind::Bool(b) => b,
        Kind::Num(n) => !(n.is_nan() || n == 0.0),
        Kind::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn is_nullish(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Undef | Kind::Null)
}

fn is_empty_string(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Str(s) if s.is_empty())
}

fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    let (ka, kb) = (kind(a), kind(b));
    let a_null = matches!(ka, Kind::Undef | Kind::Null);
    let b_null = matches!(kb, Kind::Undef | Kind::Null);
    if a_null || b_null {
        return a_null && b_null;
    }
    match (&ka, &kb) {
        (Kind::Bool(x), Kind::Bool(y)) => return x == y,
        (Kind::Num(x), Kind::Num(y)) => return x == y,
        (Kind::Str(x), Kind::Str(y)) => return x == y,
        _ => {}
    }
    let object_like = |k: &Kind| matches!(k, Kind::Arr(_) | Kind::Obj(_) | Kind::Opaque(_));
    if !object_like(&ka) || !object_like(&kb) {
        return false;
    }
    if let Kind::Arr(x) = ka {
        let Kind::Arr(y) = kb else { return false };
        return x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(Some(p), Some(q)));
    }
    if matches!(kb, Kind::Arr(_)) {
        return false;
    }
    let empty = Map::new();
    let ma = if let Kind::Obj(o) = ka { o } else { &empty };
    let mb = if let Kind::Obj(o) = kb { o } else { &empty };
    for (k, av) in ma {
        if !is_undef(Some(av)) && !same(Some(av), mb.get(k)) {
            return false;
        }
    }
    for (k, bv) in mb {
        if !is_undef(Some(bv)) && is_undef(ma.get(k)) {
            return false;
        }
    }
    true
}

/// Port of `sameJsonValue` (`state-diff.js:23`).
pub fn same_json_value(a: Value, b: Value) -> Result<Value, String> {
    Ok(Value::Bool(same(Some(&a), Some(&b))))
}

fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn decimal_ok(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let d0 = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let mut digits = i - d0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        digits += i - f0;
    }
    if digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e0 = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e0 {
            return false;
        }
    }
    i == b.len()
}

/// JS `Number(string)`.
fn string_to_number(units: &[u16]) -> f64 {
    let Ok(s) = String::from_utf16(units) else {
        return f64::NAN;
    };
    let t = s.trim_matches(is_js_space);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(rest) = t.strip_prefix(prefix) {
            if rest.is_empty() {
                return f64::NAN;
            }
            let mut acc = 0.0_f64;
            for c in rest.chars() {
                match c.to_digit(radix) {
                    Some(d) => acc = acc * f64::from(radix) + f64::from(d),
                    None => return f64::NAN,
                }
            }
            return acc;
        }
    }
    let inf = js::number_to_string(f64::INFINITY);
    if t == inf || t.strip_prefix('+') == Some(inf.as_str()) {
        return f64::INFINITY;
    }
    if t.strip_prefix('-') == Some(inf.as_str()) {
        return f64::NEG_INFINITY;
    }
    if decimal_ok(t) {
        t.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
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

/// Epoch ms of a `{"$date": "...Z"}` marker string (ISO form), or NaN.
fn date_ms(s: &str) -> f64 {
    let Some(body) = s.strip_suffix('Z') else {
        return f64::NAN;
    };
    let Some((date, time)) = body.split_once('T') else {
        return f64::NAN;
    };
    // `toISOString` writes a year outside 0000-9999 as `+YYYYYY` or `-YYYYYY`.
    let (sign, date) = match date.as_bytes().first() {
        Some(b'+') => (1, &date[1..]),
        Some(b'-') => (-1, &date[1..]),
        _ => (1, date),
    };
    let dp: Vec<&str> = date.split('-').collect();
    let (tm, frac) = time.split_once('.').unwrap_or((time, "0"));
    let tp: Vec<&str> = tm.split(':').collect();
    if dp.len() != 3 || tp.len() != 3 {
        return f64::NAN;
    }
    let p = |x: &str| x.parse::<i64>().ok();
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(se), Some(ms)) = (
        p(dp[0]),
        p(dp[1]),
        p(dp[2]),
        p(tp[0]),
        p(tp[1]),
        p(tp[2]),
        p(frac),
    ) else {
        return f64::NAN;
    };
    let days = days_from_civil(sign * y, mo, d);
    ((days * 86_400 + h * 3600 + mi * 60 + se) * 1000 + ms) as f64
}

/// JS `String(value)` as UTF-16 units.
fn js_string(v: Option<&Value>) -> Vec<u16> {
    let text = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
    let tag = |class: &str| text(&["[object ", class, "]"].concat());
    match kind(v) {
        Kind::Undef => text("undefined"),
        Kind::Null => text("null"),
        Kind::Bool(b) => text(if b { "true" } else { "false" }),
        Kind::Num(n) => text(&js::number_to_string(n)),
        Kind::Str(s) => s,
        Kind::Arr(a) => {
            let mut out = Vec::new();
            for (i, item) in a.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                if !is_nullish(Some(item)) {
                    out.extend(js_string(Some(item)));
                }
            }
            out
        }
        Kind::Obj(_) => tag("Object"),
        Kind::Big(digits) => text(digits),
        Kind::Opaque("$map") => tag("Map"),
        Kind::Opaque("$set") => tag("Set"),
        Kind::Opaque(_) => tag("Date"),
    }
}

/// JS `Number(value)`.
fn to_number(v: Option<&Value>) -> f64 {
    match kind(v) {
        Kind::Undef => f64::NAN,
        Kind::Null => 0.0,
        Kind::Bool(b) => f64::from(u8::from(b)),
        Kind::Num(n) => n,
        Kind::Str(s) => string_to_number(&s),
        Kind::Arr(_) => string_to_number(&js_string(v)),
        Kind::Big(digits) => digits.parse::<f64>().unwrap_or(f64::NAN),
        Kind::Obj(_) | Kind::Opaque("$map") | Kind::Opaque("$set") => f64::NAN,
        Kind::Opaque(_) => {
            let mut cur = v;
            while let Some(Value::Object(o)) = cur {
                if let Some(s) = o.get("$date").and_then(Value::as_str) {
                    return date_ms(s);
                }
                cur = o.get("$object");
            }
            f64::NAN
        }
    }
}

/// `Number(x) || 0`.
fn num_or_zero(v: Option<&Value>) -> f64 {
    let n = to_number(v);
    if n.is_nan() { 0.0 } else { n }
}

/// Port of `entityChanged` (`state-diff.js:38`).
pub fn entity_changed(prev: Value, current: Value) -> Result<Value, String> {
    if !truthy(Some(&prev)) || !truthy(Some(&current)) {
        return Ok(Value::Bool(true));
    }
    let pu = num_or_zero(prop(Some(&prev), "_updatedAt"));
    let cu = num_or_zero(prop(Some(&current), "_updatedAt"));
    if pu != cu {
        return Ok(Value::Bool(true));
    }
    Ok(Value::Bool(!same(Some(&prev), Some(&current))))
}

/// Port of `touchEntityUpdatedAt` (`state-diff.js:44`).
pub fn touch_entity_updated_at(entity: &mut Value) -> Result<Value, String> {
    if let Some(o) = obj_mut(entity) {
        o.insert("_updatedAt".to_string(), js::number(now_ms()));
    }
    Ok(entity.clone())
}

fn now_ms() -> f64 {
    pinned::now_ms()
}

/// The mutable plain-object view of a value (a `$object` wrapper is looked through).
fn obj_mut(v: &mut Value) -> Option<&mut Map<String, Value>> {
    if !matches!(kind(Some(v)), Kind::Obj(_)) {
        return None;
    }
    let wrapped = v
        .as_object()
        .is_some_and(|o| marker_key(o) == Some("$object"));
    if wrapped {
        let inner = v.as_object_mut()?.get_mut("$object")?;
        return obj_mut(inner);
    }
    v.as_object_mut()
}

/// Own property names of an object or array, as `Object.keys` gives them.
fn own_keys(v: Option<&Value>) -> Vec<String> {
    match kind(v) {
        Kind::Obj(o) => o.keys().cloned().collect(),
        Kind::Arr(a) => (0..a.len()).map(|i| i.to_string()).collect(),
        _ => Vec::new(),
    }
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn is_object_like(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Arr(_) | Kind::Obj(_) | Kind::Opaque(_))
}

/// Port of `pruneResolvedDeletionMarkers` (`state-diff.js:52`).
pub fn prune_resolved_deletion_markers(
    current_state: &mut Value,
    now: Value,
) -> Result<Value, String> {
    if !is_object_like(Some(current_state)) {
        return Ok(current_state.clone());
    }
    // The default applies to `undefined` only: `null` stays null and reads as 0.
    let now_big = matches!(kind(Some(&now)), Kind::Big(_));
    let now_val = if is_undef(Some(&now)) {
        now_ms()
    } else {
        to_number(Some(&now))
    };
    let Some(state) = obj_mut(current_state) else {
        return Ok(current_state.clone());
    };

    let field = |s: &Map<String, Value>, k: &str| -> Option<Value> {
        s.get(k).filter(|v| !is_undef(Some(v))).cloned()
    };

    let tombstone_ts = field(state, "_deletedCloudKeyTs");
    let pending = field(state, "_pendingCloudWrite");
    if !truthy(pending.as_ref())
        && truthy(tombstone_ts.as_ref())
        && is_object_like(tombstone_ts.as_ref())
        && matches!(kind(state.get("deletedCloudKeys")), Kind::Arr(_))
    {
        let mut expired: HashSet<Vec<u16>> = HashSet::new();
        let mut expired_names: Vec<String> = Vec::new();
        for key in own_keys(tombstone_ts.as_ref()) {
            let entry = match kind(tombstone_ts.as_ref()) {
                Kind::Arr(a) => key.parse::<usize>().ok().and_then(|i| a.get(i)),
                Kind::Obj(o) => o.get(&key),
                _ => None,
            };
            let ts = num_or_zero(entry);
            if ts > 0.0 && now_big {
                // `now - KEEP` with a BigInt `now` throws before any write.
                return Err(
                    "TypeError: Cannot mix BigInt and other types, use explicit conversions"
                        .to_string(),
                );
            }
            if ts > 0.0 && ts < now_val - TOMBSTONE_LOCAL_KEEP_MS {
                expired.insert(units(&key));
                expired_names.push(key);
            }
        }
        if !expired.is_empty() {
            if let Some(Value::Array(keys)) = state.get_mut("deletedCloudKeys") {
                keys.retain(|k| !expired.contains(&js_string(Some(k))));
            }
            delete_keys(state, "_deletedCloudKeyTs", &expired_names);
        }
    }

    let mut active_ids: HashSet<Vec<u16>> = HashSet::new();
    let mut active_cloud: HashSet<Vec<u16>> = HashSet::new();
    let collections: [(&str, &str, bool); 8] = [
        ("vouchers", "v_", true),
        ("products", "p_", false),
        ("partners", "part_", false),
        ("cashEntries", "cash_", false),
        ("escrowItems", "escrow_", false),
        ("employees", "emp_", false),
        ("fixedAssets", "fa_", false),
        ("payrolls", "pay_", false),
    ];
    for (name, prefix, legacy) in collections {
        let Kind::Arr(items) = kind(state.get(name)) else {
            continue;
        };
        for item in items {
            if !truthy(Some(item)) {
                continue;
            }
            let id = prop(Some(item), "id");
            if is_nullish(id) || is_empty_string(id) {
                continue;
            }
            let id = js_string(id);
            active_ids.insert(id.clone());
            let mut keyed = units(prefix);
            keyed.extend(&id);
            active_cloud.insert(keyed);
            if legacy {
                active_cloud.insert(id);
            }
        }
    }

    if let Some(Value::Array(ids)) = state.get_mut("deletedIds") {
        ids.retain(|id| {
            let id = Some(id);
            !is_nullish(id) && !is_empty_string(id) && !active_ids.contains(&js_string(id))
        });
    }
    if let Some(Value::Array(keys)) = state.get_mut("deletedCloudKeys") {
        keys.retain(|k| {
            let k = Some(k);
            !is_nullish(k) && !is_empty_string(k) && !active_cloud.contains(&js_string(k))
        });
    }
    let ts_again = field(state, "_deletedCloudKeyTs");
    if truthy(ts_again.as_ref()) && is_object_like(ts_again.as_ref()) {
        let kept: HashSet<Vec<u16>> = match kind(state.get("deletedCloudKeys")) {
            Kind::Arr(a) => a.iter().map(|k| js_string(Some(k))).collect(),
            _ => HashSet::new(),
        };
        let doomed: Vec<String> = own_keys(ts_again.as_ref())
            .into_iter()
            .filter(|key| {
                let u = units(key);
                !kept.contains(&u) || active_cloud.contains(&u)
            })
            .collect();
        delete_keys(state, "_deletedCloudKeyTs", &doomed);
    }

    Ok(current_state.clone())
}

/// `delete obj[key]` for each key; on an array it leaves a hole, which JSON reads as null.
fn delete_keys(state: &mut Map<String, Value>, field: &str, keys: &[String]) {
    match state.get_mut(field) {
        Some(Value::Object(o)) => {
            let target = if marker_key(o) == Some("$object") {
                o.get_mut("$object").and_then(Value::as_object_mut)
            } else {
                Some(o)
            };
            if let Some(t) = target {
                for k in keys {
                    t.shift_remove(k);
                }
            }
        }
        Some(Value::Array(a)) => {
            for k in keys {
                if let Some(slot) = k.parse::<usize>().ok().and_then(|i| a.get_mut(i)) {
                    *slot = Value::Null;
                }
            }
        }
        _ => {}
    }
}
