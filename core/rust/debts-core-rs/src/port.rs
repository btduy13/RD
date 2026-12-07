//! The Rust port of `debts-core.js`.
//!
//! Everything works on UTF-16 code units and `serde_json::Value`, because the source is called
//! with untyped data and has to throw the same `TypeError` on the same read. `jsx` holds the JS
//! primitives (property reads, truthiness, `ToNumber`, own-key order); it is copied verbatim from
//! `reports-core-rs`.
//!
//! Ten exports stay in JS (see the crate README and `rust/MAP.md`). Nine of them order rows with
//! `localeCompare`, which is ICU collation and not code-unit order ("a" < "B" < "b"), over keys
//! the source never closes: `partnerDebtLedger`, `partnerCashWithoutDebtLines`,
//! `possibleDoubleRefunds`, `cashAccountFixSuggestions` and `bankChannelFixSuggestions` sort on a
//! voucher's free-form `date` and `id`; `sortDebtRowsByBalance`, `partnerDebtBalancesGrouped` and
//! `companyGroupedDebts` sort partner names with the `vi` locale; and `debt131Reconciliation`
//! embeds four of those results. `reports-core-rs` ported `reportAccounts` past the same sort only
//! because its keys had all passed `/^\d{3,}$/`, where ICU and code-unit order provably agree.
//! The tenth, `cashVoucherFixRows`, takes a `suggest` function. There is no ICU collator in the
//! cargo cache and none is approved.
//!
//! `accumulateDebtEntryLines` returns nothing but writes to the `counters` it is given, so the
//! port takes it by `&mut`: `record` keeps the arguments after each call and `diff` compares them.
//! Four more ported exports write to their arguments through `ensureRemainingDebt(v)`, which fills
//! in a voucher's `remainingDebt`. All five can throw after a write, and `core/rust/RULES.md`
//! requires the writes made before the throw to survive, so every one of them writes into the
//! caller's value and only then returns `Err`.
//!
//! What the unit reads from four other core files is copied in rather than reached through a Cargo
//! path dependency, whose `build.rs` fails the gate's `runtime` check (`core/rust/RULES.md`): from
//! `accounting-engine.js` the voucher partner resolver, `sumAccountMovements` and
//! `getOpeningBalanceForAccount`; from `accounting-recalc.js` `computeAccountBalance` and
//! `salesReturnAccount`; from `chart-of-accounts.js` `isTT99Family`; from `utils-core.js`
//! `buildPartnerLookup`, `findPartnerForVoucher` and `ensureRemainingDebt`. Nothing from
//! `partner-identity.js` is reached: `getPartnerGroupKey` and `getPartnerGroupDisplayName` are
//! read only by `partnerDebtBalancesGrouped`, which stays in JS.
//!
//! Every `typeof X === "function"` test in the source names another core file, and the app loads
//! them all, so the port takes the true branch (`core/rust/RULES.md` rule 1).
//!
//! `debts` and `partnerMap` are plain `{}` objects keyed by partner id, so `debts["__proto__"] = x`
//! sets a prototype instead of an own key. The port keeps that assignment in a slot of its own, so
//! a later `debts[pid]` finds it while `Object.keys` and `Object.values` do not, as in JS.
//!
//! No ported export builds a `Map` or a `Set` of its own, so `wire.rs` needs none of the hand
//! patch `utils-core-rs` and `accounting-engine-rs` carry. Several exports do hand an argument
//! straight back (`unmatchedPartnerLabel`, `debtDateRangeFor` on `"custom"`, `getDebtOpeningBasis`,
//! `debtOverviewStats`'s `unmatchedBucket`), so a `Map`, `Set` or `Date` can still leave through
//! them; no recorded or held-out case did that, and a probe of twelve such calls agreed with the
//! original.

#![forbid(unsafe_code)]

mod jsx;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::js;
use jsx::{
    array_index, bigint_marker, for_each_values, get, get_if_truthy, get_ref, is_nullish,
    is_undefined, js_delete, js_set, js_string, math_max, num_marker, own_keys, plain_object,
    read_of, same_value_zero, starts_with, strict_eq, string_units, svz_key, to_number,
    to_string_units, truthy, type_error, undefined, undefined_ref, units, units_start_with,
    units_str,
};

type Units = Vec<u16>;

// ================================================================= JS primitives
//
// Copied from `accounting-recalc-rs/src/port.rs`.

/// JS `WhiteSpace` and `LineTerminator`: what `trim` skips. U+FEFF counts and U+0085 does not,
/// the other way round from Rust's `char::is_whitespace`.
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

/// `String(v)`.
fn s(v: &Value) -> Units {
    to_string_units(v)
}

/// `String(v ?? "")`, which leaves only `null` and `undefined` out.
fn nullish_as_empty(v: &Value) -> Units {
    if is_nullish(v) { Units::new() } else { s(v) }
}

/// `Number(v) || 0`.
fn or0(v: &Value) -> f64 {
    n_or0(to_number(v))
}

/// `x || 0` on a number already in hand.
fn n_or0(n: f64) -> f64 {
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// `x || 0` on a value: the value itself when truthy, so a truthy string stays a string.
fn val_or0(v: Value) -> Value {
    if truthy(&v) { v } else { num(0.0) }
}

/// A number as a value the wire can carry (`NaN`, `Infinity` and `-0` become markers).
fn num(n: f64) -> Value {
    js::number(n)
}

fn str_value(u: &[u16]) -> Value {
    js_string(u)
}

fn text_value(literal: &str) -> Value {
    Value::String(literal.to_string())
}

/// `ToPrimitive(v, default)` is a String. A `Date`, a plain object, a `Map`, a `Set` and a typed
/// array all end at `toString`; only `null`, booleans, numbers, `undefined` and BigInt do not.
fn prim_is_string(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) | Value::Number(_) => false,
        Value::String(_) | Value::Array(_) => true,
        Value::Object(_) => {
            !(is_undefined(v) || num_marker(v).is_some() || bigint_marker(v).is_some())
        }
    }
}

/// `a + b`: a string on either side concatenates, anything else adds as numbers.
///
/// No recorded or generated input has ever carried a BigInt (none of the sibling crates' cases
/// holds one), so the BigInt arms only keep the port honest: mixing throws as JS does, and two
/// BigInts add through `i128`, which covers every value this transport can carry in practice.
fn js_add(a: &Value, b: &Value) -> Result<Value, String> {
    if prim_is_string(a) || prim_is_string(b) {
        let mut out = s(a);
        out.extend(s(b));
        return Ok(str_value(&out));
    }
    let (big_a, big_b) = (bigint_marker(a), bigint_marker(b));
    if big_a.is_some() || big_b.is_some() {
        return match (big_a.and_then(|d| d.parse::<i128>().ok()), big_b) {
            (Some(x), Some(d)) => match d.parse::<i128>() {
                Ok(y) => Ok(serde_json::json!({ "$bigint": (x + y).to_string() })),
                Err(_) => Err(type_error("BigInt value is out of the port's range")),
            },
            _ => Err(type_error(
                "Cannot mix BigInt and other types, use explicit conversions",
            )),
        };
    }
    Ok(num(to_number(a) + to_number(b)))
}

/// `a - b`, which is always numeric.
fn js_sub(a: &Value, b: &Value) -> Result<Value, String> {
    if bigint_marker(a).is_some() || bigint_marker(b).is_some() {
        return Err(type_error(
            "Cannot mix BigInt and other types, use explicit conversions",
        ));
    }
    Ok(num(to_number(a) - to_number(b)))
}

/// `ToPrimitive(v, number)`, the step `<` and `>` take before they compare.
enum Prim {
    Str(Units),
    Num(f64),
}

fn prim_number(v: &Value) -> Prim {
    match v {
        Value::Null | Value::Bool(_) | Value::Number(_) => Prim::Num(to_number(v)),
        Value::String(text) => Prim::Str(units(text)),
        Value::Array(_) => Prim::Str(s(v)),
        Value::Object(_) => {
            if is_undefined(v) || num_marker(v).is_some() {
                Prim::Num(to_number(v))
            } else if let Some(u) = string_units(v) {
                Prim::Str(u)
            } else if bigint_marker(v).is_some() {
                Prim::Num(to_number(v))
            } else {
                Prim::Str(s(v))
            }
        }
    }
}

fn prim_as_number(p: Prim) -> f64 {
    match p {
        Prim::Num(n) => n,
        Prim::Str(u) => to_number(&str_value(&u)),
    }
}

/// `a < b`; `None` where JS gives `undefined` and every relational operator is false.
fn less_than(a: &Value, b: &Value) -> Option<bool> {
    match (prim_number(a), prim_number(b)) {
        (Prim::Str(x), Prim::Str(y)) => Some(x < y),
        (x, y) => {
            let (nx, ny) = (prim_as_number(x), prim_as_number(y));
            (!nx.is_nan() && !ny.is_nan()).then_some(nx < ny)
        }
    }
}

fn js_lt(a: &Value, b: &Value) -> bool {
    less_than(a, b).unwrap_or(false)
}

fn js_gt(a: &Value, b: &Value) -> bool {
    less_than(b, a).unwrap_or(false)
}

/// `x > 0` on a value the source has not turned into a number yet.
fn gt_zero(v: &Value) -> bool {
    js_gt(v, &num(0.0))
}

/// Puts every object in JS own-key order: index keys first and ascending, then the rest in
/// insertion order. Arguments arrive in the order the JSON text had them, which is the order
/// `JSON.parse` keeps only for objects that have no index keys.
fn js_order_deep(v: &mut Value) {
    match v {
        Value::Array(items) => items.iter_mut().for_each(js_order_deep),
        Value::Object(map) => {
            for (_, item) in map.iter_mut() {
                js_order_deep(item);
            }
            if map.keys().any(|k| array_index(k).is_some()) {
                let mut pairs: Vec<(String, Value)> = std::mem::take(map).into_iter().collect();
                pairs.sort_by_key(|(k, _)| (array_index(k).is_none(), array_index(k).unwrap_or(0)));
                for (k, item) in pairs {
                    map.insert(k, item);
                }
            }
        }
        _ => {}
    }
}

fn ordered(mut v: Value) -> Value {
    js_order_deep(&mut v);
    v
}

/// An argument the source declares with `= ""`: the default stands in only for `undefined`.
fn defaulted(v: Value) -> Value {
    if is_undefined(&v) {
        text_value("")
    } else {
        ordered(v)
    }
}

/// `v.key` where the source guards with `v &&`.
fn soft(v: &Value, key: &str) -> Value {
    if is_nullish(v) {
        undefined()
    } else {
        get(v, key).unwrap_or_else(|_| undefined())
    }
}

/// `soft`, lending the value instead of copying it. `st.partners` and `st.vouchers` are most of
/// the state, and the walks over them only read.
fn soft_ref<'a>(v: &'a Value, key: &str) -> Cow<'a, Value> {
    if is_nullish(v) {
        Cow::Borrowed(undefined_ref())
    } else {
        get_ref(v, key).unwrap_or(Cow::Borrowed(undefined_ref()))
    }
}

/// `target[key] = value` in sloppy mode, where `key` is never an array index: a write to a
/// primitive is dropped without an error, and a write to an array stores a named property that
/// `JSON.stringify` then leaves out. Only a plain object keeps it.
fn set_prop(target: &mut Value, key: &str, value: Value) {
    if plain_object(target).is_none() {
        return;
    }
    if let Value::Object(o) = target {
        js_set(o, key, value);
    }
}

