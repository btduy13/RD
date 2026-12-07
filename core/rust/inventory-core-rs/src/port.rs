//! The Rust port of `inventory-core.js`.
//!
//! Everything works on UTF-16 code units and `serde_json::Value`, because the source is called
//! with untyped data and lowercases strings the way JS does. `jsx` holds the JS primitives
//! (property reads, truthiness, `ToNumber`, `ToString`); it is copied from `accounting-engine-rs`
//! rather than reached through a path dependency, because a sibling crate's `build.rs` fails the
//! gate's `runtime` check.
//!
//! Two exports stay in JS (see the crate README and `rust/MAP.md`):
//! `getInventoryVoucherProductMovement` takes the `productOf` resolver, which no JSON bridge can
//! carry, and `buildStockLedger` orders its rows with `localeCompare` and `naturalCompare`
//! (`Intl.Collator("vi", { numeric: true, sensitivity: "base" })`), which is ICU collation and not
//! code-unit order. Neither of the four ported exports needs either of them.

#![forbid(unsafe_code)]

mod jsx;
mod pinned;

use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::js;
use jsx::{
    get, get_if_truthy, is_nullish, is_undefined, iterable_or_empty, js_string, num_marker,
    read_of, to_number, to_string_units, truthy, type_error, units,
};

type Units = Vec<u16>;

// ================================================================= JS primitives

/// JS `toLowerCase`, which is Unicode's full case mapping (`"İ"` becomes `"i\u{307}"`). Lone
/// surrogates pass through, so the conversion runs over the well-formed stretches between them.
fn lower(u: &[u16]) -> Units {
    if let Ok(s) = String::from_utf16(u) {
        return units(&s.to_lowercase());
    }
    let mut out = Units::new();
    let mut run = String::new();
    for decoded in char::decode_utf16(u.iter().copied()) {
        match decoded {
            Ok(c) => run.push(c),
            Err(lone) => {
                out.extend(units(&run.to_lowercase()));
                run.clear();
                out.push(lone.unpaired_surrogate());
            }
        }
    }
    out.extend(units(&run.to_lowercase()));
    out
}

/// `String(v)`.
fn s(v: &Value) -> Units {
    to_string_units(v)
}

/// `x || 0` where `x` is whatever the source read, then `Number(x)` because the next operator is
/// arithmetic. Not `Number(x) || 0`: `"abc"` is truthy, so it reaches the multiplication as `NaN`.
fn truthy_or_zero(v: &Value) -> f64 {
    if truthy(v) { to_number(v) } else { 0.0 }
}

/// `Number(x.toFixed(3))`.
///
/// `format!("{:.3}")` rounds a tie to even, while `toFixed` rounds it away from zero (the spec
/// strips the sign first, then picks the larger `n`). A tie needs `|x| * 1000` to be a half
/// integer, which for a binary float means `|x| = odd / 16`, and then four decimals write `|x|`
/// exactly, so the tie is both detectable and roundable without touching the other values.
/// `NaN`, the infinities and `|x| >= 1e21` print as `String(x)`, which reads back as `x`.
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

/// `x.toFixed(3)` where `x` is whatever the source held: only a number has that method, and a
/// `null` or `undefined` fails one step earlier, on the property read.
fn to_fixed_3_of(v: &Value, expression: &str) -> Result<f64, String> {
    if let Value::Number(n) = v {
        return Ok(to_fixed_3(n.as_f64().unwrap_or(f64::NAN)));
    }
    if let Some(f) = num_marker(v) {
        return Ok(to_fixed_3(f));
    }
    if is_nullish(v) {
        return Err(read_of(v, "toFixed"));
    }
    Err(type_error(&format!(
        "{expression}.toFixed is not a function"
    )))
}

/// `x.forEach(...)`, which only an array has here.
fn for_each_of(v: &Value, expression: &str) -> Result<Vec<Value>, String> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ if is_nullish(v) => Err(read_of(v, "forEach")),
        _ => Err(type_error(&format!(
            "{expression}.forEach is not a function"
        ))),
    }
}

// ================================================================= exports

