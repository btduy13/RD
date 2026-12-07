//! The Rust port of `sync-core.js`.
//!
//! Each function mirrors the source statement by statement over the JS-semantics layer in
//! `port/jsx.rs`, because held-out inputs are untyped: the port has to agree with JS on
//! wrong-typed arguments too, down to which `TypeError` is thrown and where.
//!
//! Thirteen exports stay in JS (see `rust-anything.json`): the ones taking a `Set` or a function,
//! the ones whose only effect is mutating an argument, and the three that return `Set`s, which the
//! napi binary wire cannot carry back.

#![forbid(unsafe_code)]

mod jsx;

use serde_json::{Map, Value, json};

use crate::js;
use jsx::{
    JsMap, JsSet, KeySet, eq_literal, get, get_if_truthy, has_own, in_operator, index_of,
    is_js_string, is_nullish, is_undefined, iterable_or_empty, js_delete, js_set, js_string,
    js_trim, json_clone, json_stringify, math_max, own_keys, plain_object, plain_object_mut,
    read_of, require_array, same_value_zero, slice_from, sort_default, starts_with, strict_eq,
    string_units, to_integer, to_js_string, to_number, to_string_units, truthy, type_error,
    typeof_object, undefined, units, units_start_with, units_str,
};

// ---------------------------------------------------------------- constants

const METADATA_ID: &str = "metadata";
const SIGNAL_ID: &str = "sync_signal";
const TRANSACTION_BATCH_SIZE: usize = 100;

struct Def {
    state_key: &'static str,
    row_prefix: &'static str,
    delete_type: &'static str,
}

const DELETE_DEFS: [Def; 8] = [
    Def {
        state_key: "vouchers",
        row_prefix: "v_",
        delete_type: "voucher",
    },
    Def {
        state_key: "products",
        row_prefix: "p_",
        delete_type: "product",
    },
    Def {
        state_key: "partners",
        row_prefix: "part_",
        delete_type: "partner",
    },
    Def {
        state_key: "cashEntries",
        row_prefix: "cash_",
        delete_type: "cashEntry",
    },
    Def {
        state_key: "escrowItems",
        row_prefix: "escrow_",
        delete_type: "escrowItem",
    },
    Def {
        state_key: "employees",
        row_prefix: "emp_",
        delete_type: "employee",
    },
    Def {
        state_key: "fixedAssets",
        row_prefix: "fa_",
        delete_type: "fixedAsset",
    },
    Def {
        state_key: "payrolls",
        row_prefix: "pay_",
        delete_type: "payroll",
    },
];

/// `CLOUD_SYNC_ENTITY_DEFS` is the first three of `CLOUD_SYNC_DELETE_DEFS`.
const ENTITY_DEFS: usize = 3;

const LOCAL_ONLY_FIELDS: [&str; 1] = ["excelRow"];

/// `CLOUD_SYNC_DERIVED_FIELDS`.
fn derived_fields(state_key: &str) -> Option<&'static [&'static str]> {
    match state_key {
        "vouchers" => Some(&["entries", "vatBreakdown", "remainingDebt", "cogsAmount"]),
        "products" => Some(&["stock", "avgCost", "totalValue", "lastPurchasePrice"]),
        "partners" => Some(&[]),
        _ => None,
    }
}

/// `CLOUD_SYNC_DERIVED_LINE_FIELDS`: only `vouchers` has a column list.
fn derived_line_fields(
    state_key: &str,
) -> Option<&'static [(&'static str, &'static [&'static str])]> {
    match state_key {
        "vouchers" => Some(&[("items", &["cogsUnit", "cogsAmount"])]),
        "products" | "partners" => Some(&[]),
        _ => None,
    }
}

/// `CLOUD_SYNC_DERIVED_BY_VOUCHER_TYPE`, for `inventory_adjust` only.
struct ByVoucherType {
    fields: &'static [&'static str],
    lines: &'static [(&'static str, &'static [&'static str])],
}

const INVENTORY_ADJUST: ByVoucherType = ByVoucherType {
    fields: &["amount", "totalAmount"],
    lines: &[("items", &["price", "amount"])],
};

fn def_value(def: &Def) -> Value {
    json!({
        "stateKey": def.state_key,
        "rowPrefix": def.row_prefix,
        "deleteType": def.delete_type,
    })
}

fn str_value(s: &str) -> Value {
    Value::String(s.to_string())
}

fn obj(entries: Vec<(&str, Value)>) -> Value {
    let mut out = Map::new();
    for (k, v) in entries {
        js_set(&mut out, k, v);
    }
    Value::Object(out)
}

// ---------------------------------------------------------------- shared helpers

/// `cloudSyncStableStringify` as units, so callers can compare without rebuilding a `Value`.
fn stable_stringify(value: &Value) -> Result<Vec<u16>, String> {
    if is_undefined(value) {
        return Ok(units("__undefined__"));
    }
    if value.is_null() || !typeof_object(value) {
        return Ok(json_stringify(value)?.unwrap_or_else(|| units("undefined")));
    }
    if let Value::Array(items) = value {
        let mut out = vec![u16::from(b'[')];
        for (i, x) in items.iter().enumerate() {
            if i > 0 {
                out.push(u16::from(b','));
            }
            out.extend(stable_stringify(x)?);
        }
        out.push(u16::from(b']'));
        return Ok(out);
    }
    let mut keys = own_keys(value)?;
    keys.sort_by_key(|a| units(a));
    let mut out = vec![u16::from(b'{')];
    for (i, key) in keys.iter().enumerate() {
        if i > 0 {
            out.push(u16::from(b','));
        }
        out.extend(json_stringify(&str_value(key))?.unwrap_or_default());
        out.push(u16::from(b':'));
        out.extend(stable_stringify(&get(value, key)?)?);
    }
    out.push(u16::from(b'}'));
    Ok(out)
}

fn equal(a: &Value, b: &Value) -> Result<bool, String> {
    Ok(stable_stringify(a)? == stable_stringify(b)?)
}

/// `cloudSyncClone`.
fn clone_value(value: &Value) -> Result<Value, String> {
    let source = if truthy(value) {
        value.clone()
    } else {
        json!({})
    };
    match json_clone(&source)? {
        Some(v) => Ok(v),
        None => Err("SyntaxError: \"undefined\" is not valid JSON".to_string()),
    }
}

/// `cloudSyncEntityContentKey`.
fn entity_content_key(item: &Value) -> Result<Vec<u16>, String> {
    let source = if truthy(item) {
        item.clone()
    } else {
        json!({})
    };
    let mut content = Map::new();
    for key in own_keys(&source)? {
        if units(&key).first() == Some(&u16::from(b'_')) {
            continue;
        }
        let value = get(&source, &key)?;
        if is_undefined(&value) {
            continue;
        }
        js_set(&mut content, &key, value);
    }
    let cloned = json_clone(&Value::Object(content))?.unwrap_or(Value::Null);
    stable_stringify(&cloned)
}

/// `cloudSyncGetRowDef`.
fn row_def(row_id: &Value) -> Result<Option<&'static Def>, String> {
    if !truthy(row_id) {
        return Ok(None);
    }
    let Some(text) = string_units(row_id) else {
        return Err(type_error("rowId.startsWith is not a function"));
    };
    Ok(row_def_units(&text))
}

/// `cloudSyncGetRowDef` for a row id already in UTF-16 units, which a truthy string always is.
fn row_def_units(row_id: &[u16]) -> Option<&'static Def> {
    DELETE_DEFS
        .iter()
        .find(|def| units_start_with(row_id, def.row_prefix))
}

/// `cloudSyncNormalizeDeletedCloudKey`.
fn normalize_deleted_cloud_key(key: &Value) -> Result<Vec<u16>, String> {
    let raw = if truthy(key) {
        to_string_units(key)
    } else {
        Vec::new()
    };
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if row_def_units(&raw).is_some() {
        Ok(raw)
    } else {
        let mut out = units("v_");
        out.extend(raw);
        Ok(out)
    }
}

/// `cloudSyncNormalizeDeletedCloudKey(key) === normalized`. An ASCII string answers from its bytes,
/// one UTF-16 unit each: the comparison runs once per stored key per active row, so building the
/// key's units every time dominated the row-building profile.
fn normalized_is(key: &Value, normalized: &[u16]) -> Result<bool, String> {
    if let Value::String(text) = key
        && text.is_ascii()
        && !text.is_empty()
    {
        let bytes = text.as_bytes();
        let known = DELETE_DEFS
            .iter()
            .any(|def| bytes.starts_with(def.row_prefix.as_bytes()));
        let head: &[u8] = if known { b"" } else { b"v_" };
        return Ok(head.len() + bytes.len() == normalized.len()
            && head
                .iter()
                .chain(bytes)
                .zip(normalized)
                .all(|(unit, want)| u16::from(*unit) == *want));
    }
    Ok(normalize_deleted_cloud_key(key)? == normalized)
}

/// `cloudSyncEntityIdFromRowId` with a def known to be one of ours.
fn entity_id_for(row_id: &[u16], def: &Def) -> Vec<u16> {
    slice_from(row_id, def.row_prefix.len() as f64)
}

/// `cloudSyncDefaultState`.
fn default_state() -> Value {
    obj(vec![
        ("companyName", str_value("")),
        ("address", str_value("")),
        ("taxCode", str_value("")),
        ("accountingStandard", str_value("TT200")),
        ("initialBalances", json!({})),
        ("partnerOpeningBalances", json!({})),
        ("partnerOpeningBalanceTs", json!({})),
        ("vouchers", json!([])),
        ("products", json!([])),
        ("partners", json!([])),
        ("cashEntries", json!([])),
        ("escrowItems", json!([])),
        ("employees", json!([])),
        ("fixedAssets", json!([])),
        ("payrolls", json!([])),
        ("deletedIds", json!([])),
        ("deletedCloudKeys", json!([])),
    ])
}

