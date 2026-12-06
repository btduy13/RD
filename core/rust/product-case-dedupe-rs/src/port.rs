//! The Rust port of `product-case-dedupe.js`.
//!
//! Strings are UTF-16 code units (`Units`) because the source compares, trims and measures them
//! as JS does. `dedupeProductCatalogOnState` here always takes the `Date.now()` branch: the
//! source's `options.touchUpdatedAt` is a function and cannot cross the JSON binding.
//! `relinkVoucherProductIds` stays in JS (it takes that function); its body is inlined below
//! for `dedupeProductCatalogOnState`, which calls it.

#![forbid(unsafe_code)]

mod pinned;

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use crate::js;

type Units = Vec<u16>;
type Res<T> = Result<T, String>;
type Obj = Map<String, Value>;
type Index<'a> = (HashMap<Units, &'a Value>, HashMap<Units, &'a Value>);

/// What a JSON value is in JS terms; `{"$undefined":true}`, `{"$num":..}` and `{"$utf16":..}`
/// stand for what JSON cannot hold.
enum K<'a> {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Units),
    Arr(&'a [Value]),
    Obj(&'a Obj),
}

fn kind(v: &Value) -> K<'_> {
    match v {
        Value::Null => K::Null,
        Value::Bool(b) => K::Bool(*b),
        Value::Number(n) => K::Num(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => K::Str(s.encode_utf16().collect()),
        Value::Array(a) => K::Arr(a),
        Value::Object(_) if js::is_undefined(v) => K::Undef,
        Value::Object(m) => match (js::as_number(v), js::string_units(v)) {
            (Some(n), _) => K::Num(n),
            (_, Some(u)) => K::Str(u),
            _ => K::Obj(m),
        },
    }
}

fn kd(o: Option<&Value>) -> K<'_> {
    o.map_or(K::Undef, kind)
}

fn truthy(k: &K) -> bool {
    match k {
        K::Undef | K::Null => false,
        K::Bool(b) => *b,
        K::Num(n) => *n != 0.0 && !n.is_nan(),
        K::Str(s) => !s.is_empty(),
        K::Arr(_) | K::Obj(_) => true,
    }
}

fn nullish(k: &K) -> bool {
    matches!(k, K::Undef | K::Null)
}

fn units(s: &str) -> Units {
    s.encode_utf16().collect()
}

fn type_error(msg: &str) -> String {
    format!("TypeError: {msg}")
}

/// `String(x)`.
fn to_js_string(k: &K) -> Units {
    match k {
        K::Undef => units("undefined"),
        K::Null => units("null"),
        K::Bool(b) => units(&b.to_string()),
        K::Num(n) => units(&js::number_to_string(*n)),
        K::Str(s) => s.clone(),
        K::Arr(a) => a
            .iter()
            .map(|el| match kind(el) {
                e if nullish(&e) => Units::new(),
                e => to_js_string(&e),
            })
            .collect::<Vec<_>>()
            .join(&u16::from(b',')),
        K::Obj(_) => ["[object ", "Object", "]"]
            .iter()
            .flat_map(|p| units(p))
            .collect(),
    }
}

fn str_full(o: Option<&Value>) -> Units {
    to_js_string(&kd(o))
}

/// `String(x || "")`.
fn str_or_empty(o: Option<&Value>) -> Units {
    let k = kd(o);
    if truthy(&k) {
        to_js_string(&k)
    } else {
        Units::new()
    }
}

/// `String.prototype.trim`.
fn trim(u: &[u16]) -> &[u16] {
    let space = |c: &u16| matches!(*c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF);
    let start = u.iter().position(|c| !space(c)).unwrap_or(u.len());
    let end = u.iter().rposition(|c| !space(c)).map_or(start, |i| i + 1);
    &u[start..end]
}

/// `trim().toUpperCase()` or `trim().toLowerCase()`; lone surrogates stay as they are.
fn trim_case(u: &[u16], upper: bool) -> Units {
    let (mut out, mut run) = (Units::new(), String::new());
    let flush = |run: &mut String, out: &mut Units| {
        let mapped = if upper {
            run.to_uppercase()
        } else {
            run.to_lowercase()
        };
        out.extend(mapped.encode_utf16());
        run.clear();
    };
    for r in char::decode_utf16(trim(u).iter().copied()) {
        match r {
            Ok(c) => run.push(c),
            Err(e) => {
                flush(&mut run, &mut out);
                out.push(e.unpaired_surrogate());
            }
        }
    }
    flush(&mut run, &mut out);
    out
}

