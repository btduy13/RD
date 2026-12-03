//! Cash-list rules ported from js/modules/cash.js and js/utils.js. Keep behaviour identical to the JS:
//! `cashFundsOf`, `isNativeCashVoucher`, `cashDirection`, `filterCash`, `matchAdvancedQuery`,
//! `getPartnerNameForVoucher`, `naturalCompare` and `formatVND`.

use serde_json::Value;
use std::cmp::Ordering;
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

pub const ITEMS_PER_PAGE: usize = 50;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Fund {
    Cash111,
    Bank112,
}

impl Fund {
    pub fn code(self) -> &'static str {
        match self {
            Fund::Cash111 => "111",
            Fund::Bank112 => "112",
        }
    }
    pub fn parse(s: &str) -> Option<Fund> {
        match s {
            "111" => Some(Fund::Cash111),
            "112" => Some(Fund::Bank112),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TypeFilter {
    All,
    Receipt,
    Payment,
    NeedsReview,
    GeneralJournal,
}

impl TypeFilter {
    pub fn parse(s: &str) -> TypeFilter {
        match s {
            "receipt" => TypeFilter::Receipt,
            "payment" => TypeFilter::Payment,
            "needsReview" => TypeFilter::NeedsReview,
            "general_journal" => TypeFilter::GeneralJournal,
            _ => TypeFilter::All,
        }
    }
}

#[derive(Clone, PartialEq, Debug)]
pub struct Filter {
    pub query: String,
    pub kind: TypeFilter,
    pub fund: Option<Fund>,
    pub from: String,
    pub to: String,
}

impl Default for Filter {
    fn default() -> Self {
        Filter { query: String::new(), kind: TypeFilter::All, fund: None, from: String::new(), to: String::new() }
    }
}

#[derive(Clone, Debug)]
pub struct Entry {
    debit: String,
    credit: String,
    amount: f64,
}

#[derive(Clone, Debug)]
pub struct Voucher {
    pub id: String,
    pub kind: String,
    pub date: Option<String>,
    pub partner_name: String,
    pub description: String,
    /// `v.amount` when it is a JSON number (`typeof v.amount === "number"` in matchAdvancedQuery).
    amount_number: Option<f64>,
    /// `formatVND(v.amount)`: undefined, null or NaN show as 0.
    amount_display: f64,
    /// `Number(v.amount ?? v.totalAmount ?? 0)`, may be NaN.
    fallback_amount: f64,
    /// `None` when `v.entries` is not an array; `None` items are falsy entries.
    entries: Option<Vec<Option<Entry>>>,
    needs_review: bool,
    funds: Funds,
    /// Passes the "is cash" gate at the top of filterCash.
    pub listed: bool,
    clean_target: String,
    clean_fields: Vec<String>,
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Funds {
    pub f111: bool,
    pub f112: bool,
}

impl Funds {
    fn has(self, f: Fund) -> bool {
        match f {
            Fund::Cash111 => self.f111,
            Fund::Bank112 => self.f112,
        }
    }
}

// ---------- JS value coercions ----------

/// `String(x)` for the JSON values the app stores.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => js_number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

fn js_number_to_string(f: f64) -> String {
    if f.is_nan() {
        "NaN".into()
    } else if f.fract() == 0.0 && f.abs() < 1e21 {
        format!("{}", f as i64)
    } else {
        format!("{f}")
    }
}

fn js_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `String(x || "")`.
fn js_string_or_empty(v: Option<&Value>) -> String {
    if js_truthy(v) { js_string(v.unwrap()) } else { String::new() }
}

/// `Number(x)`.
fn js_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => {
            let t = s.trim();
            match t {
                "" => 0.0,
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                // Rust also accepts "inf"/"nan"; JS does not.
                _ if t.chars().any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') => f64::NAN,
                _ => t.parse::<f64>().unwrap_or(f64::NAN),
            }
        }
        Some(Value::Array(a)) if a.is_empty() => 0.0,
        Some(Value::Array(a)) if a.len() == 1 => js_number(a.first()),
        Some(_) => f64::NAN,
    }
}

/// `x ?? y`.
fn nullish<'a>(v: Option<&'a Value>) -> Option<&'a Value> {
    v.filter(|x| !x.is_null())
}

