# S2 spike, Leptos half: the cash screen (Quỹ tiền Thu/Chi) in Tauri 2 + Leptos 0.8

Date: 2026-12-03. Branch: `worktree-agent-ad094bc6457f75f82`. Scope: decision D4 (Rust UI framework). The Dioxus half lives in `spike/ui-dioxus/` and was not touched.

## What was built

One screen: the cash list with its filter bar, KPI cards, pagination and action bar. It renders into `#view-cash` of a static copy of the repo's `index.html`, with the repo's `styles.css`, `dashboard.css` and `fonts/` copied unchanged. The default theme is the dark "Bình minh" theme. DOM classes, ids and inline styles are the same as `js/modules/cash.js` and `renderCashTable`.

| Part | Where | Notes |
|---|---|---|
| Filter and direction rules | `cash-core/` (738 lines, 14 unit tests) | Pure Rust, no I/O. Compiled natively (tests, backend) and to wasm (UI). Straight port of `cash.js` and `utils.js`: fund detection, direction, advanced search (numeric ops, ranges, `\|` and `,`, negation, phrases), diacritic folding, natural sort. Also a cached index (`CashIndex`) that stores the folded search text per voucher. A test asserts the cached filter equals the straight port. |
| Leptos UI | `ui/` (crate `cash-ui`, 900 lines) | CSR, `view!` macro, signals, one `Memo` for the filtered list, keyed `For` for rows. |
| Tauri host | `src-tauri/` (510 lines) | Command `cash_snapshot` returns the vouchers as raw JSON bytes (an `ArrayBuffer`, parsed once in wasm). The DB is a temp COPY of `%APPDATA%\rd-accounting\data\rd_local.db` (+ `-wal`, `-shm`) opened read-only. The copy is deleted on exit. No network code, no sync code. The CSP has `connect-src 'self' ipc: http://ipc.localhost` only. |
| Measurement scripts | `scripts/` | Same page-side probes run on both screens. |

Data seen: 9,972 vouchers, 3,595 of them cash vouchers, 9,557 partners, page size 50.

Not ported (the JS screen has them): the voucher detail pane (`.vdp-split`), the checkbox batch actions, row click, the custom date picker (Leptos uses the native `<input type="date">`), and the runtime-filled parts of the shell (company chip, sync badge, period list, horizon band content, sidebar badges). The shell around the cash view is static HTML in this spike. Like-for-like numbers use the JS screen with the pane closed.

## Rerun

Needs: Windows, Rust with the wasm32 target, `wasm-bindgen-cli` pinned to the crate version, Node, repo-root `node_modules` (Electron, used by `scripts/qc/real-app-harness.js` for the JS side), Python with Pillow and numpy.

```
rustup target add wasm32-unknown-unknown
~/.cargo/bin/cargo install wasm-bindgen-cli --version 0.2.130 --locked

export CARGO_TARGET_DIR="$LOCALAPPDATA/rd-spike-target/ui-leptos"
node spike/ui-leptos/scripts/build-dist.js                 # wasm + wasm-bindgen + dist/ (add --skip-cargo to reuse the wasm)
(cd spike/ui-leptos && ~/.cargo/bin/cargo build --release -p rd-spike-leptos)
(cd spike/ui-leptos && ~/.cargo/bin/cargo test -p cash-core)

node spike/ui-leptos/scripts/measure.js --out "$LOCALAPPDATA/rd-spike-out/run" [--only shots,parity,perf,ime,keys,scroll,ram] [--runs 3]
```

`measure.js` writes `<out>/summary.json`, `<out>/parity.txt`, the screenshots and `diff-*.png`. The full run takes about 45 minutes. Most of that is the JS screen scrolling 5,000 rows in a hidden window (4 minutes per case). `RD_SPIKE_DB` overrides the source DB path. Single runs: `scripts/run-leptos.js` and `scripts/run-electron.js` (`--mode shots|parity|perf|ime|keys|scroll|ram`). To open the app by hand, run `rd-spike-leptos.exe` from `$CARGO_TARGET_DIR/release`.

The raw output of the runs behind this file is in `results/` (`summary.json`, `parity.txt`, the composite sheets and the 1600x900 shots).

## 1. Screenshots against the JS screen

