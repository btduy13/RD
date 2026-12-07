//! File commands: Excel templates and exports, backups and the sync log. Each answers like its main.js
//! ipcMain handler, `{ ok: true, ... }` or `{ ok: false, error }`, with the same paths and messages. They run as
//! `command(async)` on Tauri's async runtime: a plain command runs on the window's thread and freezes it.

#[path = "../../../rust/backup-store-rs/src/port.rs"]
#[rustfmt::skip]
#[cfg_attr(not(test), expect(dead_code, reason = "the restore path (readLatestValidJsonBackup) has no Tauri caller yet"))]
mod backup_store;

use super::system::open;
use base64::Engine;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager, Runtime};

const MAX_BACKUP_FILES: usize = 30;

fn failed(error: impl Into<String>) -> Value {
    json!({ "ok": false, "error": error.into() })
}

fn undefined() -> Value {
    json!({ "$undefined": true })
}

/// Electron's `app.getPath('userData')`: %APPDATA%\rd-accounting in a release build, where lib.rs `db_path` keeps
/// the store, and the app's own folder in a debug build. RD_DATA_DIR overrides it for QC runs and tests.
pub(crate) fn user_data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("RD_DATA_DIR") {
        return Ok(dir.into());
    }
    let dir = if cfg!(debug_assertions) {
        app.path().app_data_dir()
    } else {
        app.path().data_dir().map(|d| d.join("rd-accounting"))
    };
    dir.map_err(|e| e.to_string())
}

/// main.js BACKUP_DIR, created on demand like `ensureBackupDir`.
fn backup_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = user_data_dir(app)?.join("backup");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// main.js `cleanOldBackups`: keep the newest 30 backups; drop pre-dedupe DB copies older than 30 days.
fn clean_old_backups(dir: &Path) {
    let listed = backup_store::list_json_backups_newest_first(Value::String(dir.display().to_string()));
    for file in listed.ok().as_ref().and_then(Value::as_array).into_iter().flatten().skip(MAX_BACKUP_FILES) {
        let _ = fs::remove_file(dir.join(file["name"].as_str().unwrap_or_default()));
    }
    let cutoff = SystemTime::now() - Duration::from_secs(30 * 24 * 60 * 60);
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|t| t < cutoff);
        if name.starts_with("rd_local_pre_product_dedupe_") && name.ends_with(".db") && old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// main.js at startup: `ensureBackupDir(); cleanOldBackups();`.
pub fn rotate_backups<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(dir) = backup_dir(app) {
        clean_old_backups(&dir);
    }
}

/// `resolvePackagedExcelFile` (js/core/platform-paths.js): a plain .xls/.xlsx name, looked up in excel/ and then
/// excel/phieu mau/. Tauri embeds both folders in the app, so the lookup reads the embedded assets.
fn read_packaged_excel<R: Runtime>(app: &AppHandle<R>, filename: &Value) -> Result<Vec<u8>, String> {
    let name = filename.as_str().filter(|n| (1..=255).contains(&n.encode_utf16().count()));
    let drive = |n: &str| n.len() >= 2 && n.as_bytes()[0].is_ascii_alphabetic() && n.as_bytes()[1] == b':';
    let name = name.filter(|n| !n.contains(['\0', '/', '\\']) && !drive(n)).ok_or("Invalid Excel filename.")?;
    let extension = name.rfind('.').filter(|&dot| dot > 0).map(|dot| name[dot..].to_lowercase());
    if !matches!(extension.as_deref(), Some(".xls" | ".xlsx")) {
        return Err("Unsupported Excel file type.".into());
    }
    let resolver = app.asset_resolver();
    for key in [format!("excel/{name}"), format!("excel/phieu mau/{name}")] {
        if resolver.iter().any(|(k, _)| k.trim_start_matches('/') == key) {
            // The resolver percent-decodes its argument, so a literal % in the name is sent encoded.
            if let Some(asset) = resolver.get(key.replace('%', "%25")) {
                return Ok(asset.bytes);
            }
        }
    }
    Err(format!("Excel file does not exist: {name}"))
}

/// main.js `read-excel-file`.
#[tauri::command(async)]
pub fn read_excel_file<R: Runtime>(app: AppHandle<R>, filename: Option<Value>) -> Value {
    match read_packaged_excel(&app, &filename.unwrap_or_else(undefined)) {
        Ok(bytes) => {
            json!({ "ok": true, "encoding": "base64", "data": base64::engine::general_purpose::STANDARD.encode(bytes) })
        }
        Err(e) => failed(e),
    }
}

