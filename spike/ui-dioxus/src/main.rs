//! S2 spike: the "Quỹ tiền Thu/Chi" list in Dioxus desktop, on a copy of the real DB. No network, no sync code.
//!
//!   rd-spike-dioxus                  open the window
//!   rd-spike-dioxus --parity <combos.json> <out.json>   write filter results for qc/compare-parity.js

mod cash;
mod data;
mod shell;

use cash::{format_vnd, CashBook, Filter, Fund, TypeFilter, ITEMS_PER_PAGE};
use dioxus::desktop::{Config, LogicalSize, WindowBuilder};
use dioxus::prelude::*;
use std::sync::OnceLock;

static BOOK: OnceLock<CashBook> = OnceLock::new();

fn book() -> &'static CashBook {
    BOOK.get().expect("book loaded")
}

fn main() {
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64() * 1e3;
    let loaded = data::load().unwrap_or_else(|e| panic!("load failed: {e}"));
    println!(r#"{{"spike":"startup","processStartEpochMs":{started:.1},"load":{}}}"#, loaded.timings);
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--parity") {
        write_parity(&loaded.book, &args[2], &args[3]);
        return;
    }
    BOOK.set(loaded.book).ok();

    let env_num = |k: &str, d: f64| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let window = WindowBuilder::new()
        .with_title("RD - Quỹ tiền (Dioxus spike)")
        .with_inner_size(LogicalSize::new(env_num("RD_SPIKE_WIDTH", 1600.0), env_num("RD_SPIKE_HEIGHT", 900.0)));
    let mut cfg = Config::new()
        .with_window(window)
        .with_menu(None)
        .with_custom_index(shell::index_html())
        .with_root_name("view-cash")
        .with_custom_protocol("rd", |_id, req| shell::serve(req.uri().path()))
        .with_data_directory(
            std::env::var("RD_SPIKE_WEBVIEW_DIR").map(std::path::PathBuf::from).unwrap_or_else(|_| std::env::temp_dir().join("rd-spike-dioxus-webview")),
        );
    // The QC runner drives the page over CDP (screenshots, real wheel and key input). Off unless asked.
    if let Ok(port) = std::env::var("RD_SPIKE_CDP_PORT") {
        cfg = cfg.with_windows_browser_args(format!("--remote-debugging-port={port}"));
    }
    dioxus::LaunchBuilder::new().with_cfg(cfg).launch(App);
}

// Ctrl+F focuses and selects the search box, like initCtrlFShortcut in js/ui-interactions.js. Dioxus has no
// document-level key event in RSX, so the listener is installed with eval.
const CTRL_F_JS: &str = r#"
document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
    var tag = document.activeElement ? document.activeElement.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    var input = document.getElementById('cash-search-input');
    if (!input) return;
    e.preventDefault();
    input.focus();
    input.select();
  }
});
"#;

