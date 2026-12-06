//! Tauri shell. The four state commands answer like main.js's ipcMain handlers: `{ ok: true, ... }` or
//! `{ ok: false, error }`, never a rejected promise.

mod close;
mod commands;
mod core_shadow;
mod core_shadow_table;
mod instance_lock;
pub mod store;

use rusqlite::Connection;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use tauri::{ipc::Response, Builder, Manager, RunEvent, Runtime, State};

struct Db {
    path: PathBuf,
    conn: Mutex<Result<Connection, String>>,
}

impl Db {
    fn with<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T, String>) -> Result<T, String> {
        let mut guard = self.conn.lock().map_err(|e| e.to_string())?;
        match guard.as_mut() {
            Ok(conn) => f(conn),
            Err(e) => Err(e.clone()),
        }
    }
}

fn failed(error: String) -> Value {
    json!({ "ok": false, "error": error })
}

/// Electron keeps the store in userData/data/rd_local.db (%APPDATA%\rd-accounting). A release build opens the same
/// file so the two shells share data; a debug build uses its own folder so development never touches the real DB.
/// RD_DB_PATH overrides both (tests and QC run on a copy).
fn db_path<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("RD_DB_PATH") {
        return Ok(PathBuf::from(path));
    }
    let base = if cfg!(debug_assertions) {
        app.path().app_data_dir().map_err(|e| e.to_string())?
    } else {
        app.path().data_dir().map_err(|e| e.to_string())?.join("rd-accounting")
    };
    Ok(base.join("data").join("rd_local.db"))
}

#[tauri::command]
fn read_state_file(db: State<'_, Db>) -> Response {
    match db.with(|conn| store::read_state(conn)) {
        Ok(text) => Response::new(text),
        Err(e) => Response::new(failed(e).to_string()),
    }
}

/// `json` is the string the page passed to writeStateFile.
#[tauri::command]
fn write_state_file(db: State<'_, Db>, json: String) -> Value {
    match db.with(|conn| store::write_full(conn, &json)) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => failed(e),
    }
}

/// `delta` is JSON.stringify(delta): Tauri parses arguments into serde_json::Value, which would re-format numbers in
/// the stored record text, so the page sends the delta as a string.
#[tauri::command]
fn write_state_delta(db: State<'_, Db>, delta: String) -> Value {
    match db.with(|conn| store::write_delta(conn, &delta)) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => failed(e),
    }
}

#[tauri::command]
fn get_database_health(db: State<'_, Db>) -> Value {
    let path = db.path.display().to_string();
    match db.with(|conn| conn.query_row("SELECT 1 AS ok", [], |_| Ok(())).map_err(|e| e.to_string())) {
        Ok(()) => json!({ "ok": true, "path": path, "schemaVersion": store::SCHEMA_VERSION }),
        Err(e) => json!({
            "ok": false,
            "error": e,
            "recovery": "Đóng các cửa sổ ứng dụng khác rồi mở lại, hoặc cài lại bản phát hành mới."
        }),
    }
}

fn with_store<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder
        .plugin(instance_lock::plugin(db_path))
        .setup(|app| {
            let path = db_path(app.handle())?;
            // main.js requireDatabase: every command reports the same message while the store is not open.
            let conn = store::open(&path).map_err(|e| format!("Cơ sở dữ liệu cục bộ chưa sẵn sàng ({e})"));
            app.manage(Db { path, conn: Mutex::new(conn) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_state_file,
            write_state_file,
            write_state_delta,
            get_database_health,
            commands::files::read_excel_file,
            commands::files::save_backup_on_exit,
            commands::files::open_backup_folder,
            commands::files::save_excel_and_open,
            commands::files::write_log,
            commands::system::open_external_url,
            commands::system::get_boot_session_id,
            commands::print::get_printers,
            commands::print::print_window,
            commands::print::print_to_pdf,
            commands::print::print_html_to_pdf,
            commands::print::print_html,
            core_shadow::core_shadow,
            core_shadow::core_shadow_enabled,
            core_shadow::core_shadow_log,
            close::close_window
        ])
}

pub fn run() {
    let closing = AtomicBool::new(false);
    with_store(Builder::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(commands::browser_storage::BrowserStorage::default())
        .on_window_event(move |window, event| close::on_window_event(window, event, &closing))
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // main.js app.whenReady: ensureBackupDir(); cleanOldBackups();
            if let RunEvent::Ready = event {
                commands::files::rotate_backups(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;

    fn call(webview: &tauri::WebviewWindow<tauri::test::MockRuntime>, cmd: &str, args: Value) -> Value {
        let request = InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "http://tauri.localhost".parse().expect("url"),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        };
        get_ipc_response(webview, request).expect("command answered").deserialize().expect("json")
    }

    #[test]
    fn commands_answer_like_the_electron_handlers() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = dir.path().join("data").join("rd_local.db");
        std::env::set_var("RD_DB_PATH", &db);
        let mut app = with_store(mock_builder()).build(mock_context(noop_assets())).expect("app");
        // Tauri runs setup, which opens the store, on the first turn of the event loop.
        #[expect(deprecated, reason = "one turn of the mock event loop, not a busy loop")]
        app.run_iteration(|_, _| {});
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().expect("webview");

        let health = call(&webview, "get_database_health", json!({}));
        assert_eq!(health, json!({ "ok": true, "path": db.display().to_string(), "schemaVersion": 4 }));

        let voucher = r#"{"id":"PT1","type":"receipt","amount":1.10}"#;
        let delta = format!(r#"{{"vouchers":{{"upsert":[{voucher}]}}}}"#);
        assert_eq!(call(&webview, "write_state_delta", json!({ "delta": delta })), json!({ "ok": true }));
        let read = call(&webview, "read_state_file", json!({}));
        assert_eq!(read["ok"], true);
        assert_eq!(read["isEmpty"], false);
        assert_eq!(read["data"]["vouchers"][0]["id"], "PT1");
        let stored: String = Connection::open(&db)
            .and_then(|c| c.query_row("SELECT data FROM vouchers WHERE id='PT1'", [], |r| r.get(0)))
            .expect("row");
        assert_eq!(stored, voucher, "the record text reaches SQLite unchanged");

        let bad = call(&webview, "write_state_file", json!({ "json": r#"{"schemaVersion":9}"# }));
        assert_eq!(bad, json!({ "ok": false, "error": "Phiên bản dữ liệu 9 mới hơn phiên bản ứng dụng hỗ trợ (4)." }));
        assert_eq!(call(&webview, "write_state_file", json!({ "json": r#"{"vouchers":[]}"# })), json!({ "ok": true }));
        assert_eq!(call(&webview, "read_state_file", json!({}))["isEmpty"], true);
    }
}
