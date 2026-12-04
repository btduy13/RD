//! main.js's window `close` handler (main.js:178-241). The window stays open while the page backs up a session with
//! unsaved changes, autosaves, and backs up anyway if the autosave failed; then it closes. A page that has not
//! finished after 20 s, the budget main.js gives it, is closed regardless, and a second close request closes at once.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{Manager, Runtime, Window, WindowEvent};

const CLOSE_BUDGET: Duration = Duration::from_secs(20);

/// main.js's three steps, run in the page as its `executeJavaScript` calls ran them. Backups go through
/// save_backup_on_exit, which names and rotates them as main.js `writeJsonBackup` and `cleanOldBackups` do.
const BEFORE_CLOSE: &str = r#"(async () => {
  const { invoke } = window.__TAURI__.core;
  const backup = async (jsonData) => (await invoke("save_backup_on_exit", { jsonData })).ok === true;
  let backupWritten = false;
  try {
    const wasDirty = typeof saveStateIsDirty !== "undefined" && !!saveStateIsDirty;
    const json = (typeof state !== "undefined" && state) ? (JSON.stringify(state) || "") : "";
    if (wasDirty && json.length > 10) backupWritten = await backup(json);
  } catch (err) {
    console.error("[AutoBackup] Lỗi ghi backup trước khi đóng:", err);
  }
  let saveFailed = false;
  try {
    await autoSaveBeforeClose();
  } catch (err) {
    saveFailed = true;
    console.error("[AutoSave] Lỗi trong quá trình lưu trước khi đóng:", err);
  }
  try {
    const json = saveFailed && !backupWritten ? (JSON.stringify(state) || "") : "";
    if (json.length > 10) await backup(json);
  } catch (err) {
    console.error("[AutoBackup] Lỗi ghi backup trước khi đóng:", err);
  }
})().finally(() => window.__TAURI__.core.invoke("close_window"));"#;

pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent, closing: &AtomicBool) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    // Only the app window holds the state; a print window closing (say at Windows shutdown) must not use up the flag.
    if window.label() != "main" {
        return;
    }
    if closing.swap(true, Ordering::SeqCst) {
        return;
    }
    api.prevent_close();
    let ran = window.get_webview_window(window.label()).map(|webview| webview.eval(BEFORE_CLOSE));
    if !matches!(ran, Some(Ok(()))) {
        let _ = window.destroy();
        return;
    }
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_BUDGET);
        let _ = window.destroy();
    });
}

/// The page has finished its steps.
#[tauri::command]
pub fn close_window<R: Runtime>(window: Window<R>) {
    let _ = window.destroy();
}