#[component]
fn App() -> Element {
    let book = book();
    let mut filter = use_signal(Filter::default);
    let mut page = use_signal(|| 1usize);
    let mut page_size = use_signal(|| ITEMS_PER_PAGE);
    // Bumped on every input so the QC probe sees a DOM change even when the result is identical.
    let mut generation = use_signal(|| 0u64);
    use_effect(|| {
        document::eval(CTRL_F_JS);
    });

    let list = use_memo(move || book.filter(&filter.read()));

    let mut set_filter = move |f: &dyn Fn(&mut Filter)| {
        f(&mut filter.write());
        page.set(1);
        generation += 1;
    };

    let list = list.read();
    let fund = filter.read().fund;
    let (receipts, payments) = book.totals(&list, fund);
    let total = list.len();
    let size = page_size();
    let total_pages = total.div_ceil(size).max(1);
    let current = page().clamp(1, total_pages);
    let start = (current - 1) * size;
    let end = (start + size).min(total);
    let info = if total > 0 {
        format!("Hiển thị {} - {} trong số {} chứng từ (Trang {}/{})", start + 1, end, total, current, total_pages)
    } else {
        "Hiển thị 0 - 0 trong số 0 chứng từ".to_string()
    };
    // The DB holds 3,595 cash vouchers; the 5,000-row stress view repeats them, like qc/js-scenario.js does for JS.
    let shown: Vec<usize> = if size > ITEMS_PER_PAGE && size > total && total > 0 { list.iter().copied().cycle().take(size).collect() } else { list[start..end].to_vec() };
    let from = filter.read().from.clone();
    let to = filter.read().to.clone();

    rsx! {
        Kpis {}
        div { class: "actions-bar", style: "margin-bottom: 20px;", "data-gen": "{generation}",
            div { style: "display: flex; align-items: center; gap: 12px; flex-wrap: nowrap;",
                div { class: "search-input-wrapper", style: "min-width: 200px;",
                    svg { class: "search-icon-svg", fill: "none", stroke: "currentColor", view_box: "0 0 24 24",
                        path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "2.5", d: "M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" }
                    }
                    // Uncontrolled like the JS input: no value binding, so the IME composition is never overwritten.
                    input { r#type: "text", id: "cash-search-input", class: "search-input",
                        style: "height: 36px; padding-top: 0; padding-bottom: 0; font-size: 13px;",
                        placeholder: "Tìm số CT, đối tượng, lý do...",
                        "aria-label": "Tìm số CT, đối tượng, lý do...",
                        oninput: move |e| set_filter(&|f| f.query = e.value()),
                    }
                }
                select { id: "cash-type-filter", class: "form-control",
                    style: "height: 36px; padding: 4px 12px; font-size: 13px; font-weight: 500; border-radius: var(--radius-md); border: 1px solid var(--border-color); background: var(--bg-secondary); color: var(--text-primary); outline: none; min-width: 140px;",
                    onchange: move |e| set_filter(&|f| f.kind = TypeFilter::parse(&e.value())),
                    option { value: "all", "Tất cả chứng từ" }
                    option { value: "receipt", "Phiếu Thu" }
                    option { value: "payment", "Phiếu Chi" }
                    option { value: "needsReview", "Cần rà soát" }
                    option { value: "general_journal", "Phiếu kế toán" }
                }
                select { id: "cash-method-filter", class: "form-control",
                    style: "height: 36px; padding: 4px 12px; font-size: 13px; font-weight: 500; border-radius: var(--radius-md); border: 1px solid var(--border-color); background: var(--bg-secondary); color: var(--text-primary); outline: none; min-width: 130px;",
                    onchange: move |e| set_filter(&|f| f.fund = Fund::parse(&e.value())),
                    option { value: "all", "Tất cả quỹ" }
                    option { value: "111", "Tiền mặt (111)" }
                    option { value: "112", "Ngân hàng (112)" }
                }
                div { class: "filter-bar",
                    span { class: "filter-bar-label", "Từ:" }
                    DateBox { id: "search-cash-from", value: from, on_change: move |v: String| set_filter(&|f| f.from = v.clone()) }
                    span { class: "filter-bar-divider", "|" }
                    span { class: "filter-bar-label", "Đến:" }
                    DateBox { id: "search-cash-to", value: to, on_change: move |v: String| set_filter(&|f| f.to = v.clone()) }
                    button { class: "filter-bar-clear", title: "Xóa bộ lọc ngày",
                        onclick: move |_| set_filter(&|f| { f.from.clear(); f.to.clear(); }),
                        svg { fill: "none", stroke: "currentColor", stroke_width: "2.5", view_box: "0 0 24 24", class: "icon-xs",
                            path { stroke_linecap: "round", stroke_linejoin: "round", d: "M6 18L18 6M6 6l12 12" }
                        }
                    }
                }
                // Spike-only: lets the QC runner switch to 5,000 rows per page.
                select { id: "spike-page-size", style: "display: none;",
                    onchange: move |e| { page_size.set(e.value().parse().unwrap_or(ITEMS_PER_PAGE)); page.set(1); generation += 1; },
                    option { value: "50", "50" }
                    option { value: "5000", "5000" }
                }
            }
            ActionButtons {}
        }
        div { class: "vdp-split",
        div { class: "vdp-grid",
        div { class: "table-card",
            div { class: "card-header-bar",
                style: "padding: 10px 20px; border-bottom: 1px solid var(--border-color); background-color: var(--bg-tertiary); justify-content: space-between; display: flex; align-items: center;",
                span { class: "card-title", id: "cash-pagination-info", style: "font-size: 13px; font-weight: 600; color: var(--text-secondary);", "{info}" }
                div { id: "cash-filtered-totals", class: "cash-filtered-totals", "aria-live": "polite", "aria-label": "Tổng tiền theo bộ lọc",
                    span { class: "cash-filtered-total cash-filtered-total--receipt",
                        "Tổng Phiếu Thu: "
                        strong { id: "cash-filtered-receipt-total", class: "font-numeric", "{format_vnd(receipts)}" }
                    }
                    span { class: "cash-filtered-total cash-filtered-total--payment",
                        "Tổng Phiếu Chi: "
                        strong { id: "cash-filtered-payment-total", class: "font-numeric", "{format_vnd(payments)}" }
                    }
                }
                div { class: "vdp-bar-tools",
                    button { r#type: "button", class: "vdp-toggle", "aria-pressed": "false", "Xem phiếu bên cạnh" }
                }
            }
            div { class: "table-responsive",
                table { class: "data-table table-striped animate-rows", "data-vdp-list": "cash-table-body",
                    thead {
                        tr {
                            th { style: "width: 30px; text-align: center;", input { r#type: "checkbox", id: "check-all-cash" } }
                            th { "Ngày hạch toán" }
                            th { "Ngày chứng từ" }
                            th { "Số chứng từ" }
                            th { "Đối tượng" }
                            th { "Diễn giải / Lý do thu chi" }
                            th { style: "text-align: right;", "Số tiền (đ)" }
                            th { "Loại chứng từ" }
                            th { "Quỹ tiền" }
                            th { style: "width: 120px; text-align: center;", "In mẫu" }
                        }
                    }
                    tbody { id: "cash-table-body",
                        if total == 0 {
                            EmptyState {}
                        }
                        for (pos, &i) in shown.iter().enumerate() {
                            Row { key: "{i}:{pos / total.max(1)}", index: i }
                        }
                    }
                }
            }
            Pager { current, total_pages, start, end, total, on_page: move |p| { page.set(p); generation += 1; } }
        }
        // Closing the wrappers the JS voucher pane adds (js/modules/voucher-detail-pane.js mount); the pane itself is
        // not ported, so it stays closed.
        }
        aside { class: "vdp-pane", "aria-label": "Phiếu đang chọn", "aria-live": "polite" }
        }
    }
}

const CALENDAR_ICON: &str = "M16 2v4M8 2v4M3 10h18";

/// The JS wraps filter date inputs in `.rdp-wrapper` with a `.rdp-display` (js/ui-framework.js wrapDateInput) and
/// opens its own calendar. Here the native input sits transparent over the display, so a click opens the
/// WebView2 date picker; porting the JS calendar popup is E1 work.
#[component]
fn DateBox(id: &'static str, value: String, on_change: EventHandler<String>) -> Element {
    let shown = value.split('-').rev().collect::<Vec<_>>().join("/");
    rsx! {
        div { class: "rdp-wrapper", style: "position: relative;",
            input { r#type: "date", id, class: "form-control-date filter-bar-input", value: "{value}",
                style: "position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer;",
                onchange: move |e| on_change.call(e.value()) }
            div { class: if value.is_empty() { "rdp-display empty" } else { "rdp-display" },
                svg { width: "13", height: "13", fill: "none", stroke: "currentColor", stroke_width: "2", view_box: "0 0 24 24",
                    rect { x: "3", y: "4", width: "18", height: "18", rx: "2" }
                    path { d: CALENDAR_ICON }
                }
                if value.is_empty() {
                    " "
                    span { style: "opacity:0.5", "Chọn ngày" }
                } else {
                    " {shown}"
                }
            }
        }
    }
}

#[component]
fn Kpis() -> Element {
    let book = book();
    let card = |accent: &'static str, label: &'static str, id: &'static str, value: f64, trend: &'static str, d: &'static str| {
        rsx! {
            div { class: "kpi-card", style: "--card-accent: {accent}",
                div { class: "kpi-info",
                    span { class: "kpi-label", "{label}" }
                    span { id: "{id}", class: "kpi-value font-numeric", "{format_vnd(value)}" }
                    span { class: "kpi-trend", "{trend}" }
                }
                div { class: "kpi-icon-wrapper",
                    svg { fill: "none", stroke: "currentColor", view_box: "0 0 24 24",
                        path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "2.5", d: "{d}" }
                    }
                }
            }
        }
    };
    rsx! {
        div { class: "kpi-grid",
            {card("var(--color-success)", "Số dư Tiền mặt (TK 111)", "cash-kpi-cash", book.balance111, "Tiền mặt tại quỹ",
                "M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z")}
            {card("var(--color-info)", "Số dư Tiền gửi NH (TK 112)", "cash-kpi-bank", book.balance112, "Tiền gửi ngân hàng",
                "M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z")}
            {card("var(--color-primary)", "Tổng thu tiền trong kỳ", "cash-kpi-receipts", book.total_receipts, "Phiếu thu & Khoản thu",
                "M13 7h8m0 0v8m0-8l-8 8-4-4-6 6")}
            {card("var(--color-warning)", "Tổng chi tiền trong kỳ", "cash-kpi-payments", book.total_payments, "Phiếu chi & Khoản chi",
                "M13 17h8m0 0V9m0 8l-8-8-4 4-6-6")}
        }
    }
}