Both screens were captured through CDP at the same inner size. Electron 31 (Chromium 126) for JS, WebView2 (Chromium 158) for Leptos. Crop is `#main-content`. "Mean diff" is the mean absolute difference over 0 to 255 channel values. "Px > 24" is the share of pixels whose largest channel difference exceeds 24.

| View (inner px) | Mean diff | Px > 24 | Table height JS / Leptos | Table width JS / Leptos |
|---|---|---|---|---|
| 1600x900 (1584x861) | 7.11 | 7.2% | 4526 / 4506 | 1275 / 1276 |
| 1300x850 (1284x811) | 10.42 | 13.3% | 4526 / 4526 | 1275 / 1275 |
| 1024x700 (1008x661) | 12.45 | 14.6% | 4526 / 4526 | 1275 / 1275 |
| 1600x900 at zoom 130% | 7.84 | 8.7% | 5870 / 5869 | 1658 / 1657 |

Screenshots and `summary.json` hold customer names and amounts, so `measure.js` writes them to `results/` and git ignores them. Rerun it to get them.

Honest differences, from looking at the sheets:

- The layout matches: same cards, filter bar, table columns, row heights, pagination, scroll container. The table is 1275 px wide at every viewport below 1600, so 1300 and 1024 scroll horizontally in both.
- At 1600x900 the Leptos table is 20 px shorter. A 1 px width difference probably makes one row wrap differently. I did not confirm that.
- Native date inputs (`mm/dd/yyyy`) against the JS custom picker ("Chọn ngày" with icon). This is the most visible difference in the filter bar.
- The shell is static in Leptos: no company chip, no sync badge, no period list, an empty horizon band (gradient only), no sidebar badges, the font-scale select reads 90% (JS 100%).
- The JS card header has the "Ẩn khung phiếu" toggle. Leptos has none.
- Most of the diff pixels are the shell, text anti-aliasing offsets from different Chromium versions, and the date inputs. The 1300 and 1024 numbers are probably higher because a few px of horizontal shift moves all text (not checked).

The state check is stricter than pixels. Parity ran 25 filter cases (query, type, fund, date ranges, combinations) on both screens. For each it compared the ordered ids, filtered receipt and payment totals, the info text and the first page cell texts. All 25 are identical, and the four KPI values are identical (5.704.372.854 ₫ cash, -2.695.733.636 ₫ bank, 24.864.873.253 ₫ receipts, 22.506.234.035 ₫ payments). Two cases (`needsReview`, `general_journal`) return 0 rows in this data, so they are covered by unit tests only.

## 2. Scrolling, keyboard, IME

Scrolling uses real mouse-wheel events (`Input.dispatchMouseEvent mouseWheel` over CDP) aimed at the table. The test passes when the last row's bottom is inside the visible scroller.

| Case | JS | Leptos |
|---|---|---|
| 1600x900, 50 rows | last row reached | last row reached |
| 1300x850, 50 rows | last row reached | last row reached |
| 1024x700, 50 rows | last row reached | last row reached |
| 1600x900 zoom 130%, 50 rows | last row reached | last row reached |
| 1600x900, 5,000 rows on one page | last row reached (110 wheels of 4000 px) | last row reached (105 wheels) |
| 1024x700, 5,000 rows on one page | last row reached (110 wheels) | last row reached (105 wheels) |
| 1600x900 with the voucher pane open (JS only) | last row reached | not applicable |

The 5,000-row cases run at two viewports only because each JS case takes about 4 minutes. The wheel count is a rough proxy: the loop checks every 5 wheels.

Method notes: an earlier Leptos zoom 130% run failed to scroll. The cause was my probe aiming the wheel below the fold when the first row sits there, not the app. The probe now aims at the top of the scroller, and both screens were measured again. A second probe fix: the JS pane-off step raced the lazy mount of the pane at 1600x900 and left the pane open once. It now uses the app's own toggle and asserts the pane is closed at the start and at the end of every pane-off run.

Keyboard. The one cash-screen shortcut ported is Ctrl+F: focus and select `#cash-search-input`, ignored while a field already has focus. Result on both screens: from body focus, Ctrl+F focuses the field with the text selected (selection 0 to 3). A second Ctrl+F with the caret at 1 leaves the caret alone. The voucher pane's keys (arrows to move between vouchers, Enter to open) are not ported because the pane is not.

