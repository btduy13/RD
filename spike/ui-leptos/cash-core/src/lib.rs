//! Cash-screen rules ("Quỹ tiền Thu/Chi"), ported from `js/modules/cash.js` and `js/utils.js`.
//!
//! Source of each rule (line numbers are in the JS files at the time of the spike):
//! - `cash_funds_of`          cash.js `cashFundsOf` L3
//! - `is_native_cash_voucher` cash.js `isNativeCashVoucher` L20
//! - `cash_direction`         cash.js `cashDirection` L28
//! - `is_cash_voucher`        cash.js `filterCash` L332 (the `isCash` test)
//! - `filter_uncached`        cash.js `filterCash` L324-L372 (search text, type, method, date range, sort)
//! - `match_advanced_query`   utils.js `matchAdvancedQuery` L681-L775
//! - `natural_compare`        utils.js `naturalCompare` L229 (`Intl.Collator("vi", {numeric, base})`)
//! - `format_vnd`             utils.js `formatVND` L779 (`Intl.NumberFormat("vi-VN", VND)`)
//!
//! `CashIndex` is the same filter with the search text normalised once at load instead of on every keystroke.
//! Tests assert both give the same rows, so the cache is a speed choice and not a behaviour change.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use unicode_normalization::UnicodeNormalization;

// ---------------------------------------------------------------------------------------------
// Data shape
// ---------------------------------------------------------------------------------------------

/// One accounting line. `debit`/`credit` are account codes, already trimmed (`String(acc || "").trim()`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub debit: String,
    pub credit: String,
    pub amount: f64,
}

/// A voucher as the cash screen needs it. The Tauri side builds it from the `data` JSON column
/// and resolves `partner_name` (utils.js `getPartnerNameForVoucher`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Voucher {
    pub id: String,
    pub date: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub partner_id: String,
    pub partner_name: String,
    pub description: String,
    /// `v.amount`; `None` when absent or null (JS: `undefined`, which formats as 0 and skips numeric search).
    pub amount: Option<f64>,
    /// `v.totalAmount`, only used by the no-entries fallback of `cash_direction`.
    pub total_amount: Option<f64>,
    pub payment_method: String,
    pub needs_review: bool,
    pub entries: Vec<Entry>,
}

/// What the Tauri command `cash_snapshot` returns to the UI.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Snapshot {
    pub vouchers: Vec<Voucher>,
    /// `getAccountBalance("111")` and `("112")` over the real vouchers (KPI cards).
    pub cash_balance: f64,
    pub bank_balance: f64,
    /// Vouchers in the DB before any synthetic fill, partners in the DB, rows that failed to parse.
    pub real_voucher_count: usize,
    pub partner_count: usize,
    pub skipped_rows: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fund {
    F111,
    F112,
}

impl Fund {
    pub fn code(self) -> &'static str {
        match self {
            Fund::F111 => "111",
            Fund::F112 => "112",
        }
    }
    pub fn parse(s: &str) -> Option<Fund> {
        match s {
            "111" => Some(Fund::F111),
            "112" => Some(Fund::F112),
            _ => None,
        }
    }
}

/// `Set` of funds a voucher touches.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Funds {
    pub f111: bool,
    pub f112: bool,
}

