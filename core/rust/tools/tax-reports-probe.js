"use strict";
// Three things the recording will not carry, proved directly against the built port:
//  1. String(Date) paths of trDmy / buildPeriodCloseVoucher across the Saigon transitions
//  2. buildBalanceSheet's remainingDebt writes surviving a later throw
//  3. trMoney over negatives, -0, NaN, x.5 fractions and 1e0..1e22
process.env.TZ = "Asia/Saigon";
const root = "D:/RD/.claude/worktrees/pull-latest-code-859f65";
const js = require(root + "/core/tax-reports-core.js");
const rs = require(root + "/core/rust/tax-reports-core-rs/index.cjs");
const show = v => JSON.stringify(v, (k, x) => Object.is(x, -0) ? "@-0" : x === undefined ? "@undef" : x);
const run = (mod, fn, args) => {
  try { return "ok " + show(mod[fn](...args)); } catch (e) { return "throw " + e.message; }
};

let n = 0, bad = 0;
const check = (fn, args, label) => {
  const a = run(js, fn, args), b = run(rs, fn, args);
  n++;
  if (a !== b) {
    bad++;
    if (bad <= 5) console.log("MISMATCH", label || fn, "\n  js:", a.slice(0, 200), "\n  rs:", b.slice(0, 200));
  }
};

// 1. String(Date)
const ts = [Date.UTC(1911, 2, 11), Date.UTC(1942, 11, 31), Date.UTC(1945, 2, 14), Date.UTC(1945, 8, 2),
            Date.UTC(1947, 3, 1), Date.UTC(1955, 6, 1), Date.UTC(1959, 11, 31), Date.UTC(1975, 5, 13),
            Date.UTC(1970, 0, 1), Date.UTC(2026, 11, 31)];
for (const t of ts) {
  for (let m = -1500; m <= 1500; m++) {
    const d = new Date(t + m * 60000);
    check("trDmy", [d]);
    check("buildPeriodCloseVoucher", [d, d]);
  }
}
for (const d of [new Date(NaN), new Date(8.64e15), new Date(-8.64e15), new Date(0)]) {
  check("trDmy", [d]);
  check("buildPeriodCloseVoucher", [d, "x"]);
  check("buildFinancialNotes", [{ vouchers: [] }, d, d]);
}
check("trDmy", [{}]);
check("trDmy", [[1, 2]]);
check("buildPeriodCloseVoucher", [{}, []]);
console.log("String(Date) checks:", n, "mismatches:", bad);

// 2. remainingDebt writes must survive a later throw, on both sides
const n0 = n;
const state = () => ({
  accountingStandard: "TT133",
  partners: [{ id: "p1", name: "Khach Mau", type: "customer" }],
  partnerOpeningBalances: { p1: { debit: 0, credit: 0 } },
  vouchers: [
    { id: "v1", type: "sales", date: "2026-02-01", partnerId: "p1", totalAmount: 1000, paymentMethod: "131", entries: [] },
    { id: "v2", type: "purchase", date: "2026-02-05", partnerId: "p1", totalAmount: 700, paymentMethod: "331" },
    { id: "v3", type: "sales", date: "2026-02-10", partnerId: "p1", totalAmount: 500, paymentMethod: "111", entries: [] },
    // partnerDebtBalances writes remainingDebt as it walks, then throws on this one.
    null
  ]
});
for (const to of ["2026-12-31", "2026-02-28"]) {
  const sj = state(), sr = state();
  const a = run(js, "buildBalanceSheet", [sj, to]);
  const b = run(rs, "buildBalanceSheet", [sr, to]);
  n++;
  const wj = show(sj.vouchers.map(v => v && v.remainingDebt));
  const wr = show(sr.vouchers.map(v => v && v.remainingDebt));
  if (a !== b || wj !== wr) {
    bad++;
    console.log("MISMATCH buildBalanceSheet", to, "\n  js:", a.slice(0, 160), wj, "\n  rs:", b.slice(0, 160), wr);
  } else {
    console.log("buildBalanceSheet", to, "->", a.slice(0, 46), "| remainingDebt both:", wj);
  }
}
console.log("throw-after-write checks:", n - n0, "mismatches so far:", bad);

// 3. trMoney
const n1 = n;
const vals = [0, -0, NaN, Infinity, -Infinity];
for (let e = 0; e <= 22; e++) {
  for (const s of [1, -1]) {
    for (const d of [0, 0.5, -0.5, 0.49999999999999994, 1 / 3]) vals.push(s * (10 ** e) + d);
  }
}
for (let i = -2000; i <= 2000; i++) vals.push(i + 0.5, -i - 0.5, i / 3, i * 1e6 + 0.5);
for (const v of vals) check("trMoney", [v]);
console.log("trMoney checks:", n - n1);
console.log("TOTAL", n, "mismatches", bad);