Vietnamese IME in the search box. The Leptos input is uncontrolled: the value is read on `input` and never written back, so a composition is not disturbed by a re-render. Checks, same script on both screens, through CDP `Input.imeSetComposition` and `Input.insertText`:

- Telex style steps `t`, `ta`, `tâ`, `tâm`, then commit: the event sequences (`compositionstart`, `compositionupdate`, `beforeinput`, `input`, `compositionend`) are identical on both screens. The field ends with `tâm` and 41 rows.
- Committed upper case `ANH TÂM` (inserted as text): 21 rows on both. Accented and unaccented text match each other, as in JS.
- A composition left open while the 150 ms debounce fires (`anh t`, wait, then `anh tâ`, wait, then commit `anh tâm`): the field value is never rewritten. The list updates during the composition (470 rows at `anh t`, 31 at `anh tâ`, 21 at the end), same counts as JS.
- The Leptos log shows a few extra `input` events with null data at the end. They come from my scenario clearing the filters afterwards.

Unverified: CDP injects composition events at the Blink level. It does not go through the Windows Text Services Framework, so it is not the real Telex or Unikey path. I could not type with a real IME unattended. The candidate window position, a real Unikey/EVKey session and the Windows touch keyboard are untested. The IME and keyboard runs come from an earlier run of the same scripts (`summary.json` merges them with the final run).

## 3. Performance

Setup: 3 runs of each screen, same machine, same DB copy, real data (3,595 cash vouchers) plus a synthetic fill to 5,000 cash vouchers (clones with id `<id>~<n>`). The table shows the median of the three run medians and the range of the run medians in brackets. JS is the Electron QC harness with the pane closed. Leptos is the release exe.

Metric definitions:

- Filter apply (layout): clear the debounce, run the filter, wait `setTimeout(0)`, force style and layout, stop. It excludes the 150 ms debounce, paint and compositing. The same page function runs on both screens. 50 rows on the page.
- The Electron harness window is hidden. It produces about one frame per second, so a frame-based number is meaningless there (my first attempt returned a constant 2,032 ms: two frames of one second). The Leptos window is visible at 60 Hz, so a frame number exists for Leptos only (two animation frames).
- Per keystroke: 14 typed prefixes (`a`, `an`, `anh`, ... `chị`, `pt1`, `pt13`) against 5,000 cash vouchers, each measured as a filter apply (layout).
- All 5,000 rows: page size 5,000, so every row is in the DOM.
- RAM: working set of the process tree, sampled twice with the page idle (7 s hold). For Electron the tree is the Electron processes (the `node` wrapper excluded). For Leptos it is the exe plus its WebView2 processes.

| Metric | JS (pane off) | JS (pane on) | Leptos |
|---|---|---|---|
| Filter apply, layout, 3,595 cash rows | 122 ms (117 to 159) | 138 ms (126 to 150) | 49 ms (44 to 57) |
| Filter apply, layout, 5,000 cash rows | 138 ms (121 to 142) | 153 ms (127 to 179) | 45 ms (43 to 45) |
| Per keystroke, 5,000 rows, median of 14 | 166 ms (162 to 322) | 179 ms (167 to 193) | 40 ms (38 to 61) |
| Per keystroke, p95 | 212 ms (188 to 396) | 192 ms (183 to 280) | 61 ms (52 to 95) |
| Filter only, no DOM, `anh tam`, 5,000 rows | 156 ms (118 to 159) | 117 ms (112 to 175) | 1.9 ms cached (1.6 to 2.0); 26 ms uncached (22 to 28) |
| Filter only, `>10m` | 112 ms (108 to 133) | 112 ms (92 to 134) | 0.5 ms cached; 21 ms uncached |
| Show all 5,000 rows in the DOM | 5.7 s (5.3 to 6.1) | 5.2 s (4.2 to 5.5) | 4.3 s (4.3 to 5.6) |
| Leptos only: frame number (two rAF), page 1, 5,000 rows | n/a | n/a | 50 ms (50 to 59) |
| Leptos only: frame number per keystroke | n/a | n/a | 46 ms (39 to 48) |
| Leptos only: reload with 5,000 cash rows, end to end | n/a | n/a | 370 ms (328 to 414) |
| First load of the real data (JS: whole-app startup; Leptos: IPC call to first frame, cash screen only) | 4.0 to 6.2 s (not comparable) | 3.9 to 4.9 s (not comparable) | 577 ms (568 to 621) |

