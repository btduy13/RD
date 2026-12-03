// S2 spike, Leptos half: Tauri 2 hosts a Leptos CSR cash screen. The command `cash_snapshot` returns the vouchers
// of a COPY of the real SQLite DB (opened read-only); filtering runs in Rust in the wasm UI (crate cash-core).
// No network code lives here. See spike/ui-leptos/RESULTS.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod load;

use std::path::PathBuf;
use std::sync::Mutex;

use base64::Engine;
use load::LoadTimings;
use tauri::{ipc::Response, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::{HSTRING, PCWSTR};

struct App {
    db: PathBuf,
    timings: Mutex<LoadTimings>,
}

/// Copies the DB (+ -wal/-shm) to a temp file; the real file is never opened. RD_SPIKE_DB overrides the source.
fn copy_db() -> Result<PathBuf, String> {
    let src = std::env::var("RD_SPIKE_DB").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("rd-accounting").join("data").join("rd_local.db")
    });
    let dst = std::env::temp_dir().join(format!("rd-spike-leptos-{}.db", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{}", src.display(), suffix));
        if from.exists() {
            std::fs::copy(&from, format!("{}{}", dst.display(), suffix)).map_err(|e| e.to_string())?;
        }
    }
    Ok(dst)
}

fn remove_db_copy(db: &PathBuf) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{}", db.display(), suffix));
    }
}

/// Vouchers of the cash screen as raw JSON bytes (the page parses them once). `fill_to` > 0 appends synthetic
/// clones until that many cash vouchers exist, for the 5,000-row measurements.
#[tauri::command]
async fn cash_snapshot(fill_to: Option<usize>, app: State<'_, App>) -> Result<Response, String> {
    let (snap, mut timings) = load::snapshot(app.db.to_str().ok_or("db path")?, fill_to.unwrap_or(0))?;
    let t = std::time::Instant::now();
    let bytes = serde_json::to_vec(&snap).map_err(|e| e.to_string())?;
    timings.serialize_ms = t.elapsed().as_secs_f64() * 1000.0;
    timings.json_bytes = bytes.len();
    *app.timings.lock().map_err(|e| e.to_string())? = timings;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn last_load_timings(app: State<'_, App>) -> Result<LoadTimings, String> {
    Ok(app.timings.lock().map_err(|e| e.to_string())?.clone())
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

/// One Chrome DevTools Protocol command (real mouse wheel, viewport size, screenshots). Same as the S1 spike.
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

/// Writes a base64 PNG (the `data` of `Page.captureScreenshot`) to disk.
#[tauri::command]
fn save_png(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// The injected scenario reports here; the report goes to RD_SPIKE_REPORT and the app exits after RD_SPIKE_HOLD_MS
/// (the hold lets the runner sample memory with the page idle).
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
    let db = copy_db().expect("copy DB");
    let scenario = std::env::var("RD_SPIKE_SCENARIO").ok().and_then(|p| std::fs::read_to_string(p).ok());
    let size = |name: &str, default: f64| std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default);
    let (w, h) = (size("RD_SPIKE_W", 1600.0), size("RD_SPIKE_H", 900.0));
    let db_for_exit = db.clone();

    let app = tauri::Builder::default()
        .manage(App { db, timings: Mutex::new(LoadTimings::default()) })
        .invoke_handler(tauri::generate_handler![cash_snapshot, last_load_timings, cdp, save_png, spike_report])
        .on_page_load(move |webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Some(js) = &scenario {
                    let _ = webview.eval(js);
                }
            }
        })
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("RD Accounting (Tauri + Leptos spike)")
                .inner_size(w, h)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("build tauri app");

    app.run(move |_handle, event| {
        if let RunEvent::Exit = event {
            remove_db_copy(&db_for_exit);
        }
    });
}
