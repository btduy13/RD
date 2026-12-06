//! The Rust port of `tax-reports-core.js`.
//!
//! Work in progress scaffold: copied helpers first, then the unit itself.

#![forbid(unsafe_code)]

mod jsx;

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{Map, Value, json};

use crate::js;
use jsx::{
    array_index, bigint_marker, date_marker, eq_literal, for_each_values, get, get_if_truthy,
    get_ref, is_nullish, is_undefined, iterable_or_empty_ref, js_delete, js_set, js_string,
    math_max, num_marker, object_tag, own_keys, plain_object, read_of, same_value_zero,
    sort_default, starts_with, strict_eq, string_units, svz_key, to_number, to_string_units,
    truthy, type_error, undefined, undefined_ref, units_start_with, units_str,
};

type Units = Vec<u16>;

// ---- copied from debts-core-rs/src/port.rs ----------------------------------------------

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

// ---- copied from accounting-engine-rs/src/port.rs ----------------------------------------------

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

// ---- copied from debts-core-rs/src/port.rs ----------------------------------------------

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

/// `soft`, lending the value instead of copying it. The state's `vouchers` is most of the state,
/// and the source only ever walks it.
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

#[derive(Default)]
struct JsSet {
    items: Vec<Value>,
    keys: HashSet<String>,
}

impl JsSet {
    fn has(&self, v: &Value) -> bool {
        svz_key(v).is_some_and(|k| self.keys.contains(&k))
    }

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

    fn size(&self) -> usize {
        self.items.len()
    }
}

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

fn eq_text(v: &Value, literal: &str) -> bool {
    string_units(v).is_some_and(|u| u.iter().copied().eq(literal.encode_utf16()))
}

const UNMATCHED_PARTNER_ID: &str = "__UNMATCHED__";

const AUDIT_VOUCHER_TYPES: [&str; 6] = [
    "sales",
    "purchase",
    "receipt",
    "payment",
    "sales_return",
    "purchase_return",
];

fn audit_voucher(v: &Value) -> Result<bool, String> {
    if truthy(&get(v, "partnerId")?) {
        return Ok(true);
    }
    let type_read = get(v, "type")?;
    Ok(AUDIT_VOUCHER_TYPES
        .iter()
        .any(|name| same_value_zero(&type_read, &text_value(name))))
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
fn infer_partner_debt_role(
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

/// `st[key]` as a handle the callback can write through.
fn get_mut<'a>(st: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match st {
        Value::Object(o) => o.get_mut(key),
        _ => None,
    }
}

/// `partnerDebtBalances` (`debts-core.js:392`).
///
/// The original changes `st` in place through `voucherDebtEntries`: this port takes it by `&mut`
/// and must leave it as the original does, the paths that throw afterwards included.
fn partner_debt_balances(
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

    for p in for_each(&get(st, "partners")?, "st.partners")? {
        let id = get(&p, "id")?;
        partner_ids.add(id.clone());
        let opening = {
            let read = get(&get(st, "partnerOpeningBalances")?, &units_str(&s(&id)))?;
            if truthy(&read) {
                read
            } else {
                let mut d = Map::new();
                js_set(&mut d, "debit", num(0.0));
                js_set(&mut d, "credit", num(0.0));
                Value::Object(d)
            }
        };
        let p_type = get(&p, "type")?;
        let mut row = Map::new();
        js_set(&mut row, "id", id.clone());
        js_set(&mut row, "name", get(&p, "name")?);
        js_set(&mut row, "type", p_type.clone());
        // The declared type, kept so the tabs stay put when activity turns `type` into "both".
        js_set(&mut row, "declaredType", p_type);
        js_set(&mut row, "address", val_or_empty(get(&p, "address")?));
        js_set(&mut row, "taxCode", val_or_empty(get(&p, "taxCode")?));
        js_set(&mut row, "phone", val_or_empty(get(&p, "phone")?));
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

fn kpi_receivable_row(d: &Value) -> Result<Value, String> {
    if !strict_eq(&get(d, "type")?, &text_value("supplier")) {
        return Ok(Value::Bool(true));
    }
    get(d, "has131")
}

/// `getDebtKpiParts` (`debts-core.js:681`).
fn get_debt_kpi_parts(d: Value) -> Result<Value, String> {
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

// ---- copied from debts-core-rs/src/port.rs ----------------------------------------------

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

// ---- copied from accounting-engine-rs/src/port.rs ----------------------------------------------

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
    // Every read here only looks: `getAccountTurnover` asks for one account code after another on
    // the same state, so copying a subtree would copy it once per code.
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
}

/// `vatRateKey` (`accounting-engine.js:581`).
fn vat_rate_key_of(rate: &Value) -> Units {
    let text = upper(trim(&nullish_as_empty(rate)));
    if text == units("KCT") || text == units("KKKNT") {
        return text;
    }
    units(&js::number_to_string(n_or0(to_number(&str_value(&text)))))
}

/// Port of `getAccountTurnover` (`accounting-engine.js:636`), on arguments the caller has already
/// put in JS own-key order and which it only reads. Both callers hold one state and ask for one
/// account code after another; lending the state is what keeps that from copying it per code.
fn account_turnover(st: &Value, code: &Value, from: &Value, to: &Value) -> Result<Value, String> {
    let prefix = trim(&nullish_as_empty(code)).to_vec();
    let matches = |c: &[u16]| c.starts_with(prefix.as_slice());
    let (before_net, debit, credit) = sum_account_movements(st, &matches, from, to)?;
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

// ---- copied from chart-of-accounts-rs/src/port.rs ----------------------------------------------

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

struct Chart {
    json: Value,
    index: HashMap<String, usize>,
    /// (code, parent, optional) per row, in source order.
    rows: Vec<(String, Option<String>, bool)>,
    names: Vec<String>,
}

/// Port of `parseChartLines` (`chart-of-accounts.js:341`).
fn parse_chart_lines(text: &str) -> Chart {
    let raw: Vec<(String, &str, &str)> = text
        .trim()
        .split('\n')
        .map(|line| {
            let mut parts = line.split('|');
            let raw_code = parts.next().unwrap_or("");
            (
                raw_code.to_string(),
                parts.next().unwrap_or(""),
                parts.next().unwrap_or(""),
            )
        })
        .collect();
    let codes: Vec<String> = raw
        .iter()
        .map(|(c, _, _)| c.replace(['*', '!'], ""))
        .collect();
    let mut chart = Chart {
        json: Value::Null,
        index: HashMap::new(),
        rows: Vec::new(),
        names: Vec::new(),
    };
    let mut out = Vec::new();
    for ((raw_code, name, nature), code) in raw.iter().zip(&codes) {
        let nature = match *nature {
            "D" => "debit",
            "C" => "credit",
            _ => "both",
        };
        let mut parent = None;
        for len in (3..code.len()).rev() {
            if codes.iter().any(|c| c == &code[..len]) {
                parent = Some(code[..len].to_string());
                break;
            }
        }
        let mut row = Map::new();
        row.insert("code".into(), json!(code));
        row.insert("name".into(), json!(name));
        row.insert("nature".into(), json!(nature));
        row.insert("parent".into(), json!(parent));
        row.insert("level".into(), json!(code.len() as i64 - 2));
        let optional = raw_code.contains('*');
        if optional {
            row.insert("optional".into(), json!(true));
        }
        if raw_code.contains('!') {
            row.insert("hidden".into(), json!(true));
        }
        out.push(Value::Object(row));
        chart.index.insert(code.clone(), chart.rows.len());
        chart.rows.push((code.clone(), parent, optional));
        chart.names.push(name.to_string());
    }
    chart.json = Value::Array(out);
    chart
}

fn charts() -> &'static (Chart, Chart) {
    static CHARTS: OnceLock<(Chart, Chart)> = OnceLock::new();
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

/// Port of `getChartOfAccounts` (`chart-of-accounts.js:368`).
fn get_chart_of_accounts(std: Value) -> Result<Value, String> {
    Ok(chart_for(&std).json.clone())
}

// ---- copied from tax-rules-rs/src/port.rs ----------------------------------------------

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
            // INFALLIBLE: the expression matched above is a `json!([...])` literal, so it is
            // always `Value::Array`; the source has no corresponding failure either.
            unreachable!("a json! array")
        };
        rules
    })
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// JS `String(value)` as UTF-16 code units, for the plain values a call can carry.
fn js_string_units(value: &Value) -> Vec<u16> {
    if let Some(u) = js::string_units(value) {
        return u;
    }
    if let Some(n) = js::as_number(value) {
        return units(&js::number_to_string(n));
    }
    match value {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        Value::Array(items) => {
            let mut out = Vec::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                if !item.is_null() && !js::is_undefined(item) {
                    out.extend(js_string_units(item));
                }
            }
            out
        }
        _ if js::is_undefined(value) => units("undefined"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$bigint") => {
            units(o.get("$bigint").and_then(Value::as_str).unwrap_or_default())
        }
        Value::Object(o) if o.len() == 1 && o.contains_key("$map") => object_tag("Map"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$set") => object_tag("Set"),
        _ => object_tag("Object"),
    }
}

/// `toRuleDate`: a `Date` as its local day, anything else as the first 10 UTF-16 units of
/// `String(date ?? "")`.
fn to_rule_date(date: &Value) -> Result<Vec<u16>, String> {
    if let Some(iso) = date
        .as_object()
        .filter(|o| o.len() == 1)
        .and_then(|o| o.get("$date"))
    {
        return date_local_ymd(iso);
    }
    let all = if date.is_null() || js::is_undefined(date) {
        Vec::new()
    } else {
        js_string_units(date)
    };
    Ok(all.into_iter().take(10).collect())
}

fn date_local_ymd(iso: &Value) -> Result<Vec<u16>, String> {
    let iso = iso.as_str().unwrap_or("Invalid");
    if iso == "Invalid" {
        return Ok(units("NaN-NaN-NaN"));
    }
    let millis = parse_iso_millis(iso).ok_or_else(|| format!("TypeError: bad date {iso}"))?;
    // `getFullYear`/`getMonth`/`getDate` read in Asia/Saigon, whose offset has history
    // (`core/rust/RULES.md` rule 11), so a pre-1976 date is not a fixed +7 away from UTC.
    let offset = saigon_offset_at(millis as f64);
    let (y, m, d) = civil_from_days((millis + offset).div_euclid(86_400_000));
    Ok(units(&format!("{y}-{m:02}-{d:02}")))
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
    let s: i64 = t.next()?.parse().ok()?;
    let ms: i64 = ms.parse().ok()?;
    let days = days_from_civil(sign * y, m, d);
    Some((((days * 24 + h) * 60 + mi) * 60 + s) * 1000 + ms)
}

/// A rule's `from` or `to`; `None` when the source's `!r.from` holds (null or empty).
fn bound(rule: &Value, field: &str) -> Option<Vec<u16>> {
    rule.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(units)
}

/// Port of `getTaxRule` (`tax-rules.js:119`).
fn get_tax_rule(key: Value, date: Value) -> Result<Value, String> {
    let d = to_rule_date(&date)?;
    let Some(key) = js::string_units(&key) else {
        return Ok(Value::Null);
    };
    let found = tax_rules().iter().find(|r| {
        r.get("key").and_then(Value::as_str).map(units).as_ref() == Some(&key)
            && bound(r, "from").is_none_or(|from| from <= d)
            && bound(r, "to").is_none_or(|to| d <= to)
    });
    Ok(found.cloned().unwrap_or(Value::Null))
}

// ---- copied from utils-core-rs/src/port.rs ----------------------------------------------

fn is_ascii_digit(unit: u16) -> bool {
    (0x30..=0x39).contains(&unit)
}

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

// ================================================================= Asia/Saigon and Date.parse

/// Asia/Saigon as node's ICU knows it: `(first UTC instant of the segment, offset east in ms)`.
/// The zone is UTC+7 today but was not always, so `core/rust/RULES.md` rule 11 forbids a fixed
/// offset wherever a result can depend on it, and `Date.parse` of a local date-time can.
/// The first segment runs from the beginning of time; LMT and PLMT share one offset, +7:06:30.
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

/// `UTC(t)`: a local wall-clock time as an instant. An ambiguous local time takes the earliest
/// instant, and a skipped one the offset in force before the transition, which is the same rule.
fn saigon_utc_from_local(local_ms: f64) -> f64 {
    for (i, (start, offset)) in SAIGON.iter().enumerate() {
        let t = local_ms - *offset as f64;
        let end = SAIGON.get(i + 1).map_or(f64::INFINITY, |(next, _)| *next);
        if t >= *start && t < end {
            return t;
        }
    }
    for i in 1..SAIGON.len() {
        let (start, offset) = SAIGON[i];
        let before = SAIGON[i - 1].1;
        if local_ms >= start + before as f64 && local_ms < start + offset as f64 {
            return local_ms - before as f64;
        }
    }
    local_ms - SAIGON[SAIGON.len() - 1].1 as f64
}

/// `TimeClip`.
fn time_clip(t: f64) -> f64 {
    if !t.is_finite() || t.abs() > MAX_TIME {
        return f64::NAN;
    }
    let i = t.trunc();
    if i == 0.0 { 0.0 } else { i }
}

// ---- V8's date parser (`v8/src/date/dateparser-inl.h`), which `Date.parse` runs ----
//
// It tries the ES5 Date Time String Format first and falls back to the legacy scanner, which is
// what accepts `2026/1/1`, `Jan 1 2026` and `Date.prototype.toString` output. A date-only ISO
// string is UTC; everything else with no offset is local, hence the table above.

/// `DateParser::kNone`, which is `kMaxInt` and so never a real field value.
const DP_NONE: i32 = i32::MAX;

#[derive(Clone, Copy, PartialEq, Eq)]
enum KwType {
    MonthName,
    AmPm,
    TimeZoneName,
    TimeSeparator,
    Invalid,
}

/// `DateParser::KeywordTable::array`: three lowercase letters, a type and a value.
const DP_KEYWORDS: [(&[u8; 3], KwType, i32); 27] = [
    (b"jan", KwType::MonthName, 1),
    (b"feb", KwType::MonthName, 2),
    (b"mar", KwType::MonthName, 3),
    (b"apr", KwType::MonthName, 4),
    (b"may", KwType::MonthName, 5),
    (b"jun", KwType::MonthName, 6),
    (b"jul", KwType::MonthName, 7),
    (b"aug", KwType::MonthName, 8),
    (b"sep", KwType::MonthName, 9),
    (b"oct", KwType::MonthName, 10),
    (b"nov", KwType::MonthName, 11),
    (b"dec", KwType::MonthName, 12),
    (b"am\0", KwType::AmPm, 0),
    (b"pm\0", KwType::AmPm, 12),
    (b"ut\0", KwType::TimeZoneName, 0),
    (b"utc", KwType::TimeZoneName, 0),
    (b"z\0\0", KwType::TimeZoneName, 0),
    (b"gmt", KwType::TimeZoneName, 0),
    (b"cdt", KwType::TimeZoneName, -5),
    (b"cst", KwType::TimeZoneName, -6),
    (b"edt", KwType::TimeZoneName, -4),
    (b"est", KwType::TimeZoneName, -5),
    (b"mdt", KwType::TimeZoneName, -6),
    (b"mst", KwType::TimeZoneName, -7),
    (b"pdt", KwType::TimeZoneName, -7),
    (b"pst", KwType::TimeZoneName, -8),
    (b"t\0\0", KwType::TimeSeparator, 0),
];

/// A word longer than the three-letter prefix only matches a month name.
fn dp_lookup(pre: [u32; 3], len: usize) -> (KwType, i32) {
    for (chars, kind, value) in DP_KEYWORDS {
        if (0..3).all(|j| pre[j] == u32::from(chars[j])) && (len <= 3 || kind == KwType::MonthName)
        {
            return (kind, value);
        }
    }
    (KwType::Invalid, 0)
}

/// `WhiteSpace`, which the word scanner stops on. `U+2028` and `U+2029` are line terminators and
/// not in it, and both sit above `A`, so they start a word rather than separate one.
fn dp_is_white_space(c: u16) -> bool {
    matches!(
        c,
        0x09 | 0x0B | 0x0C | 0x20 | 0xA0 | 0x1680 | 0x2000
            ..=0x200A | 0x202F | 0x205F | 0x3000 | 0xFEFF
    )
}

/// `WhiteSpace` or `LineTerminator`, which `SkipWhiteSpace` takes.
fn dp_is_space_or_line(c: u16) -> bool {
    dp_is_white_space(c) || matches!(c, 0x0A | 0x0D | 0x2028 | 0x2029)
}

#[derive(Clone, Copy)]
enum DpToken {
    EndOfInput,
    Number {
        n: i32,
        length: usize,
    },
    Symbol(u8),
    Keyword {
        kind: KwType,
        value: i32,
        length: usize,
    },
    WhiteSpace,
    Unknown,
}

struct DpScanner<'a> {
    text: &'a [u16],
    pos: usize,
    next: DpToken,
}

impl<'a> DpScanner<'a> {
    fn new(text: &'a [u16]) -> Self {
        let mut sc = Self {
            text,
            pos: 0,
            next: DpToken::EndOfInput,
        };
        sc.next = sc.scan();
        sc
    }

    fn ch(&self) -> u16 {
        self.text.get(self.pos).copied().unwrap_or(0)
    }

    fn is_end(&self) -> bool {
        self.pos >= self.text.len()
    }

