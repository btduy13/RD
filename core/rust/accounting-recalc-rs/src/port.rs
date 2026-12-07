//! The Rust port of `accounting-recalc.js`.
//!
//! Everything works on UTF-16 code units and `serde_json::Value`, because the source indexes
//! strings the way JS does and is called with untyped data. `jsx` holds the JS primitives
//! (property reads, truthiness, `ToNumber`, own-key order, `JSON.stringify`); `nfd` holds the
//! Unicode normalization tables the partner lookup needs.
//!
//! One export stays in JS: `allocateVatInCost` returns nothing and only mutates the elements of
//! the array it is given, so the bridge sees `undefined`. Its logic still lives here as a private
//! helper, because `recalculateAccountingState` calls it.
//!
//! The unit reads five other core files. A Cargo path dependency on their crates fails the gate's
//! `runtime` check (their `build.rs`), so what it needs is copied in instead
//! (`core/rust/RULES.md`): from `accounting-engine.js` the voucher sort, the product resolver,
//! the stock maths, the close ledger, the partner resolver, the VAT breakdown and the opening
//! balances; from `chart-of-accounts.js` `isTT99Family` and `isValidAccount` with both charts;
//! from `tax-rules.js` the `vat.cashThreshold` rule; from `payroll-calc.js` `buildPayrollEntries`;
//! from `utils-core.js` `safeParseFloat`.
//!
//! Every `typeof X === "function"` test in the source names another core file, and the app loads
//! them all, so the port takes the true branch (`core/rust/RULES.md` rule 1).
//!
//! `productBalanceMap` and `voucherChanges` are plain `{}` objects, so in JS a product id that is
//! an `Object.prototype` key ("toString", "constructor", ...) reads the inherited function instead
//! of `undefined`. The port reads own keys only; no such id exists in the data, and matching that
//! branch would mean writing to a shared prototype across calls.

#![forbid(unsafe_code)]

mod jsx;
mod pinned;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::js;
use jsx::{
    array_index, bigint_marker, date_marker, eq_literal, get, get_if_truthy, get_ref, is_nullish,
    is_undefined, iterable_or_empty, iterable_or_empty_ref, js_set, js_string, math_max,
    num_marker, own_keys, strict_eq, to_number, to_string_units, truthy, type_error, undefined,
    undefined_ref, units, units_start_with, units_str,
};

type Units = Vec<u16>;

// ================================================================= JS primitives

/// JS `WhiteSpace` and `LineTerminator`: what `trim` and `\s` skip. U+FEFF counts and U+0085 does
/// not, the other way round from Rust's `char::is_whitespace`.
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
    let n = to_number(v);
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// `x || 0` on a number already in hand.
fn n_or0(n: f64) -> f64 {
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// A number as a value the wire can carry (`NaN`, `Infinity` and `-0` become markers).
fn num(n: f64) -> Value {
    js::number(n)
}

fn str_value(u: &[u16]) -> Value {
    js_string(u)
}

/// `Math.round`, which rounds a half towards positive infinity.
fn math_round(x: f64) -> f64 {
    js::math_round(x)
}

/// `Math.min`, which propagates NaN and prefers `-0` over `+0`.
fn math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a < b {
        a
    } else if b < a {
        b
    } else if a == 0.0 && (a.is_sign_negative() || b.is_sign_negative()) {
        -0.0
    } else {
        b
    }
}

/// `roundMoney2` (`accounting-engine.js:633`).
fn round_money2(n: f64) -> f64 {
    math_round(n * 100.0) / 100.0
}

/// `Number(x.toFixed(3))`.
///
/// `format!("{:.3}")` rounds a tie to even, while `toFixed` rounds it away from zero (the spec
/// strips the sign first, then picks the larger `n`). A tie needs `|x| * 1000` to be a half
/// integer, which for a binary float means `|x| = odd / 16`, and then four decimals write `|x|`
/// exactly, so the tie is both detectable and roundable without touching the other values.
fn to_fixed_3(x: f64) -> f64 {
    if x.is_nan() || x.is_infinite() || x.abs() >= 1e21 {
        return x;
    }
    let negative = x < 0.0;
    let a = x.abs();
    let scaled = a * 16.0;
    let v = if scaled.fract() == 0.0 && (scaled % 2.0) == 1.0 {
        let exact = format!("{a:.4}");
        let (int, frac) = exact.split_once('.').unwrap_or((exact.as_str(), "0000"));
        let bumped = inc_decimal(&format!("{int}{}", &frac[..3]));
        let cut = bumped.len() - 3;
        format!("{}.{}", &bumped[..cut], &bumped[cut..])
            .parse::<f64>()
            .unwrap_or(f64::NAN)
    } else {
        format!("{a:.3}").parse::<f64>().unwrap_or(f64::NAN)
    };
    if negative { -v } else { v }
}