impl Funds {
    pub fn has(self, f: Fund) -> bool {
        match f {
            Fund::F111 => self.f111,
            Fund::F112 => self.f112,
        }
    }
    pub fn is_empty(self) -> bool {
        !self.f111 && !self.f112
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Direction {
    pub receipts: f64,
    pub payments: f64,
}

// ---------------------------------------------------------------------------------------------
// Fund and direction rules (cash.js L3-L49)
// ---------------------------------------------------------------------------------------------

fn is_cash_acc(acc: &str) -> bool {
    acc.starts_with("111") || acc.starts_with("112")
}

fn take_fund(acc: &str, funds: &mut Funds) {
    if acc.starts_with("111") {
        funds.f111 = true;
    } else if acc.starts_with("112") {
        funds.f112 = true;
    }
}

pub fn cash_funds_of(v: &Voucher) -> Funds {
    let mut funds = Funds::default();
    for e in &v.entries {
        take_fund(&e.debit, &mut funds);
        take_fund(&e.credit, &mut funds);
    }
    if funds.is_empty() {
        take_fund(v.payment_method.trim(), &mut funds);
    }
    funds
}

pub fn cash_fund_label(v: &Voucher) -> &'static str {
    let f = cash_funds_of(v);
    match (f.f111, f.f112) {
        (true, true) => "Tiền mặt + Ngân hàng",
        (true, false) => "Tiền mặt (111)",
        (false, true) => "Ngân hàng (112)",
        _ => "",
    }
}

pub fn is_native_cash_voucher(v: &Voucher) -> bool {
    matches!(v.kind.as_str(), "receipt" | "payment" | "general_journal") || v.kind.starts_with("escrow_")
}

pub fn cash_direction(v: &Voucher, fund: Option<Fund>) -> Direction {
    let in_fund = |acc: &str| is_cash_acc(acc) && fund.map_or(true, |f| acc.starts_with(f.code()));
    let mut receipts = 0.0;
    let mut payments = 0.0;
    let mut touched = false;
    for e in &v.entries {
        let amt = if e.amount.is_finite() { e.amount } else { 0.0 };
        if is_cash_acc(&e.debit) || is_cash_acc(&e.credit) {
            touched = true;
        }
        if fund.is_none() && is_cash_acc(&e.debit) && is_cash_acc(&e.credit) {
            continue;
        }
        if in_fund(&e.debit) {
            receipts += amt;
        }
        if in_fund(&e.credit) {
            payments += amt;
        }
    }
    if touched || !v.entries.is_empty() {
        return Direction { receipts, payments };
    }
    let amount = v.amount.or(v.total_amount).unwrap_or(0.0);
    if !amount.is_finite() {
        return Direction::default();
    }
    match v.kind.as_str() {
        "receipt" | "escrow_receive" | "escrow_refund_pay" => Direction { receipts: amount, payments: 0.0 },
        "payment" | "escrow_pay" | "escrow_refund_receive" => Direction { receipts: 0.0, payments: amount },
        _ => Direction::default(),
    }
}

/// `isCash` in `filterCash` (cash.js L332). The JS expression
/// `isNative || (type not quote/order && (isNative ? funds.size > 0 : entries touch 111/112))`
/// reduces to the form below because the inner ternary only runs when `isNative` is already false.
pub fn is_cash_voucher(v: &Voucher) -> bool {
    is_native_cash_voucher(v)
        || (v.kind != "sales_quotation"
            && v.kind != "purchase_order"
            && v.entries.iter().any(|e| is_cash_acc(&e.debit) || is_cash_acc(&e.credit)))
}

/// Σ receipts / payments over the vouchers (cash.js `calculateCashListTotals` L165).
pub fn totals<'a>(vouchers: impl Iterator<Item = &'a Voucher>, fund: Option<Fund>) -> Direction {
    let mut t = Direction::default();
    for v in vouchers {
        let d = cash_direction(v, fund);
        t.receipts += d.receipts;
        t.payments += d.payments;
    }
    t
}

/// KPI cards "Tổng thu / chi" (cash.js `recalculateCashKpis` L140): every voucher except quotes and orders.
pub fn kpi_totals<'a>(vouchers: impl Iterator<Item = &'a Voucher>) -> Direction {
    totals(vouchers.filter(|v| v.kind != "sales_quotation" && v.kind != "purchase_order"), None)
}

/// Opening balance of one account as stored in `initialBalances`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Opening {
    pub balance: f64,
    pub credit: bool,
}

