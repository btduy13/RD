// partner-merge: Date values where the JS calls String()/Number() on them. Usage: node pm-date-probe.js [--jsonl]
process.env.RUST_ANYTHING_NOW_MS = "1700000000000"; Date.now = () => 1700000000000;
const ROOT = "D:/RD/.claude/worktrees/pull-latest-code-859f65/core";
const js = require(ROOT + "/partner-merge.js"), rs = require(ROOT + "/rust/partner-merge-rs/index.cjs");
const at = (y, h) => { const x = new Date(Date.UTC(2000, 5, 1, h)); x.setUTCFullYear(y); return x; };
const DATES = [new Date(0), at(1945, 16), at(20, 23), at(-21, 0), at(2026, 17), new Date(NaN)];
const st = (d) => ({
  partners: [{ id: "A", name: "Công ty A", type: "enterprise" }, { id: d, name: "Cty A", type: "enterprise" }, { id: "S", name: "NCC S", type: "supplier" }],
  vouchers: [{ id: "BH1", partnerId: d, totalAmount: 1000 }, { id: "BH2", partnerId: "A", totalAmount: d }],
  initialBalances: { "131": { partners: { A: { debit: d, credit: 5 } } } },
});
const cases = [];
for (const d of DATES) {
  cases.push(["mergePartnerOpeningBalance", () => [{ debit: 10, credit: 2 }, { debit: d, credit: d }]]);
  cases.push(["mergePartnerRecordsInState", () => [st(d), "A", [String(d)]]]);
  cases.push(["mergePartnerRecordsInState", () => [st(d), d, ["A"]]]);
}
const run = (m, fn, args) => { try { return JSON.stringify([m[fn](...args), args]); } catch (e) { return "throw " + e.constructor.name + ": " + e.message; } };
let bad = 0;
for (const [fn, mk] of cases) { const a = run(js, fn, mk()), b = run(rs, fn, mk()); if (a !== b) { bad++; if (bad < 4) console.log("DIFF", fn, "\n js", a.slice(0, 200), "\n rs", b.slice(0, 200)); } }
console.log(cases.length, "cases,", bad, "mismatches");