/// A string of decimal digits plus one. Never grows here: the third decimal of `odd / 16` is 2 or
/// 7, so the increment stops at the last digit.
fn inc_decimal(digits: &str) -> String {
    let mut b = digits.as_bytes().to_vec();
    let mut i = b.len();
    while i > 0 {
        i -= 1;
        if b[i] == b'9' {
            b[i] = b'0';
        } else {
            b[i] += 1;
            return String::from_utf8(b).unwrap_or_default();
        }
    }
    b.insert(0, b'1');
    String::from_utf8(b).unwrap_or_default()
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
            if is_undefined(v) || num_marker(v).is_some() || date_marker(v).is_some() {
                Prim::Num(to_number(v))
            } else if let Some(u) = jsx::string_units(v) {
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

/// `left > right`, where `left` is already a string.
fn units_gt(left: &[u16], right: &Value) -> bool {
    match prim_number(right) {
        Prim::Str(y) => left > y.as_slice(),
        Prim::Num(n) => {
            let x = to_number(&str_value(left));
            !x.is_nan() && !n.is_nan() && x > n
        }
    }
}

/// `left < right`, where `left` is already a string.
fn units_lt(left: &[u16], right: &Value) -> bool {
    match prim_number(right) {
        Prim::Str(y) => left < y.as_slice(),
        Prim::Num(n) => {
            let x = to_number(&str_value(left));
            !x.is_nan() && !n.is_nan() && x < n
        }
    }
}

/// `left + right` where `right` is a number: a string on either side concatenates.
fn add_number(left: &Value, right: f64) -> Result<Value, String> {
    if bigint_marker(left).is_some() {
        return Err(type_error(
            "Cannot mix BigInt and other types, use explicit conversions",
        ));
    }
    let concatenates = match left {
        Value::String(_) | Value::Array(_) => true,
        Value::Object(_) => !(is_undefined(left) || num_marker(left).is_some()),
        _ => false,
    };
    if concatenates {
        let mut out = s(left);
        out.extend(units(&js::number_to_string(right)));
        return Ok(str_value(&out));
    }
    Ok(num(to_number(left) + right))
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

/// `v.key` where the source guards with `v &&`.
fn soft(v: &Value, key: &str) -> Value {
    if is_nullish(v) {
        undefined()
    } else {
        get(v, key).unwrap_or_else(|_| undefined())
    }
}

/// `soft`, lending the value instead of copying it. `st.vouchers` is most of the state, and the
/// walks over it only read.
fn soft_ref<'a>(v: &'a Value, key: &str) -> Cow<'a, Value> {
    if is_nullish(v) {
        Cow::Borrowed(undefined_ref())
    } else {
        get_ref(v, key).unwrap_or(Cow::Borrowed(undefined_ref()))
    }
}

// ================================================================= a JS Map keyed by strings

/// A `Map` whose keys are strings, in insertion order.
struct StrMap<T> {
    keys: Vec<String>,
    vals: Vec<T>,
    index: HashMap<String, usize>,
}

impl<T> Default for StrMap<T> {
    fn default() -> Self {
        Self {
            keys: Vec::new(),
            vals: Vec::new(),
            index: HashMap::new(),
        }
    }
}

impl<T> StrMap<T> {
    fn set(&mut self, key: &str, value: T) {
        match self.index.get(key) {
            Some(&i) => self.vals[i] = value,
            None => {
                self.index.insert(key.to_string(), self.keys.len());
                self.keys.push(key.to_string());
                self.vals.push(value);
            }
        }
    }

    fn get(&self, key: &str) -> Option<&T> {
        self.index.get(key).map(|&i| &self.vals[i])
    }

    fn has(&self, key: &str) -> bool {
        self.index.contains_key(key)
    }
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

/// `toRuleDate` (`tax-rules.js:110`).
fn to_rule_date(date: &Value) -> Result<Units, String> {
    if let Some(iso) = date
        .as_object()
        .filter(|o| o.len() == 1)
        .and_then(|o| o.get("$date"))
    {
        let iso = iso.as_str().unwrap_or("Invalid");
        if iso == "Invalid" {
            return Ok(units("NaN-NaN-NaN"));
        }
        let millis = parse_iso_millis(iso).ok_or_else(|| format!("TypeError: bad date {iso}"))?;
        // `getFullYear`/`getMonth`/`getDate` read in Asia/Saigon, whose offset has history
        // (`core/rust/RULES.md` rule 11), so a pre-1976 date is not a fixed +7 away from UTC.
        let offset = saigon_offset_at(millis as f64);
        let (y, m, d) = civil_from_days((millis + offset).div_euclid(86_400_000));
        return Ok(units(&format!("{y}-{m:02}-{d:02}")));
    }
    Ok(nullish_as_empty(date).into_iter().take(10).collect())
}

fn parse_iso_millis(iso: &str) -> Option<i64> {
    let (date, time) = iso.split_once('T')?;
    let (sign, date) = match date.as_bytes().first()? {
        b'+' => (1, &date[1..]),
        b'-' => (-1, &date[1..]),
        _ => (1, date),
    };
    let mut parts = date.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    let time = time.strip_suffix('Z')?;
    let (hms, ms) = time.split_once('.').unwrap_or((time, "0"));
    let mut t = hms.split(':');
    let h: i64 = t.next()?.parse().ok()?;
    let mi: i64 = t.next()?.parse().ok()?;
    let sec: i64 = t.next()?.parse().ok()?;
    let ms: i64 = ms.parse().ok()?;
    let days = days_from_civil(sign * y, m, d);
    Some((((days * 24 + h) * 60 + mi) * 60 + sec) * 1000 + ms)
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

/// `getTaxRule("vat.cashThreshold", date).value` (`tax-rules.js:119`), the only rule this unit
/// reads; `None` stands for the `null` the source returns when no rule is in force.
fn cash_threshold(date: &Value) -> Result<Option<f64>, String> {
    let d = to_rule_date(date)?;
    // { from: null, to: "2025-06-30", value: 20000000 } then { from: "2025-07-01", to: null, ... }
    if d.as_slice() <= units("2025-06-30").as_slice() {
        return Ok(Some(20_000_000.0));
    }
    if d.as_slice() >= units("2025-07-01").as_slice() {
        return Ok(Some(5_000_000.0));
    }
    Ok(None)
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
struct PartnerLookup {
    by_id: StrMap<Value>,
    by_name: StrMap<Value>,
}

fn build_partner_lookup(partners: &Value) -> Result<PartnerLookup, String> {
    let mut out = PartnerLookup {
        by_id: StrMap::default(),
        by_name: StrMap::default(),
    };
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
        let store = |map: &mut StrMap<Value>, key: &[u16]| {
            if key.is_empty() {
                return;
            }
            let key = units_str(key);
            if !map.has(&key) {
                map.set(&key, x.clone());
            }
        };
        store(&mut out.by_id, &id_key);
        store(&mut out.by_id, &upper(&id_key));
        store(&mut out.by_name, &name_key);
    }
    Ok(out)
}

/// `findPartnerForVoucher(st, { partnerId }, { strict: true }, lookup)` (`utils-core.js:192`): the
/// strict branch returns before the parenthesis fallback, and the voucher this unit builds has no
/// `partnerName`, so steps 2 and 3 are unreachable.
fn find_partner_strict(lookup: &PartnerLookup, raw: &[u16]) -> Option<Value> {
    let partner_id = trim(raw);
    if partner_id.is_empty() {
        return None;
    }
    let key = units_str(partner_id);
    let found = lookup
        .by_id
        .get(&key)
        .or_else(|| lookup.by_id.get(&units_str(&upper(partner_id))))
        .cloned();
    let found = found.or_else(|| {
        let extracted = extract_id_from_parentheses(partner_id);
        (!extracted.is_empty())
            .then(|| lookup.by_id.get(&units_str(&extracted)).cloned())
            .flatten()
    });
    found.or_else(|| {
        let low = units_str(&lower(partner_id));
        lookup
            .by_name
            .get(&low)
            .or_else(|| lookup.by_id.get(&low))
            .cloned()
    })
}

// ================================================================= private ports of kept exports

/// `ACCOUNTING_TYPE_RANK` (`accounting-engine.js:12`).
fn fixed_type_rank(type_key: &[u16]) -> Option<f64> {
    for (name, rank) in [
        ("purchase", 0.0),
        ("sales_return", 0.0),
        ("sales", 2.0),
        ("purchase_return", 2.0),
        ("period_close", 3.0),
    ] {
        if jsx::eq_str(type_key, name) {
            return Some(rank);
        }
    }
    None
}

/// `accountingTypeRank` (`accounting-engine.js:18`).
fn type_rank(voucher: &Value) -> f64 {
    let kind = if truthy(voucher) {
        soft(voucher, "type")
    } else {
        voucher.clone()
    };
    if eq_literal(&kind, "inventory_adjust") {
        let items = soft(voucher, "items");
        let items = match &items {
            Value::Array(list) => list.clone(),
            _ => Vec::new(),
        };
        let every_in = items
            .iter()
            .all(|item| truthy(item) && eq_literal(&soft(item, "adjustDir"), "in"));
        return if !items.is_empty() && every_in {
            0.0
        } else {
            1.0
        };
    }
    fixed_type_rank(&s(&kind)).unwrap_or(1.0)
}

/// `compareVouchersForAccounting` (`accounting-engine.js:26`).
/// What `compareVouchersForAccounting` reads off one voucher. It reads the same three values
/// however often it is called, so the sort below works them out once per voucher instead of once
/// per comparison; a stable sort given the same comparator lands on the same order either way,
/// and on a books-sized array that is the difference between thousands and millions of reads.
struct VoucherKey {
    date: Units,
    rank: f64,
    id: Units,
}

fn voucher_key(v: &Value) -> VoucherKey {
    let read = if truthy(v) {
        soft(v, "date")
    } else {
        v.clone()
    };
    let date = if truthy(&read) {
        s(&read)
    } else {
        Units::new()
    };
    // `String(a && a.id !== undefined && a.id !== null ? a.id : "")`: a falsy voucher never
    // reaches `a.id`, and the whole condition is then falsy, so the id is the empty string.
    let id = if truthy(v) {
        let read = soft(v, "id");
        if is_nullish(&read) {
            Units::new()
        } else {
            s(&read)
        }
    } else {
        Units::new()
    };
    VoucherKey {
        date,
        rank: type_rank(v),
        id,
    }
}

/// `compareVouchersForAccounting` (`accounting-engine.js:26`), on those three values.
fn compare_keys(a: &VoucherKey, b: &VoucherKey) -> f64 {
    if a.date < b.date {
        return -1.0;
    }
    if a.date > b.date {
        return 1.0;
    }
    if a.rank != b.rank {
        return a.rank - b.rank;
    }
    if a.id < b.id {
        return -1.0;
    }
    if a.id > b.id {
        return 1.0;
    }
    0.0
}

fn sort_vouchers(items: &mut Vec<Value>) {
    let mut pairs: Vec<(VoucherKey, Value)> =
        items.drain(..).map(|v| (voucher_key(&v), v)).collect();
    js::sort(&mut pairs, |a, b| compare_keys(&a.0, &b.0));
    items.extend(pairs.into_iter().map(|(_, v)| v));
}

/// The same order, for a caller holding the vouchers rather than copies of them.
fn sort_refs(items: &mut Vec<&Value>) {
    let mut pairs: Vec<(VoucherKey, &Value)> =
        items.drain(..).map(|v| (voucher_key(v), v)).collect();
    js::sort(&mut pairs, |a, b| compare_keys(&a.0, &b.0));
    items.extend(pairs.into_iter().map(|(_, v)| v));
}

/// `createProductResolver` (`accounting-engine.js:77`).
struct ProductResolver {
    by_id: StrMap<Value>,
    by_key: StrMap<Value>,
}

fn create_product_resolver(products: &Value) -> Result<ProductResolver, String> {
    let mut out = ProductResolver {
        by_id: StrMap::default(),
        by_key: StrMap::default(),
    };
    let Value::Array(items) = products else {
        return Ok(out);
    };
    for p in items {
        if !truthy(p) {
            continue;
        }
        let raw = get(p, "id")?;
        if is_nullish(&raw) {
            continue;
        }
        let id = s(&raw);
        let key = lower(trim(&id));
        let (id, key) = (units_str(&id), units_str(&key));
        if !out.by_id.has(&id) {
            out.by_id.set(&id, p.clone());
        }
        if !out.by_key.has(&key) {
            out.by_key.set(&key, p.clone());
        }
    }
    Ok(out)
}

impl ProductResolver {
    /// `productOf(productId)`.
    fn product_of(&self, product_id: &Value) -> Option<&Value> {
        if is_nullish(product_id) {
            return None;
        }
        let id = s(product_id);
        self.by_id
            .get(&units_str(&id))
            .or_else(|| self.by_key.get(&units_str(&lower(trim(&id)))))
    }

    /// `lineProductId(productOf, item)` (`accounting-engine.js:93`).
    fn line_product_id(&self, item: &Value) -> Result<Units, String> {
        if !truthy(item) {
            return Ok(Units::new());
        }
        let found = self.product_of(&get(item, "productId")?).cloned();
        match found {
            Some(p) => Ok(s(&get(&p, "id")?)),
            None => Ok(Units::new()),
        }
    }
}

/// `stockDirection` (`accounting-engine.js:130`).
fn stock_direction_of(kind: &Value, item: &Value) -> f64 {
    if eq_literal(kind, "purchase") || eq_literal(kind, "sales_return") {
        return 1.0;
    }
    if eq_literal(kind, "sales") || eq_literal(kind, "purchase_return") {
        return -1.0;
    }
    if eq_literal(kind, "inventory_adjust") {
        return if truthy(item) && eq_literal(&soft(item, "adjustDir"), "in") {
            1.0
        } else {
            -1.0
        };
    }
    0.0
}

/// `stockOpening` (`accounting-engine.js:142`).
fn stock_opening_of(p: &Value, purchase_price: &Value) -> Result<Value, String> {
    let stock = to_fixed_3(or0(&get(p, "initialStock")?));
    let avg_cost = or0(&get(p, "initialCost")?);
    let last = get(p, "lastPurchasePrice")?;
    let fallback = if !is_undefined(purchase_price) {
        purchase_price.clone()
    } else if !is_undefined(&last) {
        last
    } else {
        num(avg_cost)
    };
    let mut out = Map::new();
    js_set(&mut out, "stock", num(stock));
    js_set(&mut out, "avgCost", num(avg_cost));
    js_set(&mut out, "totalValue", num(stock * avg_cost));
    js_set(&mut out, "lastPurchasePrice", fallback);
    Ok(Value::Object(out))
}

/// `lastPurchasePrices` (`accounting-engine.js:150`).
fn last_purchase_prices(
    vouchers: &Value,
    resolver: &ProductResolver,
) -> Result<StrMap<Value>, String> {
    let mut out: StrMap<Value> = StrMap::default();
    let empty: Vec<Value> = Vec::new();
    let all = match vouchers {
        Value::Array(items) => items,
        _ => &empty,
    };
    let mut picked: Vec<&Value> = all
        .iter()
        .filter(|v| {
            truthy(v) && eq_literal(&soft(v, "type"), "purchase") && soft(v, "items").is_array()
        })
        .collect();
    sort_refs(&mut picked);
    for v in picked {
        let Value::Array(items) = get(v, "items")? else {
            continue;
        };
        for item in &items {
            let id = resolver.line_product_id(item)?;
            if !id.is_empty() {
                out.set(&units_str(&id), soft(item, "price"));
            }
        }
    }
    Ok(out)
}

/// `applyStockItem` (`accounting-engine.js:163`), on a balance the caller owns.
fn apply_stock_item_to(b: &mut Value, kind: &Value, item: &Value) -> Result<Value, String> {
    let dir = stock_direction_of(kind, item);
    if dir == 0.0 || dir.is_nan() || !truthy(item) {
        return Ok(Value::Null);
    }
    let set = |b: &mut Value, key: &str, value: Value| {
        if let Value::Object(map) = b {
            js_set(map, key, value);
        }
    };
    let read = |b: &Value, key: &str| -> Result<Value, String> { get(b, key) };

    let qty = or0(&get(item, "qty")?);
    let vat_in_cost = if eq_literal(kind, "purchase") || eq_literal(kind, "purchase_return") {
        or0(&get(item, "vatInCost")?)
    } else {
        0.0
    };
    let unit: Value;
    let value: f64;
    if eq_literal(kind, "purchase") {
        value = or0(&get(item, "amount")?) + vat_in_cost;
        unit = if n_or0(qty) != 0.0 {
            num(round_money2(value / qty))
        } else {
            num(or0(&get(item, "price")?))
        };
        set(b, "lastPurchasePrice", get(item, "price")?);
    } else {
        if eq_literal(kind, "inventory_adjust") {
            let avg = read(b, "avgCost")?;
            let last = read(b, "lastPurchasePrice")?;
            unit = if truthy(&avg) {
                avg
            } else if truthy(&last) {
                last
            } else {
                num(or0(&get(item, "price")?))
            };
        } else {
            let avg = read(b, "avgCost")?;
            let picked = if to_number(&avg) > 0.0 {
                avg
            } else {
                let last = read(b, "lastPurchasePrice")?;
                if truthy(&last) { last } else { num(0.0) }
            };
            set(b, "avgCost", picked.clone());
            unit = picked;
        }
        value = math_round(qty * to_number(&unit));
    }
    let unit_number = to_number(&unit);

    let before = read(b, "stock")?;
    let moved = add_number(&before, dir * qty)?;
    let moved = match jsx::string_units(&moved) {
        Some(_) => return Err(type_error("(intermediate value).toFixed is not a function")),
        None => to_number(&moved),
    };
    set(b, "stock", num(to_fixed_3(moved)));
    let delta = if dir > 0.0 {
        value
    } else {
        -(value + vat_in_cost)
    };
    let total = add_number(&read(b, "totalValue")?, delta)?;
    set(b, "totalValue", total);

    let stock = to_number(&read(b, "stock")?);
    let mut adjust = 0.0;
    if dir > 0.0 && to_number(&before) < 0.0 && stock >= 0.0 {
        set(b, "avgCost", unit.clone());
        let reset = math_round(stock * unit_number);
        adjust = math_round(to_number(&read(b, "totalValue")?) - reset);
        set(b, "totalValue", num(reset));
    } else if stock > 0.0 {
        let total = to_number(&read(b, "totalValue")?);
        set(b, "avgCost", num(round_money2(total / stock)));
    } else if stock == 0.0 {
        adjust = n_or0(math_round(to_number(&read(b, "totalValue")?)));
        set(b, "totalValue", num(0.0));
    } else {
        // `!(b.avgCost > 0)`, which is also true for NaN.
        let avg = to_number(&read(b, "avgCost")?);
        if avg <= 0.0 || avg.is_nan() {
            set(b, "avgCost", unit.clone());
        }
    }

    let mut out = Map::new();
    js_set(&mut out, "unit", unit);
    js_set(&mut out, "value", num(value));
    js_set(&mut out, "adjust", num(adjust));
    Ok(Value::Object(out))
}

/// `sumAccountMovements` (`accounting-engine.js:609`), with `match` as a Rust closure and no
/// `skipVoucher`: `getAccountTurnover` is the only caller the port needs.
fn sum_account_movements(
    st: &Value,
    matches: &dyn Fn(&[u16]) -> bool,
    from: &Value,
    to: &Value,
) -> Result<(f64, f64, f64), String> {
    let (mut before_net, mut debit, mut credit) = (0.0, 0.0, 0.0);
    // Every read here only looks, so it lends: `computeAccountBalance` walks the whole state and
    // copying a voucher's entries per account would copy the state many times over.
    let tt133 = !is_tt99_family(&soft_ref(st, "accountingStandard"));
    let balances = soft_ref(st, "initialBalances");
    let balances = if truthy(&balances) {
        balances
    } else {
        Cow::Owned(Value::Object(Map::new()))
    };
    for key in own_keys(&balances)? {
        let ob = get_ref(&balances, &key)?;
        let mapped = match (tt133, key.as_str()) {
            (true, "244") => "1386".to_string(),
            (true, "344") => "3386".to_string(),
            _ => key.clone(),
        };
        if truthy(&ob) && matches(&units(&mapped)) {
            let sign = if eq_literal(&*get_ref(&ob, "type")?, "credit") {
                -1.0
            } else {
                1.0
            };
            before_net += sign * or0(&*get_ref(&ob, "balance")?);
        }
    }
    let all = soft_ref(st, "vouchers");
    for v in iterable_or_empty_ref(&all, "(st && st.vouchers) || []")? {
        if !truthy(v) || !soft_ref(v, "entries").is_array() {
            continue;
        }
        let date = {
            let read = soft_ref(v, "date");
            if truthy(&read) {
                s(&read)
            } else {
                Units::new()
            }
        };
        if truthy(to) && units_gt(&date, to) {
            continue;
        }
        let before = truthy(from) && units_lt(&date, from);
        let entries = get_ref(v, "entries")?;
        let Value::Array(entries) = &*entries else {
            continue;
        };
        for e in entries {
            if !truthy(e) {
                continue;
            }
            let amount = or0(&*get_ref(e, "amount")?);
            if matches(trim(&nullish_as_empty(&*get_ref(e, "debit")?))) {
                if before {
                    before_net += amount;
                } else {
                    debit += amount;
                }
            }
            if matches(trim(&nullish_as_empty(&*get_ref(e, "credit")?))) {
                if before {
                    before_net -= amount;
                } else {
                    credit += amount;
                }
            }
        }
    }
    Ok((before_net, debit, credit))
}

const PERIOD_CLOSE_GROUPS: [&str; 11] = [
    "521", "511", "515", "711", "632", "635", "641", "642", "811", "821", "911",
];
const PERIOD_CLOSE_ORDER: [&[&str]; 3] = [
    &["511", "515", "711"],
    &["632", "635", "641", "642", "811"],
    &["821"],
];

fn is_period_close_code(code: &str) -> bool {
    PERIOD_CLOSE_GROUPS.iter().any(|g| code.starts_with(g))
}

/// `createCloseLedger` (`accounting-engine.js:661`). `net`, `nets` and `yearStart` are plain JS
/// objects, so `Object.keys` walks index keys first and in ascending order; the sums below depend
/// on that order.
struct CloseLedger {
    net: Map<String, Value>,
    year_start: Map<String, Value>,
    closed_years: HashSet<String>,
    year: Units,
    posted: bool,
}

fn create_close_ledger(st: &Value) -> Result<CloseLedger, String> {
    let mut ledger = CloseLedger {
        net: Map::new(),
        year_start: Map::new(),
        closed_years: HashSet::new(),
        year: Units::new(),
        posted: false,
    };
    let aliased = !is_tt99_family(&soft(st, "accountingStandard"));
    let balances = soft(st, "initialBalances");
    let balances = if truthy(&balances) {
        balances
    } else {
        Value::Object(Map::new())
    };
    for key in own_keys(&balances)? {
        let ob = get(&balances, &key)?;
        if !truthy(&ob) {
            continue;
        }
        let code = match (aliased, key.as_str()) {
            (true, "244") => "1386".to_string(),
            (true, "344") => "3386".to_string(),
            _ => key.clone(),
        };
        let sign = if eq_literal(&get(&ob, "type")?, "credit") {
            -1.0
        } else {
            1.0
        };
        ledger.add(&str_value(&units(&code)), sign * or0(&get(&ob, "balance")?));
    }
    Ok(ledger)
}

impl CloseLedger {
    fn add(&mut self, code: &Value, amount: f64) {
        let code = trim(&nullish_as_empty(code)).to_vec();
        if code.is_empty() {
            return;
        }
        let key = units_str(&code);
        let was = self.net.get(&key).map_or(0.0, |v| n_or0(to_number(v)));
        js_set(&mut self.net, &key, num(was + amount));
    }

    fn enter_year(&mut self, y: &[u16]) {
        if y > self.year.as_slice() {
            let snapshot = if self.posted {
                Value::Object(self.net.clone())
            } else {
                Value::Object(Map::new())
            };
            js_set(&mut self.year_start, &units_str(y), snapshot);
            self.year = y.to_vec();
        }
    }

    fn post(&mut self, v: &Value) -> Result<(), String> {
        if !truthy(v) {
            return Ok(());
        }
        let read = soft(v, "date");
        let date = if truthy(&read) {
            s(&read)
        } else {
            Units::new()
        };
        let year: Units = date.iter().copied().take(4).collect();
        self.enter_year(&year);
        self.posted = true;
        if eq_literal(&soft(v, "type"), "period_close") {
            self.closed_years.insert(units_str(&year));
        }
        let entries = match get(v, "entries")? {
            Value::Array(items) => items,
            _ => Vec::new(),
        };
        for e in &entries {
            if !truthy(e) {
                continue;
            }
            let amount = or0(&get(e, "amount")?);
            let debit = get(e, "debit")?;
            let credit = get(e, "credit")?;
            self.add(&debit, amount);
            self.add(&credit, -amount);
        }
        Ok(())
    }

    fn close(&mut self, from: &Value, to: &Value) -> Result<Value, String> {
        let limit = if truthy(to) { s(to) } else { Units::new() };
        let y: Units = limit.into_iter().take(4).collect();
        self.enter_year(&y);
        let year_key = units_str(&y);
        let prior: Option<Map<String, Value>> =
            if truthy(from) && !self.closed_years.contains(&year_key) {
                Some(match self.year_start.get(&year_key) {
                    Some(Value::Object(map)) => map.clone(),
                    _ => Map::new(),
                })
            } else {
                None
            };
        let sum_of = |map: &Map<String, Value>, test: &dyn Fn(&str) -> bool| {
            round_money2(
                map.iter()
                    .filter(|(c, _)| test(c))
                    .fold(0.0, |sum, (_, v)| sum + to_number(v)),
            )
        };
        let mut entries: Vec<Value> = Vec::new();
        let mut push = |debit: &str, credit: &str, amount: f64, desc: &str| {
            let value = round_money2(amount);
            if value > 0.0 {
                let mut row = Map::new();
                js_set(&mut row, "debit", Value::String(debit.to_string()));
                js_set(&mut row, "credit", Value::String(credit.to_string()));
                js_set(&mut row, "amount", num(value));
                js_set(&mut row, "desc", Value::String(desc.to_string()));
                entries.push(Value::Object(row));
            }
        };

        let prior4212 = prior
            .as_ref()
            .map_or(0.0, |p| sum_of(p, &|c| c.starts_with("4212")));
        if prior4212 < 0.0 {
            push(
                "4212",
                "4211",
                -prior4212,
                "Kết chuyển lợi nhuận sau thuế năm trước sang TK 4211",
            );
        } else if prior4212 > 0.0 {
            push(
                "4211",
                "4212",
                prior4212,
                "Kết chuyển lỗ năm trước sang TK 4211",
            );
        }

        let vat_in = sum_of(&self.net, &|c| c.starts_with("1331"));
        let vat_out = -sum_of(&self.net, &|c| c.starts_with("3331"));
        if vat_in > 0.0 && vat_out > 0.0 {
            push(
                "3331",
                "1331",
                math_min(vat_in, vat_out),
                "Khấu trừ thuế GTGT đầu vào với đầu ra",
            );
        }

        let mut nets: Map<String, Value> = Map::new();
        for (c, v) in &self.net {
            if is_period_close_code(c) {
                js_set(&mut nets, c, num(round_money2(to_number(v))));
            }
        }
        let mut discounts: Vec<String> = nets
            .keys()
            .filter(|c| c.starts_with("521"))
            .cloned()
            .collect();
        discounts.sort_by_key(|c| units(c));
        for c in discounts {
            let value = to_number(&nets[&c]);
            if value > 0.0 {
                push("511", &c, value, "Kết chuyển các khoản giảm trừ doanh thu");
            } else {
                push(&c, "511", -value, "Kết chuyển các khoản giảm trừ doanh thu");
            }
            let was = nets.get("511").map_or(0.0, |v| n_or0(to_number(v)));
            js_set(&mut nets, "511", num(round_money2(was + value)));
            jsx::js_delete(&mut nets, &c);
        }

        let mut result = 0.0;
        for (c, v) in &nets {
            if c.starts_with("911") {
                result -= to_number(v);
            }
        }
        for group in PERIOD_CLOSE_ORDER {
            let mut codes: Vec<String> = nets
                .keys()
                .filter(|c| group.iter().any(|g| c.starts_with(g)))
                .cloned()
                .collect();
            codes.sort_by_key(|c| units(c));
            for c in codes {
                let value = to_number(&nets[&c]);
                let desc = format!("Kết chuyển TK {c} sang TK 911");
                if value < 0.0 {
                    push(&c, "911", -value, &desc);
                } else if value > 0.0 {
                    push("911", &c, value, &desc);
                }
                result -= value;
            }
        }

        let prior_result = prior
            .as_ref()
            .map_or(0.0, |p| -sum_of(p, &|c| is_period_close_code(c)));
        result = round_money2(result - prior_result);
        if prior_result > 0.0 {
            push(
                "911",
                "4211",
                prior_result,
                "Kết chuyển lãi sau thuế năm trước",
            );
        } else if prior_result < 0.0 {
            push("4211", "911", -prior_result, "Kết chuyển lỗ năm trước");
        }
        if result > 0.0 {
            push("911", "4212", result, "Kết chuyển lãi sau thuế");
        } else if result < 0.0 {
            push("4212", "911", -result, "Kết chuyển lỗ");
        }
        Ok(Value::Array(entries))
    }
}

/// `createStateVoucherPartnerResolver(st)` (`accounting-engine.js:114`), without the module-level
/// cache: the cache is keyed on the identity of `st.partners`, which only two calls can share when
/// both arrays are `undefined` or both `null`, and the resolver gives the same answer either way.
struct VoucherPartnerResolver {
    ids: HashSet<String>,
    id_by_upper: StrMap<String>,
    name_count: HashMap<String, u32>,
    lookup: PartnerLookup,
    has_state: bool,
}

fn create_state_voucher_partner_resolver(st: &Value) -> Result<VoucherPartnerResolver, String> {
    let partners = soft_ref(st, "partners");
    let mut out = VoucherPartnerResolver {
        ids: HashSet::new(),
        id_by_upper: StrMap::default(),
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
            if !out.id_by_upper.has(&up) {
                out.id_by_upper.set(&up, units_str(&key));
            }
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
        if let Some(hit) = self.id_by_upper.get(&units_str(&upper(&trimmed)))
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
// ================================================================= more copied ports

/// `getOpeningBalanceForAccount` (`accounting-engine.js:509`).
fn opening_balance_for(
    initial_balances: &Value,
    code: &Value,
    standard: &Value,
) -> Result<Value, String> {
    let all = if truthy(initial_balances) {
        initial_balances.clone()
    } else {
        Value::Object(Map::new())
    };
    let key = units_str(&s(code));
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
        js_set(&mut out, "type", Value::String("debit".into()));
        js_set(&mut out, "balance", num(0.0));
        return Ok(Value::Object(out));
    }
    let signed = |ob: &Value| -> Result<f64, String> {
        if !truthy(ob) {
            return Ok(0.0);
        }
        let sign = if eq_literal(&get(ob, "type")?, "credit") {
            -1.0
        } else {
            1.0
        };
        Ok(sign * or0(&get(ob, "balance")?))
    };
    let leading = if truthy(&primary) { &primary } else { &alias };
    let credit = eq_literal(&get(leading, "type")?, "credit");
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
        Value::String(if credit { "credit" } else { "debit" }.into()),
    );
    js_set(&mut out, "balance", num(if credit { -net } else { net }));
    Ok(Value::Object(out))
}

/// `vatRateKey` (`accounting-engine.js:581`).
fn vat_rate_key_of(rate: &Value) -> Units {
    let text = upper(trim(&nullish_as_empty(rate)));
    if text == units("KCT") || text == units("KKKNT") {
        return text;
    }
    units(&js::number_to_string(n_or0(to_number(&str_value(&text)))))
}
/// `computeVatBreakdown` (`accounting-engine.js:587`).
fn vat_breakdown_of(items: &Value, default_rate: &Value) -> Result<Value, String> {
    let mut breakdown: Map<String, Value> = Map::new();
    let mut subtotal = 0.0;
    let mut tax = 0.0;
    for item in iterable_or_empty(items, "(items || []).forEach")? {
        if !truthy(&item) {
            continue;
        }
        let own_rate = get(&item, "vatRate")?;
        let own = !is_nullish(&own_rate) && !eq_literal(&own_rate, "");
        let key = units_str(&vat_rate_key_of(if own { &own_rate } else { default_rate }));
        let amount = or0(&get(&item, "amount")?);
        let base = match breakdown.get(&key) {
            Some(row) => to_number(&get(row, "base")?) + amount,
            None => amount,
        };
        let mut row = match breakdown.get(&key) {
            Some(Value::Object(existing)) => existing.clone(),
            _ => {
                let mut fresh = Map::new();
                js_set(&mut fresh, "base", num(0.0));
                js_set(&mut fresh, "tax", num(0.0));
                fresh
            }
        };
        js_set(&mut row, "base", num(base));
        js_set(&mut breakdown, &key, Value::Object(row));
        subtotal += amount;
    }
    let keys: Vec<String> = breakdown.keys().cloned().collect();
    for key in keys {
        let Some(Value::Object(row)) = breakdown.get(&key) else {
            continue;
        };
        let mut row = row.clone();
        let base = to_number(row.get("base").unwrap_or(&Value::Null));
        let rate = n_or0(to_number(&Value::String(key.clone())));
        let value = math_round(base * (rate / 100.0));
        js_set(&mut row, "tax", num(value));
        js_set(&mut breakdown, &key, Value::Object(row));
        tax += value;
    }
    let mut out = Map::new();
    js_set(&mut out, "breakdown", Value::Object(breakdown));
    js_set(&mut out, "subtotal", num(subtotal));
    js_set(&mut out, "tax", num(tax));
    Ok(Value::Object(out))
}

// ================================================================= copied from `chart-of-accounts.js`

const TT99_ACCOUNT_LINES: &str = r#"
111|Tiền mặt|D
1111*|Tiền Việt Nam|D
112|Tiền gửi không kỳ hạn|D
1121*|Tiền Việt Nam|D
113|Tiền đang chuyển|D
121|Chứng khoán kinh doanh|D
128|Đầu tư nắm giữ đến ngày đáo hạn|D
1281|Tiền gửi có kỳ hạn|D
1282|Trái phiếu|D
1283|Cho vay|D
1288|Các khoản đầu tư khác nắm giữ đến ngày đáo hạn|D
131|Phải thu của khách hàng|B
133|Thuế GTGT được khấu trừ|D
1331|Thuế GTGT được khấu trừ của hàng hóa, dịch vụ|D
1332|Thuế GTGT được khấu trừ của TSCĐ|D
136|Phải thu nội bộ|D
1361|Vốn kinh doanh ở đơn vị trực thuộc|D
1362|Phải thu nội bộ về chênh lệch tỷ giá|D
1363|Phải thu nội bộ về chi phí đi vay đủ điều kiện được vốn hoá|D
1368|Phải thu nội bộ khác|D
138|Phải thu khác|B
1381|Tài sản thiếu chờ xử lý|D
1383|Thuế TTĐB của hàng nhập khẩu|D
1388|Phải thu khác|B
141|Tạm ứng|D
151|Hàng mua đang đi đường|D
152|Nguyên liệu, vật liệu|D
153|Công cụ, dụng cụ|D
154|Chi phí sản xuất, kinh doanh dở dang|D
155|Sản phẩm|D
156|Hàng hóa|D
1561*|Giá mua hàng hóa|D
1562*|Chi phí thu mua hàng hóa|D
157|Hàng gửi đi bán|D
158|Nguyên liệu, vật tư tại kho bảo thuế|D
171|Giao dịch mua, bán lại trái phiếu chính phủ|D
211|Tài sản cố định hữu hình|D
212|Tài sản cố định thuê tài chính|D
213|Tài sản cố định vô hình|D
214|Hao mòn tài sản cố định|C
2141|Hao mòn TSCĐ hữu hình|C
2142|Hao mòn TSCĐ thuê tài chính|C
2143|Hao mòn TSCĐ vô hình|C
2147|Hao mòn BĐSĐT|C
215|Tài sản sinh học|D
2151|Súc vật nuôi cho sản phẩm định kỳ|D
21511|Súc vật nuôi cho sản phẩm định kỳ chưa đạt đến giai đoạn trưởng thành|D
21512|Súc vật nuôi cho sản phẩm định kỳ đạt đến giai đoạn trưởng thành|B
215121|Nguyên giá|D
215122|Giá trị khấu hao lũy kế|C
2152|Súc vật nuôi lấy sản phẩm một lần|D
2153|Cây trồng theo mùa vụ hoặc lấy sản phẩm một lần|D
217|Bất động sản đầu tư|D
221|Đầu tư vào công ty con|D
222|Đầu tư vào công ty liên doanh, liên kết|D
228|Đầu tư khác|D
2281|Đầu tư góp vốn vào đơn vị khác|D
2288|Đầu tư khác|D
229|Dự phòng tổn thất tài sản|C
2291|Dự phòng giảm giá chứng khoán kinh doanh|C
2292|Dự phòng tổn thất đầu tư vào đơn vị khác|C
2293|Dự phòng phải thu khó đòi|C
2294|Dự phòng giảm giá hàng tồn kho|C
2295|Dự phòng tổn thất tài sản sinh học|C
241|Xây dựng cơ bản dở dang|D
2411|Mua sắm TSCĐ|D
2412|Xây dựng cơ bản|D
2413|Sửa chữa, bảo dưỡng định kỳ TSCĐ|D
2414|Nâng cấp, cải tạo TSCĐ|D
242|Chi phí chờ phân bổ|D
243|Tài sản thuế thu nhập hoãn lại|D
244|Ký quỹ, ký cược|D
331|Phải trả cho người bán|B
332|Phải trả cổ tức, lợi nhuận|C
333|Thuế và các khoản phải nộp Nhà nước|B
3331|Thuế giá trị gia tăng phải nộp|C
33311|Thuế GTGT đầu ra|C
33312|Thuế GTGT hàng nhập khẩu|C
3332|Thuế tiêu thụ đặc biệt|C
3333|Thuế xuất, nhập khẩu|C
3334|Thuế thu nhập doanh nghiệp|B
3335|Thuế thu nhập cá nhân|C
3336|Thuế tài nguyên|C
3337|Thuế nhà đất, tiền thuê đất|C
3338|Thuế bảo vệ môi trường và các loại thuế khác|C
33381|Thuế bảo vệ môi trường|C
33382|Các loại thuế khác|C
3339|Phí, lệ phí và các khoản phải nộp khác|C
334|Phải trả người lao động|B
335|Chi phí phải trả|C
336|Phải trả nội bộ|C
3361|Phải trả nội bộ về vốn kinh doanh|C
3362|Phải trả nội bộ về chênh lệch tỷ giá|C
3363|Phải trả nội bộ về chi phí đi vay đủ điều kiện được vốn hóa|C
3368|Phải trả nội bộ khác|C
337|Thanh toán theo tiến độ hợp đồng xây dựng|B
338|Phải trả, phải nộp khác|B
3381|Tài sản thừa chờ giải quyết|C
3382|Kinh phí công đoàn|C
3383|Bảo hiểm xã hội|C
3384|Bảo hiểm y tế|C
3386|Bảo hiểm thất nghiệp|C
3387|Doanh thu chờ phân bổ|C
3388|Phải trả, phải nộp khác|B
341|Vay và nợ thuê tài chính|C
3411|Các khoản đi vay|C
3412|Nợ thuê tài chính|C
343|Trái phiếu phát hành|C
3431|Trái phiếu thường|C
3432|Trái phiếu chuyển đổi|C
344|Nhận ký quỹ, ký cược|C
347|Thuế thu nhập hoãn lại phải trả|C
352|Dự phòng phải trả|C
3521|Dự phòng bảo hành sản phẩm, hàng hóa|C
3522|Dự phòng bảo hành công trình xây dựng|C
3523|Dự phòng tái cơ cấu doanh nghiệp|C
3525|Dự phòng phải trả khác|C
353|Quỹ khen thưởng, phúc lợi|C
3531|Quỹ khen thưởng|C
3532|Quỹ phúc lợi|C
3533|Quỹ phúc lợi đã hình thành TSCĐ|C
3534|Quỹ thưởng ban quản lý điều hành công ty|C
356|Quỹ phát triển khoa học và công nghệ|C
3561|Quỹ phát triển khoa học và công nghệ|C
3562|Quỹ phát triển khoa học và công nghệ đã hình thành tài sản|C
357|Quỹ bình ổn giá|C
411|Vốn đầu tư của chủ sở hữu|C
4111|Vốn góp của chủ sở hữu|C
41111|Cổ phiếu phổ thông có quyền biểu quyết|C
41112|Cổ phiếu ưu đãi|C
4112|Thặng dư vốn|B
4113|Quyền chọn chuyển đổi trái phiếu|C
4118|Vốn khác|C
412|Chênh lệch đánh giá lại tài sản|B
413|Chênh lệch tỷ giá hối đoái|B
414|Quỹ đầu tư phát triển|C
418|Các quỹ khác thuộc vốn chủ sở hữu|C
419|Cổ phiếu mua lại của chính mình|D
421|Lợi nhuận sau thuế chưa phân phối|B
4211|Lợi nhuận sau thuế chưa phân phối lũy kế đến cuối năm trước|B
4212|Lợi nhuận sau thuế chưa phân phối năm nay|B
511|Doanh thu bán hàng và cung cấp dịch vụ|C
5111*|Doanh thu bán hàng hóa|C
515|Doanh thu hoạt động tài chính|C
521|Các khoản giảm trừ doanh thu|D
5211*|Chiết khấu thương mại|D
5212*|Hàng bán bị trả lại|D
5213*|Giảm giá hàng bán|D
621|Chi phí nguyên liệu, vật liệu trực tiếp|D
622|Chi phí nhân công trực tiếp|D
623|Chi phí sử dụng máy thi công|D
6231|Chi phí nhân công|D
6232|Chi phí vật liệu|D
6233|Chi phí dụng cụ sản xuất|D
6234|Chi phí khấu hao máy thi công|D
6237|Chi phí dịch vụ mua ngoài|D
6238|Chi phí bằng tiền khác|D
627|Chi phí sản xuất chung|D
6271|Chi phí nhân viên phân xưởng|D
6272|Chi phí vật liệu|D
6273|Chi phí dụng cụ sản xuất|D
6274|Chi phí khấu hao TSCĐ|D
6275|Thuế, phí, lệ phí|D
6277|Chi phí dịch vụ mua ngoài|D
6278|Chi phí bằng tiền khác|D
632|Giá vốn hàng bán|D
635|Chi phí tài chính|D
641|Chi phí bán hàng|D
6411|Chi phí nhân viên|D
6412|Chi phí vật liệu, bao bì|D
6413|Chi phí dụng cụ, đồ dùng|D
6414|Chi phí khấu hao TSCĐ|D
6415|Thuế, phí, lệ phí|D
6417|Chi phí dịch vụ mua ngoài|D
6418|Chi phí bằng tiền khác|D
642|Chi phí quản lý doanh nghiệp|D
6421|Chi phí nhân viên quản lý|D
6422|Chi phí vật liệu quản lý|D
6423|Chi phí đồ dùng văn phòng|D
6424|Chi phí khấu hao TSCĐ|D
6425|Thuế, phí và lệ phí|D
6426|Chi phí dự phòng|D
6427|Chi phí dịch vụ mua ngoài|D
6428|Chi phí bằng tiền khác|D
711|Thu nhập khác|C
811|Chi phí khác|D
821|Chi phí thuế thu nhập doanh nghiệp|D
8211|Chi phí thuế TNDN hiện hành|D
82111|Chi phí thuế TNDN hiện hành theo quy định của Luật thuế TNDN|D
82112!|Chi phí thuế TNDN bổ sung theo quy định về thuế tối thiểu toàn cầu|D
8212|Chi phí thuế TNDN hoãn lại|D
911|Xác định kết quả kinh doanh|B
"#;

const TT133_ACCOUNT_LINES: &str = r#"
111|Tiền mặt|D
1111|Tiền Việt Nam|D
1112|Ngoại tệ|D
112|Tiền gửi Ngân hàng|D
1121|Tiền Việt Nam|D
1122|Ngoại tệ|D
121|Chứng khoán kinh doanh|D
128|Đầu tư nắm giữ đến ngày đáo hạn|D
1281|Tiền gửi có kỳ hạn|D
1288|Các khoản đầu tư khác nắm giữ đến ngày đáo hạn|D
131|Phải thu của khách hàng|B
133|Thuế GTGT được khấu trừ|D
1331|Thuế GTGT được khấu trừ của hàng hóa, dịch vụ|D
1332|Thuế GTGT được khấu trừ của TSCĐ|D
136|Phải thu nội bộ|D
1361|Vốn kinh doanh ở đơn vị trực thuộc|D
1368|Phải thu nội bộ khác|D
138|Phải thu khác|B
1381|Tài sản thiếu chờ xử lý|D
1386|Cầm cố, thế chấp, ký quỹ, ký cược|D
1388|Phải thu khác|B
141|Tạm ứng|D
151|Hàng mua đang đi đường|D
152|Nguyên liệu, vật liệu|D
153|Công cụ, dụng cụ|D
154|Chi phí sản xuất, kinh doanh dở dang|D
155|Thành phẩm|D
156|Hàng hóa|D
157|Hàng gửi đi bán|D
211|Tài sản cố định|D
2111|TSCĐ hữu hình|D
2112|TSCĐ thuê tài chính|D
2113|TSCĐ vô hình|D
214|Hao mòn tài sản cố định|C
2141|Hao mòn TSCĐ hữu hình|C
2142|Hao mòn TSCĐ thuê tài chính|C
2143|Hao mòn TSCĐ vô hình|C
2147|Hao mòn bất động sản đầu tư|C
217|Bất động sản đầu tư|D
228|Đầu tư góp vốn vào đơn vị khác|D
2281|Đầu tư vào công ty liên doanh, liên kết|D
2288|Đầu tư khác|D
229|Dự phòng tổn thất tài sản|C
2291|Dự phòng giảm giá chứng khoán kinh doanh|C
2292|Dự phòng tổn thất đầu tư vào đơn vị khác|C
2293|Dự phòng phải thu khó đòi|C
2294|Dự phòng giảm giá hàng tồn kho|C
241|Xây dựng cơ bản dở dang|D
2411|Mua sắm TSCĐ|D
2412|Xây dựng cơ bản|D
2413|Sửa chữa lớn TSCĐ|D
242|Chi phí trả trước|D
331|Phải trả cho người bán|B
333|Thuế và các khoản phải nộp Nhà nước|B
3331|Thuế giá trị gia tăng phải nộp|C
33311|Thuế GTGT đầu ra|C
33312|Thuế GTGT hàng nhập khẩu|C
3332|Thuế tiêu thụ đặc biệt|C
3333|Thuế xuất, nhập khẩu|C
3334|Thuế thu nhập doanh nghiệp|B
3335|Thuế thu nhập cá nhân|C
3336|Thuế tài nguyên|C
3337|Thuế nhà đất, tiền thuê đất|C
3338|Thuế bảo vệ môi trường và các loại thuế khác|C
3339|Phí, lệ phí và các khoản phải nộp khác|C
334|Phải trả người lao động|B
335|Chi phí phải trả|C
336|Phải trả nội bộ|C
3361|Phải trả nội bộ về vốn kinh doanh|C
3368|Phải trả nội bộ khác|C
338|Phải trả, phải nộp khác|B
3381|Tài sản thừa chờ giải quyết|C
3382|Kinh phí công đoàn|C
3383|Bảo hiểm xã hội|C
3384|Bảo hiểm y tế|C
3385|Bảo hiểm thất nghiệp|C
3386|Nhận ký quỹ, ký cược|C
3387|Doanh thu chưa thực hiện|C
3388|Phải trả, phải nộp khác|B
341|Vay và nợ thuê tài chính|C
3411|Các khoản đi vay|C
3412|Nợ thuê tài chính|C
352|Dự phòng phải trả|C
3521|Dự phòng bảo hành sản phẩm hàng hóa|C
3522|Dự phòng bảo hành công trình xây dựng|C
3524|Dự phòng phải trả khác|C
353|Quỹ khen thưởng, phúc lợi|C
3531|Quỹ khen thưởng|C
3532|Quỹ phúc lợi|C
3533|Quỹ phúc lợi đã hình thành TSCĐ|C
3534|Quỹ thưởng ban quản lý điều hành công ty|C
356|Quỹ phát triển khoa học và công nghệ|C
3561|Quỹ phát triển khoa học và công nghệ|C
3562|Quỹ phát triển khoa học và công nghệ đã hình thành TSCĐ|C
411|Vốn đầu tư của chủ sở hữu|C
4111|Vốn góp của chủ sở hữu|C
4112|Thặng dư vốn cổ phần|B
4118|Vốn khác|C
413|Chênh lệch tỷ giá hối đoái|B
418|Các quỹ thuộc vốn chủ sở hữu|C
419|Cổ phiếu quỹ|D
421|Lợi nhuận sau thuế chưa phân phối|B
4211|Lợi nhuận sau thuế chưa phân phối năm trước|B
4212|Lợi nhuận sau thuế chưa phân phối năm nay|B
511|Doanh thu bán hàng và cung cấp dịch vụ|C
5111|Doanh thu bán hàng hóa|C
5112|Doanh thu bán thành phẩm|C
5113|Doanh thu cung cấp dịch vụ|C
5118|Doanh thu khác|C
515|Doanh thu hoạt động tài chính|C
611|Mua hàng|D
631|Giá thành sản xuất|D
632|Giá vốn hàng bán|D
635|Chi phí tài chính|D
642|Chi phí quản lý kinh doanh|D
6421|Chi phí bán hàng|D
6422|Chi phí quản lý doanh nghiệp|D
711|Thu nhập khác|C
811|Chi phí khác|D
821|Chi phí thuế thu nhập doanh nghiệp|D
911|Xác định kết quả kinh doanh|B
"#;

/// One chart: where each code sits, and per row `(code, parent, optional)` in source order.
struct Chart {
    index: HashMap<String, usize>,
    rows: Vec<(String, Option<String>, bool)>,
}

/// `parseChartLines` (`chart-of-accounts.js:341`), keeping only what `isValidAccount` reads.
fn parse_chart_lines(text: &str) -> Chart {
    let raw: Vec<String> = text.trim().split('\n').map(str::to_string).collect();
    let codes: Vec<String> = raw
        .iter()
        .map(|line| line.split('|').next().unwrap_or("").replace(['*', '!'], ""))
        .collect();
    let mut chart = Chart {
        index: HashMap::new(),
        rows: Vec::new(),
    };
    for (line, code) in raw.iter().zip(&codes) {
        let mut parent = None;
        for len in (3..code.len()).rev() {
            if codes.iter().any(|c| c == &code[..len]) {
                parent = Some(code[..len].to_string());
                break;
            }
        }
        let optional = line.split('|').next().unwrap_or("").contains('*');
        chart.index.insert(code.clone(), chart.rows.len());
        chart.rows.push((code.clone(), parent, optional));
    }
    chart
}

fn charts() -> &'static (Chart, Chart) {
    static CHARTS: std::sync::OnceLock<(Chart, Chart)> = std::sync::OnceLock::new();
    CHARTS.get_or_init(|| {
        (
            parse_chart_lines(TT99_ACCOUNT_LINES),
            parse_chart_lines(TT133_ACCOUNT_LINES),
        )
    })
}

fn chart_for(std: &Value) -> &'static Chart {
    if is_tt133(std) {
        &charts().1
    } else {
        &charts().0
    }
}

/// `isValidAccount` (`chart-of-accounts.js:384`).
fn valid_account(code: &Value, std: &Value) -> bool {
    let raw = units_str(trim(&nullish_as_empty(code)));
    if raw.len() < 3 || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let chart = chart_for(std);
    if chart.index.contains_key(&raw) {
        return true;
    }
    for len in (3..raw.len()).rev() {
        let Some(&i) = chart.index.get(&raw[..len]) else {
            continue;
        };
        let ancestor = &chart.rows[i].0;
        let has_required_child = chart
            .rows
            .iter()
            .any(|row| row.1.as_deref() == Some(ancestor.as_str()) && !row.2);
        return !has_required_child;
    }
    false
}

// ================================================================= copied from `utils-core.js`

fn is_ascii_digit(c: u16) -> bool {
    (u16::from(b'0')..=u16::from(b'9')).contains(&c)
}

fn index_of_unit(haystack: &[u16], needle: u16) -> Option<usize> {
    haystack.iter().position(|&c| c == needle)
}

fn count_of_unit(haystack: &[u16], needle: u16) -> usize {
    haystack.iter().filter(|&&c| c == needle).count()
}

fn without_unit(u: &[u16], drop: u16) -> Units {
    u.iter().copied().filter(|&c| c != drop).collect()
}

/// `str.replace(ch, with)`: the first occurrence only.
fn replace_first_unit(u: &[u16], from: u16, to: u16) -> Units {
    let mut out = u.to_vec();
    if let Some(i) = index_of_unit(u, from) {
        out[i] = to;
    }
    out
}

/// The longest prefix `parseFloat` reads, `None` when there is no number at all.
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

/// `parseFloat(text)`.
fn parse_float(u: &[u16]) -> f64 {
    let start = u.iter().position(|&c| !is_space(c)).unwrap_or(u.len());
    let t = &u[start..];
    let (sign, rest) = match t.first().copied() {
        Some(c) if c == u16::from(b'-') => (-1.0, &t[1..]),
        Some(c) if c == u16::from(b'+') => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    if rest.starts_with(units("Infinity").as_slice()) {
        return sign * f64::INFINITY;
    }
    decimal_prefix(t).map_or(f64::NAN, |len| {
        String::from_utf16_lossy(&t[..len])
            .parse()
            .unwrap_or(f64::NAN)
    })
}

/// `safeParseFloat` (`utils-core.js:7`).
fn safe_parse_float(val: &Value) -> f64 {
    if is_nullish(val) || eq_literal(val, "") {
        return 0.0;
    }
    if let Some(n) = js::as_number(val) {
        return n;
    }
    let text = trim(&s(val)).to_vec();
    if text.is_empty() {
        return 0.0;
    }
    let comma = u16::from(b',');
    let dot = u16::from(b'.');
    let has_comma = index_of_unit(&text, comma).is_some();
    let has_dot = index_of_unit(&text, dot).is_some();
    let cleaned = if has_comma && has_dot {
        if index_of_unit(&text, comma) > index_of_unit(&text, dot) {
            replace_first_unit(&without_unit(&text, dot), comma, dot)
        } else {
            without_unit(&text, comma)
        }
    } else if has_comma {
        if count_of_unit(&text, comma) > 1 {
            without_unit(&text, comma)
        } else {
            let after = text[index_of_unit(&text, comma).unwrap_or(0) + 1..]
                .iter()
                .filter(|&&c| is_ascii_digit(c))
                .count();
            if after == 3 {
                without_unit(&text, comma)
            } else {
                replace_first_unit(&text, comma, dot)
            }
        }
    } else if has_dot && count_of_unit(&text, dot) > 1 {
        without_unit(&text, dot)
    } else {
        text
    };
    let parsed = parse_float(&cleaned);
    if parsed.is_nan() { 0.0 } else { parsed }
}

// ================================================================= copied from `payroll-calc.js`

/// `buildPayrollEntries` (`payroll-calc.js:84`). `sums` is a plain object whose keys all hold a
/// `|`, so none is an array index and `Object.values` walks them as inserted.
fn build_payroll_entries(payroll: &Value, std: &Value) -> Result<Value, String> {
    let tt99 = is_tt99_family(std);
    let bhtn = if tt99 { "3386" } else { "3385" };
    let mut sums: Vec<(String, Value)> = Vec::new();
    let mut add = |debit: &str, credit: &str, amount: &Value, desc: &str| {
        let key = format!("{debit}|{credit}");
        let slot = match sums.iter().position(|(k, _)| *k == key) {
            Some(i) => i,
            None => {
                let mut row = Map::new();
                js_set(&mut row, "debit", Value::String(debit.to_string()));
                js_set(&mut row, "credit", Value::String(credit.to_string()));
                js_set(&mut row, "amount", num(0.0));
                js_set(&mut row, "desc", Value::String(desc.to_string()));
                sums.push((key, Value::Object(row)));
                sums.len() - 1
            }
        };
        let was = to_number(&soft(&sums[slot].1, "amount"));
        if let Value::Object(row) = &mut sums[slot].1 {
            js_set(row, "amount", num(was + or0(amount)));
        }
    };
    let lines = get_if_truthy(payroll, "lines")?;
    for l in iterable_or_empty(&lines, "((payroll && payroll.lines) || []).forEach")? {
        let exp = if tt99 && eq_literal(&get(&l, "dept")?, "sales") {
            "641"
        } else {
            "642"
        };
        let ins = get(&l, "ins")?;
        let er = get_if_truthy(&ins, "employer")?;
        let er = if truthy(&er) {
            er
        } else {
            Value::Object(Map::new())
        };
        let ee = get_if_truthy(&ins, "employee")?;
        let ee = if truthy(&ee) {
            ee
        } else {
            Value::Object(Map::new())
        };
        add(exp, "334", &get(&l, "gross")?, "Tiền lương phải trả");
        add(exp, "3383", &get(&er, "bhxh")?, "BHXH doanh nghiệp đóng");
        add(exp, "3384", &get(&er, "bhyt")?, "BHYT doanh nghiệp đóng");
        add(exp, bhtn, &get(&er, "bhtn")?, "BHTN doanh nghiệp đóng");
        add(exp, "3382", &get(&er, "kpcd")?, "Kinh phí công đoàn");
        add(
            "334",
            "3383",
            &get(&ee, "bhxh")?,
            "BHXH trừ lương người lao động",
        );
        add(
            "334",
            "3384",
            &get(&ee, "bhyt")?,
            "BHYT trừ lương người lao động",
        );
        add(
            "334",
            bhtn,
            &get(&ee, "bhtn")?,
            "BHTN trừ lương người lao động",
        );
        add("334", "3335", &get(&l, "pit")?, "Thuế TNCN khấu trừ");
    }
    let kept: Vec<Value> = sums
        .into_iter()
        .map(|(_, row)| row)
        .filter(|row| to_number(&soft(row, "amount")) > 0.0)
        .collect();
    Ok(Value::Array(kept))
}

// ================================================================= accounting-recalc.js

/// `NEW_VAT_RULES_FROM` (`accounting-recalc.js:39`).
const NEW_VAT_RULES_FROM: &str = "2026-01-01";
/// `NEGATIVE_STOCK_DESC` (`accounting-recalc.js:77`).
const NEGATIVE_STOCK_DESC: &str = "Điều chỉnh giá vốn xuất kho âm";

/// `x.method(...)` where only an array has `method`.
fn method_array(v: &Value, expr: &str, method: &str) -> Result<Vec<Value>, String> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ if is_nullish(v) => Err(jsx::read_of(v, method)),
        _ => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// `method_array` for a walk that only reads the elements.
fn method_array_ref<'a>(v: &'a Value, expr: &str, method: &str) -> Result<&'a [Value], String> {
    match v {
        Value::Array(items) => Ok(items),
        _ if is_nullish(v) => Err(jsx::read_of(v, method)),
        _ => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// `x || 0`.
fn or_zero(v: &Value) -> Value {
    if truthy(v) { v.clone() } else { num(0.0) }
}

/// `left + right`, the JS operator: a string on either side concatenates.
fn js_add(left: &Value, right: &Value) -> Result<Value, String> {
    if bigint_marker(left).is_some() || bigint_marker(right).is_some() {
        return Err(type_error(
            "Cannot mix BigInt and other types, use explicit conversions",
        ));
    }
    // `ToPrimitive` with no hint: a plain object or array answers with its string form.
    let concatenates = |v: &Value| match v {
        Value::String(_) | Value::Array(_) => true,
        Value::Object(_) => !(is_undefined(v) || num_marker(v).is_some()),
        _ => false,
    };
    if concatenates(left) || concatenates(right) {
        let mut out = s(left);
        out.extend(s(right));
        return Ok(str_value(&out));
    }
    Ok(num(to_number(left) + to_number(right)))
}

/// `left >= right` with a number on the right, so never a string comparison.
fn ge_number(left: &Value, right: f64) -> bool {
    less_than(left, &num(right)) == Some(false)
}

/// `left > 0`.
fn gt_zero(left: &Value) -> bool {
    less_than(&num(0.0), left) == Some(true)
}

/// `Number(x.toFixed(3))`, which throws where `x` came out of `+` as a string. V8 names the
/// source text of the call's target, so the caller passes it in.
fn number_to_fixed_3(x: &Value, expr: &str) -> Result<f64, String> {
    if matches!(x, Value::Number(_)) || num_marker(x).is_some() {
        return Ok(to_fixed_3(to_number(x)));
    }
    Err(type_error(&format!("{expr}.toFixed is not a function")))
}

/// `o[key] = value` in sloppy mode: a primitive takes the write and drops it.
fn set_prop(target: &mut Value, key: &str, value: Value) {
    if let Value::Object(map) = target {
        js_set(map, key, value);
    }
}

/// `delete o[key]`.
fn del_prop(target: &mut Value, key: &str) {
    if let Value::Object(map) = target {
        jsx::js_delete(map, key);
    }
}

/// `{ ...source, [key]: value }`.
fn spread_with(source: &Value, key: &str, value: Value) -> Result<Value, String> {
    let mut row = Map::new();
    for k in own_keys(source)? {
        js_set(&mut row, &k, get(source, &k)?);
    }
    js_set(&mut row, key, value);
    Ok(Value::Object(row))
}

/// `` `${a}${b}` `` built from the first truthy of `description`, `notes` and `id`.
fn voucher_label(v: &Value) -> Result<Units, String> {
    for key in ["description", "notes", "id"] {
        let found = get(v, key)?;
        if truthy(&found) {
            return Ok(s(&found));
        }
    }
    Ok(Units::new())
}

fn prefixed(prefix: &str, tail: &[u16]) -> Value {
    let mut out = units(prefix);
    out.extend_from_slice(tail);
    str_value(&out)
}

/// `/vãng lai/i`, pattern `V Ã N G ' ' L A I` after `Canonicalize`.
const VANG_LAI: [u16; 8] = [0x56, 0xC3, 0x4E, 0x47, 0x20, 0x4C, 0x41, 0x49];

/// `Canonicalize` for a regex without the `u` flag: `toUpperCase` on the single code unit, left
/// alone when the result is not one unit or turns a non-ASCII unit into an ASCII one. The Latin-1
/// letters that matter here all uppercase by subtracting 32; `ß` (two units) and `ÿ` (`Ÿ`, still
/// non-ASCII) are left as they are, and neither matches the pattern.
fn canonicalize(unit: u16) -> u16 {
    match unit {
        0x61..=0x7A => unit - 32,
        0xE0..=0xF6 | 0xF8..=0xFE => unit - 32,
        _ => unit,
    }
}

fn has_vang_lai(text: &[u16]) -> bool {
    text.windows(VANG_LAI.len())
        .any(|w| w.iter().zip(VANG_LAI).all(|(&c, p)| canonicalize(c) == p))
}

/// `isWalkInSupplier` (`accounting-recalc.js:70`).
fn is_walk_in_supplier_of(v: &Value) -> Result<bool, String> {
    let id = trim(&nullish_as_empty(&get(v, "partnerId")?)).to_vec();
    if id == units("DT_VANGLAI") {
        return Ok(true);
    }
    let name = get(v, "partnerName")?;
    let name = if truthy(&name) {
        s(&name)
    } else {
        Units::new()
    };
    Ok(has_vang_lai(&name))
}

/// `cashPurchaseDayKey` (`accounting-recalc.js:73`).
fn cash_purchase_day_key_of(v: &Value) -> Result<Units, String> {
    let walk_in = is_walk_in_supplier_of(v)?;
    let id = trim(&nullish_as_empty(&get(v, "partnerId")?)).to_vec();
    let mut out = if !walk_in && !id.is_empty() {
        id
    } else {
        let mut head = units("#");
        head.extend(s(&get(v, "id")?));
        head
    };
    out.push(u16::from(b'|'));
    out.extend(s(&get(v, "date")?));
    Ok(out)
}

/// `isCashOverVatThreshold` (`accounting-recalc.js:59`). `typeof getTaxRule === "function"` is
/// always true: the app loads every core file (`core/rust/RULES.md` rule 1).
fn is_cash_over_vat_threshold_of(v: &Value, total_amount: &Value) -> Result<bool, String> {
    let method = trim(&nullish_as_empty(&get(v, "paymentMethod")?)).to_vec();
    if method != units("111") {
        return Ok(false);
    }
    match cash_threshold(&get(v, "date")?)? {
        None => Ok(false),
        Some(value) => Ok(ge_number(total_amount, value)),
    }
}

/// `salesReturnAccount` (`accounting-recalc.js:92`).
fn sales_return_account_of(standard: &Value) -> &'static str {
    if is_tt99_family(standard) {
        "5212"
    } else {
        "511"
    }
}

/// `negativeStockEntry` (`accounting-recalc.js:79`).
fn negative_stock_entry_of(adjust: &Value) -> Value {
    let mut out = Map::new();
    if gt_zero(adjust) {
        js_set(&mut out, "debit", Value::String("632".into()));
        js_set(&mut out, "credit", Value::String("156".into()));
        js_set(&mut out, "amount", adjust.clone());
    } else {
        js_set(&mut out, "debit", Value::String("156".into()));
        js_set(&mut out, "credit", Value::String("632".into()));
        js_set(&mut out, "amount", num(-to_number(adjust)));
    }
    js_set(&mut out, "desc", Value::String(NEGATIVE_STOCK_DESC.into()));
    Value::Object(out)
}

/// `inventoryAdjustEntry` (`accounting-recalc.js:87`).
fn inventory_adjust_entry_of(v: &Value, dir_in: bool, amount: &Value) -> Result<Value, String> {
    let cause = get(v, "adjustCause")?;
    let mut out = Map::new();
    if dir_in {
        js_set(&mut out, "debit", Value::String("156".into()));
        let credit = if truthy(&cause) { "3381" } else { "711" };
        js_set(&mut out, "credit", Value::String(credit.into()));
    } else {
        let debit = if eq_literal(&cause, "unknown") {
            "1381"
        } else {
            "632"
        };
        js_set(&mut out, "debit", Value::String(debit.into()));
        js_set(&mut out, "credit", Value::String("156".into()));
    }
    js_set(&mut out, "amount", amount.clone());
    let described = get(v, "description")?;
    let fallback = if dir_in {
        "Điều chỉnh tăng tồn kho"
    } else {
        "Điều chỉnh giảm tồn kho"
    };
    let desc = if truthy(&described) {
        described
    } else {
        Value::String(fallback.into())
    };
    js_set(&mut out, "desc", desc);
    Ok(Value::Object(out))
}

/// `mapCashDepositEntries` (`accounting-recalc.js:19`), on a voucher the caller owns.
fn map_cash_deposit_entries_to(v: &mut Value, standard: &Value) -> Result<(), String> {
    if !truthy(v) {
        return Ok(());
    }
    let Value::Array(entries) = get(v, "entries")? else {
        return Ok(());
    };
    let is_tt200 = is_tt99_family(standard);
    let kind = get(v, "type")?;
    let receipt = eq_literal(&kind, "receipt");
    let side = if receipt {
        "credit"
    } else if eq_literal(&kind, "payment") {
        "debit"
    } else {
        return Ok(());
    };
    let (from, to) = match (receipt, is_tt200) {
        (true, true) => ("3386", "344"),
        (true, false) => ("344", "3386"),
        (false, true) => ("1386", "244"),
        (false, false) => ("244", "1386"),
    };
    let mut changed = false;
    let mut out = Vec::with_capacity(entries.len());
    for e in &entries {
        let read = if truthy(e) {
            get(e, side)?
        } else {
            undefined()
        };
        let code = if truthy(e) && !is_nullish(&read) {
            trim(&s(&read)).to_vec()
        } else {
            Units::new()
        };
        if code == units(from) {
            changed = true;
            out.push(spread_with(e, side, Value::String(to.into()))?);
        } else {
            out.push(e.clone());
        }
    }
    if changed {
        set_prop(v, "entries", Value::Array(out));
    }
    Ok(())
}

/// `allocateVatInCost` (`accounting-recalc.js:44`), which only changes the items it walks.
fn allocate_vat_in_cost(items: &mut Value, tax: f64, default_rate: &Value) -> Result<(), String> {
    if !truthy(items) {
        return Ok(());
    }
    let Value::Array(list) = items else {
        return Err(type_error("(items || []).forEach is not a function"));
    };
    let count = list.len();
    let mut left = tax;
    for (i, item) in list.iter_mut().enumerate() {
        if !truthy(item) {
            continue;
        }
        del_prop(item, "nonDeductibleVat");
        let own_rate = get(item, "vatRate")?;
        let own = !is_nullish(&own_rate) && !eq_literal(&own_rate, "");
        let key = vat_rate_key_of(if own { &own_rate } else { default_rate });
        let rate = n_or0(to_number(&str_value(&key)));
        let share = if tax == 0.0 || tax.is_nan() {
            0.0
        } else if i == count - 1 {
            left
        } else {
            math_round(or0(&get(item, "amount")?) * rate / 100.0)
        };
        left -= share;
        if share != 0.0 && !share.is_nan() {
            set_prop(item, "vatInCost", num(share));
        } else {
            del_prop(item, "vatInCost");
        }
    }
    Ok(())
}

/// A FIFO entry: `{ remaining, v, isAdvance }`, with `v` the index of the voucher to write back to.
struct Owed {
    remaining: f64,
    voucher: Option<usize>,
    is_advance: bool,
}

#[derive(Default)]
struct Fifo {
    list: Vec<Owed>,
    head: usize,
}

/// `queueOf(map, pid)` over `Object.create(null)`, so no prototype key can be read by mistake.
fn queue_of<'a>(map: &'a mut HashMap<String, Fifo>, pid: &str) -> &'a mut Fifo {
    map.entry(pid.to_string()).or_default()
}

