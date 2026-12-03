# S2 results, Dioxus half: Quỹ tiền in Dioxus 0.7 desktop

Goal: pick the Rust UI framework (D4) by building the same screen in Leptos and in Dioxus. This is the Dioxus desktop
half: native Rust, rendering into WebView2, reading a copy of the real DB with rusqlite and filtering in Rust.

Measured 2026-12-03 on the owner's machine (Windows 11, 1920x1080 at 100%), copy of the real DB: 9,972 vouchers,
9,557 partners, 3,595 of them in the cash list. Dioxus 0.7.10, WebView2/Edge 158. JS screen: Electron 31 QC harness
(Chromium 126, hardware acceleration off, window hidden, network blocked). Other agents ran their own harnesses on the
same machine during these runs, so the runs were interleaved (JS, Dioxus, JS, ...) and every run is listed.

## Verdict

- The screen works and matches the JS screen. All 21 filter combinations give the same rows in the same order, the
  same totals and the same first-page cells as `filterCash` (`qc/compare-parity.js`). KPI cards match to the đồng.
- It looks the same: 0.5–2.5% of pixels differ, all from 1–4 px shifts (details below).
- It is fast: a keystroke reaches the screen in 20–26 ms (median) against 309–378 ms for the JS screen.
- It does not fit the plan's migration path. Dioxus desktop is its own shell (tao + wry); it cannot render inside a
  Tauri window next to the JS screens. See "Coexistence".

## Numbers (3 interleaved runs per side, fresh process each, per-run medians)

| | JS screen (Electron 31) | Dioxus desktop |
|---|---|---|
| Start to first cash rows | 4.9 / 5.1 / 7.8 s | 1.9 / 2.1 / 2.3 s (7 runs: 1.9–4.1 s) |
| Keystroke to list updated and laid out, median | 378 / 313 / 309 ms | 26 / 24 / 20 ms |
| Same, p90 | 448 / 362 / 370 ms | 42 / 40 / 28 ms |
| Keystroke to next frame, median | not measurable (see limits) | 38 / 38 / 28 ms |
| Filter work alone (Rust `filter` / JS `filterCash()` incl. 50-row render) | 172–213 ms | 0.2–4 ms (filter only) |
| 5,000 rows shown, to layout | 8.0 / 6.9 / 6.3 s | 3.3 / 3.0 / 2.5 s |
| 5,000 rows, to next frame | not measurable | 3.7 / 3.3 / 2.7 s |
| RAM, process tree working set, 50 rows | 547 / 560 / 546 MB (whole app) | 414 / 414 / 421 MB |
| RAM, 5,000 rows | 1,403 / 1,401 / 1,393 MB | 1,608 / 1,595 / 1,632 MB |
| RAM, back to 50 rows | 1,399 / 1,398 / 1,389 MB | 1,555 / 1,537 / 1,555 MB |
| Data load in Rust (copy + read + parse + index) | n/a | 0.46–0.93 s |
| Release exe | n/a | 6.0 MB |

What limits each number:

- **Keystroke, JS.** 150 ms is the `debounceCall(filterCash)` delay. The rest (~170–210 ms) is `filterCash`, which
  re-resolves every partner name and re-cleans every search string for all 9,972 vouchers on each keystroke, then
  renders 50 rows. CDP metrics over 60 keystrokes: 9.8 s script, 3.2 s layout.
- **Keystroke, Dioxus.** The filter is 0.2–4 ms because names and accent-stripped search text are computed once at load
  and the list is pre-sorted, so a keystroke is a linear scan. Over 60 keystrokes the renderer spent 0.36 s in script,
  0.33 s in layout and 0.30 s in style; the rest is the event round trip (page → Rust over IPC, edits back over a
  loopback WebSocket) and frame scheduling. There is no debounce.
- **5,000 rows.** The DB has 3,595 cash vouchers, so both sides repeat the list to 5,000 rows (JS through the real
  `renderCashTable`, Dioxus through a hidden page-size control). JS: ~1.7 s building and parsing `innerHTML`, then
  ~5 s layout. Dioxus: 0.13 s renderer script, 1.0–1.4 s style, 0.9–1.1 s layout, and ~0.6 s before the renderer starts
  (Rust render, diff, edit encoding and transfer; inferred as "change applied" minus renderer script, not profiled
  in Rust). The JS layout cost is measured in Chromium 126 with software rendering; the same JS in WebView2 (the S1
  Tauri shell) would likely lay out faster, so most of that gap belongs to the shell, not the framework (guess).
  Real use shows 50 rows per page on both.
