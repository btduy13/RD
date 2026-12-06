'use strict';
// Times the JS core and the Rust ports on the same recorded inputs, and prints one table.
//
// The JS side loads all 17 core/*.js into one global, the way index.html does, so the `typeof X === "function"`
// branches take the same path the recording took (core/rust/RULES.md, first rule). The Rust side runs
// core/rust/tools/portbench, which calls the same String -> String bindings src-tauri/src/core_shadow_table.rs
// calls; nothing crosses napi, so neither number holds any V8 cost.
//
// Columns, milliseconds for one pass over an export's recorded cases:
//   js       the original, arguments already revived (a mutating export is revived inside the loop and the
//            revive cost measured on its own and taken off, which the `js_revive` column reports)
//   rust     the binding: parse the argument text, run the port, write the result text
//   json     the transport alone: js::from_json of every argument, js::to_json of the result
//   compute  rust - json, derived
//
//   node core/rust/tools/port-bench.js [--min-ms 200] [--profile units3] [--out report.json] [--no-build] [unit ...]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..', '..', '..');
const rustDir = path.join(root, 'core', 'rust');
const benchDir = path.join(__dirname, 'portbench');

const argv = process.argv.slice(2);
let minMs = 200;
let profile = 'units3';
let outPath = '';
let build = true;
const only = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--min-ms') minMs = Number(argv[++i]);
  else if (argv[i] === '--profile') profile = argv[++i];
  else if (argv[i] === '--out') outPath = argv[++i];
  else if (argv[i] === '--no-build') build = false;
  else only.push(argv[i]);
}

// The exports the app's shadow table dispatches, and how many arguments each binding takes: the Rust side pads a
// missing one with `undefined`, so the JS side must pass the same count.
const arity = {};
const rustTable = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'core_shadow_table.rs'), 'utf8');
for (const line of rustTable.split('\n')) {
  const m = line.match(/^ +\("([\w-]+)", "(\w+)"\) => /);
  if (m) arity[`${m[1]}/${m[2]}`] = (line.match(/arg\(args, \d+\)/g) || []).length;
}

global.window = global;
global.localStorage = { getItem: () => null };
require(path.join(root, 'js', 'rust-shadow-table.js'));
const table = window.RUST_SHADOW_TABLE;
for (const unit of Object.keys(table)) {
  const cjs = require(path.join(root, 'core', `${unit}.js`));
  const holder = table[unit].ns ? (window[table[unit].ns] = {}) : window;
  for (const name of Object.keys(table[unit].exports)) holder[name] = cjs[name];
}

// Recorded arguments use index.cjs's markers.
const revive = (v) => Array.isArray(v) ? v.map(revive)
  : v !== null && typeof v === 'object'
    ? (Object.keys(v).length === 1 && '$object' in v ? Object.fromEntries(Object.entries(v.$object).map(([k, x]) => [k, revive(x)]))
      : '$undefined' in v && Object.keys(v).length === 1 ? undefined
      : '$utf16' in v && Object.keys(v).length === 1 ? String.fromCharCode(...v.$utf16)
      : '$num' in v && Object.keys(v).length === 1 ? Number(v.$num)
      : '$bigint' in v && Object.keys(v).length === 1 ? BigInt(v.$bigint)
      : '$date' in v && Object.keys(v).length === 1 ? new Date(v.$date)
      : '$map' in v && Object.keys(v).length === 1 ? new Map(v.$map.map(([k, x]) => [revive(k), revive(x)]))
      : '$set' in v && Object.keys(v).length === 1 ? new Set(v.$set.map(revive))
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])))
    : v;

// Milliseconds for one pass of `body`, after a warm-up pass.
function perPass(body) {
  body();
  const started = process.hrtime.bigint();
  let passes = 0;
  let elapsed = 0n;
  do {
    body();
    passes++;
    elapsed = process.hrtime.bigint() - started;
  } while (elapsed < BigInt(minMs) * 1000000n);
  return Number(elapsed) / 1e6 / passes;
}

