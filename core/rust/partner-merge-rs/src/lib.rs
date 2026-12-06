//! JS bindings for `partner-merge.js`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;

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

/// `mergePartnerOpeningBalance`.
#[napi(js_name = "mergePartnerOpeningBalance")]
pub fn merge_partner_opening_balance(
    st: String,
    source_id: String,
    target_id: String,
) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let source_id = crate::js::from_json(&source_id)?;
        let target_id = crate::js::from_json(&target_id)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::merge_partner_opening_balance(&mut st, source_id, target_id) {
                Ok(_) => (crate::js::undefined(), None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&st).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}

/// `mergePartnerRecordsInState`.
#[napi(js_name = "mergePartnerRecordsInState")]
pub fn merge_partner_records_in_state(
    st: String,
    source_id: String,
    target_id: String,
    options: String,
) -> napi::Result<String> {
    run(move || {
        let mut st = crate::js::from_json(&st)?;
        let source_id = crate::js::from_json(&source_id)?;
        let target_id = crate::js::from_json(&target_id)?;
        let options = crate::js::from_json(&options)?;
        let (ret, error): (serde_json::Value, Option<String>) =
            match port::merge_partner_records_in_state(&mut st, source_id, target_id, options) {
                Ok(out) => (serde_json::to_value(&out).map_err(|e| e.to_string())?, None),
                Err(e) => (crate::js::undefined(), Some(e)),
            };
        let mut after = serde_json::Map::new();
        after.insert(
            "0".to_string(),
            serde_json::to_value(&st).map_err(|e| e.to_string())?,
        );
        crate::js::to_json(
            &serde_json::json!({ "ret": ret, "after": after, "error": error, "stdout": String::new() }),
        )
    })
}
