"use strict";
// Date arguments reach tax-rules' toRuleDate, which reads getFullYear/getMonth/getDate
// in Asia/Saigon. Sweep the historical transitions and compare JS with the Rust port.
process.env.TZ = "Asia/Saigon";
const root = "D:/RD/.claude/worktrees/pull-latest-code-859f65";
const js = require(root + "/core/tax-reports-core.js");
const rs = require(root + "/core/rust/tax-reports-core-rs/index.cjs");
const st = { vouchers: [], products: [] };

const transitions = [
  Date.UTC(1911, 2, 11), Date.UTC(1942, 11, 31), Date.UTC(1945, 2, 14),
  Date.UTC(1945, 8, 2), Date.UTC(1947, 3, 1), Date.UTC(1955, 6, 1),
  Date.UTC(1959, 11, 31), Date.UTC(1975, 5, 13), Date.UTC(1970, 0, 1),
  Date.UTC(1976, 0, 1), Date.UTC(2025, 6, 1), Date.UTC(2026, 11, 31)
];
const show = v => JSON.stringify(v, (k, x) => Object.is(x, -0) ? "-0" : x);
let checked = 0, bad = 0;
for (const t of transitions) {
  for (let m = -1500; m <= 1500; m++) {
    const d = new Date(t + m * 60000);
    for (const [fn, args] of [
      ["buildVatReductionAppendix", [st, d, d]],
      ["buildVatReductionAppendix", [st, d, "2026-07-01"]],
      ["computeCitEstimate", [st, d.getFullYear(), 2]]
    ]) {
      let a, b;
      try { a = "ok " + show(js[fn](...args)); } catch (e) { a = "throw " + e.message; }
      try { b = "ok " + show(rs[fn](...args)); } catch (e) { b = "throw " + e.message; }
      checked++;
      if (a !== b) {
        bad++;
        if (bad <= 3) console.log("MISMATCH", fn, d.toISOString(), "\n  js:", a.slice(0, 220), "\n  rs:", b.slice(0, 220));
      }
    }
  }
}
console.log("checked", checked, "mismatches", bad);