/// `productIdKey`.
fn key_units(o: Option<&Value>) -> Units {
    trim_case(&str_or_empty(o), false)
}

/// `normalizeProductId`.
fn normalize_units(o: Option<&Value>) -> Units {
    trim_case(&str_or_empty(o), true)
}

/// `Number(string)`.
fn parse_number_units(u: &[u16]) -> f64 {
    let Ok(s) = String::from_utf16(trim(u)) else {
        return f64::NAN;
    };
    if s.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0b", 2), ("0o", 8)] {
        if s.get(..2).is_some_and(|h| h.eq_ignore_ascii_case(prefix)) {
            let digit = |n: f64, c: char| {
                c.to_digit(radix)
                    .map(|d| n * f64::from(radix) + f64::from(d))
            };
            return match &s[2..] {
                "" => f64::NAN,
                rest => rest.chars().try_fold(0.0, digit).unwrap_or(f64::NAN),
            };
        }
    }
    let (negative, body) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s.strip_prefix('+').unwrap_or(&s)),
    };
    if body == js::number_to_string(f64::INFINITY) {
        return if negative {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let plain = body
        .bytes()
        .all(|b| b.is_ascii_digit() || b".eE+-".contains(&b));
    if plain {
        s.parse().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// `Number(x)`.
fn to_number(o: Option<&Value>) -> f64 {
    match kd(o) {
        K::Undef | K::Obj(_) => f64::NAN,
        K::Null => 0.0,
        K::Bool(b) => f64::from(u8::from(b)),
        K::Num(n) => n,
        K::Str(s) => parse_number_units(&s),
        K::Arr(a) => parse_number_units(&to_js_string(&K::Arr(a))),
    }
}

/// `Number(x) || 0`.
fn num_or0(o: Option<&Value>) -> f64 {
    let n = to_number(o);
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// `x.name`: throws on null and undefined, is undefined on every other non-object.
fn prop<'a>(v: &'a Value, name: &str) -> Res<Option<&'a Value>> {
    match kind(v) {
        K::Undef => Err(type_error(&format!(
            "Cannot read properties of undefined (reading '{name}')"
        ))),
        K::Null => Err(type_error(&format!(
            "Cannot read properties of null (reading '{name}')"
        ))),
        K::Obj(m) => Ok(m.get(name)),
        _ => Ok(None),
    }
}

fn now() -> Value {
    js::number(pinned::now_ms())
}

fn set(m: &mut Obj, key: &str, v: Value) {
    m.insert(key.to_string(), v);
}

/// The receiver of `(x || []).method(...)`.
fn list_of<'a>(v: Option<&'a Value>, expr: &str, method: &str) -> Res<&'a [Value]> {
    match kd(v) {
        k if !truthy(&k) => Ok(&[]),
        K::Arr(a) => Ok(a),
        _ => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// Every voucher item. `lenient` is the `v && Array.isArray(v.items) ? v.items : []` form; the
/// other form reads `(v.items || [])` and throws where that does.
fn voucher_items<'a>(
    vouchers: Option<&'a Value>,
    expr: &str,
    lenient: bool,
) -> Res<Vec<&'a Value>> {
    let mut out = Vec::new();
    for v in list_of(vouchers, expr, "forEach")? {
        if !lenient {
            out.extend(list_of(prop(v, "items")?, "(v.items || [])", "forEach")?);
        } else if let K::Obj(m) = kind(v)
            && let Some(Value::Array(items)) = m.get("items")
        {
            out.extend(items);
        }
    }
    Ok(out)
}

