// S1 spike: Tauri 2 hosts the unchanged JS app. Reads a copy of the real SQLite DB, stubs the other IPC calls,
// and prints through WebView2 (PrintAsync to a named printer, PrintToPdfAsync). Throwaway, see rust/PLAN.md S1.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{Connection, OpenFlags};
use serde_json::value::RawValue;
use tauri::{Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment6, ICoreWebView2PrintSettings2, ICoreWebView2_16, ICoreWebView2_2, ICoreWebView2_7,
    COREWEBVIEW2_PRINT_STATUS, COREWEBVIEW2_PRINT_STATUS_SUCCEEDED,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, PrintCompletedHandler, PrintToPdfCompletedHandler};
use windows::core::{Interface, HSTRING, PCWSTR};

const METADATA_KEYS: &[&str] = &[
    "companyName", "address", "taxCode", "accountingStandard", "preparerName", "chiefAccountantName", "directorName",
    "allowNegativeStock", "initialBalances", "partnerOpeningBalances", "partnerOpeningBalanceTs", "deletedIds",
    "deletedCloudKeys", "_deletedCloudKeyTs", "_lastPulledCloudTs", "_cloudDatasetIdentity", "_pendingCloudWrite",
    "cashEntries", "escrowItems", "employees", "payrolls", "fixedAssets", "taxSettings", "salesTemplatesData", "users",
    "actionLogs", "provisionEvidence", "writtenOffDebts", "lockedThrough", "lockedThroughInfo", "schemaVersion",
    "_lastModified",
];

struct Db(Mutex<Connection>);
struct PendingPrint(Mutex<Option<String>>);

fn copy_db() -> Result<PathBuf, String> {
    let src = std::env::var("RD_SPIKE_DB").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("rd-accounting").join("data").join("rd_local.db")
    });
    let dst = std::env::temp_dir().join(format!("rd-spike-{}.db", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{}", src.display(), suffix));
        if from.exists() {
            std::fs::copy(&from, format!("{}{}", dst.display(), suffix)).map_err(|e| e.to_string())?;
        }
    }
    Ok(dst)
}

fn push_rows(conn: &Connection, sql: &str, out: &mut String) -> rusqlite::Result<usize> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut n = 0;
    while let Some(row) = rows.next()? {
        let data: String = row.get(0)?;
        if n > 0 {
            out.push(',');
        }
        out.push_str(&data);
        n += 1;
    }
    Ok(n)
}