/// `target[key] += delta`, with the read first so a `null` target throws on the read.
fn add_prop(target: &mut Value, key: &str, delta: &Value) -> Result<(), String> {
    let sum = js_add(&get(target, key)?, delta)?;
    set_prop(target, key, sum);
    Ok(())
}

/// The values `x.forEach(cb)` visits, and the `TypeError` JS throws when it has no `forEach`.
/// `name` is the source text of the callee, which V8 puts in the message.
fn for_each(v: &Value, name: &str) -> Result<Vec<Value>, String> {
    if is_nullish(v) {
        return Err(read_of(v, "forEach"));
    }
    for_each_values(v).ok_or_else(|| type_error(&format!("{name}.forEach is not a function")))
}

/// The same values as `for_each`, lent rather than copied when the source is already an array.
fn for_each_ref<'a>(v: &'a Value, name: &str) -> Result<Cow<'a, [Value]>, String> {
    if is_nullish(v) {
        return Err(read_of(v, "forEach"));
    }
    if let Value::Array(items) = v {
        return Ok(Cow::Borrowed(items));
    }
    for_each_values(v)
        .map(Cow::Owned)
        .ok_or_else(|| type_error(&format!("{name}.forEach is not a function")))
}

/// The same values as `for_each`, as the handles the callback gets: JS hands it the element
/// itself, so `ensureRemainingDebt(v)` writes through to the caller's data.
fn for_each_mut<'a>(v: &'a mut Value, name: &str) -> Result<Vec<&'a mut Value>, String> {
    if is_nullish(v) {
        return Err(read_of(v, "forEach"));
    }
    let fallback = type_error(&format!("{name}.forEach is not a function"));
    if for_each_values(v).is_none() {
        return Err(fallback);
    }
    // Pick the list before taking the one mutable borrow the handles are carved out of.
    let marker = match v {
        Value::Array(_) => None,
        Value::Object(o) => ["$set", "$bytes", "$map"]
            .into_iter()
            .find(|key| matches!(o.get(*key), Some(Value::Array(_)))),
        _ => return Err(fallback),
    };
    let items = match (v, marker) {
        (Value::Array(items), _) => items,
        (Value::Object(o), Some(key)) => match o.get_mut(key) {
            Some(Value::Array(items)) => {
                if key == "$map" {
                    return Ok(items
                        .iter_mut()
                        .filter_map(|pair| match pair {
                            Value::Array(parts) => parts.get_mut(1),
                            _ => None,
                        })
                        .collect());
                }
                items
            }
            _ => return Err(fallback),
        },
        _ => return Err(fallback),
    };
    Ok(items.iter_mut().collect())
}

/// `text.includes(needle)` for strings already in UTF-16 units.
fn includes_units(text: &[u16], needle: &[u16]) -> bool {
    if needle.is_empty() {
        return true;
    }
    text.len() >= needle.len() && text.windows(needle.len()).any(|w| w == needle)
}

// ================================================================= a JS Set and Map keyed by data
//
// `svz_key` is `None` for an object or an array, which JS compares by reference; the transport
// cannot carry sharing, so each one is its own identity and never matches another entry.

#[derive(Default)]
struct JsSet {
    items: Vec<Value>,
    keys: HashSet<String>,
}

impl JsSet {
    fn add(&mut self, v: Value) {
        match svz_key(&v) {
            Some(k) => {
                if self.keys.insert(k) {
                    self.items.push(v);
                }
            }
            None => self.items.push(v),
        }
    }

    fn has(&self, v: &Value) -> bool {
        svz_key(v).is_some_and(|k| self.keys.contains(&k))
    }

    fn size(&self) -> usize {
        self.items.len()
    }
}

// ================================================================= dates
//
// Copied from `month-close-rs/src/port.rs`.

const DAY_MS: i64 = 86_400_000;
const MAX_TIME: f64 = 8.64e15;

/// `MakeDay`, `MakeDate` and `TimeClip` in one, as `Date.UTC(year, month, date)`.
fn date_utc(year: f64, month: f64, date: f64) -> f64 {
    match make_day(year, month, date) {
        Some(day) => {
            let t = day * DAY_MS as f64;
            if t.abs() > MAX_TIME { f64::NAN } else { t }
        }
        None => f64::NAN,
    }
}

/// The day number `MakeDay(year, month, date)` gives, or `None` where it gives `NaN`.
fn make_day(year: f64, month: f64, date: f64) -> Option<f64> {
    if !year.is_finite() || !month.is_finite() || !date.is_finite() {
        return None;
    }
    // V8 turns away a month past ten million either way before it folds months into years, and
    // it weighs the number whole: 10000000.5 is already too far. It sets no reachable bound on
    // the year, because any year that large needs a month this one refuses to come back in range.
    if !(-10_000_000.0..=10_000_000.0).contains(&month) {
        return None;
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
        return None;
    }
    Some(days_from_civil(ym as i64, m.rem_euclid(12.0) as i64 + 1, 1) as f64 + dt - 1.0)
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
    let (h, mi, sec) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    Ok(format!(
        "{year}-{mo:02}-{d:02}T{h:02}:{mi:02}:{sec:02}.{:03}Z",
        rest % 1000
    ))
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

/// The civil date `new Date(year, month, date)` reads back through `getFullYear`, `getMonth` and
/// `getDate`, or `None` for an invalid date.
///
/// The local offset cancels: the constructor subtracts it and the three getters add it back. It
/// only fails to cancel across an offset change at the local midnight in question, and a run over
/// every month from 1890 to 2120 under this machine's `Asia/Saigon` — every historical Saigon
/// transition included, +7:06:30, +8 and +9 among them — plus the year and month extremes agreed
/// with this arithmetic on all 5,742 dates, so `core/rust/RULES.md` rule 11 is satisfied.
fn local_civil(year: f64, month: f64, date: f64) -> Option<(i64, i64, i64)> {
    let day = make_day(year, month, date)?;
    let t = day * DAY_MS as f64;
    // `TimeClip` runs on the time value after the local offset is taken off.
    if (t - 7.0 * 3_600_000.0).abs() > MAX_TIME {
        return None;
    }
    Some(civil_from_days(day as i64))
}

// ================================================================= copied from sibling units

/// `normalizeAccountingStandard(std) === "TT133"` (`chart-of-accounts.js:9`).
fn is_tt133(std: &Value) -> bool {
    upper(trim(&nullish_as_empty(std))) == units("TT133")
}

/// `isTT99Family` (`chart-of-accounts.js:13`).
fn is_tt99_family(std: &Value) -> bool {
    !is_tt133(std)
}

/// `salesReturnAccount` (`accounting-recalc.js:92`).
fn sales_return_account_of(standard: &Value) -> &'static str {
    if is_tt99_family(standard) {
        "5212"
    } else {
        "511"
    }
}

/// `ensureRemainingDebt(v)` (`utils-core.js:400`), which fills in `remainingDebt` in place.
fn ensure_remaining_debt(v: &mut Value) -> Result<(), String> {
    if !is_undefined(&get(v, "remainingDebt")?) {
        return Ok(());
    }
    // `v.totalAmount || v.amount || 0`, which stops at the first truthy one.
    let total_amt = {
        let total = get(v, "totalAmount")?;
        if truthy(&total) {
            total
        } else {
            val_or0(get(v, "amount")?)
        }
    };
    let pm = get(v, "paymentMethod")?;
    let on_debt = strict_eq(&pm, &text_value("131")) || strict_eq(&pm, &text_value("331"));
    set_prop(
        v,
        "remainingDebt",
        if on_debt { total_amt } else { num(0.0) },
    );
    Ok(())
}

/// `extractIdFromParentheses` (`utils-core.js:69`).
fn extract_id_from_parentheses(val: &[u16]) -> Units {
    let str = trim(val);
    if str.last() != Some(&u16::from(b')')) {
        return Units::new();
    }
    let mut depth = 0i64;
    let mut open = None;
    for i in (0..str.len()).rev() {
        if str[i] == u16::from(b')') {
            depth += 1;
        } else if str[i] == u16::from(b'(') {
            depth -= 1;
            if depth == 0 {
                open = Some(i);
                break;
            }
        }
    }
    match open {
        Some(i) => trim(&str[i + 1..str.len() - 1]).to_vec(),
        None => Units::new(),
    }
}

/// `buildPartnerLookup(partners)` (`utils-core.js:163`), without `byExactId`: only `byId` and
/// `byName` reach the strict branch of `findPartnerForVoucher`.
#[derive(Default)]
struct PartnerLookup {
    by_id: HashMap<String, Value>,
    by_name: HashMap<String, Value>,
}

// Nothing reads these in order, only by key, so they are hash maps: on a real book `partners` runs
// to thousands of entries and a scan per lookup made building the resolver quadratic.
fn lookup_get<'a>(map: &'a HashMap<String, Value>, key: &str) -> Option<&'a Value> {
    map.get(key)
}

fn lookup_store(map: &mut HashMap<String, Value>, key: &[u16], value: &Value) {
    if key.is_empty() {
        return;
    }
    // `new Map()` keeps the first entry for a key.
    map.entry(units_str(key)).or_insert_with(|| value.clone());
}

fn build_partner_lookup(partners: &Value) -> Result<PartnerLookup, String> {
    let mut out = PartnerLookup::default();
    let Value::Array(items) = partners else {
        return Ok(out);
    };
    for x in items {
        let raw_id = get(x, "id")?;
        let id_key = if is_nullish(&raw_id) {
            Units::new()
        } else {
            trim(&s(&raw_id)).to_vec()
        };
        let raw_name = get(x, "name")?;
        let name_key = if is_nullish(&raw_name) {
            Units::new()
        } else {
            lower(trim(&s(&raw_name)))
        };
        lookup_store(&mut out.by_id, &id_key, x);
        lookup_store(&mut out.by_id, &upper(&id_key), x);
        lookup_store(&mut out.by_name, &name_key, x);
    }
    Ok(out)
}

/// `findPartnerForVoucher(st, { partnerId }, { strict: true }, lookup)` (`utils-core.js:192`): the
/// strict branch returns before the parenthesis fallback, and the voucher the resolver builds has
/// no `partnerName`, so the later steps are unreachable.
fn find_partner_strict(lookup: &PartnerLookup, raw: &[u16]) -> Option<Value> {
    let partner_id = trim(raw);
    if partner_id.is_empty() {
        return None;
    }
    let key = units_str(partner_id);
    let found = lookup_get(&lookup.by_id, &key)
        .or_else(|| lookup_get(&lookup.by_id, &units_str(&upper(partner_id))))
        .cloned();
    let found = found.or_else(|| {
        let extracted = extract_id_from_parentheses(partner_id);
        (!extracted.is_empty())
            .then(|| lookup_get(&lookup.by_id, &units_str(&extracted)).cloned())
            .flatten()
    });
    found.or_else(|| {
        let low = units_str(&lower(partner_id));
        lookup_get(&lookup.by_name, &low)
            .or_else(|| lookup_get(&lookup.by_id, &low))
            .cloned()
    })
}

