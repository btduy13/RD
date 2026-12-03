//! Reads the DB copy and builds the cash-screen snapshot: vouchers with the partner name resolved the way
//! `getPartnerNameForVoucher` does (utils.js L537-L650), plus the two fund balances and the load timings.

use std::collections::HashMap;
use std::time::Instant;

use cash_core::{account_balance, is_cash_voucher, Entry, Opening, Snapshot, Voucher};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::Value;

/// JS `String(x || "").trim()` for a loosely typed JSON field.
fn s(v: &Value) -> String {
    match v {
        Value::String(x) => x.trim().to_string(),
        Value::Number(n) if n.as_f64().map_or(false, |f| f != 0.0) => n.to_string(),
        Value::Bool(true) => "true".into(),
        _ => String::new(),
    }
}

/// JS `String(x ?? "")` without trim, for fields shown as typed (description, partner name).
fn raw(v: &Value) -> String {
    match v {
        Value::String(x) => x.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// JS `Number(x) || 0`.
fn num0(v: &Value) -> f64 {
    let f = match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(x) => x.trim().parse::<f64>().unwrap_or(0.0),
        Value::Bool(true) => 1.0,
        _ => 0.0,
    };
    if f.is_finite() {
        f
    } else {
        0.0
    }
}

fn opt_num(v: &Value) -> Option<f64> {
    v.as_f64()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawEntry {
    debit: Value,
    credit: Value,
    amount: Value,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawVoucher {
    id: Value,
    date: Value,
    #[serde(rename = "type")]
    kind: Value,
    #[serde(rename = "partnerId")]
    partner_id: Value,
    #[serde(rename = "partnerName")]
    partner_name: Value,
    description: Value,
    amount: Value,
    #[serde(rename = "totalAmount")]
    total_amount: Value,
    #[serde(rename = "paymentMethod")]
    payment_method: Value,
    #[serde(rename = "needsReview")]
    needs_review: Value,
    entries: Value,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawPartner {
    id: Value,
    name: Value,
    #[serde(rename = "type")]
    kind: Value,
    #[serde(rename = "parentId")]
    parent_id: Value,
}

struct Partner {
    id: String,
    name: String,
    kind: String,
    parent_id: String,
}

struct Partners {
    list: Vec<Partner>,
    by_id: HashMap<String, usize>,
    by_name: HashMap<String, usize>,
}

/// utils.js `extractIdFromParentheses` L246.
fn extract_id_from_parentheses(val: &str) -> String {
    let st = val.trim();
    if !st.ends_with(')') {
        return String::new();
    }
    let chars: Vec<char> = st.chars().collect();
    let mut depth = 0i32;
    for i in (0..chars.len()).rev() {
        if chars[i] == ')' {
            depth += 1;
        } else if chars[i] == '(' {
            depth -= 1;
            if depth == 0 {
                return chars[i + 1..chars.len() - 1].iter().collect::<String>().trim().to_string();
            }
        }
    }
    String::new()
}

/// Matches of `/\(([^)]+)\)/g`, returning the text between the brackets.
fn paren_groups(st: &str) -> Vec<String> {
    let chars: Vec<char> = st.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '(' {
            if let Some(off) = chars[i + 1..].iter().position(|&c| c == ')') {
                if off >= 1 {
                    out.push(chars[i + 1..i + 1 + off].iter().collect());
                    i += off + 2;
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

impl Partners {
    fn new(list: Vec<Partner>) -> Self {
        let mut by_id = HashMap::new();
        let mut by_name = HashMap::new();
        for (i, p) in list.iter().enumerate() {
            let id = p.id.trim();
            let name = p.name.trim().to_lowercase();
            if !id.is_empty() {
                by_id.entry(id.to_string()).or_insert(i);
                by_id.entry(id.to_uppercase()).or_insert(i);
            }
            if !name.is_empty() {
                by_name.entry(name).or_insert(i);
            }
        }
        Partners { list, by_id, by_name }
    }

    /// utils.js `getPartnerForVoucher` L537 (non-strict).
    fn find(&self, partner_id: &str, partner_name: &str) -> Option<usize> {
        let pid = partner_id.trim();
        let pname = partner_name.trim();
        let mut p: Option<usize> = None;
        if !pid.is_empty() {
            p = self.by_id.get(pid).or_else(|| self.by_id.get(&pid.to_uppercase())).copied();
            if p.is_none() {
                let ext = extract_id_from_parentheses(pid);
                if !ext.is_empty() {
                    p = self.by_id.get(&ext).copied();
                }
            }
        }
        if p.is_none() && !pname.is_empty() {
            p = self.by_name.get(&pname.to_lowercase()).copied();
            if p.is_none() {
                let ext = extract_id_from_parentheses(pname);
                if !ext.is_empty() {
                    p = self.by_id.get(&ext).copied();
                }
            }
        }
        if p.is_none() && !pid.is_empty() {
            let l = pid.to_lowercase();
            p = self.by_name.get(&l).or_else(|| self.by_id.get(&l)).copied();
        }
        if p.is_none() {
            'outer: for st in [pid, pname] {
                if st.is_empty() {
                    continue;
                }
                for inner in paren_groups(st) {
                    let inner = inner.trim().to_string();
                    if inner.is_empty() {
                        continue;
                    }
                    let il = inner.to_lowercase();
                    p = self
                        .by_id
                        .get(&il)
                        .copied()
                        .or_else(|| self.list.iter().position(|x| x.id.to_lowercase() == il));
                    if p.is_some() {
                        break 'outer;
                    }
                    if il.encode_utf16().count() >= 4 {
                        p = self.list.iter().position(|x| {
                            (!x.name.is_empty() && x.name.to_lowercase().contains(&il))
                                || (!x.id.is_empty() && x.id.to_lowercase().contains(&il))
                        });
                        if p.is_some() {
                            break 'outer;
                        }
                    }
                }
            }
        }
        p
    }

    /// utils.js `getPartnerNameForVoucher` L640.
    fn display_name(&self, partner_id: &str, partner_name: &str) -> String {
        if let Some(i) = self.find(partner_id, partner_name) {
            let p = &self.list[i];
            if p.kind == "project" && !p.parent_id.is_empty() {
                if let Some(parent) = self.list.iter().find(|x| x.id == p.parent_id) {
                    return format!("{} ({})", p.name, parent.name);
                }
            }
            return p.name.clone();
        }
        if partner_name.is_empty() {
            "Khách hàng vãng lai".to_string()
        } else {
            partner_name.to_string()
        }
    }
}

/// Parses the `data` JSON column row by row; returns the rows and how many failed to parse.
fn read_json_column<T: for<'de> Deserialize<'de>>(conn: &Connection, sql: &str) -> rusqlite::Result<(Vec<T>, usize)> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    let mut skipped = 0;
    while let Some(row) = rows.next()? {
        let data: String = row.get(0)?;
        match serde_json::from_str::<T>(&data) {
            Ok(v) => out.push(v),
            Err(_) => skipped += 1,
        }
    }
    Ok((out, skipped))
}

fn opening_of(conn: &Connection, code: &str) -> Opening {
    let json: Option<String> =
        conn.query_row("SELECT value FROM metadata WHERE key = 'initialBalances'", [], |r| r.get(0)).ok();
    let Some(v) = json.and_then(|j| serde_json::from_str::<Value>(&j).ok()) else { return Opening::default() };
    let ob = &v[code];
    Opening { balance: num0(&ob["balance"]), credit: ob["type"] == "credit" }
}

/// Reads the DB copy read-only. `fill_to` > cash vouchers appends clones (ids `<id>~<n>`) until that many cash
/// vouchers exist; the JS harness does the same, so both screens hold the same synthetic rows.
pub fn snapshot(db_path: &str, fill_to: usize) -> Result<(Snapshot, LoadTimings), String> {
    let t0 = Instant::now();
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let (raw_vouchers, skipped_v): (Vec<RawVoucher>, usize) =
        read_json_column(&conn, "SELECT data FROM vouchers").map_err(|e| e.to_string())?;
    let (raw_partners, skipped_p): (Vec<RawPartner>, usize) =
        read_json_column(&conn, "SELECT data FROM partners").map_err(|e| e.to_string())?;
    let open111 = opening_of(&conn, "111");
    let open112 = opening_of(&conn, "112");
    let db_parse_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let t1 = Instant::now();
    let partners = Partners::new(
        raw_partners
            .iter()
            .map(|p| Partner { id: raw(&p.id), name: raw(&p.name), kind: raw(&p.kind), parent_id: raw(&p.parent_id) })
            .collect(),
    );
    let mut vouchers: Vec<Voucher> = raw_vouchers
        .iter()
        .map(|r| {
            let pid = raw(&r.partner_id);
            let pname = raw(&r.partner_name);
            Voucher {
                id: raw(&r.id),
                date: raw(&r.date),
                kind: raw(&r.kind),
                partner_name: partners.display_name(&pid, &pname),
                partner_id: pid,
                description: raw(&r.description),
                amount: opt_num(&r.amount),
                total_amount: opt_num(&r.total_amount),
                payment_method: s(&r.payment_method),
                needs_review: r.needs_review == Value::Bool(true),
                entries: r
                    .entries
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter(|e| e.is_object())
                            .filter_map(|e| RawEntry::deserialize(e).ok())
                            .map(|e| Entry { debit: s(&e.debit), credit: s(&e.credit), amount: num0(&e.amount) })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        })
        .collect();
    let resolve_ms = t1.elapsed().as_secs_f64() * 1000.0;

    // Balances use every real voucher (the JS KPI does), so they are computed before any synthetic fill.
    let cash_balance = account_balance(vouchers.iter(), open111, "111");
    let bank_balance = account_balance(vouchers.iter(), open112, "112");

    let real_cash: Vec<usize> = vouchers.iter().enumerate().filter(|(_, v)| is_cash_voucher(v)).map(|(i, _)| i).collect();
    let real_total = vouchers.len();
    if fill_to > real_cash.len() && !real_cash.is_empty() {
        let mut n = 0usize;
        while real_cash.len() + n < fill_to {
            let src = &vouchers[real_cash[n % real_cash.len()]];
            let mut c = src.clone();
            c.id = format!("{}~{}", src.id, n / real_cash.len() + 1);
            vouchers.push(c);
            n += 1;
        }
    }

    let snap = Snapshot {
        vouchers,
        cash_balance,
        bank_balance,
        real_voucher_count: real_total,
        partner_count: partners.list.len(),
        skipped_rows: skipped_v + skipped_p,
    };
    Ok((snap, LoadTimings { db_parse_ms, resolve_ms, serialize_ms: 0.0, json_bytes: 0 }))
}

/// Where the backend time went; read by the scenario through the `last_load_timings` command.
#[derive(serde::Serialize, Clone, Default)]
pub struct LoadTimings {
    pub db_parse_ms: f64,
    pub resolve_ms: f64,
    pub serialize_ms: f64,
    pub json_bytes: usize,
}