    /// `InputReader::ReadUnsignedNumeral`: leading zeros are skipped, only nine digits count
    /// towards the value, and the length is every character read.
    fn read_numeral(&mut self) -> (i32, usize) {
        let start = self.pos;
        while !self.is_end() && self.ch() == u16::from(b'0') {
            self.pos += 1;
        }
        let (mut n, mut i) = (0_i32, 0);
        while !self.is_end() && (48..=57).contains(&self.ch()) {
            if i < 9 {
                n = n * 10 + i32::from(self.ch()) - 48;
            }
            i += 1;
            self.pos += 1;
        }
        (n, self.pos - start)
    }

    /// `InputReader::SkipParentheses`.
    fn skip_parentheses(&mut self) -> bool {
        if self.is_end() || self.ch() != u16::from(b'(') {
            return false;
        }
        let mut balance = 0_i32;
        loop {
            if self.ch() == u16::from(b')') {
                balance -= 1;
            } else if self.ch() == u16::from(b'(') {
                balance += 1;
            }
            self.pos += 1;
            if balance <= 0 || self.is_end() {
                break;
            }
        }
        true
    }

    fn scan(&mut self) -> DpToken {
        if self.is_end() {
            return DpToken::EndOfInput;
        }
        if (48..=57).contains(&self.ch()) {
            let (n, length) = self.read_numeral();
            return DpToken::Number { n, length };
        }
        for sym in *b":-+.)" {
            if self.ch() == u16::from(sym) {
                self.pos += 1;
                return DpToken::Symbol(sym);
            }
        }
        if self.ch() >= 65 && !dp_is_white_space(self.ch()) {
            let start = self.pos;
            let mut pre = [0_u32; 3];
            let mut j = 0;
            while !self.is_end() && self.ch() >= 65 && !dp_is_white_space(self.ch()) {
                if j < 3 {
                    pre[j] = u32::from(self.ch()) | 0x20;
                }
                j += 1;
                self.pos += 1;
            }
            let length = self.pos - start;
            let (kind, value) = dp_lookup(pre, length);
            return DpToken::Keyword {
                kind,
                value,
                length,
            };
        }
        if dp_is_space_or_line(self.ch()) {
            self.pos += 1;
            return DpToken::WhiteSpace;
        }
        if self.skip_parentheses() {
            return DpToken::Unknown;
        }
        self.pos += 1;
        DpToken::Unknown
    }

    fn peek(&self) -> DpToken {
        self.next
    }

    fn take(&mut self) -> DpToken {
        let t = self.next;
        if !matches!(t, DpToken::EndOfInput) {
            self.next = self.scan();
        }
        t
    }

    fn skip_symbol(&mut self, sym: u8) -> bool {
        if matches!(self.next, DpToken::Symbol(c) if c == sym) {
            self.take();
            return true;
        }
        false
    }
}

fn dp_is_number(t: DpToken) -> bool {
    matches!(t, DpToken::Number { .. })
}

fn dp_fixed_len(t: DpToken, want: usize) -> bool {
    matches!(t, DpToken::Number { length, .. } if length == want)
}

fn dp_number(t: DpToken) -> i32 {
    match t {
        DpToken::Number { n, .. } => n,
        _ => 0,
    }
}

fn dp_is_sign(t: DpToken) -> bool {
    matches!(t, DpToken::Symbol(c) if c == b'+' || c == b'-')
}

fn dp_is_keyword_z(t: DpToken) -> bool {
    matches!(
        t,
        DpToken::Keyword {
            kind: KwType::TimeZoneName,
            value: 0,
            length: 1
        }
    )
}

const fn dp_between(x: i32, lo: i32, hi: i32) -> bool {
    x >= lo && x <= hi
}

/// `DateParser::DayComposer`.
struct DayComposer {
    comp: [i32; 3],
    index: usize,
    named_month: i32,
    is_iso: bool,
}

impl DayComposer {
    fn new() -> Self {
        Self {
            comp: [0; 3],
            index: 0,
            named_month: DP_NONE,
            is_iso: false,
        }
    }

    fn is_empty(&self) -> bool {
        self.index == 0
    }

    fn add(&mut self, n: i32) -> bool {
        if self.index < 3 {
            self.comp[self.index] = n;
            self.index += 1;
            return true;
        }
        false
    }

    /// `(year, month, day)`, or `None` where `Write` returns false. The padding runs before the
    /// `index_ == 3` tests below, exactly as V8 does it, so those tests always hold.
    fn write(&mut self) -> Option<(f64, f64, f64)> {
        if self.index < 1 {
            return None;
        }
        while self.index < 3 {
            self.comp[self.index] = 1;
            self.index += 1;
        }
        let (mut year, month, day);
        if self.named_month == DP_NONE {
            if self.is_iso || !dp_between(self.comp[0], 1, 31) {
                year = self.comp[0];
                month = self.comp[1];
                day = self.comp[2];
            } else {
                month = self.comp[0];
                day = self.comp[1];
                year = self.comp[2];
            }
        } else {
            month = self.named_month;
            if !dp_between(self.comp[0], 1, 31) {
                year = self.comp[0];
                day = self.comp[1];
            } else {
                day = self.comp[0];
                year = self.comp[1];
            }
        }
        if !self.is_iso {
            if dp_between(year, 0, 49) {
                year += 2000;
            } else if dp_between(year, 50, 99) {
                year += 1900;
            }
        }
        if !dp_between(year, -1_073_741_824, 1_073_741_823)
            || !dp_between(month, 1, 12)
            || !dp_between(day, 1, 31)
        {
            return None;
        }
        Some((f64::from(year), f64::from(month - 1), f64::from(day)))
    }
}

/// `DateParser::TimeComposer`.
struct TimeComposer {
    comp: [i32; 4],
    index: usize,
    hour_offset: i32,
}

impl TimeComposer {
    fn new() -> Self {
        Self {
            comp: [0; 4],
            index: 0,
            hour_offset: DP_NONE,
        }
    }

    fn is_empty(&self) -> bool {
        self.index == 0
    }

    fn is_expecting(&self, n: i32) -> bool {
        (self.index == 1 && dp_between(n, 0, 59))
            || (self.index == 2 && dp_between(n, 0, 59))
            || (self.index == 3 && dp_between(n, 0, 999))
    }

    fn add(&mut self, n: i32) -> bool {
        if self.index < 4 {
            self.comp[self.index] = n;
            self.index += 1;
            return true;
        }
        false
    }

    fn add_final(&mut self, n: i32) -> bool {
        if !self.add(n) {
            return false;
        }
        while self.index < 4 {
            self.comp[self.index] = 0;
            self.index += 1;
        }
        true
    }

    fn write(&mut self) -> Option<f64> {
        while self.index < 4 {
            self.comp[self.index] = 0;
            self.index += 1;
        }
        let (mut hour, minute, second, ms) =
            (self.comp[0], self.comp[1], self.comp[2], self.comp[3]);
        if self.hour_offset != DP_NONE {
            if !dp_between(hour, 0, 12) {
                return None;
            }
            hour = hour % 12 + self.hour_offset;
        }
        let in_range = dp_between(hour, 0, 23)
            && dp_between(minute, 0, 59)
            && dp_between(second, 0, 59)
            && dp_between(ms, 0, 999);
        // A 24th hour stands when the rest of the time is zero.
        if !in_range && !(hour == 24 && minute == 0 && second == 0 && ms == 0) {
            return None;
        }
        Some(f64::from(((hour * 60 + minute) * 60 + second) * 1000 + ms))
    }
}

/// `DateParser::TimeZoneComposer`.
struct TzComposer {
    sign: i32,
    hour: i32,
    minute: i32,
}

impl TzComposer {
    fn new() -> Self {
        Self {
            sign: DP_NONE,
            hour: DP_NONE,
            minute: DP_NONE,
        }
    }

    fn set(&mut self, hours: i32) {
        self.sign = if hours < 0 { -1 } else { 1 };
        self.hour = hours * self.sign;
        self.minute = 0;
    }

    fn set_sign(&mut self, sign: i32) {
        self.sign = if sign < 0 { -1 } else { 1 };
    }

    fn is_expecting(&self, n: i32) -> bool {
        self.hour != DP_NONE && self.minute == DP_NONE && dp_between(n, 0, 59)
    }

    fn is_utc(&self) -> bool {
        self.hour == 0 && self.minute == 0
    }

    fn is_empty(&self) -> bool {
        self.hour == DP_NONE
    }

    /// The offset in seconds, or `None` for a local time; the outer `Option` is V8's false.
    fn write(&self) -> Option<Option<f64>> {
        if self.sign == DP_NONE {
            return Some(None);
        }
        let hour = if self.hour == DP_NONE { 0 } else { self.hour };
        let minute = if self.minute == DP_NONE {
            0
        } else {
            self.minute
        };
        let total = u32::try_from(hour).unwrap_or(0).wrapping_mul(3600)
            + u32::try_from(minute).unwrap_or(0).wrapping_mul(60);
        if total > 1_073_741_823 {
            return None;
        }
        let total = f64::from(total);
        Some(Some(if self.sign < 0 { -total } else { total }))
    }
}

/// `DateParser::ReadMilliseconds`: the first three digits of the numeral, zero padded.
fn dp_milliseconds(t: DpToken) -> i32 {
    let (mut n, mut length) = match t {
        DpToken::Number { n, length } => (n, length),
        _ => (0, 0),
    };
    while length > 3 {
        n /= 10;
        length -= 1;
    }
    while length < 3 {
        n *= 10;
        length += 1;
    }
    n
}

enum Es5Exit {
    Done,
    Invalid,
    Unhandled(DpToken),
}

/// `DateParser::ParseES5DateTime`.
fn dp_parse_es5(
    sc: &mut DpScanner,
    day: &mut DayComposer,
    time: &mut TimeComposer,
    tz: &mut TzComposer,
) -> Es5Exit {
    if dp_is_sign(sc.peek()) {
        let sign_token = sc.take();
        if !dp_fixed_len(sc.peek(), 6) {
            return Es5Exit::Unhandled(sign_token);
        }
        let sign = if matches!(sign_token, DpToken::Symbol(b'+')) {
            1
        } else {
            -1
        };
        // The year is read even when the sign is then handed back, so it is gone from the stream.
        let year = dp_number(sc.take());
        if sign < 0 && year == 0 {
            return Es5Exit::Unhandled(sign_token);
        }
        day.add(sign * year);
    } else if dp_fixed_len(sc.peek(), 4) {
        let n = dp_number(sc.take());
        day.add(n);
    } else {
        return Es5Exit::Unhandled(sc.take());
    }
    if sc.skip_symbol(b'-') {
        if !dp_fixed_len(sc.peek(), 2) || !dp_between(dp_number(sc.peek()), 1, 12) {
            return Es5Exit::Unhandled(sc.take());
        }
        let n = dp_number(sc.take());
        day.add(n);
        if sc.skip_symbol(b'-') {
            if !dp_fixed_len(sc.peek(), 2) || !dp_between(dp_number(sc.peek()), 1, 31) {
                return Es5Exit::Unhandled(sc.take());
            }
            let n = dp_number(sc.take());
            day.add(n);
        }
    }
    if !matches!(
        sc.peek(),
        DpToken::Keyword {
            kind: KwType::TimeSeparator,
            ..
        }
    ) {
        if !matches!(sc.peek(), DpToken::EndOfInput) {
            return Es5Exit::Unhandled(sc.take());
        }
    } else {
        sc.take();
        if !dp_fixed_len(sc.peek(), 2) || !dp_between(dp_number(sc.peek()), 0, 24) {
            return Es5Exit::Invalid;
        }
        let hour_is_24 = dp_number(sc.peek()) == 24;
        let n = dp_number(sc.take());
        time.add(n);
        if !sc.skip_symbol(b':') {
            return Es5Exit::Invalid;
        }
        if !dp_fixed_len(sc.peek(), 2)
            || !dp_between(dp_number(sc.peek()), 0, 59)
            || (hour_is_24 && dp_number(sc.peek()) > 0)
        {
            return Es5Exit::Invalid;
        }
        let n = dp_number(sc.take());
        time.add(n);
        if sc.skip_symbol(b':') {
            if !dp_fixed_len(sc.peek(), 2)
                || !dp_between(dp_number(sc.peek()), 0, 59)
                || (hour_is_24 && dp_number(sc.peek()) > 0)
            {
                return Es5Exit::Invalid;
            }
            let n = dp_number(sc.take());
            time.add(n);
            if sc.skip_symbol(b'.') {
                if !dp_is_number(sc.peek()) || (hour_is_24 && dp_number(sc.peek()) > 0) {
                    return Es5Exit::Invalid;
                }
                let ms = dp_milliseconds(sc.take());
                time.add(ms);
            }
        }
        if dp_is_keyword_z(sc.peek()) {
            sc.take();
            tz.set(0);
        } else if dp_is_sign(sc.peek()) {
            let sign = matches!(sc.take(), DpToken::Symbol(b'+'));
            tz.set_sign(if sign { 1 } else { -1 });
            if dp_fixed_len(sc.peek(), 4) {
                let hm = dp_number(sc.take());
                tz.hour = hm / 100;
                tz.minute = hm % 100;
            } else {
                if !dp_fixed_len(sc.peek(), 2) || !dp_between(dp_number(sc.peek()), 0, 23) {
                    return Es5Exit::Invalid;
                }
                tz.hour = dp_number(sc.take());
                if !sc.skip_symbol(b':') {
                    return Es5Exit::Invalid;
                }
                if !dp_fixed_len(sc.peek(), 2) || !dp_between(dp_number(sc.peek()), 0, 59) {
                    return Es5Exit::Invalid;
                }
                tz.minute = dp_number(sc.take());
            }
        }
        if !matches!(sc.peek(), DpToken::EndOfInput) {
            return Es5Exit::Invalid;
        }
    }
    // "A date-only form is a UTC time and a date-time form is a local time."
    if tz.is_empty() && time.is_empty() {
        tz.set(0);
    }
    day.is_iso = true;
    Es5Exit::Done
}

/// `Date.parse(String(value))`, as `ParseDateTimeString` assembles it.
fn date_parse(value: &Value) -> f64 {
    let text = s(value);
    let mut sc = DpScanner::new(&text);
    let (mut day, mut time, mut tz) = (DayComposer::new(), TimeComposer::new(), TzComposer::new());
    let mut token = match dp_parse_es5(&mut sc, &mut day, &mut time, &mut tz) {
        Es5Exit::Invalid => return f64::NAN,
        Es5Exit::Done => DpToken::EndOfInput,
        Es5Exit::Unhandled(t) => t,
    };
    let mut has_read_number = !day.is_empty();
    loop {
        match token {
            DpToken::EndOfInput => break,
            DpToken::Number { n, .. } => {
                has_read_number = true;
                if sc.skip_symbol(b':') {
                    if sc.skip_symbol(b':') {
                        if !time.is_empty() {
                            return f64::NAN;
                        }
                        time.add(n);
                        time.add(0);
                    } else {
                        if !time.add(n) {
                            return f64::NAN;
                        }
                        if matches!(sc.peek(), DpToken::Symbol(b'.')) {
                            sc.take();
                        }
                    }
                // V8 reads `SkipSymbol('.') && IsExpecting(n)` left to right, so the dot is
                // eaten even when the second test then fails.
                } else if sc.skip_symbol(b'.') && time.is_expecting(n) {
                    time.add(n);
                    if !dp_is_number(sc.peek()) {
                        return f64::NAN;
                    }
                    let ms = dp_milliseconds(sc.take());
                    if !time.add_final(ms) {
                        return f64::NAN;
                    }
                } else if tz.is_expecting(n) {
                    tz.minute = n;
                } else if time.is_expecting(n) {
                    if !time.add_final(n) {
                        return f64::NAN;
                    }
                    let p = sc.peek();
                    if !matches!(p, DpToken::EndOfInput | DpToken::WhiteSpace)
                        && !dp_is_keyword_z(p)
                        && !dp_is_sign(p)
                    {
                        return f64::NAN;
                    }
                } else {
                    if !day.add(n) {
                        return f64::NAN;
                    }
                    sc.skip_symbol(b'-');
                }
            }
            DpToken::Keyword {
                kind,
                value,
                length: _,
            } => {
                if kind == KwType::AmPm && !time.is_empty() {
                    time.hour_offset = value;
                } else if kind == KwType::MonthName {
                    day.named_month = value;
                    sc.skip_symbol(b'-');
                } else if kind == KwType::TimeZoneName && has_read_number {
                    tz.set(value);
                } else {
                    // A garbage word is only allowed before the first number.
                    if has_read_number || dp_is_number(sc.peek()) {
                        return f64::NAN;
                    }
                }
            }
            DpToken::Symbol(sym)
                if (sym == b'+' || sym == b'-') && (tz.is_utc() || !time.is_empty()) =>
            {
                tz.set_sign(if sym == b'+' { 1 } else { -1 });
                let (mut n, mut length) = (0, 0);
                if dp_is_number(sc.peek())
                    && let DpToken::Number { n: v, length: l } = sc.take()
                {
                    n = v;
                    length = l;
                }
                has_read_number = true;
                if matches!(sc.peek(), DpToken::Symbol(b':')) {
                    tz.hour = n;
                    tz.minute = DP_NONE;
                } else if length == 2 || length == 1 {
                    tz.hour = n;
                    tz.minute = 0;
                } else if length == 4 || length == 3 {
                    tz.hour = n / 100;
                    tz.minute = n % 100;
                } else {
                    return f64::NAN;
                }
            }
            DpToken::Symbol(sym) => {
                if (sym == b'+' || sym == b'-' || sym == b')') && has_read_number {
                    return f64::NAN;
                }
            }
            DpToken::WhiteSpace | DpToken::Unknown => {}
        }
        token = sc.take();
    }
    let Some((year, month, date)) = day.write() else {
        return f64::NAN;
    };
    let Some(time_ms) = time.write() else {
        return f64::NAN;
    };
    let Some(offset) = tz.write() else {
        return f64::NAN;
    };
    let Some(day_no) = make_day(year, month, date) else {
        return f64::NAN;
    };
    let mut when = day_no * DAY_MS as f64 + time_ms;
    match offset {
        Some(seconds) => when -= seconds * 1000.0,
        // `DateCache::kMaxTimeBeforeUTCInMs`, one day past the clip bound.
        None => {
            if when >= -(MAX_TIME + DAY_MS as f64) && when <= MAX_TIME + DAY_MS as f64 {
                when = saigon_utc_from_local(when);
            } else {
                return f64::NAN;
            }
        }
    }
    time_clip(when)
}