/// `createStateVoucherPartnerResolver(st)` (`accounting-engine.js:114`), without the module-level
/// cache: the cache is keyed on the identity of `st.partners`, which only two calls can share when
/// both arrays are `undefined` or both `null`, and the resolver gives the same answer either way.
struct VoucherPartnerResolver {
    ids: HashSet<String>,
    /// Upper-cased id to the id as written, first one in wins. A map, not a list: `resolve` runs
    /// per voucher and a real book has thousands of each.
    id_by_upper: HashMap<String, String>,
    name_count: HashMap<String, u32>,
    lookup: PartnerLookup,
    has_state: bool,
}

fn create_state_voucher_partner_resolver(st: &Value) -> Result<VoucherPartnerResolver, String> {
    let partners = soft_ref(st, "partners");
    let mut out = VoucherPartnerResolver {
        ids: HashSet::new(),
        id_by_upper: HashMap::new(),
        name_count: HashMap::new(),
        lookup: build_partner_lookup(&partners)?,
        has_state: truthy(st),
    };
    let list: &[Value] = match &*partners {
        Value::Array(items) => items,
        _ => &[],
    };
    for p in list {
        if !truthy(p) {
            continue;
        }
        let id = get(p, "id")?;
        if !is_nullish(&id) {
            let key = trim(&s(&id)).to_vec();
            out.ids.insert(units_str(&key));
            let up = units_str(&upper(&key));
            out.id_by_upper.entry(up).or_insert_with(|| units_str(&key));
        }
        let name = get(p, "name")?;
        let nk = if is_nullish(&name) {
            Units::new()
        } else {
            lower(trim(&s(&name)))
        };
        if !nk.is_empty() {
            *out.name_count.entry(units_str(&nk)).or_insert(0) += 1;
        }
    }
    Ok(out)
}

impl VoucherPartnerResolver {
    /// `resolveVoucherPartnerId(v)` (`accounting-engine.js:58`).
    fn resolve(&self, v: &Value) -> Result<Units, String> {
        if !truthy(v) {
            return Ok(Units::new());
        }
        let raw_value = get(v, "partnerId")?;
        let raw = if is_nullish(&raw_value) {
            Units::new()
        } else {
            s(&raw_value)
        };
        let trimmed = trim(&raw).to_vec();
        if self.ids.contains(&units_str(&trimmed)) {
            return Ok(trimmed);
        }
        let up = units_str(&upper(&trimmed));
        if let Some(hit) = self.id_by_upper.get(&up)
            && !hit.is_empty()
        {
            return Ok(units(hit));
        }
        let found = if self.has_state {
            find_partner_strict(&self.lookup, &raw)
        } else {
            None
        };
        let Some(p) = found else { return Ok(raw) };
        let id = get(&p, "id")?;
        if is_nullish(&id) {
            return Ok(raw);
        }
        let name = get(&p, "name")?;
        let nk = lower(trim(&if truthy(&name) {
            s(&name)
        } else {
            Units::new()
        }));
        if !nk.is_empty() && self.name_count.get(&units_str(&nk)).is_some_and(|&c| c > 1) {
            return Ok(raw);
        }
        Ok(s(&id))
    }
}

/// `sumAccountMovements(st, c => c === code, "", to)` (`accounting-engine.js:609`), the only shape
/// `computeAccountBalance` asks for: one account code and no `skipVoucher`.
fn sum_account_movements(st: &Value, code: &[u16], to: &Value) -> Result<(f64, f64, f64), String> {
    let (mut before_net, mut debit, mut credit) = (0.0, 0.0, 0.0);
    let matches = |c: &[u16]| c == code;
    let tt133 = !is_tt99_family(&soft(st, "accountingStandard"));
    let balances = soft(st, "initialBalances");
    let balances = if truthy(&balances) {
        balances
    } else {
        Value::Object(Map::new())
    };
    for key in own_keys(&balances)? {
        let ob = get(&balances, &key)?;
        let mapped = match (tt133, key.as_str()) {
            (true, "244") => "1386".to_string(),
            (true, "344") => "3386".to_string(),
            _ => key.clone(),
        };
        if truthy(&ob) && matches(&units(&mapped)) {
            let sign = if eq_text(&get(&ob, "type")?, "credit") {
                -1.0
            } else {
                1.0
            };
            before_net += sign * or0(&get(&ob, "balance")?);
        }
    }
    for v in for_each(
        &truthy_or_empty(soft(st, "vouchers")),
        "((st && st.vouchers) || [])",
    )? {
        if !truthy(&v) || !get(&v, "entries")?.is_array() {
            continue;
        }
        let date_read = get(&v, "date")?;
        let date = if truthy(&date_read) {
            s(&date_read)
        } else {
            Units::new()
        };
        if truthy(to) && js_gt(&str_value(&date), to) {
            continue;
        }
        // `from` is always "" here, so no entry is ever counted as "before".
        let Value::Array(entries) = get(&v, "entries")? else {
            continue;
        };
        for e in &entries {
            if !truthy(e) {
                continue;
            }
            let amount = or0(&get(e, "amount")?);
            if matches(trim(&nullish_as_empty(&get(e, "debit")?))) {
                debit += amount;
            }
            if matches(trim(&nullish_as_empty(&get(e, "credit")?))) {
                credit += amount;
            }
        }
    }
    Ok((before_net, debit, credit))
}

/// `getOpeningBalanceForAccount` (`accounting-engine.js:509`).
fn opening_balance_for(
    initial_balances: &Value,
    code: &[u16],
    standard: &Value,
) -> Result<Value, String> {
    let all = if truthy(initial_balances) {
        initial_balances.clone()
    } else {
        Value::Object(Map::new())
    };
    let key = units_str(code);
    let primary = get(&all, &key)?;
    let alias_key = if is_tt99_family(standard) {
        None
    } else {
        match key.as_str() {
            "1386" => Some("244"),
            "3386" => Some("344"),
            _ => None,
        }
    };
    let alias = match alias_key {
        Some(k) => get(&all, k)?,
        None => undefined(),
    };
    if !truthy(&alias) {
        if truthy(&primary) {
            return Ok(primary);
        }
        let mut out = Map::new();
        js_set(&mut out, "type", text_value("debit"));
        js_set(&mut out, "balance", num(0.0));
        return Ok(Value::Object(out));
    }
    let signed = |ob: &Value| -> Result<f64, String> {
        if !truthy(ob) {
            return Ok(0.0);
        }
        let sign = if eq_text(&get(ob, "type")?, "credit") {
            -1.0
        } else {
            1.0
        };
        Ok(sign * or0(&get(ob, "balance")?))
    };
    let leading = if truthy(&primary) { &primary } else { &alias };
    let credit = eq_text(&get(leading, "type")?, "credit");
    let net = signed(&primary)? + signed(&alias)?;
    let primary_name = get_if_truthy(&primary, "name")?;
    let name = if truthy(&primary_name) {
        primary_name
    } else {
        get(&alias, "name")?
    };
    let mut out = Map::new();
    js_set(&mut out, "name", name);
    js_set(
        &mut out,
        "type",
        text_value(if credit { "credit" } else { "debit" }),
    );
    js_set(&mut out, "balance", num(if credit { -net } else { net }));
    Ok(Value::Object(out))
}

/// `computeAccountBalance(st, acctCode, toDate)` (`accounting-recalc.js:652`).
fn compute_account_balance(st: &Value, acct_code: &Value, to_date: &Value) -> Result<f64, String> {
    let code = s(acct_code);
    let (before_net, debit, credit) = sum_account_movements(st, &code, to_date)?;
    let net = before_net + debit - credit;
    let opening = opening_balance_for(
        &get(st, "initialBalances")?,
        &code,
        &get(st, "accountingStandard")?,
    )?;
    let credit_side = eq_text(&get(&opening, "type")?, "credit");
    Ok(n_or0(if credit_side { -net } else { net }))
}

fn eq_text(v: &Value, literal: &str) -> bool {
    string_units(v).is_some_and(|u| u.iter().copied().eq(literal.encode_utf16()))
}

/// `x || []` before a `.forEach`, keeping the value itself when it is truthy.
fn truthy_or_empty(v: Value) -> Value {
    if truthy(&v) {
        v
    } else {
        Value::Array(Vec::new())
    }
}

// ================================================================= debts-core

const UNMATCHED_PARTNER_ID: &str = "__UNMATCHED__";

/// `isUnmatchedDebt` (`debts-core.js:17`).
pub fn is_unmatched_debt(d: Value) -> Result<Value, String> {
    let d = ordered(d);
    if !truthy(&d) {
        return Ok(d);
    }
    Ok(Value::Bool(strict_eq(
        &get(&d, "id")?,
        &text_value(UNMATCHED_PARTNER_ID),
    )))
}

/// `unmatchedPartnerLabel` (`debts-core.js:21`).
pub fn unmatched_partner_label(id: Value) -> Result<Value, String> {
    let id = ordered(id);
    if truthy(&id) {
        Ok(id)
    } else {
        Ok(text_value("(Thiếu mã đối tác)"))
    }
}

const AUDIT_VOUCHER_TYPES: [&str; 6] = [
    "sales",
    "purchase",
    "receipt",
    "payment",
    "sales_return",
    "purchase_return",
];

/// `isPartnerAuditVoucher` (`debts-core.js:25`).
pub fn is_partner_audit_voucher(v: Value) -> Result<Value, String> {
    Ok(Value::Bool(audit_voucher(&ordered(v))?))
}

fn audit_voucher(v: &Value) -> Result<bool, String> {
    if truthy(&get(v, "partnerId")?) {
        return Ok(true);
    }
    let type_read = get(v, "type")?;
    Ok(AUDIT_VOUCHER_TYPES
        .iter()
        .any(|name| same_value_zero(&type_read, &text_value(name))))
}

/// `createEmptyDebtCounters` (`debts-core.js:29`).
pub fn create_empty_debt_counters() -> Result<Value, String> {
    Ok(empty_counters())
}

fn empty_counters() -> Value {
    let mut out = Map::new();
    for key in [
        "debit131",
        "credit131",
        "debit331",
        "credit331",
        "paymentDebit331",
    ] {
        js_set(&mut out, key, num(0.0));
    }
    Value::Object(out)
}

/// `getDebtOpeningBasis` (`debts-core.js:35`).
pub fn get_debt_opening_basis(partner_type: Value, op: Value) -> Result<Value, String> {
    debt_opening_basis(&ordered(partner_type), ordered(op))
}

fn debt_opening_basis(partner_type: &Value, op: Value) -> Result<Value, String> {
    let op = if truthy(&op) {
        op
    } else {
        let mut d = Map::new();
        js_set(&mut d, "debit", num(0.0));
        js_set(&mut d, "credit", num(0.0));
        Value::Object(d)
    };
    let mut out = Map::new();
    if strict_eq(partner_type, &text_value("supplier")) {
        js_set(&mut out, "debit131", num(0.0));
        js_set(&mut out, "credit131", num(0.0));
        js_set(&mut out, "debit331", val_or0(get(&op, "debit")?));
        js_set(&mut out, "credit331", val_or0(get(&op, "credit")?));
    } else {
        js_set(&mut out, "debit131", val_or0(get(&op, "debit")?));
        js_set(&mut out, "credit131", val_or0(get(&op, "credit")?));
        js_set(&mut out, "debit331", num(0.0));
        js_set(&mut out, "credit331", num(0.0));
    }
    Ok(Value::Object(out))
}

