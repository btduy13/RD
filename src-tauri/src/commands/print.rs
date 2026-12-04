//! The five print calls of main.js (`get-printers`, `print-window`, `print-to-pdf`, `print-html-to-pdf`,
//! `print-html`) through WebView2. Each takes the same arguments and answers with the same shape as its ipcMain
//! handler: `{ ok: true, ... }` or `{ ok: false, [code,] error }`, never a rejected promise.
//!
//! A voucher is printed the way Electron does it: the document from `voucher-print-document.js` (ported in
//! `document`) is loaded into a hidden window, its images are awaited, then WebView2 prints it or saves it as PDF.
//! Dialog printing shows the Windows print dialog (`PrintDlgEx`, the one Chromium shows) and then prints what was
//! picked there (printer, copies, collation, paper, orientation, duplex, colour), so cancelling answers
//! `PRINT_CANCELLED` as in Electron. WebView2's print settings have no paper source, so a tray pick is not kept.
//!
//! `RD_QC_SAVE_DIR` makes the PDF save dialog answer `<dir>/<file name>` without showing, like the Electron QC
//! harness's stubbed dialog; QC sets it, the app never does.

mod document;
#[path = "../../../rust/printer-job-rs/src/port.rs"]
#[expect(dead_code, reason = "the rust-anything port keeps the JS exports the shell does not call")]
mod printer_job;
#[expect(dead_code, reason = "the whole of print-settings.js is ported; the shell uses the paper and scale helpers")]
mod settings;

use printer_job as job;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, LogicalSize, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Environment6, ICoreWebView2PrintSettings, ICoreWebView2PrintSettings2,
    ICoreWebView2_16, ICoreWebView2_2, ICoreWebView2_7, COREWEBVIEW2_PRINT_COLLATION,
    COREWEBVIEW2_PRINT_COLLATION_COLLATED, COREWEBVIEW2_PRINT_COLLATION_DEFAULT,
    COREWEBVIEW2_PRINT_COLLATION_UNCOLLATED, COREWEBVIEW2_PRINT_COLOR_MODE, COREWEBVIEW2_PRINT_COLOR_MODE_COLOR,
    COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE, COREWEBVIEW2_PRINT_DUPLEX, COREWEBVIEW2_PRINT_DUPLEX_DEFAULT,
    COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED, COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
    COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE, COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM,
    COREWEBVIEW2_PRINT_MEDIA_SIZE_DEFAULT, COREWEBVIEW2_PRINT_ORIENTATION, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
    COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT, COREWEBVIEW2_PRINT_STATUS, COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE,
    COREWEBVIEW2_PRINT_STATUS_SUCCEEDED,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, PrintCompletedHandler, PrintToPdfCompletedHandler};
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{GlobalFree, ERROR_CANCELLED, HGLOBAL, HWND, POINT};
use windows::Win32::Graphics::Gdi::{
    DEVMODEW, DEVMODE_DUPLEX, DMCOLLATE_TRUE, DMCOLOR_COLOR, DMCOLOR_MONOCHROME, DMDUP_HORIZONTAL, DMDUP_SIMPLEX,
    DMDUP_VERTICAL, DMORIENT_LANDSCAPE, DMORIENT_PORTRAIT, DMPAPER_A4, DMPAPER_A5, DM_COLLATE, DM_COLOR, DM_COPIES,
    DM_DUPLEX, DM_IN_BUFFER, DM_ORIENTATION, DM_OUT_BUFFER, DM_PAPERLENGTH, DM_PAPERSIZE, DM_PAPERWIDTH,
};
use windows::Win32::Graphics::Printing::{
    ClosePrinter, DocumentPropertiesW, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW, PRINTER_ENUM_CONNECTIONS,
    PRINTER_ENUM_LOCAL, PRINTER_HANDLE, PRINTER_INFO_2W,
};
use windows::Win32::Storage::Xps::{DeviceCapabilitiesW, DC_PAPERS, DC_PAPERSIZE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT};
use windows::Win32::UI::Controls::Dialogs::{
    PrintDlgExW, DEVNAMES, PD_COLLATE, PD_NOCURRENTPAGE, PD_NOPAGENUMS, PD_NOSELECTION, PD_RESULT_PRINT, PRINTDLGEXW,
    START_PAGE_GENERAL,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    FileSaveDialog, IFileSaveDialog, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
};

const PAGE_LOAD_TIMEOUT: Duration = Duration::from_secs(30);
const IMAGE_TIMEOUT_MS: u32 = 8000;
const TIMEOUT_MESSAGE: &str =
    "Hết thời gian chờ tải nội dung chứng từ. Thử lại hoặc kiểm tra kết nối mạng (mã QR VietQR).";
const CANCEL_SAVE: &str = "Hủy lưu PDF";
/// WebView2 saves an A4 or A5 voucher on its own paper, 4958/600 in where the CSS page is 210 mm (4960.6/600 in), and
/// shrinks the page to fit: text came out 0.05% smaller than Electron's (measured with scripts/qc/print-compare.py).
/// Scaling back by the same ratio puts text within 0.03 pt of Electron's. Only measured for PDF, so printing keeps 1.
const PDF_FIT_SCALE: f64 = (210.0 / 25.4 * 600.0) / 4958.0;

/// An error on its way to an answer: `code` is set when it came from printer-job (main.js reads `error.code`).
struct Fail {
    code: Option<&'static str>,
    message: String,
}

impl From<String> for Fail {
    fn from(message: String) -> Self {
        Self { code: None, message }
    }
}

