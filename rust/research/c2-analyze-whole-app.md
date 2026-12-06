# Rust migration plan: core (TypeScript/JavaScript)

1 package, 17 source files (5910 lines), 0 test files, 0 UI files, grouped into 17 units.

| Ready | Caution | Blocked | Keep in source language |
| ---: | ---: | ---: | ---: |
| 12 | 5 | 0 | 0 |

## Start here

Best first ports: safe to port (readiness) and worth porting (loops and string work, tests, size).

| # | Unit | Lines | Priority | Readiness | Tests | Bridge | Main risks |
| ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| 1 | `partner-merge.js` | 68 | 56 | 95 | 0 | wasm-bindgen | Dynamic typing (1); Clock and random numbers (3) |
| 2 | `inventory-core.js` | 118 | 56 | 89 | 0 | wasm-bindgen | Intl and locale-aware strings (1); Insertion-ordered maps and object keys (1); Number semantics (4) |
| 3 | `state-diff.js` | 225 | 54 | 78 | 0 | wasm-bindgen | Insertion-ordered maps and object keys (12); Dynamic typing (3); JSON round-trips (8) |
| 4 | `product-identity.js` | 27 | 53 | 99 | 0 | wasm-bindgen | - |
| 5 | `partner-identity.js` | 91 | 53 | 81 | 0 | wasm-bindgen | Regex features the `regex` crate lacks (12) |
| 6 | `accounting-recalc.js` | 513 | 50 | 79 | 0 | wasm-bindgen | Insertion-ordered maps and object keys (3); Number semantics (6); Clock and random numbers (1) |
| 7 | `tax-rules.js` | 97 | 48 | 77 | 0 | wasm-bindgen | Date parsing (3); String offsets and slicing (2) |
| 8 | `reports-core.js` | 143 | 48 | 76 | 0 | wasm-bindgen | Intl and locale-aware strings (3); String offsets and slicing (1); Regex features the `regex` crate lacks (1) |
| 9 | `month-close.js` | 104 | 47 | 74 | 0 | wasm-bindgen | String offsets and slicing (6); Date parsing (2); Regex features the `regex` crate lacks (1) |
| 10 | `payroll-calc.js` | 153 | 43 | 64 | 0 | wasm-bindgen | String offsets and slicing (5); Date parsing (2); Regex features the `regex` crate lacks (1) |

### `partner-merge.js`

68 lines in 1 file, wave 1, priority 56, readiness 95, bridge **wasm-bindgen**.

- Imports `state-diff.js`: port it first, or port them together.
- No tests found: write characterization tests against the original code first.
- Portable code: wasm-bindgen keeps it running in browsers and Node. It needs the wasm32-unknown-unknown target and wasm-bindgen; `bridge --kind napi` runs with what Node already has.
- Dynamic typing x1: `partner-merge.js:58`
- Clock and random numbers x3: `partner-merge.js:23`, `partner-merge.js:64`, `partner-merge.js:77`

### `inventory-core.js`

118 lines in 1 file, wave 2, priority 56, readiness 89, bridge **wasm-bindgen**.

- Imports `accounting-engine.js`, `utils-core.js`: port them first, or port them together.
- No tests found: write characterization tests against the original code first.
- Portable code: wasm-bindgen keeps it running in browsers and Node. It needs the wasm32-unknown-unknown target and wasm-bindgen; `bridge --kind napi` runs with what Node already has.
- Intl and locale-aware strings x1: `inventory-core.js:88`
- Insertion-ordered maps and object keys x1: `inventory-core.js:53`
- Number semantics x4: `inventory-core.js:132`, `inventory-core.js:133`, `inventory-core.js:134`
- Clock and random numbers x1: `inventory-core.js:51`

### `state-diff.js`

225 lines in 1 file, wave 0, priority 54, readiness 78, bridge **wasm-bindgen**.

- Leaf: imports no other unit.
- No tests found: write characterization tests against the original code first.
- Portable code: wasm-bindgen keeps it running in browsers and Node. It needs the wasm32-unknown-unknown target and wasm-bindgen; `bridge --kind napi` runs with what Node already has.
- Insertion-ordered maps and object keys x12: `state-diff.js:33`, `state-diff.js:34`, `state-diff.js:61`
- Dynamic typing x3: `state-diff.js:25`
- JSON round-trips x8: `state-diff.js:216`, `state-diff.js:235`, `state-diff.js:238`
- Clock and random numbers x2: `state-diff.js:46`, `state-diff.js:52`

### `product-identity.js`

27 lines in 1 file, wave 1, priority 53, readiness 99, bridge **wasm-bindgen**.

- Imports `product-case-dedupe.js`: port it first, or port them together.
- No tests found: write characterization tests against the original code first.
- Portable code: wasm-bindgen keeps it running in browsers and Node. It needs the wasm32-unknown-unknown target and wasm-bindgen; `bridge --kind napi` runs with what Node already has.

### `partner-identity.js`

91 lines in 1 file, wave 1, priority 53, readiness 81, bridge **wasm-bindgen**.

- Imports `utils-core.js`: port it first, or port them together.
- No tests found: write characterization tests against the original code first.
- Portable code: wasm-bindgen keeps it running in browsers and Node. It needs the wasm32-unknown-unknown target and wasm-bindgen; `bridge --kind napi` runs with what Node already has.
- Regex features the `regex` crate lacks x12: `partner-identity.js:14`, `partner-identity.js:15`, `partner-identity.js:16`

## Order by package