// ================================================================= tax-reports-core

/// A `TR_B01_*`/`TR_B03_*` map value: one line code, or `[dư Nợ, dư Có]` for a two-sided account.
#[derive(Clone, Copy)]
enum Line {
    One(&'static str),
    Two(&'static str, &'static str),
}

/// The optional filter of a `TR_B09_TABLES` row; `Prefix` is the default `c.startsWith(prefix)`.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Test {
    Prefix,
    Fa21,
    Class59,
}

const TT89_FROM: &str = "2026-07-01";
const CIT_MIN_SHARE: f64 = 0.8;

const B01_TT99_MAP: [(&str, Line); 67] = [
    ("5", Line::One("420b")),
    ("6", Line::One("420b")),
    ("7", Line::One("420b")),
    ("8", Line::One("420b")),
    ("9", Line::One("420b")),
    ("15", Line::One("141")),
    ("111", Line::One("111")),
    ("112", Line::One("111")),
    ("113", Line::One("111")),
    ("121", Line::One("121")),
    ("128", Line::One("123")),
    ("131", Line::Two("131", "312")),
    ("133", Line::One("162")),
    ("136", Line::One("133")),
    ("138", Line::Two("135", "320")),
    ("141", Line::One("135")),
    ("171", Line::One("164")),
    ("211", Line::One("222")),
    ("212", Line::One("225")),
    ("213", Line::One("228")),
    ("214", Line::One("223")),
    ("217", Line::One("241")),
    ("221", Line::One("261")),
    ("222", Line::One("262")),
    ("228", Line::One("263")),
    ("241", Line::One("252")),
    ("242", Line::One("161")),
    ("243", Line::One("272")),
    ("244", Line::One("135")),
    ("331", Line::Two("132", "311")),
    ("332", Line::One("313")),
    ("333", Line::Two("163", "314")),
    ("334", Line::One("315")),
    ("335", Line::One("316")),
    ("336", Line::One("317")),
    ("337", Line::Two("134", "318")),
    ("338", Line::Two("135", "320")),
    ("341", Line::One("321")),
    ("344", Line::One("320")),
    ("347", Line::One("342")),
    ("352", Line::One("322")),
    ("353", Line::One("323")),
    ("356", Line::One("324")),
    ("411", Line::One("411")),
    ("412", Line::One("416")),
    ("413", Line::One("417")),
    ("414", Line::One("418")),
    ("418", Line::One("419")),
    ("419", Line::One("415")),
    ("421", Line::One("420b")),
    ("1281", Line::One("112")),
    ("1381", Line::One("137")),
    ("2141", Line::One("223")),
    ("2142", Line::One("226")),
    ("2143", Line::One("229")),
    ("2147", Line::One("242")),
    ("2291", Line::One("122")),
    ("2292", Line::One("264")),
    ("2293", Line::One("136")),
    ("2294", Line::One("142")),
    ("2295", Line::One("153")),
    ("3387", Line::One("319")),
    ("4112", Line::One("412")),
    ("4113", Line::One("413")),
    ("4118", Line::One("414")),
    ("4211", Line::One("420a")),
    ("4212", Line::One("420b")),
];

const B01A_TT133_MAP: [(&str, Line); 45] = [
    ("5", Line::One("417")),
    ("6", Line::One("417")),
    ("7", Line::One("417")),
    ("8", Line::One("417")),
    ("9", Line::One("417")),
    ("15", Line::One("141")),
    ("111", Line::One("110")),
    ("112", Line::One("110")),
    ("113", Line::One("110")),
    ("121", Line::One("121")),
    ("128", Line::One("122")),
    ("131", Line::Two("131", "312")),
    ("133", Line::One("181")),
    ("136", Line::One("134")),
    ("138", Line::Two("134", "315")),
    ("141", Line::One("134")),
    ("211", Line::One("151")),
    ("214", Line::One("152")),
    ("217", Line::One("161")),
    ("228", Line::One("123")),
    ("229", Line::One("124")),
    ("241", Line::One("170")),
    ("242", Line::One("182")),
    ("331", Line::Two("132", "311")),
    ("333", Line::Two("182", "313")),
    ("334", Line::One("314")),
    ("335", Line::One("315")),
    ("336", Line::One("317")),
    ("338", Line::Two("134", "315")),
    ("341", Line::One("316")),
    ("352", Line::One("318")),
    ("353", Line::One("319")),
    ("356", Line::One("320")),
    ("411", Line::One("411")),
    ("413", Line::One("415")),
    ("418", Line::One("416")),
    ("419", Line::One("414")),
    ("421", Line::One("417")),
    ("1361", Line::One("133")),
    ("1381", Line::One("135")),
    ("2147", Line::One("162")),
    ("2293", Line::One("136")),
    ("2294", Line::One("142")),
    ("4112", Line::One("412")),
    ("4118", Line::One("413")),
];

const B03_TT99_MAP: [(&str, Line); 53] = [
    ("5", Line::One("01")),
    ("6", Line::One("01")),
    ("7", Line::One("01")),
    ("8", Line::One("01")),
    ("9", Line::One("01")),
    ("15", Line::One("10")),
    ("121", Line::One("13")),
    ("128", Line::Two("23", "24")),
    ("131", Line::One("09")),
    ("133", Line::One("09")),
    ("136", Line::One("09")),
    ("138", Line::One("09")),
    ("141", Line::One("09")),
    ("171", Line::One("09")),
    ("211", Line::Two("21", "22")),
    ("212", Line::Two("21", "22")),
    ("213", Line::Two("21", "22")),
    ("214", Line::One("02")),
    ("215", Line::Two("21", "22")),
    ("217", Line::Two("21", "22")),
    ("221", Line::Two("25", "26")),
    ("222", Line::Two("25", "26")),
    ("228", Line::Two("25", "26")),
    ("229", Line::One("03")),
    ("241", Line::Two("21", "22")),
    ("242", Line::One("12")),
    ("243", Line::One("15")),
    ("244", Line::One("09")),
    ("331", Line::One("11")),
    ("332", Line::One("36")),
    ("333", Line::One("11")),
    ("334", Line::One("11")),
    ("335", Line::One("11")),
    ("336", Line::One("11")),
    ("337", Line::One("11")),
    ("338", Line::One("11")),
    ("341", Line::Two("34", "33")),
    ("343", Line::Two("34", "33")),
    ("344", Line::One("11")),
    ("347", Line::One("15")),
    ("352", Line::One("03")),
    ("353", Line::One("11")),
    ("356", Line::One("11")),
    ("357", Line::One("11")),
    ("411", Line::Two("32", "31")),
    ("412", Line::One("07")),
    ("413", Line::One("07")),
    ("414", Line::One("07")),
    ("418", Line::One("07")),
    ("419", Line::Two("32", "31")),
    ("421", Line::One("36")),
    ("821", Line::One("15")),
    ("3334", Line::One("15")),
];

const B03_TT133_MAP: [(&str, Line); 49] = [
    ("5", Line::One("01")),
    ("6", Line::One("01")),
    ("7", Line::One("01")),
    ("8", Line::One("01")),
    ("9", Line::One("01")),
    ("15", Line::One("10")),
    ("121", Line::One("13")),
    ("128", Line::Two("23", "24")),
    ("131", Line::One("09")),
    ("133", Line::One("09")),
    ("136", Line::One("09")),
    ("138", Line::One("09")),
    ("141", Line::One("09")),
    ("171", Line::One("09")),
    ("211", Line::Two("21", "22")),
    ("212", Line::Two("21", "22")),
    ("213", Line::Two("21", "22")),
    ("214", Line::One("02")),
    ("215", Line::Two("21", "22")),
    ("217", Line::Two("21", "22")),
    ("228", Line::Two("23", "24")),
    ("229", Line::One("03")),
    ("241", Line::Two("21", "22")),
    ("242", Line::One("12")),
    ("243", Line::One("15")),
    ("331", Line::One("11")),
    ("332", Line::One("35")),
    ("333", Line::One("11")),
    ("334", Line::One("11")),
    ("335", Line::One("11")),
    ("336", Line::One("11")),
    ("337", Line::One("11")),
    ("338", Line::One("11")),
    ("341", Line::Two("34", "33")),
    ("343", Line::Two("34", "33")),
    ("347", Line::One("15")),
    ("352", Line::One("03")),
    ("353", Line::One("11")),
    ("356", Line::One("11")),
    ("357", Line::One("11")),
    ("411", Line::Two("32", "31")),
    ("412", Line::One("07")),
    ("413", Line::One("07")),
    ("414", Line::One("07")),
    ("418", Line::One("07")),
    ("419", Line::Two("32", "31")),
    ("421", Line::One("35")),
    ("821", Line::One("15")),
    ("3334", Line::One("15")),
];

const B01_TT99_ROWS: &str = "100|A. TÀI SẢN NGẮN HẠN|110+120+130+140+150+160\n110|I. Tiền và các khoản tương đương tiền|111+112\n111|1. Tiền\n112|2. Các khoản tương đương tiền\n120|II. Đầu tư tài chính ngắn hạn|121-126\n121|1. Chứng khoán kinh doanh\n122|2. Dự phòng giảm giá chứng khoán kinh doanh (*)\n123|3. Đầu tư nắm giữ đến ngày đáo hạn ngắn hạn\n124|4. Dự phòng đầu tư nắm giữ đến ngày đáo hạn ngắn hạn (*)\n125|5. Đầu tư ngắn hạn khác\n126|6. Dự phòng tổn thất các khoản đầu tư ngắn hạn khác (*)\n130|III. Các khoản phải thu ngắn hạn|131-137\n131|1. Phải thu ngắn hạn của khách hàng\n132|2. Trả trước cho người bán ngắn hạn\n133|3. Phải thu nội bộ ngắn hạn\n134|4. Phải thu theo tiến độ kế hoạch hợp đồng xây dựng\n135|5. Phải thu ngắn hạn khác\n136|6. Dự phòng phải thu ngắn hạn khó đòi (*)\n137|7. Tài sản thiếu chờ xử lý\n140|IV. Hàng tồn kho|141+142\n141|1. Hàng tồn kho\n142|2. Dự phòng giảm giá hàng tồn kho (*)\n150|V. Tài sản sinh học ngắn hạn|151-153\n151|1. Tài sản sinh học ngắn hạn\n152|2. Tài sản sinh học ngắn hạn khác\n153|3. Dự phòng tổn thất tài sản sinh học ngắn hạn (*)\n160|VI. Tài sản ngắn hạn khác|161-165\n161|1. Chi phí chờ phân bổ ngắn hạn\n162|2. Thuế GTGT được khấu trừ\n163|3. Thuế và các khoản khác phải thu Nhà nước\n164|4. Giao dịch mua bán lại trái phiếu Chính phủ\n165|5. Tài sản ngắn hạn khác\n200|B. TÀI SẢN DÀI HẠN|210+220+230+240+250+260+270\n210|I. Các khoản phải thu dài hạn|211-216\n211|1. Phải thu dài hạn của khách hàng\n212|2. Trả trước cho người bán dài hạn\n213|3. Vốn kinh doanh ở đơn vị trực thuộc\n214|4. Phải thu nội bộ dài hạn\n215|5. Phải thu dài hạn khác\n216|6. Dự phòng phải thu dài hạn khó đòi (*)\n220|II. Tài sản cố định|221+224+227\n221|1. Tài sản cố định hữu hình|222+223\n222|- Nguyên giá\n223|- Giá trị hao mòn lũy kế (*)\n224|2. Tài sản cố định thuê tài chính|225+226\n225|- Nguyên giá\n226|- Giá trị hao mòn lũy kế (*)\n227|3. Tài sản cố định vô hình|228+229\n228|- Nguyên giá\n229|- Giá trị hao mòn lũy kế (*)\n230|III. Tài sản sinh học dài hạn\n240|IV. Bất động sản đầu tư|241+242\n241|- Nguyên giá\n242|- Giá trị hao mòn lũy kế (*)\n250|V. Tài sản dở dang dài hạn|251+252\n251|1. Chi phí sản xuất, kinh doanh dở dang dài hạn\n252|2. Chi phí xây dựng cơ bản dở dang\n260|VI. Đầu tư tài chính dài hạn|261-266\n261|1. Đầu tư vào công ty con\n262|2. Đầu tư vào công ty liên doanh, liên kết\n263|3. Đầu tư góp vốn vào đơn vị khác\n264|4. Dự phòng đầu tư tài chính dài hạn (*)\n265|5. Đầu tư nắm giữ đến ngày đáo hạn dài hạn\n266|6. Dự phòng đầu tư nắm giữ đến ngày đáo hạn dài hạn (*)\n270|VII. Tài sản dài hạn khác|271-274\n271|1. Chi phí chờ phân bổ dài hạn\n272|2. Tài sản thuế thu nhập hoãn lại\n273|3. Thiết bị, vật tư, phụ tùng thay thế dài hạn\n274|4. Tài sản dài hạn khác\n280|TỔNG CỘNG TÀI SẢN (280 = 100 + 200)|100+200\n300|C. NỢ PHẢI TRẢ|310+330\n310|I. Nợ ngắn hạn|311-325\n311|1. Phải trả người bán ngắn hạn\n312|2. Người mua trả tiền trước ngắn hạn\n313|3. Phải trả cổ tức, lợi nhuận\n314|4. Thuế và các khoản phải nộp Nhà nước ngắn hạn\n315|5. Phải trả người lao động\n316|6. Chi phí phải trả ngắn hạn\n317|7. Phải trả nội bộ ngắn hạn\n318|8. Phải trả theo tiến độ kế hoạch hợp đồng xây dựng\n319|9. Doanh thu chờ phân bổ ngắn hạn\n320|10. Phải trả ngắn hạn khác\n321|11. Vay và nợ thuê tài chính ngắn hạn\n322|12. Dự phòng phải trả ngắn hạn\n323|13. Quỹ khen thưởng, phúc lợi\n324|14. Quỹ bình ổn giá\n325|15. Giao dịch mua bán lại trái phiếu Chính phủ\n330|II. Nợ dài hạn|331-344\n331|1. Phải trả người bán dài hạn\n332|2. Người mua trả tiền trước dài hạn\n333|3. Thuế và các khoản phải nộp Nhà nước dài hạn\n334|4. Chi phí phải trả dài hạn\n335|5. Phải trả nội bộ về vốn kinh doanh\n336|6. Phải trả nội bộ dài hạn\n337|7. Doanh thu chờ phân bổ dài hạn\n338|8. Phải trả dài hạn khác\n339|9. Vay và nợ thuê tài chính dài hạn\n340|10. Trái phiếu chuyển đổi\n341|11. Cổ phiếu ưu đãi\n342|12. Thuế thu nhập hoãn lại phải trả\n343|13. Dự phòng phải trả dài hạn\n344|14. Quỹ phát triển khoa học và công nghệ\n400|D. VỐN CHỦ SỞ HỮU|411-420\n411|1. Vốn góp của chủ sở hữu\n412|2. Thặng dư vốn\n413|3. Quyền chọn chuyển đổi trái phiếu\n414|4. Vốn khác của chủ sở hữu\n415|5. Cổ phiếu mua lại của chính mình (*)\n416|6. Chênh lệch đánh giá lại tài sản\n417|7. Chênh lệch tỷ giá hối đoái\n418|8. Quỹ đầu tư phát triển\n419|9. Quỹ khác thuộc vốn chủ sở hữu\n420|10. Lợi nhuận sau thuế chưa phân phối|420a+420b\n420a|- LNST chưa phân phối lũy kế đến cuối kỳ trước\n420b|- LNST chưa phân phối kỳ này\n440|TỔNG CỘNG NGUỒN VỐN (440 = 300 + 400)|300+400";

