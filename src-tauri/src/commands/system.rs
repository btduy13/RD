//! System commands: links, the boot session, and opening files or links with their default app.

#[path = "../../../rust/url-security-rs/src/port.rs"]
#[rustfmt::skip]
#[cfg_attr(not(test), expect(dead_code, reason = "the update URL checks wait for the updater (A6)"))]
mod url_security;

use serde_json::{json, Value};
use std::io::Write;
use std::time::{SystemTime, UNIX_EPOCH};

/// Opens a file, folder or link with its default app through ShellExecute, as Electron's `shell.openPath` and
/// `shell.openExternal` do. RD_OPEN_LOG (QC runs and tests only) appends the target to that file instead, so a check
/// never launches Excel, Explorer or a browser.
pub fn open(target: &str) -> Result<(), String> {
    if let Some(log) = std::env::var_os("RD_OPEN_LOG") {
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| e.to_string())?;
        return writeln!(file, "{target}").map_err(|e| e.to_string());
    }
    open::that_detached(target).map_err(|e| e.to_string())
}

/// main.js `open-external-url`: only http and https links without credentials, decided by the url-security port.
/// Async so that ShellExecute runs off the window's thread.
#[tauri::command(async)]
pub fn open_external_url(url: Option<Value>) -> Value {
    let url = url.unwrap_or_else(|| json!({ "$undefined": true }));
    // Open the link as the check parsed it, so quotes and spaces reach ShellExecute percent-encoded, as Electron
    // opens the GURL it parsed.
    let parsed = url.as_str().and_then(|link| url::Url::parse(link).ok());
    let opened = match (url_security::is_allowed_external_url(url.clone()), parsed) {
        (Ok(Value::Bool(true)), Some(link)) => open(link.as_str()),
        _ => Err("URL không hợp lệ hoặc giao thức không được phép.".into()),
    };
    match opened {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// main.js `bootSessionId`: the minute Windows booted, so a saved login lasts until the next restart of the machine
/// rather than the next start of the app.
#[tauri::command]
pub fn get_boot_session_id() -> String {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    (now_ms.saturating_sub(uptime_ms()) / 60_000).to_string()
}

#[cfg(windows)]
fn uptime_ms() -> u128 {
    // SAFETY: GetTickCount64 takes no arguments and only reads the system tick counter.
    u128::from(unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount64() })
}

/// Off Windows the session lasts as long as the process, as the page's own fallback would.
#[cfg(not(windows))]
fn uptime_ms() -> u128 {
    static START: std::sync::OnceLock<u128> = std::sync::OnceLock::new();
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
    now_ms - *START.get_or_init(|| now_ms)
}
