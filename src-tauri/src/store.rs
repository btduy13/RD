//! Local SQLite store: the same schema, SQL and schema migrations as main.js (initDatabase, saveStateToSQLite,
//! saveStateDeltaToSQLite, readStateFromSQLite, runSchemaMigrations). Records stay as the JSON text the page sent,
//! so the stored `data` column is byte-for-byte what Electron's JSON.stringify writes.

use indexmap::IndexMap;
use rusqlite::{params, types::Value as Sql, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::Value;
use std::path::Path;

pub const SCHEMA_VERSION: i64 = 4;

/// js/core/state-diff.js STATE_METADATA_KEYS.
pub const METADATA_KEYS: &[&str] = &[
    "companyName",
    "address",
    "taxCode",
    "accountingStandard",
    "preparerName",
    "chiefAccountantName",
    "directorName",
    "allowNegativeStock",
    "initialBalances",
    "partnerOpeningBalances",
    "partnerOpeningBalanceTs",
    "deletedIds",
    "deletedCloudKeys",
    "_deletedCloudKeyTs",
    "_lastPulledCloudTs",
    "_cloudDatasetIdentity",
    "_pendingCloudWrite",
    "cashEntries",
    "escrowItems",
    "employees",
    "payrolls",
    "fixedAssets",
    "taxSettings",
    "salesTemplatesData",
    "users",
    "actionLogs",
    "provisionEvidence",
    "writtenOffDebts",
    "lockedThrough",
    "lockedThroughInfo",
    "lockHolds",
    "accountVault",
    "schemaVersion",
];

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS vouchers (id TEXT PRIMARY KEY, type TEXT, date TEXT, data TEXT, _updatedAt INTEGER, _sessionId TEXT);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT, unit TEXT, stock REAL, avgCost REAL, data TEXT, _updatedAt INTEGER);
CREATE TABLE IF NOT EXISTS partners (id TEXT PRIMARY KEY, name TEXT, type TEXT, data TEXT, _updatedAt INTEGER);
";

const UPSERT_VOUCHER: &str =
    "INSERT OR REPLACE INTO vouchers (id, type, date, data, _updatedAt, _sessionId) VALUES (?, ?, ?, ?, ?, ?)";
const UPSERT_PRODUCT: &str =
    "INSERT OR REPLACE INTO products (id, name, unit, stock, avgCost, data, _updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)";
const UPSERT_PARTNER: &str =
    "INSERT OR REPLACE INTO partners (id, name, type, data, _updatedAt) VALUES (?, ?, ?, ?, ?)";
const UPSERT_METADATA: &str = "INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)";

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    conn.execute_batch(SCHEMA)?;
    let has_version: Option<String> =
        conn.query_row("SELECT value FROM metadata WHERE key = 'schemaVersion'", [], |r| r.get(0)).optional()?;
    if has_version.is_none() {
        conn.execute(UPSERT_METADATA, params!["schemaVersion", SCHEMA_VERSION.to_string()])?;
    }
    Ok(conn)
}