const BTN: &str = "height: 36px; padding: 0 14px; font-size: 13px; font-weight: 500; border-color: var(--border-color); color: var(--text-primary); background-color: var(--bg-secondary); display: inline-flex; align-items: center; gap: 6px; border-radius: var(--radius-md); cursor: pointer; transition: all 0.2s;";

#[component]
fn ActionButtons() -> Element {
    rsx! {
        div { style: "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;",
            button { class: "btn btn-secondary", style: BTN,
                svg { fill: "none", stroke: "currentColor", stroke_width: "2", view_box: "0 0 24 24", style: "width: 16px; height: 16px;",
                    path { stroke_linecap: "round", stroke_linejoin: "round", d: "M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" }
                }
                "Nhập Excel"
            }
            button { class: "btn btn-secondary", style: BTN,
                svg { fill: "none", stroke: "currentColor", stroke_width: "2", view_box: "0 0 24 24", style: "width: 16px; height: 16px;",
                    path { stroke_linecap: "round", stroke_linejoin: "round", d: "M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" }
                }
                "Xuất Excel"
            }
            button { class: "btn btn-primary",
                style: "height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; border-radius: var(--radius-md); box-shadow: 0 4px 10px rgba(16, 185, 129, 0.25); cursor: pointer; transition: all 0.2s;",
                "+ Lập Phiếu Thu"
            }
            button { class: "btn btn-primary",
                style: "height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600; background-color: var(--color-warning); border-color: var(--color-warning); box-shadow: 0 4px 10px rgba(245, 158, 11, 0.25); cursor: pointer; transition: all 0.2s;",
                "+ Lập Phiếu Chi"
            }
            button { class: "btn btn-secondary", title: "Phiếu kế toán tổng hợp: bút toán Nợ/Có tự do",
                style: "height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600;",
                "+ Phiếu kế toán"
            }
        }
    }
}