/// Port of `generateUniqueInventoryVoucherIdIn` (`inventory-core.js:51`).
pub fn generate_unique_inventory_voucher_id_in(
    st: Value,
    prefix: Value,
    timestamp: Value,
) -> Result<Value, String> {
    // `timestamp = Date.now()` is a default parameter, so the clock is read for `undefined` only,
    // and an explicit `null` reaches the template as `"null"`. The parameter is a plain `Value`
    // rather than an `Option` for that reason: the binary wire folds `undefined` and `null`
    // together into `None`, which would lose the difference.
    let timestamp = if is_undefined(&timestamp) {
        js::number(pinned::now_ms())
    } else {
        timestamp
    };

    let mut base_id = s(&prefix);
    base_id.extend(s(&timestamp));

    let vouchers = get(&st, "vouchers")?;
    let mut existing_ids: HashSet<Units> = HashSet::new();
    for v in iterable_or_empty(&vouchers, "(st.vouchers || []).map")? {
        // `String(v && v.id || "")`: a falsy voucher never has its `id` read, and a falsy `id`
        // (including `0` and `""`) becomes the empty string rather than `"0"`.
        let id = get_if_truthy(&v, "id")?;
        let id = if truthy(&id) { s(&id) } else { Units::new() };
        existing_ids.insert(lower(&id));
    }

    let mut candidate = base_id.clone();
    let mut suffix = 1.0_f64;
    while existing_ids.contains(&lower(&candidate)) {
        candidate = base_id.clone();
        candidate.push(u16::from(b'-'));
        candidate.extend(units(&js::number_to_string(suffix)));
        suffix += 1.0;
    }
    Ok(js_string(&candidate))
}

/// Port of `getInventoryOpeningDateLabel` (`inventory-core.js:63`).
pub fn get_inventory_opening_date_label() -> Result<Value, String> {
    // Opening balances in the current schema are explicitly anchored at 01/01/2026.
    Ok(Value::String("01/01/2026".into()))
}

/// Port of `sumProductOpeningValue` (`inventory-core.js:122`).
pub fn sum_product_opening_value(st: Value) -> Result<Value, String> {
    let products = get(&st, "products")?;
    let mut total = 0.0;
    for p in for_each_of(&products, "st.products")? {
        total +=
            truthy_or_zero(&get(&p, "initialStock")?) * truthy_or_zero(&get(&p, "initialCost")?);
    }
    Ok(js::number(total))
}

/// Port of `computeStockAdjustment` (`inventory-core.js:131`).
pub fn compute_stock_adjustment(p: Value, new_qty: Value) -> Result<Value, String> {
    let stock = get(&p, "stock")?;
    let stock = if truthy(&stock) {
        stock
    } else {
        Value::from(0)
    };
    let current_stock = to_fixed_3_of(&stock, "(p.stock || 0)")?;
    let target_qty = to_fixed_3_of(&new_qty, "newQty")?;
    let delta = to_fixed_3(target_qty - current_stock);

    // `p.avgCost || p.initialCost || 0` keeps the value the source found, so a string stays a
    // string in the result and is coerced only by the multiplication below.
    let avg_cost = get(&p, "avgCost")?;
    let avg_cost = if truthy(&avg_cost) {
        avg_cost
    } else {
        let initial_cost = get(&p, "initialCost")?;
        if truthy(&initial_cost) {
            initial_cost
        } else {
            Value::from(0)
        }
    };

    let abs_qty = delta.abs();
    let amount = js::math_round(abs_qty * to_number(&avg_cost));
    let adjust_dir = if delta > 0.0 { "in" } else { "out" };

    let mut out = Map::new();
    out.insert("currentStock".into(), js::number(current_stock));
    out.insert("targetQty".into(), js::number(target_qty));
    out.insert("delta".into(), js::number(delta));
    out.insert("avgCost".into(), avg_cost);
    out.insert("absQty".into(), js::number(abs_qty));
    out.insert("amount".into(), js::number(amount));
    out.insert("adjustDir".into(), Value::String(adjust_dir.into()));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_fixed_3_matches_node() {
        for (input, want) in [
            (0.0625, 0.063),
            (-0.0625, -0.063),
            (0.9375, 0.938),
            (0.1, 0.1),
            (1.0 / 3.0, 0.333),
            (1e21, 1e21),
        ] {
            assert_eq!(to_fixed_3(input), want, "toFixed(3) of {input}");
        }
        assert!(to_fixed_3(f64::NAN).is_nan());
        // `(-0).toFixed(3)` is `"0.000"`, while `(-0.0001).toFixed(3)` is `"-0.000"`.
        assert!(to_fixed_3(-0.0).is_sign_positive());
        assert!(to_fixed_3(-0.0001).is_sign_negative());
    }

    #[test]
    fn lower_follows_unicode() {
        assert_eq!(lower(&units("İ1")), units("i\u{307}1"));
        assert_eq!(lower(&units("ĐK-1")), units("đk-1"));
    }
}