impl From<&str> for Fail {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

impl From<job::PrinterJobError> for Fail {
    fn from(e: job::PrinterJobError) -> Self {
        Self { code: Some(e.code), message: e.message }
    }
}

impl From<windows::core::Error> for Fail {
    fn from(e: windows::core::Error) -> Self {
        e.message().into()
    }
}

/// main.js `printerErrorResult`. Every code printer-job raises is one of the known print codes.
fn printer_error_result(fail: &Fail, fallback_code: &str, fallback_message: &str) -> Value {
    let message = job::utf16_prefix(job::js_trim(&fail.message), 1024);
    json!({
        "ok": false,
        "code": fail.code.unwrap_or(fallback_code),
        "error": if message.is_empty() { fallback_message } else { message },
    })
}

fn failed(error: impl Into<String>) -> Value {
    json!({ "ok": false, "error": error.into() })
}

/// `!value || !String(value).trim()` is false: the voucher HTML as main.js sees it.
fn voucher_text(value: Option<&Value>) -> Option<String> {
    let text = job::to_js_string(value.filter(|v| job::js_truthy(Some(v)))?);
    (!job::js_trim(&text).is_empty()).then_some(text)
}

fn has_timeout(message: &str) -> bool {
    message.to_ascii_lowercase().contains("timeout")
}

/// `{ ok: true, printers }` with the printers sanitized by printer-job, or `PRINTER_ENUMERATION_FAILED`.
#[tauri::command]
pub async fn get_printers() -> Value {
    match safe_printers().await {
        Ok(printers) => json!({ "ok": true, "printers": printers }),
        Err(fail) => {
            eprintln!("[Print] Không thể liệt kê máy in: {}", fail.message);
            printer_error_result(&fail, job::ENUMERATION_FAILED, "Không thể đọc danh sách máy in")
        }
    }
}

async fn safe_printers() -> Result<Value, Fail> {
    let raw = tauri::async_runtime::spawn_blocking(system_printers).await.map_err(|e| e.to_string())??;
    Ok(job::sanitize_printer_list(Value::Array(raw))?)
}

/// The printers Chromium lists (local and connected), as `getPrintersAsync` reports them before sanitizing.
fn system_printers() -> Result<Vec<Value>, Fail> {
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let (mut needed, mut count) = (0u32, 0u32);
    // SAFETY: the first call only reports the buffer size; the second fills a buffer of that size, aligned for
    // PRINTER_INFO_2W, and `count` entries of it are read before the buffer is dropped.
    unsafe {
        let _ = EnumPrintersW(flags, PCWSTR::null(), 2, None, &mut needed, &mut count);
        if needed == 0 {
            return Ok(Vec::new());
        }
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
        let bytes = std::slice::from_raw_parts_mut(buffer.as_mut_ptr().cast::<u8>(), needed as usize);
        EnumPrintersW(flags, PCWSTR::null(), 2, Some(bytes), &mut needed, &mut count)?;
        let infos = std::slice::from_raw_parts(buffer.as_ptr().cast::<PRINTER_INFO_2W>(), count as usize);
        let default = default_printer();
        Ok(infos
            .iter()
            .map(|info| {
                let name = wide(info.pPrinterName);
                json!({
                    "isDefault": default.as_deref() == Some(name.as_str()),
                    "displayName": name,
                    "name": name,
                    "description": wide(info.pComment),
                    "status": info.Status,
                })
            })
            .collect())
    }
}

/// # Safety
/// `p` is null or a NUL-terminated UTF-16 string.
unsafe fn wide(p: PWSTR) -> String {
    if p.is_null() {
        String::new()
    } else {
        // SAFETY: per the function contract.
        unsafe { p.to_string() }.unwrap_or_default()
    }
}

fn default_printer() -> Option<String> {
    let mut len = 0u32;
    // SAFETY: the first call reports the length; the second fills a buffer of that length.
    unsafe {
        let _ = GetDefaultPrinterW(None, &mut len);
        let mut buffer = vec![0u16; len as usize];
        GetDefaultPrinterW(Some(PWSTR(buffer.as_mut_ptr())), &mut len)
            .as_bool()
            .then(|| wide(PWSTR(buffer.as_mut_ptr())))
    }
}

/// Prints the app window as main.js does: answers at once, then shows the Windows print dialog and prints what it
/// returns with backgrounds, in colour and with no margins of its own. A DEVMODE that names no paper prints on the
/// printer's default paper: WebView2 has no setting that prefers the page's `@page` size.
#[tauri::command]
pub async fn print_window<R: Runtime>(window: WebviewWindow<R>) -> Value {
    let owner = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as isize,
        Err(e) => {
            eprintln!("[Print] Lỗi khi xử lý in ấn: {e}");
            return failed(e.to_string());
        }
    };
    tauri::async_runtime::spawn(async move {
        let printed = async {
            let picks = on_sta_thread(move || ask_printer(owner, "", None, 1)).await??.ok_or("Print job canceled")?;
            let status = send_to_printer(&window, print_values(&picks, None)).await?;
            if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED {
                Ok::<_, String>(())
            } else {
                Err(format!("{status:?}"))
            }
        };
        if let Err(e) = printed.await {
            eprintln!("[Print] In thất bại hoặc bị hủy: {e}");
        }
    });
    json!({ "ok": true })
}

/// Saves the app window itself as PDF.
#[tauri::command]
pub async fn print_to_pdf<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>, filename: Option<Value>) -> Value {
    let run = async {
        let Some(path) = ask_save_path(&app, &window, filename.as_ref()).await? else {
            return Ok(failed(CANCEL_SAVE));
        };
        save_pdf(&window, &path, None).await?;
        Ok::<_, String>(json!({ "ok": true, "filePath": path }))
    };
    run.await.unwrap_or_else(|e| {
        eprintln!("[PDF] Lỗi khi xuất PDF: {e}");
        failed(e)
    })
}

#[tauri::command]
pub async fn print_html_to_pdf<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    voucher_html: Option<Value>,
    filename: Option<Value>,
    print_font_scale: Option<Value>,
    print_paper_size: Option<Value>,
) -> Value {
    let Some(html) = voucher_text(voucher_html.as_ref()) else {
        return failed("Không có nội dung chứng từ để xuất PDF");
    };
    let run = async {
        let Some(path) = ask_save_path(&app, &window, filename.as_ref()).await? else {
            return Ok(failed(CANCEL_SAVE));
        };
        let paper = job::paper_size(print_paper_size.as_ref().unwrap_or(&Value::Null));
        let page = VoucherPage::open(&app, &html, print_font_scale.as_ref(), paper).await?;
        save_pdf(&page.window, &path, Some(paper)).await?;
        Ok::<_, String>(json!({ "ok": true, "filePath": path }))
    };
    run.await.unwrap_or_else(|e| {
        eprintln!("[PDF] Lỗi khi xuất HTML sang PDF: {e}");
        failed(if has_timeout(&e) { TIMEOUT_MESSAGE.to_string() } else { e })
    })
}

#[tauri::command]
pub async fn print_html<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    voucher_html: Option<Value>,
    print_font_scale: Option<Value>,
    print_paper_size: Option<Value>,
    printer_options: Option<Value>,
) -> Value {
    let Some(html) = voucher_text(voucher_html.as_ref()) else {
        return json!({ "ok": false, "code": "PRINT_CONTENT_EMPTY", "error": "Không có nội dung chứng từ để in" });
    };
    let paper_value = print_paper_size.unwrap_or(Value::Null);
    match print_voucher(&app, &window, &html, print_font_scale.as_ref(), &paper_value, printer_options).await {
        Ok(answer) => answer,
        Err(fail) => {
            eprintln!("[Print] Lỗi khi in HTML chứng từ: {}", fail.message);
            let lower = fail.message.to_ascii_lowercase();
            if lower.contains("invalid printer settings")
                || lower.contains("invalid settings")
                || lower.contains("cancel")
            {
                let e = job::print_failure(&json!(fail.message));
                return json!({ "ok": false, "code": e.code, "error": e.message });
            }
            if has_timeout(&fail.message) {
                return json!({ "ok": false, "code": job::FAILED, "error": TIMEOUT_MESSAGE });
            }
            printer_error_result(&fail, job::FAILED, "In thất bại")
        }
    }
}