/// Position in `group` of the product `pickCanonicalProduct` returns.
fn pick_canonical(group: &[usize], products: &[Value], vouchers: Option<&Value>) -> Res<usize> {
    let refs_of = |id: Option<&Value>| -> Res<f64> {
        let key = key_units(id);
        let mut count = 0.0;
        if !key.is_empty() {
            for item in voucher_items(vouchers, "(vouchers || [])", false)? {
                count += f64::from(u8::from(key_units(prop(item, "productId")?) == key));
            }
        }
        Ok(count)
    };
    let compare = |a: usize, b: usize| -> Res<f64> {
        let (pa, pb) = (&products[group[a]], &products[group[b]]);
        let (a_id, b_id) = (prop(pa, "id")?, prop(pb, "id")?);
        let ref_diff = refs_of(b_id)? - refs_of(a_id)?;
        let stock_diff = num_or0(prop(pb, "stock")?) - num_or0(prop(pa, "stock")?);
        if ref_diff != 0.0 || stock_diff != 0.0 {
            return Ok(if ref_diff != 0.0 {
                ref_diff
            } else {
                stock_diff
            });
        }
        let (a_norm, b_norm) = (normalize_units(a_id), normalize_units(b_id));
        let (a_str, b_str) = (str_full(a_id), str_full(b_id));
        Ok(if a_norm == a_str && b_norm != b_str {
            -1.0
        } else if b_norm == b_str && a_norm != a_str {
            1.0
        } else {
            a_str.len() as f64 - b_str.len() as f64
        })
    };
    let mut order: Vec<usize> = (0..group.len()).collect();
    let mut failed = None;
    js::sort(&mut order, |&a, &b| {
        if failed.is_some() {
            return 0.0;
        }
        compare(a, b).unwrap_or_else(|e| {
            failed = Some(e);
            0.0
        })
    });
    failed.map_or(Ok(order[0]), Err)
}

/// `mergeProductRecordFields` with `touchUpdatedAt` absent.
fn merge_product_record_fields(c: &mut Obj, others: &[Obj]) {
    let mut total_stock = num_or0(c.get("stock"));
    let mut total_value = to_number(c.get("totalValue"));
    if !total_value.is_finite() {
        total_value = total_stock * num_or0(c.get("avgCost"));
    }
    let fill = |c: &mut Obj, o: &Obj, field: &str, missing: fn(&K) -> bool| {
        if missing(&kd(c.get(field))) && !missing(&kd(o.get(field))) {
            set(c, field, o[field].clone());
        }
    };
    for o in others {
        let o_stock = num_or0(o.get("stock"));
        let mut o_value = to_number(o.get("totalValue"));
        if !o_value.is_finite() {
            o_value = o_stock * num_or0(o.get("avgCost"));
        }
        total_stock += o_stock;
        total_value += o_value;

        let (name, other_name) = (c.get("name"), o.get("name"));
        if truthy(&kd(other_name))
            && (!truthy(&kd(name)) || str_full(other_name).len() > str_or_empty(name).len())
        {
            set(c, "name", o["name"].clone());
        }
        fill(c, o, "unit", |k| !truthy(k));
        fill(c, o, "group", |k| !truthy(k));
        fill(c, o, "minStock", nullish);
        fill(c, o, "salePrice1", |k| !truthy(k));
    }

    set(c, "stock", js::number(total_stock));
    if nullish(&kd(c.get("actualStock"))) || !others.is_empty() {
        set(c, "actualStock", js::number(total_stock));
    }
    let avg_cost = if total_stock > 0.0 {
        js::math_round(total_value / total_stock)
    } else {
        num_or0(c.get("avgCost"))
    };
    set(c, "avgCost", js::number(avg_cost));
    set(c, "totalValue", js::number(total_stock * avg_cost));
    set(c, "id", js::utf16_string(&normalize_units(c.get("id"))));
    set(c, "_updatedAt", now());
}

/// `trackRemovedProductIds`.
fn track_removed_product_ids(state: &mut Obj, removed: &[Units]) -> Res<()> {
    if removed.is_empty() {
        return Ok(());
    }
    if !matches!(state.get("deletedCloudKeys"), Some(Value::Array(_))) {
        set(state, "deletedCloudKeys", json!([]));
    }
    let mut existing: HashSet<Units> = list_of(state.get("deletedCloudKeys"), "", "map")?
        .iter()
        .map(|key| to_js_string(&kind(key)))
        .collect();
    let mut live = HashSet::new();
    for p in list_of(state.get("products"), "(stateObj.products || [])", "map")? {
        if truthy(&kind(p)) {
            live.insert(str_full(prop(p, "id")?));
        }
    }
    let mut added = Vec::new();
    for id in removed {
        let typed = [units("p_"), id.clone()].concat();
        if !id.is_empty() && !live.contains(id) && existing.insert(typed.clone()) {
            added.push(js::utf16_string(&typed));
        }
    }
    if let Some(Value::Array(keys)) = state.get_mut("deletedCloudKeys") {
        keys.extend(added);
    }
    Ok(())
}