/// `accumulateDebtEntryLines` (`debts-core.js:43`).
///
/// The original changes `counters` in place: this port takes it by `&mut` and must leave it as the
/// original does. `record` keeps the arguments after each call and the output; `diff` compares
/// both. Each `startsWith` can throw, so the writes before it have to stand.
pub fn accumulate_debt_entry_lines(
    e: Value,
    counters: &mut Value,
    voucher_type: Value,
) -> Result<(), String> {
    js_order_deep(counters);
    accumulate_into(&ordered(e), counters, &ordered(voucher_type))
}

fn accumulate_into(e: &Value, counters: &mut Value, voucher_type: &Value) -> Result<(), String> {
    let amount = num(or0(&get(e, "amount")?));
    let debit = get(e, "debit")?;
    if truthy(&debit) && starts_with(&debit, "131", "e.debit")? {
        add_prop(counters, "debit131", &amount)?;
    }
    let credit = get(e, "credit")?;
    if truthy(&credit) && starts_with(&credit, "131", "e.credit")? {
        add_prop(counters, "credit131", &amount)?;
    }
    if truthy(&credit) && starts_with(&credit, "331", "e.credit")? {
        add_prop(counters, "credit331", &amount)?;
    }
    if truthy(&debit) && starts_with(&debit, "331", "e.debit")? {
        add_prop(counters, "debit331", &amount)?;
        if strict_eq(voucher_type, &text_value("payment")) {
            let base = val_or0(get(counters, "paymentDebit331")?);
            let sum = js_add(&base, &amount)?;
            set_prop(counters, "paymentDebit331", sum);
        }
    }
    Ok(())
}

/// `hasGenuine331Activity` (`debts-core.js:56`).
pub fn has_genuine331_activity(
    basis: Value,
    prior_counters: Value,
    period_counters: Value,
) -> Result<Value, String> {
    Ok(Value::Bool(genuine331(
        &ordered(basis),
        &ordered(prior_counters),
        &ordered(period_counters),
    )?))
}

fn genuine331(basis: &Value, prior: &Value, period: &Value) -> Result<bool, String> {
    // `(c.debit331 || 0) - (c.paymentDebit331 || 0)`, which is always numeric.
    let non_payment = |c: &Value| -> Result<Value, String> {
        js_sub(
            &val_or0(get(c, "debit331")?),
            &val_or0(get(c, "paymentDebit331")?),
        )
    };
    let mut total = js_add(&get(basis, "debit331")?, &get(basis, "credit331")?)?;
    total = js_add(&total, &get(prior, "credit331")?)?;
    total = js_add(&total, &get(period, "credit331")?)?;
    total = js_add(&total, &non_payment(prior)?)?;
    total = js_add(&total, &non_payment(period)?)?;
    Ok(gt_zero(&total))
}

/// `computeDebtSides` (`debts-core.js:78`).
pub fn compute_debt_sides(
    initial_opening: Value,
    prior_counters_raw: Value,
    period_counters_raw: Value,
    partner_type: Value,
) -> Result<Value, String> {
    debt_sides(
        ordered(initial_opening),
        &ordered(prior_counters_raw),
        &ordered(period_counters_raw),
        &ordered(partner_type),
    )
}

fn debt_sides(
    initial_opening: Value,
    prior_raw: &Value,
    period_raw: &Value,
    partner_type: &Value,
) -> Result<Value, String> {
    let basis = debt_opening_basis(partner_type, initial_opening)?;

    let read_payments_as131 = !strict_eq(partner_type, &text_value("supplier"))
        && !strict_eq(partner_type, &text_value("both"))
        && !genuine331(&basis, prior_raw, period_raw)?;

    // `{ ...c, debit131: ..., debit331: ..., moved }`: the spread copies own enumerable keys, so a
    // primitive contributes none and a string contributes its indices.
    let as_customer_payments = |c: &Value| -> Result<Value, String> {
        let moved = if read_payments_as131 {
            val_or0(get(c, "paymentDebit331")?)
        } else {
            num(0.0)
        };
        let mut out = Map::new();
        for key in own_keys(c)? {
            js_set(&mut out, &key, get(c, &key)?);
        }
        let debit131 = js_add(&get(c, "debit131")?, &moved)?;
        let debit331 = js_sub(&get(c, "debit331")?, &moved)?;
        js_set(&mut out, "debit131", debit131);
        js_set(&mut out, "debit331", debit331);
        js_set(&mut out, "moved", moved);
        Ok(Value::Object(out))
    };
    let prior = as_customer_payments(prior_raw)?;
    let period = as_customer_payments(period_raw)?;

    let open131_debit = js_add(&get(&basis, "debit131")?, &get(&prior, "debit131")?)?;
    let open131_credit = js_add(&get(&basis, "credit131")?, &get(&prior, "credit131")?)?;
    let open331_debit = js_add(&get(&basis, "debit331")?, &get(&prior, "debit331")?)?;
    let open331_credit = js_add(&get(&basis, "credit331")?, &get(&prior, "credit331")?)?;

    let net_open131 = to_number(&js_sub(&open131_debit, &open131_credit)?);
    let net331_open = to_number(&js_sub(&open331_credit, &open331_debit)?);

    let activity131 = {
        let mut t = js_add(&open131_debit, &open131_credit)?;
        t = js_add(&t, &get(&period, "debit131")?)?;
        js_add(&t, &get(&period, "credit131")?)?
    };
    let activity331 = {
        let mut t = js_add(&open331_debit, &open331_credit)?;
        t = js_add(&t, &get(&period, "debit331")?)?;
        js_add(&t, &get(&period, "credit331")?)?
    };

    let role_supplier = strict_eq(partner_type, &text_value("supplier"))
        || (gt_zero(&activity331) && strict_eq(&activity131, &num(0.0)));

    let resolve_sides = |net131: f64, net331: f64| -> (f64, f64) {
        if net131 > 0.0 && net331 > 0.0 {
            return (net131, net331);
        }
        let combined = net131 - net331;
        if combined >= 0.0 {
            (combined, 0.0)
        } else {
            (0.0, -combined)
        }
    };

    let (opening_debit, opening_credit) = resolve_sides(net_open131, net331_open);

    let net_close131 = to_number(&js_sub(
        &js_add(&num(net_open131), &get(&period, "debit131")?)?,
        &get(&period, "credit131")?,
    )?);
    let net331_close = to_number(&js_sub(
        &js_add(&num(net331_open), &get(&period, "credit331")?)?,
        &get(&period, "debit331")?,
    )?);
    let (closing_debit, closing_credit) = resolve_sides(net_close131, net331_close);

    let debit_trans = js_add(&get(&period, "debit131")?, &get(&period, "debit331")?)?;
    let credit_trans = js_add(&get(&period, "credit131")?, &get(&period, "credit331")?)?;

    let prior_moved = get(&prior, "moved")?;
    let period_moved = get(&period, "moved")?;
    let net131_open = to_number(&js_sub(&num(net_open131), &prior_moved)?);
    let net131_close = to_number(&js_sub(
        &js_sub(&num(net_close131), &prior_moved)?,
        &period_moved,
    )?);

    let (mut receivable, mut overpaid, mut payable, mut supplier_receivable) = (0.0, 0.0, 0.0, 0.0);
    if net_close131 < 0.0 && net331_close < 0.0 {
        let combined = net_close131 - net331_close;
        if combined >= 0.0 {
            if role_supplier {
                supplier_receivable = combined;
            } else {
                receivable = combined;
            }
        } else if role_supplier {
            payable = -combined;
        } else {
            overpaid = -combined;
        }
    } else {
        receivable = math_max(net_close131, 0.0);
        overpaid = math_max(-net_close131, 0.0);
        payable = math_max(net331_close, 0.0);
        supplier_receivable = math_max(-net331_close, 0.0);
    }

    let mut out = Map::new();
    js_set(&mut out, "kpiReceivable", num(receivable));
    js_set(&mut out, "kpiOverpaid", num(overpaid));
    js_set(&mut out, "kpiPayable", num(payable));
    js_set(&mut out, "kpiSupplierReceivable", num(supplier_receivable));
    js_set(&mut out, "openingDebit", num(opening_debit));
    js_set(&mut out, "openingCredit", num(opening_credit));
    js_set(&mut out, "debitTrans", debit_trans);
    js_set(&mut out, "creditTrans", credit_trans);
    js_set(&mut out, "closingDebit", num(closing_debit));
    js_set(&mut out, "closingCredit", num(closing_credit));
    js_set(&mut out, "has131", Value::Bool(gt_zero(&activity131)));
    js_set(&mut out, "has331", Value::Bool(gt_zero(&activity331)));
    js_set(
        &mut out,
        "supplierReceivable",
        num(if role_supplier {
            math_max(-net331_close, 0.0)
        } else {
            0.0
        }),
    );
    js_set(&mut out, "roleSupplier", Value::Bool(role_supplier));
    js_set(&mut out, "net131Open", num(net131_open));
    js_set(&mut out, "net131Close", num(net131_close));
    js_set(&mut out, "net331Close", num(net331_close));
    js_set(
        &mut out,
        "customerPayment331As131",
        js_add(&prior_moved, &period_moved)?,
    );
    Ok(Value::Object(out))
}

/// `inferPartnerDebtRole` (`debts-core.js:166`).
pub fn infer_partner_debt_role(
    partner_type: Value,
    has131: Value,
    has331: Value,
) -> Result<Value, String> {
    let (partner_type, has131, has331) = (ordered(partner_type), ordered(has131), ordered(has331));
    if strict_eq(&partner_type, &text_value("both")) || (truthy(&has131) && truthy(&has331)) {
        return Ok(text_value("both"));
    }
    if strict_eq(&partner_type, &text_value("supplier")) && !truthy(&has131) {
        return Ok(text_value("supplier"));
    }
    if truthy(&has331) && !truthy(&has131) {
        return Ok(text_value("supplier"));
    }
    Ok(text_value("customer"))
}

/// `voucherDebtEntries` (`debts-core.js:179`).
///
/// The original changes `v` in place through `ensureRemainingDebt`: this port takes it by `&mut`
/// and must leave it as the original does, the paths that throw afterwards included.
pub fn voucher_debt_entries(st: Value, v: &mut Value) -> Result<Value, String> {
    js_order_deep(v);
    let st = ordered(st);
    Ok(Value::Array(debt_entries(
        &get(&st, "accountingStandard"),
        v,
    )?))
}

