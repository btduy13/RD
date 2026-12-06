# Rust migration plan: RD (TypeScript/JavaScript)

1 package, 85 source files (44169 lines), 60 test files, 0 UI files, grouped into 11 units.

| Ready | Caution | Blocked | Keep in source language |
| ---: | ---: | ---: | ---: |
| 4 | 5 | 2 | 0 |

## Start here

Best first ports: safe to port (readiness) and worth porting (loops and string work, tests, size).

| # | Unit | Lines | Priority | Readiness | Tests | Bridge | Main risks |
| ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| 1 | `js/core/` | 4417 | 21 | 0 | 9 | napi-rs | Regex features the `regex` crate lacks (38); String offsets and slicing (28); Date parsing (13) |

### `js/core/`

4417 lines in 24 files, wave 0, priority 21, readiness 0, bridge **napi-rs**.

- Leaf: imports no other unit.
- 9 test files import it directly.
- Status caution: listed under start here only because fewer than three units are ready. Read its risks before you pick it.
- Regex features the `regex` crate lacks x38: `js/core/accounting-engine.js:272`, `js/core/accounting-engine.js:310`, `js/core/accounting-engine.js:686`
- String offsets and slicing x28: `js/core/accounting-engine.js:616`, `js/core/accounting-engine.js:618`, `js/core/accounting-engine.js:626`
- Date parsing x13: `js/core/backup-store.js:26`, `js/core/backup-store.js:27`, `js/core/backup-store.js:28`
- Intl and locale-aware strings x9: `js/core/accounting-engine.js:208`, `js/core/accounting-engine.js:255`, `js/core/accounting-engine.js:395`
- Regexes built at runtime x1: `js/core/voucher-print-document.js:174`
- Insertion-ordered maps and object keys x69: `js/core/accounting-engine.js:41`, `js/core/accounting-engine.js:42`, `js/core/accounting-engine.js:93`
- Dynamic typing x14: `js/core/partner-merge.js:54`, `js/core/payroll-calc.js:23`, `js/core/payroll-calc.js:115`
- Reflection and prototypes x5: `js/core/chart-of-accounts.js:355`, `js/core/print-settings.js:14`, `js/core/printer-job.js:3`
- Async and promises x3: `js/core/persistence-bridge.js:11`, `js/core/persistence-bridge.js:25`, `js/core/url-security.js:52`
- State outside the arguments (globals, environment) x3: `js/core/user-preferences.js:101`, `js/core/user-preferences.js:117`, `js/core/voucher-form-ui.js:608`
- Class inheritance x1: `js/core/printer-job.js:19`
- URL and encoding APIs x1: `js/core/url-security.js:10`
- Number semantics x34: `js/core/accounting-engine.js:85`, `js/core/accounting-engine.js:117`, `js/core/accounting-engine.js:120`
- Exceptions x28: `js/core/backup-store.js:11`, `js/core/backup-store.js:14`, `js/core/backup-store.js:19`
- JSON round-trips x13: `js/core/accounting-engine.js:510`, `js/core/backup-store.js:17`, `js/core/state-diff.js:215`
- Clock and random numbers x11: `js/core/backup-store.js:24`, `js/core/partner-merge.js:19`, `js/core/partner-merge.js:60`

## Order by package

Packages come after the workspace packages they use. Inside a package, port by wave: a unit's imports are in earlier waves.

### 1. rd-accounting (`.`, node, 60 test files)