- **RAM.** Dominated by the WebView/Chromium processes (Dioxus: exe 38–77 MB, msedgewebview2 376–1,490 MB). The JS
  number covers the whole app with every module and all state loaded, the Dioxus one only this screen, so the
  50-row gap overstates the framework's saving. At 5,000 rows the DOM dominates both; Dioxus holds more (~200 MB,
  cause not traced). Neither side frees the memory after going back to 50 rows within 0.5 s (no GC yet).
- **Startup.** Dioxus is timed from process spawn to the frame after the first row; the Rust load is 0.5–0.9 s of it,
  WebView2 start and page load the rest. JS is `performance.now()` at data ready in the page plus `switchTab('cash')`,
  so it leaves out Electron's own process start and favours JS.

## Behaviour checks

| Check | JS | Dioxus | How |
|---|---|---|---|
| Mouse wheel to the last row, 50 rows | pass (3/3) | pass (3/3) | real wheel events through CDP `Input.dispatchMouseEvent` |
| Mouse wheel to the last row, 5,000 rows | not run | pass (3/3), 705 wheel steps, 40–46 s | same |
| Ctrl+F focuses and selects the search box | pass | pass | CDP key event with Ctrl, focus on body |
| IME, TSF composition ("nguyễn" built in 8 composition steps, then committed) | pass | pass, value never overwritten mid-composition | CDP `Input.imeSetComposition` + `insertText` |
| IME, Unikey style (backspace and replace) | pass | pass | CDP key events + `insertText` |
| Filter result for "nguyễn" | 81 rows | 81 rows | both match the parity dump |
| Page loaded nothing from the network | harness blocks all requests | only `http://dioxus.index.html` and `http://rd.repo` (the local asset protocol) in `performance` resource entries | CSP + resource list |

Not verified unattended: a real Windows Vietnamese keyboard or Unikey typing into the window (CDP simulates the
events those produce, not the OS input path), the native date picker opened by a mouse click, and wheel scrolling on
a touchpad. The JS 5,000-row wheel test was not run because the hidden harness window draws one frame per second.

## Screenshots

Same chrome on both sides: the Dioxus page reuses the JS run's rendered sidebar, header and horizon band
(`shell.json`), so differences come from the cash view. The JS screen opens the voucher pane by default; the spike
does not port the pane, so the JS shot is taken with the pane closed (the shipped "Xem phiếu bên cạnh" state). Dark
theme ("Bình minh" default).

| Size | Pixels differing | What differs |
|---|---|---|
| 1600x900 | 1.53% | table columns from "Ngày chứng từ" rightwards shift 1–4 px; the "Tất cả quỹ" select and the date filter shift a few px |
| 1300x850 | 0.54% | same kind of column shifts, fewer rows visible |
| 1024x700 | 2.51% | the whole content area sits 1–2 px apart horizontally; the header's font-size select shows 90% instead of 100% (the chrome snapshot keeps the HTML `selected` attribute, not the live value) |
| 1600x900 at zoom 130% | 2.13% | same shifts; KPI cards wrap 3+1 on both |

Cause of the shifts (inferred): text metrics and native `<select>` rendering differ between Chromium 126 and Edge 158,
and the table uses automatic column widths. Markup, classes and inline styles are the same as the JS screen.
Known visual and behaviour gaps: the JS date filter opens its own Vietnamese calendar (`js/ui-framework.js`
`wrapDateInput`); the spike opens WebView2's native date picker. The voucher pane, row click, checkboxes, edit,
delete, print and Excel buttons are inert.

Files (outside the repo; they show customer names): `%LOCALAPPDATA%\rd-spike-out\dioxus\shots-run\<size>\`
(`js\shot-*.png`, `dioxus\shot-*.png`, `diff-*.png`), perf runs in `%LOCALAPPDATA%\rd-spike-out\dioxus\perf-runs\`.

## Coexistence with the JS screens (the deciding issue)

- Dioxus desktop owns the event loop and the window (`dioxus::launch` never returns; `with_as_child_window` only nests
  the webview in Dioxus's own window). It has no Tauri integration, so a Dioxus desktop screen cannot sit in the S1
  Tauri window next to the JS screens, which E1 requires.
- Ways to still use it: (a) make Dioxus desktop the shell instead of Tauri: load the whole JS app through
  `with_custom_index` and mount Dioxus on one container, as this spike does with the static chrome. That throws away
  S1 (Tauri commands, `with_webview` printing, bundler, updater) and needs a hand-made JS↔Rust bridge (custom
  protocol handlers or `document::eval` channels). Not tried with the live JS app. (b) Keep Tauri and use Dioxus's web
  (WASM) renderer, which is then the same architecture as Leptos and loses the "state stays native" advantage measured
  here.
- One VirtualDom has one root per webview. Several migrated screens would be one Dioxus app routing inside that root,
  with the JS tab bar telling Rust which screen to show.

## Developer effort

- Rules port (`src/cash.rs`, ~600 lines with tests): mechanical. The hard parts were JS semantics, not Dioxus:
  `Number()`/`String()` coercions, `??` vs `||`, undated vouchers passing date filters, `Intl.Collator` natural sort,
  and `Intl.NumberFormat` VND output (`1.234.567 ₫` with a no-break space; the `.replace("đ", "")` in cash.js never
  matches `₫`). The parity dump caught nothing after the first run, so these were right first time.
- Screen (`src/main.rs`, ~460 lines): RSX maps almost one-to-one from `index.html`; attribute names change
  (`viewBox` → `view_box`, `type` → `r#type`, `data-*` as quoted names). The runtime DOM differs from `index.html`
  (the voucher pane wrapper, `.rdp-wrapper` date boxes), so the source of truth for markup is the live DOM, not
  the HTML file.