/// `getAccountBalance(code)` for an exact account code (accounting.js L752 + accounting-engine.js `sumAccountMovements`).
pub fn account_balance<'a>(vouchers: impl Iterator<Item = &'a Voucher>, opening: Opening, code: &str) -> f64 {
    let mut net = if opening.credit { -opening.balance } else { opening.balance };
    for v in vouchers {
        for e in &v.entries {
            if e.debit == code {
                net += e.amount;
            }
            if e.credit == code {
                net -= e.amount;
            }
        }
    }
    let r = if opening.credit { -net } else { net };
    if r.is_nan() {
        0.0
    } else {
        r
    }
}

// ---------------------------------------------------------------------------------------------
// Text rules (utils.js)
// ---------------------------------------------------------------------------------------------

/// `removeAccents(str.toLowerCase())`: lower-case, NFD, drop U+0300..U+036F, đ -> d.
pub fn clean(s: &str) -> String {
    let lower = s.to_lowercase();
    if lower.is_ascii() {
        return lower;
    }
    lower
        .nfd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(|c| if c == 'đ' { 'd' } else { c })
        .collect()
}

fn scan_number_chars(s: &str) -> (&str, &str) {
    let end = s.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len());
    s.split_at(end)
}

/// JS `parseFloat` on a `[0-9.]+` string: longest valid prefix, NaN when none.
fn parse_float_prefix(s: &str) -> f64 {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_end = i;
    let mut j = i;
    if j < b.len() && b[j] == b'.' {
        j += 1;
        let frac_start = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if int_end == 0 && j == frac_start {
            return f64::NAN;
        }
    } else if int_end == 0 {
        return f64::NAN;
    }
    s[..j].parse::<f64>().unwrap_or(f64::NAN)
}

fn unit_factor(unit: &str) -> f64 {
    match unit {
        "k" => 1_000.0,
        "m" => 1_000_000.0,
        _ => 1.0,
    }
}

/// `^([><=]=?)\s*([0-9.]+)([kmM]?)$` on a lower-case query. Returns (op, value).
fn parse_comparison(q: &str) -> Option<(&str, f64)> {
    let first = q.chars().next()?;
    if !matches!(first, '>' | '<' | '=') {
        return None;
    }
    let op_len = if q[1..].starts_with('=') { 2 } else { 1 };
    let (op, rest) = q.split_at(op_len);
    let rest = rest.trim_start();
    let (digits, tail) = scan_number_chars(rest);
    if digits.is_empty() {
        return None;
    }
    let unit = match tail {
        "" => "",
        "k" | "K" => "k",
        "m" | "M" => "m",
        _ => return None,
    };
    Some((op, parse_float_prefix(digits) * unit_factor(unit)))
}

/// `^([0-9.]+)([kmM]?)-([0-9.]+)([kmM]?)$` on a lower-case query. Returns (min, max).
fn parse_range(q: &str) -> Option<(f64, f64)> {
    let (d1, rest) = scan_number_chars(q);
    if d1.is_empty() {
        return None;
    }
    let (u1, rest) = take_unit(rest);
    let rest = rest.strip_prefix('-')?;
    let (d2, rest) = scan_number_chars(rest);
    if d2.is_empty() {
        return None;
    }
    let (u2, rest) = take_unit(rest);
    if !rest.is_empty() {
        return None;
    }
    Some((parse_float_prefix(d1) * unit_factor(u1), parse_float_prefix(d2) * unit_factor(u2)))
}

fn take_unit(s: &str) -> (&'static str, &str) {
    match s.chars().next() {
        Some('k') | Some('K') => ("k", &s[1..]),
        Some('m') | Some('M') => ("m", &s[1..]),
        _ => ("", s),
    }
}

/// Query-independent part of a search target: the tab-separated fields, cleaned.
#[derive(Clone, Debug, Default)]
pub struct Haystack {
    pub fields: Vec<String>,
    pub target: String,
    pub multi: bool,
}

impl Haystack {
    pub fn new(target_text: &str) -> Self {
        let multi = target_text.contains('\t');
        let fields = if multi { target_text.split('\t').map(clean).collect() } else { vec![clean(target_text)] };
        Haystack { fields, target: clean(target_text), multi }
    }
}