| Wave | Unit | Status | Lines | Readiness | Bridge | Main risks |
| ---: | --- | --- | ---: | ---: | --- | --- |
| 0 | `data.js` | ready | 111 | 100 | napi-rs | - |
| 0 | `preload.js` | ready | 23 | 99 | napi-rs | - |
| 0 | `scripts/maintenance/` | ready | 106 | 62 | napi-rs | String offsets and slicing (5); Date parsing (2) |
| 0 | `scripts/qc/` | blocked | 253 | 32 | napi-rs | String offsets and slicing (16); Regex features the `regex` crate lacks (3) |
| 0 | `js/` | blocked | 13133 | 0 | napi-rs | String offsets and slicing (97); Date parsing (57) |
| 0 | `js/core/` | caution | 4417 | 0 | napi-rs | Regex features the `regex` crate lacks (38); String offsets and slicing (28) |
| 0 | `scripts/qc/scenarios/` | caution | 2568 | 0 | napi-rs | Regex features the `regex` crate lacks (1); Async and promises (267) |
| 0 | `xlsx.full.min.js` | caution | 1 | 0 | napi-rs | String offsets and slicing (793); Regex features the `regex` crate lacks (115) |
| 1 | `scripts/` | ready | 116 | 91 | napi-rs | Dynamic typing (1); State outside the arguments (globals, environment) (1) |
| 1 | `main.js` | caution | 1208 | 21 | napi-rs | String offsets and slicing (4); Regex features the `regex` crate lacks (3) |
| 1 | `js/modules/` | caution | 22233 | 0 | napi-rs | String offsets and slicing (186); Date parsing (88) |

## npm dependencies

| Package | Units | Rust | Fit | Note |
| --- | ---: | --- | --- | --- |
| `electron` | 3 | ? | unknown |  |
| `better-sqlite3` | 2 | rusqlite | good |  |

## Blocked

- `js/`: Uses dynamic code (eval, code built at runtime or computed imports).
- `scripts/qc/`: Uses dynamic code (eval, code built at runtime or computed imports).

## Risk guide

- **String offsets and slicing** (High): Rust slices strings at UTF-8 byte offsets that fall on character boundaries. Convert offsets from the source's indexing units as needed and test with non-ASCII text.
- **Regex features the `regex` crate lacks** (High): Lookaround, backreferences and the `y` flag are not in the `regex` crate. Use `fancy-regex` for those patterns, or rewrite them, and test them on non-ASCII text: `\w`, `\b` and case-insensitive matching differ between engines even where a pattern compiles. JS `/i` without `u` never matches a non-ASCII letter to an ASCII one, Rust `(?i)` does (`ſ` matches `s`, the Kelvin sign `K` matches `k`): write `(?i-u)` or compare with `eq_ignore_ascii_case`.
- **Regexes built at runtime** (High): Patterns come from data or config, in the original language's regex syntax. Rust regex syntax differs, so user-visible behavior can change. Pin it with tests on real patterns.
- **Dynamic code (eval, code built at runtime, computed import)** (High): eval, code built and run at runtime, and computed imports have no Rust equivalent. Keep this part in the original language or replace it with an explicit registry.
- **Dynamic typing** (Medium): Values whose shape is checked at runtime need an explicit Rust enum or `serde_json::Value`.
- **Insertion-ordered maps and object keys** (Medium): JS Map, Set and object keys keep insertion order. `HashMap` does not: use `indexmap` wherever order reaches output. With serde_json's `preserve_order`, `Map::remove` swaps the last key into the hole: use `shift_remove` for JS `delete`. Sort with `js::sort` when a comparator can return NaN: the order then depends on V8's algorithm.
- **Exceptions** (Low): Represent source exceptions with `Result`. Preserve the original exception type and message when errors cross the bridge.
- **Async and promises** (Medium): Promises become futures. Bridge with napi-rs `async fn` or `wasm-bindgen-futures`, or keep the async shell in JS and port the sync core.
- **Class inheritance** (Medium): Class hierarchies become traits plus composition; `instanceof` checks become enums.
- **Reflection and prototypes** (Medium): Proxy, Reflect, Symbol and prototype tricks need a redesign, not a translation.
- **Number semantics** (Low): JS numbers are f64; bitwise ops truncate to i32; parseInt is lenient. Pick Rust integer types deliberately. Printing differs: `${n}` gives `1e+21`, `1e-7` and `0` for -0 where Rust's `{}` does not, so use `js::number_to_string`. `Math.round` rounds halves up (-2.5 gives -2), Rust's `round` away from zero: use `js::math_round`. `toFixed` rounds exact halves up ((2.5).toFixed(0) is "3"), Rust's `{:.0}` to even.
- **JSON round-trips** (Low): JSON.stringify key order and number formatting must match `serde_json` output if the result is user-visible.
- **Clock and random numbers** (Low): Results that depend on the time or on random numbers differ on every run, so a plain recording cannot pin them down. Record with `record --pin-clock` (TS/JS with the napi bridge, Python): `Date.now()`, `new Date()` and `Math.random` (`time.time`, `datetime.now` and `random`) then return fixed values during record, diff and gate, and the port reads the same ones from `src/port/pinned.rs` (`now_ms()`, `random()`, a documented mulberry32). Or pass the time and the seed in as parameters.
- **Intl and locale-aware strings** (High): `Intl.Segmenter`, `Intl.Collator`, `normalize` and the `toLocale*` methods run on the engine's ICU data. ICU4X (`icu_segmenter`, `icu_collator`, `icu_normalizer`) covers them, but engines still differ at the edges: V8 splits a katakana compound such as "ドラゴンクエスト" with its CJK dictionary where ICU4X keeps it whole. Record CJK, Thai and accented inputs, and list a difference you accept in `known-diffs.jsonl`.
- **Date parsing** (High): `Date.parse` and `new Date(string)` accept implementation-defined formats: V8 takes `Wed, 25 Nov 2026 10:00:00 GMT`, `May 1, 21` and `Wed Sep 1 2021 08:43:51 (Coordinated Universal Time)`, rolls `2026-02-30` over to 2 March, and reads a date-time without a zone in local time. No crate parses the same set. Port the formats the data really holds, and test them with a generator of date strings, not only the recorded cases: dates inside other encodings rarely come out of `record` or `fuzz`.
- **URL and encoding APIs** (Medium): `new URL` and `URLSearchParams` follow the WHATWG URL standard: the `url` crate does too (`host` with a default port dropped, IDNA to Punycode, `query_pairs` for `searchParams`). `atob` validates its input before decoding, `TextDecoder` replaces bad UTF-8 and drops a leading BOM, `btoa` takes Latin-1: port each exactly, and record malformed inputs.
- **State outside the arguments (globals, environment)** (Medium): A function that reads or changes a module, package or global variable, or reads the environment, does not depend on its arguments alone: a port owns a second copy of the variable (other code of the source module no longer sees its changes) and a recording holds this machine's value. `bridge` keeps such an export in the source language; port it together with the state, or pass the state in as a parameter.