#[component]
fn EmptyState() -> Element {
    rsx! {
        tr {
            td { colspan: "10",
                div { class: "empty-state",
                    svg { class: "empty-state-icon", fill: "none", stroke: "currentColor", view_box: "0 0 24 24",
                        path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "1.5",
                            d: "M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" }
                    }
                    div { class: "empty-state-title", "Không tìm thấy chứng từ nào" }
                    div { class: "empty-state-desc", "Nhấn \"Lập Phiếu Thu\" hoặc \"Lập Phiếu Chi\" để thêm chứng từ" }
                }
            }
        }
    }
}

const ICON_BTN: &str = "background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-sm); width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s;";

#[component]
fn Row(index: usize) -> Element {
    let r = book().vouchers[index].row();
    rsx! {
        tr { class: "clickable-row", "data-type": "voucher", "data-subtype": "{r.kind}", "data-id": "{r.id}",
            td { style: "text-align: center;",
                if r.native { input { r#type: "checkbox", class: "cash-checkbox", value: "{r.id}" } }
            }
            td { "{r.date}" }
            td { "{r.date}" }
            td { style: "font-weight:bold; color:var(--color-primary);", "{r.id}" }
            td {
                if let Some(name) = &r.partner {
                    a { href: "#", style: "color:inherit; text-decoration:underline; cursor:pointer;", "{name}" }
                }
            }
            td { class: "cell-clip", title: "{r.description}", "{r.description}" }
            td { style: "text-align:right; font-weight:700;", class: "font-numeric", "{r.amount}" }
            td { span { class: "badge {r.badge}", "{r.type_label}" } }
            td { "{r.fund_label}" }
            td { style: "text-align:center;",
                div { style: "display:flex; justify-content:center; gap:6px;",
                    button { class: "print-btn", title: "Xem và In mẫu chứng từ", style: "{ICON_BTN} color: var(--color-success);",
                        svg { fill: "none", stroke: "currentColor", view_box: "0 0 24 24", style: "width:16px; height:16px;",
                            path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "2",
                                d: "M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" }
                        }
                    }
                    if r.editable {
                        button { class: "edit-btn", title: "Chỉnh sửa phiếu", style: "{ICON_BTN} color: var(--color-primary);",
                            svg { fill: "none", stroke: "currentColor", view_box: "0 0 24 24", style: "width:16px; height:16px;",
                                path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "2.5",
                                    d: "M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" }
                            }
                        }
                    }
                    if r.native {
                        button { class: "trash-btn", title: "Xóa và Hủy ghi sổ chứng từ", style: "{ICON_BTN} color: var(--color-danger);",
                            svg { fill: "none", stroke: "currentColor", view_box: "0 0 24 24", style: "width:16px; height:16px;",
                                path { stroke_linecap: "round", stroke_linejoin: "round", stroke_width: "2",
                                    d: "M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" }
                            }
                        }
                    }
                }
            }
        }
    }
}