/// JS truthiness of a JSON value (`v.x || default`, `if (!v.id)`).
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// The value better-sqlite3 binds for `v.x || fallback`.
fn or(v: &Value, fallback: Sql) -> Sql {
    if !truthy(v) {
        return fallback;
    }
    match v {
        Value::String(s) => Sql::Text(s.clone()),
        Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::Bool(_) => Sql::Integer(1),
        other => Sql::Text(other.to_string()),
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Cols {
    id: Value,
    #[serde(rename = "type")]
    kind: Value,
    date: Value,
    name: Value,
    unit: Value,
    stock: Value,
    #[serde(rename = "avgCost")]
    avg_cost: Value,
    #[serde(rename = "_updatedAt")]
    updated_at: Value,
    #[serde(rename = "_sessionId")]
    session_id: Value,
}

#[derive(Clone, Copy)]
enum Table {
    Vouchers,
    Products,
    Partners,
}

impl Table {
    fn name(self) -> &'static str {
        match self {
            Table::Vouchers => "vouchers",
            Table::Products => "products",
            Table::Partners => "partners",
        }
    }
}

/// One record: skipped like JS when it is not an object with a truthy id.
fn upsert(tx: &rusqlite::Transaction<'_>, table: Table, raw: &RawValue) -> rusqlite::Result<()> {
    let Ok(c) = serde_json::from_str::<Cols>(raw.get()) else { return Ok(()) };
    if !truthy(&c.id) {
        return Ok(());
    }
    let text = Sql::Text(raw.get().to_string());
    let empty = || Sql::Text(String::new());
    let zero = || Sql::Integer(0);
    let id = or(&c.id, empty());
    match table {
        Table::Vouchers => tx.prepare_cached(UPSERT_VOUCHER)?.execute(params![
            id,
            or(&c.kind, empty()),
            or(&c.date, empty()),
            text,
            or(&c.updated_at, zero()),
            or(&c.session_id, empty())
        ])?,
        Table::Products => tx.prepare_cached(UPSERT_PRODUCT)?.execute(params![
            id,
            or(&c.name, empty()),
            or(&c.unit, empty()),
            or(&c.stock, zero()),
            or(&c.avg_cost, zero()),
            text,
            or(&c.updated_at, zero())
        ])?,
        Table::Partners => tx.prepare_cached(UPSERT_PARTNER)?.execute(params![
            id,
            or(&c.name, empty()),
            or(&c.kind, empty()),
            text,
            or(&c.updated_at, zero())
        ])?,
    };
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Changes<'a> {
    #[serde(borrow)]
    upsert: Option<Vec<&'a RawValue>>,
    #[serde(rename = "deleteIds")]
    delete_ids: Option<Vec<Value>>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Delta<'a> {
    metadata: Option<IndexMap<String, Value>>,
    #[serde(borrow)]
    vouchers: Option<Changes<'a>>,
    #[serde(borrow)]
    products: Option<Changes<'a>>,
    #[serde(borrow)]
    partners: Option<Changes<'a>>,
}

fn apply_changes(tx: &rusqlite::Transaction<'_>, table: Table, changes: &Changes<'_>) -> rusqlite::Result<()> {
    for raw in changes.upsert.iter().flatten() {
        upsert(tx, table, raw)?;
    }
    let delete = format!("DELETE FROM {} WHERE id = ?", table.name());
    for id in changes.delete_ids.iter().flatten().filter(|id| truthy(id)) {
        tx.prepare_cached(&delete)?.execute([or(id, Sql::Null)])?;
    }
    Ok(())
}

/// saveStateDeltaToSQLite. `delta_json` is JSON.stringify(delta) from the page, so record text is kept exactly.
pub fn write_delta(conn: &mut Connection, delta_json: &str) -> Result<(), String> {
    let delta: Delta<'_> = serde_json::from_str(delta_json).map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    if let Some(meta) = &delta.metadata {
        for (key, value) in meta {
            // main.js binds the value as given; the page always sends a JSON-encoded string.
            tx.prepare_cached(UPSERT_METADATA)
                .and_then(|mut s| s.execute(params![key, or_raw(value)]))
                .map_err(|e| e.to_string())?;
        }
    }
    for (table, changes) in
        [(Table::Vouchers, &delta.vouchers), (Table::Products, &delta.products), (Table::Partners, &delta.partners)]
    {
        if let Some(changes) = changes {
            apply_changes(&tx, table, changes).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

fn or_raw(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::String(s) => Sql::Text(s.clone()),
        Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::Bool(b) => Sql::Integer(i64::from(*b)),
        other => Sql::Text(other.to_string()),
    }
}

type Map = IndexMap<String, Box<RawValue>>;

fn raw(s: &str) -> Box<RawValue> {
    RawValue::from_string(s.to_string()).unwrap_or_else(|_| RawValue::from_string("null".into()).expect("null is JSON"))
}

/// JS `Number(x)` for the schemaVersion field.
fn js_number(v: Option<&RawValue>) -> f64 {
    match v.map(|r| serde_json::from_str::<Value>(r.get())) {
        None => f64::NAN,
        Some(Ok(Value::Number(n))) => n.as_f64().unwrap_or(f64::NAN),
        Some(Ok(Value::String(s))) if s.trim().is_empty() => 0.0,
        Some(Ok(Value::String(s))) => s.trim().parse().unwrap_or(f64::NAN),
        Some(Ok(Value::Bool(b))) => f64::from(u8::from(b)),
        Some(Ok(Value::Null)) => 0.0,
        _ => f64::NAN,
    }
}

fn js_number_text(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn raw_truthy(v: Option<&RawValue>) -> bool {
    v.and_then(|r| serde_json::from_str::<Value>(r.get()).ok()).is_some_and(|v| truthy(&v))
}

/// runSchemaMigrations on the top-level keys of the state.
fn migrate(state: &mut Map) -> Result<(), String> {
    let parsed = js_number(state.get("schemaVersion").map(|b| &**b));
    let version = if parsed.is_nan() || parsed == 0.0 { 1.0 } else { parsed };
    if version > SCHEMA_VERSION as f64 {
        return Err(format!(
            "Phiên bản dữ liệu {} mới hơn phiên bản ứng dụng hỗ trợ ({SCHEMA_VERSION}).",
            js_number_text(version)
        ));
    }
    if version < 2.0 && !raw_truthy(state.get("partnerOpeningBalanceTs").map(|b| &**b)) {
        state.insert("partnerOpeningBalanceTs".into(), raw("{}"));
    }
    if version < 3.0 {
        let is_array = state.get("deletedCloudKeys").is_some_and(|r| r.get().trim_start().starts_with('['));
        if !is_array {
            state.insert("deletedCloudKeys".into(), raw("[]"));
        }
    }
    state.insert("schemaVersion".into(), raw(&SCHEMA_VERSION.to_string()));
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// write-state-file: runSchemaMigrations(JSON.parse(json)) then saveStateToSQLite.
pub fn write_full(conn: &mut Connection, json: &str) -> Result<(), String> {
    let mut state: Map = serde_json::from_str(json).map_err(|e| e.to_string())?;
    migrate(&mut state)?;
    let list = |key: &str| -> Result<Vec<Box<RawValue>>, String> {
        match state.get(key) {
            Some(r) if r.get().trim_start().starts_with('[') => {
                serde_json::from_str(r.get()).map_err(|e| e.to_string())
            }
            _ => Ok(Vec::new()),
        }
    };
    let (vouchers, products, partners) = (list("vouchers")?, list("products")?, list("partners")?);
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    {
        let mut meta = tx.prepare_cached(UPSERT_METADATA).map_err(|e| e.to_string())?;
        for key in METADATA_KEYS {
            let value = state.get(*key).map(|r| r.get().to_string()).unwrap_or_else(|| "null".into());
            meta.execute(params![key, value]).map_err(|e| e.to_string())?;
        }
        let last = state.get("_lastModified").filter(|r| raw_truthy(Some(r))).map(|r| r.get().to_string());
        meta.execute(params!["_lastModified", last.unwrap_or_else(|| now_ms().to_string())])
            .map_err(|e| e.to_string())?;
    }
    for (table, rows) in [(Table::Vouchers, &vouchers), (Table::Products, &products), (Table::Partners, &partners)] {
        tx.execute(&format!("DELETE FROM {}", table.name()), []).map_err(|e| e.to_string())?;
        for row in rows {
            upsert(&tx, table, row).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

fn push_rows(conn: &Connection, table: Table, out: &mut String) -> rusqlite::Result<usize> {
    let mut stmt = conn.prepare(&format!("SELECT data FROM {}", table.name()))?;
    let mut rows = stmt.query([])?;
    let mut n = 0;
    while let Some(row) = rows.next()? {
        let Some(data) = row.get::<_, Option<String>>(0)? else { continue };
        // readStateFromSQLite skips rows that fail JSON.parse.
        if serde_json::from_str::<serde::de::IgnoredAny>(&data).is_err() {
            continue;
        }
        if n > 0 {
            out.push(',');
        }
        out.push_str(&data);
        n += 1;
    }
    Ok(n)
}

const LIST_KEYS: [&str; 3] = ["products", "partners", "vouchers"];

/// read-state-file's `{ ok: true, data, isEmpty }`, as JSON text. Key order follows readStateFromSQLite.
pub fn read_state(conn: &Connection) -> Result<String, String> {
    let mut state: Map = IndexMap::new();
    for (k, v) in [
        ("companyName", "\"\""),
        ("address", "\"\""),
        ("taxCode", "\"\""),
        ("accountingStandard", "\"TT200\""),
        ("initialBalances", "{}"),
        ("partnerOpeningBalances", "{}"),
        ("deletedIds", "[]"),
        ("deletedCloudKeys", "[]"),
        ("_deletedCloudKeyTs", "{}"),
        ("products", "[]"),
        ("partners", "[]"),
        ("vouchers", "[]"),
    ] {
        state.insert(k.into(), raw(v));
    }
    {
        let mut stmt = conn.prepare("SELECT key, value FROM metadata").map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let key: String = row.get(0).map_err(|e| e.to_string())?;
            if key != "_lastModified" && !METADATA_KEYS.contains(&key.as_str()) {
                continue;
            }
            let Some(value) = row.get::<_, Option<String>>(1).map_err(|e| e.to_string())? else { continue };
            let Ok(parsed) = RawValue::from_string(value.trim().to_string()) else { continue };
            if parsed.get() != "null" {
                state.insert(key, parsed);
            }
        }
    }
    migrate(&mut state)?;

    let mut out = String::with_capacity(48 << 20);
    out.push_str(r#"{"ok":true,"data":{"#);
    let mut counts = [0usize; 3];
    for (i, (key, value)) in state.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&serde_json::to_string(key).map_err(|e| e.to_string())?);
        out.push(':');
        if let Some(pos) = LIST_KEYS.iter().position(|k| k == key) {
            out.push('[');
            let table = [Table::Products, Table::Partners, Table::Vouchers][pos];
            counts[pos] = push_rows(conn, table, &mut out).map_err(|e| e.to_string())?;
            out.push(']');
        } else {
            out.push_str(value.get());
        }
    }
    let is_empty = counts[2] == 0 && counts[0] == 0;
    out.push_str(&format!(r#"}},"isEmpty":{is_empty}}}"#));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("tempdir");
        let conn = open(&dir.path().join("data").join("rd_local.db")).expect("open");
        (dir, conn)
    }

    fn state(conn: &Connection) -> Value {
        serde_json::from_str(&read_state(conn).expect("read")).expect("valid json")
    }

    #[test]
    fn new_database_has_schema_and_version() {
        let (_d, conn) = db();
        let v: String =
            conn.query_row("SELECT value FROM metadata WHERE key='schemaVersion'", [], |r| r.get(0)).unwrap();
        assert_eq!(v, "4");
        let s = state(&conn);
        assert_eq!(s["ok"], true);
        assert_eq!(s["isEmpty"], true);
        assert_eq!(s["data"]["accountingStandard"], "TT200");
        assert_eq!(s["data"]["schemaVersion"], 4);
        assert!(s["data"].get("partnerOpeningBalanceTs").is_none(), "a v4 database skips the v1 migration, as in JS");
    }

    #[test]
    fn delta_upserts_and_deletes_and_keeps_record_text() {
        let (_d, mut conn) = db();
        let voucher = r#"{"id":"PT0001","type":"receipt","date":"2026-12-03","amount":1500000.5,"note":"Thu tiền","_updatedAt":1764720000000}"#;
        let delta = format!(
            r#"{{"metadata":{{"companyName":"\"Rạng Đông\""}},"vouchers":{{"upsert":[{voucher},{{"id":""}},null]}},"partners":{{"upsert":[{{"id":"KH1","name":"Anh Thế","type":"customer"}}]}}}}"#
        );
        write_delta(&mut conn, &delta).unwrap();
        let stored: (String, String, String, i64, String) = conn
            .query_row("SELECT type, date, data, _updatedAt, _sessionId FROM vouchers WHERE id='PT0001'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap();
        assert_eq!(stored, ("receipt".into(), "2026-12-03".into(), voucher.into(), 1764720000000, String::new()));
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM vouchers", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "records without a truthy id are skipped");
        let s = state(&conn);
        assert_eq!(s["data"]["companyName"], "Rạng Đông");
        assert_eq!(s["data"]["partners"][0]["name"], "Anh Thế");
        assert_eq!(s["isEmpty"], false);

        write_delta(&mut conn, r#"{"vouchers":{"deleteIds":["PT0001","",null]}}"#).unwrap();
        assert_eq!(state(&conn)["data"]["vouchers"], serde_json::json!([]));
    }

    #[test]
    fn full_write_replaces_tables_and_nulls_missing_metadata() {
        let (_d, mut conn) = db();
        write_delta(&mut conn, r#"{"metadata":{"taxCode":"\"0301\""},"vouchers":{"upsert":[{"id":"OLD"}]}}"#).unwrap();
        write_full(
            &mut conn,
            r#"{"companyName":"RD","vouchers":[{"id":"BH1","type":"sales"}],"products":[{"id":"SP1","name":"Ống","stock":8,"avgCost":72900.5}],"partners":[],"_lastModified":42}"#,
        )
        .unwrap();
        let s = state(&conn);
        assert_eq!(s["data"]["vouchers"], serde_json::json!([{"id":"BH1","type":"sales"}]));
        assert_eq!(s["data"]["taxCode"], "", "a full save writes null, which reads back as the default");
        assert_eq!(s["data"]["_lastModified"], 42);
        let (stock, cost): (f64, f64) = conn
            .query_row("SELECT stock, avgCost FROM products WHERE id='SP1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((stock, cost), (8.0, 72900.5));
    }

    #[test]
    fn read_skips_rows_that_are_not_json() {
        let (_d, conn) = db();
        conn.execute("INSERT INTO vouchers (id, data) VALUES ('BAD', '{not json')", []).unwrap();
        conn.execute("INSERT INTO vouchers (id, data) VALUES ('OK', '{\"id\":\"OK\"}')", []).unwrap();
        assert_eq!(state(&conn)["data"]["vouchers"], serde_json::json!([{"id":"OK"}]));
    }

    #[test]
    fn migrations_match_run_schema_migrations() {
        let (_d, mut conn) = db();
        write_full(&mut conn, r#"{"schemaVersion":1,"deletedCloudKeys":"x","vouchers":[]}"#).unwrap();
        let s = state(&conn);
        assert_eq!(s["data"]["deletedCloudKeys"], serde_json::json!([]));
        assert_eq!(s["data"]["partnerOpeningBalanceTs"], serde_json::json!({}));
        assert_eq!(s["data"]["schemaVersion"], 4);

        let err = write_full(&mut conn, r#"{"schemaVersion":5}"#).unwrap_err();
        assert_eq!(err, "Phiên bản dữ liệu 5 mới hơn phiên bản ứng dụng hỗ trợ (4).");
        conn.execute("UPDATE metadata SET value='7' WHERE key='schemaVersion'", []).unwrap();
        assert_eq!(read_state(&conn).unwrap_err(), "Phiên bản dữ liệu 7 mới hơn phiên bản ứng dụng hỗ trợ (4).");
    }
}