/// `settleFifo(q, amount)`; `writes` collects `x.v.remainingDebt = ...` in the order JS makes them.
fn settle_fifo(q: &mut Fifo, amount: f64, writes: &mut Vec<(usize, f64)>) -> f64 {
    let mut left = amount;
    while left > 0.0 && q.head < q.list.len() {
        let head = q.head;
        let x = &mut q.list[head];
        let mut moved = false;
        if x.remaining > 0.0 {
            let used = math_min(x.remaining, left);
            x.remaining -= used;
            left -= used;
            moved = true;
            if let Some(index) = x.voucher {
                let value = if x.is_advance {
                    -x.remaining
                } else {
                    x.remaining
                };
                writes.push((index, value));
            }
        }
        if x.remaining <= 0.0 {
            q.head += 1;
        } else if !moved {
            // `remaining` is NaN, where JS spins for good. No input can reach it: a recording
            // that did would never have finished.
            break;
        }
    }
    left
}

/// `consumeAdvance(pool, pid, amount)`.
fn consume_advance(
    pool: &mut HashMap<String, Fifo>,
    pid: &str,
    amount: f64,
    writes: &mut Vec<(usize, Value)>,
) -> f64 {
    let mut moves = Vec::new();
    let left = settle_fifo(queue_of(pool, pid), amount, &mut moves);
    for (index, value) in moves {
        writes.push((index, num(value)));
    }
    amount - left
}