// ---------- accents, query matching ----------

/// `removeAccents`: NFD, drop U+0300..U+036F, đ→d, Đ→D.
pub fn remove_accents(s: &str) -> String {
    s.nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .map(|c| match c {
            'đ' => 'd',
            'Đ' => 'D',
            c => c,
        })
        .collect()
}

fn clean(s: &str) -> String {
    remove_accents(&s.to_lowercase())
}

/// `parseFloat` on a `[0-9.]+` match: the longest valid prefix.
fn parse_float_prefix(s: &str) -> f64 {
    let mut end = 0;
    let mut dot = false;
    for (i, c) in s.char_indices() {
        if c.is_ascii_digit() {
            end = i + 1;
        } else if c == '.' && !dot {
            dot = true;
        } else {
            break;
        }
    }
    s[..end].parse::<f64>().unwrap_or(f64::NAN)
}

fn unit_scale(v: f64, unit: &str) -> f64 {
    match unit {
        "k" => v * 1000.0,
        "m" => v * 1_000_000.0,
        _ => v,
    }
}

/// `^([0-9.]+)([km]?)` at the start of `s`; returns (number text, unit, rest).
fn take_number(s: &str) -> Option<(&str, &str, &str)> {
    let n = s.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len());
    if n == 0 {
        return None;
    }
    let (num, rest) = s.split_at(n);
    let (unit, rest) = match rest.chars().next() {
        Some(c @ ('k' | 'm')) => rest.split_at(c.len_utf8()),
        _ => ("", rest),
    };
    Some((num, unit, rest))
}

fn numeric_match(q: &str, value: f64) -> Option<bool> {
    // ^([><=]=?)\s*([0-9.]+)([kmM]?)$
    let op_len = match q.as_bytes() {
        [b'>' | b'<' | b'=', b'=', ..] => 2,
        [b'>' | b'<' | b'=', ..] => 1,
        _ => 0,
    };
    if op_len > 0 {
        let (op, rest) = q.split_at(op_len);
        let rest = rest.trim_start_matches(|c: char| c.is_whitespace());
        if let Some((num, unit, "")) = take_number(rest) {
            let val = unit_scale(parse_float_prefix(num), unit);
            return Some(match op {
                ">" => value > val,
                ">=" => value >= val,
                "<" => value < val,
                "<=" => value <= val,
                _ => value == val,
            });
        }
    }
    // ^([0-9.]+)([kmM]?)-([0-9.]+)([kmM]?)$
    if let Some((n1, u1, rest)) = take_number(q) {
        if let Some(rest) = rest.strip_prefix('-') {
            if let Some((n2, u2, "")) = take_number(rest) {
                let lo = unit_scale(parse_float_prefix(n1), u1);
                let hi = unit_scale(parse_float_prefix(n2), u2);
                return Some(value >= lo && value <= hi);
            }
        }
    }
    None
}

/// `matchAdvancedQuery(combined, query, v.amount)` with the target already cleaned.
fn match_query(clean_target: &str, clean_fields: &[String], clean_query: &str, number: Option<f64>) -> bool {
    if clean_query.is_empty() {
        return true;
    }
    if let Some(n) = number {
        if let Some(hit) = numeric_match(clean_query, n) {
            return hit;
        }
    }
    if clean_query.contains(['|', ',']) {
        let parts: Vec<&str> = clean_query.split(['|', ',']).map(str::trim).filter(|p| !p.is_empty()).collect();
        if !parts.is_empty() {
            return parts.iter().any(|p| match_query(clean_target, clean_fields, p, number));
        }
    }
    let tokens: Vec<&str> = clean_query.split_whitespace().collect();
    let is_neg = |t: &&str| t.starts_with('-') && t.chars().count() > 1;
    let pos: Vec<&str> = tokens.iter().copied().filter(|t| !is_neg(t)).collect();
    for neg in tokens.iter().filter(|t| is_neg(t)).map(|t| &t[1..]) {
        if clean_fields.iter().any(|f| f.contains(neg)) {
            return false;
        }
    }
    if pos.is_empty() {
        return true;
    }
    let multi = clean_fields.len() > 1;
    if !multi {
        return clean_target.contains(&pos.join(" "));
    }
    if pos.len() > 1 {
        let phrase = pos.join(" ");
        return clean_fields[1].contains(&phrase) || clean_target.contains(&phrase);
    }
    clean_fields.iter().any(|f| f.contains(pos[0]))
}