/// main.js `save-backup-on-exit`: writes the page's JSON with the backup-store port, then rotates old backups.
#[tauri::command(async)]
pub fn save_backup_on_exit<R: Runtime>(app: AppHandle<R>, json_data: Option<Value>) -> Value {
    let saved = backup_dir(&app).and_then(|dir| {
        let path = backup_store::write_json_backup(
            Value::String(dir.display().to_string()),
            json_data.unwrap_or_else(undefined),
            undefined(),
        )?;
        clean_old_backups(&dir);
        Ok(path)
    });
    match saved {
        Ok(path) => json!({ "ok": true, "path": path }),
        Err(e) => failed(backup_store::js_error_message(&e)),
    }
}

/// main.js `open-backup-folder`.
#[tauri::command(async)]
pub fn open_backup_folder<R: Runtime>(app: AppHandle<R>) -> Value {
    match backup_dir(&app).and_then(|dir| open(&dir.display().to_string())) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => failed(e),
    }
}

/// `path.win32.basename`: the part after the last separator, without a leading drive.
fn basename(path: &str) -> &str {
    let path = if path.len() >= 2 && path.as_bytes()[0].is_ascii_alphabetic() && path.as_bytes()[1] == b':' {
        &path[2..]
    } else {
        path
    };
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed.rsplit(['/', '\\']).next().unwrap_or_default()
}

/// Electron's `app.getPath('downloads')`. RD_DOWNLOADS_DIR overrides it for QC runs and tests.
fn downloads_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    match std::env::var_os("RD_DOWNLOADS_DIR") {
        Some(dir) => Ok(dir.into()),
        None => app.path().download_dir().map_err(|e| e.to_string()),
    }
}

/// main.js `save-excel-and-open`: saves the export to Downloads and opens it with the default app.
#[tauri::command(async)]
pub fn save_excel_and_open<R: Runtime>(
    app: AppHandle<R>,
    filename: Option<String>,
    base64_data: Option<String>,
) -> Value {
    let filename = filename.filter(|f| !f.is_empty()).unwrap_or_else(|| "export.xlsx".into());
    let safe_name: String =
        basename(&filename).chars().map(|c| if "<>:\"|?*".contains(c) || c < ' ' { '_' } else { c }).collect();
    let Some(data) = base64_data.filter(|d| !d.is_empty() && !safe_name.is_empty()) else {
        return failed("Thiếu tên file hoặc dữ liệu Excel");
    };
    // Opening runs the file: only ever open a spreadsheet, never an .exe/.bat/.lnk.
    if !safe_name.to_lowercase().ends_with(".xlsx") {
        return failed("Chỉ cho phép xuất file .xlsx");
    }
    let saved = downloads_dir(&app).and_then(|dir| {
        let path = dir.join(&safe_name);
        let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|e| e.to_string())?;
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(path.display().to_string())
    });
    match saved {
        Ok(path) => match open(&path) {
            Ok(()) => json!({ "ok": true, "filePath": path }),
            Err(e) => json!({ "ok": false, "error": e, "filePath": path }),
        },
        Err(e) => failed(e),
    }
}