- Friction: no document-level keyboard events in RSX, so Ctrl+F is a JS listener installed with `document::eval`;
  component props need `PartialEq`, so shared data went through a `static` here (a real app would use context or
  stores); release builds take 1–1.8 min incremental and ~7 min clean with fat LTO (hot reload needs the `dx` CLI,
  not tried).
- Search input is uncontrolled (no `value` binding), like the JS one; that is what keeps IME composition intact.
  A controlled input was not tested.

## Risks

- Dioxus desktop streams DOM edits over a WebSocket on 127.0.0.1 with a random port and key
  (`dioxus-desktop/src/edits.rs`). Loopback only, but it is a listening TCP socket and the page CSP must allow
  `ws://127.0.0.1:*`.
- API churn: 0.7 is stable, 0.8 is in alpha, and each minor release so far changed core APIs.
- 5,000-row lists cost ~0.6 s on the Rust side before the WebView starts work; long lists still need paging or
  virtualization, as in the JS app.

## Recommendation from the Dioxus side

Leptos, unless the plan drops Tauri. Dioxus desktop gave the best result I measured for this screen (exact parity,
~15x faster keystrokes than the JS screen, Rust state used directly with no IPC encoding), but it only delivers that
as the application shell. The plan keeps Tauri from phase A and moves screens one at a time inside the same window;
Dioxus desktop cannot do that, and Dioxus web would put it on Leptos's architecture without the advantage measured
here. If the owner prefers to replace Tauri with Dioxus desktop, S1's printing and installer work must be redone
first, and a JS-app-inside-Dioxus prototype should come before any E-phase work.

## Rerun

From the repo root (Electron comes from the main checkout's `node_modules`):

```
cargo build --release --manifest-path spike/ui-dioxus/Cargo.toml
node spike/ui-dioxus/qc/run-all.js --exe <target>/release/rd-spike-dioxus.exe --out <dir> --electron node_modules/electron/cli.js
node spike/ui-dioxus/qc/run-all.js --exe <exe> --out <dir2> --electron node_modules/electron/cli.js --perf-only 3
node spike/ui-dioxus/qc/summarize.js <dir2>
```

`run-all.js` runs, per size, the JS screen in `scripts/qc/real-app-harness.js` with `qc/js-scenario.js`, then
`qc/dioxus-run.js` (spawns the exe with WebView2 remote debugging on a local port and drives it over CDP), then
`qc/diff-shots.js`; for 1600x900 it also runs the perf checks (`qc/checks.js`, shared by both sides) and the parity
dump (`rd-spike-dioxus --parity qc/parity-combos.json <out>` + `qc/compare-parity.js`). Open the window by hand with
`rd-spike-dioxus` (env: `RD_SPIKE_DB`, `RD_SPIKE_WIDTH`, `RD_SPIKE_HEIGHT`, `RD_SPIKE_ZOOM`, `RD_SPIKE_THEME=light`).

## Measurement limits

- The JS harness window is hidden and Chromium runs `requestAnimationFrame` at 1 Hz there (probe: frame gaps of
  1,016–1,018 ms, hidden or after calling the base `show`). JS timings therefore stop at a forced style + layout
  (`offsetHeight`), without paint; Dioxus reports both. An earlier JS run that waited for frames reported ~1,013 ms per
  keystroke, which was the frame clock, not the work; it is discarded.
- `Performance.getMetrics` covers the renderer only; Dioxus's Rust-side render time is not in it.
- Three runs per side, with other agents' harnesses on the machine. Spreads are in the table; the keystroke and
  5,000-row gaps are far larger than the spread, the RAM gaps at 5,000 rows are not.