The 370 ms Leptos reload splits into: IPC call 278 ms (of which the backend reads, resolves and serialises in about 200 ms: DB parse 131, partner resolve 56, serialise 14, so about 70 ms is moving 4.1 MB through the IPC), JSON parse in wasm 21 ms, index build 23 ms, first frame of page 1 48 ms.

RAM (working set, MB; private bytes in brackets), three runs each:

| State | JS app (pane off) | Leptos |
|---|---|---|
| Real data, page 1 | 677, 709, 675 (533, 569, 532) | 429, 428, 431 (341, 326, 345) |
| 5,000 cash rows, page 1 | 1451*, 689, 691 | 444, 447, 442 (367, 351, 360) |
| 5,000 cash rows, all in the DOM | 1392, 1302, 1252 (1160, 1158, 1110) | 1474, 1512, 1461 (1387, 1423, 1382) |

\* One JS run had 6 processes in the tree and 5.2 GB private. A stray process is the likely cause. It is kept in the table and ignored by the median.

### Explain the Number

- Filter apply, 49 ms against 122 ms (about 2.5 times). Two parts. The no-DOM filter costs 0.5 to 2 ms in Leptos and 110 to 160 ms in JS (measured with a search text, so the two tables are not the same case). The remainder is DOM update plus style and layout of 50 rows: about 38 to 45 ms in Leptos. In JS I could not isolate it exactly from these data, but the per-keystroke figure of 166 ms minus the 110 to 160 ms filter leaves a remainder of the same order. So the framework does not change the render cost much. The win is the filter.
- Where the filter win comes from. Two things are mixed. (a) Rust against JS on the same algorithm: the uncached straight port takes 20 to 28 ms against 110 to 160 ms in JS, about 5 times. (b) The cached index (search text folded once at load) takes another 15 to 40 times off. (b) is an algorithm change, not a language one. JS could cache the same way and would then also be in the low milliseconds. Do not read the 100 times as "Rust is 100 times faster".
- Per keystroke, 40 ms against 166 ms. It is the same two parts plus the 150 ms debounce, which both screens share and which I excluded. The user-visible latency of a keystroke is the debounce plus these numbers. Run to run, the first run of each series was slower (Leptos 61 ms against 38 to 40 ms for the other two, JS 322 ms for the third run). Warm-up and background load on the machine are the likely cause, so use the median and not the range.
- Show all 5,000 rows: 4.3 to 5.7 s on both. It is limited by Chromium style and layout of 5,000 rows of about 90 px each under this stylesheet, not by Leptos or JS. The JS-on and JS-off figures differ by about 0.5 s with overlapping ranges, which is noise. The spreads of Leptos and JS overlap (Leptos 4.3 to 5.6, JS 5.3 to 6.1), so this spike does not show a rendering win. The practical answer is the same for either framework: keep pagination at 50, or virtualise the list.
- The same limit shows in RAM. With 5,000 rows in the DOM both screens use 1.2 to 1.5 GB, so the DOM is about 800 MB of it. Leptos is about 10 to 15% higher in that state. I did not find out why (wasm memory and the WebView2 renderer are the candidates).
- RAM at 50 rows, 429 MB against 677 MB, is not a like-for-like win. The JS number is the whole application (all modules, all vouchers, partners and products in JS objects, plus the Electron runtime). The Leptos number is the cash screen only, in WebView2 (which shares the Edge runtime). A fair comparison needs the whole app ported.
- First load, 577 ms against 4 to 6 s: same caveat. The JS figure starts the whole app. The Leptos figure loads only cash vouchers (3.65 MB of JSON for all 9,972 vouchers) and renders one screen. The only part that compares is the first render of page 1, about 70 to 100 ms in Leptos.
- Run counts: 3 per cell, so ranges are shown and no confidence interval is claimed. Machine: Windows 11, the development laptop, other applications open.

## What could not be verified unattended