const B01A_TT133_ROWS: &str = "110|1. Tiền và các khoản tương đương tiền\n120|2. Đầu tư tài chính|121-124\n121|a) Chứng khoán kinh doanh\n122|b) Đầu tư nắm giữ đến ngày đáo hạn\n123|c) Đầu tư góp vốn vào đơn vị khác\n124|d) Dự phòng tổn thất đầu tư tài chính (*)\n130|3. Các khoản phải thu|131-136\n131|a) Phải thu của khách hàng\n132|b) Trả trước cho người bán\n133|c) Vốn kinh doanh ở đơn vị trực thuộc\n134|d) Phải thu khác\n135|đ) Tài sản thiếu chờ xử lý\n136|e) Dự phòng phải thu khó đòi (*)\n140|4. Hàng tồn kho|141+142\n141|a) Hàng tồn kho\n142|b) Dự phòng giảm giá hàng tồn kho (*)\n150|5. Tài sản cố định|151+152\n151|- Nguyên giá\n152|- Giá trị hao mòn lũy kế (*)\n160|6. Bất động sản đầu tư|161+162\n161|- Nguyên giá\n162|- Giá trị hao mòn lũy kế (*)\n170|7. Xây dựng cơ bản dở dang\n180|8. Tài sản khác|181+182\n181|a) Thuế GTGT được khấu trừ\n182|b) Tài sản khác\n200|TỔNG CỘNG TÀI SẢN (200 = 110 + 120 + 130 + 140 + 150 + 160 + 170 + 180)|110+120+130+140+150+160+170+180\n300|I. NỢ PHẢI TRẢ|311-320\n311|1. Phải trả người bán\n312|2. Người mua trả tiền trước\n313|3. Thuế và các khoản phải nộp Nhà nước\n314|4. Phải trả người lao động\n315|5. Phải trả khác\n316|6. Vay và nợ thuê tài chính\n317|7. Phải trả nội bộ về vốn kinh doanh\n318|8. Dự phòng phải trả\n319|9. Quỹ khen thưởng, phúc lợi\n320|10. Quỹ phát triển khoa học và công nghệ\n400|II. VỐN CHỦ SỞ HỮU|411-417\n411|1. Vốn góp của chủ sở hữu\n412|2. Thặng dư vốn cổ phần\n413|3. Vốn khác của chủ sở hữu\n414|4. Cổ phiếu quỹ (*)\n415|5. Chênh lệch tỷ giá hối đoái\n416|6. Các quỹ thuộc vốn chủ sở hữu\n417|7. Lợi nhuận sau thuế chưa phân phối\n500|TỔNG CỘNG NGUỒN VỐN (500 = 300 + 400)|300+400";

const B03_OPERATING: &str = "01|1. Lợi nhuận trước thuế\n02|- Khấu hao TSCĐ và BĐSĐT\n03|- Các khoản dự phòng\n04|- Lãi, lỗ chênh lệch tỷ giá hối đoái do đánh giá lại các khoản mục tiền tệ có gốc ngoại tệ\n05|- Lãi, lỗ từ hoạt động đầu tư\n06|- Chi phí đi vay\n07|- Các khoản điều chỉnh khác\n08|3. Lợi nhuận từ hoạt động kinh doanh trước thay đổi vốn lưu động|01-07\n09|- Tăng, giảm các khoản phải thu\n10|- Tăng, giảm hàng tồn kho\n11|- Tăng, giảm các khoản phải trả (không kể lãi vay phải trả, thuế TNDN phải nộp)\n12|- Tăng, giảm chi phí ";

const B03_TAIL: &str = "50|Lưu chuyển tiền thuần trong kỳ (50 = 20 + 30 + 40)|20+30+40\n60|Tiền và tương đương tiền đầu kỳ\n61|Ảnh hưởng của thay đổi tỷ giá hối đoái quy đổi ngoại tệ\n70|Tiền và tương đương tiền cuối kỳ (70 = 50 + 60 + 61)|50+60+61";

const B03_TT99_MIDDLE: &str = "chờ phân bổ\n13|- Tăng, giảm chứng khoán kinh doanh\n14|- Chi phí đi vay đã trả\n15|- Thuế thu nhập doanh nghiệp đã nộp\n16|- Tiền thu khác từ hoạt động kinh doanh\n17|- Tiền chi khác cho hoạt động kinh doanh\n20|Lưu chuyển tiền thuần từ hoạt động kinh doanh|08-17\n21|1. Tiền chi để mua sắm, xây dựng TSCĐ và các tài sản dài hạn khác\n22|2. Tiền thu từ thanh lý, nhượng bán TSCĐ và các tài sản dài hạn khác\n23|3. Tiền chi cho vay, mua các công cụ nợ của đơn vị khác\n24|4. Tiền thu hồi cho vay, bán lại các công cụ nợ của đơn vị khác\n25|5. Tiền chi đầu tư góp vốn vào đơn vị khác\n26|6. Tiền thu hồi đầu tư góp vốn vào đơn vị khác\n27|7. Tiền thu lãi cho vay, cổ tức và lợi nhuận được chia\n30|Lưu chuyển tiền thuần từ hoạt động đầu tư|21-27\n31|1. Tiền thu từ phát hành cổ phiếu, nhận vốn góp của chủ sở hữu\n32|2. Tiền trả lại vốn góp cho các chủ sở hữu, mua lại cổ phiếu của doanh nghiệp đã phát hành\n33|3. Tiền thu từ đi vay\n34|4. Tiền trả nợ gốc vay\n35|5. Tiền trả nợ gốc thuê tài chính\n36|6. Cổ tức, lợi nhuận đã trả cho chủ sở hữu\n40|Lưu chuyển tiền thuần từ hoạt động tài chính|31-36\n";

const B03_TT133_MIDDLE: &str = "trả trước\n13|- Tăng, giảm chứng khoán kinh doanh\n14|- Tiền lãi vay đã trả\n15|- Thuế thu nhập doanh nghiệp đã nộp\n16|- Tiền thu khác từ hoạt động kinh doanh\n17|- Tiền chi khác cho hoạt động kinh doanh\n20|Lưu chuyển tiền thuần từ hoạt động kinh doanh|08-17\n21|1. Tiền chi để mua sắm, xây dựng TSCĐ, BĐSĐT và các tài sản dài hạn khác\n22|2. Tiền thu từ thanh lý, nhượng bán TSCĐ, BĐSĐT và các tài sản dài hạn khác\n23|3. Tiền chi cho vay, đầu tư góp vốn vào đơn vị khác\n24|4. Tiền thu hồi cho vay, đầu tư góp vốn vào đơn vị khác\n25|5. Tiền thu lãi cho vay, cổ tức và lợi nhuận được chia\n30|Lưu chuyển tiền thuần từ hoạt động đầu tư|21-25\n31|1. Tiền thu từ phát hành cổ phiếu, nhận vốn góp của chủ sở hữu\n32|2. Tiền trả lại vốn góp cho các chủ sở hữu, mua lại cổ phiếu của doanh nghiệp đã phát hành\n33|3. Tiền thu từ đi vay\n34|4. Tiền trả nợ gốc vay và nợ thuê tài chính\n35|5. Cổ tức, lợi nhuận đã trả cho chủ sở hữu\n40|Lưu chuyển tiền thuần từ hoạt động tài chính|31-35\n";

const B01_NOTE: &str = "Giả định trình bày: chưa có dữ liệu kỳ hạn nên phải thu, phải trả, vay, chi phí và doanh thu chờ phân bổ xếp ngắn hạn; TSCĐ (211–214), XDCB dở dang, đầu tư và tài sản thuế hoãn lại xếp dài hạn.";

const PL_PREFIXES: [&str; 10] = [
    "511", "521", "515", "632", "635", "641", "642", "711", "811", "821",
];

const VAT_RATES: [&str; 6] = ["KCT", "0", "5", "8", "10", "KKKNT"];

/// One `TR_B09_TABLES` line: account prefix, row name, optional filter, source-side flag.
type B09Line = (&'static str, &'static str, Test, bool);

const B09_TABLES: [(&str, &[B09Line]); 6] = [
    (
        "Tiền",
        &[
            ("111", "Tiền mặt", Test::Prefix, false),
            (
                "112",
                "Tiền gửi ngân hàng không kỳ hạn",
                Test::Prefix,
                false,
            ),
            ("113", "Tiền đang chuyển", Test::Prefix, false),
        ],
    ),
    (
        "Các khoản phải thu",
        &[
            (
                "131",
                "Phải thu của khách hàng (số dư thuần)",
                Test::Prefix,
                false,
            ),
            ("136", "Phải thu nội bộ", Test::Prefix, false),
            ("138", "Phải thu khác", Test::Prefix, false),
            ("141", "Tạm ứng", Test::Prefix, false),
            ("2293", "Dự phòng phải thu khó đòi (*)", Test::Prefix, false),
        ],
    ),
    (
        "Hàng tồn kho",
        &[
            ("151", "Hàng mua đang đi đường", Test::Prefix, false),
            ("152", "Nguyên liệu, vật liệu", Test::Prefix, false),
            ("153", "Công cụ, dụng cụ", Test::Prefix, false),
            ("154", "Chi phí SXKD dở dang", Test::Prefix, false),
            ("155", "Thành phẩm, sản phẩm", Test::Prefix, false),
            ("156", "Hàng hóa", Test::Prefix, false),
            ("157", "Hàng gửi đi bán", Test::Prefix, false),
            (
                "2294",
                "Dự phòng giảm giá hàng tồn kho (*)",
                Test::Prefix,
                false,
            ),
        ],
    ),
    (
        "Tài sản cố định",
        &[
            ("21", "Nguyên giá (TK 211, 212, 213)", Test::Fa21, false),
            ("214", "Giá trị hao mòn lũy kế (*)", Test::Prefix, false),
        ],
    ),
    (
        "Các khoản phải trả",
        &[
            (
                "331",
                "Phải trả người bán (số dư thuần)",
                Test::Prefix,
                true,
            ),
            (
                "333",
                "Thuế và các khoản phải nộp Nhà nước",
                Test::Prefix,
                true,
            ),
            ("334", "Phải trả người lao động", Test::Prefix, true),
            ("335", "Chi phí phải trả", Test::Prefix, true),
            ("338", "Phải trả, phải nộp khác", Test::Prefix, true),
            ("341", "Vay và nợ thuê tài chính", Test::Prefix, true),
        ],
    ),
    (
        "Vốn chủ sở hữu",
        &[
            ("411", "Vốn đầu tư của chủ sở hữu", Test::Prefix, true),
            (
                "419",
                "Cổ phiếu mua lại của chính mình (*)",
                Test::Prefix,
                true,
            ),
            (
                "421",
                "Lợi nhuận sau thuế chưa phân phối (đã kết chuyển)",
                Test::Prefix,
                true,
            ),
            (
                "5",
                "Kết quả kinh doanh chưa kết chuyển (TK loại 5–9)",
                Test::Class59,
                true,
            ),
        ],
    ),
];

const PL_STRAY_W: [&str; 2] = [
    "Có phát sinh TK ",
    " không thuộc dòng nào của B02 — chưa tính vào lợi nhuận.",
];

const CIT_NOPREV_W: [&str; 3] = [
    "Năm ",
    " không có chứng từ — thuế suất đang xét theo doanh thu 0. Nhập doanh thu năm ",
    " để xác định đúng thuế suất.",
];

const CIT_DESC_T: [&str; 3] = ["Tạm tính thuế TNDN quý ", "/", ""];

const CIT_PROVISION_T: [&str; 3] = ["", "-Q", ""];

const PERIOD_CLOSE_DESC_HEAD: &str = "Kết chuyển cuối kỳ ";

const PERIOD_CLOSE_DESC_SEP: &str = " – ";

const BS_DIFF_W: [&str; 3] = [
    "Số dư TK 131/331 trên sổ cái lệch tổng công nợ theo đối tượng ",
    " — phần lệch trình bày ở mã ",
    "; kiểm tra chứng từ thiếu đối tượng hoặc số dư đầu kỳ.",
];

const BS_UNMAPPED_ITEM_T: [&str; 4] = ["", " (", " ", ")"];

const BS_UNMAPPED_W: [&str; 2] = ["TK chưa phân loại (chưa cộng vào tổng): ", "."];

const CF_STRAY_W: [&str; 2] = [
    "TK ",
    " chưa phân loại vào dòng lưu chuyển tiền — tạm đưa vào mã 07, kiểm tra lại.",
];

const CF_RECON_W: [&str; 4] = [
    "Tiền cuối kỳ theo báo cáo ",
    " ≠ số dư ",
    " trên sổ cái ",
    " — có bút toán thiếu tài khoản đối ứng.",
];

const NOTE_COMPANY_T: [&str; 2] = ["Tên doanh nghiệp: ", ""];

const NOTE_TAXCODE_T: [&str; 2] = ["Mã số thuế: ", ""];

const NOTE_ADDRESS_T: [&str; 2] = ["Địa chỉ: ", ""];

const NOTE_PERIOD_T: [&str; 3] = [
    "Kỳ kế toán: từ ",
    " đến ",
    ". Đơn vị tiền tệ sử dụng trong kế toán: đồng Việt Nam (VND).",
];

const B02_TT99_ROWS: [(&str, &str); 21] = [
    ("01", "1. Doanh thu bán hàng và cung cấp dịch vụ"),
    ("02", "2. Các khoản giảm trừ doanh thu"),
    (
        "10",
        "3. Doanh thu thuần về bán hàng và cung cấp dịch vụ (10 = 01 − 02)",
    ),
    ("11", "4. Giá vốn hàng bán"),
    (
        "20",
        "5. Lợi nhuận gộp về bán hàng và cung cấp dịch vụ (20 = 10 − 11)",
    ),
    (
        "21",
        "6. Lãi/lỗ của hoạt động bán, thanh lý bất động sản đầu tư",
    ),
    ("22", "7. Doanh thu hoạt động tài chính"),
    ("23", "8. Chi phí tài chính"),
    ("24", "- Trong đó: Chi phí đi vay"),
    ("25", "9. Chi phí bán hàng"),
    ("26", "10. Chi phí quản lý doanh nghiệp"),
    (
        "30",
        "11. Lợi nhuận thuần từ hoạt động kinh doanh {30 = 20 + 21 + 22 − (23 + 25 + 26)}",
    ),
    ("31", "12. Thu nhập khác"),
    ("32", "13. Chi phí khác"),
    ("40", "14. Lợi nhuận khác (40 = 31 − 32)"),
    ("50", "15. Tổng lợi nhuận kế toán trước thuế (50 = 30 + 40)"),
    ("51", "16. Chi phí thuế TNDN hiện hành"),
    ("52", "17. Chi phí thuế TNDN hoãn lại"),
    (
        "60",
        "18. Lợi nhuận sau thuế thu nhập doanh nghiệp (60 = 50 − 51 − 52)",
    ),
    ("70", "19. Lãi cơ bản trên cổ phiếu (*)"),
    ("71", "20. Lãi suy giảm trên cổ phiếu (*)"),
];

const B02_TT99_FORM: &str = "B02-DN";

const B03_TT99_FORM: &str = "B03-DN";

const B09_TT99_FORM: &str = "B09-DN";

const B01_TT99_FORM: &str = "B01-DN";

const F01_TT99_FORM: &str = "S06-DN";

const B02_TT133_ROWS: [(&str, &str); 16] = [
    ("01", "1. Doanh thu bán hàng và cung cấp dịch vụ"),
    ("02", "2. Các khoản giảm trừ doanh thu"),
    (
        "10",
        "3. Doanh thu thuần về bán hàng và cung cấp dịch vụ (10 = 01 − 02)",
    ),
    ("11", "4. Giá vốn hàng bán"),
    (
        "20",
        "5. Lợi nhuận gộp về bán hàng và cung cấp dịch vụ (20 = 10 − 11)",
    ),
    ("21", "6. Doanh thu hoạt động tài chính"),
    ("22", "7. Chi phí tài chính"),
    ("23", "- Trong đó: Chi phí lãi vay"),
    ("24", "8. Chi phí quản lý kinh doanh"),
    (
        "30",
        "9. Lợi nhuận thuần từ hoạt động kinh doanh (30 = 20 + 21 − 22 − 24)",
    ),
    ("31", "10. Thu nhập khác"),
    ("32", "11. Chi phí khác"),
    ("40", "12. Lợi nhuận khác (40 = 31 − 32)"),
    ("50", "13. Tổng lợi nhuận kế toán trước thuế (50 = 30 + 40)"),
    ("51", "14. Chi phí thuế TNDN"),
    (
        "60",
        "15. Lợi nhuận sau thuế thu nhập doanh nghiệp (60 = 50 − 51)",
    ),
];

const B02_TT133_FORM: &str = "B02-DNN";

const B03_TT133_FORM: &str = "B03-DNN";

const B09_TT133_FORM: &str = "B09-DNN";

const B01_TT133_FORM: &str = "B01a-DNN";

const F01_TT133_FORM: &str = "F01-DNN";

const B03_NOTE_HEAD: &str = "Phương pháp gián tiếp. Tiền gồm TK 111, 112, 113";

const B03_NOTE_REST: &str = "; tiền gửi có kỳ hạn (128) trình bày ở hoạt động đầu tư. Lãi vay đã trả, lãi/cổ tức nhận và chênh lệch tỷ giá chưa tách khỏi lợi nhuận.";

const B03_NOTE_TT99: &str = " và tương đương tiền 1281";

const B03_NOTE_TT133: &str = "";

const B09_POLICY0_T: [&str; 2] = ["Chế độ kế toán áp dụng: ", "."];

const B09_POLICY0_TT99: &str = "Chế độ kế toán doanh nghiệp ban hành theo Thông tư 99/2025/TT-BTC";

const B09_POLICY0_TT133: &str = "Chế độ kế toán doanh nghiệp nhỏ và vừa ban hành theo Thông tư 133/2016/TT-BTC (sửa đổi bởi Thông tư 46/2025/TT-BTC)";