/// `relinkVoucherProductIds(stateObj, null)`: returns the number of items changed.
fn relink_voucher_product_ids(state: &mut Obj) -> Res<usize> {
    let (mut exact, mut id_by_key) = (HashSet::new(), HashMap::new());
    for p in list_of(
        state.get("products"),
        "(stateObj.products || [])",
        "forEach",
    )? {
        if truthy(&kind(p)) {
            let id = prop(p, "id")?;
            exact.insert(str_full(id));
            id_by_key.entry(key_units(id)).or_insert(str_full(id));
        }
    }
    id_by_key.remove(&Units::new());
    list_of(
        state.get("vouchers"),
        "(stateObj.vouchers || [])",
        "forEach",
    )?;
    let Some(Value::Array(vouchers)) = state.get_mut("vouchers") else {
        return Ok(0);
    };
    let mut changed = 0;
    for v in vouchers {
        let Value::Object(vm) = v else { continue };
        let Some(Value::Array(items)) = vm.get_mut("items") else {
            continue;
        };
        let mut touched = false;
        for item in items {
            let Value::Object(im) = item else { continue };
            let pid = im.get("productId");
            if nullish(&kd(pid)) || exact.contains(&str_full(pid)) {
                continue;
            }
            if let Some(id) = id_by_key.get(&key_units(pid)) {
                set(im, "productId", js::utf16_string(id));
                changed += 1;
                touched = true;
            }
        }
        if touched {
            set(vm, "_updatedAt", now());
        }
    }
    Ok(changed)
}

/// The value of `key` when it is an array index, which `Object.entries` lists first, in order.
fn array_index(key: &[u16]) -> Option<u64> {
    let s = String::from_utf16(key).ok()?;
    let n: u64 = s.parse().ok().filter(|n: &u64| n.to_string() == s)?;
    (n <= 4_294_967_294).then_some(n)
}

/// Port of `normalizeProductId` (`product-case-dedupe.js:7`).
pub fn normalize_product_id(id: Value) -> Result<Value, String> {
    Ok(js::utf16_string(&normalize_units(Some(&id))))
}

/// Port of `productIdKey` (`product-case-dedupe.js:11`).
pub fn product_id_key(id: Value) -> Result<Value, String> {
    Ok(js::utf16_string(&key_units(Some(&id))))
}

fn find_index(id: &Value, products: &Value) -> Res<Option<usize>> {
    let key = key_units(Some(id));
    if key.is_empty() {
        return Ok(None);
    }
    for (i, p) in list_of(Some(products), "(products || [])", "findIndex")?
        .iter()
        .enumerate()
    {
        if key_units(prop(p, "id")?) == key {
            return Ok(Some(i));
        }
    }
    Ok(None)
}

/// Port of `findProductIndexById` (`product-case-dedupe.js:15`).
pub fn find_product_index_by_id(id: Value, products: Value) -> Result<Value, String> {
    Ok(find_index(&id, &products)?.map_or(Value::from(-1), Value::from))
}

/// Port of `findProductById` (`product-case-dedupe.js:21`).
pub fn find_product_by_id(id: Value, products: Value) -> Result<Value, String> {
    Ok(match (find_index(&id, &products)?, &products) {
        (Some(i), Value::Array(a)) => a[i].clone(),
        _ => Value::Null,
    })
}