fn settle_into(queue: &mut Fifo, amount: f64, writes: &mut Vec<(usize, Value)>) -> f64 {
    let mut moves = Vec::new();
    let left = settle_fifo(queue, amount, &mut moves);
    for (index, value) in moves {
        writes.push((index, num(value)));
    }
    left
}

/// `st.vouchers` for the passes that only read it.
fn vouchers_of(st: &Value) -> &[Value] {
    if let Value::Object(map) = st
        && let Some(Value::Array(items)) = map.get("vouchers")
    {
        return items;
    }
    &[]
}

/// `st.<list>` when `st` is a plain object holding an array there, which is every state the app
/// builds. The passes below read lists of thousands of vouchers, and `get` hands back a copy.
fn list_ref<'a>(st: &'a Value, list: &str) -> Option<&'a Value> {
    match jsx::plain_object(st)?.get(list) {
        found @ Some(Value::Array(_)) => found,
        _ => None,
    }
}

/// `st.<list>` for a pass that only reads it: borrowed on the common path, read the long way on
/// any other, so the value and the error are the ones `st.<list>` gives in JS either way.
enum ListRead<'a> {
    Borrowed(&'a Value),
    Owned(Value),
}

impl ListRead<'_> {
    fn value(&self) -> &Value {
        match self {
            Self::Borrowed(v) => v,
            Self::Owned(v) => v,
        }
    }

    /// The elements, for a caller that would otherwise call `forEach` on them. `None` is a list
    /// that is not an array; the caller raises whatever JS raises for it.
    fn items(&self) -> Option<&[Value]> {
        match self.value() {
            Value::Array(items) => Some(items),
            _ => None,
        }
    }
}