async fn print_voucher<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    html: &str,
    font_scale: Option<&Value>,
    paper_value: &Value,
    printer_options: Option<Value>,
) -> Result<Value, Fail> {
    let request = job::parse_print_request(printer_options.as_ref().unwrap_or(&Value::Null))?;
    let mut device_name = String::new();
    // As in main.js: direct printing needs an exact system printer; dialog printing goes on without one.
    if request.direct_print || !request.device_name.is_empty() {
        let resolved = match safe_printers().await {
            Ok(printers) => job::resolve_device_name(&printers, &request.to_value()).map_err(Fail::from),
            Err(fail) => Err(fail),
        };
        match resolved {
            Ok(name) => device_name = name,
            Err(fail) if request.direct_print => {
                eprintln!("[Print] Không thể xác định máy in trực tiếp: {}", fail.message);
                return Ok(printer_error_result(&fail, job::ENUMERATION_FAILED, "Không thể đọc danh sách máy in"));
            }
            Err(fail) => eprintln!("[Print] Máy in đã lưu không khả dụng; mở hộp thoại hệ thống: {}", fail.message),
        }
    }

    let paper = job::paper_size(paper_value);
    let page = VoucherPage::open(app, html, font_scale, paper).await?;
    let options = job::build_electron_print_options(json!({
        "paperSize": paper_value,
        "request": request.to_value(),
        "deviceName": device_name,
    }))?;
    let copies = options["copies"].as_u64().unwrap_or(1) as u32;

    let picks = if request.direct_print {
        Some(DialogPicks { printer: device_name.clone(), copies, ..Default::default() })
    } else {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let preselect = device_name.clone();
        on_sta_thread(move || ask_printer(owner, &preselect, Some(paper), copies)).await??
    };
    let Some(picks) = picks else {
        let e = job::print_failure(&json!("Print job canceled"));
        return Ok(json!({ "ok": false, "code": e.code, "error": e.message }));
    };

    let paper_mm = (settings::get_paper_width_mm(paper), settings::get_paper_height_mm(paper));
    let status = send_to_printer(&page.window, print_values(&picks, Some(paper_mm))).await?;
    if status != COREWEBVIEW2_PRINT_STATUS_SUCCEEDED {
        // The failure reasons Electron's print callback gives for the same outcomes.
        let reason = if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE {
            "Invalid printer settings"
        } else {
            "Print job failed"
        };
        let e = job::print_failure(&json!(reason));
        return Ok(json!({ "ok": false, "code": e.code, "error": e.message }));
    }
    Ok(json!({
        "ok": true,
        "mode": request.mode,
        "deviceName": if device_name.is_empty() { Value::Null } else { json!(device_name) },
        "pageSize": options["pageSize"],
    }))
}

/// A hidden window holding one voucher document, removed with its temp file when dropped.
struct VoucherPage<R: Runtime> {
    window: WebviewWindow<R>,
    html_path: PathBuf,
}

impl<R: Runtime> Drop for VoucherPage<R> {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.html_path);
        let _ = self.window.destroy();
    }
}

static JOB_COUNTER: AtomicU64 = AtomicU64::new(0);

impl<R: Runtime> VoucherPage<R> {
    /// main.js `prepareVoucherPrintWindow`: A5 is 560x794, A4 794x1123; the window grows to the content height
    /// (at most 16000) once the page and its images are in.
    async fn open(
        app: &AppHandle<R>,
        html: &str,
        font_scale: Option<&Value>,
        paper: &'static str,
    ) -> Result<Self, String> {
        let (width, min_height) = if paper == "A4" { (794.0, 1123.0) } else { (560.0, 794.0) };
        let job_id = JOB_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join("rd-voucher-pdf");
        let assets = dir.join("app");
        std::fs::create_dir_all(&assets).map_err(|e| e.to_string())?;
        extract_assets(app, html, &assets);
        let base_href = Url::from_directory_path(&assets).map_err(|()| "Thư mục tạm không hợp lệ".to_string())?;
        let styles = app.asset_resolver().get("styles.css".into()).and_then(|a| String::from_utf8(a.bytes).ok());
        let doc = document::build_voucher_print_document(
            html,
            font_scale.unwrap_or(&json!(1)),
            &json!(paper),
            styles.as_deref(),
            base_href.as_str(),
        );
        let millis = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
        let html_path = dir.join(format!("voucher-{millis}-{}-{job_id}.html", std::process::id()));
        std::fs::write(&html_path, doc).map_err(|e| e.to_string())?;
        let url = Url::from_file_path(&html_path).map_err(|()| "Đường dẫn tạm không hợp lệ".to_string())?;

        let (loaded_tx, loaded_rx) = oneshot::channel::<()>();
        let loaded_tx = Mutex::new(Some(loaded_tx));
        let built = WebviewWindowBuilder::new(app, format!("rd-print-{job_id}"), WebviewUrl::External(url))
            .visible(false)
            .skip_taskbar(true)
            .inner_size(width, min_height)
            .on_page_load(move |_, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    if let Some(tx) = loaded_tx.lock().ok().and_then(|mut t| t.take()) {
                        let _ = tx.send(());
                    }
                }
            })
            .build();
        let window = match built {
            Ok(window) => window,
            Err(e) => {
                let _ = std::fs::remove_file(&html_path);
                return Err(e.to_string());
            }
        };
        let page = Self { window, html_path };

        match tokio::time::timeout(PAGE_LOAD_TIMEOUT, loaded_rx).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return Err("Không tải được nội dung chứng từ (cửa sổ in đã đóng)".into()),
            Err(_) => return Err("Không tải được nội dung chứng từ (timeout)".into()),
        }
        let wait_images = format!(
            "Promise.all(Array.from(document.images).map(img => {{ if (img.complete) return Promise.resolve(); \
             return new Promise(resolve => {{ const timer = setTimeout(resolve, {IMAGE_TIMEOUT_MS}); \
             const done = () => {{ clearTimeout(timer); resolve(); }}; img.onload = done; img.onerror = done; }}); }}))"
        );
        evaluate(&page.window, &wait_images).await?;
        let height =
            evaluate(&page.window, "Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)")
                .await
                .ok()
                .and_then(|v| v.as_f64())
                .filter(|h| h.is_finite() && *h > 0.0);
        if let Some(height) = height {
            let _ = page.window.set_size(LogicalSize::new(width, (height.ceil() + 40.0).max(min_height).min(16000.0)));
        }
        Ok(page)
    }
}