/// `removeAccents(queryText.toLowerCase().trim())`.
pub fn clean_query(q: &str) -> String {
    remove_accents(q.to_lowercase().trim())
}

// ---------- partners ----------

struct Partner {
    id: Value,
    id_str: String,
    name: Option<String>,
    is_project: bool,
    parent_id: Value,
}

pub struct PartnerIndex {
    partners: Vec<Partner>,
    by_id: HashMap<String, usize>,
    by_name: HashMap<String, usize>,
}

impl PartnerIndex {
    pub fn new(rows: &[Value]) -> Self {
        let partners: Vec<Partner> = rows
            .iter()
            .map(|x| Partner {
                id: x.get("id").cloned().unwrap_or(Value::Null),
                id_str: x.get("id").filter(|v| !v.is_null()).map(js_string).unwrap_or_default(),
                name: x.get("name").filter(|v| !v.is_null()).map(js_string),
                is_project: x.get("type").and_then(Value::as_str) == Some("project"),
                parent_id: x.get("parentId").cloned().unwrap_or(Value::Null),
            })
            .collect();
        let mut by_id = HashMap::new();
        let mut by_name = HashMap::new();
        for (i, p) in partners.iter().enumerate() {
            let id_key = p.id_str.trim().to_string();
            let name_key = p.name.as_deref().map(|n| n.trim().to_lowercase()).unwrap_or_default();
            if !id_key.is_empty() {
                by_id.entry(id_key.clone()).or_insert(i);
            }
            let upper = id_key.to_uppercase();
            if !upper.is_empty() {
                by_id.entry(upper).or_insert(i);
            }
            if !name_key.is_empty() {
                by_name.entry(name_key).or_insert(i);
            }
        }
        PartnerIndex { partners, by_id, by_name }
    }

    /// `getPartnerForVoucher(v)` without `strict`.
    fn find(&self, v: &Value) -> Option<usize> {
        let id_str = v.get("partnerId").filter(|x| !x.is_null()).map(|x| js_string(x).trim().to_string()).unwrap_or_default();
        let name_str = v.get("partnerName").filter(|x| !x.is_null()).map(|x| js_string(x).trim().to_string()).unwrap_or_default();
        let mut p = None;
        if !id_str.is_empty() {
            p = self.by_id.get(&id_str).or_else(|| self.by_id.get(&id_str.to_uppercase())).copied();
            if p.is_none() {
                let ex = extract_id_from_parentheses(&id_str);
                if !ex.is_empty() {
                    p = self.by_id.get(&ex).copied();
                }
            }
        }
        if p.is_none() && !name_str.is_empty() {
            p = self.by_name.get(&name_str.to_lowercase()).copied();
            if p.is_none() {
                let ex = extract_id_from_parentheses(&name_str);
                if !ex.is_empty() {
                    p = self.by_id.get(&ex).copied();
                }
            }
        }
        if p.is_none() && !id_str.is_empty() {
            let lower = id_str.to_lowercase();
            p = self.by_name.get(&lower).or_else(|| self.by_id.get(&lower)).copied();
        }
        if p.is_some() {
            return p;
        }
        for s in [&id_str, &name_str] {
            if s.is_empty() {
                continue;
            }
            for inner in paren_groups(s) {
                let inner = inner.trim();
                if inner.is_empty() {
                    continue;
                }
                let lower = inner.to_lowercase();
                p = self.by_id.get(&lower).copied().or_else(|| self.partners.iter().position(|x| x.id_str.to_lowercase() == lower));
                if p.is_some() {
                    break;
                }
                if lower.encode_utf16().count() >= 4 {
                    p = self.partners.iter().position(|x| {
                        x.name.as_deref().is_some_and(|n| !n.is_empty() && n.to_lowercase().contains(&lower))
                            || (js_truthy(Some(&x.id)) && x.id_str.to_lowercase().contains(&lower))
                    });
                    if p.is_some() {
                        break;
                    }
                }
            }
            if p.is_some() {
                break;
            }
        }
        p
    }