fn read_list<'a>(st: &'a Value, list: &str) -> Result<ListRead<'a>, String> {
    match list_ref(st, list) {
        Some(v) => Ok(ListRead::Borrowed(v)),
        None => Ok(ListRead::Owned(get(st, list)?)),
    }
}

/// `st.<list>[index]`, `undefined` where there is none.
fn element_of(st: &Value, list: &str, index: usize) -> Value {
    match st {
        Value::Object(map) => match map.get(list) {
            Some(Value::Array(items)) => items.get(index).cloned().unwrap_or_else(undefined),
            _ => undefined(),
        },
        _ => undefined(),
    }
}

/// `st.<list>[index][key] = value`.
fn set_element(st: &mut Value, list: &str, index: usize, key: &str, value: Value) {
    if let Value::Object(map) = st
        && let Some(Value::Array(items)) = map.get_mut(list)
        && let Some(item) = items.get_mut(index)
    {
        set_prop(item, key, value);
    }
}

/// Puts a voucher back after the branch above changed it; JS works on the same object.
fn replace_element(st: &mut Value, list: &str, index: usize, value: Value) {
    if let Value::Object(map) = st
        && let Some(Value::Array(items)) = map.get_mut(list)
        && let Some(slot) = items.get_mut(index)
    {
        *slot = value;
    }
}

fn list_len(st: &Value, list: &str, method: &str) -> Result<usize, String> {
    if let Value::Object(map) = st
        && let Some(Value::Array(items)) = map.get(list)
    {
        return Ok(items.len());
    }
    let value = get(st, list)?;
    Err(if is_nullish(&value) {
        jsx::read_of(&value, method)
    } else {
        type_error(&format!("st.{list}.{method} is not a function"))
    })
}

/// `v.items[index]`, without copying the whole array.
fn item_at(v: &Value, index: usize) -> Value {
    if let Value::Object(map) = v
        && let Some(Value::Array(items)) = map.get("items")
    {
        return items.get(index).cloned().unwrap_or_else(undefined);
    }
    undefined()
}

