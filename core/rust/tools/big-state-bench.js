'use strict';
// Times the exports that take the whole app state, on a real book instead of a recorded toy one.
//
// The recorded inputs hold states of a few hundred kilobytes; a shop's book is tens of megabytes, and the costs
// that matter (a copy of the state per loop turn, a linear scan per partner) only show up at that size. This
// takes a state built by core/rust/tools/state-from-db.js, puts it in place of the state argument of a recorded
// case, and times the JS original and the Rust port on it.
//
//   node core/rust/tools/state-from-db.js --db <copy of rd_local.db> --out state.json
//   node core/rust/tools/big-state-bench.js --state state.json [--profile shipped] [--only unit/export,...]
//
// Each call is timed once, cold: on a real book one of these takes seconds, and a warm-up would only double the
// wait. The numbers are therefore coarse; read them as orders of magnitude, not as percentages.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..', '..', '..');
const rustDir = path.join(root, 'core', 'rust');
const benchDir = path.join(__dirname, 'portbench');

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
// The exports the live shadow run on a real book showed as the slow ones, plus two cheap ones that take the whole
// state and so show what parsing it costs on its own. `--only a/b,c/d` picks others; `--all` takes every export
// whose first recorded argument is a state, which on a real book runs for a long time.
const DEFAULT_ONLY = [
  'debts-core/partnerDebtBalances',
  'accounting-recalc/recalculateAccountingState',
  'utils-core/buildPartnerLookup',
  'tax-reports-core/computeProfitLoss',
  'tax-reports-core/suggestVatCarryForward',
  'tax-reports-core/computeVat01',
  'tax-reports-core/buildAccountBalanceTable',
  'accounting-recalc/computeAccountBalance',
  'utils-core/partnerNameForVoucher',
  'debts-core/isLockedThrough',
];
const statePath = arg('--state');
const profile = arg('--profile', 'shipped');
const only = argv.includes('--all') ? [] : arg('--only', '').split(',').filter(Boolean);
if (!only.length && !argv.includes('--all')) only.push(...DEFAULT_ONLY);
const build = !argv.includes('--no-build');
if (!statePath) {
  console.error('usage: node core/rust/tools/big-state-bench.js --state <state.json> [--profile shipped] [--only unit/export,...]');
  process.exit(2);
}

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

const stateText = fs.readFileSync(statePath, 'utf8');
const state = JSON.parse(stateText);

// A recorded argument that is a state: the shape the real one replaces.
const isState = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && 'vouchers' in v;

// Every export whose first recorded argument is a state, plus buildPartnerLookup, which takes the partner list.
const cases = [];
for (const unit of Object.keys(table)) {
  const file = path.join(rustDir, `${unit}-rs`, 'inputs.jsonl');
  if (!fs.existsSync(file)) continue;
  const taken = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const { fn, args } = JSON.parse(line);
    const key = `${unit}/${fn}`;
    if (!(key in arity) || taken.has(key)) continue;
    if (only.length && !only.includes(key)) continue;
    const partnersOnly = fn === 'buildPartnerLookup';
    if (!partnersOnly && !(args.length && isState(args[0]))) continue;
    taken.add(key);
    const swapped = [partnersOnly ? state.partners : state, ...args.slice(1)];
    const padded = Array.from({ length: arity[key] }, (_, i) => (i < swapped.length ? swapped[i] : { $undefined: true }));
    cases.push({ unit, fn, args: padded, partnersOnly });
  }
}
if (!cases.length) {
  console.error('no recorded case takes a state; nothing to swap');
  process.exit(1);
}

const casesPath = path.join(os.tmpdir(), `portbench-cases-${process.pid}.jsonl`);
fs.writeFileSync(casesPath, cases.map((c) => JSON.stringify(c)).join('\n'));

// Recorded arguments use index.cjs's markers; the real state holds none, so only the trailing ones need reviving.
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

const realNow = Date.now;
const jsMs = {};
const jsThrew = {};
for (const c of cases) {
  const pinned = path.join(rustDir, `${c.unit}-rs`, 'pinned.json');
  Date.now = fs.existsSync(pinned) ? () => JSON.parse(fs.readFileSync(pinned, 'utf8')).now_ms : realNow;
  const holder = table[c.unit].ns ? window[table[c.unit].ns] : window;
  // A fresh parse per call: an effects export writes to the state it is given.
  const fresh = JSON.parse(stateText);
  const live = c.args.map((a, i) => (i === 0 ? (c.partnersOnly ? fresh.partners : fresh) : revive(a)));
  const started = process.hrtime.bigint();
  try {
    holder[c.fn](...live);
    jsThrew[`${c.unit}/${c.fn}`] = false;
  } catch (e) {
    jsThrew[`${c.unit}/${c.fn}`] = e.message;
  }
  jsMs[`${c.unit}/${c.fn}`] = Number(process.hrtime.bigint() - started) / 1e6;
  process.stderr.write(`js   ${c.unit}/${c.fn}: ${jsMs[`${c.unit}/${c.fn}`].toFixed(1)} ms${jsThrew[`${c.unit}/${c.fn}`] ? ' (threw)' : ''}\n`);
}
Date.now = realNow;

if (build) {
  process.stderr.write(`\nbuilding portbench --profile ${profile}\n`);
  execFileSync('cargo', ['build', '--offline', '--profile', profile], { cwd: benchDir, stdio: 'inherit' });
}
const exe = path.join(benchDir, 'target', profile, process.platform === 'win32' ? 'portbench.exe' : 'portbench');
const rustOut = path.join(os.tmpdir(), `portbench-big-${process.pid}.json`);
execFileSync(exe, ['--min-ms', '0', '--cases', casesPath, '--out', rustOut], { stdio: ['ignore', 'inherit', 'inherit'] });
const rust = JSON.parse(fs.readFileSync(rustOut, 'utf8'));
fs.unlinkSync(rustOut);
fs.unlinkSync(casesPath);

const f = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-').padStart(11);
const rows = rust.rows
  .map((r) => ({ ...r, key: `${r.unit}/${r.fn}`, js_ms: jsMs[`${r.unit}/${r.fn}`] }))
  .sort((a, b) => b.total_ms - a.total_ms);
console.log(`\nstate ${statePath} (${(stateText.length / 1048576).toFixed(1)} MB), profile ${profile}, one cold call each, ms\n`);
console.log(`${'unit/export'.padEnd(48)} ${'js'.padStart(11)} ${'rust'.padStart(11)} ${'json'.padStart(11)} ${'compute'.padStart(11)}  x(js/rust)`);
for (const r of rows) {
  const note = jsThrew[r.key] ? '  js threw' : r.err ? '  rust threw' : '';
  console.log(`${r.key.padEnd(48)} ${f(r.js_ms)} ${f(r.total_ms)} ${f(r.json_ms)} ${f(r.total_ms - r.json_ms)}  ${(r.js_ms / r.total_ms).toFixed(3)}${note}`);
}