/// Electron resolves the voucher's relative image paths (logo.jpg) against the app folder. The Tauri app embeds
/// its files, so each one the voucher names is written next to the document's base folder.
fn extract_assets<R: Runtime>(app: &AppHandle<R>, html: &str, dir: &Path) {
    for chunk in html.split("src=\"").skip(1) {
        let Some(src) = chunk.split('"').next() else { continue };
        let relative = src.trim_start_matches("./");
        let unsafe_path = relative.contains(':') || relative.starts_with(['/', '\\', '#']) || relative.contains("..");
        if relative.is_empty() || unsafe_path {
            continue;
        }
        let target = dir.join(relative);
        if target.exists() {
            continue;
        }
        if let Some(asset) = app.asset_resolver().get(relative.to_string()) {
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&target, asset.bytes);
        }
    }
}

type Reply<T> = Arc<Mutex<Option<oneshot::Sender<Result<T, String>>>>>;

fn send<T>(reply: &Reply<T>, value: Result<T, String>) {
    if let Some(tx) = reply.lock().ok().and_then(|mut slot| slot.take()) {
        let _ = tx.send(value);
    }
}

/// Runs `f` on the UI thread with the window's WebView2 and waits for the answer it (or its completion handler)
/// sends. An error `f` returns is the answer when nothing was sent.
async fn on_core<R: Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    f: impl FnOnce(&ICoreWebView2, Reply<T>) -> windows::core::Result<()> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    let reply: Reply<T> = Arc::new(Mutex::new(Some(tx)));
    let for_f = reply.clone();
    window
        .with_webview(move |webview| {
            // SAFETY: with_webview runs this on the UI thread that owns the WebView2 controller.
            let result = unsafe { webview.controller().CoreWebView2() }.and_then(|core| f(&core, for_f));
            if let Err(e) = result {
                send(&reply, Err(e.message()));
            }
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "WebView2 không phản hồi".to_string())?
}

/// `Runtime.evaluate` through the DevTools protocol: awaits promises and ignores the document's script CSP, which
/// `executeJavaScript` also ignores in Electron.
async fn evaluate<R: Runtime>(window: &WebviewWindow<R>, expression: &str) -> Result<Value, String> {
    let params = json!({ "expression": expression, "awaitPromise": true, "returnByValue": true }).to_string();
    let answer = on_core(window, move |core, reply: Reply<String>| {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
            send(&reply, result.map(|()| json).map_err(|e| e.message()));
            Ok(())
        }));
        // SAFETY: COM call on the UI thread; both HSTRINGs outlive it.
        unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from("Runtime.evaluate"), &HSTRING::from(params), &handler) }
    })
    .await?;
    let answer: Value = serde_json::from_str(&answer).map_err(|e| e.to_string())?;
    if let Some(details) = answer.get("exceptionDetails") {
        return Err(details["exception"]["description"].as_str().unwrap_or("Lỗi khi đọc trang in").to_string());
    }
    Ok(answer["result"]["value"].clone())
}

/// Print settings with backgrounds on and no header or footer; with a paper size, that page in portrait and no
/// margins (Electron's `pageSize` with custom zero margins; the document's `@page` margins still apply).
///
/// # Safety
/// Call on the UI thread that owns `core`.
unsafe fn print_settings(
    core: &ICoreWebView2,
    paper: Option<&str>,
) -> windows::core::Result<ICoreWebView2PrintSettings> {
    // SAFETY: per the function contract.
    unsafe {
        let environment: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
        let settings = environment.CreatePrintSettings()?;
        settings.SetShouldPrintBackgrounds(true)?;
        settings.SetShouldPrintHeaderAndFooter(false)?;
        if let Some(paper) = paper {
            settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
            settings.SetPageWidth(settings::get_paper_width_mm(paper) / 25.4)?;
            settings.SetPageHeight(settings::get_paper_height_mm(paper) / 25.4)?;
            settings.SetMarginTop(0.0)?;
            settings.SetMarginBottom(0.0)?;
            settings.SetMarginLeft(0.0)?;
            settings.SetMarginRight(0.0)?;
        }
        Ok(settings)
    }
}

async fn save_pdf<R: Runtime>(
    window: &WebviewWindow<R>,
    path: &Path,
    paper: Option<&'static str>,
) -> Result<(), String> {
    let target = HSTRING::from(path.as_os_str());
    let saved = on_core(window, move |core, reply: Reply<bool>| {
        // SAFETY: COM calls on the UI thread; `target` outlives PrintToPdf.
        unsafe {
            let settings = print_settings(core, paper)?;
            if paper.is_some() {
                settings.SetScaleFactor(PDF_FIT_SCALE)?;
            }
            let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                send(&reply, result.map(|()| ok).map_err(|e| e.message()));
                Ok(())
            }));
            core.cast::<ICoreWebView2_7>()?.PrintToPdf(&target, &settings, &handler)
        }
    })
    .await?;
    if saved {
        Ok(())
    } else {
        Err("Không tạo được file PDF".into())
    }
}

/// What a job goes out with, as the Windows print dialog returned it. Direct printing has no dialog: only the printer
/// and copies are set, and every other field leaves the job's own value.
#[derive(Debug, Clone, PartialEq, Default)]
struct DialogPicks {
    printer: String,
    copies: u32,
    /// The Collate box; `None` without a dialog.
    collate: Option<bool>,
    landscape: bool,
    grayscale: bool,
    /// Paper width and length in mm, as in portrait.
    paper_mm: Option<(f64, f64)>,
    duplex: Option<DEVMODE_DUPLEX>,
}