/// Port of `dedupeProductCatalogOnState` (`product-case-dedupe.js:143`).
///
/// `options.touchUpdatedAt` is not supported: the `Date.now()` path is the only one.
pub fn dedupe_product_catalog_on_state(
    state_obj: &mut Value,
    options: Value,
) -> Result<Value, String> {
    let _ = options;
    let Value::Object(state) = state_obj else {
        return Ok(json!({"ok": false, "error": "invalid state"}));
    };
    let vouchers = state.get("vouchers").cloned();
    let Some(Value::Array(products)) = state.get_mut("products") else {
        return Ok(json!({"ok": false, "error": "invalid state"}));
    };
    let before = products.len();

    let mut groups: Vec<(Units, Vec<usize>)> = Vec::new();
    let mut at: HashMap<Units, usize> = HashMap::new();
    for (i, p) in products.iter().enumerate() {
        let key = key_units(prop(p, "id")?);
        if key.is_empty() {
            continue;
        }
        if key == units("constructor") || key == units("__proto__") {
            return Err(type_error("groups[key].push is not a function"));
        }
        let slot = *at.entry(key.clone()).or_insert(groups.len());
        match groups.get_mut(slot) {
            Some(g) => g.1.push(i),
            None => groups.push((key, vec![i])),
        }
    }
    groups.sort_by_key(|g| array_index(&g.0).map_or((1, 0), |n| (0, n)));

    let (mut to_remove, mut removed_ids, mut samples) = (HashSet::new(), Vec::new(), Vec::new());
    let (mut merged_groups, mut id_normalized) = (0, 0);
    for (key, group) in &groups {
        if let [only] = group[..] {
            let id = prop(&products[only], "id")?;
            let (current, norm) = (str_full(id), normalize_units(id));
            if current != norm {
                removed_ids.push(current);
                if let Value::Object(m) = &mut products[only] {
                    set(m, "id", js::utf16_string(&norm));
                    set(m, "_updatedAt", now());
                }
                id_normalized += 1;
            }
            continue;
        }
        merged_groups += 1;
        let canonical = group[pick_canonical(group, products, vouchers.as_ref())?];
        let others: Vec<usize> = group.iter().copied().filter(|&i| i != canonical).collect();
        removed_ids.push(str_full(prop(&products[canonical], "id")?));
        let other_maps: Vec<Obj> = others
            .iter()
            .filter_map(|&i| products[i].as_object().cloned())
            .collect();
        let Value::Object(cm) = &mut products[canonical] else {
            return Err(type_error("expected a product object"));
        };
        merge_product_record_fields(cm, &other_maps);
        removed_ids.extend(other_maps.iter().map(|m| str_full(m.get("id"))));
        if samples.len() < 8 {
            let removed: Vec<&Value> = other_maps.iter().map(|m| &m["id"]).collect();
            samples
                .push(json!({"key": js::utf16_string(key), "kept": cm["id"], "removed": removed}));
        }
        to_remove.extend(others);
    }

    let mut i = 0;
    products.retain(|_| {
        i += 1;
        !to_remove.contains(&(i - 1))
    });
    let after = products.len();
    track_removed_product_ids(state, &removed_ids)?;
    let voucher_item_updates = relink_voucher_product_ids(state)?;
    let removed_count = before - after;
    let changed = removed_count > 0 || voucher_item_updates > 0 || id_normalized > 0;
    if changed {
        set(state, "_lastModified", now());
    }
    Ok(json!({
        "ok": true,
        "changed": changed,
        "beforeCount": before,
        "afterCount": after,
        "mergedGroupCount": merged_groups,
        "removedCount": removed_count,
        "voucherItemUpdates": voucher_item_updates,
        "idNormalizeCount": id_normalized,
        "mergedSamples": samples
    }))
}

/// `isGarbageProductId` for an id that is already trimmed.
fn is_garbage_product_id(u: &[u16]) -> bool {
    let s = String::from_utf16_lossy(u);
    let upper = s.to_ascii_uppercase();
    let shape = |pat: &str| {
        s.len() == pat.len()
            && s.bytes().zip(pat.bytes()).all(|(c, p)| {
                if p == b'd' {
                    c.is_ascii_digit()
                } else {
                    c == p
                }
            })
    };
    let prefixed = |prefixes: &[&str]| {
        prefixes.iter().any(|p| {
            upper
                .strip_prefix(p)
                .is_some_and(|r| r.len() >= 3 && r.bytes().all(|b| b.is_ascii_digit()))
        })
    };
    u.len() <= 1
        || shape("dddd-dd-dd")
        || shape("dd/dd/dddd")
        || (u.len() <= 4 && s.bytes().all(|b| b.is_ascii_digit()))
        || prefixed(&["BTL", "BHTL", "MHTL", "PTL", "TRH", "NK", "PX"])
        || (u.len() > 4 && prefixed(&["PT", "PC"]))
}

/// Port of `cleanGarbageProducts` (`product-case-dedupe.js:240`).
pub fn clean_garbage_products(state_obj: &mut Value, options: Value) -> Result<Value, String> {
    let _ = options;
    let Value::Object(state) = state_obj else {
        return Ok(json!({"ok": false, "removed": 0}));
    };
    let Some(Value::Array(products)) = state.get("products") else {
        return Ok(json!({"ok": false, "removed": 0}));
    };
    let before = products.len();

    let mut referenced = HashSet::new();
    for item in voucher_items(state.get("vouchers"), "(stateObj.vouchers || [])", false)? {
        if truthy(&kind(item)) && truthy(&kd(prop(item, "productId")?)) {
            referenced.insert(key_units(prop(item, "productId")?));
        }
    }
    let (mut kept, mut removed_ids) = (Vec::new(), Vec::new());
    for p in products {
        let id = trim(&str_or_empty(prop(p, "id")?)).to_vec();
        let is_live = !is_garbage_product_id(&id)
            || referenced.contains(&trim_case(&id, false))
            || num_or0(prop(p, "stock")?) != 0.0
            || num_or0(prop(p, "totalValue")?) != 0.0;
        if is_live {
            kept.push(p.clone());
        } else {
            removed_ids.push(id);
        }
    }
    let after = kept.len();
    set(state, "products", Value::Array(kept));
    if !removed_ids.is_empty() {
        track_removed_product_ids(state, &removed_ids)?;
        set(state, "_lastModified", now());
    }
    Ok(json!({
        "ok": true,
        "removed": removed_ids.len(),
        "beforeCount": before,
        "afterCount": after,
        "samples": removed_ids.iter().take(20).map(|u| js::utf16_string(u)).collect::<Vec<_>>()
    }))
}

