//! JS bindings for `sync-core.js`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;
pub mod utf16;

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

#[allow(dead_code)]
fn run<T>(f: impl FnOnce() -> Result<T, String>) -> napi::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

/// `cloudSyncClone`.
#[napi(js_name = "cloudSyncClone")]
pub fn cloud_sync_clone(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::cloud_sync_clone(value)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncStableStringify`.
#[napi(js_name = "cloudSyncStableStringify")]
pub fn cloud_sync_stable_stringify(value: String) -> napi::Result<String> {
    run(move || {
        let value = crate::js::from_json(&value)?;
        let out = port::cloud_sync_stable_stringify(value)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncEqual`.
#[napi(js_name = "cloudSyncEqual")]
pub fn cloud_sync_equal(a: String, b: String) -> napi::Result<String> {
    run(move || {
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::cloud_sync_equal(a, b)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncEntityContentKey`.
#[napi(js_name = "cloudSyncEntityContentKey")]
pub fn cloud_sync_entity_content_key(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::cloud_sync_entity_content_key(item)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncEntityContentEqual`.
#[napi(js_name = "cloudSyncEntityContentEqual")]
pub fn cloud_sync_entity_content_equal(a: String, b: String) -> napi::Result<String> {
    run(move || {
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::cloud_sync_entity_content_equal(a, b)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncEntityNeedsPush`.
#[napi(js_name = "cloudSyncEntityNeedsPush")]
pub fn cloud_sync_entity_needs_push(
    previous: String,
    current: String,
    state_key: String,
    converge_user_fields: String,
) -> napi::Result<String> {
    run(move || {
        let previous = crate::js::from_json(&previous)?;
        let current = crate::js::from_json(&current)?;
        let state_key = crate::js::from_json(&state_key)?;
        let converge_user_fields = crate::js::from_json(&converge_user_fields)?;
        let out =
            port::cloud_sync_entity_needs_push(previous, current, state_key, converge_user_fields)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncDefaultState`.
#[napi(js_name = "cloudSyncDefaultState")]
pub fn cloud_sync_default_state() -> napi::Result<String> {
    run(move || {
        let out = port::cloud_sync_default_state()?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncPrefixForEntity`.
#[napi(js_name = "cloudSyncPrefixForEntity")]
pub fn cloud_sync_prefix_for_entity(entity_type: String) -> napi::Result<String> {
    run(move || {
        let entity_type = crate::js::from_json(&entity_type)?;
        let out = port::cloud_sync_prefix_for_entity(entity_type)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncGetRowDef`.
#[napi(js_name = "cloudSyncGetRowDef")]
pub fn cloud_sync_get_row_def(row_id: String) -> napi::Result<String> {
    run(move || {
        let row_id = crate::js::from_json(&row_id)?;
        let out = port::cloud_sync_get_row_def(row_id)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncGetEntityIdFromRowId`.
#[napi(js_name = "cloudSyncGetEntityIdFromRowId")]
pub fn cloud_sync_get_entity_id_from_row_id(row_id: String, def: String) -> napi::Result<String> {
    run(move || {
        let row_id = crate::js::from_json(&row_id)?;
        let def = crate::js::from_json(&def)?;
        let out = port::cloud_sync_get_entity_id_from_row_id(row_id, def)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncNormalizeDeletedCloudKey`.
#[napi(js_name = "cloudSyncNormalizeDeletedCloudKey")]
pub fn cloud_sync_normalize_deleted_cloud_key(key: String) -> napi::Result<String> {
    run(move || {
        let key = crate::js::from_json(&key)?;
        let out = port::cloud_sync_normalize_deleted_cloud_key(key)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncSplitMetadata`.
#[napi(js_name = "cloudSyncSplitMetadata")]
pub fn cloud_sync_split_metadata(source_state: String) -> napi::Result<String> {
    run(move || {
        let source_state = crate::js::from_json(&source_state)?;
        let out = port::cloud_sync_split_metadata(source_state)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncMetadataForPush`.
#[napi(js_name = "cloudSyncMetadataForPush")]
pub fn cloud_sync_metadata_for_push(
    st: String,
    push_ts: String,
    session_id: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let push_ts = crate::js::from_json(&push_ts)?;
        let session_id = crate::js::from_json(&session_id)?;
        let out = port::cloud_sync_metadata_for_push(st, push_ts, session_id)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncTombstoneRow`.
#[napi(js_name = "cloudSyncTombstoneRow")]
pub fn cloud_sync_tombstone_row(
    row_id: String,
    push_ts: String,
    session_id: String,
    updated_at_iso: String,
) -> napi::Result<String> {
    run(move || {
        let row_id = crate::js::from_json(&row_id)?;
        let push_ts = crate::js::from_json(&push_ts)?;
        let session_id = crate::js::from_json(&session_id)?;
        let updated_at_iso = crate::js::from_json(&updated_at_iso)?;
        let out = port::cloud_sync_tombstone_row(row_id, push_ts, session_id, updated_at_iso)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncSignalRow`.
#[napi(js_name = "cloudSyncSignalRow")]
pub fn cloud_sync_signal_row(
    push_ts: String,
    session_id: String,
    updated_at_iso: String,
) -> napi::Result<String> {
    run(move || {
        let push_ts = crate::js::from_json(&push_ts)?;
        let session_id = crate::js::from_json(&session_id)?;
        let updated_at_iso = crate::js::from_json(&updated_at_iso)?;
        let out = port::cloud_sync_signal_row(push_ts, session_id, updated_at_iso)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncRowsWatermark`.
#[napi(js_name = "cloudSyncRowsWatermark")]
pub fn cloud_sync_rows_watermark(
    rows: String,
    metadata_row: String,
    versioning: String,
) -> napi::Result<String> {
    run(move || {
        let rows = crate::js::from_json(&rows)?;
        let metadata_row = crate::js::from_json(&metadata_row)?;
        let versioning = crate::js::from_json(&versioning)?;
        let out = port::cloud_sync_rows_watermark(rows, metadata_row, versioning)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncDatasetIdentityFor`.
#[napi(js_name = "cloudSyncDatasetIdentityFor")]
pub fn cloud_sync_dataset_identity_for(
    project_url_setting: String,
    workspace_id: String,
) -> napi::Result<String> {
    run(move || {
        let project_url_setting = crate::js::from_json(&project_url_setting)?;
        let workspace_id = crate::js::from_json(&workspace_id)?;
        let out = port::cloud_sync_dataset_identity_for(project_url_setting, workspace_id)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncMetaComparable`.
#[napi(js_name = "cloudSyncMetaComparable")]
pub fn cloud_sync_meta_comparable(meta: String) -> napi::Result<String> {
    run(move || {
        let meta = crate::js::from_json(&meta)?;
        let out = port::cloud_sync_meta_comparable(meta)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncMergeKeyed3Way`.
#[napi(js_name = "cloudSyncMergeKeyed3Way")]
pub fn cloud_sync_merge_keyed3_way(
    local: String,
    cloud: String,
    base: String,
    cloud_wins: String,
) -> napi::Result<String> {
    run(move || {
        let local = crate::js::from_json(&local)?;
        let cloud = crate::js::from_json(&cloud)?;
        let base = crate::js::from_json(&base)?;
        let cloud_wins = crate::js::from_json(&cloud_wins)?;
        let out = port::cloud_sync_merge_keyed3_way(local, cloud, base, cloud_wins)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncValidVoucherOrigin`.
#[napi(js_name = "cloudSyncValidVoucherOrigin")]
pub fn cloud_sync_valid_voucher_origin(item: String) -> napi::Result<String> {
    run(move || {
        let item = crate::js::from_json(&item)?;
        let out = port::cloud_sync_valid_voucher_origin(item)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncHashContent`.
#[napi(js_name = "cloudSyncHashContent")]
pub fn cloud_sync_hash_content(text: String) -> napi::Result<String> {
    run(move || {
        let text = crate::js::from_json(&text)?;
        let out = port::cloud_sync_hash_content(text)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncMetadataDiffers`.
#[napi(js_name = "cloudSyncMetadataDiffers")]
pub fn cloud_sync_metadata_differs(local_meta: String, cloud_meta: String) -> napi::Result<String> {
    run(move || {
        let local_meta = crate::js::from_json(&local_meta)?;
        let cloud_meta = crate::js::from_json(&cloud_meta)?;
        let out = port::cloud_sync_metadata_differs(local_meta, cloud_meta)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncIsUserOwnedField`.
#[napi(js_name = "cloudSyncIsUserOwnedField")]
pub fn cloud_sync_is_user_owned_field(state_key: String, field: String) -> napi::Result<String> {
    run(move || {
        let state_key = crate::js::from_json(&state_key)?;
        let field = crate::js::from_json(&field)?;
        let out = port::cloud_sync_is_user_owned_field(state_key, field)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncLineWithoutDerived`.
#[napi(js_name = "cloudSyncLineWithoutDerived")]
pub fn cloud_sync_line_without_derived(
    line: String,
    derived_columns: String,
) -> napi::Result<String> {
    run(move || {
        let line = crate::js::from_json(&line)?;
        let derived_columns = crate::js::from_json(&derived_columns)?;
        let out = port::cloud_sync_line_without_derived(line, derived_columns)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncUserFieldDiff`.
#[napi(js_name = "cloudSyncUserFieldDiff")]
pub fn cloud_sync_user_field_diff(state_key: String, a: String, b: String) -> napi::Result<String> {
    run(move || {
        let state_key = crate::js::from_json(&state_key)?;
        let a = crate::js::from_json(&a)?;
        let b = crate::js::from_json(&b)?;
        let out = port::cloud_sync_user_field_diff(state_key, a, b)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncNormalizeAliasValue`.
#[napi(js_name = "cloudSyncNormalizeAliasValue")]
pub fn cloud_sync_normalize_alias_value(
    state_key: String,
    field: String,
    value: String,
    row: String,
) -> napi::Result<String> {
    run(move || {
        let state_key = crate::js::from_json(&state_key)?;
        let field = crate::js::from_json(&field)?;
        let value = crate::js::from_json(&value)?;
        let row = crate::js::from_json(&row)?;
        let out = port::cloud_sync_normalize_alias_value(state_key, field, value, row)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncBuildStateFromRows`.
#[napi(js_name = "cloudSyncBuildStateFromRows")]
pub fn cloud_sync_build_state_from_rows(
    rows: String,
    options: String,
    versioning: String,
) -> napi::Result<String> {
    run(move || {
        let rows = crate::js::from_json(&rows)?;
        let options = crate::js::from_json(&options)?;
        let versioning = crate::js::from_json(&versioning)?;
        let out = port::cloud_sync_build_state_from_rows(rows, options, versioning)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncMergeMetadata`.
#[napi(js_name = "cloudSyncMergeMetadata")]
pub fn cloud_sync_merge_metadata(
    local_state: String,
    cloud_state: String,
    baseline_state: String,
    original_state_last_modified: String,
) -> napi::Result<String> {
    run(move || {
        let local_state = crate::js::from_json(&local_state)?;
        let cloud_state = crate::js::from_json(&cloud_state)?;
        let baseline_state = crate::js::from_json(&baseline_state)?;
        let original_state_last_modified = crate::js::from_json(&original_state_last_modified)?;
        let out = port::cloud_sync_merge_metadata(
            local_state,
            cloud_state,
            baseline_state,
            original_state_last_modified,
        )?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncLocalItemMayOutrankTombstone`.
#[napi(js_name = "cloudSyncLocalItemMayOutrankTombstone")]
pub fn cloud_sync_local_item_may_outrank_tombstone(
    def: String,
    row_id: String,
    entity_id: String,
    local_item: String,
    baseline_state: String,
    pending: String,
) -> napi::Result<String> {
    run(move || {
        let def = crate::js::from_json(&def)?;
        let row_id = crate::js::from_json(&row_id)?;
        let entity_id = crate::js::from_json(&entity_id)?;
        let local_item = crate::js::from_json(&local_item)?;
        let baseline_state = crate::js::from_json(&baseline_state)?;
        let pending = crate::js::from_json(&pending)?;
        let out = port::cloud_sync_local_item_may_outrank_tombstone(
            def,
            row_id,
            entity_id,
            local_item,
            baseline_state,
            pending,
        )?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncSnapshotAfterPush`.
#[napi(js_name = "cloudSyncSnapshotAfterPush")]
pub fn cloud_sync_snapshot_after_push(
    baseline: String,
    pushed_entity_rows: String,
    push_ts: String,
    pushed_metadata: String,
) -> napi::Result<String> {
    run(move || {
        let baseline = crate::js::from_json(&baseline)?;
        let pushed_entity_rows = crate::js::from_json(&pushed_entity_rows)?;
        let push_ts = crate::js::from_json(&push_ts)?;
        let pushed_metadata = crate::js::from_json(&pushed_metadata)?;
        let out = port::cloud_sync_snapshot_after_push(
            baseline,
            pushed_entity_rows,
            push_ts,
            pushed_metadata,
        )?;
        crate::js::to_json(&out)
    })
}

/// `rescueCandidateKeys`.
#[napi(js_name = "rescueCandidateKeys")]
pub fn rescue_candidate_keys(
    st: String,
    baseline: String,
    converge_user_fields: String,
) -> napi::Result<String> {
    run(move || {
        let st = crate::js::from_json(&st)?;
        let baseline = crate::js::from_json(&baseline)?;
        let converge_user_fields = crate::js::from_json(&converge_user_fields)?;
        let out = port::rescue_candidate_keys(st, baseline, converge_user_fields)?;
        crate::js::to_json(&out)
    })
}

/// `pushPayloadFromDelta`.
#[napi(js_name = "pushPayloadFromDelta")]
pub fn push_payload_from_delta(
    delta: String,
    push_ts: String,
    st: String,
    session_id: String,
    now_iso: String,
) -> napi::Result<String> {
    run(move || {
        let delta = crate::js::from_json(&delta)?;
        let push_ts = crate::js::from_json(&push_ts)?;
        let st = crate::js::from_json(&st)?;
        let session_id = crate::js::from_json(&session_id)?;
        let now_iso = crate::js::from_json(&now_iso)?;
        let out = port::push_payload_from_delta(delta, push_ts, st, session_id, now_iso)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncBuildTransactionBatches`.
#[napi(js_name = "cloudSyncBuildTransactionBatches")]
pub fn cloud_sync_build_transaction_batches(rows: String) -> napi::Result<String> {
    run(move || {
        let rows = crate::js::from_json(&rows)?;
        let out = port::cloud_sync_build_transaction_batches(rows)?;
        crate::js::to_json(&out)
    })
}

/// `cloudSyncFindEqualStampDivergence`.
#[napi(js_name = "cloudSyncFindEqualStampDivergence")]
pub fn cloud_sync_find_equal_stamp_divergence(
    cloud_state: String,
    local_state: String,
    options: String,
) -> napi::Result<String> {
    run(move || {
        let cloud_state = crate::js::from_json(&cloud_state)?;
        let local_state = crate::js::from_json(&local_state)?;
        let options = crate::js::from_json(&options)?;
        let out = port::cloud_sync_find_equal_stamp_divergence(cloud_state, local_state, options)?;
        crate::js::to_json(&out)
    })
}

// ---- the binary wire ------------------------------------------------------------------------

type WireBuffers = (
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint32Array,
);

thread_local! {
    static WIRE: std::cell::RefCell<Option<WireBuffers>> = const { std::cell::RefCell::new(None) };
    static PENDING: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    static SCRATCH: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Registers the argument, result and argument-length buffers `index.cjs` uses.
#[napi(js_name = "rustAnythingWireInit")]
pub fn rust_anything_wire_init(
    input: napi::bindgen_prelude::Uint8Array,
    output: napi::bindgen_prelude::Uint8Array,
    len: napi::bindgen_prelude::Uint32Array,
) {
    WIRE.with(|w| *w.borrow_mut() = Some((input, output, len)));
}

/// Copies a result that did not fit into the (now larger) result buffer.
#[napi(js_name = "rustAnythingWireFlush")]
pub fn rust_anything_wire_flush() -> f64 {
    let bytes = PENDING.with(|p| std::mem::take(&mut *p.borrow_mut()));
    WIRE.with(|w| {
        let mut w = w.borrow_mut();
        let Some((_, output, _)) = w.as_mut() else {
            return -1.0;
        };
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = bytes.len().min(out.len());
        out[..n].copy_from_slice(&bytes[..n]);
        n as f64
    })
}

/// Reads the argument bytes (`wLen[0]` of them), runs `f`, and writes its result; a negative
/// return is the size of a result that did not fit, kept for `rustAnythingWireFlush`.
fn wire_io(
    f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>,
) -> napi::Result<f64> {
    WIRE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some((input, output, len)) = guard.as_mut() else {
            return Err(napi::Error::from_reason(
                "rust-anything: the wire buffers are not registered",
            ));
        };
        let len = (len.first().copied().unwrap_or(0) as usize).min(input.len());
        let mut w = wire::Writer(SCRATCH.with(|s| std::mem::take(&mut *s.borrow_mut())));
        w.0.clear();
        let result = run(|| f(&mut wire::Reader::new(&input[..len]), &mut w));
        let keep = |w: wire::Writer| SCRATCH.with(|s| *s.borrow_mut() = w.0);
        match result {
            // A result of another shape than the TS type: JS runs the call through JSON.
            Err(e) if e.reason.starts_with(wire::MISMATCH) => {
                keep(w);
                return Ok(f64::NAN);
            }
            Err(e) => {
                keep(w);
                let mut m = wire::Writer::default();
                m.string16(&e.reason);
                // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
                let out = unsafe { output.as_mut() };
                if m.0.len() > out.len() {
                    return Err(e);
                }
                out[..m.0.len()].copy_from_slice(&m.0);
                return Ok(f64::INFINITY);
            }
            Ok(()) => {}
        }
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = w.0.len();
        if n > out.len() {
            PENDING.with(|p| *p.borrow_mut() = w.0);
            return Ok(-(n as f64));
        }
        out[..n].copy_from_slice(&w.0);
        keep(w);
        Ok(n as f64)
    })
}

static S_CLOUD_SYNC_CLONE_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_CLONE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncClone` over the binary wire.
#[napi(js_name = "cloudSyncCloneWire")]
pub fn cloud_sync_clone_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_CLONE_0)?;
        let out = &port::cloud_sync_clone(value)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_CLONE_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_STABLE_STRINGIFY_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_STABLE_STRINGIFY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncStableStringify` over the binary wire.
#[napi(js_name = "cloudSyncStableStringifyWire")]
pub fn cloud_sync_stable_stringify_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let value: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_STABLE_STRINGIFY_0)?;
        let out = &port::cloud_sync_stable_stringify(value)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_STABLE_STRINGIFY_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_EQUAL_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_EQUAL_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_EQUAL_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncEqual` over the binary wire.
#[napi(js_name = "cloudSyncEqualWire")]
pub fn cloud_sync_equal_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let a: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_EQUAL_0)?;
        let b: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_EQUAL_1)?;
        let out = &port::cloud_sync_equal(a, b)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_EQUAL_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_ENTITY_CONTENT_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_CONTENT_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncEntityContentKey` over the binary wire.
#[napi(js_name = "cloudSyncEntityContentKeyWire")]
pub fn cloud_sync_entity_content_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_CONTENT_KEY_0)?;
        let out = &port::cloud_sync_entity_content_key(item)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_ENTITY_CONTENT_KEY_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncEntityContentEqual` over the binary wire.
#[napi(js_name = "cloudSyncEntityContentEqualWire")]
pub fn cloud_sync_entity_content_equal_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let a: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_0)?;
        let b: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_1)?;
        let out = &port::cloud_sync_entity_content_equal(a, b)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_ENTITY_CONTENT_EQUAL_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncEntityNeedsPush` over the binary wire.
#[napi(js_name = "cloudSyncEntityNeedsPushWire")]
pub fn cloud_sync_entity_needs_push_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let previous: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_0)?;
        let current: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_1)?;
        let state_key: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_2)?;
        let converge_user_fields: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_3)?;
        let out = &port::cloud_sync_entity_needs_push(
            previous,
            current,
            state_key,
            converge_user_fields,
        )?;
        wire::write_value(w, out, &S_CLOUD_SYNC_ENTITY_NEEDS_PUSH_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_DEFAULT_STATE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncDefaultState` over the binary wire.
#[napi(js_name = "cloudSyncDefaultStateWire")]
pub fn cloud_sync_default_state_wire() -> napi::Result<f64> {
    wire_io(|_r, w| {
        let out = &port::cloud_sync_default_state()?;
        wire::write_value(w, out, &S_CLOUD_SYNC_DEFAULT_STATE_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_PREFIX_FOR_ENTITY_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_PREFIX_FOR_ENTITY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncPrefixForEntity` over the binary wire.
#[napi(js_name = "cloudSyncPrefixForEntityWire")]
pub fn cloud_sync_prefix_for_entity_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let entity_type: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_PREFIX_FOR_ENTITY_0)?;
        let out = &port::cloud_sync_prefix_for_entity(entity_type)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_PREFIX_FOR_ENTITY_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_GET_ROW_DEF_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_GET_ROW_DEF_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncGetRowDef` over the binary wire.
#[napi(js_name = "cloudSyncGetRowDefWire")]
pub fn cloud_sync_get_row_def_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let row_id: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_GET_ROW_DEF_0)?;
        let out = &port::cloud_sync_get_row_def(row_id)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_GET_ROW_DEF_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncGetEntityIdFromRowId` over the binary wire.
#[napi(js_name = "cloudSyncGetEntityIdFromRowIdWire")]
pub fn cloud_sync_get_entity_id_from_row_id_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let row_id: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_0)?;
        let def: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_1)?;
        let out = &port::cloud_sync_get_entity_id_from_row_id(row_id, def)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_GET_ENTITY_ID_FROM_ROW_ID_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_NORMALIZE_DELETED_CLOUD_KEY_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_NORMALIZE_DELETED_CLOUD_KEY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncNormalizeDeletedCloudKey` over the binary wire.
#[napi(js_name = "cloudSyncNormalizeDeletedCloudKeyWire")]
pub fn cloud_sync_normalize_deleted_cloud_key_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let key: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_NORMALIZE_DELETED_CLOUD_KEY_0)?;
        let out = &port::cloud_sync_normalize_deleted_cloud_key(key)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_NORMALIZE_DELETED_CLOUD_KEY_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_SPLIT_METADATA_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SPLIT_METADATA_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncSplitMetadata` over the binary wire.
#[napi(js_name = "cloudSyncSplitMetadataWire")]
pub fn cloud_sync_split_metadata_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let source_state: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SPLIT_METADATA_0)?;
        let out = &port::cloud_sync_split_metadata(source_state)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_SPLIT_METADATA_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_METADATA_FOR_PUSH_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_METADATA_FOR_PUSH_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_METADATA_FOR_PUSH_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_METADATA_FOR_PUSH_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncMetadataForPush` over the binary wire.
#[napi(js_name = "cloudSyncMetadataForPushWire")]
pub fn cloud_sync_metadata_for_push_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_METADATA_FOR_PUSH_0)?;
        let push_ts: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_METADATA_FOR_PUSH_1)?;
        let session_id: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_METADATA_FOR_PUSH_2)?;
        let out = &port::cloud_sync_metadata_for_push(st, push_ts, session_id)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_METADATA_FOR_PUSH_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_TOMBSTONE_ROW_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_TOMBSTONE_ROW_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_TOMBSTONE_ROW_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_TOMBSTONE_ROW_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_TOMBSTONE_ROW_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncTombstoneRow` over the binary wire.
#[napi(js_name = "cloudSyncTombstoneRowWire")]
pub fn cloud_sync_tombstone_row_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let row_id: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_TOMBSTONE_ROW_0)?;
        let push_ts: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_TOMBSTONE_ROW_1)?;
        let session_id: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_TOMBSTONE_ROW_2)?;
        let updated_at_iso: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_TOMBSTONE_ROW_3)?;
        let out = &port::cloud_sync_tombstone_row(row_id, push_ts, session_id, updated_at_iso)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_TOMBSTONE_ROW_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_SIGNAL_ROW_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SIGNAL_ROW_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SIGNAL_ROW_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SIGNAL_ROW_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncSignalRow` over the binary wire.
#[napi(js_name = "cloudSyncSignalRowWire")]
pub fn cloud_sync_signal_row_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let push_ts: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SIGNAL_ROW_0)?;
        let session_id: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SIGNAL_ROW_1)?;
        let updated_at_iso: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SIGNAL_ROW_2)?;
        let out = &port::cloud_sync_signal_row(push_ts, session_id, updated_at_iso)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_SIGNAL_ROW_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_ROWS_WATERMARK_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ROWS_WATERMARK_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ROWS_WATERMARK_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_ROWS_WATERMARK_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncRowsWatermark` over the binary wire.
#[napi(js_name = "cloudSyncRowsWatermarkWire")]
pub fn cloud_sync_rows_watermark_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let rows: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ROWS_WATERMARK_0)?;
        let metadata_row: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ROWS_WATERMARK_1)?;
        let versioning: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_ROWS_WATERMARK_2)?;
        let out = &port::cloud_sync_rows_watermark(rows, metadata_row, versioning)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_ROWS_WATERMARK_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_DATASET_IDENTITY_FOR_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_DATASET_IDENTITY_FOR_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_DATASET_IDENTITY_FOR_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncDatasetIdentityFor` over the binary wire.
#[napi(js_name = "cloudSyncDatasetIdentityForWire")]
pub fn cloud_sync_dataset_identity_for_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let project_url_setting: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_DATASET_IDENTITY_FOR_0)?;
        let workspace_id: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_DATASET_IDENTITY_FOR_1)?;
        let out = &port::cloud_sync_dataset_identity_for(project_url_setting, workspace_id)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_DATASET_IDENTITY_FOR_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_META_COMPARABLE_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_META_COMPARABLE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncMetaComparable` over the binary wire.
#[napi(js_name = "cloudSyncMetaComparableWire")]
pub fn cloud_sync_meta_comparable_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let meta: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_META_COMPARABLE_0)?;
        let out = &port::cloud_sync_meta_comparable(meta)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_META_COMPARABLE_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_MERGE_KEYED3_WAY_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_KEYED3_WAY_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_KEYED3_WAY_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_KEYED3_WAY_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_KEYED3_WAY_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncMergeKeyed3Way` over the binary wire.
#[napi(js_name = "cloudSyncMergeKeyed3WayWire")]
pub fn cloud_sync_merge_keyed3_way_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let local: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_KEYED3_WAY_0)?;
        let cloud: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_KEYED3_WAY_1)?;
        let base: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_KEYED3_WAY_2)?;
        let cloud_wins: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_KEYED3_WAY_3)?;
        let out = &port::cloud_sync_merge_keyed3_way(local, cloud, base, cloud_wins)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_MERGE_KEYED3_WAY_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_VALID_VOUCHER_ORIGIN_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_VALID_VOUCHER_ORIGIN_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncValidVoucherOrigin` over the binary wire.
#[napi(js_name = "cloudSyncValidVoucherOriginWire")]
pub fn cloud_sync_valid_voucher_origin_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let item: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_VALID_VOUCHER_ORIGIN_0)?;
        let out = &port::cloud_sync_valid_voucher_origin(item)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_VALID_VOUCHER_ORIGIN_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_HASH_CONTENT_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_HASH_CONTENT_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncHashContent` over the binary wire.
#[napi(js_name = "cloudSyncHashContentWire")]
pub fn cloud_sync_hash_content_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let text: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_HASH_CONTENT_0)?;
        let out = &port::cloud_sync_hash_content(text)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_HASH_CONTENT_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_METADATA_DIFFERS_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_METADATA_DIFFERS_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_METADATA_DIFFERS_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncMetadataDiffers` over the binary wire.
#[napi(js_name = "cloudSyncMetadataDiffersWire")]
pub fn cloud_sync_metadata_differs_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let local_meta: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_METADATA_DIFFERS_0)?;
        let cloud_meta: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_METADATA_DIFFERS_1)?;
        let out = &port::cloud_sync_metadata_differs(local_meta, cloud_meta)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_METADATA_DIFFERS_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_IS_USER_OWNED_FIELD_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_IS_USER_OWNED_FIELD_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_IS_USER_OWNED_FIELD_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncIsUserOwnedField` over the binary wire.
#[napi(js_name = "cloudSyncIsUserOwnedFieldWire")]
pub fn cloud_sync_is_user_owned_field_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let state_key: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_IS_USER_OWNED_FIELD_0)?;
        let field: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_IS_USER_OWNED_FIELD_1)?;
        let out = &port::cloud_sync_is_user_owned_field(state_key, field)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_IS_USER_OWNED_FIELD_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncLineWithoutDerived` over the binary wire.
#[napi(js_name = "cloudSyncLineWithoutDerivedWire")]
pub fn cloud_sync_line_without_derived_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let line: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_0)?;
        let derived_columns: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_1)?;
        let out = &port::cloud_sync_line_without_derived(line, derived_columns)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_LINE_WITHOUT_DERIVED_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_USER_FIELD_DIFF_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_USER_FIELD_DIFF_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_USER_FIELD_DIFF_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_USER_FIELD_DIFF_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncUserFieldDiff` over the binary wire.
#[napi(js_name = "cloudSyncUserFieldDiffWire")]
pub fn cloud_sync_user_field_diff_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let state_key: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_USER_FIELD_DIFF_0)?;
        let a: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_USER_FIELD_DIFF_1)?;
        let b: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_USER_FIELD_DIFF_2)?;
        let out = &port::cloud_sync_user_field_diff(state_key, a, b)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_USER_FIELD_DIFF_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncNormalizeAliasValue` over the binary wire.
#[napi(js_name = "cloudSyncNormalizeAliasValueWire")]
pub fn cloud_sync_normalize_alias_value_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let state_key: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_0)?;
        let field: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_1)?;
        let value: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_2)?;
        let row: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_3)?;
        let out = &port::cloud_sync_normalize_alias_value(state_key, field, value, row)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_NORMALIZE_ALIAS_VALUE_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncBuildStateFromRows` over the binary wire.
#[napi(js_name = "cloudSyncBuildStateFromRowsWire")]
pub fn cloud_sync_build_state_from_rows_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let rows: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_0)?;
        let options: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_1)?;
        let versioning: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_2)?;
        let out = &port::cloud_sync_build_state_from_rows(rows, options, versioning)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_BUILD_STATE_FROM_ROWS_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_MERGE_METADATA_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_METADATA_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_METADATA_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_METADATA_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_MERGE_METADATA_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncMergeMetadata` over the binary wire.
#[napi(js_name = "cloudSyncMergeMetadataWire")]
pub fn cloud_sync_merge_metadata_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let local_state: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_METADATA_0)?;
        let cloud_state: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_MERGE_METADATA_1)?;
        let baseline_state: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_MERGE_METADATA_2)?;
        let original_state_last_modified: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_MERGE_METADATA_3)?;
        let out = &port::cloud_sync_merge_metadata(
            local_state,
            cloud_state,
            baseline_state,
            original_state_last_modified,
        )?;
        wire::write_value(w, out, &S_CLOUD_SYNC_MERGE_METADATA_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_4: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_5: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncLocalItemMayOutrankTombstone` over the binary wire.
#[napi(js_name = "cloudSyncLocalItemMayOutrankTombstoneWire")]
pub fn cloud_sync_local_item_may_outrank_tombstone_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let def: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_0)?;
        let row_id: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_1)?;
        let entity_id: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_2)?;
        let local_item: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_3)?;
        let baseline_state: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_4)?;
        let pending: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_5)?;
        let out = &port::cloud_sync_local_item_may_outrank_tombstone(
            def,
            row_id,
            entity_id,
            local_item,
            baseline_state,
            pending,
        )?;
        wire::write_value(w, out, &S_CLOUD_SYNC_LOCAL_ITEM_MAY_OUTRANK_TOMBSTONE_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_3: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncSnapshotAfterPush` over the binary wire.
#[napi(js_name = "cloudSyncSnapshotAfterPushWire")]
pub fn cloud_sync_snapshot_after_push_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let baseline: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_0)?;
        let pushed_entity_rows: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_1)?;
        let push_ts: serde_json::Value = wire::read_value(r, &S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_2)?;
        let pushed_metadata: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_3)?;
        let out = &port::cloud_sync_snapshot_after_push(
            baseline,
            pushed_entity_rows,
            push_ts,
            pushed_metadata,
        )?;
        wire::write_value(w, out, &S_CLOUD_SYNC_SNAPSHOT_AFTER_PUSH_OUT)?;
        Ok(())
    })
}

static S_RESCUE_CANDIDATE_KEYS_0: wire::Schema = wire::Schema::Dyn;
static S_RESCUE_CANDIDATE_KEYS_1: wire::Schema = wire::Schema::Dyn;
static S_RESCUE_CANDIDATE_KEYS_2: wire::Schema = wire::Schema::Dyn;
static S_RESCUE_CANDIDATE_KEYS_OUT: wire::Schema = wire::Schema::Dyn;

/// `rescueCandidateKeys` over the binary wire.
#[napi(js_name = "rescueCandidateKeysWire")]
pub fn rescue_candidate_keys_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let st: serde_json::Value = wire::read_value(r, &S_RESCUE_CANDIDATE_KEYS_0)?;
        let baseline: serde_json::Value = wire::read_value(r, &S_RESCUE_CANDIDATE_KEYS_1)?;
        let converge_user_fields: serde_json::Value =
            wire::read_value(r, &S_RESCUE_CANDIDATE_KEYS_2)?;
        let out = &port::rescue_candidate_keys(st, baseline, converge_user_fields)?;
        wire::write_value(w, out, &S_RESCUE_CANDIDATE_KEYS_OUT)?;
        Ok(())
    })
}

static S_PUSH_PAYLOAD_FROM_DELTA_0: wire::Schema = wire::Schema::Dyn;
static S_PUSH_PAYLOAD_FROM_DELTA_1: wire::Schema = wire::Schema::Dyn;
static S_PUSH_PAYLOAD_FROM_DELTA_2: wire::Schema = wire::Schema::Dyn;
static S_PUSH_PAYLOAD_FROM_DELTA_3: wire::Schema = wire::Schema::Dyn;
static S_PUSH_PAYLOAD_FROM_DELTA_4: wire::Schema = wire::Schema::Dyn;
static S_PUSH_PAYLOAD_FROM_DELTA_OUT: wire::Schema = wire::Schema::Dyn;

/// `pushPayloadFromDelta` over the binary wire.
#[napi(js_name = "pushPayloadFromDeltaWire")]
pub fn push_payload_from_delta_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let delta: serde_json::Value = wire::read_value(r, &S_PUSH_PAYLOAD_FROM_DELTA_0)?;
        let push_ts: serde_json::Value = wire::read_value(r, &S_PUSH_PAYLOAD_FROM_DELTA_1)?;
        let st: serde_json::Value = wire::read_value(r, &S_PUSH_PAYLOAD_FROM_DELTA_2)?;
        let session_id: serde_json::Value = wire::read_value(r, &S_PUSH_PAYLOAD_FROM_DELTA_3)?;
        let now_iso: serde_json::Value = wire::read_value(r, &S_PUSH_PAYLOAD_FROM_DELTA_4)?;
        let out = &port::push_payload_from_delta(delta, push_ts, st, session_id, now_iso)?;
        wire::write_value(w, out, &S_PUSH_PAYLOAD_FROM_DELTA_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_BUILD_TRANSACTION_BATCHES_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_BUILD_TRANSACTION_BATCHES_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncBuildTransactionBatches` over the binary wire.
#[napi(js_name = "cloudSyncBuildTransactionBatchesWire")]
pub fn cloud_sync_build_transaction_batches_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let rows: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_BUILD_TRANSACTION_BATCHES_0)?;
        let out = &port::cloud_sync_build_transaction_batches(rows)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_BUILD_TRANSACTION_BATCHES_OUT)?;
        Ok(())
    })
}

static S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_0: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_1: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_2: wire::Schema = wire::Schema::Dyn;
static S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_OUT: wire::Schema = wire::Schema::Dyn;

/// `cloudSyncFindEqualStampDivergence` over the binary wire.
#[napi(js_name = "cloudSyncFindEqualStampDivergenceWire")]
pub fn cloud_sync_find_equal_stamp_divergence_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let cloud_state: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_0)?;
        let local_state: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_1)?;
        let options: serde_json::Value =
            wire::read_value(r, &S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_2)?;
        let out = &port::cloud_sync_find_equal_stamp_divergence(cloud_state, local_state, options)?;
        wire::write_value(w, out, &S_CLOUD_SYNC_FIND_EQUAL_STAMP_DIVERGENCE_OUT)?;
        Ok(())
    })
}