/// `standard` is `st.accountingStandard` read ahead of time, as an `Err` when `st` is nullish: the
/// source reads it only on the `sales_return` branch, and reading it has no other effect.
fn debt_entries(standard: &Result<Value, String>, v: &mut Value) -> Result<Vec<Value>, String> {
    if !truthy(v) {
        return Ok(Vec::new());
    }
    if let Value::Array(raw) = get(v, "entries")?
        && !raw.is_empty()
    {
        let mut out = Vec::new();
        for e in &raw {
            if !truthy(e) {
                continue;
            }
            let debit = get(e, "debit")?;
            let credit = get(e, "credit")?;
            let on_debit = truthy(&debit)
                && (starts_with(&debit, "131", "e.debit")?
                    || starts_with(&debit, "331", "e.debit")?);
            let keep = on_debit
                || (truthy(&credit)
                    && (starts_with(&credit, "131", "e.credit")?
                        || starts_with(&credit, "331", "e.credit")?));
            if keep {
                out.push(e.clone());
            }
        }
        return Ok(out);
    }

    ensure_remaining_debt(v)?;
    // The original entry, not the balance left after FIFO or a receipt.
    let total = get(v, "totalAmount")?;
    let amt_value = if !is_nullish(&total) {
        total
    } else {
        let amount = get(v, "amount")?;
        if !is_nullish(&amount) {
            amount
        } else {
            let remaining = get(v, "remainingDebt")?;
            if is_nullish(&remaining) {
                num(0.0)
            } else {
                remaining
            }
        }
    };
    let amt = num(to_number(&amt_value));
    let pm = s(&val_or_empty(get(v, "paymentMethod")?));
    let type_read = get(v, "type")?;

    let row = |debit: Value, credit: Value, amount: Value| -> Vec<Value> {
        let mut o = Map::new();
        js_set(&mut o, "debit", debit);
        js_set(&mut o, "credit", credit);
        js_set(&mut o, "amount", amount);
        vec![Value::Object(o)]
    };

    if strict_eq(&type_read, &text_value("sales")) {
        if pm == units("131") || units_start_with(&pm, "131") {
            return Ok(row(text_value("131"), text_value("511"), amt));
        }
    } else if strict_eq(&type_read, &text_value("purchase")) {
        if pm == units("331") || units_start_with(&pm, "331") {
            return Ok(row(text_value("156"), text_value("331"), amt));
        }
    } else if strict_eq(&type_read, &text_value("receipt")) {
        let amount = get(v, "amount")?;
        let receipt_amt = num(to_number(&if is_nullish(&amount) {
            amt.clone()
        } else {
            amount
        }));
        if to_number(&receipt_amt) > 0.0 {
            let debit = if pm.is_empty() {
                text_value("111")
            } else {
                str_value(&pm)
            };
            return Ok(row(debit, text_value("131"), receipt_amt));
        }
    } else if strict_eq(&type_read, &text_value("payment")) {
        let amount = get(v, "amount")?;
        let payment_amt = num(to_number(&if is_nullish(&amount) {
            amt.clone()
        } else {
            amount
        }));
        if to_number(&payment_amt) > 0.0 {
            let credit = if pm.is_empty() {
                text_value("111")
            } else {
                str_value(&pm)
            };
            return Ok(row(text_value("331"), credit, payment_amt));
        }
    } else if strict_eq(&type_read, &text_value("sales_return")) {
        if to_number(&amt) > 0.0 {
            let credit_acc = if !pm.is_empty() && pm != units("131") {
                str_value(&pm)
            } else {
                text_value("131")
            };
            let standard = standard.as_ref().map_err(Clone::clone)?;
            return Ok(row(
                text_value(sales_return_account_of(standard)),
                credit_acc,
                amt,
            ));
        }
    } else if strict_eq(&type_read, &text_value("purchase_return")) && to_number(&amt) > 0.0 {
        let debit_acc = if !pm.is_empty() && pm != units("331") {
            str_value(&pm)
        } else {
            text_value("331")
        };
        return Ok(row(debit_acc, text_value("156"), amt));
    }
    Ok(Vec::new())
}

/// `x || ""`.
fn val_or_empty(v: Value) -> Value {
    if truthy(&v) { v } else { text_value("") }
}

/// `voucherLedgerAmounts` (`debts-core.js:245`).
///
/// The original changes `v` in place through `voucherDebtEntries`: this port takes it by `&mut`
/// and must leave it as the original does.
pub fn voucher_ledger_amounts(st: Value, v: &mut Value, debt_role: Value) -> Result<Value, String> {
    js_order_deep(v);
    let st = ordered(st);
    let _ = debt_role; // the source reads the role only at the caller
    ledger_amounts(&get(&st, "accountingStandard"), v)
}

fn ledger_amounts(standard: &Result<Value, String>, v: &mut Value) -> Result<Value, String> {
    let (mut debit_amount, mut credit_amount) = (0.0, 0.0);
    let mut offsets = JsSet::default();

    for e in debt_entries(standard, v)? {
        let debit = get(&e, "debit")?;
        let credit = get(&e, "credit")?;
        let touches131 = (truthy(&debit) && starts_with(&debit, "131", "e.debit")?)
            || (truthy(&credit) && starts_with(&credit, "131", "e.credit")?);
        let touches331 = (truthy(&debit) && starts_with(&debit, "331", "e.debit")?)
            || (truthy(&credit) && starts_with(&credit, "331", "e.credit")?);
        if !touches131 && !touches331 {
            continue;
        }
        let amount = or0(&get(&e, "amount")?);
        if truthy(&debit)
            && (starts_with(&debit, "131", "e.debit")? || starts_with(&debit, "331", "e.debit")?)
        {
            debit_amount += amount;
        }
        if truthy(&credit)
            && (starts_with(&credit, "131", "e.credit")?
                || starts_with(&credit, "331", "e.credit")?)
        {
            credit_amount += amount;
        }
        // `(e.credit || "").length > 0`, which is `undefined > 0` and so false on a number.
        if truthy(&debit) && gt_zero(&get(&val_or_empty(credit.clone()), "length")?) {
            offsets.add(credit.clone());
        }
        if truthy(&credit) && gt_zero(&get(&val_or_empty(debit.clone()), "length")?) {
            offsets.add(debit.clone());
        }
    }

    let mut joined = Units::new();
    for (i, item) in offsets.items.iter().enumerate() {
        if i > 0 {
            joined.extend(units(", "));
        }
        if !is_nullish(item) {
            joined.extend(s(item));
        }
    }
    let mut out = Map::new();
    js_set(&mut out, "debitAmount", num(debit_amount));
    js_set(&mut out, "creditAmount", num(credit_amount));
    js_set(&mut out, "offsetAccount", str_value(&joined));
    Ok(Value::Object(out))
}

/// `priorDebtCountersFor` (`debts-core.js:268`).
///
/// The original changes `st` in place through `voucherDebtEntries`: this port takes it by `&mut`
/// and must leave it as the original does. `partnerType` is never read.
pub fn prior_debt_counters_for(
    st: &mut Value,
    partner_id: Value,
    partner_type: Value,
    from_date: Value,
) -> Result<Value, String> {
    js_order_deep(st);
    let partner_id = ordered(partner_id);
    let _ = partner_type;
    let from_date = ordered(from_date);
    prior_counters(st, &partner_id, &from_date)
}

fn prior_counters(st: &mut Value, partner_id: &Value, from_date: &Value) -> Result<Value, String> {
    let mut prior = empty_counters();
    if !truthy(from_date) {
        return Ok(prior);
    }
    let resolver = create_state_voucher_partner_resolver(st)?;
    let standard = get(st, "accountingStandard");
    let vouchers = get(st, "vouchers")?;
    if is_nullish(&vouchers) {
        return Err(read_of(&vouchers, "forEach"));
    }
    let mut list = get_mut(st, "vouchers");
    let items = match list.as_mut() {
        Some(target) => for_each_mut(target, "st.vouchers")?,
        None => return Err(type_error("st.vouchers.forEach is not a function")),
    };
    for v in items {
        if !strict_eq(&str_value(&resolver.resolve(v)?), partner_id) {
            continue;
        }
        // The same "before the period" test `calculatePartnerDebts` uses.
        if !js_lt(&get(v, "date")?, from_date) {
            continue;
        }
        let voucher_type = get(v, "type")?;
        for e in debt_entries(&standard, v)? {
            accumulate_into(&e, &mut prior, &voucher_type)?;
        }
    }
    Ok(prior)
}

/// `st[key]` as a handle the callback can write through.
fn get_mut<'a>(st: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match st {
        Value::Object(o) => o.get_mut(key),
        _ => None,
    }
}

/// `debtDateRangeFor` (`debts-core.js:1016`).
pub fn debt_date_range_for(
    period: Value,
    month_value: Value,
    year_value: Value,
    start_value: Value,
    end_value: Value,
) -> Result<Value, String> {
    let period = ordered(period);
    let mut from_date = text_value("");
    let mut to_date = text_value("");

    if strict_eq(&period, &text_value("month")) {
        let val = ordered(month_value);
        if truthy(&val) {
            // `val.split("-")`, which only a string has.
            let Some(text) = string_units(&val) else {
                return Err(type_error("val.split is not a function"));
            };
            let parts: Vec<Units> = split_units(&text, u16::from(b'-'));
            let year = parse_int10(parts.first().map_or(&[][..], Vec::as_slice));
            let month = parse_int10(parts.get(1).map_or(&[][..], Vec::as_slice));
            let first = local_civil(year, month - 1.0, 1.0);
            let last = local_civil(year, month, 0.0);
            from_date = str_value(&units(&format!(
                "{}-{}-01",
                date_part(first.map(|(y, _, _)| y as f64)),
                pad2(first.map(|(_, m, _)| m as f64))
            )));
            to_date = str_value(&units(&format!(
                "{}-{}-{}",
                date_part(last.map(|(y, _, _)| y as f64)),
                pad2(last.map(|(_, m, _)| m as f64)),
                pad2(last.map(|(_, _, d)| d as f64))
            )));
        }
    } else if strict_eq(&period, &text_value("year")) {
        let year = ordered(year_value);
        if truthy(&year) {
            let mut from = s(&year);
            from.extend(units("-01-01"));
            let mut to = s(&year);
            to.extend(units("-12-31"));
            from_date = str_value(&from);
            to_date = str_value(&to);
        }
    } else if strict_eq(&period, &text_value("custom")) {
        from_date = ordered(start_value);
        to_date = ordered(end_value);
    }

    let mut out = Map::new();
    js_set(&mut out, "fromDate", from_date);
    js_set(&mut out, "toDate", to_date);
    Ok(Value::Object(out))
}

/// `date.getFullYear()` inside a template literal: `NaN` for an invalid date.
fn date_part(n: Option<f64>) -> String {
    n.map_or_else(|| "NaN".to_string(), js::number_to_string)
}

/// `n.toString().padStart(2, '0')`, where `n` is a month or a day, or `NaN`.
fn pad2(n: Option<f64>) -> String {
    match n {
        Some(v) => format!("{:02}", v as i64),
        None => "NaN".to_string(),
    }
}

fn split_units(text: &[u16], sep: u16) -> Vec<Units> {
    text.split(|&c| c == sep).map(<[u16]>::to_vec).collect()
}

/// `parseInt(text, 10)`.
fn parse_int10(text: &[u16]) -> f64 {
    let t = trim(text);
    let mut i = 0;
    let mut negative = false;
    if let Some(&c) = t.first()
        && (c == u16::from(b'-') || c == u16::from(b'+'))
    {
        negative = c == u16::from(b'-');
        i = 1;
    }
    let start = i;
    let mut digits = String::new();
    while i < t.len() && (0x30..=0x39).contains(&t[i]) {
        digits.push(char::from(t[i] as u8));
        i += 1;
    }
    if i == start {
        return f64::NAN;
    }
    let value: f64 = digits.parse().unwrap_or(f64::NAN);
    if negative { -value } else { value }
}