/// How many entries `(v.items || []).forEach` walks.
fn item_count(v: &Value) -> Result<usize, String> {
    let items = match v {
        Value::Object(map) => map.get("items"),
        _ => None,
    };
    match items {
        Some(Value::Array(list)) => Ok(list.len()),
        Some(other) if truthy(other) => {
            Err(type_error("(v.items || []).forEach is not a function"))
        }
        _ => Ok(0),
    }
}

/// `v.items`, so `allocateVatInCost` can change the items in place.
fn items_mut(v: &mut Value) -> Option<&mut Value> {
    match v {
        Value::Object(map) => map.get_mut("items"),
        _ => None,
    }
}

/// `balanceOf(productId)`: the key `productBalanceMap` holds the resolved product's balance under.
fn balance_key(resolver: &ProductResolver, product_id: &Value) -> Result<Option<String>, String> {
    match resolver.product_of(product_id) {
        Some(p) => Ok(Some(units_str(&s(&get(p, "id")?)))),
        None => Ok(None),
    }
}

/// `v.items.reduce((sum, item) => sum + (item.amount || 0), 0)`.
fn reduce_amounts(items: &Value) -> Result<Value, String> {
    let mut sum = num(0.0);
    for item in method_array(items, "v.items", "reduce")? {
        sum = js_add(&sum, &or_zero(&get(&item, "amount")?))?;
    }
    Ok(sum)
}

/// `String(v.date || "")`.
fn date_text(v: &Value) -> Result<Units, String> {
    let read = get(v, "date")?;
    Ok(if truthy(&read) {
        s(&read)
    } else {
        Units::new()
    })
}

/// `String(v.date || "") >= NEW_VAT_RULES_FROM`.
fn is_modern(v: &Value) -> Result<bool, String> {
    Ok(date_text(v)?.as_slice() >= units(NEW_VAT_RULES_FROM).as_slice())
}

/// `purchaseVatNonDeductible` (`accounting-recalc.js:179`), with `taxAmount` already in hand.
fn purchase_vat_non_deductible(
    p: &Value,
    tax_amount: f64,
    totals: &HashMap<String, f64>,
) -> Result<bool, String> {
    if !(is_modern(p)? && tax_amount > 0.0) {
        return Ok(false);
    }
    let key = units_str(&cash_purchase_day_key_of(p)?);
    let total = n_or0(totals.get(&key).copied().unwrap_or(0.0));
    is_cash_over_vat_threshold_of(p, &num(total))
}

/// The same with the default argument, `computeVatBreakdown(p.items, p.taxRate || 0).tax`.
fn purchase_vat_non_deductible_default(
    p: &Value,
    totals: &HashMap<String, f64>,
) -> Result<bool, String> {
    let vat = vat_breakdown_of(&get(p, "items")?, &or_zero(&get(p, "taxRate")?))?;
    purchase_vat_non_deductible(p, to_number(&get(&vat, "tax")?), totals)
}

/// One `{ debit, credit, amount, desc }` entry, in that key order.
fn entry(debit: Value, credit: Value, amount: Value, desc: Value) -> Value {
    let mut row = Map::new();
    js_set(&mut row, "debit", debit);
    js_set(&mut row, "credit", credit);
    js_set(&mut row, "amount", amount);
    js_set(&mut row, "desc", desc);
    Value::Object(row)
}

fn text_value(literal: &str) -> Value {
    Value::String(literal.to_string())
}

