"use strict";
// A FOURTH, UNFIXED difference, older than the three date bugs and shared with
// tax-reports-core-rs: `date_to_string` in src/port/jsx.rs formats the year as `{y}`, while V8
// pads it to four digits. It shows only for a local year under 1000, so it needs a Date before
// the year 1000 or one whose LMT offset pushes it over a year boundary.
//
// One-line fix, if the lead wants it, in all SEVEN jsx.rs copies (the six siblings and
// tax-reports-core-rs), which are byte-identical in this function today:
//     "{wd} {} {d:02} {y} ..."   ->   "{wd} {} {d:02} {year} ..."
// with `let year = if y < 0 { format!("-{:04}", -y) } else { format!("{y:04}") };`
// payroll-calc-rs/src/port.rs already formats it that way and shows no mismatch here.
const ROOT = "D:/RD/.claude/worktrees/pull-latest-code-859f65";
const atYear = (y, mo, d, h, mi) => { const x = new Date(Date.UTC(2000, mo, d, h, mi)); x.setUTCFullYear(y); return x; };
const DATES = [atYear(20, 11, 31, 16, 57), atYear(99, 5, 1, 0, 0), atYear(5, 5, 1, 0, 0), atYear(203, 11, 31, 16, 57)];

const st = { accountingStandard: "TT133", vouchers: [{ id: "DK1000" }] };
const probes = [
  ["inventory-core", "generateUniqueInventoryVoucherIdIn", (d) => [st, d, 1000]],
  ["accounting-engine", "foldAccountingText", (d) => [d]],
  ["sync-core", "cloudSyncNormalizeDeletedCloudKey", (d) => [d]],
  ["payroll-calc", "payrollSheetAoa", (d) => [{ month: "2026-01", lines: [{ employeeId: "NV1", deductionSelf: d }] }]],
];
let bad = 0;
for (const [unit, fn, build] of probes) {
  const js = require(ROOT + "/core/" + unit + ".js");
  const rs = require(ROOT + "/core/rust/" + unit + "-rs/index.cjs");
  for (const d of DATES) {
    const run = (m) => { try { return JSON.stringify(m[fn](...build(d))); } catch (e) { return "throw " + e.message; } };
    const a = run(js), b = run(rs);
    if (a !== b) { bad++; console.log(`MISMATCH ${unit} ${fn} ${d.toISOString()}\n  js: ${a.slice(0, 120)}\n  rs: ${b.slice(0, 120)}`); }
  }
}
console.log("year-padding mismatches:", bad);