const B09_POLICIES_REST: [&str; 3] = [
    "Hàng tồn kho: ghi nhận theo giá gốc; giá xuất kho tính theo phương pháp bình quân gia quyền sau mỗi lần nhập; hạch toán theo phương pháp kê khai thường xuyên.",
    "Tài sản cố định: ghi nhận theo nguyên giá; khấu hao theo phương pháp đường thẳng (Thông tư 45/2013/TT-BTC).",
    "Doanh thu: ghi nhận khi chuyển giao phần lớn rủi ro và lợi ích gắn với quyền sở hữu hàng hóa cho người mua.",
];

const B09_TOTAL_ROW: &str = "Cộng";

const OFF_CATALOG_NAME: &str = "(Ngoài danh mục)";

const CF_STRAY_EMPTY: &str = "(trống)";

/// `TR_B03_TT99.rows` / `TR_B03_TT133.rows`: the source joins the shared operating block,
/// the standard's own middle and the shared tail.
fn b03_rows(tt99: bool) -> &'static str {
    static TT99: OnceLock<String> = OnceLock::new();
    static TT133: OnceLock<String> = OnceLock::new();
    if tt99 {
        TT99.get_or_init(|| format!("{B03_OPERATING}{B03_TT99_MIDDLE}{B03_TAIL}"))
    } else {
        TT133.get_or_init(|| format!("{B03_OPERATING}{B03_TT133_MIDDLE}{B03_TAIL}"))
    }
}

fn line_of(map: &[(&str, Line)], key: &str) -> Option<Line> {
    map.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// `TR_VAT_SIDES[v.type]` behind the source's `v &&` guard: the side name and the sign.
fn vat_side(v: &Value) -> Result<Option<(&'static str, f64)>, String> {
    if !truthy(v) {
        return Ok(None);
    }
    Ok(match units_str(&s(&get(v, "type")?)).as_str() {
        "sales" => Some(("sales", 1.0)),
        "sales_return" => Some(("sales", -1.0)),
        "purchase" => Some(("purchase", 1.0)),
        "purchase_return" => Some(("purchase", -1.0)),
        _ => None,
    })
}

/// `trPad` (`tax-reports-core.js:19`): `String(n).padStart(2, "0")`.
fn tr_pad(v: &Value) -> Units {
    let u = s(v);
    if u.len() >= 2 {
        return u;
    }
    let mut out = vec![u16::from(b'0'); 2 - u.len()];
    out.extend(u);
    out
}

fn tr_pad_f64(n: f64) -> Units {
    tr_pad(&num(n))
}

/// `trRound` (`tax-reports-core.js:20`): `Math.round(Number(n) || 0)`.
fn tr_round(v: &Value) -> f64 {
    math_round(or0(v))
}

fn tr_round_f64(n: f64) -> f64 {
    math_round(n_or0(n))
}

/// `trDate` (`tax-reports-core.js:21`): `String((v && v.date) || "").slice(0, 10)`.
fn tr_date(v: &Value) -> Result<Units, String> {
    let read = if truthy(v) {
        get(v, "date")?
    } else {
        v.clone()
    };
    let text = if truthy(&read) {
        s(&read)
    } else {
        Units::new()
    };
    Ok(text.into_iter().take(10).collect())
}

/// `formatVNDNoSymbol` (`utils-core.js:412`) for the integral numbers `trRound` hands it: the
/// `Intl.NumberFormat("vi-VN", { style: "decimal", maximumFractionDigits: 0 })` grouping, with
/// `.` as the separator. Copied from the gated `utils-core-rs` port.
fn format_vnd_no_symbol(n: f64) -> Units {
    units(&render_amount(&amount_of_f64(n)))
}

/// `trMoney` (`tax-reports-core.js:22`). `formatVNDNoSymbol` is always a function here
/// (`core/rust/RULES.md` rule 1), so the `toLocaleString` fallback never runs.
fn money_value(value: &Value) -> Value {
    if value.is_null() || is_undefined(value) {
        return text_value("");
    }
    str_value(&format_vnd_no_symbol(tr_round(value)))
}

fn tr_money_f64(n: f64) -> Units {
    format_vnd_no_symbol(tr_round_f64(n))
}

/// `trDmy` (`tax-reports-core.js:637`): `YYYY-MM-DD` shown as `DD/MM/YYYY`, anything else as is.
fn dmy_units(iso: &Value) -> Units {
    let u = s(iso);
    let digits = |at: usize, len: usize| u[at..at + len].iter().all(|c| (48..=57).contains(c));
    if u.len() == 10
        && u[4] == u16::from(b'-')
        && u[7] == u16::from(b'-')
        && digits(0, 4)
        && digits(5, 2)
        && digits(8, 2)
    {
        let mut out = Units::new();
        out.extend_from_slice(&u[8..10]);
        out.push(u16::from(b'/'));
        out.extend_from_slice(&u[5..7]);
        out.push(u16::from(b'/'));
        out.extend_from_slice(&u[0..4]);
        return out;
    }
    u
}

/// `trDayBefore` (`tax-reports-core.js:635`):
/// `new Date(Date.parse(date) - 864e5).toISOString().slice(0, 10)`.
fn tr_day_before(date: &Value) -> Result<Units, String> {
    let iso = to_iso_string(date_parse(date) - 864e5)?;
    Ok(units(&iso).into_iter().take(10).collect())
}

/// `trSum` (`tax-reports-core.js:640`).
fn tr_sum(nets: &Map<String, Value>, test: &dyn Fn(&str) -> bool) -> f64 {
    let mut total = 0.0;
    for (code, value) in nets {
        if test(code) {
            total += to_number(value);
        }
    }
    total
}

/// `trCashTest` (`tax-reports-core.js:634`).
fn tr_is_cash(tt99: bool, code: &str) -> bool {
    let b = code.as_bytes();
    (b.len() >= 3 && b[0] == b'1' && b[1] == b'1' && matches!(b[2], b'1' | b'2' | b'3'))
        || (tt99 && code.starts_with("1281"))
}

/// `trClosingNets` (`tax-reports-core.js:440`), as the ledger's own object.
fn closing_nets(st: &Value, to: &Value) -> Result<Map<String, Value>, String> {
    let mut ledger = create_close_ledger(st)?;
    let all = val_or_array_ref(soft_ref(st, "vouchers"));
    let all = for_each_ref(&all, "((st && st.vouchers) || [])")?;
    for v in all.iter() {
        if truthy(v) && !(truthy(to) && units_gt(&tr_date(v)?, to)) {
            ledger.post(v)?;
        }
    }
    Ok(ledger.net)
}

/// `(st && st.key) || []`, the source's guard before a list walk.
fn val_or_array(v: Value) -> Value {
    if truthy(&v) {
        v
    } else {
        Value::Array(Vec::new())
    }
}

/// `(st && st.key) || []` on a value the caller is lending.
fn val_or_array_ref(v: Cow<'_, Value>) -> Cow<'_, Value> {
    if truthy(&v) {
        v
    } else {
        Cow::Owned(Value::Array(Vec::new()))
    }
}

/// `(x) || {}`.
fn val_or_object(v: Value) -> Value {
    if truthy(&v) {
        v
    } else {
        Value::Object(Map::new())
    }
}

/// One row of `trSheetValues`, before the two views of it are written out.
struct SheetRow {
    code: String,
    name: Option<String>,
    formula: Option<String>,
    value: Option<f64>,
}

/// `trSheetValues` (`tax-reports-core.js:446`). The source hands back `rows` and `byCode`, which
/// hold the *same* row objects; JSON writes each one twice, so the port builds both from one set.
fn tr_sheet_values(
    rows_text: &str,
    leaf: &HashMap<String, f64>,
) -> Result<(Vec<SheetRow>, HashMap<String, usize>), String> {
    let mut rows: Vec<SheetRow> = Vec::new();
    for line in rows_text.split('\n') {
        let mut parts = line.split('|');
        let code = parts.next().unwrap_or("").to_string();
        let name = parts.next().map(str::to_string);
        let formula = parts.next().map(str::to_string);
        rows.push(SheetRow {
            code,
            name,
            formula,
            value: None,
        });
    }
    // `Object.fromEntries` keeps the last row for a repeated code, which is also what `byCode`
    // then looks up.
    let mut by_code: HashMap<String, usize> = HashMap::new();
    for (i, r) in rows.iter().enumerate() {
        by_code.insert(r.code.clone(), i);
    }
    let order: Vec<String> = rows.iter().map(|r| r.code.clone()).collect();
    for code in &order {
        sheet_val(&mut rows, &by_code, code, leaf)?;
    }
    Ok((rows, by_code))
}

/// `terms(formula)` (`tax-reports-core.js:449`).
fn sheet_terms(rows: &[SheetRow], formula: &str) -> Vec<String> {
    let mut out = Vec::new();
    for term in formula.split('+') {
        let mut halves = term.split('-');
        let a = halves.next().unwrap_or("");
        match halves.next() {
            Some(b) => {
                let (lo, hi) = (to_number(&text_value(a)), to_number(&text_value(b)));
                for r in rows {
                    let digits = !r.code.is_empty() && r.code.bytes().all(|c| c.is_ascii_digit());
                    if digits {
                        let n = to_number(&text_value(&r.code));
                        if n >= lo && n <= hi {
                            out.push(r.code.clone());
                        }
                    }
                }
            }
            None => out.push(term.to_string()),
        }
    }
    out
}

/// `val(code)` (`tax-reports-core.js:453`), memoized in the row itself as the source does.
fn sheet_val(
    rows: &mut Vec<SheetRow>,
    by_code: &HashMap<String, usize>,
    code: &str,
    leaf: &HashMap<String, f64>,
) -> Result<f64, String> {
    // `const r = byCode[code]; if (r.value === undefined)` throws when the code is unknown.
    let Some(&i) = by_code.get(code) else {
        return Err(read_of(&undefined(), "value"));
    };
    if let Some(v) = rows[i].value {
        return Ok(v);
    }
    let value = match rows[i].formula.clone() {
        Some(formula) => {
            let terms = sheet_terms(rows, &formula);
            let mut sum = 0.0;
            for term in terms {
                sum += sheet_val(rows, by_code, &term, leaf)?;
            }
            sum
        }
        None => n_or0(leaf.get(code).copied().unwrap_or(f64::NAN)),
    };
    rows[i].value = Some(value);
    Ok(value)
}

/// One `{ code, name, formula, value }` row as JSON; an absent `formula` is `undefined`, which
/// `JSON.stringify` drops.
fn sheet_row_value(r: &SheetRow) -> Value {
    let mut o = Map::new();
    js_set(&mut o, "code", text_value(&r.code));
    js_set(
        &mut o,
        "name",
        r.name.as_ref().map_or_else(undefined, |n| text_value(n)),
    );
    js_set(
        &mut o,
        "formula",
        r.formula.as_ref().map_or_else(undefined, |f| text_value(f)),
    );
    js_set(&mut o, "value", r.value.map_or_else(undefined, num));
    Value::Object(o)
}

fn sheet_rows_value(rows: &[SheetRow]) -> Value {
    Value::Array(rows.iter().map(sheet_row_value).collect())
}

/// `add(line, value)` of `buildBalanceSheet` and the `leaf[k] = (leaf[k] || 0) + v` of the
/// cash-flow statement: the read applies `|| 0`, so a stored NaN restarts from zero.
fn leaf_add(leaf: &mut HashMap<String, f64>, key: &str, value: f64) {
    let was = n_or0(leaf.get(key).copied().unwrap_or(f64::NAN));
    leaf.insert(key.to_string(), was + value);
}

/// `trPartnerDebtSides` (`tax-reports-core.js:463`). `partnerDebtBalances` and `getDebtKpiParts`
/// are always functions here (`core/rust/RULES.md` rule 1), so the result is never null. It
/// writes `remainingDebt` into the caller's vouchers on the way, before anything that throws.
fn partner_debt_sides(st: &mut Value, to: &Value) -> Result<[f64; 4], String> {
    let mut sum = [0.0; 4];
    let balances = partner_debt_balances(st, text_value(""), to.clone())?;
    for d in for_each(&balances, "partnerDebtBalances(st, \"\", to)")? {
        let k = get_debt_kpi_parts(d)?;
        for (i, field) in ["receivable", "overpaid", "payable", "supplierReceivable"]
            .into_iter()
            .enumerate()
        {
            sum[i] += or0(&get(&k, field)?);
        }
    }
    Ok(sum)
}

/// `{ ...v }`: the own enumerable properties, in their own order.
fn spread(v: &Value) -> Result<Map<String, Value>, String> {
    let mut o = Map::new();
    if is_nullish(v) {
        return Ok(o);
    }
    for key in own_keys(v)? {
        js_set(&mut o, &key, get(v, &key)?);
    }
    Ok(o)
}

fn join_text(parts: &[&[u16]]) -> Units {
    let mut out = Units::new();
    for p in parts {
        out.extend_from_slice(p);
    }
    out
}

/// `new Date(ms).getUTCDate()`.
fn utc_date_of(ms: f64) -> f64 {
    if ms.is_nan() {
        return f64::NAN;
    }
    let days = (ms as i64).div_euclid(DAY_MS);
    civil_from_days(days).2 as f64
}

/// JS `%`, whose sign follows the dividend.
fn js_rem(a: f64, b: f64) -> f64 {
    if !a.is_finite() || b == 0.0 || b.is_nan() {
        return f64::NAN;
    }
    if !b.is_finite() {
        return a;
    }
    a - b * (a / b).trunc()
}

/// `Number(x) || 1`, the source's default for `n`.
fn or1(n: f64) -> f64 {
    if n == 0.0 || n.is_nan() { 1.0 } else { n }
}

/// Port of `taxReportPeriod` (`tax-reports-core.js:27`).
pub fn tax_report_period(kind: Value, year: Value, n: Value) -> Result<Value, String> {
    let (kind, year, n) = (ordered(kind), ordered(year), ordered(n));
    Ok(period_of(&kind, to_number(&year), or1(to_number(&n))))
}

fn period_of(kind: &Value, year: f64, n: f64) -> Value {
    let year_text = s(&num(year));
    let mut out = Map::new();
    js_set(&mut out, "kind", kind.clone());
    js_set(&mut out, "year", num(year));
    if eq_literal(kind, "year") {
        js_set(&mut out, "n", num(1.0));
        js_set(
            &mut out,
            "from",
            str_value(&join_text(&[&year_text, &units("-01-01")])),
        );
        js_set(
            &mut out,
            "to",
            str_value(&join_text(&[&year_text, &units("-12-31")])),
        );
        js_set(
            &mut out,
            "label",
            str_value(&join_text(&[&units("Năm "), &year_text])),
        );
        return Value::Object(out);
    }
    let quarter = eq_literal(kind, "quarter");
    let m1 = if quarter { (n - 1.0) * 3.0 + 1.0 } else { n };
    let m2 = if quarter { m1 + 2.0 } else { n };
    let last = utc_date_of(date_utc(year, m2, 0.0));
    js_set(&mut out, "n", num(n));
    js_set(
        &mut out,
        "from",
        str_value(&join_text(&[
            &year_text,
            &units("-"),
            &tr_pad_f64(m1),
            &units("-01"),
        ])),
    );
    js_set(
        &mut out,
        "to",
        str_value(&join_text(&[
            &year_text,
            &units("-"),
            &tr_pad_f64(m2),
            &units("-"),
            &tr_pad_f64(last),
        ])),
    );
    js_set(
        &mut out,
        "label",
        str_value(&join_text(&[
            &units(if quarter { "Quý " } else { "Tháng " }),
            &s(&num(n)),
            &units("/"),
            &year_text,
        ])),
    );
    Value::Object(out)
}

/// Port of `shiftTaxReportPeriod` (`tax-reports-core.js:36`).
pub fn shift_tax_report_period(p: Value, delta: Value) -> Result<Value, String> {
    let (p, delta) = (ordered(p), ordered(delta));
    let kind = get(&p, "kind")?;
    let per = match units_str(&s(&kind)).as_str() {
        "year" => 1.0,
        "quarter" => 4.0,
        "month" => 12.0,
        _ => f64::NAN,
    };
    // `p.year * per + (p.n - 1)` is numeric, but the `+ delta` that follows is a JS `+`.
    let left = to_number(&get(&p, "year")?) * per + (to_number(&get(&p, "n")?) - 1.0);
    let idx = to_number(&js_add(&num(left), &delta)?);
    Ok(period_of(
        &kind,
        (idx / per).floor(),
        or1(js_rem(idx, per) + 1.0),
    ))
}

/// Port of `buildVatInvoiceList` (`tax-reports-core.js:44`).
pub fn build_vat_invoice_list(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    vat_invoice_list(&st, &from, &to)
}

/// `v.key || ""`.
fn or_empty_text(v: Value) -> Value {
    if truthy(&v) { v } else { text_value("") }
}

/// `b && b.base`, which is `b` itself when `b` is falsy.
fn soft_truthy(v: &Value, key: &str) -> Result<Value, String> {
    if truthy(v) {
        get(v, key)
    } else {
        Ok(v.clone())
    }
}

fn vat_invoice_list(st: &Value, from: &Value, to: &Value) -> Result<Value, String> {
    let mut partners = jsx::JsMap::default();
    let all_partners = soft_ref(st, "partners");
    for p in iterable_or_empty_ref(&all_partners, "((st && st.partners) || []).map")? {
        let key = if truthy(p) { get(p, "id")? } else { p.clone() };
        partners.set(key, val_or_object(p.clone()));
    }
    let mut sides = [
        ("sales", Map::new(), 0.0_f64, 0.0_f64),
        ("purchase", Map::new(), 0.0_f64, 0.0_f64),
    ];
    let all = val_or_array_ref(soft_ref(st, "vouchers"));
    for v in for_each_ref(&all, "((st && st.vouchers) || [])")?.iter() {
        let side = vat_side(v)?;
        let date = tr_date(v)?;
        let Some((name, sign)) = side else { continue };
        if units_lt(&date, from) || units_gt(&date, to) {
            continue;
        }
        let p = val_or_object(
            partners
                .get(&get(v, "partnerId")?)
                .cloned()
                .unwrap_or_else(undefined),
        );
        let breakdown = val_or_object(get(v, "vatBreakdown")?);
        for rate in own_keys(&breakdown)? {
            let b = get(&breakdown, &rate)?;
            let base = sign * or0(&soft_truthy(&b, "base")?);
            let tax = sign * or0(&soft_truthy(&b, "tax")?);
            let mut row = Map::new();
            js_set(&mut row, "id", get(v, "id")?);
            js_set(&mut row, "type", get(v, "type")?);
            js_set(&mut row, "date", str_value(&date));
            js_set(&mut row, "rate", text_value(&rate));
            for field in ["invoiceForm", "invoiceSymbol", "invoiceNo", "invoiceDate"] {
                js_set(&mut row, field, or_empty_text(get(v, field)?));
            }
            let partner_name = {
                let own = get(v, "partnerName")?;
                if truthy(&own) { own } else { get(&p, "name")? }
            };
            js_set(&mut row, "partnerName", or_empty_text(partner_name));
            let tax_code = {
                let own = get(v, "partnerTaxCode")?;
                if truthy(&own) {
                    own
                } else {
                    get(&p, "taxCode")?
                }
            };
            js_set(&mut row, "taxCode", or_empty_text(tax_code));
            js_set(&mut row, "base", num(base));
            js_set(&mut row, "tax", num(tax));
            js_set(
                &mut row,
                "nonDeductible",
                Value::Bool(name == "purchase" && truthy(&get(v, "vatNonDeductible")?)),
            );
            let slot = usize::from(name == "purchase");
            let groups = &mut sides[slot].1;
            if !groups.contains_key(&rate) {
                let mut g = Map::new();
                js_set(&mut g, "rows", Value::Array(Vec::new()));
                js_set(&mut g, "base", num(0.0));
                js_set(&mut g, "tax", num(0.0));
                js_set(groups, &rate, Value::Object(g));
            }
            if let Some(Value::Object(g)) = groups.get_mut(&rate) {
                if let Some(Value::Array(rows)) = g.get_mut("rows") {
                    rows.push(Value::Object(row));
                }
                let was_base = g.get("base").map_or(0.0, to_number);
                let was_tax = g.get("tax").map_or(0.0, to_number);
                js_set(g, "base", num(was_base + base));
                js_set(g, "tax", num(was_tax + tax));
            }
            sides[slot].2 += base;
            sides[slot].3 += tax;
        }
    }
    let mut out = Map::new();
    for (name, groups, base, tax) in sides {
        let mut side = Map::new();
        js_set(&mut side, "groups", Value::Object(groups));
        js_set(&mut side, "base", num(base));
        js_set(&mut side, "tax", num(tax));
        js_set(&mut out, name, Value::Object(side));
    }
    Ok(Value::Object(out))
}

/// Port of `computeVat01` (`tax-reports-core.js:72`).
pub fn compute_vat01(st: Value, from: Value, to: Value, inputs: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    // `inputs = {}` is a default parameter: it stands in for `undefined`, never for `null`.
    let inputs = if is_undefined(&inputs) {
        Value::Object(Map::new())
    } else {
        ordered(inputs)
    };
    vat01(&st, &from, &to, &inputs)
}

fn vat01(st: &Value, from: &Value, to: &Value, inputs: &Value) -> Result<Value, String> {
    let list = vat_invoice_list(st, from, to)?;
    let sales = get(&list, "sales")?;
    let purchase = get(&list, "purchase")?;
    let sales_groups = get(&sales, "groups")?;
    let purchase_groups = get(&purchase, "groups")?;
    let version = if eq_literal(
        &get(&val_or_object(soft(st, "taxSettings")), "vat01Form")?,
        "TT89",
    ) && less_than(from, &text_value(TT89_FROM)) == Some(false)
    {
        "TT89"
    } else {
        "TT80"
    };
    let group_base = |rate: &str, field: &str| -> Result<f64, String> {
        let g = get(&sales_groups, rate)?;
        Ok(if truthy(&g) {
            to_number(&get(&g, field)?)
        } else {
            0.0
        })
    };
    let inp = |k: &str| -> Result<f64, String> { Ok(tr_round(&get(inputs, k)?)) };

    // `Object.values(...).flatMap(g => g.rows)`: a non-array `rows` is kept as one element.
    let mut purchases: Vec<Value> = Vec::new();
    for key in own_keys(&purchase_groups)? {
        let rows = get(&get(&purchase_groups, &key)?, "rows")?;
        match rows {
            Value::Array(items) => purchases.extend(items),
            other => purchases.push(other),
        }
    }

    let mut r: Map<String, Value> = Map::new();
    fn set(r: &mut Map<String, Value>, k: &str, v: f64) {
        js_set(r, k, num(v));
    }
    let sales_keys = own_keys(&sales_groups)?;
    js_set(
        &mut r,
        "21",
        Value::Bool(purchases.is_empty() && sales_keys.is_empty()),
    );
    set(&mut r, "22", inp("22")?);
    set(&mut r, "23", tr_round(&get(&purchase, "base")?));
    set(&mut r, "24", tr_round(&get(&purchase, "tax")?));
    set(&mut r, "23a", 0.0);
    set(&mut r, "24a", 0.0);
    let mut deductible = 0.0;
    for x in &purchases {
        if !truthy(&get(x, "nonDeductible")?) {
            deductible += to_number(&get(x, "tax")?);
        }
    }
    set(&mut r, "25", tr_round_f64(deductible));
    set(&mut r, "26", tr_round_f64(group_base("KCT", "base")?));
    set(&mut r, "29", tr_round_f64(group_base("0", "base")?));
    set(&mut r, "30", tr_round_f64(group_base("5", "base")?));
    set(&mut r, "31", tr_round_f64(group_base("5", "tax")?));
    set(
        &mut r,
        "32",
        tr_round_f64(group_base("10", "base")? + group_base("8", "base")?),
    );
    let v32 = to_number(&r["32"]);
    let reduction = to_number(&get(&vat_reduction_appendix(st, from, to)?, "reduction")?);
    set(&mut r, "33", tr_round_f64(v32 * 0.1) - reduction);
    set(&mut r, "32a", tr_round_f64(group_base("KKKNT", "base")?));
    if version == "TT89" {
        set(&mut r, "32b", inp("32b")?);
        set(&mut r, "34a", inp("34a")?);
    }
    let at = |r: &Map<String, Value>, k: &str| r.get(k).map_or(f64::NAN, to_number);
    let or_zero = |r: &Map<String, Value>, k: &str| n_or0(at(r, k));
    let v27 = at(&r, "29") + at(&r, "30") + at(&r, "32") + at(&r, "32a") - or_zero(&r, "32b");
    set(&mut r, "27", v27);
    let v28 = at(&r, "31") + at(&r, "33");
    set(&mut r, "28", v28);
    let v34 = at(&r, "26") + v27 + or_zero(&r, "34a");
    set(&mut r, "34", v34);
    set(&mut r, "35", v28);
    let v36 = v28 - at(&r, "25");
    set(&mut r, "36", v36);
    set(&mut r, "37", inp("37")?);
    set(&mut r, "38", inp("38")?);
    set(&mut r, "39a", inp("39a")?);
    let net = at(&r, "36") - at(&r, "22") + at(&r, "37") - at(&r, "38") - at(&r, "39a");
    let v40a = math_max(net, 0.0);
    set(&mut r, "40a", v40a);
    let v40b = math_min(inp("40b")?, v40a);
    set(&mut r, "40b", v40b);
    set(&mut r, "40", v40a - v40b);
    let v41 = math_max(-net, 0.0);
    set(&mut r, "41", v41);
    let v42 = math_min(inp("42")?, v41);
    set(&mut r, "42", v42);
    set(&mut r, "43", v41 - v42);

    let mut warnings: Vec<Value> = Vec::new();
    for rate in sales_keys.into_iter().chain(own_keys(&purchase_groups)?) {
        if !VAT_RATES.contains(&rate.as_str()) {
            warnings.push(text_value(&format!(
                "Thuế suất \"{rate}\" không thuộc nhóm nào của tờ khai — kiểm tra lại chứng từ."
            )));
        }
    }
    let mut out = Map::new();
    js_set(&mut out, "version", text_value(version));
    js_set(&mut out, "from", from.clone());
    js_set(&mut out, "to", to.clone());
    js_set(&mut out, "values", Value::Object(r));
    js_set(&mut out, "list", list);
    js_set(&mut out, "warnings", Value::Array(warnings));
    Ok(Value::Object(out))
}

/// Port of `suggestVatCarryForward` (`tax-reports-core.js:112`).
pub fn suggest_vat_carry_forward(st: Value, period: Value) -> Result<Value, String> {
    let (st, period) = (ordered(st), ordered(period));
    let mut dates: Vec<Value> = Vec::new();
    let all = soft_ref(&st, "vouchers");
    for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).filter")? {
        if vat_side(v)?.is_some() {
            let d = tr_date(v)?;
            if !d.is_empty() {
                dates.push(str_value(&d));
            }
        }
    }
    sort_default(&mut dates);
    // `!first` short-circuits before `period.from` is read.
    let Some(first) = dates.first().cloned() else {
        return Ok(num(0.0));
    };
    let period_from = get(&period, "from")?;
    if less_than(&first, &period_from) == Some(false) {
        return Ok(num(0.0));
    }
    let head: Units = s(&first).into_iter().take(4).collect();
    let mut p = period_of(
        &get(&period, "kind")?,
        to_number(&str_value(&head)),
        or1(1.0),
    );
    let mut carry = num(0.0);
    let mut i = 0;
    while less_than(&get(&p, "from")?, &period_from) == Some(true) && i < 400 {
        let mut inputs = Map::new();
        js_set(&mut inputs, "22", carry.clone());
        let values = get(
            &vat01(
                &st,
                &get(&p, "from")?,
                &get(&p, "to")?,
                &Value::Object(inputs),
            )?,
            "values",
        )?;
        carry = get(&values, "43")?;
        i += 1;
        p = shift_tax_report_period(p, num(1.0))?;
    }
    Ok(carry)
}

