// Finds exports that mutate an argument, by replaying every recorded input of each crate through the JS original.
// A ported export that mutates but has no entry in index.cjs `effects` would lose the write over napi.
// Usage: node mutsweep.js   -> per crate: fn -> { calls, mutatingCalls, ported }
"use strict";
const fs = require("node:fs");
const { join } = require("node:path");
const CORE = "D:/RD/.claude/worktrees/pull-latest-code-859f65/core";
const fromUnits = (u) => String.fromCharCode(...u);
const revive = (v) => Array.isArray(v) ? v.map(revive)
  : v !== null && typeof v === "object"
    ? (Object.keys(v).length === 1 && "$object" in v ? Object.fromEntries(Object.entries(v.$object).map(([k, x]) => [k, revive(x)]))
      : "$undefined" in v && Object.keys(v).length === 1 ? undefined
      : "$utf16" in v && Object.keys(v).length === 1 ? fromUnits(v.$utf16)
      : "$num" in v && Object.keys(v).length === 1 ? Number(v.$num)
      : "$bigint" in v && Object.keys(v).length === 1 ? BigInt(v.$bigint)
      : "$date" in v && Object.keys(v).length === 1 ? new Date(v.$date)
      : "$bytes" in v && Object.keys(v).length === 1 ? Uint8Array.from(v.$bytes)
      : "$buffer" in v && Object.keys(v).length === 1 ? Buffer.from(v.$buffer)
      : "$map" in v && Object.keys(v).length === 1 ? new Map(v.$map.map(([k, x]) => [revive(k), revive(x)]))
      : "$set" in v && Object.keys(v).length === 1 ? new Set(v.$set.map(revive))
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])))
    : v;
const same = (a, b) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (a instanceof Map) return b instanceof Map && a.size === b.size && [...a].every(([k, v], i) => same(k, [...b][i][0]) && same(v, [...b][i][1]));
  if (a instanceof Set) return b instanceof Set && same([...a], [...b]);
  if (a instanceof Date) return +a === +b;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same(a[k], b[k]));
};
const UNITS = ["partner-merge", "accounting-engine", "product-case-dedupe", "state-diff", "sync-core", "inventory-core", "reports-core"];
for (const u of UNITS) {
  const js = require(join(CORE, u + ".js"));
  const rs = require(join(CORE, "rust", u + "-rs", "index.cjs"));
  const lines = fs.readFileSync(join(CORE, "rust", u + "-rs", "inputs.jsonl"), "utf8").split("\n").filter(Boolean);
  const stat = {};
  for (const line of lines) {
    const { fn, args } = JSON.parse(line);
    if (typeof js[fn] !== "function") continue;
    const s = (stat[fn] ||= { calls: 0, mutating: 0, ported: typeof rs[fn] === "function" });
    const a = revive(args), snap = structuredClone(a);
    s.calls++;
    try { js[fn](...a); } catch { /* a throw still counts as a call; mutation is checked below */ }
    if (!same(a, snap)) s.mutating++;
  }
  console.log(`== ${u}`);
  for (const [fn, s] of Object.entries(stat)) if (s.mutating) console.log(`  MUTATES ${fn}: ${s.mutating}/${s.calls} recorded calls, ported=${s.ported}`);
  const unrec = Object.keys(js).filter((k) => typeof js[k] === "function" && !stat[k]);
  console.log(`  never recorded (${unrec.length}): ${unrec.join(", ")}`);
}