const PAGE_BTN: &str = "padding: 4px 10px; font-size: 12px;";

#[component]
fn Pager(current: usize, total_pages: usize, start: usize, end: usize, total: usize, on_page: EventHandler<usize>) -> Element {
    if total_pages <= 1 {
        return rsx! {
            div { id: "cash-pagination-controls",
                style: "padding: 12px 20px; border-top: 1px solid var(--border-color); background-color: var(--bg-tertiary); display: none; justify-content: space-between; align-items: center; gap: 10px;" }
        };
    }
    let first = current.saturating_sub(2).max(1);
    let last = (current + 2).min(total_pages);
    rsx! {
        div { id: "cash-pagination-controls",
            style: "padding: 12px 20px; border-top: 1px solid var(--border-color); background-color: var(--bg-tertiary); display: flex; justify-content: space-between; align-items: center; gap: 10px;",
            span { style: "font-size: 12px; color: var(--text-secondary); font-weight: 500;",
                "Hiển thị {start + 1} - {end} của {total} chứng từ"
            }
            div { style: "display: flex; gap: 4px; align-items: center;",
                button { class: "btn btn-secondary btn-sm", disabled: current == 1, style: "{PAGE_BTN} font-weight: 500;", onclick: move |_| on_page.call(1), "« Đầu" }
                button { class: "btn btn-secondary btn-sm", disabled: current == 1, style: "{PAGE_BTN} font-weight: 500;", onclick: move |_| on_page.call(current - 1), "‹ Trước" }
                if first > 1 { span { style: "color: var(--text-secondary); padding: 0 4px; font-size: 12px;", "..." } }
                for p in first..=last {
                    button { key: "{p}", class: if p == current { "btn btn-success btn-sm" } else { "btn btn-secondary btn-sm" },
                        style: if p == current { format!("{PAGE_BTN} font-weight: 800;") } else { format!("{PAGE_BTN} font-weight: normal;") },
                        onclick: move |_| on_page.call(p), "{p}" }
                }
                if last < total_pages { span { style: "color: var(--text-secondary); padding: 0 4px; font-size: 12px;", "..." } }
                button { class: "btn btn-secondary btn-sm", disabled: current == total_pages, style: "{PAGE_BTN} font-weight: 500;", onclick: move |_| on_page.call(current + 1), "Sau ›" }
                button { class: "btn btn-secondary btn-sm", disabled: current == total_pages, style: "{PAGE_BTN} font-weight: 500;", onclick: move |_| on_page.call(total_pages), "Cuối »" }
            }
        }
    }
}

/// Same combos as qc/js-scenario.js; qc/compare-parity.js diffs the two outputs.
fn write_parity(book: &CashBook, combos_path: &str, out_path: &str) {
    let combos: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(combos_path).unwrap()).unwrap();
    let mut out = serde_json::Map::new();
    let s = |c: &serde_json::Value, k: &str| c.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    for c in combos.as_array().unwrap() {
        let f = Filter {
            query: s(c, "q"),
            kind: TypeFilter::parse(&s(c, "type")),
            fund: Fund::parse(&s(c, "method")),
            from: s(c, "from"),
            to: s(c, "to"),
        };
        let t = std::time::Instant::now();
        let list = book.filter(&f);
        let filter_ms = t.elapsed().as_secs_f64() * 1e3;
        let (r, p) = book.totals(&list, f.fund);
        let rows: Vec<serde_json::Value> = list
            .iter()
            .take(ITEMS_PER_PAGE)
            .map(|&i| {
                let r = book.vouchers[i].row();
                serde_json::json!([r.date, r.date, r.id, r.partner.unwrap_or_default(), r.description, r.amount, r.type_label, r.fund_label])
            })
            .collect();
        out.insert(
            s(c, "name"),
            serde_json::json!({
                "count": list.len(),
                "ids": list.iter().map(|&i| book.vouchers[i].id.clone()).collect::<Vec<_>>(),
                "receipts": format_vnd(r), "payments": format_vnd(p), "rows": rows, "filterMs": filter_ms,
            }),
        );
    }
    out.insert(
        "_kpi".into(),
        serde_json::json!([format_vnd(book.balance111), format_vnd(book.balance112), format_vnd(book.total_receipts), format_vnd(book.total_payments)]),
    );
    std::fs::write(out_path, serde_json::to_string_pretty(&out).unwrap()).unwrap();
}
