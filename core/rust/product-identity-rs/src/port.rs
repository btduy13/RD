//! The Rust port of `product-identity.js`.
//!
//! The source's wrappers delegate to `product-case-dedupe.js` whenever it is loaded, which it
//! always is in `core/` (the `_pcd` fallback branches are dead there). So the three delegating
//! functions behave as that file's same-named helpers, ported again here in UTF-16 code units.
//! `findProductById` is this file's own: `list = products || []`, then index into the list.

#![forbid(unsafe_code)]

use serde_json::{Map, Value};

use crate::js;

type Units = Vec<u16>;
type Res<T> = Result<T, String>;
type Obj = Map<String, Value>;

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

/// The receiver of `(x || []).method(...)`.
fn list_of<'a>(v: Option<&'a Value>, expr: &str, method: &str) -> Res<&'a [Value]> {
    match kd(v) {
        k if !truthy(&k) => Ok(&[]),
        K::Arr(a) => Ok(a),
        _ => Err(type_error(&format!("{expr}.{method} is not a function"))),
    }
}

/// Port of `normalizeProductId` (`product-identity.js:10`): `String(id || "").trim().toUpperCase()`.
pub fn normalize_product_id(id: Value) -> Result<Value, String> {
    Ok(js::utf16_string(&normalize_units(Some(&id))))
}

/// Port of `productIdKey` (`product-identity.js:14`): `String(id || "").trim().toLowerCase()`.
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

/// Port of `findProductIndexById` (`product-identity.js:18`), via `product-case-dedupe.js`.
pub fn find_product_index_by_id(id: Value, products: Value) -> Result<Value, String> {
    Ok(find_index(&id, &products)?.map_or(Value::from(-1), Value::from))
}

/// Port of `findProductById` (`product-identity.js:24`).
pub fn find_product_by_id(id: Value, products: Value) -> Result<Value, String> {
    Ok(match (find_index(&id, &products)?, &products) {
        (Some(i), Value::Array(a)) => a[i].clone(),
        _ => Value::Null,
    })
}