/// `matchAdvancedQuery` with the haystack already cleaned. `clean_query` is `removeAccents(q.toLowerCase().trim())`.
pub fn match_clean(h: &Haystack, clean_query: &str, numeric: Option<f64>) -> bool {
    if let Some(n) = numeric {
        if let Some((op, val)) = parse_comparison(clean_query) {
            return match op {
                ">" => n > val,
                ">=" => n >= val,
                "<" => n < val,
                "<=" => n <= val,
                _ => n == val, // "=" and "=="
            };
        }
        if let Some((lo, hi)) = parse_range(clean_query) {
            return n >= lo && n <= hi;
        }
    }

    if clean_query.contains('|') || clean_query.contains(',') {
        let parts: Vec<&str> = clean_query.split(['|', ',']).map(str::trim).filter(|p| !p.is_empty()).collect();
        if !parts.is_empty() {
            return parts.iter().any(|p| match_clean(h, p, numeric));
        }
    }

    let tokens: Vec<&str> = clean_query.split_whitespace().collect();
    let is_neg = |t: &&str| t.starts_with('-') && t.chars().count() > 1;
    let pos: Vec<&str> = tokens.iter().filter(|t| !is_neg(t)).copied().collect();
    for neg in tokens.iter().filter(|t| is_neg(t)).map(|t| &t[1..]) {
        if h.fields.iter().any(|f| f.contains(neg)) {
            return false;
        }
    }
    if pos.is_empty() {
        return true;
    }
    if !h.multi {
        return h.target.contains(pos.join(" ").as_str());
    }
    if pos.len() > 1 {
        let phrase = pos.join(" ");
        let name_field = if h.fields.len() > 1 { &h.fields[1] } else { &h.fields[0] };
        if name_field.contains(phrase.as_str()) {
            return true;
        }
        return h.target.contains(phrase.as_str());
    }
    h.fields.iter().any(|f| f.contains(pos[0]))
}

/// Faithful `matchAdvancedQuery(targetText, queryText, numericValue)`; cleans the target on every call.
pub fn match_advanced_query(target_text: &str, query: &str, numeric: Option<f64>) -> bool {
    if query.is_empty() {
        return true;
    }
    match_clean(&Haystack::new(target_text), &clean(query.trim()), numeric)
}

/// Prepared query: cleaned once per keystroke instead of once per row.
pub fn clean_query(query: &str) -> Option<String> {
    if query.is_empty() {
        None
    } else {
        // JS: removeAccents(queryText.toLowerCase().trim()); trim after lower-casing, same as `clean(query.trim())`.
        Some(clean(query.trim()))
    }
}

// ---------------------------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------------------------

fn class_of(c: char) -> u8 {
    if c.is_ascii_digit() {
        1
    } else if c.is_alphabetic() {
        2
    } else {
        0
    }
}

