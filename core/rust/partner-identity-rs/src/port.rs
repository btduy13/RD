//! The Rust port of `partner-identity.js`.
//!
//! Strings are handled as UTF-16 code units; the regexes of the source are hand-written
//! matchers over those units (no `u` flag, so `\w` and `\b` are ASCII).

#![forbid(unsafe_code)]

mod nfd;

use crate::js;
use serde_json::{Map, Value, json};

type Units = Vec<u16>;

// ---- JS values --------------------------------------------------------------------------------

fn type_error(message: &str) -> String {
    format!("TypeError: {message}")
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

/// JS `value.key` for the values a call can carry.
fn prop(value: &Value, key: &str) -> Value {
    object_of(value)
        .and_then(|o| o.get(key))
        .cloned()
        .unwrap_or_else(js::undefined)
}

/// `value.key`, as a throw when `value` is `null` or `undefined`.
fn read_prop(value: &Value, key: &str) -> Result<Value, String> {
    let kind = if value.is_null() {
        "null"
    } else if js::is_undefined(value) {
        "undefined"
    } else {
        return Ok(prop(value, key));
    };
    Err(type_error(&format!(
        "Cannot read properties of {kind} (reading '{key}')"
    )))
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
        _ => !js::is_undefined(value),
    }
}

fn units(s: &str) -> Units {
    s.encode_utf16().collect()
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
        Value::Array(items) => items
            .iter()
            .map(|item| {
                if item.is_null() || js::is_undefined(item) {
                    Units::new()
                } else {
                    js_string(item)
                }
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

/// `String(value || "")`.
fn string_or_empty(value: &Value) -> Units {
    if truthy(value) {
        js_string(value)
    } else {
        Units::new()
    }
}

// ---- strings ----------------------------------------------------------------------------------

/// The `\s` class and `String.prototype.trim` whitespace.
fn is_space(u: u16) -> bool {
    matches!(
        u,
        0x09..=0x0D
            | 0x20
            | 0xA0
            | 0x1680
            | 0x2000..=0x200A
            | 0x2028
            | 0x2029
            | 0x202F
            | 0x205F
            | 0x3000
            | 0xFEFF
    )
}

/// `\w` without the `u` flag.
fn is_word(u: u16) -> bool {
    matches!(u, 0x30..=0x39 | 0x41..=0x5A | 0x5F | 0x61..=0x7A)
}

fn is_digit(u: u16) -> bool {
    (0x30..=0x39).contains(&u)
}

fn trim(u: &[u16]) -> Units {
    let start = u.iter().position(|&c| !is_space(c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|&c| !is_space(c))
        .map_or(start, |i| i + 1);
    u[start..end].to_vec()
}

/// `toLowerCase`; a lone surrogate passes through.
fn lower(u: &[u16]) -> Units {
    fn flush(run: &mut String, out: &mut Units) {
        out.extend(run.to_lowercase().encode_utf16());
        run.clear();
    }
    let mut out = Units::new();
    let mut run = String::new();
    for d in char::decode_utf16(u.iter().copied()) {
        match d {
            Ok(c) => run.push(c),
            Err(lone) => {
                flush(&mut run, &mut out);
                out.push(lone.unpaired_surrogate());
            }
        }
    }
    flush(&mut run, &mut out);
    out
}

/// `.replace(/\s+/g, " ")`.
fn collapse_spaces(u: &[u16]) -> Units {
    let mut out = Units::new();
    let mut in_run = false;
    for &c in u {
        if is_space(c) {
            if !in_run {
                out.push(0x20);
            }
            in_run = true;
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

/// `removeAccents` (utils-core.js:280) on non-empty text: NFD, drop U+0300..U+036F, then
/// `đ`/`Đ` to `d`/`D`. The empty string stays empty.
fn remove_accents(u: &[u16]) -> Result<Units, String> {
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
    Ok(out)
}

fn text(u: &[u16]) -> Value {
    js::utf16_string(u)
}

/// Whether `u[at..]` starts with the ASCII `word`.
fn starts_with_at(u: &[u16], at: usize, word: &str) -> bool {
    let w = word.as_bytes();
    u.len() >= at + w.len() && w.iter().zip(&u[at..]).all(|(&b, &c)| u16::from(b) == c)
}

// ---- partner identity rules -------------------------------------------------------------------

/// `/\b<w0>\s*<w1>\s*...\b/.test(u)`. Every word starts and ends on a word character, so a
/// `\s*` between words never has to give anything back.
fn phrase(u: &[u16], words: &[&str]) -> bool {
    (0..u.len()).any(|start| {
        if start > 0 && is_word(u[start - 1]) {
            return false;
        }
        let mut at = start;
        for (i, w) in words.iter().enumerate() {
            if i > 0 {
                while at < u.len() && is_space(u[at]) {
                    at += 1;
                }
            }
            if !starts_with_at(u, at, w) {
                return false;
            }
            at += w.len();
        }
        at >= u.len() || !is_word(u[at])
    })
}

fn is_green_home(norm: &[u16]) -> bool {
    phrase(norm, &["green", "home"]) || phrase(norm, &["greenhome"])
}

fn is_khong_gian_xanh(norm: &[u16]) -> bool {
    phrase(norm, &["khong", "gian", "xanh"])
}

/// One entry of `PARTNER_IDENTITY_RULES`.
struct Rule {
    id: &'static str,
    display_name: &'static str,
    test: fn(&[u16]) -> bool,
}

const PARTNER_IDENTITY_RULES: [Rule; 1] = [Rule {
    id: "green-home-khong-gian-xanh",
    display_name: "Green Home / Không Gian Xanh",
    test: |norm| is_green_home(norm) || is_khong_gian_xanh(norm),
}];

fn normalize_units(name: &Value) -> Result<Units, String> {
    let s = lower(&trim(&string_or_empty(name)));
    Ok(collapse_spaces(&remove_accents(&s)?))
}

fn rule_for(name: &Value) -> Result<Option<&'static Rule>, String> {
    let norm = normalize_units(name)?;
    if norm.is_empty() {
        return Ok(None);
    }
    Ok(PARTNER_IDENTITY_RULES.iter().find(|r| (r.test)(&norm)))
}

/// Port of `normalizePartnerNameForIdentity` (`partner-identity.js:22`).
pub fn normalize_partner_name_for_identity(
    name: serde_json::Value,
) -> Result<serde_json::Value, String> {
    Ok(text(&normalize_units(&name)?))
}

/// Port of `getPartnerIdentityRule` (`partner-identity.js:30`).
pub fn get_partner_identity_rule(name: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(rule_for(&name)?.map_or(
        Value::Null,
        |r| json!({ "id": r.id, "displayName": r.display_name, "test": { "$function": "test" } }),
    ))
}

/// Port of `getPartnerIdentityKey` (`partner-identity.js:39`).
pub fn get_partner_identity_key(name: serde_json::Value) -> Result<serde_json::Value, String> {
    Ok(rule_for(&name)?.map_or(Value::Null, |r| json!(r.id)))
}

/// `getPartnerIdentityDisplayName`, as a value.
fn identity_display_name(name: &Value, fallback: &Value) -> Result<Value, String> {
    if let Some(rule) = rule_for(name)? {
        return Ok(json!(rule.display_name));
    }
    Ok(if truthy(fallback) {
        fallback.clone()
    } else if truthy(name) {
        name.clone()
    } else {
        json!("")
    })
}

/// Port of `getPartnerIdentityDisplayName` (`partner-identity.js:44`).
pub fn get_partner_identity_display_name(
    name: serde_json::Value,
    fallback: serde_json::Value,
) -> Result<serde_json::Value, String> {
    identity_display_name(&name, &fallback)
}

fn has_token(g: &[u16]) -> bool {
    (0..g.len()).any(|i| {
        starts_with_at(g, i, "kh")
            || starts_with_at(g, i, "ncc")
            || starts_with_at(g, i, "dt")
            || (starts_with_at(g, i, "t") && g.get(i + 1).is_some_and(|&c| is_digit(c)))
            || (g.len() >= i + 5
                && is_digit(g[i])
                && is_digit(g[i + 1])
                && g[i + 2] == u16::from(b'/')
                && is_digit(g[i + 3])
                && is_digit(g[i + 4]))
            || (g.len() >= i + 4 && g[i..i + 4].iter().all(|&c| is_digit(c)))
    })
}

/// `.replace(/\s*\([^)]*(?:kh|kht|ncc|dt|t\d|\d{2}\/\d{2}|\d{4})[^)]*\)$/i, "")` on text that
/// is already lower case. The match ends at the last unit, a `)`; its `(` is the first one after
/// the previous `)` whose group holds a token, and it takes the whitespace run before it.
fn strip_group_suffix(u: &[u16]) -> Units {
    if u.last() != Some(&u16::from(b')')) {
        return u.to_vec();
    }
    let close = u.len() - 1;
    let floor = u[..close]
        .iter()
        .rposition(|&c| c == u16::from(b')'))
        .map_or(0, |i| i + 1);
    for open in floor..close {
        if u[open] == u16::from(b'(') && has_token(&u[open + 1..close]) {
            let mut start = open;
            while start > 0 && is_space(u[start - 1]) {
                start -= 1;
            }
            return u[..start].to_vec();
        }
    }
    u.to_vec()
}

/// The company prefixes `stripPartnerSuffixForGroupKey` removes, in source order.
const COMPANY_PREFIXES: [&str; 17] = [
    "cong ty tnhh sx tm dv",
    "cong ty tnhh sx tm",
    "cong ty tnhh tm dv",
    "cong ty tnhh dv",
    "cong ty tnhh",
    "cong ty co phan",
    "cong ty cp",
    "cong ty",
    "cty tnhh sx tm dv",
    "cty tnhh sx tm",
    "cty tnhh tm dv",
    "cty tnhh dv",
    "cty tnhh",
    "cty cp",
    "cty",
    "doanh nghiep",
    "dn",
];

/// Port of `stripPartnerSuffixForGroupKey` (`partner-identity.js:49`).
pub fn strip_partner_suffix_for_group_key(
    name: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let s = lower(&trim(&string_or_empty(&name)));
    let mut key = collapse_spaces(&remove_accents(&s)?);
    // `^(prefix)\s+`: the first prefix that a whitespace run follows wins.
    for prefix in COMPANY_PREFIXES {
        if starts_with_at(&key, 0, prefix) && key.get(prefix.len()).is_some_and(|&c| is_space(c)) {
            let mut end = prefix.len();
            while end < key.len() && is_space(key[end]) {
                end += 1;
            }
            key = key[end..].to_vec();
            break;
        }
    }
    let key = strip_group_suffix(&key);
    Ok(text(&trim(&key)))
}

/// Port of `getPartnerGroupKey` (`partner-identity.js:60`).
pub fn get_partner_group_key(name: serde_json::Value) -> Result<serde_json::Value, String> {
    if let Some(rule) = rule_for(&name)? {
        return Ok(json!(rule.id));
    }
    strip_partner_suffix_for_group_key(name)
}

/// Port of `getPartnerGroupDisplayName` (`partner-identity.js:66`).
pub fn get_partner_group_display_name(
    name: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let identity_name = identity_display_name(&name, &Value::Null)?;
    if truthy(&identity_name) {
        return Ok(identity_name);
    }
    // Only a falsy `name` gets here, and the source's fallback turns that into "".
    Ok(text(&[]))
}

/// `/\(\s*kh[^)]*\)/i.test(norm)`.
fn has_customer_code(norm: &[u16]) -> bool {
    (0..norm.len()).any(|open| {
        if norm[open] != u16::from(b'(') {
            return false;
        }
        let mut at = open + 1;
        while at < norm.len() && is_space(norm[at]) {
            at += 1;
        }
        starts_with_at(norm, at, "kh") && norm[at + 2..].contains(&u16::from(b')'))
    })
}

/// Port of `findPartnerByIdentity` (`partner-identity.js:72`).
pub fn find_partner_by_identity(
    name: serde_json::Value,
    partners: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let Some(identity) = rule_for(&name)? else {
        return Ok(Value::Null);
    };
    let items: &[Value] = if !truthy(&partners) {
        &[]
    } else if let Value::Array(a) = &partners {
        a
    } else {
        return Err(type_error("(partners || []).filter is not a function"));
    };
    let mut list: Vec<(&Value, Units)> = Vec::new();
    for p in items {
        let p_name = read_prop(p, "name")?;
        if rule_for(&p_name)?.is_some_and(|r| r.id == identity.id) {
            list.push((p, normalize_units(&p_name)?));
        }
    }
    if list.is_empty() {
        return Ok(Value::Null);
    }

    let normalized_name = normalize_units(&name)?;
    if let Some((p, _)) = list.iter().find(|(_, norm)| *norm == normalized_name) {
        return Ok((*p).clone());
    }

    // A customer code inside parentheses identifies a distinct record.
    if has_customer_code(&normalized_name) {
        return Ok(Value::Null);
    }

    if let Some((p, _)) = list
        .iter()
        .find(|(_, norm)| is_green_home(norm) && is_khong_gian_xanh(norm))
    {
        return Ok((*p).clone());
    }

    let enterprise = units("enterprise");
    if let Some((p, _)) = list
        .iter()
        .find(|(p, _)| js::string_units(&prop(p, "type")).is_some_and(|t| t == enterprise))
    {
        return Ok((*p).clone());
    }

    Ok(list[0].0.clone())
}
