//! Runs the store against a database file, for the Electron cross-check and timing (scripts/qc/tauri-store-xcheck.js).
//!   store_tool read <db>                      prints read-state-file's JSON
//!   store_tool delta <db> <delta.json>        write-state-delta
//!   store_tool bench <db> <delta.json> <n>    write-state-delta n times, prints each duration in ms
use rd_accounting_lib::store;
use std::path::Path;
use std::time::Instant;

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    let arg = |i: usize| args.get(i).cloned().ok_or_else(|| format!("missing argument {i}"));
    let mut conn = store::open(Path::new(&arg(2)?)).map_err(|e| e.to_string())?;
    let file = || std::fs::read_to_string(arg(3)?).map_err(|e| e.to_string());
    match arg(1)?.as_str() {
        "read" => println!("{}", store::read_state(&conn)?),
        "delta" => store::write_delta(&mut conn, &file()?)?,
        "bench" => {
            let delta = file()?;
            let n: usize = arg(4)?.parse().map_err(|e| format!("{e}"))?;
            let times: Vec<String> = (0..n)
                .map(|_| {
                    let t = Instant::now();
                    store::write_delta(&mut conn, &delta).map(|()| format!("{:.3}", t.elapsed().as_secs_f64() * 1000.0))
                })
                .collect::<Result<_, _>>()?;
            println!("[{}]", times.join(","));
        }
        other => return Err(format!("unknown command {other}")),
    }
    Ok(())
}
