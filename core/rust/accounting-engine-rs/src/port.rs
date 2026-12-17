//! The Rust port of `accounting-engine.js`.
//!
//! Everything works on UTF-16 code units and `serde_json::Value`, because the source indexes
//! strings the way JS does and is called with untyped data. `jsx` holds the JS primitives
//! (property reads, truthiness, `ToNumber`, own-key order, `JSON.stringify`); `nfd` holds the
//! Unicode normalization tables `foldAccountingText` needs.
//!
//! Ten exports stay in JS (see the crate README and `rust/MAP.md`): the resolver factories, the
//! two exports that take a function, `lastPurchasePrices`, `invalidateVoucherPartnerResolverCache`
//! and the two `localeCompare` sorts. Their logic still lives here as private helpers, because the
//! ported exports call it.
//!
//! `isTT99Family` (`chart-of-accounts.js`), `getTaxRule` (`tax-rules.js`),
//! `buildPartnerLookup`/`findPartnerForVoucher`/`extractIdFromParentheses` (`utils-core.js`) are
//! copied in rather than reached through a path dependency: a sibling crate's `build.rs` fails the
//! gate's `runtime` check.

#![forbid(unsafe_code)]

mod jsx;
mod nfd;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::js;
use jsx::{
    array_index, bigint_marker, date_marker, eq_literal, get, get_if_truthy, get_ref, is_nullish,
    is_undefined, iterable_or_empty_ref, js_set, js_string, json_stringify, math_max, num_marker,
    own_keys, sort_default, strict_eq, to_number, to_string_units, truthy, type_error, undefined,
    undefined_ref, units, units_str,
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

/// `soft`, lending the value instead of copying it. `st.vouchers` is most of a real book, and a
/// loop that reads it once a turn would otherwise copy the book that many times.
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

    /// `if (!m.has(k)) m.set(k, make()); const row = m.get(k);` as one step, so the row the
    /// caller goes on to write to cannot be missing.
    fn get_or_insert_with(&mut self, key: &str, make: impl FnOnce() -> T) -> &mut T {
        let i = match self.index.get(key) {
            Some(&i) => i,
            None => {
                self.index.insert(key.to_string(), self.keys.len());
                self.keys.push(key.to_string());
                self.vals.push(make());
                self.vals.len() - 1
            }
        };
        &mut self.vals[i]
    }

    fn has(&self, key: &str) -> bool {
        self.index.contains_key(key)
    }

    fn keys(&self) -> &[String] {
        &self.keys
    }

    fn entries(&self) -> impl Iterator<Item = (&String, &T)> {
        self.keys.iter().zip(self.vals.iter())
    }
}

// ================================================================= text matching

const SPACE: u16 = b' ' as u16;
const PERCENT: u16 = b'%' as u16;

fn is_lower_alpha(c: u16) -> bool {
    (u16::from(b'a')..=u16::from(b'z')).contains(&c)
}

fn is_ascii_digit(c: u16) -> bool {
    (u16::from(b'0')..=u16::from(b'9')).contains(&c)
}

/// `[a-z0-9]`, the word class the cash-voucher rules use for their boundaries.
fn is_alnum(c: u16) -> bool {
    is_lower_alpha(c) || is_ascii_digit(c)
}

fn lit_len(lit: &str) -> usize {
    lit.encode_utf16().count()
}

/// `text` has `lit` at `i`.
fn at(text: &[u16], i: usize, lit: &str) -> bool {
    for (k, want) in (i..).zip(lit.encode_utf16()) {
        if text.get(k) != Some(&want) {
            return false;
        }
    }
    true
}

fn has(text: &[u16], lit: &str) -> bool {
    let n = lit_len(lit);
    (0..=text.len().saturating_sub(n)).any(|i| at(text, i, lit))
}

/// `(^|[^cls])word([^cls]|$)`.
fn bounded(text: &[u16], word: &str, cls: fn(u16) -> bool) -> bool {
    let n = lit_len(word);
    (0..=text.len().saturating_sub(n)).any(|i| {
        at(text, i, word)
            && (i == 0 || !cls(text[i - 1]))
            && (i + n == text.len() || !cls(text[i + n]))
    })
}

/// `(^|[^cls])word`, with no boundary after the word.
fn left_bounded(text: &[u16], word: &str, cls: fn(u16) -> bool) -> Vec<usize> {
    let n = lit_len(word);
    (0..=text.len().saturating_sub(n))
        .filter(|&i| at(text, i, word) && (i == 0 || !cls(text[i - 1])))
        .collect()
}

/// `word([^a-z]|$)`, with no boundary before the word.
fn right_bounded(text: &[u16], word: &str) -> bool {
    let n = lit_len(word);
    (0..=text.len().saturating_sub(n))
        .any(|i| at(text, i, word) && (i + n == text.len() || !is_lower_alpha(text[i + n])))
}

/// `/(^|[^a-z])l[zsfrxj]?a[zsfrxj]?i vay/`: "lãi vay" through any Telex typo.
///
/// Neither `?` is ambiguous: a character in `[zsfrxj]` is never the `a` or the `i` the pattern
/// needs next, so the greedy branch is the only one that can match.
fn telex_loan_interest(text: &[u16]) -> bool {
    let telex = |c: u16| matches!(c, 0x7A | 0x73 | 0x66 | 0x72 | 0x78 | 0x6A);
    (0..text.len()).any(|i| {
        if text[i] != u16::from(b'l') || (i > 0 && is_lower_alpha(text[i - 1])) {
            return false;
        }
        let mut k = i + 1;
        if text.get(k).is_some_and(|&c| telex(c)) {
            k += 1;
        }
        if text.get(k) != Some(&u16::from(b'a')) {
            return false;
        }
        k += 1;
        if text.get(k).is_some_and(|&c| telex(c)) {
            k += 1;
        }
        at(text, k, "i vay")
    })
}

/// `/ho+a hong|(^|[^a-z])(chi|trich) thau/`.
fn commission(text: &[u16]) -> bool {
    let repeated = (0..text.len()).any(|i| {
        if text[i] != u16::from(b'h') {
            return false;
        }
        let mut k = i + 1;
        while text.get(k) == Some(&u16::from(b'o')) {
            k += 1;
        }
        k > i + 1 && at(text, k, "a hong")
    });
    repeated
        || ["chi", "trich"].iter().any(|word| {
            left_bounded(text, word, is_lower_alpha)
                .into_iter()
                .any(|i| at(text, i + lit_len(word), " thau"))
        })
}

/// The operating-cost rule of `suggestCashAccountFix`: xăng dầu, điện thoại, internet, điện, nước.
fn operating_cost(text: &[u16]) -> bool {
    // (^|[^a-z])do (xang|dau)
    if left_bounded(text, "do ", is_lower_alpha)
        .into_iter()
        .any(|i| at(text, i + 3, "xang") || at(text, i + 3, "dau"))
    {
        return true;
    }
    // tien (dien thoai|dt|internet)([^a-z]|$)
    for word in ["dien thoai", "dt", "internet"] {
        if right_bounded(text, &format!("tien {word}")) {
            return true;
        }
    }
    // tien (dien|nuoc)( (...)([^a-z]|$)| ?[^a-z ]|$)
    const PERIODS: [&str; 14] = [
        "dien",
        "nuoc",
        "lavie",
        "lavi",
        "uong",
        "sinh hoat",
        "thang",
        "ky",
        "nam",
        "quy",
        "vp",
        "van phong",
        "cty",
        "cong ty",
    ];
    for head in ["tien dien", "tien nuoc"] {
        let n = lit_len(head);
        for i in 0..=text.len().saturating_sub(n) {
            if !at(text, i, head) {
                continue;
            }
            let p = i + n;
            if p == text.len() {
                return true;
            }
            let non_word = |c: u16| !is_lower_alpha(c) && c != SPACE;
            if text.get(p).is_some_and(|&c| non_word(c))
                || (text.get(p) == Some(&SPACE) && text.get(p + 1).is_some_and(|&c| non_word(c)))
            {
                return true;
            }
            if text.get(p) != Some(&SPACE) {
                continue;
            }
            for word in PERIODS {
                let end = p + 1 + lit_len(word);
                if at(text, p + 1, word) && (end == text.len() || !is_lower_alpha(text[end])) {
                    return true;
                }
            }
            // t\d+([^a-z]|$): two or more digits always leave a digit for the boundary.
            if text.get(p + 1) == Some(&u16::from(b't')) {
                let mut k = p + 2;
                while text.get(k).is_some_and(|&c| is_ascii_digit(c)) {
                    k += 1;
                }
                if k > p + 3 || (k == p + 3 && (k == text.len() || !is_lower_alpha(text[k]))) {
                    return true;
                }
            }
        }
    }
    false
}