const SPLIT_METADATA_DROPS: [&str; 12] = [
    "vouchers",
    "products",
    "partners",
    "actionLogs",
    "deletedIds",
    "deletedCloudKeys",
    "_deletedCloudKeyTs",
    "_lastPulledCloudTs",
    "_cloudWatermark",
    "_cloudDatasetIdentity",
    "_pendingCloudWrite",
    "users",
];

/// `cloudSyncSplitMetadata`.
fn split_metadata(source: &Value) -> Result<Map<String, Value>, String> {
    let source = if truthy(source) {
        source.clone()
    } else {
        json!({})
    };
    let mut out = Map::new();
    for key in own_keys(&source)? {
        if SPLIT_METADATA_DROPS.contains(&key.as_str()) {
            continue;
        }
        let value = get(&source, &key)?;
        js_set(&mut out, &key, value);
    }
    Ok(out)
}

/// `cloudSyncMetadataForPush`.
fn metadata_for_push(st: &Value, push_ts: &Value, session_id: &Value) -> Result<Value, String> {
    let mut metadata = split_metadata(st)?;
    js_set(&mut metadata, "_lastModified", push_ts.clone());
    js_set(&mut metadata, "lastModifiedBy", session_id.clone());
    Ok(Value::Object(metadata))
}

/// `cloudSyncSignalRow`.
fn signal_row(push_ts: &Value, session_id: &Value, updated_at_iso: &Value) -> Value {
    obj(vec![
        ("id", str_value(SIGNAL_ID)),
        ("data", obj(vec![("lastModifiedBy", session_id.clone())])),
        ("last_modified", push_ts.clone()),
        ("is_syncing", Value::Bool(false)),
        ("updated_at", updated_at_iso.clone()),
    ])
}

/// `cloudSyncTombstoneRow`.
fn tombstone_row(
    row_id: &Value,
    push_ts: &Value,
    session_id: &Value,
    updated_at_iso: &Value,
) -> Result<Value, String> {
    let normalized = normalize_deleted_cloud_key(row_id)?;
    let normalized_value = js_string(&normalized);
    let def = row_def(&normalized_value)?;
    let entity_id = match def {
        Some(d) => js_string(&entity_id_for(&normalized, d)),
        None => normalized_value.clone(),
    };
    Ok(obj(vec![
        ("id", normalized_value),
        (
            "data",
            obj(vec![
                ("id", entity_id),
                ("_deleted", Value::Bool(true)),
                ("_deletedCloudKey", js_string(&normalized)),
                (
                    "_deletedEntity",
                    str_value(def.map_or("voucher", |d| d.delete_type)),
                ),
                ("_deletedAt", push_ts.clone()),
                ("lastModifiedBy", session_id.clone()),
            ]),
        ),
        ("last_modified", push_ts.clone()),
        ("is_syncing", Value::Bool(false)),
        ("updated_at", updated_at_iso.clone()),
    ]))
}

/// `cloudSyncIsUserOwnedField`.
fn is_user_owned_field(state_key: &Value, field: &Value) -> Result<bool, String> {
    let name = if truthy(field) {
        to_string_units(field)
    } else {
        Vec::new()
    };
    if name.is_empty() || name.first() == Some(&u16::from(b'_')) {
        return Ok(false);
    }
    let name_text = units_str(&name);
    if LOCAL_ONLY_FIELDS.contains(&name_text.as_str()) {
        return Ok(false);
    }
    match derived_fields(&to_js_string(state_key)) {
        Some(derived) => Ok(!derived.contains(&name_text.as_str())),
        None => Ok(true),
    }
}

/// `cloudSyncLineWithoutDerived`.
fn line_without_derived(line: &Value, derived_columns: &Value) -> Result<Value, String> {
    if !truthy(line) || !typeof_object(line) {
        return Ok(line.clone());
    }
    let mut kept = Map::new();
    for key in own_keys(line)? {
        if units(&key).first() == Some(&u16::from(b'_')) {
            continue;
        }
        if index_of(derived_columns, &str_value(&key), "derivedColumns")? != -1.0 {
            continue;
        }
        let value = get(line, &key)?;
        if is_undefined(&value) {
            continue;
        }
        js_set(&mut kept, &key, value);
    }
    Ok(Value::Object(kept))
}

/// `cloudSyncNormalizeAliasValue`.
fn normalize_alias_value(
    state_key: &Value,
    field: &Value,
    value: &Value,
    row: &Value,
) -> Result<Value, String> {
    if eq_literal(state_key, "partners")
        && eq_literal(field, "type")
        && eq_literal(value, "customer")
    {
        return Ok(str_value("retail"));
    }
    if eq_literal(state_key, "products")
        && eq_literal(field, "actualStock")
        && is_undefined(value)
        && truthy(row)
    {
        return get(row, "initialStock");
    }
    Ok(value.clone())
}

/// `cloudSyncUserFieldDiff`.
fn user_field_diff(state_key: &Value, a: &Value, b: &Value) -> Result<Vec<Value>, String> {
    let left = if truthy(a) { a.clone() } else { json!({}) };
    let right = if truthy(b) { b.clone() } else { json!({}) };
    let left_type = get(&left, "type")?;
    let by_type =
        if eq_literal(state_key, "vouchers") && strict_eq(&left_type, &get(&right, "type")?) {
            match to_js_string(&left_type).as_str() {
                "inventory_adjust" => Some(&INVENTORY_ADJUST),
                _ => None,
            }
        } else {
            None
        };
    let derived_by_type: &[&str] = by_type.map_or(&[], |t| t.fields);

    let state_key_text = to_js_string(state_key);
    let mut line_spec: Vec<(String, Vec<String>)> = derived_line_fields(&state_key_text)
        .unwrap_or(&[])
        .iter()
        .map(|(k, cols)| {
            (
                (*k).to_string(),
                cols.iter().map(|c| (*c).to_string()).collect(),
            )
        })
        .collect();
    if let Some(t) = by_type {
        for (field, cols) in t.lines {
            let extra: Vec<String> = cols.iter().map(|c| (*c).to_string()).collect();
            match line_spec.iter_mut().find(|(k, _)| k == field) {
                Some((_, existing)) => existing.extend(extra),
                None => line_spec.push(((*field).to_string(), extra)),
            }
        }
    }

    let mut diff: Vec<Value> = Vec::new();
    let mut seen = KeySet::default();
    let mut fields = own_keys(&left)?;
    fields.extend(own_keys(&right)?);
    for field in fields {
        if seen.keys().contains(&field) {
            continue;
        }
        seen.add(&field);
        let field_value = str_value(&field);
        if !is_user_owned_field(state_key, &field_value)?
            || derived_by_type.contains(&field.as_str())
        {
            continue;
        }
        let columns = line_spec.iter().find(|(k, _)| *k == field).map(|(_, c)| c);
        let left_field = get(&left, &field)?;
        let right_field = get(&right, &field)?;
        if let Some(columns) = columns
            && left_field.is_array()
            && right_field.is_array()
        {
            let spec = Value::Array(columns.iter().map(|c| str_value(c)).collect());
            let strip = |lines: &Value| -> Result<Value, String> {
                let items = lines.as_array().cloned().unwrap_or_default();
                let mut out = Vec::with_capacity(items.len());
                for line in &items {
                    out.push(line_without_derived(line, &spec)?);
                }
                Ok(Value::Array(out))
            };
            if stable_stringify(&strip(&left_field)?)? != stable_stringify(&strip(&right_field)?)? {
                diff.push(field_value);
            }
            continue;
        }
        let left_norm = normalize_alias_value(state_key, &field_value, &left_field, &left)?;
        let right_norm = normalize_alias_value(state_key, &field_value, &right_field, &right)?;
        if stable_stringify(&left_norm)? != stable_stringify(&right_norm)? {
            diff.push(field_value);
        }
    }
    sort_default(&mut diff);
    Ok(diff)
}

/// `cloudSyncEntityNeedsPush`.
fn entity_needs_push(
    previous: &Value,
    current: &Value,
    state_key: &Value,
    converge_user_fields: &Value,
) -> Result<bool, String> {
    if !truthy(previous) {
        return Ok(true);
    }
    if !truthy(current) {
        return Ok(false);
    }
    let previous_ts = or_zero(to_number(&get(previous, "_updatedAt")?));
    let current_ts = or_zero(to_number(&get(current, "_updatedAt")?));
    if current_ts > previous_ts {
        return Ok(true);
    }
    if current_ts < previous_ts {
        return Ok(entity_content_key(previous)? != entity_content_key(current)?);
    }
    if truthy(state_key) && truthy(converge_user_fields) {
        return Ok(!user_field_diff(state_key, previous, current)?.is_empty());
    }
    Ok(false)
}