/// `partnerDebtBalances` (`debts-core.js:392`).
///
/// The original changes `st` in place through `voucherDebtEntries`: this port takes it by `&mut`
/// and must leave it as the original does, the paths that throw afterwards included.
pub fn partner_debt_balances(
    st: &mut Value,
    from_date: Value,
    to_date: Value,
) -> Result<Value, String> {
    js_order_deep(st);
    let from_date = defaulted(from_date);
    let to_date = defaulted(to_date);

    let mut debts: Map<String, Value> = Map::new();
    // `debts["__proto__"] = row` sets a prototype, not an own key: reachable by `debts[pid]` but
    // absent from `Object.keys` and `Object.values`.
    let mut proto_row: Option<Value> = None;
    let mut partner_ids = JsSet::default();

    // `st.partnerOpeningBalances` is read once, not once per partner: the loop below never writes
    // to `st`, and on a real book both it and `st.partners` hold thousands of entries.
    let partners = get_ref(st, "partners")?;
    let partners = for_each_ref(&partners, "st.partners")?;
    let openings = get_ref(st, "partnerOpeningBalances")?;
    for p in partners.iter() {
        let id = get(p, "id")?;
        partner_ids.add(id.clone());
        let opening = {
            let read = get_ref(&openings, &units_str(&s(&id)))?.into_owned();
            if truthy(&read) {
                read
            } else {
                let mut d = Map::new();
                js_set(&mut d, "debit", num(0.0));
                js_set(&mut d, "credit", num(0.0));
                Value::Object(d)
            }
        };
        let p_type = get(p, "type")?;
        let mut row = Map::new();
        js_set(&mut row, "id", id.clone());
        js_set(&mut row, "name", get(p, "name")?);
        js_set(&mut row, "type", p_type.clone());
        // The declared type, kept so the tabs stay put when activity turns `type` into "both".
        js_set(&mut row, "declaredType", p_type);
        js_set(&mut row, "address", val_or_empty(get(p, "address")?));
        js_set(&mut row, "taxCode", val_or_empty(get(p, "taxCode")?));
        js_set(&mut row, "phone", val_or_empty(get(p, "phone")?));
        js_set(
            &mut row,
            "initialOpeningDebit",
            val_or0(get(&opening, "debit")?),
        );
        js_set(
            &mut row,
            "initialOpeningCredit",
            val_or0(get(&opening, "credit")?),
        );
        js_set(&mut row, "priorCounters", empty_counters());
        js_set(&mut row, "periodCounters", empty_counters());
        for key in [
            "openingDebit",
            "openingCredit",
            "debitTrans",
            "creditTrans",
            "closingDebit",
            "closingCredit",
        ] {
            js_set(&mut row, key, num(0.0));
        }
        store_row(
            &mut debts,
            &mut proto_row,
            &units_str(&s(&id)),
            Value::Object(row),
        );
    }

    let resolver = create_state_voucher_partner_resolver(st)?;
    let standard = get(st, "accountingStandard");

    // Bug B: vouchers whose partnerId matches no catalogue entry go to a warning bucket.
    let mut unmatched_prior = empty_counters();
    let mut unmatched_period = empty_counters();
    let mut orphan_partner_ids = JsSet::default();
    let mut unmatched_by_partner: Vec<(Value, Value)> = Vec::new();
    let mut unmatched_index: HashMap<String, usize> = HashMap::new();

    {
        let vouchers = get(st, "vouchers")?;
        if is_nullish(&vouchers) {
            return Err(read_of(&vouchers, "forEach"));
        }
        let mut list = get_mut(st, "vouchers");
        let items = match list.as_mut() {
            Some(target) => for_each_mut(target, "st.vouchers")?,
            None => return Err(type_error("st.vouchers.forEach is not a function")),
        };
        for v in items {
            if truthy(&to_date) && js_gt(&get(v, "date")?, &to_date) {
                continue;
            }
            if !truthy(&get(v, "partnerId")?) {
                continue;
            }
            let pid = resolver.resolve(v)?;
            if !partner_ids.has(&str_value(&pid)) {
                continue;
            }
            let is_prior = truthy(&from_date) && js_lt(&get(v, "date")?, &from_date);
            let entries = debt_entries(&standard, v)?;
            let voucher_type = get(v, "type")?;
            let key = if is_prior {
                "priorCounters"
            } else {
                "periodCounters"
            };
            let Some(row) = row_mut(&mut debts, &mut proto_row, &units_str(&pid)) else {
                continue;
            };
            let Value::Object(fields) = row else { continue };
            let Some(target) = fields.get_mut(key) else {
                continue;
            };
            for e in &entries {
                accumulate_into(e, target, &voucher_type)?;
            }
        }
    }

    {
        let mut list = get_mut(st, "vouchers");
        let items = match list.as_mut() {
            Some(target) => for_each_mut(target, "st.vouchers")?,
            None => return Err(type_error("st.vouchers.forEach is not a function")),
        };
        for v in items {
            if truthy(&to_date) && js_gt(&get(v, "date")?, &to_date) {
                continue;
            }
            if partner_ids.has(&str_value(&resolver.resolve(v)?)) {
                continue;
            }
            if !audit_voucher(v)? {
                continue;
            }
            // Only vouchers that really touch 131/331 join the "unmatched" group.
            let entries = debt_entries(&standard, v)?;
            if entries.is_empty() {
                continue;
            }
            let partner_id = get(v, "partnerId")?;
            orphan_partner_ids.add(val_or_empty(partner_id.clone()));
            let is_prior = truthy(&from_date) && js_lt(&get(v, "date")?, &from_date);
            let audit_key = if truthy(&partner_id) {
                partner_id
            } else {
                let mut text = units("missing:");
                text.extend(s(&get(v, "id")?));
                str_value(&text)
            };
            let slot = match svz_key(&audit_key) {
                Some(k) => match unmatched_index.get(&k) {
                    Some(&i) => i,
                    None => {
                        unmatched_index.insert(k, unmatched_by_partner.len());
                        unmatched_by_partner.push((empty_counters(), empty_counters()));
                        unmatched_by_partner.len() - 1
                    }
                },
                None => {
                    unmatched_by_partner.push((empty_counters(), empty_counters()));
                    unmatched_by_partner.len() - 1
                }
            };
            // The source passes no voucher type here, so the payment branch never fires.
            for e in &entries {
                let total = if is_prior {
                    &mut unmatched_prior
                } else {
                    &mut unmatched_period
                };
                accumulate_into(e, total, &undefined())?;
                let pair = &mut unmatched_by_partner[slot];
                let per_partner = if is_prior { &mut pair.0 } else { &mut pair.1 };
                accumulate_into(e, per_partner, &undefined())?;
            }
        }
    }

    for id in debts.keys().cloned().collect::<Vec<String>>() {
        let d = debts.get(&id).cloned().unwrap_or_else(undefined);
        let mut opening = Map::new();
        js_set(&mut opening, "debit", get(&d, "initialOpeningDebit")?);
        js_set(&mut opening, "credit", get(&d, "initialOpeningCredit")?);
        let sides = debt_sides(
            Value::Object(opening),
            &get(&d, "priorCounters")?,
            &get(&d, "periodCounters")?,
            &get(&d, "type")?,
        )?;
        let role = infer_partner_debt_role(
            get(&d, "type")?,
            get(&sides, "has131")?,
            get(&sides, "has331")?,
        )?;
        let Some(Value::Object(row)) = debts.get_mut(&id) else {
            continue;
        };
        for key in [
            "openingDebit",
            "openingCredit",
            "debitTrans",
            "creditTrans",
            "closingDebit",
            "closingCredit",
            // The accounts actually touched, so a tab follows activity and not the declared type.
            "has131",
            "has331",
            "supplierReceivable",
            "net131Open",
            "net131Close",
            "customerPayment331As131",
            "kpiReceivable",
            "kpiOverpaid",
            "kpiPayable",
            "kpiSupplierReceivable",
        ] {
            js_set(row, key, get(&sides, key)?);
        }
        js_set(row, "debtRole", role.clone());
        if eq_text(&role, "both") {
            js_set(row, "type", text_value("both"));
        }
        js_delete(row, "priorCounters");
        js_delete(row, "periodCounters");
    }

    // An opening balance can outlive the partner it belonged to. Those used to vanish, because
    // there was no voucher left to build a warning bucket from.
    let (mut orphan_opening_debit, mut orphan_opening_credit) = (0.0, 0.0);
    let mut orphan_opening_balances: Vec<Value> = Vec::new();
    let balances = truthy_or_object(get(st, "partnerOpeningBalances")?);
    for partner_id in own_keys(&balances)? {
        let opening = get(&balances, &partner_id)?;
        if partner_id.is_empty() || partner_ids.has(&text_value(&partner_id)) {
            continue;
        }
        // `Number(opening && opening.debit || 0)`: the `|| 0` is inside `Number`, so a
        // non-numeric string gives NaN here rather than 0.
        let debit = to_number(&val_or0(get_if_truthy(&opening, "debit")?));
        let credit = to_number(&val_or0(get_if_truthy(&opening, "credit")?));
        if debit == 0.0 && credit == 0.0 {
            continue;
        }
        orphan_partner_ids.add(text_value(&partner_id));
        orphan_opening_debit += debit;
        orphan_opening_credit += credit;
        let mut entry = Map::new();
        js_set(&mut entry, "id", text_value(&partner_id));
        js_set(&mut entry, "debit", num(debit));
        js_set(&mut entry, "credit", num(credit));
        orphan_opening_balances.push(Value::Object(entry));
    }

    if orphan_partner_ids.size() > 0 {
        // The role of an orphan code is unknown, so its entries keep their own side.
        let debit_trans = js_add(
            &get(&unmatched_period, "debit131")?,
            &get(&unmatched_period, "debit331")?,
        )?;
        let credit_trans = js_add(
            &get(&unmatched_period, "credit131")?,
            &get(&unmatched_period, "credit331")?,
        )?;
        let (mut opening_debit, mut opening_credit) = (0.0, 0.0);
        let (mut closing_debit, mut closing_credit) = (0.0, 0.0);
        let (mut receivable, mut overpaid, mut payable, mut supplier_receivable) =
            (0.0, 0.0, 0.0, 0.0);
        // No offset between two partners, or between 131 and 331, while the link is unknown.
        for (prior, period) in &unmatched_by_partner {
            for account in ["131", "331"] {
                let opening_net = to_number(&js_sub(
                    &get(prior, &format!("debit{account}"))?,
                    &get(prior, &format!("credit{account}"))?,
                )?);
                let closing_net = to_number(&js_sub(
                    &js_add(&num(opening_net), &get(period, &format!("debit{account}"))?)?,
                    &get(period, &format!("credit{account}"))?,
                )?);
                opening_debit += math_max(opening_net, 0.0);
                opening_credit += math_max(-opening_net, 0.0);
                closing_debit += math_max(closing_net, 0.0);
                closing_credit += math_max(-closing_net, 0.0);
                if account == "131" {
                    receivable += math_max(closing_net, 0.0);
                    overpaid += math_max(-closing_net, 0.0);
                } else {
                    supplier_receivable += math_max(closing_net, 0.0);
                    payable += math_max(-closing_net, 0.0);
                }
            }
        }
        let mut name = units("⚠ Chưa khớp đối tác (");
        name.extend(units(&js::number_to_string(
            orphan_partner_ids.size() as f64
        )));
        name.extend(units(" mã)"));
        let mut address = Units::new();
        for (i, item) in orphan_partner_ids.items.iter().take(5).enumerate() {
            if i > 0 {
                address.extend(units(", "));
            }
            let label = if truthy(item) {
                item.clone()
            } else {
                text_value("(Thiếu mã đối tác)")
            };
            if !is_nullish(&label) {
                address.extend(s(&label));
            }
        }

        let net131_open = to_number(&js_sub(
            &get(&unmatched_prior, "debit131")?,
            &get(&unmatched_prior, "credit131")?,
        )?);
        let net131_close = to_number(&js_sub(
            &js_add(
                &js_sub(
                    &get(&unmatched_prior, "debit131")?,
                    &get(&unmatched_prior, "credit131")?,
                )?,
                &get(&unmatched_period, "debit131")?,
            )?,
            &get(&unmatched_period, "credit131")?,
        )?);

        let mut row = Map::new();
        js_set(&mut row, "id", text_value(UNMATCHED_PARTNER_ID));
        js_set(&mut row, "name", str_value(&name));
        js_set(&mut row, "type", text_value("unmatched"));
        js_set(&mut row, "address", str_value(&address));
        js_set(&mut row, "taxCode", text_value(""));
        js_set(&mut row, "phone", text_value(""));
        js_set(&mut row, "initialOpeningDebit", num(0.0));
        js_set(&mut row, "initialOpeningCredit", num(0.0));
        js_set(&mut row, "openingDebit", num(opening_debit));
        js_set(&mut row, "openingCredit", num(opening_credit));
        js_set(&mut row, "debitTrans", debit_trans);
        js_set(&mut row, "creditTrans", credit_trans);
        js_set(&mut row, "closingDebit", num(closing_debit));
        js_set(&mut row, "closingCredit", num(closing_credit));
        js_set(&mut row, "net131Open", num(net131_open));
        js_set(&mut row, "net131Close", num(net131_close));
        js_set(&mut row, "customerPayment331As131", num(0.0));
        js_set(&mut row, "kpiReceivable", num(receivable));
        js_set(&mut row, "kpiOverpaid", num(overpaid));
        js_set(&mut row, "kpiPayable", num(payable));
        js_set(&mut row, "kpiSupplierReceivable", num(supplier_receivable));
        // A deleted partner's balance is unverified: shown for reconciliation, never restored.
        js_set(&mut row, "orphanOpeningDebit", num(orphan_opening_debit));
        js_set(&mut row, "orphanOpeningCredit", num(orphan_opening_credit));
        js_set(
            &mut row,
            "orphanOpeningBalances",
            Value::Array(orphan_opening_balances),
        );
        js_set(
            &mut row,
            "orphanPartnerIds",
            Value::Array(orphan_partner_ids.items.clone()),
        );
        store_row(
            &mut debts,
            &mut proto_row,
            UNMATCHED_PARTNER_ID,
            Value::Object(row),
        );
    }

    Ok(Value::Array(debts.values().cloned().collect()))
}

