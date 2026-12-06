//! The Rust port of `partner-merge.js`.
//!
//! JS values arrive as `serde_json::Value` (markers for `undefined`, `NaN`, lone surrogates).
//! The port reads them through `kind` so that `String(x)`, `Number(x)` and truthiness follow JS.
//! `Date.now()` comes from `pinned::now_ms`. Sloppy-mode quirks are kept: assigning to a
//! property of a primitive `st` does nothing, and the later read of it throws.

#![forbid(unsafe_code)]

use crate::js;
#[path = "port/pinned.rs"]
mod pinned;
use serde_json::{Map, Value, json};

type R<T> = Result<T, String>;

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
            _ => Kind::Obj(o),
        },
    }
}

fn is_undef(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Undef)
}

fn is_nullish(v: Option<&Value>) -> bool {
    matches!(kind(v), Kind::Undef | Kind::Null)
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

/// A property of a plain object; `undefined` (None) when absent or the base is not an object.
fn prop<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    let Kind::Obj(o) = kind(v) else { return None };
    o.get(key).filter(|p| !is_undef(Some(p)))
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

fn arr_mut(v: &mut Value) -> Option<&mut Vec<Value>> {
    if !matches!(kind(Some(v)), Kind::Arr(_)) {
        return None;
    }
    let wrapped = v
        .as_object()
        .is_some_and(|o| marker_key(o) == Some("$object"));
    if wrapped {
        let inner = v.as_object_mut()?.get_mut("$object")?;
        return arr_mut(inner);
    }
    v.as_array_mut()
}

fn type_error(msg: &str) -> String {
    format!("TypeError: {msg}")
}

fn read_error(base: &Kind, key: &str) -> String {
    let what = if matches!(base, Kind::Null) {
        "null"
    } else {
        "undefined"
    };
    type_error(&format!(
        "Cannot read properties of {what} (reading '{key}')"
    ))
}

/// Reading `key` off a base that may be null or undefined, as `base.key` throws.
fn checked_prop<'a>(base: Option<&'a Value>, key: &str) -> R<Option<&'a Value>> {
    let k = kind(base);
    if matches!(k, Kind::Undef | Kind::Null) {
        return Err(read_error(&k, key));
    }
    Ok(prop(base, key))
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// JS `String(v)`.
fn to_str(v: Option<&Value>) -> R<Vec<u16>> {
    Ok(match kind(v) {
        Kind::Undef => units("undefined"),
        Kind::Null => units("null"),
        Kind::Bool(b) => units(if b { "true" } else { "false" }),
        Kind::Num(n) => units(&js::number_to_string(n)),
        Kind::Str(s) => s,
        Kind::Arr(a) => {
            let mut out: Vec<u16> = Vec::new();
            for (i, e) in a.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                if !is_nullish(Some(e)) {
                    out.extend(to_str(Some(e))?);
                }
            }
            out
        }
        Kind::Obj(_) => units("[object Object]"),
        Kind::Opaque("$map") => units("[object Map]"),
        Kind::Opaque("$set") => units("[object Set]"),
        Kind::Opaque(_) => units(&date_to_string(date_millis(date_iso(v)))),
    })
}