/// `recalculateAccountingState` (`accounting-recalc.js:96`). It rebuilds the books on `st` and
/// returns nothing; everything it does is a change to `st`.
fn recalculate_state(st: &mut Value) -> Result<Value, String> {
    js_order_deep(st);

    // Data migration on load or on a change of state.
    let products = get(st, "products")?;
    if truthy(&products) {
        let list = method_array(&products, "st.products", "forEach")?;
        for (i, p) in list.iter().enumerate() {
            if is_undefined(&get(p, "actualStock")?) {
                let initial = get(p, "initialStock")?;
                if !is_undefined(&initial) {
                    set_element(st, "products", i, "actualStock", initial);
                }
            }
        }
    }
    let vouchers = get(st, "vouchers")?;
    if truthy(&vouchers) {
        let list = method_array(&vouchers, "st.vouchers", "forEach")?;
        for (i, v) in list.iter().enumerate() {
            if is_undefined(&get(v, "isManual")?) && is_undefined(&get(v, "isImported")?) {
                set_element(st, "vouchers", i, "isImported", Value::Bool(true));
            }
        }
    }

    // BƯỚC A: back to the opening balances, then every voucher in time order.
    let mut product_balance: Map<String, Value> = Map::new();
    let resolver = create_product_resolver(read_list(st, "products")?.value())?;

    let mut voucher_changes: Map<String, Value> = Map::new();
    let read = read_list(st, "vouchers")?;
    let vouchers = read.value();
    if truthy(vouchers) {
        let held;
        let list: &[Value] = match read.items() {
            Some(items) => items,
            None => {
                held = method_array(vouchers, "st.vouchers", "forEach")?;
                &held
            }
        };
        for v in list {
            let imported = get(v, "isImported")?;
            let items = get(v, "items")?;
            if !truthy(&imported) || !truthy(&items) {
                continue;
            }
            let kind = get(v, "type")?;
            for item in method_array(&items, "v.items", "forEach")? {
                let id = resolver.line_product_id(&item)?;
                if id.is_empty() {
                    continue;
                }
                let key = units_str(&id);
                if !voucher_changes.contains_key(&key) {
                    let mut row = Map::new();
                    js_set(&mut row, "purchases", num(0.0));
                    js_set(&mut row, "sales", num(0.0));
                    js_set(&mut voucher_changes, &key, Value::Object(row));
                }
                let field = if eq_literal(&kind, "purchase") || eq_literal(&kind, "sales_return") {
                    "purchases"
                } else if eq_literal(&kind, "purchase_return") || eq_literal(&kind, "sales") {
                    "sales"
                } else {
                    continue;
                };
                let qty = or_zero(&get(&item, "qty")?);
                let row = voucher_changes.get(&key).cloned().unwrap_or_else(undefined);
                let sum = js_add(&get(&row, field)?, &qty)?;
                if let Some(Value::Object(row)) = voucher_changes.get_mut(&key) {
                    js_set(row, field, sum);
                }
            }
        }
    }

    // The opening balance is fixed once on the product itself; one without it takes what it has.
    let purchase_prices = last_purchase_prices(read_list(st, "vouchers")?.value(), &resolver)?;
    for i in 0..list_len(st, "products", "forEach")? {
        let p = element_of(st, "products", i);
        let plugged =
            is_undefined(&get(&p, "initialStock")?) || is_undefined(&get(&p, "initialCost")?);
        if is_undefined(&get(&p, "initialStock")?) {
            let key = units_str(&s(&get(&p, "id")?));
            let changes = voucher_changes.get(&key).cloned();
            let (purchases, sales) = match &changes {
                Some(row) => (get(row, "purchases")?, get(row, "sales")?),
                None => (num(0.0), num(0.0)),
            };
            let actual = get(&p, "actualStock")?;
            let opening = if !is_undefined(&actual) {
                let head = to_number(&actual) - to_number(&purchases);
                let sum = js_add(&num(head), &sales)?;
                number_to_fixed_3(
                    &sum,
                    "((p.actualStock - changes.purchases) + changes.sales)",
                )?
            } else {
                number_to_fixed_3(&or_zero(&get(&p, "stock")?), "(p.stock || 0)")?
            };
            set_element(st, "products", i, "initialStock", num(opening));
        }
        let p = element_of(st, "products", i);
        if is_undefined(&get(&p, "initialCost")?) {
            let cost = or_zero(&get(&p, "avgCost")?);
            set_element(st, "products", i, "initialCost", cost);
        }
        if plugged {
            let p = element_of(st, "products", i);
            let bumped = n_or0(to_number(&get(&p, "_updatedAt")?)) + 1.0;
            let stamp = math_max(pinned::now_ms(), bumped);
            set_element(st, "products", i, "_updatedAt", num(stamp));
        }
        let p = element_of(st, "products", i);
        if is_undefined(&get(&p, "lastPurchasePrice")?) {
            let row = get_if_truthy(&p, "excelRow")?;
            if truthy(&row) {
                let cell = get(&row, "20")?;
                if !is_undefined(&cell) {
                    let price = safe_parse_float(&cell);
                    set_element(st, "products", i, "lastPurchasePrice", num(price));
                }
            }
        }
        let p = element_of(st, "products", i);
        let key = units_str(&s(&get(&p, "id")?));
        let price = purchase_prices.get(&key).cloned().unwrap_or_else(undefined);
        js_set(&mut product_balance, &key, stock_opening_of(&p, &price)?);
    }

    // BƯỚC B: vouchers in posting order, the same on every machine. `st.vouchers.sort()` sorts
    // the array itself and hands back the same array, so sorting it in place is the same thing.
    let sorted_in_place = if let Some(map) = jsx::plain_object_mut(st)
        && let Some(Value::Array(items)) = map.get_mut("vouchers")
    {
        sort_vouchers(items);
        true
    } else {
        false
    };
    if !sorted_in_place {
        let mut list = method_array(&get(st, "vouchers")?, "st.vouchers", "sort")?;
        sort_vouchers(&mut list);
        if let Value::Object(map) = st {
            js_set(map, "vouchers", Value::Array(list));
        }
    }

    // Every purchase invoice of one seller on one day, whatever the payment method.
    let mut day_totals: HashMap<String, f64> = HashMap::new();
    let read = read_list(st, "vouchers")?;
    let held;
    let list: &[Value] = match read.items() {
        Some(items) => items,
        None => {
            held = method_array(read.value(), "st.vouchers", "forEach")?;
            &held
        }
    };
    for v in list {
        if !eq_literal(&get(v, "type")?, "purchase") {
            continue;
        }
        let vat = vat_breakdown_of(&get(v, "items")?, &or_zero(&get(v, "taxRate")?))?;
        let key = units_str(&cash_purchase_day_key_of(v)?);
        let was = n_or0(day_totals.get(&key).copied().unwrap_or(0.0));
        let total = was + to_number(&get(&vat, "subtotal")?) + to_number(&get(&vat, "tax")?);
        day_totals.insert(key, total);
    }
    drop(read);

    let mut ledger = create_close_ledger(st)?;
    let standard = get(st, "accountingStandard")?;

    // BƯỚC C: cost of goods and the double entry, voucher by voucher.
    for i in 0..list_len(st, "vouchers", "forEach")? {
        let mut v = element_of(st, "vouchers", i);
        // JS changes the voucher object itself, so whatever it set before an error stays on the
        // state. The port works on a copy of the voucher, so the body runs to its first error and
        // the copy goes back either way; only then is the error raised.
        let outcome = (|| -> Result<(), String> {
            let kind = get(&v, "type")?;

            if eq_literal(&kind, "purchase_order") {
                set_prop(&mut v, "taxAmount", num(0.0));
                let items = get(&v, "items")?;
                let total = if truthy(&items) {
                    reduce_amounts(&items)?
                } else {
                    num(0.0)
                };
                set_prop(&mut v, "totalAmount", total);
                set_prop(&mut v, "entries", Value::Array(Vec::new()));
            } else if eq_literal(&kind, "sales_quotation") {
                let items = get(&v, "items")?;
                let subtotal = if truthy(&items) {
                    reduce_amounts(&items)?
                } else {
                    num(0.0)
                };
                let vat = vat_breakdown_of(&items, &or_zero(&get(&v, "taxRate")?))?;
                set_prop(&mut v, "vatBreakdown", get(&vat, "breakdown")?);
                set_prop(&mut v, "taxAmount", get(&vat, "tax")?);
                let tax = get(&v, "taxAmount")?;
                set_prop(&mut v, "totalAmount", js_add(&subtotal, &tax)?);
                set_prop(&mut v, "entries", Value::Array(Vec::new()));
            } else if eq_literal(&kind, "purchase") {
                // An import that matched no supplier used to post a half entry: default to 331.
                if trim(&nullish_as_empty(&get(&v, "paymentMethod")?)).is_empty() {
                    set_prop(&mut v, "paymentMethod", text_value("331"));
                }
                let rate = or_zero(&get(&v, "taxRate")?);
                let vat = vat_breakdown_of(&get(&v, "items")?, &rate)?;
                let tax_value = get(&vat, "tax")?;
                let tax_amount = to_number(&tax_value);
                let modern = is_modern(&v)?;
                let non_deductible = purchase_vat_non_deductible(&v, tax_amount, &day_totals)?;
                let capitalize = non_deductible || (!modern && !is_tt99_family(&standard));
                let share = if capitalize { tax_amount } else { 0.0 };
                let mut absent = undefined();
                let slot = match items_mut(&mut v) {
                    Some(items) => items,
                    None => &mut absent,
                };
                allocate_vat_in_cost(slot, share, &rate)?;

                let mut item_subtotal = num(0.0);
                let mut neg_adjust = 0.0;
                let count = item_count(&v)?;
                for j in 0..count {
                    let item = item_at(&v, j);
                    let key = balance_key(&resolver, &get(&item, "productId")?)?;
                    if let Some(key) = key.filter(|k| product_balance.get(k).is_some_and(truthy))
                        && let Some(balance) = product_balance.get_mut(&key)
                    {
                        let moved = apply_stock_item_to(balance, &text_value("purchase"), &item)?;
                        neg_adjust += to_number(&get(&moved, "adjust")?);
                    }
                    item_subtotal = js_add(&item_subtotal, &get(&item, "amount")?)?;
                }
                let total_amount = js_add(&item_subtotal, &tax_value)?;

                set_prop(&mut v, "vatBreakdown", get(&vat, "breakdown")?);
                set_prop(&mut v, "taxAmount", tax_value.clone());
                set_prop(&mut v, "totalAmount", total_amount.clone());
                if non_deductible {
                    set_prop(&mut v, "vatNonDeductible", Value::Bool(true));
                    set_prop(&mut v, "citNonDeductible", Value::Bool(true));
                } else {
                    del_prop(&mut v, "vatNonDeductible");
                    del_prop(&mut v, "citNonDeductible");
                }
                let payment = get(&v, "paymentMethod")?;
                let label = voucher_label(&v)?;
                let mut entries = vec![entry(
                    text_value("156"),
                    payment.clone(),
                    if capitalize {
                        total_amount
                    } else {
                        item_subtotal
                    },
                    prefixed("Nhập kho ", &label),
                )];
                if tax_amount > 0.0 && !capitalize {
                    entries.push(entry(
                        text_value("1331"),
                        payment,
                        tax_value,
                        text_value("Thuế GTGT đầu vào được khấu trừ"),
                    ));
                }
                if n_or0(neg_adjust) != 0.0 {
                    entries.push(negative_stock_entry_of(&num(neg_adjust)));
                }
                set_prop(&mut v, "entries", Value::Array(entries));
            } else if eq_literal(&kind, "sales_return") {
                let mut total_cogs = 0.0;
                let mut item_subtotal = num(0.0);
                let mut neg_adjust = 0.0;
                let count = item_count(&v)?;
                for j in 0..count {
                    let item = item_at(&v, j);
                    let key = balance_key(&resolver, &get(&item, "productId")?)?;
                    if let Some(key) = key.filter(|k| product_balance.get(k).is_some_and(truthy))
                        && let Some(balance) = product_balance.get_mut(&key)
                    {
                        let moved =
                            apply_stock_item_to(balance, &text_value("sales_return"), &item)?;
                        let unit = get(&moved, "unit")?;
                        let value = get(&moved, "value")?;
                        if let Some(items) = items_mut(&mut v)
                            && let Value::Array(list) = items
                            && let Some(slot) = list.get_mut(j)
                        {
                            set_prop(slot, "cogsUnit", unit);
                            set_prop(slot, "cogsAmount", value.clone());
                        }
                        total_cogs += to_number(&value);
                        neg_adjust += to_number(&get(&moved, "adjust")?);
                    }
                    let item = item_at(&v, j);
                    item_subtotal = js_add(&item_subtotal, &get(&item, "amount")?)?;
                }
                set_prop(&mut v, "cogsAmount", num(total_cogs));
                let vat = vat_breakdown_of(&get(&v, "items")?, &or_zero(&get(&v, "taxRate")?))?;
                let tax_value = get(&vat, "tax")?;
                let tax_amount = to_number(&tax_value);
                set_prop(&mut v, "vatBreakdown", get(&vat, "breakdown")?);
                let total_amount = js_add(&item_subtotal, &tax_value)?;
                set_prop(&mut v, "taxAmount", tax_value.clone());
                set_prop(&mut v, "totalAmount", total_amount);

                let payment = get(&v, "paymentMethod")?;
                let credit_acc = if truthy(&payment) && !eq_literal(&payment, "131") {
                    payment
                } else {
                    text_value("131")
                };
                let label = voucher_label(&v)?;
                let mut entries = vec![entry(
                    text_value(sales_return_account_of(&standard)),
                    credit_acc.clone(),
                    item_subtotal,
                    prefixed("Giảm doanh thu bán hàng trả lại: ", &label),
                )];
                if tax_amount > 0.0 {
                    entries.push(entry(
                        text_value("3331"),
                        credit_acc,
                        tax_value,
                        text_value("Giảm thuế GTGT đầu ra"),
                    ));
                }
                if math_round(total_cogs) != 0.0 {
                    let desc = prefixed("Nhập lại kho hàng bán trả lại: ", &label);
                    entries.push(if total_cogs > 0.0 {
                        entry(text_value("156"), text_value("632"), num(total_cogs), desc)
                    } else {
                        entry(text_value("632"), text_value("156"), num(-total_cogs), desc)
                    });
                }
                if n_or0(neg_adjust) != 0.0 {
                    entries.push(negative_stock_entry_of(&num(neg_adjust)));
                }
                set_prop(&mut v, "entries", Value::Array(entries));
            } else if eq_literal(&kind, "purchase_return") {
                let mut total_cogs = 0.0;
                let mut item_subtotal = num(0.0);
                let mut neg_adjust = 0.0;
                // What 156 is credited with: the carrying cost, or the return price off the books.
                let mut return_cost = num(0.0);
                let rate = or_zero(&get(&v, "taxRate")?);
                let vat = vat_breakdown_of(&get(&v, "items")?, &rate)?;
                let tax_value = get(&vat, "tax")?;
                let tax_amount = to_number(&tax_value);
                let modern = is_modern(&v)?;
                let orig_no = trim(&nullish_as_empty(&get(&v, "originalInvoiceNo")?)).to_vec();
                let partner_id = get(&v, "partnerId")?;
                let mut orig_purchase = Value::Null;
                if !orig_no.is_empty() {
                    for k in 0..list_len(st, "vouchers", "find")? {
                        let o = element_of(st, "vouchers", k);
                        if !eq_literal(&get(&o, "type")?, "purchase") {
                            continue;
                        }
                        if trim(&nullish_as_empty(&get(&o, "invoiceNo")?)) != orig_no.as_slice() {
                            continue;
                        }
                        if truthy(&partner_id) && !strict_eq(&get(&o, "partnerId")?, &partner_id) {
                            continue;
                        }
                        orig_purchase = o;
                        break;
                    }
                }
                let over_threshold = if truthy(&orig_purchase) {
                    purchase_vat_non_deductible_default(&orig_purchase, &day_totals)?
                } else {
                    let total = js_add(&get(&vat, "subtotal")?, &tax_value)?;
                    is_cash_over_vat_threshold_of(&v, &total)?
                };
                let non_deductible = modern && tax_amount > 0.0 && over_threshold;
                let legacy_tt133 = !modern && !is_tt99_family(&standard);
                let share = if non_deductible || legacy_tt133 {
                    tax_amount
                } else {
                    0.0
                };
                let mut absent = undefined();
                let slot = match items_mut(&mut v) {
                    Some(items) => items,
                    None => &mut absent,
                };
                allocate_vat_in_cost(slot, share, &rate)?;
                if non_deductible {
                    set_prop(&mut v, "vatNonDeductible", Value::Bool(true));
                } else {
                    del_prop(&mut v, "vatNonDeductible");
                }

                let count = item_count(&v)?;
                for j in 0..count {
                    let item = item_at(&v, j);
                    let key = balance_key(&resolver, &get(&item, "productId")?)?;
                    let key = key.filter(|k| product_balance.get(k).is_some_and(truthy));
                    if key.is_none() {
                        return_cost = js_add(&return_cost, &get(&item, "amount")?)?;
                    }
                    if let Some(key) = key
                        && let Some(balance) = product_balance.get_mut(&key)
                    {
                        let moved =
                            apply_stock_item_to(balance, &text_value("purchase_return"), &item)?;
                        let unit = get(&moved, "unit")?;
                        let value = get(&moved, "value")?;
                        if let Some(items) = items_mut(&mut v)
                            && let Value::Array(list) = items
                            && let Some(slot) = list.get_mut(j)
                        {
                            set_prop(slot, "cogsUnit", unit);
                            set_prop(slot, "cogsAmount", value.clone());
                        }
                        return_cost = js_add(&return_cost, &value)?;
                        total_cogs += to_number(&value);
                        neg_adjust += to_number(&get(&moved, "adjust")?);
                    }
                    let item = item_at(&v, j);
                    item_subtotal = js_add(&item_subtotal, &get(&item, "amount")?)?;
                }

                set_prop(&mut v, "cogsAmount", num(total_cogs));
                set_prop(&mut v, "vatBreakdown", get(&vat, "breakdown")?);
                let total_amount = js_add(&item_subtotal, &tax_value)?;
                set_prop(&mut v, "taxAmount", tax_value.clone());
                set_prop(&mut v, "totalAmount", total_amount);

                let payment = get(&v, "paymentMethod")?;
                let credit_acc = if truthy(&payment) && !eq_literal(&payment, "331") {
                    payment
                } else {
                    text_value("331")
                };
                let label = voucher_label(&v)?;
                let least = math_min(to_number(&item_subtotal), to_number(&return_cost));
                let mut entries = vec![entry(
                    credit_acc.clone(),
                    text_value("156"),
                    num(least),
                    prefixed("Xuất trả hàng NCC: ", &label),
                )];
                if less_than(&return_cost, &item_subtotal) == Some(true) {
                    entries.push(entry(
                        credit_acc.clone(),
                        text_value("632"),
                        num(to_number(&item_subtotal) - to_number(&return_cost)),
                        text_value("Chênh lệch giá trả > giá vốn hàng trả lại"),
                    ));
                } else if less_than(&item_subtotal, &return_cost) == Some(true) {
                    entries.push(entry(
                        text_value("632"),
                        text_value("156"),
                        num(to_number(&return_cost) - to_number(&item_subtotal)),
                        text_value("Chênh lệch giá vốn > giá trả hàng trả lại"),
                    ));
                }
                if tax_amount > 0.0 {
                    let (credit, desc) = if non_deductible {
                        (
                            "156",
                            "Giảm thuế GTGT không được khấu trừ trong giá hàng trả lại",
                        )
                    } else if legacy_tt133 {
                        ("156", "Giảm thuế GTGT gộp trong giá hàng trả lại (TT133)")
                    } else {
                        ("1331", "Giảm thuế GTGT đầu vào")
                    };
                    entries.push(entry(
                        credit_acc,
                        text_value(credit),
                        tax_value,
                        text_value(desc),
                    ));
                }
                if n_or0(neg_adjust) != 0.0 {
                    entries.push(negative_stock_entry_of(&num(neg_adjust)));
                }
                set_prop(&mut v, "entries", Value::Array(entries));
            } else if eq_literal(&kind, "sales") {
                let mut total_cogs = 0.0;
                let mut item_subtotal = num(0.0);
                let mut neg_adjust = 0.0;
                let count = item_count(&v)?;
                for j in 0..count {
                    let item = item_at(&v, j);
                    let key = balance_key(&resolver, &get(&item, "productId")?)?;
                    if let Some(key) = key.filter(|k| product_balance.get(k).is_some_and(truthy))
                        && let Some(balance) = product_balance.get_mut(&key)
                    {
                        let moved = apply_stock_item_to(balance, &text_value("sales"), &item)?;
                        let unit = get(&moved, "unit")?;
                        let value = get(&moved, "value")?;
                        if let Some(items) = items_mut(&mut v)
                            && let Value::Array(list) = items
                            && let Some(slot) = list.get_mut(j)
                        {
                            set_prop(slot, "cogsUnit", unit);
                            set_prop(slot, "cogsAmount", value.clone());
                        }
                        total_cogs += to_number(&value);
                        neg_adjust += to_number(&get(&moved, "adjust")?);
                    }
                    let item = item_at(&v, j);
                    item_subtotal = js_add(&item_subtotal, &get(&item, "amount")?)?;
                }
                set_prop(&mut v, "cogsAmount", num(total_cogs));
                let vat = vat_breakdown_of(&get(&v, "items")?, &or_zero(&get(&v, "taxRate")?))?;
                let tax_value = get(&vat, "tax")?;
                let tax_amount = to_number(&tax_value);
                let total_amount = js_add(&item_subtotal, &tax_value)?;
                set_prop(&mut v, "vatBreakdown", get(&vat, "breakdown")?);
                set_prop(&mut v, "taxAmount", tax_value.clone());
                set_prop(&mut v, "totalAmount", total_amount);

                // An invoice that matched no customer used to post a half entry: default to 131.
                if trim(&nullish_as_empty(&get(&v, "paymentMethod")?)).is_empty() {
                    set_prop(&mut v, "paymentMethod", text_value("131"));
                }
                let payment = get(&v, "paymentMethod")?;
                let label = voucher_label(&v)?;
                let mut entries = vec![entry(
                    payment.clone(),
                    text_value("511"),
                    item_subtotal,
                    prefixed("Doanh thu ", &label),
                )];
                if tax_amount > 0.0 {
                    entries.push(entry(
                        payment,
                        text_value("3331"),
                        tax_value,
                        text_value("Thuế GTGT đầu ra phải nộp"),
                    ));
                }
                if math_round(total_cogs) != 0.0 {
                    let desc = prefixed("Giá vốn ", &label);
                    entries.push(if total_cogs > 0.0 {
                        entry(text_value("632"), text_value("156"), num(total_cogs), desc)
                    } else {
                        entry(text_value("156"), text_value("632"), num(-total_cogs), desc)
                    });
                }
                if n_or0(neg_adjust) != 0.0 {
                    entries.push(negative_stock_entry_of(&num(neg_adjust)));
                }
                set_prop(&mut v, "entries", Value::Array(entries));
            } else if eq_literal(&kind, "escrow_pay") || eq_literal(&kind, "escrow_refund_pay") {
                let target = if is_tt99_family(&standard) {
                    "244"
                } else {
                    "1386"
                };
                let payment = get(&v, "paymentMethod")?;
                let amount = get(&v, "amount")?;
                let desc = get(&v, "description")?;
                let row = if eq_literal(&kind, "escrow_pay") {
                    entry(text_value(target), payment, amount, desc)
                } else {
                    entry(payment, text_value(target), amount, desc)
                };
                set_prop(&mut v, "entries", Value::Array(vec![row]));
            } else if eq_literal(&kind, "escrow_receive")
                || eq_literal(&kind, "escrow_refund_receive")
            {
                let target = if is_tt99_family(&standard) {
                    "344"
                } else {
                    "3386"
                };
                let payment = get(&v, "paymentMethod")?;
                let amount = get(&v, "amount")?;
                let desc = get(&v, "description")?;
                let row = if eq_literal(&kind, "escrow_receive") {
                    entry(payment, text_value(target), amount, desc)
                } else {
                    entry(text_value(target), payment, amount, desc)
                };
                set_prop(&mut v, "entries", Value::Array(vec![row]));
            } else if eq_literal(&kind, "receipt") || eq_literal(&kind, "payment") {
                let receipt = eq_literal(&kind, "receipt");
                let entries = get(&v, "entries")?;
                let empty = !truthy(&entries) || strict_eq(&get(&entries, "length")?, &num(0.0));
                if empty {
                    let payment = get(&v, "paymentMethod")?;
                    let amount = get(&v, "amount")?;
                    let desc = get(&v, "description")?;
                    let row = if receipt {
                        let debit = if truthy(&payment) {
                            payment
                        } else {
                            text_value("111")
                        };
                        entry(debit, text_value("131"), amount, desc)
                    } else {
                        let credit = if truthy(&payment) {
                            payment
                        } else {
                            text_value("111")
                        };
                        entry(text_value("331"), credit, amount, desc)
                    };
                    set_prop(&mut v, "entries", Value::Array(vec![row]));
                }
                map_cash_deposit_entries_to(&mut v, &standard)?;
            } else if eq_literal(&kind, "inventory_adjust") {
                let mut total_amount = 0.0;
                let mut neg_adjust = 0.0;
                let count = item_count(&v)?;
                for j in 0..count {
                    let item = item_at(&v, j);
                    let key = balance_key(&resolver, &get(&item, "productId")?)?;
                    let Some(key) = key.filter(|k| product_balance.get(k).is_some_and(truthy))
                    else {
                        continue;
                    };
                    let Some(balance) = product_balance.get_mut(&key) else {
                        continue;
                    };
                    let moved =
                        apply_stock_item_to(balance, &text_value("inventory_adjust"), &item)?;
                    let unit = get(&moved, "unit")?;
                    let value = get(&moved, "value")?;
                    if let Some(items) = items_mut(&mut v)
                        && let Value::Array(list) = items
                        && let Some(slot) = list.get_mut(j)
                    {
                        set_prop(slot, "price", unit.clone());
                        set_prop(slot, "amount", value.clone());
                    }
                    total_amount += to_number(&value);
                    neg_adjust += to_number(&get(&moved, "adjust")?);
                    let item = item_at(&v, j);
                    if !eq_literal(&get(&item, "adjustDir")?, "in")
                        && let Some(items) = items_mut(&mut v)
                        && let Value::Array(list) = items
                        && let Some(slot) = list.get_mut(j)
                    {
                        set_prop(slot, "cogsUnit", unit);
                        set_prop(slot, "cogsAmount", value);
                    }
                }
                set_prop(&mut v, "amount", num(total_amount));
                set_prop(&mut v, "totalAmount", num(total_amount));
                // A stored account stays (an old voucher), but the amount is always the new one.
                let mut stored = Vec::new();
                for e in iterable_or_empty(&get(&v, "entries")?, "(v.entries || []).filter")? {
                    if truthy(&e) && !eq_literal(&get(&e, "desc")?, NEGATIVE_STOCK_DESC) {
                        stored.push(e);
                    }
                }
                let items = get(&v, "items")?;
                let first = if truthy(&items) {
                    get(&items, "0")?
                } else {
                    undefined()
                };
                let mut entries = if stored.is_empty() {
                    let dir_in = truthy(&first) && eq_literal(&get(&first, "adjustDir")?, "in");
                    vec![inventory_adjust_entry_of(&v, dir_in, &num(total_amount))?]
                } else if stored.len() == 1 {
                    vec![spread_with(&stored[0], "amount", num(total_amount))?]
                } else {
                    stored
                };
                if n_or0(neg_adjust) != 0.0 {
                    entries.push(negative_stock_entry_of(&num(neg_adjust)));
                }
                set_prop(&mut v, "entries", Value::Array(entries));
            } else if eq_literal(&kind, "general_journal") {
                if !get(&v, "entries")?.is_array() {
                    set_prop(&mut v, "entries", Value::Array(Vec::new()));
                }
                if truthy(&get(&v, "citProvision")?) {
                    let (from, to) = if is_tt99_family(&standard) {
                        ("821", "82111")
                    } else {
                        ("82111", "821")
                    };
                    let mut mapped = Vec::new();
                    for e in method_array(&get(&v, "entries")?, "v.entries", "map")? {
                        if !truthy(&e) {
                            mapped.push(e);
                            continue;
                        }
                        let remap = |code: Value| -> Value {
                            if trim(&nullish_as_empty(&code)) == units(from).as_slice() {
                                text_value(to)
                            } else {
                                code
                            }
                        };
                        let debit = remap(get(&e, "debit")?);
                        let credit = remap(get(&e, "credit")?);
                        let row = spread_with(&e, "debit", debit)?;
                        mapped.push(spread_with(&row, "credit", credit)?);
                    }
                    set_prop(&mut v, "entries", Value::Array(mapped));
                }
                let mut invalid: Vec<Units> = Vec::new();
                for e in method_array(&get(&v, "entries")?, "v.entries", "forEach")? {
                    if !truthy(&e) {
                        continue;
                    }
                    for key in ["debit", "credit"] {
                        let code = get(&e, key)?;
                        if valid_account(&code, &standard) {
                            continue;
                        }
                        let text = trim(&nullish_as_empty(&code)).to_vec();
                        if !invalid.contains(&text) {
                            invalid.push(text);
                        }
                    }
                }
                if invalid.is_empty() {
                    del_prop(&mut v, "accountWarnings");
                } else {
                    let warnings: Vec<Value> = invalid
                        .iter()
                        .map(|code| {
                            let mut out = units("TK ");
                            if code.is_empty() {
                                out.extend(units("(trống)"));
                            } else {
                                out.extend_from_slice(code);
                            }
                            out.extend(units(" không có trong danh mục tài khoản"));
                            str_value(&out)
                        })
                        .collect();
                    set_prop(&mut v, "accountWarnings", Value::Array(warnings));
                }
            } else if eq_literal(&kind, "payroll") {
                let payroll_id = get(&v, "payrollId")?;
                let mut found = Value::Null;
                if truthy(&payroll_id) {
                    let all = get(st, "payrolls")?;
                    for x in iterable_or_empty(&all, "(st.payrolls || []).find")? {
                        if truthy(&x) && strict_eq(&get(&x, "id")?, &payroll_id) {
                            found = x;
                            break;
                        }
                    }
                }
                if truthy(&found) {
                    set_prop(&mut v, "entries", build_payroll_entries(&found, &standard)?);
                } else if !get(&v, "entries")?.is_array() {
                    set_prop(&mut v, "entries", Value::Array(Vec::new()));
                }
            } else if eq_literal(&kind, "period_close") {
                let from = or_empty(&get(&v, "periodFrom")?);
                let to_read = get(&v, "periodTo")?;
                let to = if truthy(&to_read) {
                    to_read
                } else {
                    or_empty(&get(&v, "date")?)
                };
                set_prop(&mut v, "entries", ledger.close(&from, &to)?);
            }
            Ok(())
        })();

        replace_element(st, "vouchers", i, v.clone());
        outcome?;
        ledger.post(&v)?;
    }

    // BƯỚC C2: `remainingDebt` from the entries, allocated FIFO per partner. The partner id is
    // resolved for the sums only and never written back to the voucher.
    let partner_resolver = create_state_voucher_partner_resolver(st)?;
    let mut opening_remaining: HashMap<String, (f64, f64)> = HashMap::new();
    let mut ar_queues: HashMap<String, Fifo> = HashMap::new();
    let mut ap_queues: HashMap<String, Fifo> = HashMap::new();
    let mut ar_advances: HashMap<String, Fifo> = HashMap::new();
    let mut ap_advances: HashMap<String, Fifo> = HashMap::new();
    let mut writes: Vec<(usize, Value)> = Vec::new();

    let partners = get_ref(st, "partners")?;
    for p in iterable_or_empty_ref(&partners, "(st.partners || []).forEach")? {
        let key = units_str(&s(&*get_ref(p, "id")?));
        let openings = get_ref(st, "partnerOpeningBalances")?;
        let bag = if truthy(&openings) {
            openings
        } else {
            Cow::Owned(Value::Object(Map::new()))
        };
        let op = get_ref(&bag, &key)?;
        if !truthy(&op) {
            continue;
        }
        let net = or0(&*get_ref(&op, "debit")?) - or0(&*get_ref(&op, "credit")?);
        let supplier = eq_literal(&*get_ref(p, "type")?, "supplier");
        // Opening amounts follow the same account and role as the partner ledger.
        let slot = if supplier {
            (0.0, math_max(-net, 0.0))
        } else {
            (math_max(net, 0.0), 0.0)
        };
        opening_remaining.insert(key.clone(), slot);
        let signed = if supplier { net } else { -net };
        let pool = if supplier {
            &mut ap_advances
        } else {
            &mut ar_advances
        };
        queue_of(pool, &key).list.push(Owed {
            remaining: math_max(signed, 0.0),
            voucher: None,
            is_advance: false,
        });
    }

    // A payment that debits 331 for a partner in a customer role reads as a debit of 131.
    let mut partner_type: HashMap<String, Value> = HashMap::new();
    let partners = get_ref(st, "partners")?;
    for p in iterable_or_empty_ref(&partners, "(st.partners || []).forEach")? {
        if truthy(p) {
            partner_type.insert(units_str(&s(&*get_ref(p, "id")?)), get(p, "type")?);
        }
    }
    let mut genuine331: HashSet<String> = HashSet::new();
    for v in vouchers_of(st) {
        let entries = get_ref(v, "entries")?;
        if !truthy(&entries) || strict_eq(&*get_ref(&entries, "length")?, &num(0.0)) {
            continue;
        }
        let pid = partner_resolver.resolve(v)?;
        if pid.is_empty() {
            continue;
        }
        let kind = get(v, "type")?;
        for e in method_array_ref(&entries, "v.entries", "some")? {
            if !truthy(e) {
                continue;
            }
            let credit = get(e, "credit")?;
            let debit = get(e, "debit")?;
            let hit = (truthy(&credit) && units_start_with(&s(&credit), "331"))
                || (!eq_literal(&kind, "payment")
                    && truthy(&debit)
                    && units_start_with(&s(&debit), "331"));
            if hit {
                genuine331.insert(units_str(&pid));
                break;
            }
        }
    }

    // JS assigns `v.remainingDebt` as it goes. Collecting the assignments keeps them in that
    // order while the pass borrows the vouchers; raising only after they are applied keeps what
    // JS would have left on the state had it stopped here.
    let outcome = (|| -> Result<(), String> {
        for (i, v) in vouchers_of(st).iter().enumerate() {
            let kind = get(v, "type")?;
            let is_debt = eq_literal(&kind, "sales")
                || eq_literal(&kind, "purchase")
                || eq_literal(&kind, "sales_return")
                || eq_literal(&kind, "purchase_return");
            let entries = get_ref(v, "entries")?;
            if !truthy(&entries) || strict_eq(&*get_ref(&entries, "length")?, &num(0.0)) {
                if is_debt {
                    writes.push((i, num(0.0)));
                }
                continue;
            }
            let pid = partner_resolver.resolve(v)?;
            let key = units_str(&pid);
            let (mut debit131, mut credit131) = (0.0, 0.0);
            let (mut debit331, mut credit331) = (0.0, 0.0);
            for e in method_array_ref(&entries, "v.entries", "forEach")? {
                let amount = or0(&*get_ref(e, "amount")?);
                let read_debit = get(e, "debit")?;
                let read_credit = get(e, "credit")?;
                let debit = if truthy(&read_debit) {
                    s(&read_debit)
                } else {
                    Units::new()
                };
                let credit = if truthy(&read_credit) {
                    s(&read_credit)
                } else {
                    Units::new()
                };
                if units_start_with(&debit, "131") {
                    debit131 += amount;
                }
                if units_start_with(&credit, "131") {
                    credit131 += amount;
                }
                if units_start_with(&debit, "331") {
                    debit331 += amount;
                }
                if units_start_with(&credit, "331") {
                    credit331 += amount;
                }
            }
            if is_debt {
                writes.push((i, num(0.0)));
            }
            if eq_literal(&kind, "payment") && !pid.is_empty() {
                let mut refund = debit131;
                let known = partner_type.get(&key).filter(|t| !is_undefined(t));
                let reads_as_131 = known.is_some_and(|t| {
                    !eq_literal(t, "supplier")
                        && !eq_literal(t, "both")
                        && !genuine331.contains(&key)
                });
                if debit331 > 0.0 && reads_as_131 {
                    refund += debit331;
                    debit331 = 0.0;
                }
                if refund > 0.0 {
                    consume_advance(&mut ar_advances, &key, refund, &mut writes);
                }
            }
            if eq_literal(&kind, "sales") && debit131 > 0.0 {
                let used = if pid.is_empty() {
                    0.0
                } else {
                    consume_advance(&mut ar_advances, &key, debit131, &mut writes)
                };
                let remaining = debit131 - used;
                queue_of(&mut ar_queues, &key).list.push(Owed {
                    remaining,
                    voucher: Some(i),
                    is_advance: false,
                });
                writes.push((i, num(remaining)));
            } else if eq_literal(&kind, "purchase") && credit331 > 0.0 {
                let used = if pid.is_empty() {
                    0.0
                } else {
                    consume_advance(&mut ap_advances, &key, credit331, &mut writes)
                };
                let remaining = credit331 - used;
                queue_of(&mut ap_queues, &key).list.push(Owed {
                    remaining,
                    voucher: Some(i),
                    is_advance: false,
                });
                writes.push((i, num(remaining)));
            }
            if !pid.is_empty() && credit131 > 0.0 && !eq_literal(&kind, "sales") {
                let mut left = credit131;
                if let Some(op) = opening_remaining.get_mut(&key)
                    && op.0 > 0.0
                {
                    let used = math_min(op.0, left);
                    op.0 -= used;
                    left -= used;
                }
                left = settle_into(queue_of(&mut ar_queues, &key), left, &mut writes);
                let is_return = eq_literal(&kind, "sales_return");
                if left > 0.0 {
                    queue_of(&mut ar_advances, &key).list.push(Owed {
                        remaining: left,
                        voucher: if is_return { Some(i) } else { None },
                        is_advance: true,
                    });
                }
                if is_return {
                    writes.push((i, num(-left)));
                }
            }
            if !pid.is_empty() && debit331 > 0.0 && !eq_literal(&kind, "purchase") {
                let mut left = debit331;
                if let Some(op) = opening_remaining.get_mut(&key)
                    && op.1 > 0.0
                {
                    let used = math_min(op.1, left);
                    op.1 -= used;
                    left -= used;
                }
                left = settle_into(queue_of(&mut ap_queues, &key), left, &mut writes);
                let is_return = eq_literal(&kind, "purchase_return");
                if left > 0.0 {
                    queue_of(&mut ap_advances, &key).list.push(Owed {
                        remaining: left,
                        voucher: if is_return { Some(i) } else { None },
                        is_advance: true,
                    });
                }
                if is_return {
                    writes.push((i, num(-left)));
                }
            }
        }
        Ok(())
    })();
    for (index, value) in writes {
        set_element(st, "vouchers", index, "remainingDebt", value);
    }
    outcome?;

    let mut adjusted: Vec<(usize, Value)> = Vec::new();
    let outcome = (|| -> Result<(), String> {
        for (i, v) in vouchers_of(st).iter().enumerate() {
            let kind = get(v, "type")?;
            if !(eq_literal(&kind, "sales")
                || eq_literal(&kind, "purchase")
                || eq_literal(&kind, "sales_return")
                || eq_literal(&kind, "purchase_return"))
            {
                continue;
            }
            let adjustment = or0(&get(v, "debtAdjustment")?);
            if adjustment != 0.0 {
                let was = or0(&get(v, "remainingDebt")?);
                adjusted.push((i, num(was + adjustment)));
            }
        }
        Ok(())
    })();
    for (index, value) in adjusted {
        set_element(st, "vouchers", index, "remainingDebt", value);
    }
    outcome?;

    // BƯỚC D: the closing stock back onto the catalogue.
    for i in 0..list_len(st, "products", "forEach")? {
        let p = element_of(st, "products", i);
        let key = units_str(&s(&get(&p, "id")?));
        let Some(balance) = product_balance.get(&key).filter(|b| truthy(b)).cloned() else {
            continue;
        };
        let stock = number_to_fixed_3(&or_zero(&get(&balance, "stock")?), "(finalVal.stock || 0)")?;
        set_element(st, "products", i, "stock", num(stock));
        set_element(st, "products", i, "avgCost", get(&balance, "avgCost")?);
        set_element(
            st,
            "products",
            i,
            "totalValue",
            get(&balance, "totalValue")?,
        );
        set_element(
            st,
            "products",
            i,
            "lastPurchasePrice",
            get(&balance, "lastPurchasePrice")?,
        );
    }

    // Opening balances are entered data, never a side effect of recalculation.
    Ok(undefined())
}