    /// `getPartnerNameForVoucher(v)`.
    pub fn name_for(&self, v: &Value) -> String {
        if let Some(i) = self.find(v) {
            let p = &self.partners[i];
            let name = p.name.clone().unwrap_or_else(|| "undefined".into());
            if p.is_project && js_truthy(Some(&p.parent_id)) {
                if let Some(parent) = self.partners.iter().find(|x| x.id == p.parent_id) {
                    return format!("{} ({})", name, parent.name.as_deref().unwrap_or("undefined"));
                }
            }
            return name;
        }
        if js_truthy(v.get("partnerName")) { js_string(&v["partnerName"]) } else { "Khách hàng vãng lai".into() }
    }
}

/// Matches of `/\(([^)]+)\)/g`, inner text only.
fn paren_groups(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(open) = rest.find('(') {
        let after = &rest[open + 1..];
        match after.find(')') {
            Some(0) => rest = after,
            // [^)]+ may contain '(': the regex takes everything up to the first ')'.
            Some(close) => {
                out.push(&after[..close]);
                rest = &after[close + 1..];
            }
            None => break,
        }
    }
    out
}

/// `extractIdFromParentheses`.
fn extract_id_from_parentheses(val: &str) -> String {
    let s = val.trim();
    if !s.ends_with(')') {
        return String::new();
    }
    let mut depth = 0i32;
    for (i, c) in s.char_indices().rev() {
        if c == ')' {
            depth += 1;
        } else if c == '(' {
            depth -= 1;
            if depth == 0 {
                return s[i + 1..s.len() - 1].trim().to_string();
            }
        }
    }
    String::new()
}

// ---------- vouchers ----------

fn is_cash_acc(acc: &str) -> bool {
    acc.starts_with("111") || acc.starts_with("112")
}

impl Voucher {
    pub fn from_json(v: &Value, partners: &PartnerIndex) -> Voucher {
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("").to_string();
        let entries = v.get("entries").and_then(Value::as_array).map(|list| {
            list.iter()
                .map(|e| {
                    js_truthy(Some(e)).then(|| Entry {
                        debit: js_string_or_empty(e.get("debit")).trim().to_string(),
                        credit: js_string_or_empty(e.get("credit")).trim().to_string(),
                        amount: {
                            let a = js_number(e.get("amount"));
                            if a.is_nan() { 0.0 } else { a }
                        },
                    })
                })
                .collect::<Vec<_>>()
        });
        let amount = v.get("amount");
        let amount_display = match amount {
            None | Some(Value::Null) => 0.0,
            a => {
                let n = js_number(a);
                if n.is_nan() { 0.0 } else { n }
            }
        };
        let fallback_amount = js_number(Some(nullish(amount).or(nullish(v.get("totalAmount"))).unwrap_or(&Value::from(0))));
        let id = js_string_or_empty(v.get("id"));
        let description = js_string_or_empty(v.get("description"));
        let partner_name = partners.name_for(v);
        let combined = format!("{id}\t{partner_name}\t{description}");
        let clean_target = clean(&combined);
        let clean_fields = combined.split('\t').map(clean).collect();
        let mut out = Voucher {
            id,
            kind,
            date: v.get("date").and_then(Value::as_str).map(str::to_string),
            partner_name,
            description,
            amount_number: amount.and_then(Value::as_f64).filter(|_| amount.is_some_and(Value::is_number)),
            amount_display,
            fallback_amount,
            entries,
            needs_review: v.get("needsReview") == Some(&Value::Bool(true)),
            funds: Funds::default(),
            listed: false,
            clean_target,
            clean_fields,
        };
        out.funds = out.compute_funds(v);
        out.listed = out.is_native()
            || (out.kind != "sales_quotation"
                && out.kind != "purchase_order"
                && out.entries.as_ref().is_some_and(|es| es.iter().flatten().any(|e| is_cash_acc(&e.debit) || is_cash_acc(&e.credit))));
        out
    }