/// `debts[key] = row`, where `"__proto__"` sets a prototype instead of an own key.
fn store_row(debts: &mut Map<String, Value>, proto: &mut Option<Value>, key: &str, row: Value) {
    if key == "__proto__" {
        *proto = Some(row);
    } else {
        js_set(debts, key, row);
    }
}

fn row_mut<'a>(
    debts: &'a mut Map<String, Value>,
    proto: &'a mut Option<Value>,
    key: &str,
) -> Option<&'a mut Value> {
    if key == "__proto__" {
        proto.as_mut()
    } else {
        debts.get_mut(key)
    }
}

/// `x || {}`.
fn truthy_or_object(v: Value) -> Value {
    if truthy(&v) {
        v
    } else {
        Value::Object(Map::new())
    }
}

/// `debtBalanceSize` (`debts-core.js:570`).
pub fn debt_balance_size(row: Value) -> Result<Value, String> {
    let row = ordered(row);
    Ok(num(balance_size(&row)?))
}

fn balance_size(row: &Value) -> Result<f64, String> {
    Ok(math_max(
        or0(&get_if_truthy(row, "closingDebit")?),
        or0(&get_if_truthy(row, "closingCredit")?),
    ))
}

const COMPANY_KEYWORDS: [&str; 27] = [
    "công ty",
    "cty ",
    "cty.",
    "cty,",
    "cửa hàng",
    "(ch)",
    " (ch",
    "xưởng",
    "nhà máy",
    "trường ",
    "bệnh viện",
    "khách sạn",
    "ks ",
    "siêu thị",
    "dntn",
    "tập đoàn",
    "ngân hàng",
    "trung tâm",
    "cơ sở",
    "nhà hàng",
    "resort",
    "hotel",
    "văn phòng",
    "nhà nghỉ",
    "showroom",
    "shop ",
    " shop",
];

const INDIVIDUAL_KEYWORDS: [&str; 9] = [
    "anh ", "chị ", "ông ", "bà ", "em ", "cô ", "chú ", "dì ", "thầy ",
];

/// `classifyPartnerCategory` (`debts-core.js:655`).
pub fn classify_partner_category(partner: Value) -> Result<Value, String> {
    let partner = ordered(partner);
    Ok(text_value(partner_category(&partner)?))
}

fn partner_category(partner: &Value) -> Result<&'static str, String> {
    if truthy(partner) {
        let read = get(partner, "type")?;
        if strict_eq(&read, &text_value("enterprise"))
            || strict_eq(&read, &text_value("project"))
            || strict_eq(&read, &text_value("supplier"))
        {
            return Ok("company");
        }
        if strict_eq(&get(partner, "type")?, &text_value("retail")) {
            return Ok("individual");
        }
    }
    let raw = if truthy(partner) {
        val_or_empty(get(partner, "name")?)
    } else {
        text_value("")
    };
    // V8 names the whole conditional when `toLowerCase` is missing.
    let Some(text) = string_units(&raw) else {
        return Err(type_error(
            "(intermediate value)(intermediate value)(intermediate value).toLowerCase is not a function",
        ));
    };
    let name = lower(&text);
    if COMPANY_KEYWORDS
        .iter()
        .any(|kw| includes_units(&name, &units(kw)))
    {
        return Ok("company");
    }
    if INDIVIDUAL_KEYWORDS
        .iter()
        .any(|kw| units_start_with(&name, kw))
    {
        return Ok("individual");
    }
    Ok("company") // B2B by default
}

/// `isDebtKpiReceivableRow` (`debts-core.js:674`).
pub fn is_debt_kpi_receivable_row(d: Value) -> Result<Value, String> {
    kpi_receivable_row(&ordered(d))
}

fn kpi_receivable_row(d: &Value) -> Result<Value, String> {
    if !strict_eq(&get(d, "type")?, &text_value("supplier")) {
        return Ok(Value::Bool(true));
    }
    get(d, "has131")
}

/// `getDebtKpiParts` (`debts-core.js:681`).
pub fn get_debt_kpi_parts(d: Value) -> Result<Value, String> {
    kpi_parts(&ordered(d))
}

fn kpi_parts(d: &Value) -> Result<Value, String> {
    let mut out = Map::new();
    if truthy(d) && !is_undefined(&get(d, "kpiReceivable")?) {
        js_set(&mut out, "receivable", val_or0(get(d, "kpiReceivable")?));
        js_set(&mut out, "overpaid", val_or0(get(d, "kpiOverpaid")?));
        js_set(&mut out, "payable", val_or0(get(d, "kpiPayable")?));
        js_set(
            &mut out,
            "supplierReceivable",
            val_or0(get(d, "kpiSupplierReceivable")?),
        );
        return Ok(Value::Object(out));
    }
    let is_customer_row = truthy(&kpi_receivable_row(d)?);
    let zero = num(0.0);
    let closing_debit = val_or0(get(d, "closingDebit")?);
    let closing_credit = val_or0(get(d, "closingCredit")?);
    js_set(
        &mut out,
        "receivable",
        if is_customer_row {
            closing_debit
        } else {
            zero.clone()
        },
    );
    js_set(
        &mut out,
        "overpaid",
        if is_customer_row {
            closing_credit.clone()
        } else {
            zero.clone()
        },
    );
    js_set(
        &mut out,
        "payable",
        if is_customer_row {
            zero.clone()
        } else {
            closing_credit
        },
    );
    js_set(
        &mut out,
        "supplierReceivable",
        if is_customer_row {
            zero
        } else {
            val_or0(get(d, "supplierReceivable")?)
        },
    );
    Ok(Value::Object(out))
}

/// `/^(\d{4})-(\d{2})-(\d{2})/.exec(text)`, where JS `\d` without the `u` flag is `[0-9]`.
fn iso_head(text: &[u16]) -> Option<(f64, f64, f64)> {
    let digit = |i: usize| -> Option<f64> {
        text.get(i)
            .filter(|&&c| (0x30..=0x39).contains(&c))
            .map(|&c| f64::from(c - 0x30))
    };
    let dash = |i: usize| -> bool { text.get(i) == Some(&u16::from(b'-')) };
    if !dash(4) || !dash(7) {
        return None;
    }
    let mut year = 0.0;
    for i in 0..4 {
        year = year * 10.0 + digit(i)?;
    }
    let month = digit(5)? * 10.0 + digit(6)?;
    let day = digit(8)? * 10.0 + digit(9)?;
    Some((year, month, day))
}

/// `getPreviousIsoDate` (`debts-core.js:699`).
pub fn get_previous_iso_date(iso_date: Value) -> Result<Value, String> {
    let iso_date = ordered(iso_date);
    previous_iso_date(&iso_date)
}

fn previous_iso_date(iso_date: &Value) -> Result<Value, String> {
    let text = s(&val_or_empty(iso_date.clone()));
    let Some((y, m, d)) = iso_head(&text) else {
        return Ok(text_value(""));
    };
    let iso = to_iso_string(date_utc(y, m - 1.0, d - 1.0))?;
    Ok(str_value(&units(&iso)[..10]))
}

/// `ledgerNetDebitBalance` (`debts-core.js:707`).
pub fn ledger_net_debit_balance(
    st: Value,
    acct_code: Value,
    to_date: Value,
) -> Result<Value, String> {
    let (st, acct_code, to_date) = (ordered(st), ordered(acct_code), ordered(to_date));
    ledger_net_debit(&st, &acct_code, &to_date)
}

fn ledger_net_debit(st: &Value, acct_code: &Value, to_date: &Value) -> Result<Value, String> {
    let initial = get(st, "initialBalances")?;
    let ib = if truthy(&initial) {
        get(&initial, &units_str(&s(acct_code)))?
    } else {
        initial
    };
    let bal = n_or0(compute_account_balance(
        st,
        acct_code,
        &val_or_empty(to_date.clone()),
    )?);
    if truthy(&ib) && eq_text(&get(&ib, "type")?, "credit") {
        Ok(num(-bal))
    } else {
        Ok(num(bal))
    }
}

const CASH_NO_DEBT_NORMAL_ACCOUNTS: [&str; 8] =
    ["334", "338", "333", "641", "642", "635", "211", "1388"];

/// `isBankPartner` (`debts-core.js:723`).
pub fn is_bank_partner(partner: Value, partner_id: Value) -> Result<Value, String> {
    let (partner, partner_id) = (ordered(partner), ordered(partner_id));
    Ok(Value::Bool(bank_partner(&partner, &partner_id)?))
}

fn bank_partner(partner: &Value, partner_id: &Value) -> Result<bool, String> {
    let mut text = s(&val_or_empty(partner_id.clone()));
    text.push(u16::from(b' '));
    text.extend(s(&val_or_empty(get_if_truthy(partner, "name")?)));
    Ok(matches_bank(&text))
}