impl DialogPicks {
    /// The dialog's answer: its printer, its copies and Collate box (PrintDlgEx leaves both to the app when
    /// PD_USEDEVMODECOPIESANDCOLLATE is off), and the DEVMODE fields `dmFields` marks as set. `paper_mm` is the driver's
    /// size for a `dmPaperSize` code; `dmPaperWidth` and `dmPaperLength` override it, as they do for the driver.
    fn read(
        printer: String,
        copies: u32,
        collate: bool,
        dm: &DEVMODEW,
        paper_mm: impl FnOnce(i16) -> Option<(f64, f64)>,
    ) -> Self {
        let has = |field| dm.dmFields.contains(field);
        // SAFETY: the printer half of the union, which a printer's DEVMODE holds; any bits are a valid i16.
        let p = unsafe { dm.Anonymous1.Anonymous1 };
        let size = if has(DM_PAPERSIZE) { paper_mm(p.dmPaperSize) } else { None };
        let tenths = |field, value: i16| (has(field) && value > 0).then(|| f64::from(value) / 10.0);
        let width = tenths(DM_PAPERWIDTH, p.dmPaperWidth).or(size.map(|(w, _)| w));
        let length = tenths(DM_PAPERLENGTH, p.dmPaperLength).or(size.map(|(_, l)| l));
        Self {
            printer,
            copies: copies.max(if has(DM_COPIES) { p.dmCopies.max(1) as u32 } else { 1 }),
            collate: Some(collate || (has(DM_COLLATE) && dm.dmCollate == DMCOLLATE_TRUE)),
            landscape: has(DM_ORIENTATION) && p.dmOrientation == DMORIENT_LANDSCAPE as i16,
            grayscale: has(DM_COLOR) && dm.dmColor == DMCOLOR_MONOCHROME,
            paper_mm: width.zip(length),
            duplex: has(DM_DUPLEX).then_some(dm.dmDuplex),
        }
    }
}

/// The settings WebView2 prints a job with.
#[derive(Debug, Clone, PartialEq)]
struct PrintValues {
    printer: String,
    copies: i32,
    collation: COREWEBVIEW2_PRINT_COLLATION,
    color: COREWEBVIEW2_PRINT_COLOR_MODE,
    duplex: COREWEBVIEW2_PRINT_DUPLEX,
    orientation: COREWEBVIEW2_PRINT_ORIENTATION,
    /// Page width and height in inches, as in portrait; `None` prints on the printer's default paper.
    page_in: Option<(f64, f64)>,
}

/// The picks under WebView2's names, on `paper_mm` (the voucher's paper) where they name none.
fn print_values(picks: &DialogPicks, paper_mm: Option<(f64, f64)>) -> PrintValues {
    PrintValues {
        printer: picks.printer.clone(),
        copies: picks.copies.max(1) as i32,
        collation: match picks.collate {
            Some(true) => COREWEBVIEW2_PRINT_COLLATION_COLLATED,
            Some(false) => COREWEBVIEW2_PRINT_COLLATION_UNCOLLATED,
            None => COREWEBVIEW2_PRINT_COLLATION_DEFAULT,
        },
        color: if picks.grayscale {
            COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE
        } else {
            COREWEBVIEW2_PRINT_COLOR_MODE_COLOR
        },
        duplex: match picks.duplex {
            Some(DMDUP_SIMPLEX) => COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED,
            Some(DMDUP_VERTICAL) => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
            Some(DMDUP_HORIZONTAL) => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE,
            _ => COREWEBVIEW2_PRINT_DUPLEX_DEFAULT,
        },
        orientation: if picks.landscape {
            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
        } else {
            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
        },
        page_in: picks.paper_mm.or(paper_mm).map(|(width, length)| (width / 25.4, length / 25.4)),
    }
}

/// Print settings for `values`, backgrounds on and no margins of WebView2's own (the page's `@page` margins still
/// apply, as with Electron's `marginType: 'none'`).
///
/// # Safety
/// Call on the UI thread that owns `core`.
unsafe fn job_settings(
    core: &ICoreWebView2,
    values: &PrintValues,
) -> windows::core::Result<ICoreWebView2PrintSettings> {
    // SAFETY: per the function contract; the printer name outlives SetPrinterName.
    unsafe {
        let settings = print_settings(core, None)?;
        settings.SetOrientation(values.orientation)?;
        settings.SetMarginTop(0.0)?;
        settings.SetMarginBottom(0.0)?;
        settings.SetMarginLeft(0.0)?;
        settings.SetMarginRight(0.0)?;
        let more: ICoreWebView2PrintSettings2 = settings.cast()?;
        more.SetPrinterName(&HSTRING::from(values.printer.as_str()))?;
        more.SetCopies(values.copies)?;
        more.SetCollation(values.collation)?;
        more.SetColorMode(values.color)?;
        more.SetDuplex(values.duplex)?;
        match values.page_in {
            Some((width, height)) => {
                settings.SetPageWidth(width)?;
                settings.SetPageHeight(height)?;
                more.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM)?;
            }
            None => more.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_DEFAULT)?,
        }
        Ok(settings)
    }
}

async fn send_to_printer<R: Runtime>(
    window: &WebviewWindow<R>,
    values: PrintValues,
) -> Result<COREWEBVIEW2_PRINT_STATUS, String> {
    on_core(window, move |core, reply: Reply<COREWEBVIEW2_PRINT_STATUS>| {
        // SAFETY: COM calls on the UI thread.
        unsafe {
            let settings = job_settings(core, &values)?;
            let handler = PrintCompletedHandler::create(Box::new(move |result, status| {
                send(&reply, result.map(|()| status).map_err(|e| e.message()));
                Ok(())
            }));
            core.cast::<ICoreWebView2_16>()?.Print(&settings, &handler)
        }
    })
    .await
}

/// Runs `f` on a new thread with COM in a single-threaded apartment, which the Windows dialogs need.
async fn on_sta_thread<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    std::thread::spawn(move || {
        // SAFETY: initialises COM for this new thread only, undone below.
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let _ = tx.send(f());
        if com.is_ok() {
            // SAFETY: pairs the successful CoInitializeEx above on the same thread.
            unsafe { CoUninitialize() };
        }
    });
    rx.await.map_err(|_| "Hộp thoại hệ thống không phản hồi".to_string())
}

