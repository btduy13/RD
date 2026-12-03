//! The cash screen markup. Class names, ids and inline styles are copied from `index.html` (`#view-cash`)
//! and `renderCashTable` in js/modules/cash.js so that the repo's styles.css applies unchanged.

use cash_core::{display_date, format_vnd, page_bounds, row_view, Fund, TypeFilter, Voucher};
use leptos::prelude::*;

use crate::{bridge, Cash};

const ICON_BTN: &str = "background-color: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-sm); width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: all 0.2s;";

#[component]
pub fn CashView(cash: Cash) -> impl IntoView {
    view! {
        <KpiGrid cash />
        <ActionsBar cash />
        <div class="table-card">
            <div
                class="card-header-bar"
                style="padding: 10px 20px; border-bottom: 1px solid var(--border-color); background-color: var(--bg-tertiary); justify-content: space-between; display: flex; align-items: center;"
            >
                <span class="card-title" id="cash-pagination-info" style="font-size: 13px; font-weight: 600; color: var(--text-secondary);">
                    {move || {
                        let r = cash.filtered.get();
                        let total = r.ids.len();
                        let p = page_bounds(total, cash.per_page.get(), cash.page.get());
                        if total > 0 {
                            format!(
                                "Hiển thị {} - {} trong số {} chứng từ (Trang {}/{})",
                                p.start + 1,
                                p.end,
                                total,
                                p.page,
                                p.total_pages
                            )
                        } else {
                            "Hiển thị 0 - 0 trong số 0 chứng từ".to_string()
                        }
                    }}
                </span>
                <div id="cash-filtered-totals" class="cash-filtered-totals" aria-live="polite" aria-label="Tổng tiền theo bộ lọc">
                    <span class="cash-filtered-total cash-filtered-total--receipt">
                        "Tổng Phiếu Thu: "
                        <strong id="cash-filtered-receipt-total" class="font-numeric">
                            {move || format_vnd(cash.filtered.get().receipts)}
                        </strong>
                    </span>
                    <span class="cash-filtered-total cash-filtered-total--payment">
                        "Tổng Phiếu Chi: "
                        <strong id="cash-filtered-payment-total" class="font-numeric">
                            {move || format_vnd(cash.filtered.get().payments)}
                        </strong>
                    </span>
                </div>
            </div>
            <div class="table-responsive">
                <table class="data-table table-striped animate-rows">
                    <thead>
                        <tr>
                            <th style="width: 30px; text-align: center;">
                                <input type="checkbox" id="check-all-cash" />
                            </th>
                            <th>"Ngày hạch toán"</th>
                            <th>"Ngày chứng từ"</th>
                            <th>"Số chứng từ"</th>
                            <th>"Đối tượng"</th>
                            <th>"Diễn giải / Lý do thu chi"</th>
                            <th style="text-align: right;">"Số tiền (đ)"</th>
                            <th>"Loại chứng từ"</th>
                            <th>"Quỹ tiền"</th>
                            <th style="width: 120px; text-align: center;">"In mẫu"</th>
                        </tr>
                    </thead>
                    <tbody id="cash-table-body">
                        <Rows cash />
                    </tbody>
                </table>
            </div>
            <Pagination cash />
        </div>
    }
}

#[component]
fn Rows(cash: Cash) -> impl IntoView {
    // The vouchers of the current page, cloned out of the index: at most `per_page` of them.
    let page_rows = move || {
        let r = cash.filtered.get();
        let p = page_bounds(r.ids.len(), cash.per_page.get(), cash.page.get());
        match cash.index.get() {
            Some(idx) => r.ids[p.start..p.end].iter().map(|&i| (i, idx.vouchers[i as usize].clone())).collect::<Vec<_>>(),
            None => Vec::new(),
        }
    };
    move || {
        let rows = page_rows();
        if rows.is_empty() {
            view! {
                <tr>
                    <td colspan="10">
                        <div class="empty-state">
                            <svg class="empty-state-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                    stroke-width="1.5"
                                    d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
                                ></path>
                            </svg>
                            <div class="empty-state-title">"Không tìm thấy chứng từ nào"</div>
                            <div class="empty-state-desc">
                                "Nhấn \"Lập Phiếu Thu\" hoặc \"Lập Phiếu Chi\" để thêm chứng từ"
                            </div>
                        </div>
                    </td>
                </tr>
            }
            .into_any()
        } else {
            view! {
                <For each=move || rows.clone() key=|(i, _)| *i children=move |(_, v)| view! { <Row v /> } />
            }
            .into_any()
        }
    }
}