// The data columns already hold JSON, so the state is assembled as text without parsing each row.
#[tauri::command]
fn read_state_file(db: State<'_, Db>) -> Result<Box<RawValue>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut s = String::with_capacity(48 << 20);
    s.push_str(r#"{"ok":true,"data":{"#);
    let mut meta = conn.prepare("SELECT key, value FROM metadata").map_err(|e| e.to_string())?;
    let mut rows = meta.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let key: String = row.get(0).map_err(|e| e.to_string())?;
        let value: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        let Some(value) = value else { continue };
        if !METADATA_KEYS.contains(&key.as_str()) || value == "null" || RawValue::from_string(value.clone()).is_err() {
            continue;
        }
        s.push_str(&serde_json::to_string(&key).map_err(|e| e.to_string())?);
        s.push(':');
        s.push_str(&value);
        s.push(',');
    }
    s.push_str(r#""vouchers":["#);
    let vouchers = push_rows(&conn, "SELECT data FROM vouchers", &mut s).map_err(|e| e.to_string())?;
    s.push_str(r#"],"products":["#);
    let products = push_rows(&conn, "SELECT data FROM products", &mut s).map_err(|e| e.to_string())?;
    s.push_str(r#"],"partners":["#);
    push_rows(&conn, "SELECT data FROM partners", &mut s).map_err(|e| e.to_string())?;
    s.push_str(&format!(r#"]}},"isEmpty":{}}}"#, vouchers == 0 && products == 0));
    RawValue::from_string(s).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_database_health(db: State<'_, Db>) -> serde_json::Value {
    let ok = db.0.lock().map(|c| c.query_row("SELECT 1", [], |r| r.get::<_, i64>(0)).is_ok()).unwrap_or(false);
    serde_json::json!({ "ok": ok, "schemaVersion": 4 })
}

async fn on_core<T: Send + 'static>(
    window: &WebviewWindow,
    f: impl FnOnce(windows::core::Result<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2>, tokio::sync::oneshot::Sender<T>)
        + Send
        + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |pw| {
            // SAFETY: with_webview runs this on the UI thread that owns the WebView2 controller.
            let core = unsafe { pw.controller().CoreWebView2() };
            f(core, tx);
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

/// Sends one Chrome DevTools Protocol command to a webview (used for real mouse-wheel input in the scenario).
#[tauri::command]
async fn cdp(window: WebviewWindow, method: String, params: String) -> Result<String, String> {
    on_core(&window, move |core, tx| {
        let run = || -> windows::core::Result<()> {
            let core = core?;
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |res, json| {
                let _ = tx.send(res.map(|_| json).unwrap_or_else(|e| format!("{{\"error\":\"{e}\"}}")));
                Ok(())
            }));
            // SAFETY: COM call on the UI thread with valid HSTRING buffers that outlive the call.
            unsafe {
                core.CallDevToolsProtocolMethod(
                    PCWSTR(HSTRING::from(method.as_str()).as_ptr()),
                    PCWSTR(HSTRING::from(params.as_str()).as_ptr()),
                    &handler,
                )
            }
        };
        if let Err(e) = run() {
            eprintln!("cdp failed: {e}");
        }
    })
    .await
}

fn paper_inches(paper: &str) -> (f64, f64) {
    if paper == "A4" { (8.27, 11.69) } else { (5.83, 8.27) }
}

/// Opens a hidden window that renders `html`, the full voucher document, and waits until print.html reports it ready.
#[tauri::command]
fn print_take(pending: State<'_, PendingPrint>) -> Option<String> {
    pending.0.lock().ok().and_then(|mut p| p.take())
}

async fn open_print_window(app: &tauri::AppHandle, html: String) -> Result<WebviewWindow, String> {
    *app.state::<PendingPrint>().0.lock().map_err(|e| e.to_string())? = Some(html);
    if let Some(old) = app.get_webview_window("printjob") {
        let _ = old.destroy();
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let tx = Mutex::new(Some(tx));
    let win = WebviewWindowBuilder::new(app, "printjob", WebviewUrl::App("print.html".into()))
        .visible(false)
        .on_page_load(move |_w, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
                    let _ = tx.send(());
                }
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?;
    // print.html swaps its body for the voucher on load; give images and fonts a moment.
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    Ok(win)
}

#[tauri::command]
async fn print_html(app: tauri::AppHandle, html: String, paper: String, printer: String) -> Result<String, String> {
    let win = open_print_window(&app, html).await?;
    let (w, h) = paper_inches(&paper);
    let status = on_core(&win, move |core, tx| {
        let run = || -> windows::core::Result<()> {
            let core = core?;
            // SAFETY: COM calls on the UI thread; the printer name HSTRING lives until SetPrinterName returns.
            unsafe {
                let env6: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
                let settings = env6.CreatePrintSettings()?;
                settings.SetPageWidth(w)?;
                settings.SetPageHeight(h)?;
                settings.SetShouldPrintBackgrounds(true.into())?;
                settings.SetShouldPrintHeaderAndFooter(false.into())?;
                settings.SetMarginTop(0.0)?;
                settings.SetMarginBottom(0.0)?;
                settings.SetMarginLeft(0.0)?;
                settings.SetMarginRight(0.0)?;
                let s2: ICoreWebView2PrintSettings2 = settings.cast()?;
                s2.SetPrinterName(PCWSTR(HSTRING::from(printer.as_str()).as_ptr()))?;
                let handler = PrintCompletedHandler::create(Box::new(move |res, status: COREWEBVIEW2_PRINT_STATUS| {
                    let _ = tx.send(match res {
                        Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED => "succeeded".to_string(),
                        Ok(()) => format!("status {}", status.0),
                        Err(e) => format!("error {e}"),
                    });
                    Ok(())
                }));
                core.cast::<ICoreWebView2_16>()?.Print(&settings, &handler)
            }
        };
        if let Err(e) = run() {
            eprintln!("print failed: {e}");
        }
    })
    .await;
    let _ = win.destroy();
    status
}

#[tauri::command]
async fn print_pdf(app: tauri::AppHandle, html: String, paper: String, path: String) -> Result<bool, String> {
    let win = open_print_window(&app, html).await?;
    let (w, h) = paper_inches(&paper);
    let ok = on_core(&win, move |core, tx| {
        let run = || -> windows::core::Result<()> {
            let core = core?;
            // SAFETY: COM calls on the UI thread; the path HSTRING lives until PrintToPdf returns.
            unsafe {
                let env6: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
                let settings = env6.CreatePrintSettings()?;
                settings.SetPageWidth(w)?;
                settings.SetPageHeight(h)?;
                settings.SetShouldPrintBackgrounds(true.into())?;
                settings.SetShouldPrintHeaderAndFooter(false.into())?;
                settings.SetMarginTop(0.0)?;
                settings.SetMarginBottom(0.0)?;
                settings.SetMarginLeft(0.0)?;
                settings.SetMarginRight(0.0)?;
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |res, ok| {
                    let _ = tx.send(res.is_ok() && ok);
                    Ok(())
                }));
                core.cast::<ICoreWebView2_7>()?.PrintToPdf(
                    PCWSTR(HSTRING::from(path.as_str()).as_ptr()),
                    &settings,
                    &handler,
                )
            }
        };
        if let Err(e) = run() {
            eprintln!("pdf failed: {e}");
        }
    })
    .await;
    let _ = win.destroy();
    ok
}

/// The injected scenario reports here; the report is written to RD_SPIKE_REPORT and the app exits after RD_SPIKE_HOLD_MS.
#[tauri::command]
async fn spike_report(app: tauri::AppHandle, report: String) -> Result<(), String> {
    if let Ok(path) = std::env::var("RD_SPIKE_REPORT") {
        std::fs::write(path, report).map_err(|e| e.to_string())?;
    }
    let hold = std::env::var("RD_SPIKE_HOLD_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(0u64);
    tokio::time::sleep(std::time::Duration::from_millis(hold)).await;
    app.exit(0);
    Ok(())
}

fn main() {
    let db_path = copy_db().expect("copy DB");
    let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_WRITE).expect("open DB copy");
    let scenario = std::env::var("RD_SPIKE_SCENARIO").ok().and_then(|p| std::fs::read_to_string(p).ok());

    tauri::Builder::default()
        .manage(Db(Mutex::new(conn)))
        .manage(PendingPrint(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            read_state_file,
            get_database_health,
            cdp,
            print_take,
            print_html,
            print_pdf,
            spike_report
        ])
        .on_page_load(move |webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Some(js) = &scenario {
                    let _ = webview.eval(js);
                }
            }
        })
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("RD Accounting (Tauri spike)")
                .inner_size(1600.0, 900.0)
                .initialization_script(include_str!("../../shim.js"))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run tauri app");
}