/// The Windows print dialog over `owner`, on `device_name` (the default printer when empty) with the Collate box
/// ticked. With a voucher `paper` it opens on that paper in portrait, in colour and with `copies`, as Chromium opens it
/// from Electron's print options, so a dialog left alone prints what direct printing does. `None` when cancelled.
fn ask_printer(
    owner: isize,
    device_name: &str,
    paper: Option<&str>,
    copies: u32,
) -> Result<Option<DialogPicks>, String> {
    let printer = if device_name.is_empty() { default_printer().unwrap_or_default() } else { device_name.to_string() };
    let mut dialog = PRINTDLGEXW {
        lStructSize: std::mem::size_of::<PRINTDLGEXW>() as u32,
        hwndOwner: HWND(owner as *mut _),
        Flags: PD_NOPAGENUMS | PD_NOSELECTION | PD_NOCURRENTPAGE | PD_COLLATE,
        nCopies: copies,
        nStartPage: START_PAGE_GENERAL,
        ..Default::default()
    };
    // SAFETY: the DEVNAMES and DEVMODE blocks are built and read inside the handles PrintDlgExW owns or returns, and
    // both handles are freed once read.
    unsafe {
        if !printer.is_empty() {
            dialog.hDevNames = dev_names(&printer).map_err(|e| e.message())?;
            if let Some(paper) = paper {
                match seeded_dev_mode(&printer, paper, copies) {
                    Ok(handle) => dialog.hDevMode = handle,
                    Err(e) => eprintln!("[Print] Không đặt sẵn được khổ giấy cho hộp thoại in: {}", e.message()),
                }
            }
        }
        let shown = PrintDlgExW(&mut dialog);
        let picked = match shown {
            Ok(()) if dialog.dwResultAction == PD_RESULT_PRINT => {
                read_picks(dialog.hDevNames, dialog.hDevMode, dialog.nCopies, dialog.Flags.contains(PD_COLLATE))
            }
            _ => None,
        };
        for handle in [dialog.hDevMode, dialog.hDevNames] {
            if !handle.is_invalid() {
                let _ = GlobalFree(Some(handle));
            }
        }
        shown.map_err(|e| e.message())?;
        Ok(picked)
    }
}

/// A DEVNAMES block naming only the device: `[header][""][device name]`, offsets in UTF-16 units.
///
/// # Safety
/// The returned handle belongs to the caller, who frees it with GlobalFree.
unsafe fn dev_names(device_name: &str) -> windows::core::Result<HGLOBAL> {
    let name: Vec<u16> = device_name.encode_utf16().collect();
    let header = std::mem::size_of::<DEVNAMES>() / 2;
    let units = header + 1 + name.len() + 1;
    // SAFETY: the block is `units` UTF-16 units long and every write below stays inside it.
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, units * 2)?;
        let base = GlobalLock(handle).cast::<u16>();
        let names = base.cast::<DEVNAMES>();
        (*names).wDriverOffset = header as u16;
        (*names).wOutputOffset = header as u16;
        (*names).wDeviceOffset = (header + 1) as u16;
        std::ptr::copy_nonoverlapping(name.as_ptr(), base.add(header + 1), name.len());
        let _ = GlobalUnlock(handle);
        Ok(handle)
    }
}

/// # Safety
/// `handle` is invalid or a DEVNAMES block from PrintDlgExW.
unsafe fn read_device_name(handle: HGLOBAL) -> Option<String> {
    if handle.is_invalid() {
        return None;
    }
    // SAFETY: per the function contract, the device offset points at a NUL-terminated string inside the block.
    unsafe {
        let base = GlobalLock(handle).cast::<u16>();
        if base.is_null() {
            return None;
        }
        let name = wide(PWSTR(base.add(usize::from((*base.cast::<DEVNAMES>()).wDeviceOffset))));
        let _ = GlobalUnlock(handle);
        Some(name)
    }
}

/// `printer`'s default DEVMODE set to `paper` in portrait and in colour, which the driver vets (it drops what it cannot
/// print), then to `copies`, which the Copies box shows whatever the driver can print itself.
///
/// # Safety
/// The returned handle belongs to the caller, who frees it with GlobalFree.
unsafe fn seeded_dev_mode(printer: &str, paper: &str, copies: u32) -> windows::core::Result<HGLOBAL> {
    let name = HSTRING::from(printer);
    let mut handle = PRINTER_HANDLE::default();
    // SAFETY: the DEVMODE is written inside a block of the size the driver asked for (at least a whole DEVMODEW), and
    // the block is freed on failure and the printer closed on every path.
    unsafe {
        OpenPrinterW(&name, &mut handle, None)?;
        let size = DocumentPropertiesW(None, handle, &name, None, None, 0);
        let block = match usize::try_from(size) {
            Ok(size) if size >= std::mem::size_of::<DEVMODEW>() => GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, size),
            _ => Err(windows::core::Error::from_thread()),
        };
        let seeded = block.and_then(|block| {
            let dm = GlobalLock(block).cast::<DEVMODEW>();
            let filled =
                !dm.is_null() && DocumentPropertiesW(None, handle, &name, Some(dm), None, DM_OUT_BUFFER.0) >= 0;
            let vetted = filled && {
                (*dm).dmFields =
                    ((*dm).dmFields | DM_PAPERSIZE | DM_ORIENTATION | DM_COLOR) & !(DM_PAPERWIDTH | DM_PAPERLENGTH);
                let p = &mut (*dm).Anonymous1.Anonymous1;
                p.dmPaperSize = if paper == "A4" { DMPAPER_A4 } else { DMPAPER_A5 } as i16;
                p.dmOrientation = DMORIENT_PORTRAIT as i16;
                (*dm).dmColor = DMCOLOR_COLOR;
                DocumentPropertiesW(None, handle, &name, Some(dm), Some(dm), (DM_IN_BUFFER | DM_OUT_BUFFER).0) >= 0
            };
            if vetted {
                (*dm).dmFields |= DM_COPIES;
                (*dm).Anonymous1.Anonymous1.dmCopies = copies.min(i16::MAX as u32) as i16;
                let _ = GlobalUnlock(block);
                Ok(block)
            } else {
                let error = windows::core::Error::from_thread();
                let _ = GlobalUnlock(block);
                let _ = GlobalFree(Some(block));
                Err(error)
            }
        });
        let _ = ClosePrinter(handle);
        seeded
    }
}

/// The picks in the blocks PrintDlgExW returned; `None` without a printer name.
///
/// # Safety
/// The handles are invalid or the DEVNAMES and DEVMODE blocks PrintDlgExW returned.
unsafe fn read_picks(dev_names: HGLOBAL, dev_mode: HGLOBAL, copies: u32, collate: bool) -> Option<DialogPicks> {
    // SAFETY: per the function contract; only the public part of the DEVMODE (`dmSize` bytes at most) is copied.
    unsafe {
        let printer = read_device_name(dev_names)?;
        let mut dm = DEVMODEW::default();
        let block = if dev_mode.is_invalid() { std::ptr::null_mut() } else { GlobalLock(dev_mode).cast::<DEVMODEW>() };
        if !block.is_null() {
            let size = usize::from((*block).dmSize).min(std::mem::size_of::<DEVMODEW>());
            std::ptr::copy_nonoverlapping(block.cast::<u8>(), (&mut dm as *mut DEVMODEW).cast::<u8>(), size);
            let _ = GlobalUnlock(dev_mode);
        }
        Some(DialogPicks::read(printer.clone(), copies, collate, &dm, |code| driver_paper_mm(&printer, code)))
    }
}