#[component]
fn Row(v: Voucher) -> impl IntoView {
    let rv = row_view(&v);
    let date = display_date(&v.date);
    let badge = format!("badge {}", if rv.is_journal { "badge-info" } else if rv.is_receipt { "badge-success" } else { "badge-danger" });
    let amount = format_vnd(rv.amount);
    let id = v.id.clone();
    view! {
        <tr class="clickable-row" data-type="voucher" data-subtype=v.kind.clone() data-id=id.clone()>
            <td style="text-align: center;">
                {(!rv.is_foreign).then(|| view! { <input type="checkbox" class="cash-checkbox" value=id.clone() /> })}
            </td>
            <td>{date.clone()}</td>
            <td>{date}</td>
            <td style="font-weight:bold; color:var(--color-primary);">{id.clone()}</td>
            <td>
                {(!rv.is_journal)
                    .then(|| {
                        view! {
                            <a
                                href="#"
                                style="color:inherit; text-decoration:underline; cursor:pointer;"
                                on:click=|ev| ev.prevent_default()
                            >
                                {v.partner_name.clone()}
                            </a>
                        }
                    })}
            </td>
            <td class="cell-clip" title=v.description.clone()>
                {v.description.clone()}
            </td>
            <td style="text-align:right; font-weight:700;" class="font-numeric">
                {amount}
            </td>
            <td>
                <span class=badge>{rv.type_label.clone()}</span>
            </td>
            <td>{rv.method_label}</td>
            <td style="text-align:center;">
                <div style="display:flex; justify-content:center; gap:6px;">
                    <button class="print-btn" title="Xem và In mẫu chứng từ" style=format!("{ICON_BTN} color: var(--color-success);")>
                        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:16px; height:16px;">
                            <path
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                stroke-width="2"
                                d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"
                            ></path>
                        </svg>
                    </button>
                    {rv
                        .can_edit
                        .then(|| {
                            view! {
                                <button
                                    class="edit-btn"
                                    title="Chỉnh sửa phiếu"
                                    style=format!("{ICON_BTN} color: var(--color-primary);")
                                    on:click=|ev| ev.stop_propagation()
                                >
                                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:16px; height:16px;">
                                        <path
                                            stroke-linecap="round"
                                            stroke-linejoin="round"
                                            stroke-width="2.5"
                                            d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                                        ></path>
                                    </svg>
                                </button>
                            }
                        })}
                    {(!rv.is_foreign)
                        .then(|| {
                            view! {
                                <button
                                    class="trash-btn"
                                    title="Xóa và Hủy ghi sổ chứng từ"
                                    style=format!("{ICON_BTN} color: var(--color-danger);")
                                >
                                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:16px; height:16px;">
                                        <path
                                            stroke-linecap="round"
                                            stroke-linejoin="round"
                                            stroke-width="2"
                                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                        ></path>
                                    </svg>
                                </button>
                            }
                        })}
                </div>
            </td>
        </tr>
    }
}

fn page_button(cash: Cash, label: String, target: usize, disabled: bool, class: &'static str, weight: &'static str) -> impl IntoView {
    view! {
        <button
            class=class
            disabled=disabled
            style=format!("padding: 4px 10px; font-size: 12px; font-weight: {weight};")
            on:click=move |_| cash.page.set(target)
        >
            {label}
        </button>
    }
}

