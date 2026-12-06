'use strict';
// Runs every recorded input of core/rust/*-rs/inputs.jsonl through js/rust-shadow.js, as the Tauri page does, with the
// unit crate's napi build standing in for src-tauri's core_shadow command (both call the same napi binding). Any
// "differ" is a false alarm the shadow would raise in the app, or a real JS/Rust difference.
// Needs each crate's .node build (rust-anything build). Usage: node tests/rust-shadow-tests.js [unit ...]
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const rustDir = path.join(root, 'core', 'rust');

// Arity of each binding, from the generated Rust table: src-tauri pads missing arguments with `undefined` the same way.
const arity = {};
const rustTable = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'core_shadow_table.rs'), 'utf8');
for (const line of rustTable.split('\n')) {
  const m = line.match(/^ +\("([\w-]+)", "(\w+)"\) => /);
  if (m) arity[`${m[1]}/${m[2]}`] = (line.match(/arg\(args, \d+\)/g) || []).length;
}

global.window = global;
global.localStorage = { getItem: () => null };
const natives = {};
const logged = [];
const pending = [];
let clock = 0;
window.__TAURI__ = {
  core: {
    invoke: (cmd, a) => {
      if (cmd === 'core_shadow_enabled') return Promise.resolve(true);
      if (cmd === 'core_shadow_log') {
        logged.push(a.entry);
        return Promise.resolve({ ok: true });
      }
      if (cmd !== 'core_shadow') return Promise.reject(new Error(`unexpected ${cmd}`));
      process.env.RUST_ANYTHING_NOW_MS = String(Math.trunc(a.now));
      const fn = natives[a.unit][a.name];
      let reply;
      try {
        const texts = Array.from({ length: arity[`${a.unit}/${a.name}`] }, (_, i) => (i < a.args.length ? JSON.stringify(a.args[i]) : '{"$undefined":true}'));
        reply = { ok: true, text: fn(...texts), micros: 0 };
      } catch (e) {
        reply = { ok: false, error: e.message, micros: 0 };
      }
      const p = Promise.resolve(reply);
      pending.push(p);
      return p;
    },
  },
};

require(path.join(root, 'js', 'rust-shadow-table.js'));
const table = window.RUST_SHADOW_TABLE;
const only = process.argv.slice(2);
const units = Object.keys(table).filter((u) => !only.length || only.includes(u));

// The browser keeps each unit's exports on window (or its UMD namespace); the CJS build of the same file stands in.
for (const unit of Object.keys(table)) {
  const dir = path.join(rustDir, `${unit}-rs`);
  natives[unit] = require(path.join(dir, `${unit.replace(/-/g, '_')}_rs.node`));
  const cjs = require(path.join(root, 'core', `${unit}.js`));
  const holder = table[unit].ns ? (window[table[unit].ns] = {}) : window;
  for (const name of Object.keys(table[unit].exports)) holder[name] = cjs[name];
}

// Recorded inputs use the markers index.cjs decodes; the clock is pinned like the recordings' pin_clock.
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

(async () => {
  const realNow = Date.now;
  Date.now = () => clock;
  const perfNow = performance.now.bind(performance);
  let shift = 0;
  // Every call is sampled: the page's rate limit reads performance.now(), so each call starts an hour later.
  performance.now = () => perfNow() + shift;
  require(path.join(root, 'js', 'rust-shadow.js'));
  await new Promise((r) => setTimeout(r, 0));
  const startedWith = window.rustShadow.stats();
  if (startedWith.notFound.length) throw new Error(`not wrapped: ${startedWith.notFound.join(', ')}`);
  let calls = 0;
  for (const unit of units) {
    const holder = table[unit].ns ? window[table[unit].ns] : window;
    const lines = fs.readFileSync(path.join(rustDir, `${unit}-rs`, 'inputs.jsonl'), 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      const { fn, args } = JSON.parse(line);
      if (!(fn in table[unit].exports)) continue;
      clock = 1700000000000;
      shift += 3600e3;
      calls++;
      try {
        holder[fn](...revive(args));
      } catch {
        /* the shadow compares the thrown error too */
      }
      await Promise.all(pending.splice(0));
      await new Promise((r) => setImmediate(r));
    }
  }
  Date.now = realNow;
  const s = window.rustShadow.stats();
  const diffs = logged.filter((e) => e.unit);
  console.log(`rust-shadow: ${calls} recorded calls, ${s.sampled} sampled, ${s.same} same, ${s.differ} differ, ${s.failed} failed, ${s.messageOnly} same error kind with other text`);
  if (process.env.SHADOW_DUMP) fs.writeFileSync(process.env.SHADOW_DUMP, JSON.stringify(diffs));
  for (const d of diffs.slice(0, 20)) console.log(`  DIFF ${d.unit}/${d.name} ${d.part} at ${d.at}\n    js:   ${String(d.js).slice(0, 160)}\n    rust: ${String(d.rust).slice(0, 160)}`);
  // The page script keeps a 30 s summary timer, so exit explicitly either way.
  process.exit(s.sampled !== calls || s.differ || s.failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