Packages come after the workspace packages they use. Inside a package, port by wave: a unit's imports are in earlier waves.

### 1. rd-core-js (`.`, portable, 0 test files)

| Wave | Unit | Status | Lines | Readiness | Bridge | Main risks |
| ---: | --- | --- | ---: | ---: | --- | --- |
| 0 | `state-diff.js` | ready | 225 | 78 | wasm-bindgen | Insertion-ordered maps and object keys (12); Dynamic typing (3) |
| 0 | `tax-rules.js` | ready | 97 | 77 | wasm-bindgen | Date parsing (3); String offsets and slicing (2) |
| 0 | `month-close.js` | ready | 104 | 74 | wasm-bindgen | String offsets and slicing (6); Date parsing (2) |
| 0 | `chart-of-accounts.js` | ready | 379 | 63 | wasm-bindgen | String offsets and slicing (3); Regex features the `regex` crate lacks (1) |
| 0 | `product-case-dedupe.js` | ready | 268 | 58 | wasm-bindgen | Regex features the `regex` crate lacks (5); String offsets and slicing (3) |
| 0 | `sync-core.js` | caution | 1070 | 33 | wasm-bindgen | String offsets and slicing (12); Insertion-ordered maps and object keys (52) |
| 0 | `utils-core.js` | caution | 382 | 20 | wasm-bindgen | String offsets and slicing (19); Date parsing (10) |
| 1 | `product-identity.js` | ready | 27 | 99 | wasm-bindgen | - |
| 1 | `partner-merge.js` | ready | 68 | 95 | wasm-bindgen | Dynamic typing (1); Clock and random numbers (3) |
| 1 | `partner-identity.js` | ready | 91 | 81 | wasm-bindgen | Regex features the `regex` crate lacks (12) |
| 1 | `payroll-calc.js` | ready | 153 | 64 | wasm-bindgen | String offsets and slicing (5); Date parsing (2) |
| 1 | `accounting-engine.js` | caution | 681 | 28 | wasm-bindgen | Intl and locale-aware strings (7); String offsets and slicing (4) |
| 2 | `inventory-core.js` | ready | 118 | 89 | wasm-bindgen | Intl and locale-aware strings (1); Insertion-ordered maps and object keys (1) |
| 2 | `accounting-recalc.js` | ready | 513 | 79 | wasm-bindgen | Insertion-ordered maps and object keys (3); Number semantics (6) |
| 2 | `reports-core.js` | ready | 143 | 76 | wasm-bindgen | Intl and locale-aware strings (3); String offsets and slicing (1) |
| 3 | `debts-core.js` | caution | 909 | 13 | wasm-bindgen | Intl and locale-aware strings (12); Date parsing (8) |
| 4 | `tax-reports-core.js` | caution | 682 | 35 | wasm-bindgen | String offsets and slicing (7); Regex features the `regex` crate lacks (4) |

## Risk guide

- **String offsets and slicing** (High): Rust slices strings at UTF-8 byte offsets that fall on character boundaries. Convert offsets from the source's indexing units as needed and test with non-ASCII text.
- **Regex features the `regex` crate lacks** (High): Lookaround, backreferences and the `y` flag are not in the `regex` crate. Use `fancy-regex` for those patterns, or rewrite them, and test them on non-ASCII text: `\w`, `\b` and case-insensitive matching differ between engines even where a pattern compiles. JS `/i` without `u` never matches a non-ASCII letter to an ASCII one, Rust `(?i)` does (`ſ` matches `s`, the Kelvin sign `K` matches `k`): write `(?i-u)` or compare with `eq_ignore_ascii_case`.
- **Dynamic typing** (Medium): Values whose shape is checked at runtime need an explicit Rust enum or `serde_json::Value`.
- **Insertion-ordered maps and object keys** (Medium): JS Map, Set and object keys keep insertion order. `HashMap` does not: use `indexmap` wherever order reaches output. With serde_json's `preserve_order`, `Map::remove` swaps the last key into the hole: use `shift_remove` for JS `delete`. Sort with `js::sort` when a comparator can return NaN: the order then depends on V8's algorithm.
- **Exceptions** (Low): Represent source exceptions with `Result`. Preserve the original exception type and message when errors cross the bridge.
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
| rd-core-js: `.` | library | no main and no server: the package's public API |

### Every dependency

None.

### Pieces, in port order

- wave 0: `chart-of-accounts.js` (379 lines)
- wave 0: `month-close.js` (104 lines)
- wave 0: `product-case-dedupe.js` (268 lines)
- wave 0: `state-diff.js` (225 lines)
- wave 0: `sync-core.js` (1070 lines)
- wave 0: `tax-rules.js` (97 lines)
- wave 0: `utils-core.js` (382 lines)
- wave 1: `accounting-engine.js` (681 lines)
- wave 1: `partner-identity.js` (91 lines)
- wave 1: `partner-merge.js` (68 lines)
- wave 1: `payroll-calc.js` (153 lines)
- wave 1: `product-identity.js` (27 lines)
- wave 2: `accounting-recalc.js` (513 lines)
- wave 2: `inventory-core.js` (118 lines)
- wave 2: `reports-core.js` (143 lines)
- wave 3: `debts-core.js` (909 lines)
- wave 4: `tax-reports-core.js` (682 lines)

### Decisions for the user

**D1** (shape): The app is a library, entered through rd-core-js (.). Port every entry point, in that shape?

> Yes: the Rust crate's public API becomes the library's front door