/// main.js `write-log`: appends a timestamped line to userData/sync_debug.log, keeping one older generation.
#[tauri::command(async)]
pub fn write_log<R: Runtime>(app: AppHandle<R>, content: String) -> Value {
    let written = user_data_dir(&app).and_then(|dir| {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let log = dir.join("sync_debug.log");
        if fs::metadata(&log).is_ok_and(|m| m.len() > 5 * 1024 * 1024) {
            let _ = fs::rename(&log, dir.join("sync_debug.log.1"));
        }
        let line = format!("[{}] {content}\n", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ"));
        let mut file = fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        file.write_all(line.as_bytes()).map_err(|e| e.to_string())
    });
    match written {
        Ok(()) => json!({ "ok": true }),
        Err(e) => failed(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::system::{get_boot_session_id, open_external_url};
    use tauri::test::{mock_builder, mock_context, noop_assets};

    #[test]
    fn basename_matches_node_win32() {
        assert_eq!(basename("C:\\Users\\a\\Bao cao.xlsx"), "Bao cao.xlsx");
        assert_eq!(basename("../x/y.xlsx/"), "y.xlsx");
        assert_eq!(basename("C:y.xlsx"), "y.xlsx");
        assert_eq!(basename("/"), "");
    }

    /// Node's JSON.parse accepts these 100,000 deep and throws the messages below; the recursive parser overflowed
    /// the stack and aborted the app.
    #[test]
    fn backups_nested_100000_deep_parse_as_json_parse_does() {
        let n = 100_000;
        let temp = tempfile::tempdir().expect("tempdir");
        let dir = Value::String(temp.path().display().to_string());
        let wrap = |inner: &str| format!("{{\"a\":{inner}}}");
        let arrays = "[".repeat(n) + &"]".repeat(n);
        for text in [wrap(&arrays), wrap(&("{\"b\":".repeat(n) + "1" + &"}".repeat(n)))] {
            let path = backup_store::write_json_backup(dir.clone(), json!(text), undefined()).expect("written");
            assert_eq!(fs::read_to_string(path.as_str().unwrap_or_default()).ok(), Some(text));
            let latest = backup_store::read_latest_valid_json_backup(dir.clone(), json!({})).expect("read");
            assert_eq!((&latest["ok"], &latest["invalidFiles"]), (&json!(true), &json!([])));
        }
        let error = |text: String| backup_store::validate_serialized_state(json!(text), undefined()).err();
        let at = |message: &str, n: usize| format!("SyntaxError: {message} at position {n} (line 1 column {})", n + 1);
        assert_eq!(error(arrays.clone()).as_deref(), Some("Backup data must contain a JSON object."));
        let trailing = at("Unexpected non-whitespace character after JSON", 200_001);
        assert_eq!(error(arrays.clone() + " x"), Some(trailing));
        let after_value = at("Expected ',' or '}' after property value in JSON", 200_006);
        assert_eq!(error(wrap(&(arrays + " x"))), Some(after_value));
        let open = format!("{{\"a\":{}", "[".repeat(n));
        assert_eq!(error(open).as_deref(), Some("SyntaxError: Unexpected end of JSON input"));
    }

    #[test]
    fn fifty_thousand_keys_validate_in_linear_time() {
        let keys: Vec<String> = (0..50_000).map(|k| format!("\"k{k}\":{k}")).collect();
        let text = format!("{{{},\"k0\":\"last\"}}", keys.join(","));
        let start = std::time::Instant::now();
        let parsed = backup_store::validate_serialized_state(json!(text), undefined()).expect("valid");
        let took = start.elapsed();
        // Like JSON.parse, a repeated key keeps its first place and takes its last value.
        let object = parsed.as_object().expect("object");
        assert_eq!((object.len(), object.keys().next().map(String::as_str)), (50_000, Some("k0")));
        assert_eq!(object["k0"], "last");
        // Scanning every earlier key for duplicates took 6.5 s for this in a release build.
        let limit = if cfg!(debug_assertions) { 1000 } else { 100 };
        assert!(took.as_millis() < limit, "50,000 keys took {took:?}");
    }

    /// One test, because the commands read RD_DATA_DIR, RD_DOWNLOADS_DIR and RD_OPEN_LOG from the process.
    #[test]
    fn commands_answer_like_the_electron_handlers() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (data, downloads, opened) =
            (temp.path().join("userData"), temp.path().join("Downloads"), temp.path().join("opened.txt"));
        fs::create_dir_all(&downloads).expect("downloads");
        std::env::set_var("RD_DATA_DIR", &data);
        std::env::set_var("RD_DOWNLOADS_DIR", &downloads);
        std::env::set_var("RD_OPEN_LOG", &opened);
        let app = mock_builder().build(mock_context(noop_assets())).expect("app");
        let handle = || app.handle().clone();
        let backups = data.join("backup");

        let saved = save_backup_on_exit(handle(), Some(json!(r#"{"vouchers":[]}"#)));
        assert_eq!(saved["ok"], true);
        let path = PathBuf::from(saved["path"].as_str().expect("path"));
        assert_eq!(path.parent(), Some(backups.as_path()));
        assert_eq!(fs::read_to_string(&path).expect("backup"), r#"{"vouchers":[]}"#);
        assert_eq!(save_backup_on_exit(handle(), Some(json!(7))), failed("Backup data must be a JSON string."));
        assert_eq!(save_backup_on_exit(handle(), Some(json!("[]"))), failed("Backup data must contain a JSON object."));

        let old = SystemTime::now() - Duration::from_secs(40 * 24 * 60 * 60);
        for n in 0..31 {
            let file =
                fs::File::create(backups.join(format!("RD_Backup_20200101_000000_{n:03}_00000000.json"))).expect("old");
            file.set_modified(old + Duration::from_secs(n)).expect("mtime");
        }
        fs::File::create(backups.join("rd_local_pre_product_dedupe_1.db"))
            .and_then(|f| f.set_modified(old))
            .expect("db");
        fs::write(backups.join("rd_local_pre_product_dedupe_2.db"), "").expect("db");
        assert_eq!(save_backup_on_exit(handle(), Some(json!("{}")))["ok"], true);
        let names: Vec<String> =
            fs::read_dir(&backups).expect("dir").flatten().map(|e| e.file_name().to_string_lossy().into()).collect();
        assert_eq!(names.iter().filter(|n| n.starts_with("RD_Backup_")).count(), MAX_BACKUP_FILES);
        assert!(
            names.contains(&path.file_name().expect("name").to_string_lossy().into_owned()),
            "the newest backups stay"
        );
        assert!(!names.contains(&"RD_Backup_20200101_000000_000_00000000.json".to_string()), "the oldest go");
        assert!(!names.contains(&"rd_local_pre_product_dedupe_1.db".to_string()));
        assert!(names.contains(&"rd_local_pre_product_dedupe_2.db".to_string()));
        assert_eq!(open_backup_folder(handle()), json!({ "ok": true }));

        let xlsx = base64::engine::general_purpose::STANDARD.encode(b"PK\x03\x04 sheet");
        let missing = failed("Thiếu tên file hoặc dữ liệu Excel");
        assert_eq!(save_excel_and_open(handle(), Some("a.xlsx".into()), None), missing);
        assert_eq!(
            save_excel_and_open(handle(), Some("..\\run.exe".into()), Some(xlsx.clone())),
            failed("Chỉ cho phép xuất file .xlsx")
        );
        let exported = downloads.join("a_b_.XLSX").display().to_string();
        assert_eq!(
            save_excel_and_open(handle(), Some("x/a:b?.XLSX".into()), Some(xlsx)),
            json!({ "ok": true, "filePath": exported })
        );
        assert_eq!(fs::read(&exported).expect("export"), b"PK\x03\x04 sheet");

        assert_eq!(write_log(handle(), "[CloudSync] xong".into()), json!({ "ok": true }));
        let log = fs::read_to_string(data.join("sync_debug.log")).expect("log");
        let (stamp, line) = log.split_at(26);
        assert!(chrono::DateTime::parse_from_rfc3339(&stamp[1..25]).is_ok() && stamp.ends_with(']'), "{log}");
        assert_eq!(line, " [CloudSync] xong\n");

        assert_eq!(read_excel_file(handle(), Some(json!("../a.xlsx"))), failed("Invalid Excel filename."));
        assert_eq!(read_excel_file(handle(), Some(json!("a.txt"))), failed("Unsupported Excel file type."));
        assert_eq!(read_excel_file(handle(), None), failed("Invalid Excel filename."));
        assert_eq!(
            read_excel_file(handle(), Some(json!("Ban_hang.xlsx"))),
            failed("Excel file does not exist: Ban_hang.xlsx")
        );

        let blocked = json!({ "ok": false, "error": "URL không hợp lệ hoặc giao thức không được phép." });
        assert_eq!(open_external_url(Some(json!("https://abc.supabase.co/auth/v1/verify"))), json!({ "ok": true }));
        assert_eq!(
            open_external_url(Some(json!("https://img.vietqr.io/image/970436-1-compact2.png?amount=1&addInfo=PT1"))),
            json!({ "ok": true })
        );
        // The check parses the link, so the opener must get the parsed form: raw quotes would reach the command line.
        assert_eq!(open_external_url(Some(json!("https://x.com/\" --flag=\"calc\" "))), json!({ "ok": true }));
        assert_eq!(open_external_url(Some(json!("file:///C:/Windows/System32/calc.exe"))), blocked);
        assert_eq!(open_external_url(None), blocked);
        let opened = fs::read_to_string(&opened).expect("open log");
        let expected = [
            backups.display().to_string(),
            exported,
            "https://abc.supabase.co/auth/v1/verify".into(),
            "https://img.vietqr.io/image/970436-1-compact2.png?amount=1&addInfo=PT1".into(),
            "https://x.com/%22%20--flag=%22calc%22".into(),
        ];
        assert_eq!(opened.lines().collect::<Vec<_>>(), expected);

        let boot = get_boot_session_id();
        assert!(boot.parse::<u64>().is_ok() && boot == get_boot_session_id());
    }
}
