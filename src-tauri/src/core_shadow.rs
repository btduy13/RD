//! Phase D1 shadow (rust/PLAN.md): the JS core stays authoritative. js/rust-shadow.js sends a sample of core calls
//! here, this runs the Rust port of the same export from core/rust/*-rs, and the page compares the two results and
//! logs every difference to userData/core_shadow.jsonl. Nothing here writes app state.

use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Runtime};

use crate::commands::files::user_data_dir;
use crate::core_shadow_table;

/// Serializes shadow calls: the pinned ports read the clock from RUST_ANYTHING_NOW_MS, which is process-wide.
static CLOCK: Mutex<()> = Mutex::new(());
/// Serializes log appends and rotation, so concurrent records never interleave.
static LOG: Mutex<()> = Mutex::new(());

const LOG_LIMIT: u64 = 5 * 1024 * 1024;

/// On in debug builds (`cargo tauri dev`), off in release unless RD_CORE_SHADOW is set.
#[tauri::command]
pub fn core_shadow_enabled() -> bool {
    cfg!(debug_assertions) || std::env::var_os("RD_CORE_SHADOW").is_some()
}

/// Runs the Rust port of `name` from `unit` on `args`, each the JSON text of a marker-format value (as index.cjs encodes
/// it), so the napi binding parses each argument once. `now` is the
/// page's Date.now() taken before its own call, so a port that reads the clock sees the same time.
#[tauri::command(async)]
pub fn core_shadow(unit: String, name: String, args: Vec<String>, now: f64) -> Value {
    let _clock = CLOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    std::env::set_var("RUST_ANYTHING_NOW_MS", format!("{}", now as i64));
    let started = Instant::now();
    let out = std::panic::catch_unwind(|| core_shadow_table::call(&unit, &name, &args));
    let micros = started.elapsed().as_micros() as u64;
    match out {
        Ok(Some(Ok(text))) => json!({ "ok": true, "text": text, "micros": micros }),
        Ok(Some(Err(error))) => json!({ "ok": false, "error": error, "micros": micros }),
        Ok(None) => json!({ "ok": false, "missing": true }),
        Err(_) => json!({ "ok": false, "error": "Rust panic", "micros": micros }),
    }
}

/// Appends one mismatch record to userData/core_shadow.jsonl, keeping one older generation.
#[tauri::command(async)]
pub fn core_shadow_log<R: Runtime>(app: AppHandle<R>, entry: Value) -> Value {
    let _log = LOG.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let written = user_data_dir(&app).and_then(|dir| {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let log = dir.join("core_shadow.jsonl");
        if fs::metadata(&log).is_ok_and(|m| m.len() > LOG_LIMIT) {
            let _ = fs::rename(&log, dir.join("core_shadow.jsonl.1"));
        }
        let line = json!({ "at": chrono::Utc::now().to_rfc3339(), "entry": entry });
        let mut file = fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        file.write_all(format!("{line}\n").as_bytes()).map_err(|e| e.to_string())
    });
    match written {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_a_port_and_reports_unknown_exports() {
        let r = core_shadow("tax-rules".into(), "getTaxRule".into(), vec![json!("vatStandardRate").to_string()], 0.0);
        assert_eq!(r["ok"], json!(true), "{r}");
        let missing = core_shadow("tax-rules".into(), "noSuchExport".into(), vec![], 0.0);
        assert_eq!(missing["missing"], json!(true));
    }

    #[test]
    fn passes_the_page_clock_to_pinned_ports() {
        let r = core_shadow("state-diff".into(), "touchEntityUpdatedAt".into(), vec![json!({ "id": "a" }).to_string()], 1_700_000_000_000.0);
        assert_eq!(r["ok"], json!(true), "{r}");
        let out: Value = serde_json::from_str(r["text"].as_str().unwrap()).unwrap();
        assert_eq!(out["after"]["0"]["_updatedAt"], json!(1_700_000_000_000_i64), "{out}");
    }
}