/// The width and length in mm (as in portrait) that `printer`'s driver gives paper `code`.
fn driver_paper_mm(printer: &str, code: i16) -> Option<(f64, f64)> {
    let name = HSTRING::from(printer);
    // SAFETY: the first call reports the count; the next two fill buffers of that many WORDs and POINTs.
    unsafe {
        let count = DeviceCapabilitiesW(&name, PCWSTR::null(), DC_PAPERS, None, None);
        let len = usize::try_from(count).ok().filter(|&len| len > 0)?;
        let (mut codes, mut sizes) = (vec![0u16; len], vec![POINT::default(); len]);
        let papers = DeviceCapabilitiesW(&name, PCWSTR::null(), DC_PAPERS, Some(PWSTR(codes.as_mut_ptr())), None);
        let lengths =
            DeviceCapabilitiesW(&name, PCWSTR::null(), DC_PAPERSIZE, Some(PWSTR(sizes.as_mut_ptr().cast())), None);
        if papers != count || lengths != count {
            return None;
        }
        let size = sizes[codes.iter().position(|&c| c as i16 == code)?];
        Some((f64::from(size.x) / 10.0, f64::from(size.y) / 10.0))
    }
}

/// main.js's save dialog: title "Lưu chứng từ PDF", Downloads/<filename || "ChungTu.pdf">, PDF filter.
async fn ask_save_path<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    filename: Option<&Value>,
) -> Result<Option<PathBuf>, String> {
    let name =
        filename.filter(|v| job::js_truthy(Some(v))).map_or_else(|| "ChungTu.pdf".to_string(), job::to_js_string);
    if let Some(dir) = std::env::var_os("RD_QC_SAVE_DIR") {
        return Ok(Some(PathBuf::from(dir).join(name)));
    }
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    on_sta_thread(move || save_dialog(owner, &downloads, &name).map_err(|e| e.message())).await?
}