    /// `cashFundsOf`.
    fn compute_funds(&self, v: &Value) -> Funds {
        fn take(f: &mut Funds, acc: &str) {
            if acc.starts_with("111") {
                f.f111 = true;
            } else if acc.starts_with("112") {
                f.f112 = true;
            }
        }
        let mut f = Funds::default();
        for e in self.entries.iter().flatten().flatten() {
            take(&mut f, &e.debit);
            take(&mut f, &e.credit);
        }
        if !f.f111 && !f.f112 {
            take(&mut f, js_string_or_empty(v.get("paymentMethod")).trim());
        }
        f
    }

    /// `isNativeCashVoucher`.
    pub fn is_native(&self) -> bool {
        matches!(self.kind.as_str(), "receipt" | "payment" | "general_journal") || self.kind.starts_with("escrow_")
    }

    /// `cashDirection(v, fund)` → (receipts, payments).
    pub fn direction(&self, fund: Option<Fund>) -> (f64, f64) {
        let in_fund = |acc: &str| is_cash_acc(acc) && fund.is_none_or(|f| acc.starts_with(f.code()));
        let (mut receipts, mut payments, mut touched) = (0.0, 0.0, false);
        for e in self.entries.iter().flatten().flatten() {
            if is_cash_acc(&e.debit) || is_cash_acc(&e.credit) {
                touched = true;
            }
            if fund.is_none() && is_cash_acc(&e.debit) && is_cash_acc(&e.credit) {
                continue;
            }
            if in_fund(&e.debit) {
                receipts += e.amount;
            }
            if in_fund(&e.credit) {
                payments += e.amount;
            }
        }
        if touched || self.entries.as_ref().is_some_and(|e| !e.is_empty()) {
            return (receipts, payments);
        }
        let a = self.fallback_amount;
        if !a.is_finite() {
            return (0.0, 0.0);
        }
        match self.kind.as_str() {
            "receipt" | "escrow_receive" | "escrow_refund_pay" => (a, 0.0),
            "payment" | "escrow_pay" | "escrow_refund_receive" => (0.0, a),
            _ => (0.0, 0.0),
        }
    }

    fn matches(&self, f: &Filter, clean_query: &str) -> bool {
        if !self.listed || !match_query(&self.clean_target, &self.clean_fields, clean_query, self.amount_number) {
            return false;
        }
        let type_ok = match f.kind {
            TypeFilter::All => true,
            TypeFilter::Receipt => self.direction(f.fund).0 > 0.0,
            TypeFilter::Payment => self.direction(f.fund).1 > 0.0,
            TypeFilter::NeedsReview => self.needs_review,
            TypeFilter::GeneralJournal => self.kind == "general_journal",
        };
        if !type_ok || f.fund.is_some_and(|fund| !self.funds.has(fund)) {
            return false;
        }
        // `v.date < fromDate` is false when v.date is undefined, so undated vouchers pass.
        match &self.date {
            Some(d) => (f.from.is_empty() || d.as_str() >= f.from.as_str()) && (f.to.is_empty() || d.as_str() <= f.to.as_str()),
            None => true,
        }
    }
}

// ---------- natural compare (Intl.Collator("vi", { numeric: true, sensitivity: "base" })) ----------

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Unit {
    Space,
    Punct(char),
    Number(String),
    Letter(String),
}

fn units(s: &str) -> Vec<Unit> {
    let mut out = Vec::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_ascii_digit() {
            let mut n = String::from(c);
            while let Some(&d) = chars.peek().filter(|d| d.is_ascii_digit()) {
                n.push(d);
                chars.next();
            }
            let t = n.trim_start_matches('0');
            out.push(Unit::Number(if t.is_empty() { "0".into() } else { t.into() }));
        } else if c.is_whitespace() {
            out.push(Unit::Space);
        } else if c.is_alphabetic() {
            out.push(Unit::Letter(clean(&c.to_string())));
        } else {
            out.push(Unit::Punct(c));
        }
    }
    out
}