#[component]
fn Pagination(cash: Cash) -> impl IntoView {
    let state = move || {
        let total = cash.filtered.get().ids.len();
        (total, page_bounds(total, cash.per_page.get(), cash.page.get()))
    };
    view! {
        <div
            id="cash-pagination-controls"
            style=move || {
                let (_, p) = state();
                let base = "padding: 12px 20px; border-top: 1px solid var(--border-color); background-color: var(--bg-tertiary); display: flex; justify-content: space-between; align-items: center; gap: 10px;";
                if p.total_pages <= 1 { format!("{base} display: none;") } else { base.to_string() }
            }
        >
            {move || {
                let (total, p) = state();
                if p.total_pages <= 1 {
                    return ().into_any();
                }
                let start_page = p.page.saturating_sub(2).max(1);
                let end_page = (p.page + 2).min(p.total_pages);
                let ellipsis = "color: var(--text-secondary); padding: 0 4px; font-size: 12px;";
                view! {
                    <span style="font-size: 12px; color: var(--text-secondary); font-weight: 500;">
                        {format!("Hiển thị {} - {} của {} chứng từ", p.start + 1, p.end, total)}
                    </span>
                    <div style="display: flex; gap: 4px; align-items: center;">
                        {page_button(cash, "« Đầu".into(), 1, p.page == 1, "btn btn-secondary btn-sm", "500")}
                        {page_button(cash, "‹ Trước".into(), p.page.saturating_sub(1), p.page == 1, "btn btn-secondary btn-sm", "500")}
                        {(start_page > 1).then(|| view! { <span style=ellipsis>"..."</span> })}
                        {(start_page..=end_page)
                            .map(|n| {
                                let current = n == p.page;
                                page_button(
                                    cash,
                                    n.to_string(),
                                    n,
                                    false,
                                    if current { "btn btn-success btn-sm" } else { "btn btn-secondary btn-sm" },
                                    if current { "800" } else { "normal" },
                                )
                            })
                            .collect_view()}
                        {(end_page < p.total_pages).then(|| view! { <span style=ellipsis>"..."</span> })}
                        {page_button(cash, "Sau ›".into(), p.page + 1, p.page == p.total_pages, "btn btn-secondary btn-sm", "500")}
                        {page_button(cash, "Cuối »".into(), p.total_pages, p.page == p.total_pages, "btn btn-secondary btn-sm", "500")}
                    </div>
                }
                .into_any()
            }}
        </div>
    }
}

#[component]
fn KpiGrid(cash: Cash) -> impl IntoView {
    view! {
        <div class="kpi-grid">
            <div class="kpi-card" style="--card-accent: var(--color-success)">
                <div class="kpi-info">
                    <span class="kpi-label">"Số dư Tiền mặt (TK 111)"</span>
                    <span id="cash-kpi-cash" class="kpi-value font-numeric">
                        {move || format_vnd(cash.kpis.get().cash_balance)}
                    </span>
                    <span class="kpi-trend">"Tiền mặt tại quỹ"</span>
                </div>
                <div class="kpi-icon-wrapper">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            stroke-width="2.5"
                            d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z"
                        ></path>
                    </svg>
                </div>
            </div>
            <div class="kpi-card" style="--card-accent: var(--color-info)">
                <div class="kpi-info">
                    <span class="kpi-label">"Số dư Tiền gửi NH (TK 112)"</span>
                    <span id="cash-kpi-bank" class="kpi-value font-numeric">
                        {move || format_vnd(cash.kpis.get().bank_balance)}
                    </span>
                    <span class="kpi-trend">"Tiền gửi ngân hàng"</span>
                </div>
                <div class="kpi-icon-wrapper">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            stroke-width="2.5"
                            d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
                        ></path>
                    </svg>
                </div>
            </div>
            <div class="kpi-card" style="--card-accent: var(--color-primary)">
                <div class="kpi-info">
                    <span class="kpi-label">"Tổng thu tiền trong kỳ"</span>
                    <span id="cash-kpi-receipts" class="kpi-value font-numeric">
                        {move || format_vnd(cash.kpis.get().receipts)}
                    </span>
                    <span class="kpi-trend">"Phiếu thu & Khoản thu"</span>
                </div>
                <div class="kpi-icon-wrapper">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"></path>
                    </svg>
                </div>
            </div>
            <div class="kpi-card" style="--card-accent: var(--color-warning)">
                <div class="kpi-info">
                    <span class="kpi-label">"Tổng chi tiền trong kỳ"</span>
                    <span id="cash-kpi-payments" class="kpi-value font-numeric">
                        {move || format_vnd(cash.kpis.get().payments)}
                    </span>
                    <span class="kpi-trend">"Phiếu chi & Khoản chi"</span>
                </div>
                <div class="kpi-icon-wrapper">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 17h8m0 0V9m0 8l-8-8-4 4-6-6"></path>
                    </svg>
                </div>
            </div>
        </div>
    }
}

const SELECT_STYLE: &str = "height: 36px; padding: 4px 12px; font-size: 13px; font-weight: 500; border-radius: var(--radius-md); border: 1px solid var(--border-color); background: var(--bg-secondary); color: var(--text-primary); outline: none;";
const SECONDARY_BTN: &str = "height: 36px; padding: 0 14px; font-size: 13px; font-weight: 500; border-color: var(--border-color); color: var(--text-primary); background-color: var(--bg-secondary); display: inline-flex; align-items: center; gap: 6px; border-radius: var(--radius-md); cursor: pointer; transition: all 0.2s;";