/// `Number(x) || 0`.
fn or_zero(n: f64) -> f64 {
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// `String(v) === String(want)` where `want` is already in UTF-16 units.
fn string_is(v: &Value, want: &[u16]) -> bool {
    if let Value::String(text) = v
        && text.is_ascii()
    {
        return text.len() == want.len()
            && text
                .as_bytes()
                .iter()
                .zip(want)
                .all(|(unit, c)| u16::from(*unit) == *c);
    }
    to_string_units(v) == want
}

/// `state[key] = (Array.isArray(state[key]) ? state[key] : []).filter(...)`, with `found` saying
/// whether it was an array and `dropped` holding the positions the filter leaves out. The filtered
/// array replaces one that nothing else can reach, so the port drops those entries where they lie.
fn drop_at(state: &mut Target, key: &str, found: bool, dropped: &[usize]) -> Result<(), String> {
    if !found {
        return state.set(key, json!([]));
    }
    if dropped.is_empty() {
        return Ok(());
    }
    if let Some(Value::Array(items)) = state.slot(key) {
        let mut at = 0;
        items.retain(|_| {
            let keep = !dropped.contains(&at);
            at += 1;
            keep
        });
    }
    Ok(())
}

/// `cloudSyncClearDeletionMarkerForActiveRow`, kept in JS but still called from two ports.
fn clear_deletion_marker_for_active_row(
    source_state: &mut Target,
    row_id: &Value,
    entity_id: &Value,
) -> Result<(), String> {
    if !truthy(source_state.as_value()) || !truthy(row_id) || !truthy(entity_id) {
        return Ok(());
    }
    let normalized = normalize_deleted_cloud_key(row_id)?;
    let normalized_text = units_str(&normalized);
    let normalized_value = js_string(&normalized);
    let mut dropped = Vec::new();
    let mut was_array = false;
    if let Some(Value::Array(keys)) = source_state.named("deletedCloudKeys") {
        was_array = true;
        for (at, key) in keys.iter().enumerate() {
            if normalized_is(key, &normalized)? {
                dropped.push(at);
            }
        }
    }
    let had_typed_marker = !dropped.is_empty();
    drop_at(source_state, "deletedCloudKeys", was_array, &dropped)?;

    let def = row_def(&normalized_value)?;
    if def.is_some_and(|d| d.state_key == "vouchers") || had_typed_marker {
        let wanted = to_string_units(entity_id);
        let mut dropped = Vec::new();
        let mut was_array = false;
        if let Some(Value::Array(ids)) = source_state.named("deletedIds") {
            was_array = true;
            for (at, id) in ids.iter().enumerate() {
                if string_is(id, &wanted) {
                    dropped.push(at);
                }
            }
        }
        drop_at(source_state, "deletedIds", was_array, &dropped)?;
    }

    let stamped = source_state
        .named("_deletedCloudKeyTs")
        .is_some_and(|stamps| {
            truthy(stamps) && get(stamps, &normalized_text).is_ok_and(|at| truthy(&at))
        });
    if stamped {
        source_state.delete_in("_deletedCloudKeyTs", &normalized_text)?;
    }
    Ok(())
}

/// Where a named write on a value lands.
enum Place {
    /// Into the object itself.
    Own,
    /// Beside it, as a named property of an array: the bindings carry an array's elements only, so
    /// such a property is invisible to the caller, but the code that set it can still read it back.
    Beside,
    /// Nowhere. Assigning a property of a primitive is a silent no-op in sloppy mode.
    Dropped,
}

/// An object the port writes into, as JS writes into one: a plain object takes the write, an array
/// keeps it out of sight, a primitive drops it. `cloudSyncSnapshotAfterPush` needs all three,
/// because its `pushedMetadata` argument reaches the writes as whatever `cloudSyncClone` returned.
struct Target {
    base: Value,
    beside: Map<String, Value>,
}

impl Target {
    fn new(base: Value) -> Self {
        Target {
            base,
            beside: Map::new(),
        }
    }

    fn as_value(&self) -> &Value {
        &self.base
    }

    fn into_value(self) -> Value {
        self.base
    }

    fn place(&self) -> Place {
        if plain_object(&self.base).is_some() {
            Place::Own
        } else if typeof_object(&self.base) && !self.base.is_null() {
            Place::Beside
        } else {
            Place::Dropped
        }
    }

    /// `target[key]`.
    fn get(&self, key: &str) -> Result<Value, String> {
        if matches!(self.place(), Place::Beside)
            && let Some(found) = self.beside.get(key)
        {
            return Ok(found.clone());
        }
        get(&self.base, key)
    }

    /// `target[key] = value`.
    fn set(&mut self, key: &str, value: Value) -> Result<(), String> {
        if is_nullish(&self.base) {
            return Err(read_of(&self.base, key));
        }
        match self.place() {
            Place::Own => js_set(
                plain_object_mut(&mut self.base).ok_or_else(|| type_error("not an object"))?,
                key,
                value,
            ),
            Place::Beside => js_set(&mut self.beside, key, value),
            Place::Dropped => {}
        }
        Ok(())
    }

    /// `target[key]` without a copy, for a key that is not an array index: `None` stands for the
    /// `undefined` an absent property reads as.
    fn named(&self, key: &str) -> Option<&Value> {
        match self.place() {
            Place::Own => plain_object(&self.base).and_then(|map| map.get(key)),
            Place::Beside => self.beside.get(key),
            Place::Dropped => None,
        }
    }

    /// `target[key]`, to be read and written in place.
    fn slot(&mut self, key: &str) -> Option<&mut Value> {
        match self.place() {
            Place::Own => plain_object_mut(&mut self.base).and_then(|map| map.get_mut(key)),
            Place::Beside => self.beside.get_mut(key),
            Place::Dropped => None,
        }
    }

    /// `target[key].push(...values)`. The lookup and its `TypeError` come first, as they do in JS:
    /// spreading an empty array still calls `push`.
    fn push_all(&mut self, key: &str, values: Vec<Value>) -> Result<(), String> {
        match self.named(key) {
            Some(Value::Array(_)) => {}
            Some(found) if !is_nullish(found) => {
                return Err(type_error(&format!("{key}.push is not a function")));
            }
            _ => return Err(read_of(&self.get(key)?, "push")),
        }
        if let Some(Value::Array(items)) = self.slot(key) {
            items.extend(values);
        }
        Ok(())
    }

    /// `target[key].push(value)`.
    fn push(&mut self, key: &str, value: Value) -> Result<(), String> {
        self.push_all(key, vec![value])
    }

    /// `target[key].includes(x)`.
    fn includes(&self, key: &str, x: &Value) -> Result<bool, String> {
        match self.named(key) {
            Some(Value::Array(items)) => Ok(items.iter().any(|item| same_value_zero(item, x))),
            Some(found) if is_js_string(found) => {
                let text = string_units(found).unwrap_or_default();
                let want = to_string_units(x);
                Ok(want.is_empty()
                    || text.len() >= want.len()
                        && text.windows(want.len()).any(|window| window == want))
            }
            Some(found) if !is_nullish(found) => {
                Err(type_error(&format!("{key}.includes is not a function")))
            }
            _ => Err(read_of(&self.get(key)?, "includes")),
        }
    }

    /// `target[key][inner] = value`, and with `value` left out, `delete target[key][inner]`.
    fn write_in(&mut self, key: &str, inner: &str, value: Option<Value>) -> Result<(), String> {
        match self.named(key) {
            Some(found) if !is_nullish(found) => {}
            _ => return Err(read_of(&self.get(key)?, inner)),
        }
        if let Some(nested) = self.slot(key)
            && let Some(map) = plain_object_mut(nested)
        {
            match value {
                Some(value) => js_set(map, inner, value),
                None => js_delete(map, inner),
            }
        }
        Ok(())
    }

    /// `target[key][inner] = value`.
    fn set_in(&mut self, key: &str, inner: &str, value: Value) -> Result<(), String> {
        self.write_in(key, inner, Some(value))
    }

    /// `delete target[key][inner]`.
    fn delete_in(&mut self, key: &str, inner: &str) -> Result<(), String> {
        self.write_in(key, inner, None)
    }
}

/// `cloudSyncGetDeletedIdsByState`, kept in JS but still called from `cloudSyncDeduplicateState`.
fn deleted_ids_by_state(source: &Target) -> Result<Vec<JsSet>, String> {
    let mut result: Vec<JsSet> = (0..DELETE_DEFS.len()).map(|_| JsSet::default()).collect();
    let mut typed_ids = JsSet::default();

    let keys = if truthy(source.as_value()) {
        let keys = source.get("deletedCloudKeys")?;
        keys.as_array().cloned().unwrap_or_default()
    } else {
        Vec::new()
    };
    for key in &keys {
        let normalized = normalize_deleted_cloud_key(key)?;
        let normalized_value = js_string(&normalized);
        let Some(def) = row_def(&normalized_value)? else {
            continue;
        };
        let entity_id = entity_id_for(&normalized, def);
        if entity_id.is_empty() {
            continue;
        }
        let slot = DELETE_DEFS
            .iter()
            .position(|d| d.state_key == def.state_key)
            .unwrap_or(0);
        let id = js_string(&entity_id);
        result[slot].add(id.clone());
        typed_ids.add(id);
    }

    let ids = if truthy(source.as_value()) {
        let ids = source.get("deletedIds")?;
        ids.as_array().cloned().unwrap_or_default()
    } else {
        Vec::new()
    };
    for id in ids {
        if truthy(&id) && !typed_ids.has(&id) {
            result[0].add(id);
        }
    }
    Ok(result)
}

/// `cloudSyncDeduplicateState`, kept in JS but still called from `cloudSyncBuildStateFromRows`.
fn deduplicate_state(state: &mut Target) -> Result<(), String> {
    let deleted_by_state = deleted_ids_by_state(state)?;
    for (slot, def) in DELETE_DEFS.iter().enumerate() {
        let deleted = &deleted_by_state[slot];
        let mut map = JsMap::default();
        let current = state.get(def.state_key)?;
        for item in iterable_or_empty(&current, "(result[def.stateKey] || []).forEach")? {
            if !truthy(&item) {
                continue;
            }
            let id = get(&item, "id")?;
            if !truthy(&id) || deleted.has(&id) {
                continue;
            }
            let replace = match map.get(&id) {
                None => true,
                Some(previous) => {
                    or_zero(to_number(&get(&item, "_updatedAt")?))
                        >= or_zero(to_number(&get(previous, "_updatedAt")?))
                }
            };
            if replace {
                map.set(id, item);
            }
        }
        state.set(def.state_key, Value::Array(map.values()))?;
    }
    Ok(())
}

// ---------------------------------------------------------------- exports

/// Port of `cloudSyncClone` (`sync-core.js:46`).
pub fn cloud_sync_clone(value: Value) -> Result<Value, String> {
    clone_value(&value)
}

/// Port of `cloudSyncStableStringify` (`sync-core.js:50`).
pub fn cloud_sync_stable_stringify(value: Value) -> Result<Value, String> {
    Ok(js_string(&stable_stringify(&value)?))
}

/// Port of `cloudSyncEqual` (`sync-core.js:58`).
pub fn cloud_sync_equal(a: Value, b: Value) -> Result<Value, String> {
    Ok(Value::Bool(equal(&a, &b)?))
}

/// Port of `cloudSyncEntityContentKey` (`sync-core.js:66`).
pub fn cloud_sync_entity_content_key(item: Value) -> Result<Value, String> {
    Ok(js_string(&entity_content_key(&item)?))
}

/// Port of `cloudSyncEntityContentEqual` (`sync-core.js:74`).
pub fn cloud_sync_entity_content_equal(a: Value, b: Value) -> Result<Value, String> {
    Ok(Value::Bool(
        entity_content_key(&a)? == entity_content_key(&b)?,
    ))
}

/// Port of `cloudSyncEntityNeedsPush` (`sync-core.js:79`).
pub fn cloud_sync_entity_needs_push(
    previous: Value,
    current: Value,
    state_key: Value,
    converge_user_fields: Value,
) -> Result<Value, String> {
    Ok(Value::Bool(entity_needs_push(
        &previous,
        &current,
        &state_key,
        &converge_user_fields,
    )?))
}

/// Port of `cloudSyncDefaultState` (`sync-core.js:248`).
pub fn cloud_sync_default_state() -> Result<Value, String> {
    Ok(default_state())
}

/// Port of `cloudSyncPrefixForEntity` (`sync-core.js:270`).
pub fn cloud_sync_prefix_for_entity(entity_type: Value) -> Result<Value, String> {
    for (name, prefix) in [
        ("product", "p_"),
        ("partner", "part_"),
        ("cashEntry", "cash_"),
        ("escrowItem", "escrow_"),
        ("employee", "emp_"),
        ("fixedAsset", "fa_"),
        ("payroll", "pay_"),
    ] {
        if eq_literal(&entity_type, name) {
            return Ok(str_value(prefix));
        }
    }
    Ok(str_value("v_"))
}

/// Port of `cloudSyncGetRowDef` (`sync-core.js:281`).
pub fn cloud_sync_get_row_def(row_id: Value) -> Result<Value, String> {
    Ok(row_def(&row_id)?.map_or_else(undefined, def_value))
}

/// Port of `cloudSyncGetEntityIdFromRowId` (`sync-core.js:285`).
pub fn cloud_sync_get_entity_id_from_row_id(row_id: Value, def: Value) -> Result<Value, String> {
    let prefix = get(&def, "rowPrefix")?;
    let length = get(&prefix, "length")?;
    let source = if truthy(&row_id) {
        to_string_units(&row_id)
    } else {
        Vec::new()
    };
    Ok(js_string(&slice_from(&source, to_integer(&length))))
}

/// Port of `cloudSyncNormalizeDeletedCloudKey` (`sync-core.js:289`).
pub fn cloud_sync_normalize_deleted_cloud_key(key: Value) -> Result<Value, String> {
    Ok(js_string(&normalize_deleted_cloud_key(&key)?))
}

/// Port of `cloudSyncSplitMetadata` (`sync-core.js:429`).
pub fn cloud_sync_split_metadata(source_state: Value) -> Result<Value, String> {
    Ok(Value::Object(split_metadata(&source_state)?))
}

/// Port of `cloudSyncMetadataForPush` (`sync-core.js:454`).
pub fn cloud_sync_metadata_for_push(
    st: Value,
    push_ts: Value,
    session_id: Value,
) -> Result<Value, String> {
    metadata_for_push(&st, &push_ts, &session_id)
}

/// Port of `cloudSyncTombstoneRow` (`sync-core.js:461`).
pub fn cloud_sync_tombstone_row(
    row_id: Value,
    push_ts: Value,
    session_id: Value,
    updated_at_iso: Value,
) -> Result<Value, String> {
    tombstone_row(&row_id, &push_ts, &session_id, &updated_at_iso)
}

/// Port of `cloudSyncSignalRow` (`sync-core.js:481`).
pub fn cloud_sync_signal_row(
    push_ts: Value,
    session_id: Value,
    updated_at_iso: Value,
) -> Result<Value, String> {
    Ok(signal_row(&push_ts, &session_id, &updated_at_iso))
}

/// Port of `cloudSyncRowsWatermark` (`sync-core.js:492`).
pub fn cloud_sync_rows_watermark(
    rows: Value,
    metadata_row: Value,
    versioning: Value,
) -> Result<Value, String> {
    if truthy(&get(&versioning, "usesVersionedRpc")?) {
        let items = iterable_or_empty(&rows, "(rows || []).reduce")?;
        let mut acc = get(&versioning, "syncVersion")?;
        for row in &items {
            let version = get_if_truthy(row, "sync_version")?;
            acc = js::number(math_max(to_number(&acc), or_zero(to_number(&version))));
        }
        return Ok(acc);
    }
    let mut watermark = or_zero(to_number(&get_if_truthy(&metadata_row, "last_modified")?));
    for row in iterable_or_empty(&rows, "(rows || []).forEach")? {
        let modified = get_if_truthy(&row, "last_modified")?;
        watermark = math_max(watermark, or_zero(to_number(&modified)));
    }
    Ok(js::number(watermark))
}

/// Port of `cloudSyncDatasetIdentityFor` (`sync-core.js:504`).
pub fn cloud_sync_dataset_identity_for(
    project_url_setting: Value,
    workspace_id: Value,
) -> Result<Value, String> {
    let raw = if truthy(&project_url_setting) {
        to_string_units(&project_url_setting)
    } else {
        Vec::new()
    };
    let project_url = match url_origin(&raw) {
        Some(origin) => origin.to_lowercase(),
        None => js_trim(&units_str(&raw)).to_lowercase(),
    };
    let workspace = if truthy(&workspace_id) {
        to_string_units(&workspace_id)
    } else {
        units("legacy")
    };
    let mut out = units(&project_url);
    out.push(u16::from(b'|'));
    out.extend(workspace);
    Ok(js_string(&out))
}

/// Port of `cloudSyncMetaComparable` (`sync-core.js:726`).
pub fn cloud_sync_meta_comparable(meta: Value) -> Result<Value, String> {
    let source = if truthy(&meta) { meta } else { json!({}) };
    let mut comparable = Map::new();
    for key in own_keys(&source)? {
        js_set(&mut comparable, &key, get(&source, &key)?);
    }
    for key in [
        "_lastModified",
        "_cloudWatermark",
        "_lastPulledCloudTs",
        "lastModifiedBy",
        "deletedIds",
        "deletedCloudKeys",
        "cashEntries",
        "escrowItems",
        "employees",
        "fixedAssets",
        "payrolls",
    ] {
        js_delete(&mut comparable, key);
    }
    Ok(js_string(&stable_stringify(&Value::Object(comparable))?))
}

/// Port of `cloudSyncMergeKeyed3Way` (`sync-core.js:839`).
pub fn cloud_sync_merge_keyed3_way(
    local: Value,
    cloud: Value,
    base: Value,
    cloud_wins: Value,
) -> Result<Value, String> {
    Ok(Value::Object(merge_keyed_3way(
        &local,
        &cloud,
        &base,
        truthy(&cloud_wins),
    )?))
}

fn merge_keyed_3way(
    local: &Value,
    cloud: &Value,
    base: &Value,
    cloud_wins: bool,
) -> Result<Map<String, Value>, String> {
    let mut keys = KeySet::default();
    keys.extend(own_keys(local)?);
    keys.extend(own_keys(cloud)?);
    keys.extend(own_keys(base)?);
    let mut merged = Map::new();
    for key in keys.keys() {
        let local_changed = !equal(&get(local, key)?, &get(base, key)?)?;
        let cloud_changed = !equal(&get(cloud, key)?, &get(base, key)?)?;
        let take_cloud = if local_changed == cloud_changed {
            cloud_wins
        } else {
            cloud_changed
        };
        let src = if take_cloud { cloud } else { local };
        if has_own(src, key) {
            js_set(&mut merged, key, get(src, key)?);
        }
    }
    Ok(merged)
}

/// Port of `cloudSyncValidVoucherOrigin` (`sync-core.js:1063`).
pub fn cloud_sync_valid_voucher_origin(item: Value) -> Result<Value, String> {
    if !truthy(&item) {
        return Ok(str_value(""));
    }
    let id = get(&item, "id")?;
    let origin = get(&item, "_originId")?;
    if !truthy(&id) || !is_js_string(&origin) {
        return Ok(str_value(""));
    }
    let mut prefix = to_string_units(&id);
    prefix.push(u16::from(b'|'));
    let origin_units = string_units(&origin).unwrap_or_default();
    if origin_units.starts_with(&prefix) {
        Ok(origin)
    } else {
        Ok(str_value(""))
    }
}

/// Port of `cloudSyncHashContent` (`sync-core.js:1068`).
///
/// `RULES.md`: the hash runs over UTF-16 code units, `Math.imul` is a wrapping `u32` multiply
/// and `>>> 0` keeps it unsigned; the three parts print in base 36.
pub fn cloud_sync_hash_content(text: Value) -> Result<Value, String> {
    let source = if truthy(&text) {
        to_string_units(&text)
    } else {
        Vec::new()
    };
    let len = u32::try_from(source.len()).unwrap_or(u32::MAX);
    let mut h1: u32 = 0x811c_9dc5;
    let mut h2: u32 = 0x0100_0193 ^ len;
    for &code in &source {
        h1 = (h1 ^ u32::from(code)).wrapping_mul(0x0100_0193);
        h2 = (h2 ^ u32::from(code)).wrapping_mul(0x5bd1_e995);
    }
    Ok(str_value(&format!(
        "{}.{}.{}",
        base36(u64::from(len)),
        base36(u64::from(h1)),
        base36(u64::from(h2))
    )))
}

fn base36(mut n: u64) -> String {
    if n == 0 {
        return "0".to_string();
    }
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// Port of `cloudSyncMetadataDiffers` (`sync-core.js:1132`).
pub fn cloud_sync_metadata_differs(local_meta: Value, cloud_meta: Value) -> Result<Value, String> {
    let mut local = clone_value(&local_meta)?;
    let mut cloud = clone_value(&cloud_meta)?;
    for key in [
        "lastModifiedBy",
        "_lastModified",
        "_lastPulledCloudTs",
        "deletedIds",
        "deletedCloudKeys",
    ] {
        if let Value::Object(map) = &mut local {
            js_delete(map, key);
        }
        if let Value::Object(map) = &mut cloud {
            js_delete(map, key);
        }
    }
    Ok(Value::Bool(!equal(&local, &cloud)?))
}

/// Port of `cloudSyncIsUserOwnedField` (`sync-core.js:142`).
pub fn cloud_sync_is_user_owned_field(state_key: Value, field: Value) -> Result<Value, String> {
    Ok(Value::Bool(is_user_owned_field(&state_key, &field)?))
}

/// Port of `cloudSyncLineWithoutDerived` (`sync-core.js:150`).
pub fn cloud_sync_line_without_derived(
    line: Value,
    derived_columns: Value,
) -> Result<Value, String> {
    line_without_derived(&line, &derived_columns)
}

/// Port of `cloudSyncUserFieldDiff` (`sync-core.js:161`).
pub fn cloud_sync_user_field_diff(state_key: Value, a: Value, b: Value) -> Result<Value, String> {
    Ok(Value::Array(user_field_diff(&state_key, &a, &b)?))
}

/// Port of `cloudSyncNormalizeAliasValue` (`sync-core.js:194`).
pub fn cloud_sync_normalize_alias_value(
    state_key: Value,
    field: Value,
    value: Value,
    row: Value,
) -> Result<Value, String> {
    normalize_alias_value(&state_key, &field, &value, &row)
}

// ---------------------------------------------------------------- exports (state shaping)

/// `arr.forEach(...)` where `arr` already went through `|| []`.
fn for_each(v: &Value, what: &str) -> Result<Vec<Value>, String> {
    match v {
        Value::Array(items) => Ok(items.clone()),
        _ if is_nullish(v) => Err(read_of(v, what)),
        _ => Err(type_error(&format!("{what}.forEach is not a function"))),
    }
}

/// `Array.from(new Set(items))`.
fn unique(items: &[Value]) -> Vec<Value> {
    let mut set = JsSet::default();
    for item in items {
        set.add(item.clone());
    }
    set.items().to_vec()
}

/// Port of `cloudSyncBuildStateFromRows` (`sync-core.js:515`).
pub fn cloud_sync_build_state_from_rows(
    rows: Value,
    options: Value,
    versioning: Value,
) -> Result<Value, String> {
    let mut cloud_state = Target::new(default_state());
    let mut voucher_chunks: std::collections::BTreeMap<u32, Value> =
        std::collections::BTreeMap::new();
    let mut partner_chunks: std::collections::BTreeMap<u32, Value> =
        std::collections::BTreeMap::new();
    let mut active_entity_rows: Vec<(Value, Value)> = Vec::new();
    let mut metadata_row = Value::Null;

    for row in iterable_or_empty(&rows, "(rows || []).forEach")? {
        if !truthy(&row) {
            continue;
        }
        let id = get(&row, "id")?;
        if !truthy(&id) {
            continue;
        }

        if strict_eq(&id, &str_value(METADATA_ID)) {
            metadata_row = row.clone();
            let data = get(&row, "data")?;
            let source = if truthy(&data) { data } else { json!({}) };
            let mut meta_data = Map::new();
            for key in own_keys(&source)? {
                js_set(&mut meta_data, &key, get(&source, &key)?);
            }
            let or_empty = |v: Option<&Value>| -> Value {
                match v {
                    Some(x) if truthy(x) => x.clone(),
                    _ => json!([]),
                }
            };
            let meta_deleted_ids = or_empty(meta_data.get("deletedIds"));
            let meta_deleted_keys = or_empty(meta_data.get("deletedCloudKeys"));
            js_delete(&mut meta_data, "deletedIds");
            js_delete(&mut meta_data, "deletedCloudKeys");
            js_delete(&mut meta_data, "users");
            for (key, value) in &meta_data {
                cloud_state.set(key, value.clone())?;
            }
            if !cloud_state.get("deletedIds")?.is_array() {
                cloud_state.set("deletedIds", json!([]))?;
            }
            if !cloud_state.get("deletedCloudKeys")?.is_array() {
                cloud_state.set("deletedCloudKeys", json!([]))?;
            }
            for entry in for_each(&meta_deleted_ids, "metaDeletedIds")? {
                if truthy(&entry) && !cloud_state.includes("deletedIds", &entry)? {
                    cloud_state.push("deletedIds", entry)?;
                }
            }
            for entry in for_each(&meta_deleted_keys, "metaDeletedKeys")? {
                if truthy(&entry) && !cloud_state.includes("deletedCloudKeys", &entry)? {
                    cloud_state.push("deletedCloudKeys", entry)?;
                }
            }
            continue;
        }

        if strict_eq(&id, &str_value("products")) {
            let data = get(&row, "data")?;
            let value = if data.is_array() { data } else { json!([]) };
            cloud_state.set("products", value)?;
            continue;
        }

        let mut chunked = false;
        for (prefix, chunks) in [
            ("vouchers_", &mut voucher_chunks),
            ("partners_", &mut partner_chunks),
        ] {
            if chunked || !starts_with(&id, prefix, "row.id")? {
                continue;
            }
            chunked = true;
            let text = to_js_string(&id);
            let part = text
                .split('_')
                .nth(1)
                .map(str_value)
                .unwrap_or_else(undefined);
            let index = or_zero(to_number(&part));
            let data = get(&row, "data")?;
            let chunk = if data.is_array() { data } else { json!([]) };
            if index >= 0.0 && index.fract() == 0.0 && index < 4_294_967_295.0 {
                chunks.insert(index as u32, chunk);
            }
        }
        if chunked {
            continue;
        }

        let def = row_def(&id)?;
        let data = get(&row, "data")?;
        let (Some(def), true) = (def, truthy(&data)) else {
            continue;
        };
        if truthy(&get(&data, "_deleted")?) {
            if !cloud_state.get("deletedIds")?.is_array() {
                cloud_state.set("deletedIds", json!([]))?;
            }
            if !cloud_state.get("deletedCloudKeys")?.is_array() {
                cloud_state.set("deletedCloudKeys", json!([]))?;
            }
            let entity_id = js_string(&entity_id_for(&to_string_units(&id), def));
            if !cloud_state.includes("deletedIds", &entity_id)? {
                cloud_state.push("deletedIds", entity_id)?;
            }
            if !cloud_state.includes("deletedCloudKeys", &id)? {
                cloud_state.push("deletedCloudKeys", id.clone())?;
            }
            if !truthy(&cloud_state.get("_deletedCloudKeyTs")?) {
                cloud_state.set("_deletedCloudKeyTs", json!({}))?;
            }
            let last_modified = or_zero(to_number(&get(&row, "last_modified")?));
            let stamp = if last_modified == 0.0 {
                or_zero(to_number(&get(&data, "_deletedAt")?))
            } else {
                last_modified
            };
            cloud_state.set_in("_deletedCloudKeyTs", &to_js_string(&id), js::number(stamp))?;
            continue;
        }
        let data_id = get(&data, "id")?;
        if truthy(&data_id) {
            cloud_state.push(def.state_key, data.clone())?;
            active_entity_rows.push((row.clone(), data_id));
        }
    }

    for (key, chunks) in [("vouchers", &voucher_chunks), ("partners", &partner_chunks)] {
        for chunk in chunks.values() {
            if !truthy(chunk) {
                continue;
            }
            cloud_state.push_all(key, chunk.as_array().cloned().unwrap_or_default())?;
        }
    }

    let metadata_version = if truthy(&metadata_row) {
        let key = if truthy(&get(&versioning, "usesVersionedRpc")?) {
            "sync_version"
        } else {
            "last_modified"
        };
        or_zero(to_number(&get(&metadata_row, key)?))
    } else {
        or_zero(to_number(&metadata_row))
    };
    for (row, entity_id) in &active_entity_rows {
        let key = if truthy(&get(&versioning, "usesVersionedRpc")?) {
            "sync_version"
        } else {
            "last_modified"
        };
        let row_version = or_zero(to_number(&get(row, key)?));
        if row_version >= metadata_version {
            clear_deletion_marker_for_active_row(&mut cloud_state, &get(row, "id")?, entity_id)?;
        }
    }

    let from_options = get(&options, "watermark")?;
    let watermark = if truthy(&from_options) {
        from_options
    } else {
        cloud_sync_rows_watermark(rows, metadata_row.clone(), versioning)?
    };
    let last_modified = or_zero(to_number(&cloud_state.get("_lastModified")?));
    cloud_state.set(
        "_lastModified",
        js::number(math_max(last_modified, to_number(&watermark))),
    )?;
    cloud_state.set("_cloudWatermark", watermark.clone())?;
    deduplicate_state(&mut cloud_state)?;
    Ok(obj(vec![
        ("state", cloud_state.into_value()),
        ("watermark", watermark),
        ("metadataRow", metadata_row),
    ]))
}

/// Port of `cloudSyncMergeMetadata` (`sync-core.js:743`).
pub fn cloud_sync_merge_metadata(
    local_state: Value,
    cloud_state: Value,
    baseline_state: Value,
    original_state_last_modified: Value,
) -> Result<Value, String> {
    let local_meta = Value::Object(split_metadata(&local_state)?);
    let cloud_meta = Value::Object(split_metadata(&cloud_state)?);
    let local_ts = {
        let direct = or_zero(to_number(&get(&local_state, "_lastModified")?));
        if direct == 0.0 {
            let fallback = if truthy(&original_state_last_modified) {
                original_state_last_modified.clone()
            } else {
                get(&local_meta, "_lastModified")?
            };
            or_zero(to_number(&fallback))
        } else {
            direct
        }
    };
    let cloud_ts = {
        let meta_ts = get(&cloud_meta, "_lastModified")?;
        let source = if truthy(&meta_ts) {
            meta_ts
        } else {
            get_if_truthy(&cloud_state, "_cloudWatermark")?
        };
        or_zero(to_number(&source))
    };
    let cloud_wins = cloud_ts >= local_ts;
    let mut merged = Map::new();
    let (first, second) = if cloud_wins {
        (&local_meta, &cloud_meta)
    } else {
        (&cloud_meta, &local_meta)
    };
    for side in [first, second] {
        for key in own_keys(side)? {
            js_set(&mut merged, &key, get(side, &key)?);
        }
    }

    let has_base = truthy(&baseline_state);
    if has_base {
        let base_meta = Value::Object(split_metadata(&baseline_state)?);
        let mut field_keys = KeySet::default();
        field_keys.extend(own_keys(&local_meta)?);
        field_keys.extend(own_keys(&cloud_meta)?);
        for key in field_keys.keys() {
            if matches!(
                key.as_str(),
                "_lastModified"
                    | "lastModifiedBy"
                    | "partnerOpeningBalances"
                    | "partnerOpeningBalanceTs"
                    | "initialBalances"
            ) {
                continue;
            }
            let local_changed = !equal(&get(&local_meta, key)?, &get(&base_meta, key)?)?;
            let cloud_changed = (in_operator(&cloud_meta, key)? || !in_operator(&base_meta, key)?)
                && !equal(&get(&cloud_meta, key)?, &get(&base_meta, key)?)?;
            if local_changed == cloud_changed {
                continue;
            }
            let winner = if local_changed {
                &local_meta
            } else {
                &cloud_meta
            };
            if has_own(winner, key) {
                js_set(&mut merged, key, get(winner, key)?);
            } else {
                js_delete(&mut merged, key);
            }
        }

        let or_empty = |v: Value| if truthy(&v) { v } else { json!({}) };
        let local_tax = or_empty(get(&local_meta, "taxSettings")?);
        let base_tax = or_empty(get(&base_meta, "taxSettings")?);
        let cloud_tax = if in_operator(&cloud_meta, "taxSettings")? {
            or_empty(get(&cloud_meta, "taxSettings")?)
        } else {
            base_tax.clone()
        };
        for field in ["vatInputs", "prevYearRevenue"] {
            let cloud_field = if in_operator(&cloud_tax, field)? {
                get(&cloud_tax, field)?
            } else {
                get(&base_tax, field)?
            };
            let local_field = get(&local_tax, field)?;
            if !truthy(&local_field) && !truthy(&cloud_field) {
                continue;
            }
            let merged_field = merge_keyed_3way(
                &or_empty(local_field),
                &or_empty(cloud_field),
                &or_empty(get(&base_tax, field)?),
                cloud_wins,
            )?;
            let mut next = Map::new();
            let current = merged.get("taxSettings").cloned().unwrap_or_else(undefined);
            let current = if truthy(&current) { current } else { json!({}) };
            for key in own_keys(&current)? {
                js_set(&mut next, &key, get(&current, &key)?);
            }
            js_set(&mut next, field, Value::Object(merged_field));
            js_set(&mut merged, "taxSettings", Value::Object(next));
        }
    }

    let or_empty = |v: Value| if truthy(&v) { v } else { json!({}) };
    let local_op = or_empty(get(&local_meta, "partnerOpeningBalances")?);
    let cloud_op = or_empty(get(&cloud_meta, "partnerOpeningBalances")?);
    let local_op_ts = or_empty(get(&local_meta, "partnerOpeningBalanceTs")?);
    let cloud_op_ts = or_empty(get(&cloud_meta, "partnerOpeningBalanceTs")?);
    let mut merged_op = Map::new();
    let mut merged_op_ts = Map::new();
    let mut op_keys = KeySet::default();
    for side in [&local_op, &cloud_op, &local_op_ts, &cloud_op_ts] {
        op_keys.extend(own_keys(side)?);
    }
    for key in op_keys.keys() {
        let l_ts = or_zero(to_number(&get(&local_op_ts, key)?));
        let c_ts = or_zero(to_number(&get(&cloud_op_ts, key)?));
        if c_ts > l_ts {
            let value = get(&cloud_op, key)?;
            if !is_undefined(&value) {
                js_set(&mut merged_op, key, value);
            }
            js_set(&mut merged_op_ts, key, js::number(c_ts));
        } else if l_ts > c_ts {
            let value = get(&local_op, key)?;
            if !is_undefined(&value) {
                js_set(&mut merged_op, key, value);
            }
            js_set(&mut merged_op_ts, key, js::number(l_ts));
        } else {
            let local_value = get(&local_op, key)?;
            let opening = if is_undefined(&local_value) {
                get(&cloud_op, key)?
            } else {
                local_value
            };
            if !is_undefined(&opening) {
                js_set(&mut merged_op, key, opening);
            }
            js_set(
                &mut merged_op_ts,
                key,
                js::number(if l_ts == 0.0 { c_ts } else { l_ts }),
            );
        }
    }
    js_set(
        &mut merged,
        "partnerOpeningBalances",
        Value::Object(merged_op),
    );
    js_set(
        &mut merged,
        "partnerOpeningBalanceTs",
        Value::Object(merged_op_ts),
    );

    let cloud_initial = or_empty(get(&cloud_meta, "initialBalances")?);
    let local_initial_raw = get(&local_meta, "initialBalances")?;
    let mut initial = Map::new();
    for key in own_keys(&cloud_initial)? {
        js_set(&mut initial, &key, get(&cloud_initial, &key)?);
    }
    if local_ts > cloud_ts {
        let local_initial = or_empty(local_initial_raw.clone());
        for key in own_keys(&local_initial)? {
            js_set(&mut initial, &key, get(&local_initial, &key)?);
        }
    }
    js_set(&mut merged, "initialBalances", Value::Object(initial));
    if cloud_ts >= local_ts && truthy(&local_initial_raw) {
        let mut initial = Map::new();
        for key in own_keys(&local_initial_raw)? {
            js_set(&mut initial, &key, get(&local_initial_raw, &key)?);
        }
        for key in own_keys(&cloud_initial)? {
            js_set(&mut initial, &key, get(&cloud_initial, &key)?);
        }
        js_set(&mut merged, "initialBalances", Value::Object(initial));
    }
    if has_base {
        let base_initial = or_empty(get(
            &Value::Object(split_metadata(&baseline_state)?),
            "initialBalances",
        )?);
        let merged_initial = merge_keyed_3way(
            &or_empty(local_initial_raw),
            &cloud_initial,
            &base_initial,
            cloud_wins,
        )?;
        js_set(
            &mut merged,
            "initialBalances",
            Value::Object(merged_initial),
        );
    }

    Ok(Value::Object(merged))
}

/// Port of `cloudSyncLocalItemMayOutrankTombstone` (`sync-core.js:857`).
pub fn cloud_sync_local_item_may_outrank_tombstone(
    def: Value,
    row_id: Value,
    entity_id: Value,
    local_item: Value,
    baseline_state: Value,
    pending: Value,
) -> Result<Value, String> {
    if truthy(&baseline_state) {
        let state_key = get(&def, "stateKey")?;
        let items = get(&baseline_state, &to_js_string(&state_key))?;
        let items = if items.is_array() {
            items.as_array().cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let wanted = to_string_units(&entity_id);
        let mut found = None;
        for item in &items {
            if truthy(item) && to_string_units(&get(item, "id")?) == wanted {
                found = Some(item.clone());
                break;
            }
        }
        let Some(baseline_item) = found else {
            return Ok(Value::Bool(true));
        };
        return Ok(Value::Bool(
            entity_content_key(&baseline_item)? != entity_content_key(&local_item)?,
        ));
    }
    let session = get(&local_item, "_sessionId")?;
    if truthy(&session) && strict_eq(&session, &get(&pending, "sessionId")?) {
        return Ok(Value::Bool(true));
    }
    let pending_token = get(&pending, "token")?;
    if !truthy(&pending_token) {
        return Ok(Value::Bool(false));
    }
    let manifest = get(&pending, "manifest")?;
    if !truthy(&manifest) || !strict_eq(&get(&manifest, "token")?, &pending_token) {
        return Ok(Value::Bool(true));
    }
    let row_ids = get(&manifest, "rowIds")?;
    for key in require_array(&row_ids, "some")? {
        if strict_eq(&js_string(&normalize_deleted_cloud_key(&key)?), &row_id) {
            return Ok(Value::Bool(true));
        }
    }
    Ok(Value::Bool(false))
}

/// Port of `cloudSyncSnapshotAfterPush` (`sync-core.js:998`).
pub fn cloud_sync_snapshot_after_push(
    baseline: Value,
    pushed_entity_rows: Value,
    push_ts: Value,
    pushed_metadata: Value,
) -> Result<Value, String> {
    let previous = if truthy(&baseline) {
        baseline
    } else {
        default_state()
    };
    let baseline_metadata = if truthy(&pushed_metadata) {
        pushed_metadata
    } else {
        Value::Object(split_metadata(&previous)?)
    };
    let mut next = Target::new(clone_value(&baseline_metadata)?);

    let previous_ids = get(&previous, "deletedIds")?;
    let previous_ids = if previous_ids.is_array() {
        previous_ids.as_array().cloned().unwrap_or_default()
    } else {
        Vec::new()
    };
    next.set("deletedIds", Value::Array(unique(&previous_ids)))?;

    let previous_keys = get(&previous, "deletedCloudKeys")?;
    let previous_keys = if previous_keys.is_array() {
        previous_keys.as_array().cloned().unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut normalized_keys = Vec::new();
    for key in &previous_keys {
        let normalized = js_string(&normalize_deleted_cloud_key(key)?);
        if truthy(&normalized) {
            normalized_keys.push(normalized);
        }
    }
    next.set("deletedCloudKeys", Value::Array(unique(&normalized_keys)))?;

    let stamps = get(&previous, "_deletedCloudKeyTs")?;
    let stamps = if truthy(&stamps) { stamps } else { json!({}) };
    let mut stamps_copy = Map::new();
    for key in own_keys(&stamps)? {
        js_set(&mut stamps_copy, &key, get(&stamps, &key)?);
    }
    next.set("_deletedCloudKeyTs", Value::Object(stamps_copy))?;

    let next_ts = or_zero(to_number(&next.get("_lastModified")?));
    let push_number = or_zero(to_number(&push_ts));
    next.set("_lastModified", js::number(math_max(next_ts, push_number)))?;
    next.set("_cloudWatermark", js::number(push_number))?;

    let mut rows_by_def: Vec<Vec<Value>> = (0..DELETE_DEFS.len()).map(|_| Vec::new()).collect();
    for row in iterable_or_empty(&pushed_entity_rows, "(pushedEntityRows || []).forEach")? {
        if !truthy(&row) {
            continue;
        }
        let id = get(&row, "id")?;
        if !truthy(&id) {
            continue;
        }
        let Some(def) = row_def(&id)? else {
            continue;
        };
        let slot = DELETE_DEFS
            .iter()
            .position(|d| d.state_key == def.state_key)
            .unwrap_or(0);
        rows_by_def[slot].push(row);
    }

    for (slot, def) in DELETE_DEFS.iter().enumerate().take(ENTITY_DEFS) {
        let mut map = JsMap::default();
        let items = get(&previous, def.state_key)?;
        for item in for_each(&(if truthy(&items) { items } else { json!([]) }), "items")? {
            if !truthy(&item) {
                continue;
            }
            let id = get(&item, "id")?;
            if truthy(&id) {
                map.set(id, item);
            }
        }
        for row in &rows_by_def[slot] {
            let id = get(row, "id")?;
            let entity_id = js_string(&entity_id_for(&to_string_units(&id), def));
            let data = get(row, "data")?;
            if truthy(&data) && truthy(&get(&data, "_deleted")?) {
                map.delete(&entity_id);
                if !next.includes("deletedIds", &entity_id)? {
                    next.push("deletedIds", entity_id)?;
                }
                if !next.includes("deletedCloudKeys", &id)? {
                    next.push("deletedCloudKeys", id.clone())?;
                }
                let last_modified = or_zero(to_number(&get(row, "last_modified")?));
                let deleted_at = or_zero(to_number(&get(&data, "_deletedAt")?));
                let stamp = if last_modified != 0.0 {
                    last_modified
                } else if deleted_at != 0.0 {
                    deleted_at
                } else {
                    push_number
                };
                next.set_in("_deletedCloudKeyTs", &to_js_string(&id), js::number(stamp))?;
            } else if truthy(&data) {
                let data_id = get(&data, "id")?;
                if truthy(&data_id) {
                    map.set(data_id.clone(), clone_value(&data)?);
                    clear_deletion_marker_for_active_row(&mut next, &id, &data_id)?;
                }
            }
        }
        next.set(def.state_key, Value::Array(map.values()))?;
    }
    Ok(next.into_value())
}

/// Port of `rescueCandidateKeys` (`sync-core.js:1274`).
pub fn rescue_candidate_keys(
    st: Value,
    baseline: Value,
    converge_user_fields: Value,
) -> Result<Value, String> {
    let mut keys = Vec::new();
    for def in DELETE_DEFS.iter().take(ENTITY_DEFS) {
        let current = get(&st, def.state_key)?;
        let current = if current.is_array() {
            current.as_array().cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let previous = get_if_truthy(&baseline, def.state_key)?;
        let previous = if previous.is_array() {
            previous.as_array().cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut previous_map = JsMap::default();
        for item in &previous {
            if !truthy(item) {
                continue;
            }
            let id = get(item, "id")?;
            if truthy(&id) {
                previous_map.set(id, item.clone());
            }
        }
        for item in &current {
            if !truthy(item) {
                continue;
            }
            let id = get(item, "id")?;
            if !truthy(&id) {
                continue;
            }
            let previous_item = previous_map.get(&id).cloned().unwrap_or_else(undefined);
            if entity_needs_push(
                &previous_item,
                item,
                &str_value(def.state_key),
                &converge_user_fields,
            )? {
                let mut key = units(def.row_prefix);
                key.extend(to_string_units(&id));
                keys.push(js_string(&key));
            }
        }
    }
    Ok(Value::Array(keys))
}

/// Port of `pushPayloadFromDelta` (`sync-core.js:1295`).
pub fn push_payload_from_delta(
    delta: Value,
    push_ts: Value,
    st: Value,
    session_id: Value,
    now_iso: Value,
) -> Result<Value, String> {
    if is_nullish(&delta) {
        let what = if delta.is_null() { "null" } else { "undefined" };
        return Err(type_error(&format!(
            "Cannot destructure property 'rowsToUpsert' of 'delta' as it is {what}."
        )));
    }
    let rows_to_upsert = get(&delta, "rowsToUpsert")?;
    let ids_to_delete = get(&delta, "idsToDelete")?;
    let metadata_id = str_value(METADATA_ID);

    let mut entity_rows = Vec::new();
    let mut metadata_delta_row = Value::Null;
    for row in require_array(&rows_to_upsert, "filter")? {
        if !strict_eq(&get(&row, "id")?, &metadata_id) {
            entity_rows.push(row);
        }
    }
    for row in require_array(&rows_to_upsert, "find")? {
        if strict_eq(&get(&row, "id")?, &metadata_id) {
            metadata_delta_row = row;
            break;
        }
    }
    let final_metadata = if truthy(&metadata_delta_row) {
        metadata_for_push(&st, &push_ts, &session_id)?
    } else {
        Value::Null
    };
    let mut tombstone_rows = Vec::new();
    for row in &entity_rows {
        let data = get(row, "data")?;
        if truthy(&data) && truthy(&get(&data, "_deleted")?) {
            tombstone_rows.push(row.clone());
        }
    }
    let final_metadata_row = if truthy(&final_metadata) {
        obj(vec![
            ("id", metadata_id),
            ("data", final_metadata.clone()),
            ("last_modified", push_ts.clone()),
            ("is_syncing", Value::Bool(false)),
            ("updated_at", now_iso.clone()),
        ])
    } else {
        Value::Null
    };
    let signal = signal_row(&push_ts, &session_id, &now_iso);
    let mut rows_for_push = entity_rows.clone();
    if truthy(&final_metadata_row) {
        rows_for_push.push(final_metadata_row.clone());
    }
    rows_for_push.push(signal.clone());

    Ok(obj(vec![
        ("rowsToUpsert", rows_to_upsert),
        ("idsToDelete", ids_to_delete),
        ("entityRows", Value::Array(entity_rows)),
        ("finalMetadata", final_metadata),
        ("tombstoneRows", Value::Array(tombstone_rows)),
        ("finalMetadataRow", final_metadata_row),
        ("signalRow", signal),
        ("rowsForPush", Value::Array(rows_for_push)),
    ]))
}

/// Port of `cloudSyncBuildTransactionBatches` (`sync-core.js:1327`).
pub fn cloud_sync_build_transaction_batches(rows: Value) -> Result<Value, String> {
    let source: Vec<Value> = match &rows {
        Value::Array(items) => items.iter().filter(|x| truthy(x)).cloned().collect(),
        _ => Vec::new(),
    };
    let signal_id = str_value(SIGNAL_ID);
    let mut signal_rows = Vec::new();
    let mut data_rows = Vec::new();
    for row in &source {
        if strict_eq(&get(row, "id")?, &signal_id) {
            signal_rows.push(row.clone());
        }
    }
    for row in &source {
        if !strict_eq(&get(row, "id")?, &signal_id) {
            data_rows.push(row.clone());
        }
    }
    let mut batches: Vec<Vec<Value>> = data_rows
        .chunks(TRANSACTION_BATCH_SIZE)
        .map(<[Value]>::to_vec)
        .collect();
    if batches.is_empty() {
        batches.push(Vec::new());
    }
    if !signal_rows.is_empty() {
        let last = batches.len() - 1;
        if batches[last].len() + signal_rows.len() > TRANSACTION_BATCH_SIZE {
            batches.push(signal_rows.clone());
        } else {
            batches[last].extend(signal_rows.clone());
        }
    }
    Ok(Value::Array(
        batches
            .into_iter()
            .filter(|b| !b.is_empty())
            .map(Value::Array)
            .collect(),
    ))
}

/// Port of `cloudSyncFindEqualStampDivergence` (`sync-core.js:204`).
pub fn cloud_sync_find_equal_stamp_divergence(
    cloud_state: Value,
    local_state: Value,
    options: Value,
) -> Result<Value, String> {
    let options = if is_undefined(&options) {
        json!({})
    } else {
        options
    };
    let limit_value = to_number(&get(&options, "sampleLimit")?);
    let sample_limit = if limit_value > 0.0 { limit_value } else { 20.0 };
    let mut by_entity = Map::new();
    let mut by_field = Map::new();
    let mut samples: Vec<Value> = Vec::new();
    let mut total = 0.0_f64;
    if !truthy(&cloud_state) || !truthy(&local_state) {
        return Ok(obj(vec![
            ("total", js::number(0.0)),
            ("byEntity", Value::Object(by_entity)),
            ("byField", Value::Object(by_field)),
            ("samples", Value::Array(samples)),
        ]));
    }

    for def in DELETE_DEFS.iter().take(ENTITY_DEFS) {
        js_set(&mut by_entity, def.state_key, js::number(0.0));
        let local_items = get(&local_state, def.state_key)?;
        let local_items = if local_items.is_array() {
            local_items.as_array().cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut local_by_id = JsMap::default();
        for item in &local_items {
            if !truthy(item) {
                continue;
            }
            let id = get(item, "id")?;
            if is_nullish(&id) {
                continue;
            }
            local_by_id.set(js_string(&to_string_units(&id)), item.clone());
        }
        let cloud_items = get(&cloud_state, def.state_key)?;
        let cloud_items = if cloud_items.is_array() {
            cloud_items.as_array().cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        for cloud_item in &cloud_items {
            if !truthy(cloud_item) {
                continue;
            }
            let id = get(cloud_item, "id")?;
            if is_nullish(&id) {
                continue;
            }
            let Some(local_item) = local_by_id.get(&js_string(&to_string_units(&id))).cloned()
            else {
                continue;
            };
            if !truthy(&local_item) {
                continue;
            }
            let cloud_ts = or_zero(to_number(&get(cloud_item, "_updatedAt")?));
            let local_ts = or_zero(to_number(&get(&local_item, "_updatedAt")?));
            if cloud_ts != local_ts {
                continue;
            }
            let fields = user_field_diff(&str_value(def.state_key), cloud_item, &local_item)?;
            if fields.is_empty() {
                continue;
            }
            total += 1.0;
            let seen = or_zero(to_number(
                &by_entity
                    .get(def.state_key)
                    .cloned()
                    .unwrap_or_else(undefined),
            ));
            js_set(&mut by_entity, def.state_key, js::number(seen + 1.0));
            for field in &fields {
                let bucket = format!("{}.{}", def.state_key, to_js_string(field));
                let count = or_zero(to_number(
                    &by_field.get(&bucket).cloned().unwrap_or_else(undefined),
                ));
                js_set(&mut by_field, &bucket, js::number(count + 1.0));
            }
            if (samples.len() as f64) < sample_limit {
                let mut detail = Vec::new();
                for field in &fields {
                    let name = to_js_string(field);
                    detail.push(obj(vec![
                        ("field", field.clone()),
                        (
                            "cloud",
                            js_string(&stable_stringify(&get(cloud_item, &name)?)?),
                        ),
                        (
                            "local",
                            js_string(&stable_stringify(&get(&local_item, &name)?)?),
                        ),
                    ]));
                }
                samples.push(obj(vec![
                    ("entity", str_value(def.state_key)),
                    ("id", js_string(&to_string_units(&id))),
                    ("updatedAt", js::number(cloud_ts)),
                    ("fields", Value::Array(detail)),
                ]));
            }
        }
    }
    Ok(obj(vec![
        ("total", js::number(total)),
        ("byEntity", Value::Object(by_entity)),
        ("byField", Value::Object(by_field)),
        ("samples", Value::Array(samples)),
    ]))
}

// ---------------------------------------------------------------- new URL(...).origin

/// `new URL(text).origin`, or `None` where the constructor throws.
///
/// Covers what the setting can hold: a special scheme (`http`, `https`, `ws`, `wss`, `ftp`) with
/// an ASCII domain or IPv4 host, and any other scheme, whose origin is opaque. IPv6 literals and
/// non-ASCII (IDN) hosts are not implemented; they report a failure instead of an origin.
fn url_origin(input: &[u16]) -> Option<String> {
    let mut stripped: Vec<u16> = input.to_vec();
    let lead = stripped
        .iter()
        .position(|&c| c > 0x20)
        .unwrap_or(stripped.len());
    stripped.drain(..lead);
    while stripped.last().is_some_and(|&c| c <= 0x20) {
        stripped.pop();
    }
    stripped.retain(|&c| c != 0x09 && c != 0x0a && c != 0x0d);
    let text = String::from_utf16_lossy(&stripped);

    let bytes = text.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let mut i = 1;
    while i < bytes.len()
        && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'+' | b'-' | b'.'))
    {
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b':' {
        return None;
    }
    let scheme = text[..i].to_ascii_lowercase();
    let rest = &text[i + 1..];

    // A blob URL takes the origin of the URL in its path, and is opaque when that does not parse.
    if scheme == "blob" {
        return Some(url_origin(&units(rest)).unwrap_or_else(|| "null".to_string()));
    }
    let default_port = match scheme.as_str() {
        "ftp" => 21_u32,
        "http" | "ws" => 80,
        "https" | "wss" => 443,
        // `file:` and every non-special scheme have an opaque origin.
        _ => return Some("null".to_string()),
    };

    let after = rest.trim_start_matches(['/', '\\']);
    let end = after.find(['/', '\\', '?', '#']).unwrap_or(after.len());
    let authority = &after[..end];
    let host_port = match authority.rfind('@') {
        Some(k) => &authority[k + 1..],
        None => authority,
    };
    if host_port.starts_with('[') {
        return None;
    }
    let (host_text, port_text) = match host_port.find(':') {
        Some(k) => (&host_port[..k], Some(&host_port[k + 1..])),
        None => (host_port, None),
    };
    let host = parse_host(host_text)?;
    let port = match port_text {
        None | Some("") => None,
        Some(p) => {
            if !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let n: u64 = p.parse().ok()?;
            if n > 65535 {
                return None;
            }
            Some(u32::try_from(n).ok()?)
        }
    };
    Some(match port.filter(|&p| p != default_port) {
        Some(p) => format!("{scheme}://{host}:{p}"),
        None => format!("{scheme}://{host}"),
    })
}

const FORBIDDEN_HOST: [char; 15] = [
    '\u{0}', '\u{9}', '\u{a}', '\u{d}', ' ', '#', '/', ':', '<', '>', '?', '@', '[', '\\', ']',
];

fn parse_host(host: &str) -> Option<String> {
    let decoded = percent_decode_ascii(host)?;
    if decoded.is_empty() {
        return None;
    }
    if decoded
        .chars()
        .any(|c| FORBIDDEN_HOST.contains(&c) || matches!(c, '^' | '|' | '%' | '\u{7f}'))
    {
        return None;
    }
    let lowered = decoded.to_ascii_lowercase();
    if ends_in_a_number(&lowered) {
        return parse_ipv4(&lowered);
    }
    Some(lowered)
}

fn percent_decode_ascii(s: &str) -> Option<String> {
    if !s.is_ascii() {
        // An IDN host would need UTS-46 and punycode; report a failure rather than guess.
        return None;
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = &s[i + 1..i + 3];
            if let Ok(b) = u8::from_str_radix(hex, 16) {
                if !b.is_ascii() {
                    return None;
                }
                out.push(char::from(b));
                i += 3;
                continue;
            }
        }
        out.push(char::from(bytes[i]));
        i += 1;
    }
    Some(out)
}

fn ends_in_a_number(host: &str) -> bool {
    let mut parts: Vec<&str> = host.split('.').collect();
    if parts.last() == Some(&"") && parts.len() > 1 {
        parts.pop();
    }
    let Some(last) = parts.last() else {
        return false;
    };
    if !last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    parse_ipv4_number(last).is_some()
}

fn parse_ipv4_number(part: &str) -> Option<u64> {
    let (digits, radix) = if let Some(rest) = part.strip_prefix("0x") {
        (rest, 16)
    } else if part.len() > 1 && part.starts_with('0') {
        (&part[1..], 8)
    } else {
        (part, 10)
    };
    if digits.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(digits, radix).ok()
}

fn parse_ipv4(host: &str) -> Option<String> {
    let mut parts: Vec<&str> = host.split('.').collect();
    if parts.last() == Some(&"") && parts.len() > 1 {
        parts.pop();
    }
    if parts.len() > 4 {
        return None;
    }
    let mut numbers = Vec::with_capacity(parts.len());
    for part in &parts {
        if part.is_empty() {
            return None;
        }
        numbers.push(parse_ipv4_number(part)?);
    }
    let last = *numbers.last()?;
    if numbers.iter().take(numbers.len() - 1).any(|&n| n > 255) {
        return None;
    }
    let span = 256_u64.checked_pow(u32::try_from(5 - numbers.len()).ok()?)?;
    if last >= span {
        return None;
    }
    let mut value = last;
    for (i, &n) in numbers.iter().take(numbers.len() - 1).enumerate() {
        value += n * 256_u64.pow(3 - u32::try_from(i).ok()?);
    }
    Some(format!(
        "{}.{}.{}.{}",
        (value >> 24) & 0xff,
        (value >> 16) & 0xff,
        (value >> 8) & 0xff,
        value & 0xff
    ))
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