/// `Intl.Collator("vi", { numeric: true, sensitivity: "base" })` for ids such as `PT13973`:
/// digit runs compare as numbers, letters ignore case, punctuation sorts before digits before letters.
/// Not a full ICU collation (Vietnamese accent order is ignored); ids are ASCII in practice.
pub fn natural_compare(a: &str, b: &str) -> Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(ca), Some(cb)) => {
                let (ka, kb) = (class_of(ca), class_of(cb));
                if ka == 1 && kb == 1 {
                    let mut na = String::new();
                    while let Some(&c) = ai.peek() {
                        if c.is_ascii_digit() {
                            na.push(c);
                            ai.next();
                        } else {
                            break;
                        }
                    }
                    let mut nb = String::new();
                    while let Some(&c) = bi.peek() {
                        if c.is_ascii_digit() {
                            nb.push(c);
                            bi.next();
                        } else {
                            break;
                        }
                    }
                    let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
                    let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                    if ord != Ordering::Equal {
                        return ord;
                    }
                } else if ka != kb {
                    return ka.cmp(&kb);
                } else {
                    let (la, lb) = (ca.to_lowercase().next().unwrap_or(ca), cb.to_lowercase().next().unwrap_or(cb));
                    if la != lb {
                        return la.cmp(&lb);
                    }
                    ai.next();
                    bi.next();
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Filter
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TypeFilter {
    #[default]
    All,
    Receipt,
    Payment,
    NeedsReview,
    GeneralJournal,
}

impl TypeFilter {
    /// Values of the `#cash-type-filter` options.
    pub fn parse(s: &str) -> Self {
        match s {
            "receipt" => Self::Receipt,
            "payment" => Self::Payment,
            "needsReview" => Self::NeedsReview,
            "general_journal" => Self::GeneralJournal,
            _ => Self::All,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Filter {
    pub query: String,
    pub kind: TypeFilter,
    /// `#cash-method-filter`: `None` = "all".
    pub fund: Option<Fund>,
    pub from: String,
    pub to: String,
}

/// The type, fund and date tests of `filterCash` for a voucher already known to be cash and to match the query.
fn passes_rest(v: &Voucher, f: &Filter) -> bool {
    let matches_type = match f.kind {
        TypeFilter::All => true,
        TypeFilter::Receipt => cash_direction(v, f.fund).receipts > 0.0,
        TypeFilter::Payment => cash_direction(v, f.fund).payments > 0.0,
        TypeFilter::NeedsReview => v.needs_review,
        TypeFilter::GeneralJournal => v.kind == "general_journal",
    };
    if !matches_type {
        return false;
    }
    if let Some(fund) = f.fund {
        if !cash_funds_of(v).has(fund) {
            return false;
        }
    }
    if !f.from.is_empty() && v.date.as_str() < f.from.as_str() {
        return false;
    }
    if !f.to.is_empty() && v.date.as_str() > f.to.as_str() {
        return false;
    }
    true
}

fn cmp_vouchers(a: &Voucher, b: &Voucher) -> Ordering {
    // date descending, then naturalCompare(b.id, a.id)
    b.date.cmp(&a.date).then_with(|| natural_compare(&b.id, &a.id))
}

/// Straight port of `filterCash`: no cache, text cleaned on every call. Returns indexes into `vouchers`.
pub fn filter_uncached(vouchers: &[Voucher], f: &Filter) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for (i, v) in vouchers.iter().enumerate() {
        if !is_cash_voucher(v) {
            continue;
        }
        let combined = format!("{}\t{}\t{}", v.id, v.partner_name, v.description);
        if !match_advanced_query(&combined, &f.query, v.amount) {
            continue;
        }
        if !passes_rest(v, f) {
            continue;
        }
        out.push(i as u32);
    }
    out.sort_by(|&a, &b| cmp_vouchers(&vouchers[a as usize], &vouchers[b as usize]));
    out
}

/// Vouchers plus their cleaned search text. Built once when the data arrives.
pub struct CashIndex {
    pub vouchers: Vec<Voucher>,
    hay: Vec<Haystack>,
    is_cash: Vec<bool>,
}

impl CashIndex {
    pub fn new(vouchers: Vec<Voucher>) -> Self {
        let is_cash: Vec<bool> = vouchers.iter().map(is_cash_voucher).collect();
        let hay = vouchers
            .iter()
            .zip(&is_cash)
            .map(|(v, &c)| {
                if c {
                    Haystack::new(&format!("{}\t{}\t{}", v.id, v.partner_name, v.description))
                } else {
                    Haystack::default()
                }
            })
            .collect();
        CashIndex { vouchers, hay, is_cash }
    }

    pub fn cash_count(&self) -> usize {
        self.is_cash.iter().filter(|&&c| c).count()
    }

    /// Same rows, same order as `filter_uncached(&self.vouchers, f)`.
    pub fn filter(&self, f: &Filter) -> Vec<u32> {
        let q = clean_query(&f.query);
        let mut out: Vec<u32> = Vec::new();
        for (i, v) in self.vouchers.iter().enumerate() {
            if !self.is_cash[i] {
                continue;
            }
            if let Some(q) = &q {
                if !match_clean(&self.hay[i], q, v.amount) {
                    continue;
                }
            }
            if !passes_rest(v, f) {
                continue;
            }
            out.push(i as u32);
        }
        out.sort_by(|&a, &b| cmp_vouchers(&self.vouchers[a as usize], &self.vouchers[b as usize]));
        out
    }

    pub fn totals(&self, ids: &[u32], fund: Option<Fund>) -> Direction {
        totals(ids.iter().map(|&i| &self.vouchers[i as usize]), fund)
    }
}

// ---------------------------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------------------------

/// `Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" })`: `21.113.261 ₫` with a no-break space,
/// no decimals, hyphen-minus for negatives.
pub fn format_vnd(value: f64) -> String {
    let v = if value.is_finite() { value } else { 0.0 };
    let rounded = v.round();
    let neg = rounded < 0.0;
    let digits = format!("{:.0}", rounded.abs());
    let mut grouped = String::with_capacity(digits.len() + digits.len() / 3 + 4);
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    format!("{}{}\u{a0}₫", if neg && grouped != "0" { "-" } else { "" }, grouped)
}

/// What `renderCashTable` L209-L214 decides per row.
#[derive(Clone, Debug, PartialEq)]
pub struct RowView {
    pub is_journal: bool,
    /// Not made by this screen (sale, purchase, return...): no checkbox, no delete button.
    pub is_foreign: bool,
    pub type_label: String,
    pub is_receipt: bool,
    pub method_label: &'static str,
    /// Value shown in the "Số tiền" column.
    pub amount: f64,
    pub can_edit: bool,
}

fn source_label(kind: &str) -> Option<&'static str> {
    match kind {
        "sales" => Some("Hóa đơn bán"),
        "purchase" => Some("Phiếu mua"),
        "sales_return" => Some("Hàng bán trả lại"),
        "purchase_return" => Some("Hàng mua trả lại"),
        _ => None,
    }
}

pub fn row_view(v: &Voucher) -> RowView {
    let is_journal = v.kind == "general_journal";
    let is_foreign = !is_native_cash_voucher(v);
    let receipt_type = matches!(v.kind.as_str(), "receipt" | "escrow_receive" | "escrow_refund_pay");
    let foreign_dir = is_foreign.then(|| cash_direction(v, None));
    let type_label = if is_foreign {
        source_label(&v.kind).unwrap_or(&v.kind).to_string()
    } else if is_journal {
        "Phiếu KT".to_string()
    } else if receipt_type {
        "Phiếu Thu".to_string()
    } else {
        "Phiếu Chi".to_string()
    };
    let is_receipt = match foreign_dir {
        Some(d) => d.receipts >= d.payments,
        None => receipt_type,
    };
    RowView {
        is_journal,
        is_foreign,
        type_label,
        is_receipt,
        method_label: if is_journal { "" } else { cash_fund_label(v) },
        amount: match foreign_dir {
            Some(d) => d.receipts.max(d.payments),
            None => v.amount.unwrap_or(0.0),
        },
        can_edit: matches!(v.kind.as_str(), "receipt" | "payment") || is_journal,
    }
}

/// `2026-12-02` -> `02/12/2026` (`v.date.split("-").reverse().join("/")`).
pub fn display_date(date: &str) -> String {
    let mut parts: Vec<&str> = date.split('-').collect();
    parts.reverse();
    parts.join("/")
}

/// Paging as in `renderCashTable` L192-L200.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Page {
    pub page: usize,
    pub total_pages: usize,
    pub start: usize,
    pub end: usize,
}

pub fn page_bounds(total: usize, per_page: usize, page: usize) -> Page {
    let total_pages = total.div_ceil(per_page).max(1);
    let page = page.clamp(1, total_pages);
    let start = (page - 1) * per_page;
    Page { page, total_pages, start, end: (start + per_page).min(total) }
}

#[cfg(test)]
mod tests;