/// `indexOf(list)` of `findMissingProductRefs`: lookups by exact id and by case-folded key.
fn index_products(list: &[Value]) -> Res<Index<'_>> {
    let (mut by_id, mut by_key) = (HashMap::new(), HashMap::new());
    for p in list.iter().filter(|p| truthy(&kind(p))) {
        let id = prop(p, "id")?;
        if !nullish(&kd(id)) {
            by_id.entry(str_full(id)).or_insert(p);
            by_key.entry(key_units(id)).or_insert(p);
        }
    }
    Ok((by_id, by_key))
}

fn lookup<'a>(index: &Index<'a>, id: &Units) -> Option<&'a Value> {
    let by_key = || {
        index
            .1
            .get(&key_units(Some(&js::utf16_string(id))))
            .copied()
    };
    index.0.get(id).copied().or_else(by_key)
}

/// Port of `findMissingProductRefs` (`product-case-dedupe.js:287`).
pub fn find_missing_product_refs(state_obj: Value, sources: Value) -> Result<Value, String> {
    let field = |name: &str| match kind(&state_obj) {
        K::Obj(m) => m.get(name),
        _ => None,
    };
    let products = match kd(field("products")) {
        k if !truthy(&k) => &[][..],
        K::Arr(a) => a,
        _ => return Err(type_error("list.forEach is not a function")),
    };
    let catalog = index_products(products)?;
    let pooled: Vec<Value> = list_of(Some(&sources), "(sources || [])", "filter")?
        .iter()
        .filter_map(Value::as_array)
        .flatten()
        .cloned()
        .collect();
    let source = index_products(&pooled)?;

    let mut exact = HashSet::new();
    for p in products {
        match kind(p) {
            K::Str(s) if s.is_empty() => exact.insert(s),
            k if truthy(&k) => exact.insert(str_full(prop(p, "id")?)),
            _ => false,
        };
    }
    let mut tombstoned = HashSet::new();
    for key in list_of(
        field("deletedCloudKeys"),
        "((stateObj && stateObj.deletedCloudKeys) || [])",
        "map",
    )? {
        if let Some(rest) = to_js_string(&kind(key)).strip_prefix(&units("p_")[..]) {
            tombstoned.insert(key_units(Some(&js::utf16_string(rest))));
        }
    }

    let (mut refs, mut at): (Vec<(Units, usize)>, HashMap<Units, usize>) =
        (Vec::new(), HashMap::new());
    for item in voucher_items(
        field("vouchers"),
        "((stateObj && stateObj.vouchers) || [])",
        true,
    )? {
        let pid = if truthy(&kind(item)) {
            prop(item, "productId")?
        } else {
            None
        };
        let skip = match kd(pid) {
            K::Str(s) => s.is_empty(),
            k => nullish(&k),
        };
        let id = str_full(pid);
        if skip || exact.contains(&id) {
            continue;
        }
        match at.get(&id) {
            Some(&i) => refs[i].1 += 1,
            None => {
                at.insert(id.clone(), refs.len());
                refs.push((id, 1));
            }
        }
    }
    js::sort(&mut refs, |a, b| {
        let diff = b.1 as f64 - a.1 as f64;
        if diff != 0.0 {
            diff
        } else {
            f64::from(a.0.cmp(&b.0) as i8)
        }
    });

    let out = refs.into_iter().map(|(id, count)| {
        let (source_name, candidate) = if let Some(p) = lookup(&catalog, &id) {
            ("case", p.clone())
        } else if tombstoned.contains(&key_units(Some(&js::utf16_string(&id)))) {
            ("tombstoned", lookup(&source, &id).cloned().unwrap_or(Value::Null))
        } else {
            ("never", Value::Null)
        };
        json!({"id": js::utf16_string(&id), "refs": count, "source": source_name, "candidate": candidate})
    });
    Ok(Value::Array(out.collect()))
}