/// `/ng[âa]n h[àa]ng|bank/i.test(text)`.
///
/// The `i` flag without `u` canonicalizes with `toUpperCase` on one code unit at a time, and keeps
/// a non-ASCII unit whose uppercase is ASCII, so "ı" never matches "i" and "K" never matches "k".
fn matches_bank(text: &[u16]) -> bool {
    let folded: Units = text.iter().map(|&c| canonicalize(c)).collect();
    let alternatives: [&[&[u16]]; 2] = [
        &[
            &[canon_of('n')],
            &[canon_of('g')],
            &[canon_of('â'), canon_of('a')],
            &[canon_of('n')],
            &[canon_of(' ')],
            &[canon_of('h')],
            &[canon_of('à'), canon_of('a')],
            &[canon_of('n')],
            &[canon_of('g')],
        ],
        &[
            &[canon_of('b')],
            &[canon_of('a')],
            &[canon_of('n')],
            &[canon_of('k')],
        ],
    ];
    (0..folded.len()).any(|start| {
        alternatives.iter().any(|pattern| {
            pattern.len() <= folded.len() - start
                && pattern
                    .iter()
                    .enumerate()
                    .all(|(i, set)| set.contains(&folded[start + i]))
        })
    })
}

fn canon_of(c: char) -> u16 {
    let mut buf = [0u16; 2];
    let encoded = c.encode_utf16(&mut buf);
    canonicalize(encoded[0])
}

/// `Canonicalize(ch)` for a non-unicode regular expression.
fn canonicalize(unit: u16) -> u16 {
    let Some(ch) = char::from_u32(u32::from(unit)) else {
        return unit;
    };
    let mut upper = ch.to_uppercase();
    let (Some(u), None) = (upper.next(), upper.next()) else {
        return unit;
    };
    if !ch.is_ascii() && u.is_ascii() {
        return unit;
    }
    let mut buf = [0u16; 2];
    let encoded = u.encode_utf16(&mut buf);
    if encoded.len() == 1 { encoded[0] } else { unit }
}

/// `classifyCashWithoutDebt` (`debts-core.js:727`).
pub fn classify_cash_without_debt(
    r#type: Value,
    accounts: Value,
    partner: Value,
    partner_id: Value,
) -> Result<Value, String> {
    let (r#type, accounts) = (ordered(r#type), ordered(accounts));
    let (partner, partner_id) = (ordered(partner), ordered(partner_id));
    cash_without_debt(&r#type, &accounts, &partner, &partner_id)
}

fn cash_without_debt(
    kind: &Value,
    accounts: &Value,
    partner: &Value,
    partner_id: &Value,
) -> Result<Value, String> {
    let is_receipt = strict_eq(kind, &text_value("receipt"));
    let mut reasons: Vec<Units> = Vec::new();
    for acc in for_each(accounts, "accounts")? {
        let mut normal = false;
        for n in CASH_NO_DEBT_NORMAL_ACCOUNTS {
            if strict_eq(&acc, &text_value(n)) || starts_with(&acc, n, "acc")? {
                normal = true;
                break;
            }
        }
        if normal {
            continue;
        }
        if starts_with(&acc, "341", "acc")? {
            if !bank_partner(partner, partner_id)? {
                reasons.push(units(if is_receipt {
                    "Ghi Có 341 (tiền vay) nhưng đối tác không phải ngân hàng — có thể là tiền khách trả nợ (Có 131)"
                } else {
                    "Ghi Nợ 341 (trả vay) nhưng đối tác không phải ngân hàng — có thể là trả nợ NCC (Nợ 331)"
                }));
            }
            continue;
        }
        if starts_with(&acc, "511", "acc")? {
            reasons.push(units(
                "Thu tiền ghi thẳng doanh thu (Có 511): không trừ kho, có thể trùng với hóa đơn bán chịu",
            ));
            continue;
        }
        if starts_with(&acc, "156", "acc")? {
            reasons.push(units(
                "Chi tiền ghi thẳng Nợ 156: có thể trùng với phiếu nhập kho đã ghi Có 331",
            ));
            continue;
        }
        let mut reason = units("Tài khoản ");
        reason.extend(s(&acc));
        reason.extend(units(" ít gặp trên phiếu "));
        reason.extend(units(if is_receipt { "thu" } else { "chi" }));
        reason.extend(units(" có đối tác"));
        reasons.push(reason);
    }
    let mut joined = Units::new();
    for (i, reason) in reasons.iter().enumerate() {
        if i > 0 {
            joined.extend(units("; "));
        }
        joined.extend(reason.iter().copied());
    }
    let mut out = Map::new();
    js_set(&mut out, "review", Value::Bool(!reasons.is_empty()));
    js_set(&mut out, "reason", str_value(&joined));
    Ok(Value::Object(out))
}

/// `getDebtAuditDayNumber` (`debts-core.js:804`).
pub fn get_debt_audit_day_number(iso_date: Value) -> Result<Value, String> {
    let iso_date = ordered(iso_date);
    let text = s(&val_or_empty(iso_date));
    Ok(match iso_head(&text) {
        Some((y, m, d)) => num(date_utc(y, m - 1.0, d) / 86_400_000.0),
        None => Value::Null,
    })
}

/// `debtOverviewStats` (`debts-core.js:1049`).
pub fn debt_overview_stats(st: Value, all_debts: Value) -> Result<Value, String> {
    let (st, all_debts) = (ordered(st), ordered(all_debts));

    let mut cats = Map::new();
    for key in ["individual", "project", "company", "unmatched"] {
        let mut group = Map::new();
        js_set(&mut group, "rec", num(0.0));
        js_set(&mut group, "overpaid", num(0.0));
        js_set(&mut group, "count", num(0.0));
        js_set(&mut cats, key, Value::Object(group));
    }
    let mut total_rec = num(0.0);
    let mut total_pay = num(0.0);
    let mut total_net_rec = num(0.0);
    let mut partners_with_debt = 0.0;
    let mut partners_overpaid = 0.0;
    let mut total_supplier_receivable = num(0.0);

    let mut partner_map: Map<String, Value> = Map::new();
    let mut partner_map_proto: Option<Value> = None;
    for p in for_each(
        &truthy_or_empty(get(&st, "partners")?),
        "(st.partners || [])",
    )? {
        let key = units_str(&s(&get(&p, "id")?));
        store_row(&mut partner_map, &mut partner_map_proto, &key, p);
    }

    let mut unmatched_bucket = Value::Null;

    for d in for_each(&all_debts, "allDebts")? {
        if strict_eq(&get(&d, "type")?, &text_value("unmatched")) {
            unmatched_bucket = d.clone();
        }
        // Each unit lands on exactly one card: the 131 side on receivable/overpaid, the 331 side
        // on payable/supplier-overpaid.
        let parts = kpi_parts(&d)?;
        let receivable = get(&parts, "receivable")?;
        let overpaid = get(&parts, "overpaid")?;
        if gt_zero(&receivable) || gt_zero(&overpaid) {
            if gt_zero(&receivable) {
                total_rec = js_add(&total_rec, &receivable)?;
                partners_with_debt += 1.0;
            }
            if gt_zero(&overpaid) {
                partners_overpaid += 1.0;
            }
            total_net_rec = js_add(&total_net_rec, &js_sub(&receivable, &overpaid)?)?;
            let cat = if strict_eq(&get(&d, "type")?, &text_value("unmatched")) {
                "unmatched"
            } else {
                let key = units_str(&s(&get(&d, "id")?));
                let found = row_ref(&partner_map, &partner_map_proto, &key);
                let partner = match found {
                    Some(p) if truthy(p) => p.clone(),
                    _ => {
                        let mut o = Map::new();
                        js_set(&mut o, "name", get(&d, "name")?);
                        Value::Object(o)
                    }
                };
                partner_category(&partner)?
            };
            let Some(group) = cats.get_mut(cat) else {
                continue;
            };
            add_prop(group, "rec", &receivable)?;
            add_prop(group, "overpaid", &overpaid)?;
            // `cs.count++` is `ToNumeric` first, so it never concatenates.
            let bumped = num(to_number(&get(group, "count")?) + 1.0);
            set_prop(group, "count", bumped);
        }
        total_pay = js_add(&total_pay, &get(&parts, "payable")?)?;
        total_supplier_receivable = js_add(
            &total_supplier_receivable,
            &get(&parts, "supplierReceivable")?,
        )?;
    }

    let mut out = Map::new();
    js_set(&mut out, "cats", Value::Object(cats));
    js_set(&mut out, "totalRec", total_rec);
    js_set(&mut out, "totalPay", total_pay);
    js_set(&mut out, "totalNetRec", total_net_rec);
    js_set(&mut out, "partnersWithDebt", num(partners_with_debt));
    js_set(&mut out, "partnersOverpaid", num(partners_overpaid));
    js_set(
        &mut out,
        "totalSupplierReceivable",
        total_supplier_receivable,
    );
    js_set(&mut out, "unmatchedBucket", unmatched_bucket);
    Ok(Value::Object(out))
}

fn row_ref<'a>(
    map: &'a Map<String, Value>,
    proto: &'a Option<Value>,
    key: &str,
) -> Option<&'a Value> {
    if key == "__proto__" {
        proto.as_ref()
    } else {
        map.get(key)
    }
}

/// `debtBreakdownTotals` (`debts-core.js:1080`).
pub fn debt_breakdown_totals(cats: Value) -> Result<Value, String> {
    let cats = ordered(cats);
    let read =
        |group: &str, field: &str| -> Result<Value, String> { get(&get(&cats, group)?, field) };
    let non_company_rec = js_add(
        &js_add(&read("individual", "rec")?, &read("project", "rec")?)?,
        &read("company", "rec")?,
    )?;
    let non_company_ovp = js_add(
        &js_add(
            &read("individual", "overpaid")?,
            &read("project", "overpaid")?,
        )?,
        &read("company", "overpaid")?,
    )?;
    let non_company_net = js_sub(&non_company_rec, &non_company_ovp)?;
    let non_company_count = js_add(
        &js_add(&read("individual", "count")?, &read("project", "count")?)?,
        &read("company", "count")?,
    )?;
    let comp_rec = js_add(&read("company", "rec")?, &read("project", "rec")?)?;
    let comp_ovp = js_add(&read("company", "overpaid")?, &read("project", "overpaid")?)?;
    let comp_net = js_sub(&comp_rec, &comp_ovp)?;
    let comp_count = js_add(&read("company", "count")?, &read("project", "count")?)?;
    let total_row_rec = js_add(&non_company_rec, &read("unmatched", "rec")?)?;
    let total_row_net = js_sub(
        &js_add(&non_company_net, &read("unmatched", "rec")?)?,
        &read("unmatched", "overpaid")?,
    )?;
    let total_row_count = js_add(&non_company_count, &read("unmatched", "count")?)?;

    let mut out = Map::new();
    js_set(&mut out, "nonCompanyRec", non_company_rec);
    js_set(&mut out, "nonCompanyOvp", non_company_ovp);
    js_set(&mut out, "nonCompanyNet", non_company_net);
    js_set(&mut out, "nonCompanyCount", non_company_count);
    js_set(&mut out, "compRec", comp_rec);
    js_set(&mut out, "compOvp", comp_ovp);
    js_set(&mut out, "compNet", comp_net);
    js_set(&mut out, "compCount", comp_count);
    js_set(&mut out, "totalRowRec", total_row_rec);
    js_set(&mut out, "totalRowNet", total_row_net);
    js_set(&mut out, "totalRowCount", total_row_count);
    Ok(Value::Object(out))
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
