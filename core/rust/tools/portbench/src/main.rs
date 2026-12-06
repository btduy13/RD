//! Times the Rust ports on their recorded inputs, inside one native process.
//!
//! It calls the same `String -> String` napi bindings `src-tauri/src/core_shadow_table.rs` calls, so one measured
//! call is exactly the work the app asks of a port: parse the argument text, run the port, write the result text.
//! Nothing here crosses the napi boundary, so the numbers hold the port's own cost and leave out V8.
//!
//! Three numbers per export:
//!   total   one pass over the export's recorded cases through the binding
//!   json    the same pass doing only the transport: `js::from_json` of every argument, `js::to_json` of the result
//!   compute total - json, derived; it also holds whatever a binding does besides the port (an effects binding
//!           deep-clones the mutated argument with `serde_json::to_value` before serializing it)
//!
//! Run it through `node core/rust/tools/port-bench.js`, which builds it, runs it and puts the JS originals beside it.
//! Standalone: `cargo run --offline --profile units3 -- --min-ms 200 --out bench.json [unit ...]`.

use serde_json::Value;
use std::time::Instant;

/// src-tauri's own dispatch table, compiled straight from its file: the bench cannot drift from the app.
#[path = "../../../../../src-tauri/src/core_shadow_table.rs"]
mod table;

use accounting_recalc_rs::js;

/// One recorded call: the argument texts exactly as the page sends them.
struct Case {
    args: Vec<String>,
    /// The result text of one warm-up call, so the transport pass serializes what the port really returns.
    result: Option<Value>,
}

/// Runs `body` whole passes until `min_ms` has gone by, and returns the milliseconds one pass took.
fn per_pass(min_ms: u128, mut body: impl FnMut()) -> f64 {
    if min_ms == 0 {
        // One cold pass, for a case so slow that a warm-up would double the wait.
        let started = Instant::now();
        body();
        return started.elapsed().as_secs_f64() * 1000.0;
    }
    body(); // warm the caches and the branch predictors, as a second call in the app would find them
    let started = Instant::now();
    let mut passes: u32 = 0;
    loop {
        body();
        passes += 1;
        if started.elapsed().as_millis() >= min_ms {
            break;
        }
    }
    started.elapsed().as_secs_f64() * 1000.0 / f64::from(passes)
}

/// The cases to time, grouped the way they are reported: one group per export, in recorded order.
type Groups = Vec<(String, String, Vec<Case>)>;

/// Reads a `--cases` file: one `{"unit":..., "fn":..., "args":[...]}` per line, the arguments in
/// the marker format `index.cjs` sends. This is how a state far bigger than any recorded input
/// gets measured.
fn read_cases(path: &str) -> Groups {
    let text = std::fs::read_to_string(path).expect("the cases file is readable");
    let mut groups: Groups = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let parsed: Value = serde_json::from_str(line).expect("a cases line is JSON");
        let unit = parsed["unit"]
            .as_str()
            .expect("every case names a unit")
            .to_string();
        let name = parsed["fn"]
            .as_str()
            .expect("every case names a fn")
            .to_string();
        let args: Vec<String> = parsed["args"]
            .as_array()
            .map(|a| a.iter().map(Value::to_string).collect())
            .unwrap_or_default();
        match groups.iter_mut().find(|(u, n, _)| *u == unit && *n == name) {
            Some((_, _, cases)) => cases.push(Case { args, result: None }),
            None => groups.push((unit, name, vec![Case { args, result: None }])),
        }
    }
    groups
}