#[component]
fn ActionsBar(cash: Cash) -> impl IntoView {
    view! {
        <div class="actions-bar" style="margin-bottom: 20px;">
            <div style="display: flex; align-items: center; gap: 12px; flex-wrap: nowrap;">
                <div class="search-input-wrapper" style="min-width: 200px;">
                    <svg class="search-icon-svg" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                    </svg>
                    // Uncontrolled on purpose: the value is read on `input` and never written back, so an IME
                    // composition (Telex/VNI) is never interrupted by the framework.
                    <input
                        type="text"
                        id="cash-search-input"
                        class="search-input"
                        style="height: 36px; padding-top: 0; padding-bottom: 0; font-size: 13px;"
                        placeholder="Tìm số CT, đối tượng, lý do..."
                        on:input=move |ev| {
                            cash.query.set(event_target_value(&ev));
                            bridge::debounce_apply(cash);
                        }
                    />
                </div>

                <select
                    id="cash-type-filter"
                    class="form-control"
                    style=format!("{SELECT_STYLE} min-width: 140px;")
                    on:change=move |ev| {
                        cash.kind.set(TypeFilter::parse(&event_target_value(&ev)));
                        cash.apply();
                    }
                >
                    <option value="all">"Tất cả chứng từ"</option>
                    <option value="receipt">"Phiếu Thu"</option>
                    <option value="payment">"Phiếu Chi"</option>
                    <option value="needsReview">"Cần rà soát"</option>
                    <option value="general_journal">"Phiếu kế toán"</option>
                </select>

                <select
                    id="cash-method-filter"
                    class="form-control"
                    style=format!("{SELECT_STYLE} min-width: 130px;")
                    on:change=move |ev| {
                        cash.fund.set(Fund::parse(&event_target_value(&ev)));
                        cash.apply();
                    }
                >
                    <option value="all">"Tất cả quỹ"</option>
                    <option value="111">"Tiền mặt (111)"</option>
                    <option value="112">"Ngân hàng (112)"</option>
                </select>

                <div class="filter-bar">
                    <span class="filter-bar-label">"Từ:"</span>
                    <input
                        type="date"
                        id="search-cash-from"
                        class="form-control-date filter-bar-input"
                        prop:value=move || cash.from.get()
                        on:change=move |ev| {
                            cash.from.set(event_target_value(&ev));
                            cash.apply();
                        }
                    />
                    <span class="filter-bar-divider">"|"</span>
                    <span class="filter-bar-label">"Đến:"</span>
                    <input
                        type="date"
                        id="search-cash-to"
                        class="form-control-date filter-bar-input"
                        prop:value=move || cash.to.get()
                        on:change=move |ev| {
                            cash.to.set(event_target_value(&ev));
                            cash.apply();
                        }
                    />
                    <button
                        class="filter-bar-clear"
                        title="Xóa bộ lọc ngày"
                        on:click=move |_| {
                            cash.from.set(String::new());
                            cash.to.set(String::new());
                            cash.apply();
                        }
                    >
                        <svg fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" class="icon-xs">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path>
                        </svg>
                    </button>
                </div>
            </div>

            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <button
                    id="btn-batch-delete-cash"
                    class="btn btn-danger"
                    style="display: none; height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600; align-items: center; gap: 6px; border-radius: var(--radius-md); cursor: pointer; transition: all 0.2s;"
                >
                    "Xóa đã chọn ("<span id="selected-cash-count">"0"</span>")"
                </button>
                <button class="btn btn-secondary" style=SECONDARY_BTN>
                    <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" style="width: 16px; height: 16px;">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"></path>
                    </svg>
                    "Nhập Excel"
                </button>
                <button class="btn btn-secondary" style=SECONDARY_BTN>
                    <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" style="width: 16px; height: 16px;">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"></path>
                    </svg>
                    "Xuất Excel"
                </button>
                <button
                    class="btn btn-primary"
                    style="height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; border-radius: var(--radius-md); box-shadow: 0 4px 10px rgba(16, 185, 129, 0.25); cursor: pointer; transition: all 0.2s;"
                >
                    "+ Lập Phiếu Thu"
                </button>
                <button
                    class="btn btn-primary"
                    style="height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600; background-color: var(--color-warning); border-color: var(--color-warning); box-shadow: 0 4px 10px rgba(245, 158, 11, 0.25); cursor: pointer; transition: all 0.2s;"
                >
                    "+ Lập Phiếu Chi"
                </button>
                <button
                    class="btn btn-secondary"
                    title="Phiếu kế toán tổng hợp: bút toán Nợ/Có tự do"
                    style="height: 36px; padding: 0 14px; font-size: 13px; font-weight: 600;"
                >
                    "+ Phiếu kế toán"
                </button>
            </div>
        </div>
    }
}