fn is_js_space(u: u16) -> bool {
    matches!(
        u,
        9..=13
            | 32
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

/// JS `String.prototype.trim` on UTF-16 units.
fn trim(us: &[u16]) -> &[u16] {
    let start = us.iter().position(|u| !is_js_space(*u)).unwrap_or(us.len());
    let end = us
        .iter()
        .rposition(|u| !is_js_space(*u))
        .map_or(start, |i| i + 1);
    &us[start..end]
}

/// JS `Number(string)`.
fn str_to_num(us: &[u16]) -> f64 {
    let t = trim(us);
    if t.is_empty() {
        return 0.0;
    }
    let Ok(s) = String::from_utf16(t) else {
        return f64::NAN;
    };
    if !s.is_ascii() {
        return f64::NAN;
    }
    let inf = js::number_to_string(f64::INFINITY);
    if s == inf || s.strip_prefix('+') == Some(inf.as_str()) {
        return f64::INFINITY;
    }
    if s.strip_prefix('-') == Some(inf.as_str()) {
        return f64::NEG_INFINITY;
    }
    let b = s.as_bytes();
    if b.len() > 2 && b[0] == b'0' {
        let radix = match b[1] {
            b'x' | b'X' => 16,
            b'o' | b'O' => 8,
            b'b' | b'B' => 2,
            _ => 0,
        };
        if radix != 0 {
            let mut acc = 0f64;
            for c in &b[2..] {
                let Some(d) = (*c as char).to_digit(radix) else {
                    return f64::NAN;
                };
                acc = acc * f64::from(radix) + f64::from(d);
            }
            return acc;
        }
    }
    // StrDecimalLiteral: [+-] (digits [. digits?] | . digits) [eE [+-] digits]
    let mut i = 0;
    if matches!(b[0], b'+' | b'-') {
        i = 1;
    }
    let digits = |from: usize| b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
    let int_len = digits(i);
    i += int_len;
    let mut frac_len = 0;
    if b.get(i) == Some(&b'.') {
        i += 1;
        frac_len = digits(i);
        i += frac_len;
    }
    if int_len == 0 && frac_len == 0 {
        return f64::NAN;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let exp_len = digits(i);
        if exp_len == 0 {
            return f64::NAN;
        }
        i += exp_len;
    }
    if i != b.len() {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

/// JS `Number(v)`.
fn to_num(v: Option<&Value>) -> R<f64> {
    Ok(match kind(v) {
        Kind::Undef => f64::NAN,
        Kind::Null => 0.0,
        Kind::Bool(b) => f64::from(u8::from(b)),
        Kind::Num(n) => n,
        Kind::Str(s) => str_to_num(&s),
        Kind::Arr(_) => str_to_num(&to_str(v)?),
        Kind::Obj(_) => f64::NAN,
        Kind::Opaque("$date") => date_millis(date_iso(v)),
        Kind::Opaque(_) => f64::NAN,
    })
}

/// `Number(x) || 0`.
fn num_or_zero(v: Option<&Value>) -> R<f64> {
    let n = to_num(v)?;
    Ok(if n.is_nan() || n == 0.0 { 0.0 } else { n })
}

fn now_ms() -> f64 {
    pinned::now_ms()
}

fn text_value(us: &[u16]) -> Value {
    js::utf16_string(us)
}

fn concat(parts: &[&[u16]]) -> Vec<u16> {
    parts.iter().flat_map(|p| p.iter().copied()).collect()
}

/// Whether a property name is an array index, which JS lists first and in numeric order.
fn index_key(k: &str) -> Option<u32> {
    let b = k.as_bytes();
    if b.is_empty()
        || b.len() > 10
        || !b.iter().all(u8::is_ascii_digit)
        || (b[0] == b'0' && b.len() > 1)
    {
        return None;
    }
    k.parse::<u64>()
        .ok()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n < u32::MAX)
}

/// `obj[key] = val`: an existing key keeps its place, a new one goes where JS puts it.
fn set_key(m: &mut Map<String, Value>, key: &str, val: Value) {
    let existed = m.contains_key(key);
    m.insert(key.to_string(), val);
    if !existed && index_key(key).is_some() {
        let old = std::mem::take(m);
        let (mut idx, rest): (Vec<_>, Vec<_>) =
            old.into_iter().partition(|(k, _)| index_key(k).is_some());
        idx.sort_by_key(|(k, _)| index_key(k));
        for (k, v) in idx.into_iter().chain(rest) {
            m.insert(k, v);
        }
    }
}

/// `base[key]` for a truthy base: object and array entries, characters of a string.
fn lookup(base: Option<&Value>, key: &str) -> Option<Value> {
    match kind(base) {
        Kind::Obj(o) => o.get(key).filter(|p| !is_undef(Some(p))).cloned(),
        Kind::Arr(a) => index_key(key)
            .and_then(|i| a.get(i as usize))
            .filter(|p| !is_undef(Some(p)))
            .cloned(),
        Kind::Str(s) => index_key(key)
            .and_then(|i| s.get(i as usize))
            .map(|u| text_value(&[*u])),
        _ => None,
    }
}

/// How V8 names the key in "Cannot read properties of undefined (reading '...')".
fn undefined_read_error(id: &Value) -> R<String> {
    Ok(match kind(Some(id)) {
        Kind::Obj(_) => read_error(&Kind::Undef, "#<Object>"),
        Kind::Arr(_) => type_error("Cannot read properties of undefined"),
        _ => read_error(&Kind::Undef, &String::from_utf16_lossy(&to_str(Some(id))?)),
    })
}

/// Port of `mergePartnerOpeningBalance` (`partner-merge.js:9`).
pub fn merge_partner_opening_balance(
    st: &mut Value,
    source_id: Value,
    target_id: Value,
) -> Result<(), String> {
    let base = kind(Some(st));
    if matches!(base, Kind::Undef | Kind::Null) {
        return Err(read_error(&base, "partnerOpeningBalances"));
    }
    let is_obj = matches!(base, Kind::Obj(_));
    let is_prim = matches!(base, Kind::Bool(_) | Kind::Num(_) | Kind::Str(_));
    // An array or a Date keeps the new properties where JSON cannot show them.
    let mut scratch = Value::Object(Map::new());
    let mut m: Option<&mut Map<String, Value>> = if is_obj {
        obj_mut(st)
    } else if is_prim {
        None
    } else {
        obj_mut(&mut scratch)
    };

    for name in ["partnerOpeningBalances", "partnerOpeningBalanceTs"] {
        if let Some(m) = m.as_deref_mut()
            && !truthy(m.get(name))
        {
            set_key(m, name, Value::Object(Map::new()));
        }
    }

    let Some(mm) = m else {
        return Err(undefined_read_error(&source_id)?);
    };
    let src_key = String::from_utf16_lossy(&to_str(Some(&source_id))?);
    let tgt_key = String::from_utf16_lossy(&to_str(Some(&target_id))?);
    let zero = json!({"debit": 0, "credit": 0});
    let pick = |entry: Option<Value>| match entry {
        Some(e) if truthy(Some(&e)) => e,
        _ => zero.clone(),
    };
    let src = pick(lookup(mm.get("partnerOpeningBalances"), &src_key));
    let tgt = pick(lookup(mm.get("partnerOpeningBalances"), &tgt_key));

    let debit = num_or_zero(prop(Some(&tgt), "debit"))? + num_or_zero(prop(Some(&src), "debit"))?;
    let credit =
        num_or_zero(prop(Some(&tgt), "credit"))? + num_or_zero(prop(Some(&src), "credit"))?;
    if let Some(pob) = mm.get_mut("partnerOpeningBalances").and_then(obj_mut) {
        set_key(
            pob,
            &tgt_key,
            json!({"debit": js::number(debit), "credit": js::number(credit)}),
        );
    }

    let ts_of = |mm: &Map<String, Value>, key: &str| {
        num_or_zero(lookup(mm.get("partnerOpeningBalanceTs"), key).as_ref())
    };
    let src_ts = ts_of(mm, &src_key)?;
    let tgt_ts = ts_of(mm, &tgt_key)?;
    let merged_at = now_ms().max(src_ts + 1.0).max(tgt_ts + 1.0);
    if let Some(ts) = mm.get_mut("partnerOpeningBalanceTs").and_then(obj_mut) {
        set_key(ts, &tgt_key, js::number(merged_at));
    }

    if let Some(pob) = mm.get_mut("partnerOpeningBalances").and_then(obj_mut) {
        pob.shift_remove(&src_key);
    }
    // Preserve a deletion version so an older cloud opening cannot reappear.
    if let Some(ts) = mm.get_mut("partnerOpeningBalanceTs").and_then(obj_mut) {
        set_key(ts, &src_key, js::number(merged_at));
    }
    Ok(())
}

/// `partners.find(p => String(p.id) === id)`: the first match.
fn find_partner(partners: &[Value], id: &[u16]) -> R<Option<Value>> {
    for p in partners {
        if to_str(checked_prop(Some(p), "id")?)? == id {
            return Ok(Some(p.clone()));
        }
    }
    Ok(None)
}

fn failure(error: &[u16]) -> Value {
    json!({"ok": false, "error": text_value(error)})
}

/// Port of `mergePartnerRecordsInState` (`partner-merge.js:31`).
pub fn merge_partner_records_in_state(
    st: &mut Value,
    source_id: Value,
    target_id: Value,
    options: Value,
) -> Result<Value, String> {
    let keep_name = truthy(prop(Some(&options), "keepPartnerNameOnVoucher"));
    let src_str = to_str(Some(&source_id))?;
    let tgt_str = to_str(Some(&target_id))?;
    if !truthy(Some(&source_id)) || !truthy(Some(&target_id)) || src_str == tgt_str {
        return Ok(failure(&units("Mã nguồn và mã đích phải khác nhau.")));
    }

    let partners_v = checked_prop(Some(st), "partners")?;
    let partners: Vec<Value> = if truthy(partners_v) {
        match kind(partners_v) {
            Kind::Arr(a) => a.clone(),
            _ => {
                return Err(type_error("(st.partners || []).find is not a function"));
            }
        }
    } else {
        Vec::new()
    };

    let source = find_partner(&partners, &src_str)?.filter(|p| truthy(Some(p)));
    let target = find_partner(&partners, &tgt_str)?.filter(|p| truthy(Some(p)));
    let Some(source) = source else {
        return Ok(failure(&concat(&[
            &units("Không tìm thấy đối tác nguồn: "),
            &src_str,
        ])));
    };
    let Some(target) = target else {
        return Ok(failure(&concat(&[
            &units("Không tìm thấy đối tác đích: "),
            &tgt_str,
        ])));
    };

    let type_is = |who: &Value, t: &str| matches!(kind(prop(Some(who), "type")), Kind::Str(s) if s == units(t));

    // Child projects move only to an enterprise.
    let mut has_children = false;
    for p in &partners {
        let parent = checked_prop(Some(p), "parentId")?;
        let parent_str = if truthy(parent) {
            to_str(parent)?
        } else {
            Vec::new()
        };
        if parent_str == src_str && to_str(prop(Some(p), "id"))? != tgt_str {
            has_children = true;
            break;
        }
    }
    if has_children && !type_is(&target, "enterprise") {
        return Ok(failure(&concat(&[
            &units("\""),
            &src_str,
            &units("\" còn công trình con: chỉ gộp được vào một Doanh nghiệp."),
        ])));
    }

    // Opening balances of suppliers sit on 331, customers on 131.
    let src_key = String::from_utf16_lossy(&src_str);
    let src_opening = {
        let pob = prop(Some(st), "partnerOpeningBalances");
        let pob = if truthy(pob) { pob } else { None };
        lookup(pob, &src_key)
    }
    .filter(|o| truthy(Some(o)));
    let opening_debit = num_or_zero(src_opening.as_ref().and_then(|o| prop(Some(o), "debit")))?;
    let opening_credit = num_or_zero(src_opening.as_ref().and_then(|o| prop(Some(o), "credit")))?;
    let has_opening = opening_debit != 0.0 || opening_credit != 0.0;
    if has_opening && type_is(&source, "supplier") != type_is(&target, "supplier") {
        return Ok(failure(&units(
            "Hai mã khác phía 131/331 (khách và NCC) và mã nguồn còn số dư đầu kỳ: hãy xử lý số dư trước khi gộp.",
        )));
    }

    let mut voucher_count = 0u32;
    let vouchers_v = prop(Some(st), "vouchers");
    if truthy(vouchers_v) {
        if !matches!(kind(vouchers_v), Kind::Arr(_)) {
            return Err(type_error("(st.vouchers || []).forEach is not a function"));
        }
        let target_name = prop(Some(&target), "name")
            .cloned()
            .unwrap_or_else(js::undefined);
        let src_trim = trim(&src_str).to_vec();
        let now = now_ms();
        let vouchers = obj_mut(st)
            .and_then(|o| o.get_mut("vouchers"))
            .and_then(arr_mut);
        for v in vouchers.into_iter().flatten() {
            if !truthy(Some(v)) {
                continue;
            }
            let pid = prop(Some(v), "partnerId");
            let pid_str = if is_nullish(pid) {
                Vec::new()
            } else {
                to_str(pid)?
            };
            if trim(&pid_str) != src_trim.as_slice() {
                continue;
            }
            if let Some(o) = obj_mut(v) {
                set_key(o, "partnerId", target_id.clone());
                if !keep_name {
                    set_key(o, "partnerName", target_name.clone());
                }
                set_key(o, "_updatedAt", js::number(now));
            }
            voucher_count += 1;
        }
    }

    merge_partner_opening_balance(st, source_id.clone(), target_id.clone())?;

    let mut kept: Vec<Value> = Vec::with_capacity(partners.len());
    for p in &partners {
        if to_str(checked_prop(Some(p), "id")?)? != src_str {
            kept.push(p.clone());
        }
    }
    let source_parent = prop(Some(&source), "parentId")
        .filter(|p| truthy(Some(p)))
        .cloned();
    let now = now_ms();
    for p in &mut kept {
        let parent_str = to_str(checked_prop(Some(&*p), "parentId")?)?;
        if parent_str != src_str {
            continue;
        }
        let new_parent = if to_str(prop(Some(&*p), "id"))? == tgt_str {
            let sp_str = match &source_parent {
                Some(sp) => to_str(Some(sp))?,
                None => Vec::new(),
            };
            if sp_str == tgt_str {
                Value::String(String::new())
            } else {
                source_parent
                    .clone()
                    .unwrap_or_else(|| Value::String(String::new()))
            }
        } else {
            target_id.clone()
        };
        if let Some(o) = obj_mut(p) {
            set_key(o, "parentId", new_parent);
            set_key(o, "_updatedAt", js::number(now));
        }
    }
    if let Some(o) = obj_mut(st) {
        set_key(o, "partners", Value::Array(kept));
    }

    let message = concat(&[
        &units("Đã gộp "),
        &src_str,
        &units(" → "),
        &tgt_str,
        &units(" ("),
        &units(&voucher_count.to_string()),
        &units(" chứng từ)."),
    ]);
    Ok(json!({
        "ok": true,
        "sourceId": source_id,
        "targetId": target_id,
        "voucherCount": voucher_count,
        "message": text_value(&message),
    }))
}

// ---- Date values, copied from payroll-calc-rs (core/rust/RULES.md: historical Saigon offsets) ----

/// The `$date` payload of a value, through `$object` wrappers.
fn date_iso(v: Option<&Value>) -> &Value {
    match v {
        Some(Value::Object(o)) => match marker_key(o) {
            Some("$date") => o.get("$date").unwrap_or(&Value::Null),
            Some("$object") => date_iso(o.get("$object")),
            _ => &Value::Null,
        },
        _ => &Value::Null,
    }
}

const DAY_MS: i64 = 86_400_000;

/// The time value of a `$date`, which is what `Number(date)` and `date.valueOf()` give.
fn date_millis(iso: &Value) -> f64 {
    match iso.as_str() {
        Some("Invalid") | None => f64::NAN,
        Some(text) => parse_iso_millis(text).map_or(f64::NAN, |ms| ms as f64),
    }
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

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