/// Port of `buildVatReductionAppendix` (`tax-reports-core.js:123`).
pub fn build_vat_reduction_appendix(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    vat_reduction_appendix(&st, &from, &to)
}

fn vat_reduction_appendix(st: &Value, from: &Value, to: &Value) -> Result<Value, String> {
    let rule = {
        let by_to = get_tax_rule(text_value("vat.reduced8.window"), to.clone())?;
        if truthy(&by_to) {
            by_to
        } else {
            get_tax_rule(text_value("vat.reduced8.window"), from.clone())?
        }
    };
    let settings = val_or_object(soft_truthy(&rule, "value")?);
    let rate = {
        let v = get(&settings, "rate")?;
        if is_undefined(&v) { num(8.0) } else { v }
    };
    let base_rate = {
        let v = get(&settings, "baseRate")?;
        if is_undefined(&v) { num(10.0) } else { v }
    };
    let product_of = create_product_resolver(&soft(st, "products"))?;
    let want = s(&rate);

    // `lines` is a plain object, so `Object.values` walks its index keys first.
    let mut lines: Map<String, Value> = Map::new();
    let all = val_or_array_ref(soft_ref(st, "vouchers"));
    for v in for_each_ref(&all, "((st && st.vouchers) || [])")?.iter() {
        let side = vat_side(v)?;
        let date = tr_date(v)?;
        let Some((side_name, sign)) = side else {
            continue;
        };
        if side_name != "sales" || units_lt(&date, from) || units_gt(&date, to) {
            continue;
        }
        for item in for_each(&val_or_array(get(v, "items")?), "(v.items || [])")? {
            if !truthy(&item) {
                continue;
            }
            let item_rate = get(&item, "vatRate")?;
            let own =
                !is_undefined(&item_rate) && !item_rate.is_null() && !eq_literal(&item_rate, "");
            let used = if own {
                item_rate
            } else {
                val_or0(get(v, "taxRate")?)
            };
            if vat_rate_key_of(&used) != want {
                continue;
            }
            let name = {
                let a = get(&item, "productName")?;
                if truthy(&a) {
                    a
                } else {
                    let b = get(&item, "name")?;
                    if truthy(&b) {
                        b
                    } else {
                        let product_id = get(&item, "productId")?;
                        let found = val_or_object(
                            product_of
                                .product_of(&product_id)
                                .cloned()
                                .unwrap_or_else(undefined),
                        );
                        let c = get(&found, "name")?;
                        if truthy(&c) {
                            c
                        } else if truthy(&product_id) {
                            product_id
                        } else {
                            text_value("")
                        }
                    }
                }
            };
            let key = units_str(&s(&name));
            if !lines.contains_key(&key) {
                let mut line = Map::new();
                js_set(&mut line, "name", name);
                js_set(&mut line, "base", num(0.0));
                js_set(&mut lines, &key, Value::Object(line));
            }
            if let Some(Value::Object(line)) = lines.get_mut(&key) {
                let was = line.get("base").map_or(0.0, to_number);
                js_set(line, "base", num(was + sign * or0(&get(&item, "amount")?)));
            }
        }
    }

    let spread_rate = to_number(&js_sub(&base_rate, &rate)?);
    let mut rows: Vec<Value> = Vec::new();
    let (mut total_base, mut total_reduction) = (0.0, 0.0);
    for line in lines.values() {
        let base = to_number(&get(line, "base")?);
        let reduction = tr_round_f64(base * spread_rate / 100.0);
        let mut row = spread(line)?;
        js_set(&mut row, "baseRate", base_rate.clone());
        js_set(&mut row, "rate", rate.clone());
        js_set(&mut row, "reduction", num(reduction));
        rows.push(Value::Object(row));
        total_base += base;
        total_reduction += reduction;
    }
    let mut out = Map::new();
    js_set(&mut out, "rule", rule.clone());
    let row_count = rows.len();
    js_set(&mut out, "rows", Value::Array(rows));
    js_set(&mut out, "base", num(total_base));
    js_set(&mut out, "reduction", num(total_reduction));
    js_set(
        &mut out,
        "warnings",
        Value::Array(if row_count > 0 && !truthy(&rule) {
            vec![text_value(
                "Có doanh số thuế suất 8% ngoài thời gian giảm thuế theo NĐ 174/2025 (01/7/2025–31/12/2026).",
            )]
        } else {
            Vec::new()
        }),
    );
    Ok(Value::Object(out))
}

/// Join a sliced template literal back together with its runtime holes.
fn fill(parts: &[&str], vals: &[&[u16]]) -> Units {
    let mut out = Units::new();
    for (i, p) in parts.iter().enumerate() {
        out.extend(units(p));
        if let Some(v) = vals.get(i) {
            out.extend_from_slice(v);
        }
    }
    out
}

/// `", "`-joined, the way the source's warnings build their lists.
fn join_comma(items: &[Value]) -> Units {
    let mut out = Units::new();
    for (i, x) in items.iter().enumerate() {
        if i > 0 {
            out.extend(units(", "));
        }
        out.extend(s(x));
    }
    out
}

/// `x.find(...)` / `x.filter(...)` on something that is not an array.
fn require_array_named(v: &Value, expr: &str, method: &str) -> Result<Vec<Value>, String> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ if is_nullish(v) => Err(read_of(v, method)),
        _ => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// JS `a <= b`: `LessThan(b, a)` must be exactly `false`.
fn js_le(a: &Value, b: &Value) -> bool {
    less_than(b, a) == Some(false)
}

/// `[...x, y]` of `v.entries || []` under `flatMap`: a truthy non-array is kept as one element.
fn flat_entries(v: Value) -> Vec<Value> {
    match val_or_array(v) {
        Value::Array(items) => items,
        other => vec![other],
    }
}

/// The longest-prefix walk `for (let i = code.length; i > 0 && !m; i--)`.
fn longest_prefix(map: &[(&str, Line)], code: &[u16]) -> Option<Line> {
    let mut i = code.len();
    while i > 0 {
        if let Some(found) = line_of(map, &units_str(&code[..i])) {
            return Some(found);
        }
        i -= 1;
    }
    None
}

/// `byCode[code].value`, which throws when the sheet has no such row.
fn sheet_value_strict(
    rows: &[SheetRow],
    by_code: &HashMap<String, usize>,
    code: &str,
) -> Result<f64, String> {
    by_code
        .get(code)
        .and_then(|&i| rows[i].value)
        .ok_or_else(|| read_of(&undefined(), "value"))
}

/// Port of `computeProfitLoss` (`tax-reports-core.js:151`).
pub fn compute_profit_loss(
    st: Value,
    from: Value,
    to: Value,
    exclude_id: Value,
) -> Result<Value, String> {
    let (st, from, to, exclude_id) = (ordered(st), ordered(from), ordered(to), ordered(exclude_id));
    profit_loss(&st, &from, &to, &exclude_id)
}