/// `(?=\s*\d+([.,]\d+)?\s*%)`, the lookahead that keeps "ck 5%" (a discount) out of the bank-channel
/// rule. Each quantifier is greedy and backtracking never helps: a shorter run leaves a character
/// the next step cannot take.
fn discount_percent(text: &[u16], from: usize) -> bool {
    let mut k = from;
    while text.get(k).is_some_and(|&c| is_space(c)) {
        k += 1;
    }
    let digits = k;
    while text.get(k).is_some_and(|&c| is_ascii_digit(c)) {
        k += 1;
    }
    if k == digits {
        return false;
    }
    if text
        .get(k)
        .is_some_and(|&c| c == u16::from(b'.') || c == u16::from(b','))
    {
        let start = k + 1;
        let mut j = start;
        while text.get(j).is_some_and(|&c| is_ascii_digit(c)) {
            j += 1;
        }
        if j > start {
            k = j;
        }
    }
    while text.get(k).is_some_and(|&c| is_space(c)) {
        k += 1;
    }
    text.get(k) == Some(&PERCENT)
}

/// `(^|[^a-z0-9])ck(?!\s*\d+([.,]\d+)?\s*%)([^a-z0-9]|$)`.
fn bank_channel_ck(text: &[u16]) -> bool {
    (0..=text.len().saturating_sub(2)).any(|i| {
        at(text, i, "ck")
            && (i == 0 || !is_alnum(text[i - 1]))
            && (i + 2 == text.len() || !is_alnum(text[i + 2]))
            && !discount_percent(text, i + 2)
    })
}

/// `/^\d{4}-\d{2}-\d{2}$/`.
fn is_iso_day(text: &[u16]) -> bool {
    text.len() == 10
        && text.iter().enumerate().all(|(i, &c)| match i {
            4 | 7 => c == u16::from(b'-'),
            _ => is_ascii_digit(c),
        })
}

// ================================================================= Unicode normalization

fn code_points(u: &[u16]) -> Vec<u32> {
    char::decode_utf16(u.iter().copied())
        .map(|d| d.map_or_else(|lone| u32::from(lone.unpaired_surrogate()), u32::from))
        .collect()
}

fn from_code_points(cps: impl IntoIterator<Item = u32>) -> Units {
    let mut out = Units::new();
    let mut buffer = [0u16; 2];
    for cp in cps {
        match char::from_u32(cp) {
            Some(c) => out.extend_from_slice(c.encode_utf16(&mut buffer)),
            None => out.push(cp as u16),
        }
    }
    out
}

/// `foldAccountingText` (`accounting-engine.js:269`).
fn fold_text(text: &Value) -> Units {
    let source = if truthy(text) { s(text) } else { Units::new() };
    let lowered = lower(&source);
    let folded = nfd::nfd(&code_points(&lowered))
        .into_iter()
        .filter(|cp| !(0x0300..=0x036F).contains(cp))
        .map(|cp| if cp == 0x0111 { u32::from(b'd') } else { cp });
    from_code_points(folded)
}