fn cmp_unit(a: &Unit, b: &Unit) -> Ordering {
    match (a, b) {
        (Unit::Number(x), Unit::Number(y)) => x.len().cmp(&y.len()).then_with(|| x.cmp(y)),
        _ => a.cmp(b),
    }
}

pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (ua, ub) = (units(a), units(b));
    for (x, y) in ua.iter().zip(ub.iter()) {
        let o = cmp_unit(x, y);
        if o != Ordering::Equal {
            return o;
        }
    }
    ua.len().cmp(&ub.len())
}

// ---------- the list ----------

pub struct CashBook {
    pub vouchers: Vec<Voucher>,
    /// Indices of listed vouchers sorted like filterCash (date desc, then naturalCompare(b.id, a.id)).
    /// Filtering keeps this order, which equals a stable sort of the filtered subset.
    sorted: Vec<usize>,
    pub balance111: f64,
    pub balance112: f64,
    pub total_receipts: f64,
    pub total_payments: f64,
}

impl CashBook {
    pub fn new(vouchers: Vec<Voucher>, initial_balances: &Value, voucher_json: &[Value]) -> CashBook {
        let mut sorted: Vec<usize> = (0..vouchers.len()).filter(|&i| vouchers[i].listed).collect();
        sorted.sort_by(|&a, &b| {
            let (va, vb) = (&vouchers[a], &vouchers[b]);
            let (da, db) = (va.date.as_deref().unwrap_or(""), vb.date.as_deref().unwrap_or(""));
            db.cmp(da).then_with(|| natural_cmp(&vb.id, &va.id))
        });
        let (mut total_receipts, mut total_payments) = (0.0, 0.0);
        for v in vouchers.iter().filter(|v| v.kind != "sales_quotation" && v.kind != "purchase_order") {
            let (r, p) = v.direction(None);
            total_receipts += r;
            total_payments += p;
        }
        CashBook {
            balance111: account_balance("111", initial_balances, voucher_json),
            balance112: account_balance("112", initial_balances, voucher_json),
            vouchers,
            sorted,
            total_receipts,
            total_payments,
        }
    }

    /// `filterCash` → indices into `vouchers`, in display order.
    pub fn filter(&self, f: &Filter) -> Vec<usize> {
        let q = clean_query(&f.query);
        self.sorted.iter().copied().filter(|&i| self.vouchers[i].matches(f, &q)).collect()
    }

    /// `calculateCashListTotals(filteredCashList, selectedCashFund())`.
    pub fn totals(&self, list: &[usize], fund: Option<Fund>) -> (f64, f64) {
        list.iter().fold((0.0, 0.0), |(r, p), &i| {
            let (dr, dp) = self.vouchers[i].direction(fund);
            (r + dr, p + dp)
        })
    }
}

/// `getAccountBalance(code)` for 111/112 (no TT133 alias applies to these codes).
fn account_balance(code: &str, initial: &Value, vouchers: &[Value]) -> f64 {
    let ob = initial.get(code);
    let signed = |ob: &Value| {
        let sign = if ob.get("type").and_then(Value::as_str) == Some("credit") { -1.0 } else { 1.0 };
        let b = js_number(ob.get("balance"));
        sign * if b.is_nan() { 0.0 } else { b }
    };
    let mut net = ob.filter(|o| js_truthy(Some(o))).map(signed).unwrap_or(0.0);
    for v in vouchers {
        let Some(entries) = v.get("entries").and_then(Value::as_array) else { continue };
        for e in entries.iter().filter(|e| js_truthy(Some(e))) {
            let amount = {
                let a = js_number(e.get("amount"));
                if a.is_nan() { 0.0 } else { a }
            };
            let side = |k: &str| e.get(k).filter(|x| !x.is_null()).map(js_string).unwrap_or_default().trim().to_string();
            if side("debit") == code {
                net += amount;
            }
            if side("credit") == code {
                net -= amount;
            }
        }
    }
    let credit = ob.and_then(|o| o.get("type")).and_then(Value::as_str) == Some("credit");
    let r = if credit { -net } else { net };
    if r == 0.0 || r.is_nan() { 0.0 } else { r }
}