fn profit_loss(st: &Value, from: &Value, to: &Value, exclude_id: &Value) -> Result<Value, String> {
    let mut shell = spread(st)?;
    let mut vouchers: Vec<Value> = Vec::new();
    let all = soft_ref(st, "vouchers");
    for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).filter")? {
        if !truthy(v) || eq_literal(&*get_ref(v, "type")?, "period_close") {
            continue;
        }
        if truthy(exclude_id) && strict_eq(&*get_ref(v, "id")?, exclude_id) {
            continue;
        }
        vouchers.push(v.clone());
    }
    js_set(&mut shell, "vouchers", Value::Array(vouchers));
    let shell = Value::Object(shell);
    // The filtered list, read back out of the shell: the stray-account walk below needs it, and a
    // second copy of every voucher it kept is the one thing this function cannot afford.
    let vouchers: &[Value] = plain_object(&shell)
        .and_then(|o| o.get("vouchers"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);

    let turn = |code: &str| account_turnover(&shell, &text_value(code), from, to);
    let dr = |code: &str| -> Result<f64, String> {
        let t = turn(code)?;
        Ok(to_number(&get(&t, "debit")?) - to_number(&get(&t, "credit")?))
    };

    let s511 = turn("511")?;
    let mut r: Map<String, Value> = Map::new();
    js_set(&mut r, "sales", get(&s511, "credit")?);
    js_set(
        &mut r,
        "deductions",
        num(to_number(&get(&s511, "debit")?) + dr("521")?),
    );
    js_set(&mut r, "cogs", num(dr("632")?));
    js_set(&mut r, "finIncome", num(-dr("515")?));
    js_set(&mut r, "finExpense", num(dr("635")?));
    js_set(&mut r, "borrowingCost", num(0.0));
    js_set(&mut r, "selling", num(dr("641")?));
    js_set(&mut r, "admin", num(dr("642")?));
    js_set(&mut r, "otherIncome", num(-dr("711")?));
    js_set(&mut r, "otherExpense", num(dr("811")?));
    js_set(&mut r, "citDeferred", num(dr("8212")?));

    let at = |r: &Map<String, Value>, k: &str| r.get(k).map_or(f64::NAN, to_number);
    let cit_deferred = at(&r, "citDeferred");
    let cit_current = dr("821")? - cit_deferred;
    js_set(&mut r, "citCurrent", num(cit_current));
    let net_revenue = at(&r, "sales") - at(&r, "deductions");
    js_set(&mut r, "netRevenue", num(net_revenue));
    let gross_profit = net_revenue - at(&r, "cogs");
    js_set(&mut r, "grossProfit", num(gross_profit));
    let fin_income = at(&r, "finIncome");
    let operating =
        gross_profit + fin_income - at(&r, "finExpense") - at(&r, "selling") - at(&r, "admin");
    js_set(&mut r, "operatingProfit", num(operating));
    let other_income = at(&r, "otherIncome");
    let other_profit = other_income - at(&r, "otherExpense");
    js_set(&mut r, "otherProfit", num(other_profit));
    let before_tax = operating + other_profit;
    js_set(&mut r, "profitBeforeTax", num(before_tax));
    js_set(
        &mut r,
        "profitAfterTax",
        num(before_tax - cit_current - cit_deferred),
    );
    js_set(
        &mut r,
        "citRevenue",
        num(net_revenue + fin_income + other_income),
    );

    let mut stray: Vec<Value> = Vec::new();
    for v in vouchers {
        let d = tr_date(v)?;
        if (truthy(from) && units_lt(&d, from)) || (truthy(to) && units_gt(&d, to)) {
            continue;
        }
        let Value::Array(items) = get(v, "entries")? else {
            continue;
        };
        for e in items {
            for key in ["debit", "credit"] {
                let raw = if truthy(&e) { get(&e, key)? } else { e.clone() };
                let c = trim(&nullish_as_empty(&raw)).to_vec();
                let class58 = c.first().is_some_and(|&u| (0x35..=0x38).contains(&u));
                if class58 && !PL_PREFIXES.iter().any(|p| units_start_with(&c, p)) {
                    let val = str_value(&c);
                    if !stray.iter().any(|x| same_value_zero(x, &val)) {
                        stray.push(val);
                    }
                }
            }
        }
    }
    let warnings = if stray.is_empty() {
        Vec::new()
    } else {
        sort_default(&mut stray);
        vec![str_value(&fill(&PL_STRAY_W, &[&join_comma(&stray)]))]
    };
    js_set(&mut r, "warnings", Value::Array(warnings));
    Ok(Value::Object(r))
}

/// Port of `computeCitEstimate` (`tax-reports-core.js:188`).
pub fn compute_cit_estimate(st: Value, year: Value, quarter: Value) -> Result<Value, String> {
    let (st, year, quarter) = (ordered(st), ordered(year), ordered(quarter));
    cit_estimate(&st, to_number(&year), to_number(&quarter))
}

fn cit_estimate(st: &Value, year: f64, quarter_in: f64) -> Result<Value, String> {
    // `Math.min(Math.max(Number(quarter) || 4, 1), 4)`.
    let q0 = if quarter_in == 0.0 || quarter_in.is_nan() {
        4.0
    } else {
        quarter_in
    };
    let quarter = math_min(math_max(q0, 1.0), 4.0);
    let year_text = s(&num(year));
    let prev_text = s(&num(year - 1.0));
    let year_end = join_text(&[&year_text, &units("-12-31")]);

    let settings = val_or_object(soft(st, "taxSettings"));
    let prev_map = val_or_object(get(&settings, "prevYearRevenue")?);
    let override_v = get(&prev_map, &units_str(&year_text))?;
    let has_override =
        !is_undefined(&override_v) && !override_v.is_null() && !eq_literal(&override_v, "");

    let want_prefix = join_text(&[&prev_text, &units("-")]);
    let mut has_prev_vouchers = false;
    let all = soft_ref(st, "vouchers");
    for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).some")? {
        if tr_date(v)?.starts_with(want_prefix.as_slice()) {
            has_prev_vouchers = true;
            break;
        }
    }

    let prev_revenue = if has_override {
        n_or0(to_number(&override_v))
    } else {
        let pl = profit_loss(
            st,
            &str_value(&join_text(&[&prev_text, &units("-01-01")])),
            &str_value(&join_text(&[&prev_text, &units("-12-31")])),
            &undefined(),
        )?;
        to_number(&get(&pl, "citRevenue")?)
    };
    let warnings: Vec<Value> = if !has_override && !has_prev_vouchers {
        vec![str_value(&fill(&CIT_NOPREV_W, &[&prev_text, &prev_text]))]
    } else {
        Vec::new()
    };

    let rate_rule = get_tax_rule(text_value("cit.rateTiers"), str_value(&year_end))?;
    let tiers = if truthy(&rate_rule) {
        get(&rate_rule, "value")?
    } else {
        let mut t = Map::new();
        js_set(&mut t, "maxRevenue", Value::Null);
        js_set(&mut t, "rate", num(20.0));
        Value::Array(vec![Value::Object(t)])
    };
    let mut found: Option<Value> = None;
    for t in require_array_named(&tiers, "tiers", "find")? {
        let max = get(&t, "maxRevenue")?;
        if max.is_null() || js_le(&num(prev_revenue), &max) {
            found = Some(t);
            break;
        }
    }
    // `tiers.find(...).rate` throws when no tier matches.
    let rate = get(&found.ok_or_else(|| read_of(&undefined(), "rate"))?, "rate")?;
    let reduction_rule = get_tax_rule(text_value("cit.reduction30"), str_value(&year_end))?;

    let booked_of = |q: f64| -> Result<f64, String> {
        let want = str_value(&join_text(&[&year_text, &units("-Q"), &s(&num(q))]));
        let mut total = 0.0;
        let all = soft_ref(st, "vouchers");
        for v in iterable_or_empty_ref(&all, "((st && st.vouchers) || []).filter")? {
            if !truthy(v) || !eq_literal(&get(v, "type")?, "general_journal") {
                continue;
            }
            if !strict_eq(&get(v, "citProvision")?, &want) {
                continue;
            }
            for e in flat_entries(get(v, "entries")?) {
                // `String(e.credit)`, with no `?? ""`: a missing side reads as "undefined".
                let sign = if units_str(trim(&s(&get(&e, "credit")?))) == "3334" {
                    1.0
                } else if units_str(trim(&s(&get(&e, "debit")?))) == "3334" {
                    -1.0
                } else {
                    0.0
                };
                total += sign * or0(&get(&e, "amount")?);
            }
        }
        Ok(total)
    };

    let year_start = str_value(&join_text(&[&year_text, &units("-01-01")]));
    let mut booked_before = 0.0;
    let mut quarters: Vec<Value> = Vec::new();
    for q in [1.0_f64, 2.0, 3.0, 4.0] {
        let p = period_of(&text_value("quarter"), year, or1(q));
        let pl = profit_loss(st, &year_start, &get(&p, "to")?, &undefined())?;
        let taxable = math_max(tr_round(&get(&pl, "profitBeforeTax")?), 0.0);
        let gross = tr_round_f64(taxable * to_number(&rate) / 100.0);
        let reduction = if truthy(&reduction_rule) {
            let value = get(&reduction_rule, "value")?;
            if js_le(&get(&pl, "citRevenue")?, &get(&value, "maxRevenue")?) {
                tr_round_f64(gross * to_number(&get(&value, "percent")?) / 100.0)
            } else {
                0.0
            }
        } else {
            0.0
        };
        let tax_ytd = gross - reduction;
        let booked = tr_round_f64(booked_of(q)?);
        let mut row = Map::new();
        js_set(&mut row, "q", num(q));
        js_set(&mut row, "from", get(&p, "from")?);
        js_set(&mut row, "to", get(&p, "to")?);
        js_set(&mut row, "revenue", get(&pl, "citRevenue")?);
        js_set(&mut row, "profit", get(&pl, "profitBeforeTax")?);
        js_set(&mut row, "taxable", num(taxable));
        js_set(&mut row, "gross", num(gross));
        js_set(&mut row, "reduction", num(reduction));
        js_set(&mut row, "taxYtd", num(tax_ytd));
        js_set(&mut row, "booked", num(booked));
        js_set(
            &mut row,
            "amount",
            num(math_max(tax_ytd - booked_before, 0.0)),
        );
        booked_before += booked;
        quarters.push(Value::Object(row));
    }

    let annual = to_number(&get(&quarters[3], "taxYtd")?);
    let mut provisional = 0.0;
    for x in &quarters {
        provisional += to_number(&get(x, "booked")?);
    }
    let required80 = tr_round_f64(annual * CIT_MIN_SHARE);
    // `quarters[quarter - 1]` is undefined unless the clamped quarter is a whole number.
    let index = quarter - 1.0;
    let current = if index.fract() == 0.0 {
        quarters
            .get(index as usize)
            .cloned()
            .unwrap_or_else(undefined)
    } else {
        undefined()
    };

    let mut out = Map::new();
    js_set(&mut out, "year", num(year));
    js_set(&mut out, "quarter", num(quarter));
    js_set(&mut out, "prevRevenue", num(prev_revenue));
    js_set(&mut out, "prevRevenueOverride", Value::Bool(has_override));
    js_set(&mut out, "warnings", Value::Array(warnings));
    js_set(&mut out, "rate", rate);
    js_set(&mut out, "rateRule", rate_rule);
    js_set(&mut out, "reductionRule", reduction_rule);
    js_set(&mut out, "quarters", Value::Array(quarters));
    js_set(&mut out, "current", current);
    js_set(&mut out, "annual", num(annual));
    js_set(&mut out, "provisionalTotal", num(provisional));
    js_set(&mut out, "required80", num(required80));
    js_set(&mut out, "meets80", Value::Bool(provisional >= required80));
    js_set(
        &mut out,
        "shortfall",
        num(math_max(required80 - provisional, 0.0)),
    );
    js_set(
        &mut out,
        "account",
        text_value(if is_tt99_family(&soft(st, "accountingStandard")) {
            "82111"
        } else {
            "821"
        }),
    );
    Ok(Value::Object(out))
}

/// Port of `buildCitProvisionVoucher` (`tax-reports-core.js:228`).
pub fn build_cit_provision_voucher(
    st: Value,
    year: Value,
    quarter: Value,
) -> Result<Value, String> {
    let est = compute_cit_estimate(st, year, quarter)?;
    let cur = get(&est, "current")?;
    // `cur.q` throws when the clamped quarter was not a whole number.
    let q = get(&cur, "q")?;
    let est_year = get(&est, "year")?;
    let desc = fill(&CIT_DESC_T, &[&s(&q), &s(&est_year)]);
    let mut out = Map::new();
    js_set(&mut out, "type", text_value("general_journal"));
    js_set(&mut out, "date", get(&cur, "to")?);
    js_set(
        &mut out,
        "citProvision",
        str_value(&fill(&CIT_PROVISION_T, &[&s(&est_year), &s(&q)])),
    );
    js_set(&mut out, "description", str_value(&desc));
    let amount = get(&cur, "amount")?;
    js_set(&mut out, "amount", amount.clone());
    js_set(&mut out, "totalAmount", amount.clone());
    let entries = if gt_zero(&amount) {
        let mut e = Map::new();
        js_set(&mut e, "debit", get(&est, "account")?);
        js_set(&mut e, "credit", text_value("3334"));
        js_set(&mut e, "amount", amount);
        js_set(&mut e, "desc", str_value(&desc));
        vec![Value::Object(e)]
    } else {
        Vec::new()
    };
    js_set(&mut out, "entries", Value::Array(entries));
    Ok(Value::Object(out))
}

/// Port of `buildPeriodCloseVoucher` (`tax-reports-core.js:240`).
pub fn build_period_close_voucher(from: Value, to: Value) -> Result<Value, String> {
    let (from, to) = (ordered(from), ordered(to));
    let mut out = Map::new();
    js_set(&mut out, "type", text_value("period_close"));
    js_set(&mut out, "date", to.clone());
    js_set(&mut out, "periodFrom", from.clone());
    js_set(&mut out, "periodTo", to.clone());
    js_set(
        &mut out,
        "description",
        str_value(&join_text(&[
            &units(PERIOD_CLOSE_DESC_HEAD),
            &s(&from),
            &units(PERIOD_CLOSE_DESC_SEP),
            &s(&to),
        ])),
    );
    js_set(&mut out, "entries", Value::Array(Vec::new()));
    Ok(Value::Object(out))
}

/// Port of `trClosingNets` (`tax-reports-core.js:440`).
pub fn tr_closing_nets(st: Value, to: Value) -> Result<Value, String> {
    let (st, to) = (ordered(st), ordered(to));
    Ok(Value::Object(closing_nets(&st, &to)?))
}

/// Port of `buildBalanceSheet` (`tax-reports-core.js:471`). `trPartnerDebtSides` writes
/// `remainingDebt` into the caller's vouchers, so `st` comes in by `&mut`.
pub fn build_balance_sheet(st: &mut Value, to: Value) -> Result<Value, String> {
    js_order_deep(st);
    let to = ordered(to);
    let tt99 = is_tt99_family(&soft(st, "accountingStandard"));
    let (map, rows_text, form) = if tt99 {
        (&B01_TT99_MAP[..], B01_TT99_ROWS, B01_TT99_FORM)
    } else {
        (&B01A_TT133_MAP[..], B01A_TT133_ROWS, B01_TT133_FORM)
    };
    let mut leaf: HashMap<String, f64> = HashMap::new();
    let mut unmapped: Vec<(Units, f64)> = Vec::new();
    let mut warnings: Vec<Value> = Vec::new();
    // Runs first, and writes through, so its writes survive anything that throws below.
    let debt = partner_debt_sides(st, &to)?;
    let mut debt_ledger = 0.0;
    for (code, raw) in &closing_nets(st, &to)? {
        let net = math_round(to_number(raw) * 100.0) / 100.0;
        if net == 0.0 || net.is_nan() || code.starts_with('0') {
            continue;
        }
        if code.starts_with("131") || code.starts_with("331") {
            debt_ledger += net;
            continue;
        }
        let cu = units(code);
        let Some(m) = longest_prefix(map, &cu) else {
            unmapped.push((cu, net));
            continue;
        };
        let line = match m {
            Line::One(l) => l,
            Line::Two(a, b) => {
                if net > 0.0 {
                    a
                } else {
                    b
                }
            }
        };
        let digits = !line.is_empty() && line.bytes().all(|c| c.is_ascii_digit());
        let value = if digits && to_number(&text_value(line)) < 300.0 {
            net
        } else {
            -net
        };
        leaf_add(&mut leaf, line, value);
    }
    let [receivable, overpaid, payable, supplier_receivable] = debt;
    leaf_add(&mut leaf, "131", receivable);
    leaf_add(&mut leaf, "312", overpaid);
    leaf_add(&mut leaf, "132", supplier_receivable);
    leaf_add(&mut leaf, "311", payable);
    let diff =
        math_round((debt_ledger - (receivable - overpaid + supplier_receivable - payable)) * 100.0)
            / 100.0;
    if diff.abs() >= 1.0 {
        if diff > 0.0 {
            leaf_add(&mut leaf, "131", diff);
        } else {
            leaf_add(&mut leaf, "311", -diff);
        }
        warnings.push(str_value(&fill(
            &BS_DIFF_W,
            &[
                &tr_money_f64(diff),
                &units(if diff > 0.0 { "131" } else { "311" }),
            ],
        )));
    }

    let (rows, by_code) = tr_sheet_values(rows_text, &leaf)?;
    if !unmapped.is_empty() {
        let items: Vec<Value> = unmapped
            .iter()
            .map(|(code, net)| {
                str_value(&fill(
                    &BS_UNMAPPED_ITEM_T,
                    &[
                        code,
                        &units(if *net > 0.0 { "dư Nợ" } else { "dư Có" }),
                        &tr_money_f64(net.abs()),
                    ],
                ))
            })
            .collect();
        warnings.push(str_value(&fill(&BS_UNMAPPED_W, &[&join_comma(&items)])));
    }
    let (asset_code, source_code) = if tt99 { ("280", "440") } else { ("200", "500") };

    let mut out = Map::new();
    js_set(&mut out, "form", text_value(form));
    js_set(&mut out, "to", to);
    js_set(&mut out, "rows", sheet_rows_value(&rows));
    js_set(
        &mut out,
        "unmapped",
        Value::Array(
            unmapped
                .iter()
                .map(|(code, net)| {
                    let mut o = Map::new();
                    js_set(&mut o, "code", str_value(code));
                    js_set(&mut o, "net", num(*net));
                    Value::Object(o)
                })
                .collect(),
        ),
    );
    js_set(&mut out, "warnings", Value::Array(warnings));
    js_set(&mut out, "notes", Value::Array(vec![text_value(B01_NOTE)]));
    // `!!debt`: `trPartnerDebtSides` never returns null here (`core/rust/RULES.md` rule 1).
    js_set(&mut out, "partnerBased", Value::Bool(true));
    let total_assets = sheet_value_strict(&rows, &by_code, asset_code)?;
    js_set(&mut out, "totalAssets", num(total_assets));
    let total_sources = sheet_value_strict(&rows, &by_code, source_code)?;
    js_set(&mut out, "totalSources", num(total_sources));
    js_set(
        &mut out,
        "balanced",
        Value::Bool((total_assets - total_sources).abs() < 1.0),
    );
    Ok(Value::Object(out))
}