fn save_dialog(owner: isize, folder: &Path, name: &str) -> windows::core::Result<Option<PathBuf>> {
    // SAFETY: COM calls on the STA thread `on_sta_thread` set up; the path string is freed after it is copied.
    unsafe {
        let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetTitle(&HSTRING::from("Lưu chứng từ PDF"))?;
        dialog.SetFileName(&HSTRING::from(name))?;
        let (label, spec) = (HSTRING::from("PDF Files"), HSTRING::from("*.pdf"));
        dialog
            .SetFileTypes(&[COMDLG_FILTERSPEC { pszName: PCWSTR(label.as_ptr()), pszSpec: PCWSTR(spec.as_ptr()) }])?;
        dialog.SetDefaultExtension(&HSTRING::from("pdf"))?;
        if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(folder.as_os_str()), None) {
            dialog.SetFolder(&item)?;
        }
        match dialog.Show(Some(HWND(owner as *mut _))) {
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => return Ok(None),
            shown => shown?,
        }
        let chosen = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = wide(chosen);
        CoTaskMemFree(Some(chosen.0 as *const _));
        Ok(Some(PathBuf::from(path)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Gdi::{DEVMODEW_0_0, DEVMODE_FIELD_FLAGS};

    #[test]
    fn errors_keep_known_codes_and_trim_messages() {
        let coded = Fail::from(job::PrinterJobError { code: job::NO_PRINTERS, message: " Không có ".into() });
        assert_eq!(
            printer_error_result(&coded, job::ENUMERATION_FAILED, "x"),
            json!({ "ok": false, "code": "NO_PRINTERS", "error": "Không có" })
        );
        let plain = Fail::from("   ");
        assert_eq!(
            printer_error_result(&plain, job::FAILED, "In thất bại"),
            json!({ "ok": false, "code": "PRINT_FAILED", "error": "In thất bại" })
        );
    }

    #[test]
    fn voucher_text_follows_main_js_emptiness() {
        assert_eq!(voucher_text(None), None);
        assert_eq!(voucher_text(Some(&json!(""))), None);
        assert_eq!(voucher_text(Some(&json!(" \n "))), None);
        assert_eq!(voucher_text(Some(&json!(0))), None);
        assert_eq!(voucher_text(Some(&json!("<p>x</p>"))).as_deref(), Some("<p>x</p>"));
        assert_eq!(voucher_text(Some(&json!(5))).as_deref(), Some("5"));
    }

    #[test]
    fn dev_names_round_trip() {
        // SAFETY: the handle comes from dev_names and is freed here.
        unsafe {
            let handle = dev_names("Máy in A5").expect("alloc");
            assert_eq!(read_device_name(handle).as_deref(), Some("Máy in A5"));
            let _ = GlobalFree(Some(handle));
        }
    }

    const A4_MM: (f64, f64) = (210.0, 297.0);
    const A5_MM: (f64, f64) = (148.0, 210.0);

    fn inches((width, length): (f64, f64)) -> Option<(f64, f64)> {
        Some((width / 25.4, length / 25.4))
    }

    /// A driver that lists A4 and A5 only.
    fn driver(code: i16) -> Option<(f64, f64)> {
        match code as u32 {
            DMPAPER_A4 => Some(A4_MM),
            DMPAPER_A5 => Some(A5_MM),
            _ => None,
        }
    }

    fn dev_mode(fields: DEVMODE_FIELD_FLAGS, printer: DEVMODEW_0_0) -> DEVMODEW {
        let mut dm = DEVMODEW { dmFields: fields, ..Default::default() };
        dm.Anonymous1.Anonymous1 = printer;
        dm
    }

    #[test]
    fn direct_printing_keeps_the_voucher_paper_in_portrait_and_colour() {
        let direct = DialogPicks { printer: "Máy in A5".into(), copies: 2, ..Default::default() };
        assert_eq!(
            print_values(&direct, Some(A5_MM)),
            PrintValues {
                printer: "Máy in A5".into(),
                copies: 2,
                collation: COREWEBVIEW2_PRINT_COLLATION_DEFAULT,
                color: COREWEBVIEW2_PRINT_COLOR_MODE_COLOR,
                duplex: COREWEBVIEW2_PRINT_DUPLEX_DEFAULT,
                orientation: COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
                page_in: inches(A5_MM),
            }
        );
    }

    #[test]
    fn a_dialog_left_alone_prints_what_direct_printing_does() {
        // The DEVMODE ask_printer seeds, as the dialog returns it when the user only presses Print.
        let mut seeded = dev_mode(
            DM_PAPERSIZE | DM_ORIENTATION | DM_COLOR | DM_COPIES,
            DEVMODEW_0_0 {
                dmPaperSize: DMPAPER_A5 as i16,
                dmOrientation: DMORIENT_PORTRAIT as i16,
                dmCopies: 1,
                ..Default::default()
            },
        );
        seeded.dmColor = DMCOLOR_COLOR;
        let picks = DialogPicks::read("Máy in A5".into(), 2, true, &seeded, driver);
        let direct = DialogPicks { printer: "Máy in A5".into(), copies: 2, ..Default::default() };
        assert_eq!(
            print_values(&picks, Some(A5_MM)),
            PrintValues { collation: COREWEBVIEW2_PRINT_COLLATION_COLLATED, ..print_values(&direct, Some(A5_MM)) }
        );
    }

    #[test]
    fn dialog_picks_reach_the_print_settings() {
        let mut dm = dev_mode(
            DM_PAPERSIZE | DM_ORIENTATION | DM_DUPLEX | DM_COLOR,
            DEVMODEW_0_0 {
                dmPaperSize: DMPAPER_A4 as i16,
                dmOrientation: DMORIENT_LANDSCAPE as i16,
                ..Default::default()
            },
        );
        dm.dmDuplex = DMDUP_VERTICAL;
        dm.dmColor = DMCOLOR_MONOCHROME;
        let picks = DialogPicks::read("HP".into(), 3, false, &dm, driver);
        assert_eq!(
            print_values(&picks, Some(A5_MM)),
            PrintValues {
                printer: "HP".into(),
                copies: 3,
                collation: COREWEBVIEW2_PRINT_COLLATION_UNCOLLATED,
                color: COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE,
                duplex: COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
                orientation: COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
                page_in: inches(A4_MM),
            }
        );
    }

    #[test]
    fn duplex_binding_follows_the_long_edge_rule() {
        for (dm_duplex, expected) in [
            (DMDUP_SIMPLEX, COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED),
            (DMDUP_VERTICAL, COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE),
            (DMDUP_HORIZONTAL, COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE),
        ] {
            let mut dm = dev_mode(DM_DUPLEX, DEVMODEW_0_0::default());
            dm.dmDuplex = dm_duplex;
            assert_eq!(print_values(&DialogPicks::read("HP".into(), 1, false, &dm, driver), None).duplex, expected);
        }
    }

    #[test]
    fn paper_width_and_length_override_the_paper_code() {
        let read = |fields, printer| DialogPicks::read("POS".into(), 1, false, &dev_mode(fields, printer), driver);
        let custom = DEVMODEW_0_0 { dmPaperSize: 256, dmPaperWidth: 800, dmPaperLength: 2000, ..Default::default() };
        assert_eq!(read(DM_PAPERSIZE | DM_PAPERWIDTH | DM_PAPERLENGTH, custom).paper_mm, Some((80.0, 200.0)));
        let shorter = DEVMODEW_0_0 { dmPaperSize: DMPAPER_A4 as i16, dmPaperLength: 1485, ..Default::default() };
        assert_eq!(read(DM_PAPERSIZE | DM_PAPERLENGTH, shorter).paper_mm, Some((210.0, 148.5)));
        let unknown = DEVMODEW_0_0 { dmPaperSize: 256, ..Default::default() };
        assert_eq!(read(DM_PAPERSIZE, unknown).paper_mm, None);
    }

    #[test]
    fn fields_the_dialog_did_not_mark_keep_the_job_values() {
        let mut dm = dev_mode(
            DEVMODE_FIELD_FLAGS(0),
            DEVMODEW_0_0 {
                dmPaperSize: DMPAPER_A4 as i16,
                dmOrientation: DMORIENT_LANDSCAPE as i16,
                dmCopies: 5,
                ..Default::default()
            },
        );
        dm.dmDuplex = DMDUP_VERTICAL;
        dm.dmColor = DMCOLOR_MONOCHROME;
        dm.dmCollate = DMCOLLATE_TRUE;
        let picks = DialogPicks::read("HP".into(), 1, false, &dm, driver);
        assert_eq!(picks, DialogPicks { printer: "HP".into(), copies: 1, collate: Some(false), ..Default::default() });
        assert_eq!(print_values(&picks, Some(A5_MM)).page_in, inches(A5_MM));
        // A report has no paper of its own, so it goes on the printer's default paper.
        assert_eq!(print_values(&picks, None).page_in, None);
    }

    #[test]
    fn copies_and_collation_come_from_the_dialog_or_its_devmode() {
        let mut dm = dev_mode(DM_COPIES | DM_COLLATE, DEVMODEW_0_0 { dmCopies: 4, ..Default::default() });
        dm.dmCollate = DMCOLLATE_TRUE;
        let kept_by_driver = DialogPicks::read("HP".into(), 1, false, &dm, driver);
        assert_eq!((kept_by_driver.copies, kept_by_driver.collate), (4, Some(true)));
        let left_to_app = DialogPicks::read("HP".into(), 2, true, &DEVMODEW::default(), driver);
        assert_eq!((left_to_app.copies, left_to_app.collate), (2, Some(true)));
    }

    /// Seeds a real driver's DEVMODE and reads it back the way ask_printer reads the dialog's answer.
    #[test]
    #[ignore = "needs the Microsoft Print to PDF printer"]
    fn seeded_dev_mode_reads_back_as_the_voucher_paper() {
        const PRINTER: &str = "Microsoft Print to PDF";
        // SAFETY: both handles come from the helpers under test and are freed here.
        unsafe {
            let names = dev_names(PRINTER).expect("DEVNAMES");
            let mode = seeded_dev_mode(PRINTER, "A5", 2).expect("DEVMODE");
            let seeded = read_picks(names, mode, 1, true).expect("picks");
            assert_eq!(
                (seeded.printer.as_str(), seeded.copies, seeded.paper_mm, seeded.landscape, seeded.grayscale),
                (PRINTER, 2, Some(A5_MM), false, false)
            );
            // The user picks A4 landscape in the dialog.
            let dm = GlobalLock(mode).cast::<DEVMODEW>();
            (*dm).Anonymous1.Anonymous1.dmPaperSize = DMPAPER_A4 as i16;
            (*dm).Anonymous1.Anonymous1.dmOrientation = DMORIENT_LANDSCAPE as i16;
            let _ = GlobalUnlock(mode);
            let picked = read_picks(names, mode, 1, true).expect("picks");
            assert_eq!((picked.paper_mm, picked.landscape), (Some(A4_MM), true));
            for handle in [names, mode] {
                let _ = GlobalFree(Some(handle));
            }
        }
    }
}