// ---------- row view ----------

pub struct RowView {
    pub id: String,
    pub kind: String,
    pub date: String,
    pub partner: Option<String>,
    pub description: String,
    pub amount: String,
    pub type_label: String,
    pub badge: &'static str,
    pub fund_label: &'static str,
    pub native: bool,
    pub editable: bool,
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

impl Voucher {
    pub fn row(&self) -> RowView {
        let journal = self.kind == "general_journal";
        let native = self.is_native();
        let receipt_kind = matches!(self.kind.as_str(), "receipt" | "escrow_receive" | "escrow_refund_pay");
        let (type_label, is_receipt, amount) = if native {
            let label = if journal { "Phiếu KT" } else if receipt_kind { "Phiếu Thu" } else { "Phiếu Chi" };
            (label.to_string(), receipt_kind, self.amount_display)
        } else {
            let (r, p) = self.direction(None);
            (source_label(&self.kind).map(str::to_string).unwrap_or_else(|| self.kind.clone()), r >= p, r.max(p))
        };
        let fund_label = if journal {
            ""
        } else {
            match (self.funds.f111, self.funds.f112) {
                (true, true) => "Tiền mặt + Ngân hàng",
                (true, false) => "Tiền mặt (111)",
                (false, true) => "Ngân hàng (112)",
                _ => "",
            }
        };
        RowView {
            id: self.id.clone(),
            kind: self.kind.clone(),
            date: self.date.as_deref().map(|d| d.split('-').rev().collect::<Vec<_>>().join("/")).unwrap_or_default(),
            partner: (!journal).then(|| self.partner_name.clone()),
            description: self.description.clone(),
            amount: format_vnd(amount).replacen('đ', "", 1),
            type_label,
            badge: if journal { "badge-info" } else if is_receipt { "badge-success" } else { "badge-danger" },
            fund_label,
            native,
            editable: matches!(self.kind.as_str(), "receipt" | "payment") || journal,
        }
    }
}

/// `new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(x)`: "1.234.567 ₫".
pub fn format_vnd(x: f64) -> String {
    let x = if x.is_nan() { 0.0 } else { x };
    let neg = x < 0.0 || (x == 0.0 && x.is_sign_negative());
    // Intl rounds half away from zero ("halfExpand").
    let r = x.abs().round();
    let digits = format!("{r:.0}");
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(c);
    }
    format!("{}{}\u{a0}₫", if neg { "-" } else { "" }, grouped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vnd() {
        assert_eq!(format_vnd(1234567.0), "1.234.567\u{a0}₫");
        assert_eq!(format_vnd(0.0), "0\u{a0}₫");
        assert_eq!(format_vnd(-1500.5), "-1.501\u{a0}₫");
    }

    #[test]
    fn query() {
        let t = clean("PT001\tCông ty An Trung\tThu tiền hàng");
        let f: Vec<String> = "PT001\tCông ty An Trung\tThu tiền hàng".split('\t').map(clean).collect();
        assert!(match_query(&t, &f, &clean_query("an tr"), None));
        assert!(match_query(&t, &f, &clean_query("tiền"), None));
        assert!(!match_query(&t, &f, &clean_query("-tien"), None));
        assert!(match_query(&t, &f, &clean_query("xyz|trung"), None));
        assert!(match_query(&t, &f, &clean_query(">1k"), Some(1500.0)));
        assert!(!match_query(&t, &f, &clean_query("2k-3k"), Some(1500.0)));
    }

    #[test]
    fn natural() {
        assert_eq!(natural_cmp("PT9", "PT10"), Ordering::Less);
        assert_eq!(natural_cmp("pt10", "PT10"), Ordering::Equal);
        assert_eq!(extract_id_from_parentheses("Anh A (KH01)"), "KH01");
    }
}