/// Port of `buildIncomeStatement` (`tax-reports-core.js:509`).
pub fn build_income_statement(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    let p = profit_loss(&st, &from, &to, &undefined())?;
    let tt99 = is_tt99_family(&soft(&st, "accountingStandard"));
    let f = |k: &str| -> Result<Value, String> { get(&p, k) };
    let n = |k: &str| -> Result<f64, String> { Ok(to_number(&get(&p, k)?)) };
    let (defs, values): (&[(&str, &str)], Vec<Value>) = if tt99 {
        (
            &B02_TT99_ROWS,
            vec![
                f("sales")?,
                f("deductions")?,
                f("netRevenue")?,
                f("cogs")?,
                f("grossProfit")?,
                num(0.0),
                f("finIncome")?,
                f("finExpense")?,
                f("borrowingCost")?,
                f("selling")?,
                f("admin")?,
                f("operatingProfit")?,
                f("otherIncome")?,
                f("otherExpense")?,
                f("otherProfit")?,
                f("profitBeforeTax")?,
                f("citCurrent")?,
                f("citDeferred")?,
                f("profitAfterTax")?,
                Value::Null,
                Value::Null,
            ],
        )
    } else {
        (
            &B02_TT133_ROWS,
            vec![
                f("sales")?,
                f("deductions")?,
                f("netRevenue")?,
                f("cogs")?,
                f("grossProfit")?,
                f("finIncome")?,
                f("finExpense")?,
                f("borrowingCost")?,
                num(n("selling")? + n("admin")?),
                f("operatingProfit")?,
                f("otherIncome")?,
                f("otherExpense")?,
                f("otherProfit")?,
                f("profitBeforeTax")?,
                num(n("citCurrent")? + n("citDeferred")?),
                f("profitAfterTax")?,
            ],
        )
    };
    let rows: Vec<Value> = defs
        .iter()
        .zip(values)
        .map(|((code, name), value)| {
            let mut o = Map::new();
            js_set(&mut o, "code", text_value(code));
            js_set(&mut o, "name", text_value(name));
            js_set(&mut o, "value", value);
            Value::Object(o)
        })
        .collect();
    let mut out = Map::new();
    js_set(
        &mut out,
        "form",
        text_value(if tt99 { B02_TT99_FORM } else { B02_TT133_FORM }),
    );
    js_set(&mut out, "from", from);
    js_set(&mut out, "to", to);
    js_set(&mut out, "rows", Value::Array(rows));
    // `warnings: p.warnings` aliases the same array the `pl` entry holds.
    let warnings = get(&p, "warnings")?;
    js_set(&mut out, "pl", p);
    js_set(&mut out, "warnings", warnings);
    Ok(Value::Object(out))
}

/// Port of `buildCashFlowStatement` (`tax-reports-core.js:642`).
pub fn build_cash_flow_statement(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    let tt99 = is_tt99_family(&soft(&st, "accountingStandard"));
    let (map, rows_text, form, note_branch) = if tt99 {
        (
            &B03_TT99_MAP[..],
            b03_rows(true),
            B03_TT99_FORM,
            B03_NOTE_TT99,
        )
    } else {
        (
            &B03_TT133_MAP[..],
            b03_rows(false),
            B03_TT133_FORM,
            B03_NOTE_TT133,
        )
    };
    let note = join_text(&[
        &units(B03_NOTE_HEAD),
        &units(note_branch),
        &units(B03_NOTE_REST),
    ]);
    let is_cash = |c: &str| tr_is_cash(tt99, c);

    let mut moves: Map<String, Value> = Map::new();
    let all = val_or_array_ref(soft_ref(&st, "vouchers"));
    for v in for_each_ref(&all, "((st && st.vouchers) || [])")?.iter() {
        let d = tr_date(v)?;
        if !truthy(v)
            || eq_literal(&get(v, "type")?, "period_close")
            || units_lt(&d, &from)
            || units_gt(&d, &to)
        {
            continue;
        }
        let Value::Array(items) = get(v, "entries")? else {
            continue;
        };
        for e in items {
            if !truthy(&e) {
                continue;
            }
            let amount = or0(&get(&e, "amount")?);
            let sides = [(get(&e, "debit")?, amount), (get(&e, "credit")?, -amount)];
            for (raw, a) in sides {
                let c = units_str(trim(&nullish_as_empty(&raw)));
                let was = moves.get(&c).map_or(0.0, |v| n_or0(to_number(v)));
                js_set(&mut moves, &c, num(was + a));
            }
        }
    }

    let mut groups: Map<String, Value> = Map::new();
    let mut stray: Vec<Value> = Vec::new();
    for (code, raw) in &moves {
        let m = to_number(raw);
        let rounded = math_round(m * 100.0);
        if is_cash(code) || rounded == 0.0 || rounded.is_nan() {
            continue;
        }
        let cu = units(code);
        let line = longest_prefix(map, &cu).unwrap_or_else(|| {
            stray.push(if cu.is_empty() {
                text_value(CF_STRAY_EMPTY)
            } else {
                str_value(&cu)
            });
            Line::One("07")
        });
        let key = match line {
            Line::One(l) => l.to_string(),
            Line::Two(a, b) => format!("{a}/{b}"),
        };
        let was = groups.get(&key).map_or(0.0, |v| n_or0(to_number(v)));
        js_set(&mut groups, &key, num(was - m));
    }

    let mut leaf: HashMap<String, f64> = HashMap::new();
    for (key, raw) in &groups {
        let value = to_number(raw);
        let mut halves = key.split('/');
        let neg = halves.next().unwrap_or("");
        let line = match halves.next() {
            Some(pos) if !pos.is_empty() && value > 0.0 => pos,
            _ => neg,
        };
        leaf_add(&mut leaf, line, value);
    }
    let opening = tr_sum(
        &closing_nets(&st, &str_value(&tr_day_before(&from)?))?,
        &is_cash,
    );
    let closing = tr_sum(&closing_nets(&st, &to)?, &is_cash);
    leaf.insert("60".to_string(), opening);

    let (rows, by_code) = tr_sheet_values(rows_text, &leaf)?;
    let v70 = sheet_value_strict(&rows, &by_code, "70")?;
    let reconciled = (v70 - closing).abs() < 1.0;
    let mut warnings: Vec<Value> = Vec::new();
    if !stray.is_empty() {
        sort_default(&mut stray);
        warnings.push(str_value(&fill(&CF_STRAY_W, &[&join_comma(&stray)])));
    }
    if !reconciled {
        warnings.push(str_value(&fill(
            &CF_RECON_W,
            &[
                &tr_money_f64(v70),
                &units(if tt99 {
                    "111+112+113+1281"
                } else {
                    "111+112+113"
                }),
                &tr_money_f64(closing),
            ],
        )));
    }

    let mut out = Map::new();
    js_set(&mut out, "form", text_value(form));
    js_set(&mut out, "from", from);
    js_set(&mut out, "to", to);
    js_set(&mut out, "rows", sheet_rows_value(&rows));
    js_set(&mut out, "opening", num(opening));
    js_set(&mut out, "closing", num(closing));
    js_set(
        &mut out,
        "netFlow",
        num(sheet_value_strict(&rows, &by_code, "50")?),
    );
    js_set(&mut out, "reconciled", Value::Bool(reconciled));
    js_set(&mut out, "warnings", Value::Array(warnings));
    js_set(&mut out, "notes", Value::Array(vec![str_value(&note)]));
    Ok(Value::Object(out))
}

/// Port of `buildAccountBalanceTable` (`tax-reports-core.js:686`).
pub fn build_account_balance_table(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    let std = soft(&st, "accountingStandard");
    let chart = get_chart_of_accounts(std.clone())?;
    // `new Map(pairs)`: a repeated code keeps its first position and takes the later name.
    let mut level1: Vec<(Units, Value)> = Vec::new();
    for a in require_array_named(&chart, "getChartOfAccounts(std)", "filter")? {
        let Some(code) = string_units(&get(&a, "code")?) else {
            continue;
        };
        if code.len() != 3 {
            continue;
        }
        let name = get(&a, "name")?;
        match level1.iter_mut().find(|(k, _)| *k == code) {
            Some(slot) => slot.1 = name,
            None => level1.push((code, name)),
        }
    }
    let seen = |level1: &mut Vec<(Units, Value)>, c: Value| {
        let t: Units = trim(&nullish_as_empty(&c))
            .iter()
            .copied()
            .take(3)
            .collect();
        let ok = t.len() == 3
            && (0x31..=0x39).contains(&t[0])
            && is_ascii_digit(t[1])
            && is_ascii_digit(t[2]);
        if ok && !level1.iter().any(|(k, _)| *k == t) {
            level1.push((t, text_value(OFF_CATALOG_NAME)));
        }
    };
    let all = val_or_array_ref(soft_ref(&st, "vouchers"));
    let all = for_each_ref(&all, "((st && st.vouchers) || [])")?;
    for v in all.iter() {
        let entries = if truthy(v) {
            get_ref(v, "entries")?
        } else {
            Cow::Borrowed(undefined_ref())
        };
        if let Value::Array(items) = &*entries {
            for e in items {
                if truthy(e) {
                    seen(&mut level1, get(e, "debit")?);
                    seen(&mut level1, get(e, "credit")?);
                }
            }
        }
    }
    let initial = val_or_object(soft(&st, "initialBalances"));
    for k in own_keys(&initial)? {
        seen(&mut level1, text_value(&k));
    }
    // `localeCompare` over these three-digit ASCII codes is plain code-unit order.
    level1.sort_by(|(a, _), (b, _)| a.cmp(b));

    const KEYS: [&str; 6] = [
        "openDebit",
        "openCredit",
        "debit",
        "credit",
        "closeDebit",
        "closeCredit",
    ];
    let mut mapped: Vec<Value> = Vec::new();
    for (code, name) in &level1 {
        let t = account_turnover(&st, &str_value(code), &from, &to)?;
        let mut o = Map::new();
        js_set(&mut o, "code", str_value(code));
        js_set(&mut o, "name", name.clone());
        for k in own_keys(&t)? {
            js_set(&mut o, &k, get(&t, &k)?);
        }
        mapped.push(Value::Object(o));
    }
    let mut rows: Vec<Value> = Vec::new();
    for r in mapped {
        let mut keep = false;
        for k in KEYS {
            if truthy(&get(&r, k)?) {
                keep = true;
                break;
            }
        }
        if keep {
            rows.push(r);
        }
    }
    let mut total = Map::new();
    for k in KEYS {
        let mut sum = 0.0;
        for r in &rows {
            sum += to_number(&get(r, k)?);
        }
        js_set(&mut total, k, num(sum));
    }
    let at = |k: &str| total.get(k).map_or(f64::NAN, to_number);
    let balanced = [
        ("openDebit", "openCredit"),
        ("debit", "credit"),
        ("closeDebit", "closeCredit"),
    ]
    .into_iter()
    .all(|(a, b)| (at(a) - at(b)).abs() < 1.0);

    let mut out = Map::new();
    js_set(
        &mut out,
        "form",
        text_value(if is_tt99_family(&std) {
            F01_TT99_FORM
        } else {
            F01_TT133_FORM
        }),
    );
    js_set(&mut out, "from", from);
    js_set(&mut out, "to", to);
    js_set(&mut out, "rows", Value::Array(rows));
    js_set(&mut out, "total", Value::Object(total));
    js_set(&mut out, "balanced", Value::Bool(balanced));
    Ok(Value::Object(out))
}

/// Port of `buildFinancialNotes` (`tax-reports-core.js:714`).
pub fn build_financial_notes(st: Value, from: Value, to: Value) -> Result<Value, String> {
    let (st, from, to) = (ordered(st), ordered(from), ordered(to));
    let tt99 = is_tt99_family(&soft(&st, "accountingStandard"));
    let nets = [
        closing_nets(&st, &str_value(&tr_day_before(&from)?))?,
        closing_nets(&st, &to)?,
    ];
    let mut tables: Vec<Value> = Vec::new();
    for (title, lines) in B09_TABLES {
        let mut rows: Vec<Value> = Vec::new();
        let (mut total_open, mut total_close) = (0.0, 0.0);
        for &(prefix, name, test, credit) in lines {
            let sign = if credit { -1.0 } else { 1.0 };
            let pred: Box<dyn Fn(&str) -> bool> = match test {
                Test::Fa21 => Box::new(|c: &str| {
                    let b = c.as_bytes();
                    b.len() >= 3
                        && b[0] == b'2'
                        && b[1] == b'1'
                        && matches!(b[2], b'1' | b'2' | b'3')
                }),
                Test::Class59 => Box::new(|c: &str| {
                    c.as_bytes()
                        .first()
                        .is_some_and(|&x| (b'5'..=b'9').contains(&x))
                }),
                Test::Prefix => Box::new(move |c: &str| c.starts_with(prefix)),
            };
            let open = sign * tr_sum(&nets[0], &pred);
            let close = sign * tr_sum(&nets[1], &pred);
            let mut o = Map::new();
            js_set(&mut o, "name", text_value(name));
            js_set(&mut o, "open", num(open));
            js_set(&mut o, "close", num(close));
            rows.push(Value::Object(o));
            total_open += open;
            total_close += close;
        }
        let mut t = Map::new();
        js_set(&mut t, "name", text_value(B09_TOTAL_ROW));
        js_set(&mut t, "open", num(total_open));
        js_set(&mut t, "close", num(total_close));
        js_set(&mut t, "total", Value::Bool(true));
        rows.push(Value::Object(t));
        let mut table = Map::new();
        js_set(&mut table, "title", text_value(title));
        js_set(&mut table, "rows", Value::Array(rows));
        tables.push(Value::Object(table));
    }

    let info = vec![
        str_value(&fill(
            &NOTE_COMPANY_T,
            &[&s(&or_empty_text(soft(&st, "companyName")))],
        )),
        str_value(&fill(
            &NOTE_TAXCODE_T,
            &[&s(&or_empty_text(soft(&st, "taxCode")))],
        )),
        str_value(&fill(
            &NOTE_ADDRESS_T,
            &[&s(&or_empty_text(soft(&st, "address")))],
        )),
        str_value(&fill(&NOTE_PERIOD_T, &[&dmy_units(&from), &dmy_units(&to)])),
    ];
    let mut policies: Vec<Value> = vec![str_value(&fill(
        &B09_POLICY0_T,
        &[&units(if tt99 {
            B09_POLICY0_TT99
        } else {
            B09_POLICY0_TT133
        })],
    ))];
    policies.extend(B09_POLICIES_REST.iter().map(|p| text_value(p)));

    let mut out = Map::new();
    js_set(
        &mut out,
        "form",
        text_value(if tt99 { B09_TT99_FORM } else { B09_TT133_FORM }),
    );
    js_set(&mut out, "from", from);
    js_set(&mut out, "to", to);
    js_set(&mut out, "info", Value::Array(info));
    js_set(&mut out, "policies", Value::Array(policies));
    js_set(&mut out, "tables", Value::Array(tables));
    Ok(Value::Object(out))
}

/// Port of `trMoney` (`tax-reports-core.js:21`).
pub fn tr_money(value: Value) -> Result<Value, String> {
    Ok(money_value(&ordered(value)))
}

/// Port of `trDmy` (`tax-reports-core.js:637`).
pub fn tr_dmy(iso: Value) -> Result<Value, String> {
    Ok(str_value(&dmy_units(&ordered(iso))))
}
