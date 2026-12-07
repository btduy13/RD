//! Carries Electron's localStorage into Tauri's WebView2 profile, which starts empty. main.js writes the carried keys to
//! browser-storage.json beside rd_local.db; this plugin reads that file when the app is built, before the window exists,
//! and gives every page an initialization script that imports it with js/core/browser-storage-carry.js. The script runs
//! before any app script reads localStorage, imports once (a marker key) and never replaces a key Tauri already has.

use serde_json::Value;
use std::path::Path;
use tauri::{plugin::Plugin, AppHandle, Runtime};

const CARRY_JS: &str = include_str!("../../../js/core/browser-storage-carry.js");
const SNAPSHOT_FILE: &str = "browser-storage.json";

#[derive(Default)]
pub struct BrowserStorage {
    script: Option<String>,
}

/// The import script for the snapshot at `path`, or None when there is no readable JSON snapshot. The JSON is parsed and
/// written again, so the page receives a value and never the file's text as code.
fn import_script(path: &Path) -> Option<String> {
    let snapshot: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    Some(format!(
        "{CARRY_JS}\ntry {{ window.RdBrowserStorageCarry.importSnapshot(window.localStorage, {snapshot}); }} \
         catch (e) {{ console.error('[BrowserStorage] import failed', e); }}"
    ))
}

impl<R: Runtime> Plugin<R> for BrowserStorage {
    fn name(&self) -> &'static str {
        "browser-storage"
    }

    fn initialize(&mut self, app: &AppHandle<R>, _config: Value) -> Result<(), Box<dyn std::error::Error>> {
        if let Ok(db) = crate::db_path(app) {
            self.script = db.parent().and_then(|dir| import_script(&dir.join(SNAPSHOT_FILE)));
        }
        Ok(())
    }

    fn initialization_script(&self) -> Option<String> {
        self.script.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_embeds_the_snapshot_as_a_value() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SNAPSHOT_FILE);
        assert_eq!(import_script(&path), None);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(import_script(&path), None);
        std::fs::write(&path, r#"{ "version": 1, "exportedAt": "x", "keys": { "rd_user_prefs": "{\"theme\":\"dark\"}" } }"#)
            .unwrap();
        let script = import_script(&path).unwrap();
        assert!(script.starts_with(CARRY_JS));
        // serde_json keeps the file's key order: the core/rust unit crates turn on its preserve_order feature.
        assert!(script.contains(r#"importSnapshot(window.localStorage, {"version":1,"exportedAt":"x","keys":{"rd_user_prefs":"{\"theme\":\"dark\"}"}})"#));
    }
}