/// `String(description || "").toLowerCase().normalize("NFC")`.
fn raw_description(description: &Value) -> Units {
    let source = if truthy(description) {
        s(description)
    } else {
        Units::new()
    };
    from_code_points(nfd::nfc(&code_points(&lower(&source))))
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
        if type_key == units(name).as_slice() {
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
fn compare_vouchers(a: &Value, b: &Value) -> f64 {
    let date_of = |v: &Value| {
        let read = if truthy(v) {
            soft(v, "date")
        } else {
            v.clone()
        };
        if truthy(&read) {
            s(&read)
        } else {
            Units::new()
        }
    };
    let (da, db) = (date_of(a), date_of(b));
    if da < db {
        return -1.0;
    }
    if da > db {
        return 1.0;
    }
    let (ra, rb) = (type_rank(a), type_rank(b));
    if ra != rb {
        return ra - rb;
    }
    // `String(a && a.id !== undefined && a.id !== null ? a.id : "")`: a falsy voucher never
    // reaches `a.id`, and the whole condition is then falsy, so the id is the empty string.
    let id_of = |v: &Value| {
        if !truthy(v) {
            return Units::new();
        }
        let read = soft(v, "id");
        if is_nullish(&read) {
            Units::new()
        } else {
            s(&read)
        }
    };
    let (ia, ib) = (id_of(a), id_of(b));
    if ia < ib {
        return -1.0;
    }
    if ia > ib {
        return 1.0;
    }
    0.0
}

fn sort_vouchers(items: &mut [Value]) {
    js::sort(items, compare_vouchers);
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

/// `stockOpening(p).stock`, the only field three callers read.
fn stock_opening_qty(p: &Value) -> Result<f64, String> {
    Ok(to_fixed_3(or0(&get(p, "initialStock")?)))
}

/// `lastPurchasePrices` (`accounting-engine.js:150`).
fn last_purchase_prices(
    vouchers: &Value,
    resolver: &ProductResolver,
) -> Result<StrMap<Value>, String> {
    let mut out: StrMap<Value> = StrMap::default();
    let mut picked: Vec<Value> = match vouchers {
        Value::Array(items) => items.clone(),
        _ => Vec::new(),
    };
    picked.retain(|v| {
        truthy(v) && eq_literal(&soft(v, "type"), "purchase") && soft(v, "items").is_array()
    });
    sort_vouchers(&mut picked);
    for v in &picked {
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
        let price = get(item, "price")?;
        if is_nullish(b) {
            // `b.lastPurchasePrice = item.price` is the first touch of `b` on this path.
            let what = if b.is_null() { "null" } else { "undefined" };
            return Err(type_error(&format!(
                "Cannot set properties of {what} (setting 'lastPurchasePrice')"
            )));
        }
        set(b, "lastPurchasePrice", price);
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
        // `qty * unit` with a BigInt unit (b.avgCost or b.lastPurchasePrice) throws; the avgCost write above stays.
        if bigint_marker(&unit).is_some() {
            return Err(type_error(
                "Cannot mix BigInt and other types, use explicit conversions",
            ));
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
            let sign = if eq_literal(&get(&ob, "type")?, "credit") {
                -1.0
            } else {
                1.0
            };
            before_net += sign * or0(&get(&ob, "balance")?);
        }
    }
    let all = soft_ref(st, "vouchers");
    for v in iterable_or_empty_ref(&all, "(st && st.vouchers) || []")? {
        if !truthy(v) || !soft(v, "entries").is_array() {
            continue;
        }
        let date = {
            let read = soft(v, "date");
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
        let Value::Array(entries) = get(v, "entries")? else {
            continue;
        };
        for e in &entries {
            if !truthy(e) {
                continue;
            }
            let amount = or0(&get(e, "amount")?);
            if matches(trim(&nullish_as_empty(&get(e, "debit")?))) {
                if before {
                    before_net += amount;
                } else {
                    debit += amount;
                }
            }
            if matches(trim(&nullish_as_empty(&get(e, "credit")?))) {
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
    let partners = soft(st, "partners");
    let mut out = VoucherPartnerResolver {
        ids: HashSet::new(),
        id_by_upper: StrMap::default(),
        name_count: HashMap::new(),
        lookup: build_partner_lookup(&partners)?,
        has_state: truthy(st),
    };
    let list = match &partners {
        Value::Array(items) => items.clone(),
        _ => Vec::new(),
    };
    for p in &list {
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

/// `buildPartnerDebtVoucherStats` (`accounting-engine.js:285`), as the stats map the suggestion
/// rules read.
fn partner_debt_stats(vouchers: &Value) -> Result<StrMap<Value>, String> {
    let mut stats: StrMap<Value> = StrMap::default();
    for v in iterable_or_empty_ref(vouchers, "(vouchers || []).forEach")? {
        let partner_id = soft(v, "partnerId");
        if !truthy(v) || !truthy(&partner_id) {
            continue;
        }
        let pid = units_str(&s(&partner_id));
        let method = trim(&nullish_as_empty(&get(v, "paymentMethod")?)).to_vec();
        let row = stats.get_or_insert_with(&pid, || {
            let mut fresh = Map::new();
            js_set(&mut fresh, "salesOn131", num(0.0));
            js_set(&mut fresh, "purchasesOn331", num(0.0));
            Value::Object(fresh)
        });
        let kind = get(v, "type")?;
        let date = get(v, "date")?;
        let Value::Object(map) = row else { continue };
        if eq_literal(&kind, "sales") && method == units("131") {
            let was = map.get("salesOn131").map_or(f64::NAN, to_number);
            js_set(map, "salesOn131", num(was + 1.0));
            let first = map.get("firstSale131").cloned().unwrap_or_else(undefined);
            if truthy(&date) && (!truthy(&first) || less_than(&date, &first) == Some(true)) {
                js_set(map, "firstSale131", date.clone());
            }
        }
        if eq_literal(&kind, "purchase") && method == units("331") {
            let was = map.get("purchasesOn331").map_or(f64::NAN, to_number);
            js_set(map, "purchasesOn331", num(was + 1.0));
        }
    }
    Ok(stats)
}

// ================================================================= exported ports

/// Port of `accountingTypeRank` (`accounting-engine.js:18`).
pub fn accounting_type_rank(voucher: Value) -> Result<Value, String> {
    Ok(num(type_rank(&ordered(voucher))))
}

/// Port of `compareVouchersForAccounting` (`accounting-engine.js:26`).
pub fn compare_vouchers_for_accounting(a: Value, b: Value) -> Result<Value, String> {
    Ok(num(compare_vouchers(&ordered(a), &ordered(b))))
}

/// Port of `stockDirection` (`accounting-engine.js:130`).
pub fn stock_direction(r#type: Value, item: Value) -> Result<Value, String> {
    Ok(num(stock_direction_of(&ordered(r#type), &ordered(item))))
}

/// Port of `stockOpening` (`accounting-engine.js:142`).
pub fn stock_opening(p: Value, purchase_price: Value) -> Result<Value, String> {
    stock_opening_of(&ordered(p), &ordered(purchase_price))
}

/// Port of `applyStockItem` (`accounting-engine.js:163`).
///
/// The original changes `b` in place: this port takes it by `&mut` and must leave it as the original does. `record` keeps the arguments after each call and the output; `diff` compares both.
pub fn apply_stock_item(b: &mut Value, r#type: Value, item: Value) -> Result<Value, String> {
    js_order_deep(b);
    apply_stock_item_to(b, &ordered(r#type), &ordered(item))
}

/// Port of `findNegativeStockProducts` (`accounting-engine.js:201`).
pub fn find_negative_stock_products(st: Value, voucher: Value) -> Result<Value, String> {
    let (st, voucher) = (ordered(st), ordered(voucher));
    if !truthy(&st)
        || strict_eq(&soft(&st, "allowNegativeStock"), &Value::Bool(true))
        || !truthy(&voucher)
        || !soft(&voucher, "items").is_array()
    {
        return Ok(Value::Array(Vec::new()));
    }
    let resolver = create_product_resolver(&get(&st, "products")?)?;
    let voucher_type = get(&voucher, "type")?;
    let Value::Array(items) = get(&voucher, "items")? else {
        return Ok(Value::Array(Vec::new()));
    };
    let mut ids: HashSet<String> = HashSet::new();
    for item in &items {
        let dir = stock_direction_of(&voucher_type, item);
        if !truthy(item) || dir >= 0.0 || dir.is_nan() {
            continue;
        }
        let id = units_str(&resolver.line_product_id(item)?);
        if !id.is_empty() {
            ids.insert(id);
        }
    }
    if ids.is_empty() {
        return Ok(Value::Array(Vec::new()));
    }
    let all_vouchers = get_ref(&st, "vouchers")?;
    let vouchers = iterable_or_empty_ref(&all_vouchers, "(st.vouchers || []).filter")?;
    let voucher_id = get(&voucher, "id")?;
    let others: Vec<Value> = vouchers
        .iter()
        .filter(|v| truthy(v) && !strict_eq(&soft(v, "id"), &voucher_id))
        .cloned()
        .collect();
    let prev = vouchers
        .iter()
        .find(|v| truthy(v) && strict_eq(&soft(v, "id"), &voucher_id))
        .cloned();
    let from = match &prev {
        Some(p) if compare_vouchers(p, &voucher) < 0.0 => p.clone(),
        _ => voucher.clone(),
    };
    let all_products = get_ref(&st, "products")?;
    let products = iterable_or_empty_ref(&all_products, "(st.products || []).forEach")?;

    let lowest = |ins: Option<&Value>| -> Result<StrMap<f64>, String> {
        let mut stock: StrMap<f64> = StrMap::default();
        let mut low: StrMap<f64> = StrMap::default();
        for p in products {
            if !truthy(p) {
                continue;
            }
            let key = units_str(&s(&get(p, "id")?));
            if ids.contains(&key) {
                stock.set(&key, stock_opening_qty(p)?);
            }
        }
        let mut list = others.clone();
        if let Some(extra) = ins {
            list.push(extra.clone());
        }
        sort_vouchers(&mut list);
        let mut started = false;
        for v in &list {
            if !started && compare_vouchers(v, &from) >= 0.0 {
                started = true;
                mark(&stock, &mut low);
            }
            let kind = soft(v, "type");
            let items = soft_ref(v, "items");
            for item in iterable_or_empty_ref(&items, "(v.items || []).forEach")? {
                let id = units_str(&resolver.line_product_id(item)?);
                if let Some(&current) = stock.get(&id) {
                    let moved = current + stock_direction_of(&kind, item) * or0(&soft(item, "qty"));
                    stock.set(&id, to_fixed_3(moved));
                }
            }
            if started {
                mark(&stock, &mut low);
            }
        }
        if !started {
            mark(&stock, &mut low);
        }
        Ok(low)
    };

    let with_it = lowest(Some(&voucher))?;
    let before = lowest(prev.as_ref().filter(|p| truthy(p)))?;
    let out: Vec<Value> = with_it
        .keys()
        .iter()
        .filter(|id| {
            let a = with_it.get(id).copied().unwrap_or(f64::NAN);
            let b = before.get(id).copied().unwrap_or(f64::NAN);
            a < -0.0005 && a < b - 0.0005
        })
        .map(|id| Value::String(id.clone()))
        .collect();
    Ok(Value::Array(out))
}

/// `stock.forEach((s, id) => low.set(id, Math.min(low.has(id) ? low.get(id) : s, s)))`.
fn mark(stock: &StrMap<f64>, low: &mut StrMap<f64>) {
    for (id, &current) in stock.entries() {
        let seen = low.get(id).copied().unwrap_or(current);
        low.set(id, math_min(seen, current));
    }
}

/// Port of `negativeStockProductsAt` (`accounting-engine.js:232`).
pub fn negative_stock_products_at(st: Value, date: Value) -> Result<Value, String> {
    let (st, date) = (ordered(st), ordered(date));
    let mut stock: StrMap<f64> = StrMap::default();
    let all_products = soft_ref(&st, "products");
    for p in iterable_or_empty_ref(&all_products, "((st && st.products) || []).filter")? {
        if !truthy(p) {
            continue;
        }
        stock.set(&units_str(&s(&get(p, "id")?)), stock_opening_qty(p)?);
    }
    let resolver = create_product_resolver(&all_products)?;
    let all = soft_ref(&st, "vouchers");
    for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).forEach")? {
        if !truthy(v) {
            continue;
        }
        let read = soft(v, "date");
        let day = if truthy(&read) {
            s(&read)
        } else {
            Units::new()
        };
        if truthy(&date) && units_gt(&day, &date) {
            continue;
        }
        let kind = soft(v, "type");
        let items = soft_ref(v, "items");
        for item in iterable_or_empty_ref(&items, "(v.items || []).forEach")? {
            let id = units_str(&resolver.line_product_id(item)?);
            if let Some(&current) = stock.get(&id) {
                stock.set(
                    &id,
                    current + stock_direction_of(&kind, item) * or0(&soft(item, "qty")),
                );
            }
        }
    }
    let out: Vec<Value> = stock
        .entries()
        .filter(|&(_, &q)| q < -0.0005)
        .map(|(id, _)| Value::String(id.clone()))
        .collect();
    Ok(Value::Array(out))
}

/// Port of `calculateInventoryValueAt` (`accounting-engine.js:245`).
pub fn calculate_inventory_value_at(
    products: Value,
    vouchers: Value,
    to_date: Value,
) -> Result<Value, String> {
    let (products, vouchers, to_date) = (ordered(products), ordered(vouchers), ordered(to_date));
    let resolver = create_product_resolver(&products)?;
    let purchase_prices = last_purchase_prices(&vouchers, &resolver)?;
    let mut balances: StrMap<Value> = StrMap::default();
    if let Value::Array(items) = &products {
        for product in items {
            if !truthy(product) {
                continue;
            }
            let id = get(product, "id")?;
            if is_nullish(&id) {
                continue;
            }
            let key = units_str(&s(&id));
            let price = purchase_prices.get(&key).cloned().unwrap_or_else(undefined);
            balances.set(&key, stock_opening_of(product, &price)?);
        }
    }
    let mut sorted = match &vouchers {
        Value::Array(items) => items.clone(),
        _ => Vec::new(),
    };
    sort_vouchers(&mut sorted);
    for voucher in &sorted {
        if !truthy(voucher) {
            continue;
        }
        let read = soft(voucher, "date");
        let day = if truthy(&read) {
            s(&read)
        } else {
            Units::new()
        };
        if truthy(&to_date) && units_gt(&day, &to_date) {
            continue;
        }
        let Value::Array(items) = get(voucher, "items")? else {
            continue;
        };
        let kind = get(voucher, "type")?;
        for item in &items {
            let id = units_str(&resolver.line_product_id(item)?);
            let Some(balance) = balances.get(&id) else {
                continue;
            };
            if !truthy(balance) {
                continue;
            }
            let mut owned = balance.clone();
            apply_stock_item_to(&mut owned, &kind, item)?;
            balances.set(&id, owned);
        }
    }
    let mut total = 0.0;
    for (_, balance) in balances.entries() {
        total += or0(&get(balance, "totalValue")?);
    }
    Ok(num(total))
}

/// Port of `foldAccountingText` (`accounting-engine.js:269`).
pub fn fold_accounting_text(text: Value) -> Result<Value, String> {
    Ok(str_value(&fold_text(&ordered(text))))
}

/// `isBankLikePartner` (`accounting-engine.js:274`).
fn is_bank_like(partner: &Value, partner_id: &Value) -> Units {
    let mut joined = if truthy(partner_id) {
        s(partner_id)
    } else {
        Units::new()
    };
    joined.push(SPACE);
    let name = get_if_truthy(partner, "name").unwrap_or_else(|_| undefined());
    if truthy(&name) {
        joined.extend(s(&name));
    }
    fold_text(&str_value(&joined))
}

fn bank_like(partner: &Value, partner_id: &Value) -> bool {
    let text = is_bank_like(partner, partner_id);
    has(&text, "ngan hang") || has(&text, "bank") || has(&text, "sacom")
}

/// Port of `isBankLikePartner` (`accounting-engine.js:274`).
pub fn is_bank_like_partner(partner: Value, partner_id: Value) -> Result<Value, String> {
    Ok(Value::Bool(bank_like(
        &ordered(partner),
        &ordered(partner_id),
    )))
}

/// `isWalkInBucketPartner` (`accounting-engine.js:280`).
fn walk_in_bucket(partner: &Value) -> Result<bool, String> {
    let name = get_if_truthy(partner, "name")?;
    let text = fold_text(&name);
    let text = trim(&text);
    Ok(text == units("mua le").as_slice()
        || text == units("khach le").as_slice()
        || has(text, "vang lai"))
}

/// Port of `isWalkInBucketPartner` (`accounting-engine.js:280`).
pub fn is_walk_in_bucket_partner(partner: Value) -> Result<Value, String> {
    Ok(Value::Bool(walk_in_bucket(&ordered(partner))?))
}

/// Port of `buildPartnerDebtVoucherStats` (`accounting-engine.js:285`).
pub fn build_partner_debt_voucher_stats(vouchers: Value) -> Result<Value, String> {
    let stats = partner_debt_stats(&ordered(vouchers))?;
    let pairs: Vec<Value> = stats
        .entries()
        .map(|(k, v)| Value::Array(vec![Value::String(k.clone()), v.clone()]))
        .collect();
    let mut out = Map::new();
    out.insert("$map".into(), Value::Array(pairs));
    Ok(Value::Object(out))
}

/// `{ from, to, reason }`.
fn fix(from: &[u16], to: &str, reason: &str) -> Value {
    let mut out = Map::new();
    js_set(&mut out, "from", str_value(from));
    js_set(&mut out, "to", Value::String(to.to_string()));
    js_set(&mut out, "reason", Value::String(reason.to_string()));
    Value::Object(out)
}

/// `suggestCashAccountFix` (`accounting-engine.js:304`).
fn suggest_fix(
    kind: &Value,
    account: &Value,
    description: &Value,
    partner: &Value,
    partner_id: &Value,
    stats: &Value,
    date: &Value,
) -> Result<Value, String> {
    let acc = trim(&nullish_as_empty(account)).to_vec();
    let desc = fold_text(description);
    let (sales_on131, purchases_on331, first_sale131) = if truthy(stats) {
        (
            get(stats, "salesOn131")?,
            get(stats, "purchasesOn331")?,
            get(stats, "firstSale131")?,
        )
    } else {
        (num(0.0), num(0.0), undefined())
    };
    let has_loan_word = bounded(&desc, "vay", is_alnum) || has(&desc, "giai ngan");
    let is = |lit: &str| acc == units(lit);

    if eq_literal(kind, "payment") {
        let mixed_tax = has(&desc, "+")
            || has(&desc, "van chuyen")
            || has(&desc, "boc xep")
            || bounded(&desc, "phi", is_alnum);
        if is("333") && has(&desc, "gtgt") && !mixed_tax {
            return Ok(fix(
                &acc,
                "3331",
                "Nộp thuế GTGT ghi giảm TK 3331 (thuế GTGT phải nộp), không ghi TK tổng hợp 333",
            ));
        }
        if is("333") && has(&desc, "mon bai") {
            return Ok(fix(&acc, "3338", "Lệ phí môn bài hạch toán TK 3338"));
        }
        let raw_desc = raw_description(description);
        if is("341")
            && !has(&desc, "goc")
            && !has(&raw_desc, "lại")
            && (telex_loan_interest(&desc)
                || right_bounded(&desc, "tien lai")
                || has(&raw_desc, "trả lãi")
                || has(&raw_desc, "nộp lãi"))
        {
            return Ok(fix(
                &acc,
                "635",
                "Trả lãi vay: chi phí tài chính 635, không ghi giảm nợ gốc vay 341",
            ));
        }
        let walk_in = walk_in_bucket(partner)?;
        let supplier = truthy(partner)
            && !walk_in
            && (eq_literal(&get(partner, "type")?, "supplier")
                || to_number(&purchases_on331) > 0.0);
        let left = if is("331") {
            !supplier
        } else {
            is("334") && (!truthy(partner) || walk_in)
        };
        if left && commission(&desc) {
            let tail = if is("334") {
                "trả lương 334"
            } else {
                "trả nợ NCC 331"
            };
            return Ok(fix(
                &acc,
                "641",
                &format!(
                    "Chi hoa hồng/trích thầu cho thợ, thầu giới thiệu khách: chi phí bán hàng 641, không phải {tail}"
                ),
            ));
        }
        if is("331")
            && !supplier
            && (has(&desc, "hoc phi") || has(&desc, "ky tuc xa") || has(&desc, "dam cuoi"))
        {
            return Ok(fix(
                &acc,
                "1388",
                "Chi tiêu cá nhân của chủ (học phí, ký túc xá, đám cưới): không phải nợ NCC, không là chi phí được trừ — treo phải thu khác 1388 chờ chủ doanh nghiệp quyết định",
            ));
        }
        if is("331") && walk_in && operating_cost(&desc) {
            return Ok(fix(
                &acc,
                "642",
                "Chi phí vận hành (xăng dầu, điện thoại, internet, điện, nước): chi phí quản lý 642, không phải trả nợ NCC 331",
            ));
        }
        if !truthy(partner_id) {
            return Ok(Value::Null);
        }
        if is("341")
            && !has_loan_word
            && (has(&desc, "khong thu duoc") || has(&desc, "kho doi") || has(&desc, "xoa no"))
        {
            return Ok(fix(
                &acc,
                "642",
                "Xóa nợ phải thu không thu được: ghi chi phí quản lý (Nợ 642), không phải trả nợ vay 341. Cách đúng: lập Phiếu kế toán xóa nợ (Nợ 2293/642 / Có 131) ở tab Tài sản & dự phòng",
            ));
        }
        if is("131")
            && supplier
            && !truthy(&sales_on131)
            && (has(&desc, "mua hang")
                || has(&desc, "tien hang")
                || has(&desc, "nha cung cap")
                || bounded(&desc, "ncc", is_alnum))
        {
            return Ok(fix(
                &acc,
                "331",
                "Trả tiền mua hàng cho nhà cung cấp (đối tác là NCC, không có hóa đơn bán chịu): ghi giảm nợ phải trả 331, không phải 131",
            ));
        }
        if is("341")
            && !has_loan_word
            && !bank_like(partner, partner_id)
            && bounded(&desc, "no", is_alnum)
            && to_number(&purchases_on331) > 0.0
        {
            return Ok(fix(
                &acc,
                "331",
                "Trả nợ nhà cung cấp (đối tác có phiếu nhập ghi Có 331), không phải trả nợ vay 341",
            ));
        }
        if is("156") && to_number(&purchases_on331) > 0.0 {
            return Ok(fix(
                &acc,
                "331",
                "Thanh toán cho NCC đã có phiếu nhập ghi Có 331 — ghi Nợ 156 lần nữa sẽ tăng kho hai lần",
            ));
        }
        return Ok(Value::Null);
    }
    if eq_literal(kind, "receipt") {
        if !truthy(partner_id) {
            return Ok(Value::Null);
        }
        if is("341") && !has_loan_word && !bank_like(partner, partner_id) {
            return Ok(fix(
                &acc,
                "131",
                "Tiền khách trả (ngân hàng trong diễn giải chỉ là kênh chuyển khoản), không phải tiền vay 341",
            ));
        }
        let late =
            truthy(date) && truthy(&first_sale131) && less_than(date, &first_sale131) == Some(true);
        if is("511") && to_number(&sales_on131) > 0.0 && !late {
            return Ok(fix(
                &acc,
                "131",
                "Khách đã có hóa đơn bán chịu ghi Nợ 131 — thu tiền ghi Có 511 lần nữa làm doanh thu tăng hai lần",
            ));
        }
    }
    Ok(Value::Null)
}

/// Port of `suggestCashAccountFix` (`accounting-engine.js:304`).
pub fn suggest_cash_account_fix(
    r#type: Value,
    account: Value,
    description: Value,
    partner: Value,
    partner_id: Value,
    stats: Value,
    date: Value,
) -> Result<Value, String> {
    suggest_fix(
        &ordered(r#type),
        &ordered(account),
        &ordered(description),
        &ordered(partner),
        &ordered(partner_id),
        &ordered(stats),
        &ordered(date),
    )
}

/// `isBankChannelDescription` (`accounting-engine.js:369`).
fn bank_channel(description: &Value, partner: &Value, partner_id: &Value) -> bool {
    let desc = fold_text(description);
    if bounded(&desc, "tm", is_alnum)
        || bounded(&desc, "tien mat", is_alnum)
        || bounded(&desc, "vay", is_alnum)
    {
        return false;
    }
    bank_channel_ck(&desc)
        || bounded(&desc, "chuyen khoan", is_alnum)
        || bounded(&desc, "bidv", is_alnum)
        || bounded(&desc, "scb", is_alnum)
        || bounded(&desc, "unc", is_alnum)
        || (has(&desc, "sacombank") && !bank_like(partner, partner_id))
}

/// Port of `isBankChannelDescription` (`accounting-engine.js:369`).
pub fn is_bank_channel_description(
    description: Value,
    partner: Value,
    partner_id: Value,
) -> Result<Value, String> {
    Ok(Value::Bool(bank_channel(
        &ordered(description),
        &ordered(partner),
        &ordered(partner_id),
    )))
}

/// Port of `suggestCashVoucherAccountFixes` (`accounting-engine.js:377`).
pub fn suggest_cash_voucher_account_fixes(
    v: Value,
    partner: Value,
    stats: Value,
) -> Result<Value, String> {
    let (v, partner, stats) = (ordered(v), ordered(partner), ordered(stats));
    let kind = soft(&v, "type");
    if !truthy(&v)
        || (!eq_literal(&kind, "receipt") && !eq_literal(&kind, "payment"))
        || !soft(&v, "entries").is_array()
    {
        return Ok(Value::Array(Vec::new()));
    }
    let side = if eq_literal(&kind, "receipt") {
        "credit"
    } else {
        "debit"
    };
    let Value::Array(entries) = get(&v, "entries")? else {
        return Ok(Value::Array(Vec::new()));
    };
    let description = get(&v, "description")?;
    let partner_id = get(&v, "partnerId")?;
    let date = get(&v, "date")?;
    let mut out: Vec<Value> = Vec::new();
    for (index, e) in entries.iter().enumerate() {
        if !truthy(e) {
            continue;
        }
        let own_desc = get(e, "desc")?;
        let text = if truthy(&own_desc) {
            own_desc
        } else {
            description.clone()
        };
        let suggestion = suggest_fix(
            &kind,
            &get(e, side)?,
            &text,
            &partner,
            &partner_id,
            &stats,
            &date,
        )?;
        if !truthy(&suggestion) {
            continue;
        }
        let mut row = Map::new();
        for key in own_keys(&suggestion)? {
            js_set(&mut row, &key, get(&suggestion, &key)?);
        }
        js_set(&mut row, "index", num(index as f64));
        js_set(&mut row, "side", Value::String(side.to_string()));
        js_set(&mut row, "amount", num(or0(&get(e, "amount")?)));
        out.push(Value::Object(row));
    }
    Ok(Value::Array(out))
}

/// Port of `suggestBankChannelFixes` (`accounting-engine.js:391`).
pub fn suggest_bank_channel_fixes(v: Value, partner: Value) -> Result<Value, String> {
    let (v, partner) = (ordered(v), ordered(partner));
    let kind = soft(&v, "type");
    if !truthy(&v)
        || (!eq_literal(&kind, "receipt") && !eq_literal(&kind, "payment"))
        || !soft(&v, "entries").is_array()
    {
        return Ok(Value::Array(Vec::new()));
    }
    let side = if eq_literal(&kind, "receipt") {
        "debit"
    } else {
        "credit"
    };
    let Value::Array(entries) = get(&v, "entries")? else {
        return Ok(Value::Array(Vec::new()));
    };
    let description = get(&v, "description")?;
    let partner_id = get(&v, "partnerId")?;
    let mut out: Vec<Value> = Vec::new();
    for (index, e) in entries.iter().enumerate() {
        if !truthy(e) {
            continue;
        }
        if trim(&nullish_as_empty(&get(e, side)?)) != units("111").as_slice() {
            continue;
        }
        let own_desc = get(e, "desc")?;
        let text = if truthy(&own_desc) {
            own_desc
        } else {
            description.clone()
        };
        if !bank_channel(&text, &partner, &partner_id) {
            continue;
        }
        let mut row = Map::new();
        js_set(&mut row, "from", Value::String("111".into()));
        js_set(&mut row, "to", Value::String("112".into()));
        js_set(&mut row, "index", num(index as f64));
        js_set(&mut row, "side", Value::String(side.to_string()));
        js_set(&mut row, "amount", num(or0(&get(e, "amount")?)));
        js_set(&mut row, "reason", Value::String("Diễn giải nêu rõ chuyển khoản/ngân hàng: tiền qua TK ngân hàng 112, không qua quỹ 111. Sau khi sửa cần lập phiếu nộp tiền mặt vào ngân hàng (Nợ 112/Có 111) theo sổ phụ".into()));
        out.push(Value::Object(row));
    }
    Ok(Value::Array(out))
}

/// Port of `isHiddenOpeningAlias` (`accounting-engine.js:505`).
pub fn is_hidden_opening_alias(code: Value, standard: Value) -> Result<Value, String> {
    let (code, standard) = (ordered(code), ordered(standard));
    let text = s(&code);
    let source = text == units("244") || text == units("344");
    Ok(Value::Bool(!is_tt99_family(&standard) && source))
}

/// Port of `getOpeningBalanceForAccount` (`accounting-engine.js:509`).
pub fn get_opening_balance_for_account(
    initial_balances: Value,
    code: Value,
    standard: Value,
) -> Result<Value, String> {
    let (initial_balances, code, standard) =
        (ordered(initial_balances), ordered(code), ordered(standard));
    let all = if truthy(&initial_balances) {
        initial_balances
    } else {
        Value::Object(Map::new())
    };
    let key = units_str(&s(&code));
    let primary = get(&all, &key)?;
    let alias_key = if is_tt99_family(&standard) {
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

/// `computePartnerOpeningTotals` (`accounting-engine.js:528`).
fn partner_opening_totals(partners: &Value, openings: &Value) -> Result<(f64, f64), String> {
    let (mut customer, mut supplier) = (0.0, 0.0);
    let all = if truthy(openings) {
        openings.clone()
    } else {
        Value::Object(Map::new())
    };
    for p in iterable_or_empty_ref(partners, "(partners || []).forEach")? {
        if !truthy(p) {
            continue;
        }
        let op = get(&all, &units_str(&s(&get(p, "id")?)))?;
        if !truthy(&op) {
            continue;
        }
        let debit = or0(&get(&op, "debit")?);
        let credit = or0(&get(&op, "credit")?);
        if eq_literal(&get(p, "type")?, "supplier") {
            supplier += credit - debit;
        } else {
            customer += debit - credit;
        }
    }
    Ok((round_money2(customer), round_money2(supplier)))
}

/// Port of `computePartnerOpeningTotals` (`accounting-engine.js:528`).
pub fn compute_partner_opening_totals(partners: Value, openings: Value) -> Result<Value, String> {
    let (customer, supplier) = partner_opening_totals(&ordered(partners), &ordered(openings))?;
    let mut out = Map::new();
    js_set(&mut out, "customerNet", num(customer));
    js_set(&mut out, "supplierNet", num(supplier));
    Ok(Value::Object(out))
}

/// Port of `applyPartnerOpeningTotals` (`accounting-engine.js:545`).
///
/// The original changes `targetState` in place: this port takes it by `&mut` and must leave it as the original does. `record` keeps the arguments after each call and the output; `diff` compares both.
pub fn apply_partner_opening_totals(target_state: &mut Value) -> Result<Value, String> {
    js_order_deep(target_state);
    if !truthy(target_state)
        || !truthy(&soft(target_state, "initialBalances"))
        || !truthy(&soft(target_state, "partnerOpeningBalances"))
    {
        return Ok(Value::Bool(false));
    }
    let (customer, supplier) = partner_opening_totals(
        &get(target_state, "partners")?,
        &get(target_state, "partnerOpeningBalances")?,
    )?;
    let mut changed = false;
    for (code, net, positive, negative) in [
        ("131", customer, "debit", "credit"),
        ("331", supplier, "credit", "debit"),
    ] {
        let balances = get(target_state, "initialBalances")?;
        let ib = get(&balances, code)?;
        if !truthy(&ib) {
            continue;
        }
        let kind = if net >= 0.0 { positive } else { negative };
        let balance = net.abs();
        if eq_literal(&get(&ib, "type")?, kind)
            && (or0(&get(&ib, "balance")?) - balance).abs() < 0.005
        {
            continue;
        }
        let mut row = Map::new();
        for key in own_keys(&ib)? {
            js_set(&mut row, &key, get(&ib, &key)?);
        }
        js_set(&mut row, "type", Value::String(kind.to_string()));
        js_set(&mut row, "balance", num(balance));
        if let Value::Object(map) = target_state
            && let Some(Value::Object(target)) = map.get_mut("initialBalances")
        {
            js_set(target, code, Value::Object(row));
        }
        changed = true;
    }
    Ok(Value::Bool(changed))
}

/// Port of `partnerOpeningTotalsInputKey` (`accounting-engine.js:564`).
pub fn partner_opening_totals_input_key(st: Value) -> Result<Value, String> {
    let st = ordered(st);
    if !truthy(&st) {
        return Ok(Value::String(String::new()));
    }
    let openings = get(&st, "partnerOpeningBalances")?;
    let openings = if truthy(&openings) {
        openings
    } else {
        Value::Object(Map::new())
    };
    let mut parts: Vec<Value> = Vec::new();
    let all_partners = get_ref(&st, "partners")?;
    for p in iterable_or_empty_ref(&all_partners, "(st.partners || []).forEach")? {
        if !truthy(p) {
            continue;
        }
        let key = units_str(&s(&get(p, "id")?));
        let op = get(&openings, &key)?;
        if !truthy(&op) {
            continue;
        }
        let row = Value::Array(vec![
            Value::String(key),
            Value::String(
                if eq_literal(&get(p, "type")?, "supplier") {
                    "S"
                } else {
                    "C"
                }
                .into(),
            ),
            num(or0(&get(&op, "debit")?)),
            num(or0(&get(&op, "credit")?)),
        ]);
        let text = json_stringify(&row)?.unwrap_or_default();
        parts.push(str_value(&text));
    }
    sort_default(&mut parts);
    let mut out = Units::new();
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            out.push(u16::from(b','));
        }
        out.extend(s(part));
    }
    Ok(str_value(&out))
}

/// `vatRateKey` (`accounting-engine.js:581`).
fn vat_rate_key_of(rate: &Value) -> Units {
    let text = upper(trim(&nullish_as_empty(rate)));
    if text == units("KCT") || text == units("KKKNT") {
        return text;
    }
    units(&js::number_to_string(n_or0(to_number(&str_value(&text)))))
}

/// Port of `vatRateKey` (`accounting-engine.js:581`).
pub fn vat_rate_key(rate: Value) -> Result<Value, String> {
    Ok(str_value(&vat_rate_key_of(&ordered(rate))))
}

/// Port of `computeVatBreakdown` (`accounting-engine.js:587`).
pub fn compute_vat_breakdown(items: Value, default_rate: Value) -> Result<Value, String> {
    let (items, default_rate) = (ordered(items), ordered(default_rate));
    let mut breakdown: Map<String, Value> = Map::new();
    let mut subtotal = 0.0;
    let mut tax = 0.0;
    for item in iterable_or_empty_ref(&items, "(items || []).forEach")? {
        if !truthy(item) {
            continue;
        }
        let own_rate = get(item, "vatRate")?;
        let own = !is_nullish(&own_rate) && !eq_literal(&own_rate, "");
        let key = units_str(&vat_rate_key_of(if own {
            &own_rate
        } else {
            &default_rate
        }));
        let amount = or0(&get(item, "amount")?);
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

/// Port of `getAccountTurnover` (`accounting-engine.js:636`).
pub fn get_account_turnover(
    st: Value,
    code: Value,
    from: Value,
    to: Value,
) -> Result<Value, String> {
    let (st, code, from, to) = (ordered(st), ordered(code), ordered(from), ordered(to));
    let prefix = trim(&nullish_as_empty(&code)).to_vec();
    let matches = |c: &[u16]| c.starts_with(prefix.as_slice());
    let (before_net, debit, credit) = sum_account_movements(&st, &matches, &from, &to)?;
    let close_net = before_net + debit - credit;
    let mut out = Map::new();
    js_set(
        &mut out,
        "openDebit",
        num(round_money2(math_max(before_net, 0.0))),
    );
    js_set(
        &mut out,
        "openCredit",
        num(round_money2(math_max(-before_net, 0.0))),
    );
    js_set(&mut out, "debit", num(round_money2(debit)));
    js_set(&mut out, "credit", num(round_money2(credit)));
    js_set(
        &mut out,
        "closeDebit",
        num(round_money2(math_max(close_net, 0.0))),
    );
    js_set(
        &mut out,
        "closeCredit",
        num(round_money2(math_max(-close_net, 0.0))),
    );
    Ok(Value::Object(out))
}

/// Port of `buildPeriodCloseEntries` (`accounting-engine.js:732`).
pub fn build_period_close_entries(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    let mut ledger = create_close_ledger(&st)?;
    let limit = if truthy(&to) { s(&to) } else { Units::new() };
    let mut picked: Vec<Value> = Vec::new();
    let all = soft_ref(&st, "vouchers");
    for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).filter")? {
        if !truthy(v) || !soft(v, "entries").is_array() {
            continue;
        }
        let read = soft(v, "date");
        let day = if truthy(&read) {
            s(&read)
        } else {
            Units::new()
        };
        if truthy(&to) && units_gt(&day, &to) {
            continue;
        }
        if eq_literal(&soft(v, "type"), "period_close") && day >= limit {
            continue;
        }
        picked.push(v.clone());
    }
    sort_vouchers(&mut picked);
    for v in &picked {
        ledger.post(v)?;
    }
    ledger.close(&from, &to)
}

/// Port of `isVoucherInLockedPeriod` (`accounting-engine.js:745`).
pub fn is_voucher_in_locked_period(st: Value, v: Value) -> Result<Value, String> {
    let (st, v) = (ordered(st), ordered(v));
    let read = soft(&st, "lockedThrough");
    let lock = if truthy(&read) {
        s(&read)
    } else {
        Units::new()
    };
    if !is_iso_day(&lock) || !truthy(&v) {
        return Ok(Value::Bool(false));
    }
    let kind = get(&v, "type")?;
    if eq_literal(&kind, "sales_quotation") || eq_literal(&kind, "purchase_order") {
        return Ok(Value::Bool(false));
    }
    // A missing or malformed date posts before every period, so it counts as locked.
    let date = get(&v, "date")?;
    let day: Units = if truthy(&date) {
        s(&date).into_iter().take(10).collect()
    } else {
        Units::new()
    };
    Ok(Value::Bool(!is_iso_day(&day) || day <= lock))
}

/// One unsettled purchase invoice or cash advance in the FIFO queue of a supplier.
struct Open {
    voucher: Value,
    pid: String,
    cash: bool,
    remaining: f64,
}

/// Port of `getNonDeductibleCashSettlements` (`accounting-engine.js:755`).
pub fn get_non_deductible_cash_settlements(st: Value) -> Result<Value, String> {
    let st = ordered(st);
    let resolver = create_state_voucher_partner_resolver(&st)?;
    let mut opening_credit: HashMap<String, f64> = HashMap::new();
    let all_partners = soft_ref(&st, "partners");
    for p in iterable_or_empty_ref(&all_partners, "((st && st.partners) || []).forEach")? {
        if !truthy(p) || !eq_literal(&get(p, "type")?, "supplier") {
            continue;
        }
        // Read once a partner, as the source does, but borrowed: on a real book this map holds
        // an entry per partner and copying it here would copy it once per partner.
        let openings = get_ref(&st, "partnerOpeningBalances")?;
        let empty = Value::Object(Map::new());
        let openings = if truthy(&openings) {
            &*openings
        } else {
            &empty
        };
        let op = get(openings, &units_str(&s(&get(p, "id")?)))?;
        if !truthy(&op) {
            continue;
        }
        let net = or0(&get(&op, "credit")?) - or0(&get(&op, "debit")?);
        opening_credit.insert(units_str(&s(&get(p, "id")?)), math_max(net, 0.0));
    }

    let mut invoices: HashMap<String, Vec<Open>> = HashMap::new();
    let mut advances: HashMap<String, Vec<Open>> = HashMap::new();
    let mut out: Vec<Value> = Vec::new();

    let all = soft_ref(&st, "vouchers");
    let mut picked: Vec<Value> = iterable_or_empty_ref(&all, "((st && st.vouchers) || []).filter")?
        .iter()
        .filter(|v| truthy(v) && soft(v, "entries").is_array())
        .cloned()
        .collect();
    sort_vouchers(&mut picked);

    for v in &picked {
        let pid = units_str(&resolver.resolve(v)?);
        if pid.is_empty() {
            continue;
        }
        invoices.entry(pid.clone()).or_default();
        advances.entry(pid.clone()).or_default();
        let Value::Array(entries) = get(v, "entries")? else {
            continue;
        };
        if eq_literal(&get(v, "type")?, "purchase") {
            let mut credit = 0.0;
            for e in &entries {
                if truthy(e) && nullish_or_empty_starts_with(&get(e, "credit")?, "331") {
                    credit += or0(&get(e, "amount")?);
                }
            }
            if credit <= 0.0 || credit.is_nan() {
                continue;
            }
            let mut invoice = Open {
                voucher: v.clone(),
                pid: pid.clone(),
                cash: false,
                remaining: credit,
            };
            let queue = advances.entry(pid.clone()).or_default();
            let mut used_cash: Vec<(Value, f64)> = Vec::new();
            invoice.remaining = settle(queue, credit, &mut |advance, used| {
                if advance.cash {
                    used_cash.push((advance.voucher.clone(), used));
                }
            });
            for (payment, used) in used_cash {
                record_settlement(&mut out, &invoice, &payment, used)?;
            }
            if invoice.remaining > 0.0 {
                invoices.entry(pid.clone()).or_default().push(invoice);
            }
            continue;
        }
        for e in &entries {
            if !truthy(e) || !nullish_or_empty_starts_with(&get(e, "debit")?, "331") {
                continue;
            }
            let cash = nullish_or_empty_starts_with(&get(e, "credit")?, "111");
            let mut left = or0(&get(e, "amount")?);
            let held = opening_credit.get(&pid).copied().unwrap_or(0.0);
            let from_opening = math_min(n_or0(held), left);
            opening_credit.insert(pid.clone(), n_or0(held) - from_opening);
            let queue = invoices.entry(pid.clone()).or_default();
            let mut touched: Vec<(Value, String, f64)> = Vec::new();
            left = settle(queue, left - from_opening, &mut |invoice, used| {
                if cash {
                    touched.push((invoice.voucher.clone(), invoice.pid.clone(), used));
                }
            });
            for (invoice, inv_pid, used) in touched {
                let holder = Open {
                    voucher: invoice,
                    pid: inv_pid,
                    cash: false,
                    remaining: 0.0,
                };
                record_settlement(&mut out, &holder, v, used)?;
            }
            if left > 0.0 {
                advances.entry(pid.clone()).or_default().push(Open {
                    voucher: v.clone(),
                    pid: pid.clone(),
                    cash,
                    remaining: left,
                });
            }
        }
    }
    Ok(Value::Array(out))
}

/// `String(value || "").startsWith(prefix)`.
fn nullish_or_empty_starts_with(value: &Value, prefix: &str) -> bool {
    let text = if truthy(value) {
        s(value)
    } else {
        Units::new()
    };
    jsx::units_start_with(&text, prefix)
}

/// `settle(queue, amount, onUse)` (`accounting-engine.js:770`).
fn settle(queue: &mut Vec<Open>, amount: f64, on_use: &mut dyn FnMut(&Open, f64)) -> f64 {
    let mut left = amount;
    while left > 0.0 && !queue.is_empty() {
        let used = math_min(queue[0].remaining, left);
        queue[0].remaining -= used;
        left -= used;
        if used > 0.0 {
            on_use(&queue[0], used);
        }
        if queue[0].remaining <= 0.0 {
            queue.remove(0);
        }
    }
    left
}

/// `record(inv, pay, amount)` (`accounting-engine.js:763`).
fn record_settlement(
    out: &mut Vec<Value>,
    invoice: &Open,
    payment: &Value,
    amount: f64,
) -> Result<(), String> {
    let v = &invoice.voucher;
    let threshold = cash_threshold(&get(v, "date")?)?;
    let total = or0(&get(v, "totalAmount")?);
    let tax = or0(&get(v, "taxAmount")?);
    let Some(threshold) = threshold else {
        return Ok(());
    };
    if total < threshold || tax <= 0.0 || tax.is_nan() || truthy(&get(v, "vatNonDeductible")?) {
        return Ok(());
    }
    let mut row = Map::new();
    js_set(&mut row, "paymentId", get(payment, "id")?);
    js_set(&mut row, "paymentDate", get(payment, "date")?);
    js_set(&mut row, "purchaseId", get(v, "id")?);
    js_set(&mut row, "partnerId", Value::String(invoice.pid.clone()));
    js_set(&mut row, "amount", num(amount));
    js_set(&mut row, "vat", num(math_round(tax * amount / total)));
    out.push(Value::Object(row));
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    fn nfc_hex(text: &str) -> Vec<u32> {
        nfd::nfc(&code_points(&units(text)))
    }

    /// `Number(x.toFixed(3))` in node, for the values where a tie or a magnitude rule bites.
    #[test]
    fn to_fixed_3_matches_node() {
        for (input, want) in [
            (0.0625, 0.063),
            (-0.0625, -0.063),
            (0.9375, 0.938),
            (1.9375, 1.938),
            (10.0625, 10.063),
            (0.3125, 0.313),
            (123_456_789.062_5, 123_456_789.063),
            (0.1, 0.1),
            (-0.1, -0.1),
            (1.0 / 3.0, 0.333),
            (2.5, 2.5),
            (-2.5, -2.5),
            (0.0005, 0.001),
            (1e21, 1e21),
            (-1e21, -1e21),
            (f64::INFINITY, f64::INFINITY),
        ] {
            assert_eq!(to_fixed_3(input), want, "toFixed(3) of {input}");
        }
        assert!(to_fixed_3(f64::NAN).is_nan());
        assert!(to_fixed_3(-0.0001).is_sign_negative());
        assert!(!to_fixed_3(-0.0).is_sign_negative());
    }

    /// `String.prototype.normalize("NFC")`, which only `suggestCashAccountFix` needs.
    #[test]
    fn nfc_matches_node() {
        assert_eq!(nfc_hex("tra\u{0309} la\u{0303}i"), nfc_hex("trả lãi"));
        assert_eq!(
            nfc_hex("trả lãi"),
            vec![0x74, 0x72, 0x1EA3, 0x20, 0x6C, 0xE3, 0x69]
        );
        assert_eq!(
            nfc_hex("nộp lãi"),
            vec![0x6E, 0x1ED9, 0x70, 0x20, 0x6C, 0xE3, 0x69]
        );
        assert_eq!(nfc_hex("lại"), vec![0x6C, 0x1EA1, 0x69]);
        // A + ring, a + circumflex + grave, and a Hangul L/V/T triple.
        assert_eq!(nfc_hex("A\u{030A}"), vec![0xC5]);
        assert_eq!(nfc_hex("a\u{0302}\u{0300}"), vec![0x1EA7]);
        assert_eq!(nfc_hex("\u{1100}\u{1161}\u{11A8}"), vec![0xAC01]);
        // U+212B (angstrom sign) decomposes to the same pair as U+00C5 and must not win it.
        assert_eq!(nfc_hex("\u{212B}"), vec![0xC5]);
        // A combining mark after the needle composes with it, so "lại" is no longer present.
        assert_eq!(nfc_hex("la\u{0323}i\u{0300}"), vec![0x6C, 0x1EA1, 0xEC]);
    }

    /// `foldAccountingText`, which lowercases before it strips.
    #[test]
    fn fold_strips_tones_and_d() {
        let folded = fold_text(&Value::String("Trả Lãi Vay ĐỏĐ".into()));
        assert_eq!(units_str(&folded), "tra lai vay dod");
    }
}