- A real IME (Unikey, EVKey, Windows Telex) in the search box. Only CDP composition events were used.
- Real trackpad or touch scrolling. Only CDP wheel events.
- Screen readers, high-DPI scaling other than device pixel ratio 1, and the 130% zoom through the Windows display setting. Zoom was applied with `body.style.zoom` on both screens.
- Printing, the Excel import and export buttons, the add and edit voucher flows. They are drawn but not connected.
- The installed (bundled) Tauri build and an installer. `bundle.active` is false. The release exe runs from the cargo target dir.
- The JS screen's 5,000-row numbers use a synthetic fill done in page memory. The Leptos numbers use the same fill done in the backend. Both are clones of real rows, not real vouchers.
- Whether the one-row 20 px height difference at 1600x900 is a wrapping difference.

## Developer experience (for the recommendation)

- Build times on this machine. Cold wasm build 3 m 51 s (2 m 53 s on a rerun) with `lto` and `opt-level 3`. Incremental rebuild of the UI crate with the same profile 22 s to 61 s (22 s once, 61 s after a bridge change). `cargo check` with no change about 1 s. The Tauri exe builds in 40 s. A debug-profile loop is faster but was not measured. I did not try Trunk or hot reload.
- Sizes: wasm 610 KB (name and producers sections removed), JS glue 43 KB, exe 5.4 MB.
- Friction met: the `wasm-bindgen` CLI version must equal the crate version (pinned 0.2.130); Tauri's `invoke` needs a hand-written extern (`js_namespace = ["__TAURI__","core"]`) because there is no typed bridge; the CSP needs `'wasm-unsafe-eval'`; `Memo` needs `PartialEq`, so the filtered list is wrapped in a struct of ids and cloned through `Arc`; the search input has to stay uncontrolled to protect IME; the native release profile (`opt-level s`, `panic abort`) must not apply to the wasm crate, so there is a separate `wasm-release` profile; `view!` errors are long. Good: hyphenated SVG attributes work in `view!`, keyed `For` is simple, signals avoid a virtual DOM.
- Fit with Tauri: the wasm bundle is a static `dist/` and Tauri serves it as `frontendDist` with no extra tooling. The big gain is one crate (`cash-core`) used by the backend and the UI, with 14 native tests, so business rules (fund, direction, search) are written and tested once.
- Size of the port: `cash.js` is 1,057 lines. The Rust equivalent for the ported parts is about 740 (rules) plus 900 (UI) plus 200 (tests). The JS file also holds parts that are not ported, so the lines are not a fair ratio.

## Recommendation (Leptos side)

Leptos is a workable choice for D4, and I would pick it unless the Dioxus half shows a clear gain on developer loop or IME behaviour. I have not seen Dioxus code or numbers, so this is not a comparison.

Why Leptos:

- It runs the unchanged JS stylesheet and DOM with no visual rewrite. Parity on 25 filter cases is exact and the screen is within a few pixels.
- Fine-grained signals and keyed `For` give small, predictable updates. Typing in the search box never rewrote the input.
- It hosts as a plain static bundle in Tauri 2, with a shared pure-Rust rules crate for backend and UI.
- Memory and layout cost are the browser's, not the framework's. The filter is where Rust helps, and most of that comes from the cached index.

Risks and costs to price in:

- The hard part of the migration is not the list, it is the runtime shell. The JS modules fill the header, the period list and the horizon band, and the voucher pane wraps list cards in the DOM at runtime. Mixing JS and Leptos on one page means two owners for the same DOM. Plan a whole-shell port, or hard island boundaries per tab (this spike mounts into `#view-cash`, which worked).
- The custom date picker, the voucher pane, batch actions, print and the import and export dialogs are all still to be written. Each is a larger job than this list.
- 5,000 DOM rows cost 4 to 6 s and 1.2 to 1.5 GB in either framework. Keep pagination, or add list virtualisation (Leptos has no first-party virtual list, so it would be hand-written).
- Build loop: 20 to 60 s per UI change with LTO, and a pinned CLI. A dev profile and Trunk are untested here and should be tried before committing.
- Leptos 0.8 is young and its API has changed between minor versions, so budget for upgrades. IME was only tested with synthetic composition events, so a real Unikey and Telex test on Windows must happen before the screen is called done.
