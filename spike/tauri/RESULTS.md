# S1 results: Tauri hosting the JS app, printing through WebView2

Measured 2026-12-03 on the owner's machine, on a copy of the real database (9,972 vouchers, 9,557 partners,
1,334 products). Network blocked in both harnesses. Rerun with:

```
node spike/tauri/build-dist.js
cargo build --release --manifest-path spike/tauri/src-tauri/Cargo.toml
node spike/tauri/run-scenario.js --out <dir> --pdf [--printer "<name>"]
```

## Checks

| Check | Result |
|---|---|
| App opens, data loads, lists show | pass |
| `list-scroll` (10 lists, pane on and off, real mouse wheel via CDP) at zoom 1 | 20/20 |
| Same at zoom 130% (`applyFontSizeScale(1.3)`) | 20/20 |
| PDF via `PrintToPdfAsync`, A4 and A5, real voucher BH39244 | pass, 0.7 s each, content and QR correct |
| Print to a named printer via `PrintAsync`, no dialog | not measured: every printer on this machine opens a window or prints paper |
| Console errors during the run | none |

## Numbers (Electron 3.8.4 vs Tauri spike)

| | Electron (n=3) | Tauri (n=3) |
|---|---|---|
| Data ready, `performance.now()` in the page | 4.9–7.7 s (7.7 s cold) | 2.7–3.0 s |
| Spawn to data ready | not measured | 3.4–4.1 s |
| Sales list visible after `switchTab` | 84–99 ms | 133–143 ms |
| Working set, all processes | ~748 MB (4 processes) | ~755–796 MB (7–9 processes) |
| NSIS installer | 95 MB | 16.9 MB |

Why data loads faster (inferred): Electron parses every row with `JSON.parse` in main and sends the object through
structured clone; the spike concatenates the stored JSON text in Rust and the page parses it once.
RAM is the same because both run Chromium and the page holds the same state; the Rust side is a few MB.
The sales list is slower by ~45 ms (guess: WebView2 runs the page with GPU on, the Electron harness disables it).

## What this does not prove

- Silent printing to a real printer. `ICoreWebView2_16::Print` with `PrinterName` is documented to print without a
  dialog. A run with the printer name `RD-Spike-NoSuchPrinter` returned status 1 (printer unavailable) in 0.6 s and the
  unattended run finished, so WebView2 opened no dialog of its own. Needs one run on the shop printer:
  `node spike/tauri/run-scenario.js --printer "<name>"`.
- PDF layout parity with Electron. The spike wraps the voucher with `styles.css`, not with
  `voucher-print-document.js`. A4 owns that comparison.
- Writes. `writeStateFile`/`writeStateDelta` are stubs. A1 owns the real write path.

## Safety finding

The first run left the network open, so the update check and Supabase sync could reach the real servers. Nothing
was pending (`_pendingCloudWrite` was `{}`) and login only appends to `actionLogs`, which sync keeps local
(`js/cloud-sync.js:659`), so nothing was pushed (inferred from the code). The spike now rewrites `connect-src` to
Tauri's IPC origins only. Every later Tauri harness must do the same.
