//! Reads a COPY of the real SQLite DB (same approach as spike/tauri): the live file is never opened.

use crate::cash::{CashBook, PartnerIndex, Voucher};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::PathBuf;
use std::time::Instant;

pub struct Loaded {
    pub book: CashBook,
    pub timings: String,
}

fn copy_db() -> Result<PathBuf, String> {
    let src = std::env::var("RD_SPIKE_DB").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("rd-accounting").join("data").join("rd_local.db")
    });
    let dst = std::env::temp_dir().join(format!("rd-spike-dioxus-{}.db", std::process::id()));
    for suffix in ["", "-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{}", src.display(), suffix));
        if from.exists() {
            std::fs::copy(&from, format!("{}{}", dst.display(), suffix)).map_err(|e| format!("copy {}: {e}", from.display()))?;
        }
    }
    Ok(dst)
}

fn rows(conn: &Connection, sql: &str) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut q = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = q.next().map_err(|e| e.to_string())? {
        let text: String = row.get(0).map_err(|e| e.to_string())?;
        out.push(serde_json::from_str(&text).map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn load() -> Result<Loaded, String> {
    let t0 = Instant::now();
    let path = copy_db()?;
    let t_copy = t0.elapsed();
    // Read-write so SQLite can replay the copied -wal; it only ever touches the temp copy.
    let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| e.to_string())?;
    let initial: Value = conn
        .query_row("SELECT value FROM metadata WHERE key = 'initialBalances'", [], |r| r.get::<_, Option<String>>(0))
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let vouchers = rows(&conn, "SELECT data FROM vouchers")?;
    let partners = rows(&conn, "SELECT data FROM partners")?;
    drop(conn);
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
    }
    let t_read = t0.elapsed();
    let index = PartnerIndex::new(&partners);
    let list: Vec<Voucher> = vouchers.iter().map(|v| Voucher::from_json(v, &index)).collect();
    let book = CashBook::new(list, &initial, &vouchers);
    let t_book = t0.elapsed();
    let listed = book.vouchers.iter().filter(|v| v.listed).count();
    let timings = format!(
        r#"{{"copyMs":{:.1},"readParseMs":{:.1},"buildMs":{:.1},"totalMs":{:.1},"vouchers":{},"partners":{},"cashListed":{}}}"#,
        t_copy.as_secs_f64() * 1e3,
        (t_read - t_copy).as_secs_f64() * 1e3,
        (t_book - t_read).as_secs_f64() * 1e3,
        t_book.as_secs_f64() * 1e3,
        vouchers.len(),
        partners.len(),
        listed
    );
    Ok(Loaded { book, timings })
}