/// `x || ""`.
fn or_empty(v: &Value) -> Value {
    if truthy(v) { v.clone() } else { text_value("") }
}

// ================================================================= exported ports

/// Port of `recalculateAccountingState` (`accounting-recalc.js:96`).
///
/// The original changes `st` in place: this port takes it by `&mut` and must leave it as the
/// original does. `record` keeps the arguments after each call and the output; `diff` compares
/// both.
pub fn recalculate_accounting_state(st: &mut Value) -> Result<Value, String> {
    recalculate_state(st)
}

/// Port of `computeAccountBalance` (`accounting-recalc.js:652`).
pub fn compute_account_balance(
    st: Value,
    acct_code: Value,
    to_date: Value,
) -> Result<Value, String> {
    let (st, acct_code) = (ordered(st), ordered(acct_code));
    let to_date = if is_undefined(&to_date) {
        text_value("")
    } else {
        ordered(to_date)
    };
    let code = s(&acct_code);
    let wanted = code.clone();
    let (before_net, debit, credit) = sum_account_movements(
        &st,
        &|c: &[u16]| c == wanted.as_slice(),
        &text_value(""),
        &to_date,
    )?;
    let net = before_net + debit - credit;
    let opening = opening_balance_for(
        &get(&st, "initialBalances")?,
        &str_value(&code),
        &get(&st, "accountingStandard")?,
    )?;
    let credit_side = eq_literal(&get(&opening, "type")?, "credit");
    Ok(num(n_or0(if credit_side { -net } else { net })))
}

/// Port of `salesReturnAccount` (`accounting-recalc.js:92`).
pub fn sales_return_account(standard: Value) -> Result<Value, String> {
    Ok(text_value(sales_return_account_of(&ordered(standard))))
}

/// Port of `mapCashDepositEntries` (`accounting-recalc.js:19`).
///
/// The original changes `v` in place: this port takes it by `&mut` and must leave it as the
/// original does. `record` keeps the arguments after each call and the output; `diff` compares
/// both.
pub fn map_cash_deposit_entries(v: &mut Value, standard: Value) -> Result<Value, String> {
    js_order_deep(v);
    map_cash_deposit_entries_to(v, &ordered(standard))?;
    Ok(undefined())
}

/// Port of `isCashOverVatThreshold` (`accounting-recalc.js:59`).
pub fn is_cash_over_vat_threshold(v: Value, total_amount: Value) -> Result<Value, String> {
    let (v, total_amount) = (ordered(v), ordered(total_amount));
    Ok(Value::Bool(is_cash_over_vat_threshold_of(
        &v,
        &total_amount,
    )?))
}

/// Port of `isWalkInSupplier` (`accounting-recalc.js:70`).
pub fn is_walk_in_supplier(v: Value) -> Result<Value, String> {
    Ok(Value::Bool(is_walk_in_supplier_of(&ordered(v))?))
}

/// Port of `cashPurchaseDayKey` (`accounting-recalc.js:73`).
pub fn cash_purchase_day_key(v: Value) -> Result<Value, String> {
    Ok(str_value(&cash_purchase_day_key_of(&ordered(v))?))
}

/// Port of `negativeStockEntry` (`accounting-recalc.js:79`).
pub fn negative_stock_entry(adjust: Value) -> Result<Value, String> {
    Ok(negative_stock_entry_of(&ordered(adjust)))
}

/// Port of `inventoryAdjustEntry` (`accounting-recalc.js:87`).
pub fn inventory_adjust_entry(v: Value, dir_in: Value, amount: Value) -> Result<Value, String> {
    let (v, dir_in, amount) = (ordered(v), ordered(dir_in), ordered(amount));
    inventory_adjust_entry_of(&v, truthy(&dir_in), &amount)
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
