//! Leptos CSR port of the cash screen ("Quỹ tiền Thu/Chi", `#view-cash` in index.html, js/modules/cash.js).
//! It renders the same DOM classes as the JS screen, so the repo's styles.css applies unchanged.
//! Data comes from the Tauri command `cash_snapshot`; filtering is `cash_core::CashIndex::filter` running in wasm.

mod bridge;
mod view;

use std::sync::Arc;

use cash_core::{CashIndex, Fund, Snapshot, TypeFilter};
use leptos::prelude::*;
use wasm_bindgen::prelude::*;

/// Everything the screen shows that is not a row.
#[derive(Clone, Default, PartialEq)]
pub struct Kpis {
    pub cash_balance: f64,
    pub bank_balance: f64,
    pub receipts: f64,
    pub payments: f64,
}

/// Result of one `filterCash`: indexes into the voucher list (sorted) and the totals for the filtered list.
#[derive(Clone, Default, PartialEq)]
pub struct Filtered {
    pub ids: Vec<u32>,
    pub receipts: f64,
    pub payments: f64,
}

/// Signals shared by the screen's components.
#[derive(Clone, Copy)]
pub struct Cash {
    pub index: RwSignal<Option<Arc<CashIndex>>>,
    pub kpis: RwSignal<Kpis>,
    /// Text of `#cash-search-input`, `#cash-type-filter`, `#cash-method-filter`, `#search-cash-from/to` as typed.
    pub query: RwSignal<String>,
    pub kind: RwSignal<TypeFilter>,
    pub fund: RwSignal<Option<Fund>>,
    pub from: RwSignal<String>,
    pub to: RwSignal<String>,
    /// The filter last applied (`filterCash` ran with it). The search text joins it after the 150 ms debounce.
    pub applied: RwSignal<cash_core::Filter>,
    pub filtered: Memo<Arc<Filtered>>,
    pub page: RwSignal<usize>,
    pub per_page: RwSignal<usize>,
}

impl Cash {
    pub fn new() -> Self {
        let index: RwSignal<Option<Arc<CashIndex>>> = RwSignal::new(None);
        let applied = RwSignal::new(cash_core::Filter::default());
        let filtered = Memo::new(move |_| {
            let f = applied.get();
            Arc::new(match index.get() {
                Some(idx) => {
                    let ids = idx.filter(&f);
                    let t = idx.totals(&ids, f.fund);
                    Filtered { ids, receipts: t.receipts, payments: t.payments }
                }
                None => Filtered::default(),
            })
        });
        Cash {
            index,
            kpis: RwSignal::new(Kpis::default()),
            query: RwSignal::new(String::new()),
            kind: RwSignal::new(TypeFilter::All),
            fund: RwSignal::new(None),
            from: RwSignal::new(String::new()),
            to: RwSignal::new(String::new()),
            applied,
            filtered,
            page: RwSignal::new(1),
            per_page: RwSignal::new(50),
        }
    }

    /// `filterCash()`: read the five inputs, filter, go back to page 1.
    pub fn apply(&self) {
        self.applied.set(cash_core::Filter {
            query: self.query.get_untracked(),
            kind: self.kind.get_untracked(),
            fund: self.fund.get_untracked(),
            from: self.from.get_untracked(),
            to: self.to.get_untracked(),
        });
        self.page.set(1);
    }

    /// Takes a fresh snapshot (also used by the scenario to reload with a synthetic fill).
    pub fn load(&self, snap: Snapshot) {
        let kpi = cash_core::kpi_totals(snap.vouchers.iter());
        self.kpis.set(Kpis {
            cash_balance: snap.cash_balance,
            bank_balance: snap.bank_balance,
            receipts: kpi.receipts,
            payments: kpi.payments,
        });
        self.index.set(Some(Arc::new(CashIndex::new(snap.vouchers))));
        self.apply();
    }
}

fn main() {
    console_error_panic_hook::set_once();
    let cash = Cash::new();
    bridge::install(cash);
    let host = document().get_element_by_id("view-cash").expect("#view-cash in index.html");
    let handle = leptos::mount::mount_to(host.unchecked_into(), move || view! { <view::CashView cash /> });
    // The screen lives as long as the page.
    std::mem::forget(handle);
    bridge::first_load(cash);
}