const units = Object.keys(table).filter((u) => !only.length || only.includes(u)).sort();
const jsRows = [];
const realNow = Date.now;
for (const unit of units) {
  const dir = path.join(rustDir, `${unit}-rs`);
  const pinned = fs.existsSync(path.join(dir, 'pinned.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'pinned.json'), 'utf8')) : null;
  Date.now = pinned ? () => pinned.now_ms : realNow;
  const holder = table[unit].ns ? window[table[unit].ns] : window;

  const names = [];
  const byName = new Map();
  for (const line of fs.readFileSync(path.join(dir, 'inputs.jsonl'), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const { fn, args } = JSON.parse(line);
    if (!(`${unit}/${fn}` in arity)) continue;
    const padded = Array.from({ length: arity[`${unit}/${fn}`] }, (_, i) => (i < args.length ? args[i] : { $undefined: true }));
    if (!byName.has(fn)) { names.push(fn); byName.set(fn, []); }
    byName.get(fn).push(padded);
  }

  for (const fn of names) {
    const cases = byName.get(fn);
    // An effects export writes to its arguments, so it needs a fresh copy per call; a pure one does not.
    const mutates = table[unit].exports[fn] !== null;
    let ok = 0;
    let err = 0;
    for (const raw of cases) {
      try { holder[fn](...revive(raw)); ok++; } catch { err++; }
    }
    let reviveMs = 0;
    let callMs;
    if (mutates) {
      const both = perPass(() => {
        for (const raw of cases) { try { holder[fn](...revive(raw)); } catch { /* the recording keeps the throw */ } }
      });
      reviveMs = perPass(() => {
        for (const raw of cases) revive(raw);
      });
      callMs = both - reviveMs;
    } else {
      const live = cases.map(revive);
      callMs = perPass(() => {
        for (const a of live) { try { holder[fn](...a); } catch { /* the recording keeps the throw */ } }
      });
    }
    jsRows.push({ unit, fn, cases: cases.length, ok, err, js_ms: callMs, js_revive_ms: reviveMs, mutates });
    process.stderr.write(`js   ${unit.padEnd(22)} ${fn.padEnd(38)} ${callMs.toFixed(3).padStart(9)} ms (${cases.length} cases)\n`);
  }
}
Date.now = realNow;

if (build) {
  process.stderr.write(`\nbuilding portbench --profile ${profile}\n`);
  execFileSync('cargo', ['build', '--offline', '--profile', profile], { cwd: benchDir, stdio: 'inherit' });
}
const exe = path.join(benchDir, 'target', profile, process.platform === 'win32' ? 'portbench.exe' : 'portbench');
const rustOut = path.join(require('os').tmpdir(), `portbench-${process.pid}.json`);
execFileSync(exe, ['--min-ms', String(minMs), '--out', rustOut, ...units], { stdio: ['ignore', 'inherit', 'inherit'] });
const rust = JSON.parse(fs.readFileSync(rustOut, 'utf8'));
fs.unlinkSync(rustOut);

const rustBy = new Map(rust.rows.map((r) => [`${r.unit}/${r.fn}`, r]));
const rows = jsRows.map((r) => {
  const x = rustBy.get(`${r.unit}/${r.fn}`) || { total_ms: NaN, json_ms: NaN, ok: NaN, err: NaN };
  return { ...r, rust_ms: x.total_ms, json_ms: x.json_ms, compute_ms: x.total_ms - x.json_ms, rust_ok: x.ok, rust_err: x.err };
});

const perUnit = new Map();
for (const r of rows) {
  const u = perUnit.get(r.unit) || { unit: r.unit, cases: 0, js_ms: 0, rust_ms: 0, json_ms: 0 };
  u.cases += r.cases; u.js_ms += r.js_ms; u.rust_ms += r.rust_ms; u.json_ms += r.json_ms;
  perUnit.set(r.unit, u);
}

const f = (x) => (Number.isFinite(x) ? x.toFixed(3) : '-').padStart(10);
console.log(`\nprofile ${profile}, min ${minMs} ms per measurement, ms for one pass over an export's recorded cases\n`);
console.log(`${'unit'.padEnd(22)} ${'export'.padEnd(38)} ${'js'.padStart(10)} ${'rust'.padStart(10)} ${'json'.padStart(10)} ${'compute'.padStart(10)}  x(js/rust)`);
for (const r of rows) {
  console.log(`${r.unit.padEnd(22)} ${r.fn.padEnd(38)} ${f(r.js_ms)} ${f(r.rust_ms)} ${f(r.json_ms)} ${f(r.compute_ms)}  ${(r.js_ms / r.rust_ms).toFixed(2)}`);
}
console.log(`\n${'unit'.padEnd(22)} ${'(all exports)'.padEnd(38)} ${'js'.padStart(10)} ${'rust'.padStart(10)} ${'json'.padStart(10)} ${'compute'.padStart(10)}  x(js/rust)`);
let tj = 0;
let tr = 0;
let tn = 0;
for (const u of perUnit.values()) {
  tj += u.js_ms; tr += u.rust_ms; tn += u.json_ms;
  console.log(`${u.unit.padEnd(22)} ${String(u.cases + ' cases').padEnd(38)} ${f(u.js_ms)} ${f(u.rust_ms)} ${f(u.json_ms)} ${f(u.rust_ms - u.json_ms)}  ${(u.js_ms / u.rust_ms).toFixed(2)}`);
}
console.log(`${'TOTAL'.padEnd(22)} ${''.padEnd(38)} ${f(tj)} ${f(tr)} ${f(tn)} ${f(tr - tn)}  ${(tj / tr).toFixed(2)}`);

const mismatch = rows.filter((r) => Number.isFinite(r.rust_err) && r.err !== r.rust_err);
if (mismatch.length) {
  console.log(`\nthrow counts that differ between the two sides (the bench is not a gate, but a gap here means one side took another path):`);
  for (const r of mismatch) console.log(`  ${r.unit}/${r.fn}: js ${r.err} of ${r.cases}, rust ${r.rust_err} of ${r.cases}`);
}

if (outPath) {
  fs.writeFileSync(outPath, JSON.stringify({ profile, min_ms: minMs, rows }, null, 1));
  console.log(`\nwrote ${outPath}`);
}