/// Reads every unit's recorded inputs, keeping the exports the app's shadow table dispatches.
fn read_recorded(rust_dir: &std::path::Path, only: &[String]) -> Groups {
    let mut units: Vec<String> = std::fs::read_dir(rust_dir)
        .expect("core/rust is readable")
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter_map(|n| n.strip_suffix("-rs").map(str::to_string))
        .filter(|u| only.is_empty() || only.contains(u))
        .collect();
    units.sort();

    let mut groups: Groups = Vec::new();
    for unit in units {
        let Ok(text) = std::fs::read_to_string(rust_dir.join(format!("{unit}-rs/inputs.jsonl")))
        else {
            continue;
        };
        // Keep the recorded order: `fn` first seen first, so the report reads like the recording.
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let parsed: Value = serde_json::from_str(line).expect("inputs.jsonl line is JSON");
            let name = parsed["fn"]
                .as_str()
                .expect("every case names a fn")
                .to_string();
            let args: Vec<String> = parsed["args"]
                .as_array()
                .map(|a| a.iter().map(Value::to_string).collect())
                .unwrap_or_default();
            if table::call(&unit, &name, &args).is_none() {
                continue; // the app's shadow table has no arm for this export
            }
            match groups.iter_mut().find(|(u, n, _)| *u == unit && *n == name) {
                Some((_, _, cases)) => cases.push(Case { args, result: None }),
                None => groups.push((unit.clone(), name, vec![Case { args, result: None }])),
            }
        }
    }
    groups
}

fn main() {
    let mut min_ms: u128 = 200;
    let mut out_path = String::new();
    let mut cases_path = String::new();
    let mut only: Vec<String> = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--min-ms" => min_ms = args.next().and_then(|v| v.parse().ok()).unwrap_or(200),
            "--out" => out_path = args.next().unwrap_or_default(),
            "--cases" => cases_path = args.next().unwrap_or_default(),
            other => only.push(other.to_string()),
        }
    }

    let rust_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..");
    let mut groups = if cases_path.is_empty() {
        read_recorded(&rust_dir, &only)
    } else {
        read_cases(&cases_path)
    };

    let mut rows: Vec<Value> = Vec::new();
    let mut clock_unit = String::new();
    for (unit, name, cases) in &mut groups {
        if *unit != clock_unit {
            // The pinned crates read the clock from the environment, as the recording and the app's shadow do.
            clock_unit.clone_from(unit);
            let now_ms = std::fs::read_to_string(rust_dir.join(format!("{unit}-rs/pinned.json")))
                .ok()
                .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .and_then(|v| v.get("now_ms").and_then(Value::as_i64));
            match now_ms {
                Some(ms) => std::env::set_var("RUST_ANYTHING_NOW_MS", ms.to_string()),
                None => std::env::remove_var("RUST_ANYTHING_NOW_MS"),
            }
        }
        {
            let mut ok = 0u32;
            let mut err = 0u32;
            for case in cases.iter_mut() {
                match table::call(unit, name, &case.args) {
                    Some(Ok(text)) => {
                        let parsed: Option<Value> = serde_json::from_str(&text).ok();
                        // An effects binding never returns Err: it wraps the result in
                        // `{ ret, after, error, stdout }` and reports the original's throw in `error`.
                        let threw = parsed.as_ref().and_then(Value::as_object).is_some_and(|o| {
                            o.len() == 4
                                && ["ret", "after", "stdout"]
                                    .iter()
                                    .all(|k| o.contains_key(*k))
                                && o.get("error").is_some_and(|e| !e.is_null())
                        });
                        if threw {
                            err += 1;
                        } else {
                            ok += 1;
                        }
                        case.result = parsed;
                    }
                    Some(Err(_)) => err += 1,
                    None => {}
                }
            }

            let total = per_pass(min_ms, || {
                for case in cases.iter() {
                    std::hint::black_box(table::call(unit, name, &case.args));
                }
            });
            let json = per_pass(min_ms, || {
                for case in cases.iter() {
                    for text in &case.args {
                        std::hint::black_box(js::from_json::<Value>(text).ok());
                    }
                    if let Some(result) = &case.result {
                        std::hint::black_box(js::to_json(result).ok());
                    }
                }
            });

            rows.push(serde_json::json!({
                "unit": unit,
                "fn": name,
                "cases": cases.len(),
                "ok": ok,
                "err": err,
                "total_ms": total,
                "json_ms": json,
            }));
            eprintln!(
                "{unit:<22} {name:<38} {:>9.3} ms  json {:>9.3} ms  ({} cases)",
                total,
                json,
                cases.len()
            );
        }
    }

    let report = serde_json::json!({ "min_ms": min_ms as u64, "cases": cases_path, "rows": rows });
    let text = serde_json::to_string_pretty(&report).expect("the report serializes");
    if out_path.is_empty() {
        println!("{text}");
    } else {
        std::fs::write(&out_path, text).expect("the report is writable");
        eprintln!("wrote {out_path}");
    }
}