## Whole app

Shape: **library**.

| Entry point | Kind | Found from |
| --- | --- | --- |
| rd-accounting: `.` | library | no main and no server: the package's public API |

### Every dependency

| Dependency | Declared | Used by | Rust | Fit | Note |
| --- | --- | --- | --- | --- | --- |
| `electron` | no | 3 | ? | unknown |  |
| `better-sqlite3` | yes | 2 | rusqlite | good |  |

### Pieces, in port order

- wave 0: `data.js` (111 lines)
- wave 0: `js/` (13133 lines)
- wave 0: `js/core/` (4417 lines)
- wave 0: `preload.js` (23 lines)
- wave 0: `scripts/maintenance/` (106 lines)
- wave 0: `scripts/qc/` (253 lines)
- wave 0: `scripts/qc/scenarios/` (2568 lines)
- wave 0: `xlsx.full.min.js` (1 line)
- wave 1: `js/modules/` (22233 lines)
- wave 1: `main.js` (1208 lines)
- wave 1: `scripts/` (116 lines)

### Decisions for the user

**D1** (shape): The app is a library, entered through rd-accounting (.). Port every entry point, in that shape?

> Yes: the Rust crate's public API becomes the library's front door

**D2** (desktop shell): This is an Electron app. Its main process is Node code that can move to Rust; its windows are web pages. Port the main-process logic and keep the web UI?

> Yes: port the main process piece by piece and keep the renderer as it is. Whether the UI later moves to Tauri (the same web UI on a Rust backend) is a separate choice, made once the logic is Rust

**D3** (blocked js/): js/ is blocked: Uses dynamic code (eval, code built at runtime or computed imports). Rework that part in Rust, or keep the unit outside?

> Research the blocker first; then port it with the piece that uses it

**D4** (blocked scripts/qc/): scripts/qc/ is blocked: Uses dynamic code (eval, code built at runtime or computed imports). Rework that part in Rust, or keep the unit outside?

> Research the blocker first; then port it with the piece that uses it

**D5** (dependency electron): Which crate replaces electron (used by 3 units)?

> Research it against primary sources into rust/research/electron.md before porting what uses it

