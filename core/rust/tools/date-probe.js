"use strict";
// JS-vs-Rust probe for the three Asia/Saigon date bugs, one case set per crate.
//   node probe.js                 -> every crate
//   node probe.js sync-core ...   -> just those
// Each case feeds a Date through a real export and compares the JS original with the built port.
// Instants: 1970 (+8), 1963 (+8), 1945 (+9), 1900 (LMT +7:06:30), the expanded-year extremes, and
// "flip" instants, where the true offset and a fixed +7 land on different local days.
const ROOT = "D:/RD/.claude/worktrees/pull-latest-code-859f65";

const atYear = (y, mo, d, h, mi) => { const x = new Date(Date.UTC(2000, mo, d, h, mi)); x.setUTCFullYear(y); return x; };
const D = {
  y1970: new Date(0),                                  // +8
  y1963: new Date(Date.UTC(1963, 0, 1)),               // +8
  y1945: new Date(Date.UTC(1945, 2, 20)),              // +9
  y1900: new Date(Date.UTC(1900, 0, 1)),               // LMT +7:06:30
  min: new Date(-8.64e15),                             // "Tue Apr 20 -271821 ..."
  minNext: new Date(-8.64e15 + 86400000),
  max: new Date(8.64e15),                              // "+275760-09-13T..."
  flip1969: new Date(Date.UTC(1969, 11, 31, 16, 30)),  // +8 -> 1970-01-01, +7 -> 1969-12-31
  flip1945: new Date(Date.UTC(1945, 2, 20, 15, 30)),   // +9 -> 03-21,      +7 -> 03-20
  flip1900: new Date(Date.UTC(1900, 0, 1, 16, 57)),    // LMT -> 01-02,     +7 -> 01-01
  // Local day 21-01-01 vs 20-12-31. Unpadded, "21-01-01" sorts above every "202x" rule bound and
  // "20-12-31" below all of them, so a tax rule window flips with the offset.
  flipY21: atYear(20, 11, 31, 16, 57),
  ok: new Date(Date.UTC(2026, 0, 2)),                  // control: +7 either way
};
// Dates whose local year is under 1000 print as "0021" in V8 and "21" in the port's `{y}`. That
// year-padding difference is older than these three bugs and lives in tax-reports-core-rs too, so
// the String(Date) cases below stay at years >= 1000 and the `flipY21` cases only read a local
// Y-M-D, which is unpadded in the JS source as well.
const STR = [D.y1970, D.y1963, D.y1945, D.y1900, D.min, D.max, D.flip1900];
const NUM = [D.min, D.minNext, D.max];

const st = (extra) => Object.assign({
  accountingStandard: "TT133", companyName: "Cong ty Thu Nghiem", products: [], vouchers: [],
  partners: [], initialBalances: {}, partnerOpeningBalances: {}, deletedCloudKeys: [],
}, extra);

const purchaseState = (d) => st({
  accountingStandard: "TT200",
  partners: [{ id: "NCC9", name: "Nha cung cap Mau", type: "supplier" }],
  vouchers: [
    { id: "PN01", type: "purchase", date: d, partnerId: "NCC9", totalAmount: 22000000, taxAmount: 2000000,
      entries: [{ debit: "156", credit: "331", amount: 20000000 }, { debit: "1331", credit: "331", amount: 2000000 }] },
    { id: "PC01", type: "payment", date: "2026-02-06", partnerId: "NCC9",
      entries: [{ debit: "331", credit: "111", amount: 6000000 }] },
  ],
});

// fn -> list of argument builders, one per probe Date.
const CASES = {
  "tax-rules": {
    getTaxRule: [D.flipY21, D.flip1969, D.flip1945, D.flip1900, D.ok].map((d) => ["vat.cashThreshold", d]),
  },
  "accounting-engine": {
    foldAccountingText: STR.map((d) => [d]),
    buildPartnerDebtVoucherStats: STR.map((d) => [[{ id: "BH1", type: "sales", partnerId: d, entries: [{ debit: "131", credit: "511", amount: 10 }] }]]),
    computeVatBreakdown: NUM.map((d) => [[{ productId: "P1", qty: 1, price: 10, amount: d, vatRate: 10 }], 10]),
    stockOpening: NUM.map((d) => [{ id: "P1", name: "Bong den", initialStock: d, initialCost: 100 }, 120]),
    getNonDeductibleCashSettlements: [D.flipY21, D.flip1969, D.flip1945, D.flip1900, D.ok].map((d) => [purchaseState(d)]),
  },
  "accounting-recalc": {
    cashPurchaseDayKey: STR.map((d) => [{ type: "purchase", date: "2026-02-01", partnerId: d, paymentMethod: "111" }]),
    negativeStockEntry: NUM.map((d) => [d]),
    isCashOverVatThreshold: [D.flipY21, D.flip1969, D.flip1945, D.flip1900, D.ok].map((d) => [
      { type: "purchase", date: d, paymentMethod: "111", accounts: { debit: "156", credit: "111" } }, 6000000]),
  },
  "debts-core": {
    // `cats.individual.rec + cats.project.rec` is `+` on a Date, which is String(date).
    debtBreakdownTotals: STR.map((d) => [{
      individual: { rec: d, overpaid: 0, count: 2 }, project: { rec: 0, overpaid: 0, count: 0 },
      company: { rec: 900, overpaid: 0, count: 1 }, unmatched: { rec: 60, overpaid: 0, count: 1 },
    }]),
    voucherDebtEntries: NUM.map((d) => [st(), { id: "BH1", type: "sales", partnerId: "KH1", totalAmount: d, paymentMethod: "131" }]),
    unmatchedPartnerLabel: STR.map((d) => [d]),
  },
  "inventory-core": {
    // The third argument pins the timestamp; without it the export appends `Date.now()`.
    generateUniqueInventoryVoucherIdIn: STR.map((d) => [st({ vouchers: [{ id: "DK1000" }] }), d, 1000]),
    sumProductOpeningValue: NUM.map((d) => [st({ products: [{ id: "P1", name: "Bong den", initialStock: d, initialCost: 100 }] })]),
    computeStockAdjustment: NUM.map((d) => [{ id: "P1", stock: 15, avgCost: d }, 12]),
  },
  "reports-core": {
    trialBalanceRows: NUM.map((d) => [st({ initialBalances: { 111: { balance: d, side: "debit" } } })]),
    // The account code goes through `String(acctCode)` into an `initialBalances` lookup.
    reportOpeningBalance: STR.map((d) => [st({ initialBalances: { [String(d)]: { balance: 777, side: "debit" } } }), d]),
  },
  "sync-core": {
    cloudSyncHashContent: STR.map((d) => [d]),
    cloudSyncNormalizeDeletedCloudKey: STR.map((d) => [d]),
    cloudSyncDatasetIdentityFor: STR.map((d) => [d, "ws-1"]),
    cloudSyncStableStringify: STR.map((d) => [{ a: d, b: [d] }]),
    cloudSyncRowsWatermark: NUM.map((d) => [[{ id: "a", sync_version: 4 }], { last_modified: 3 }, { usesVersionedRpc: true, syncVersion: d }]),
  },
  "payroll-calc": {
    computePit: [D.flipY21, D.flip1969, D.flip1945, D.flip1900, D.ok].map((d) => [40000000, d, 1]),
    computeInsurance: [D.flipY21, D.flip1969, D.flip1945, D.flip1900, D.ok].map((d) => [60000000, 1, d, null]),
    payrollSheetAoa: [...STR, D.flipY21].map((d) => [{ month: "2026-01", lines: [{ employeeId: "NV1", employeeName: "Nguyen Van A", gross: 30000000, deductionSelf: d }] }]),
  },
  "state-diff": {
    entityChanged: [
      [{ id: "a", _updatedAt: D.min }, { id: "a", _updatedAt: D.minNext }],
      [{ id: "a", _updatedAt: D.minNext }, { id: "a", _updatedAt: D.min }],
      [{ id: "a", _updatedAt: D.min }, { id: "a", _updatedAt: D.min }],
      [{ id: "a", _updatedAt: D.max }, { id: "a", _updatedAt: D.ok }],
      [{ id: "a", _updatedAt: D.ok }, { id: "a", _updatedAt: D.ok }],
    ],
    sameJsonValue: [[D.min, D.minNext], [D.min, -8.64e15]],
  },
};

const show = (v) => JSON.stringify(v, (k, x) => Object.is(x, -0) ? "@-0" : x === undefined ? "@undef" : x);
const call = (m, fn, args) => { try { return "ok " + show(m[fn](...args)); } catch (e) { return "throw " + e.message; } };

module.exports = { CASES, D, ROOT };
if (require.main !== module) return;

const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES);
let total = 0, bad = 0;
for (const unit of want) {
  const js = require(ROOT + "/core/" + unit + ".js");
  const rs = require(ROOT + "/core/rust/" + unit + "-rs/index.cjs");
  let n = 0, miss = 0;
  for (const [fn, argSets] of Object.entries(CASES[unit])) {
    for (const args of argSets) {
      const a = call(js, fn, structuredClone(args)), b = call(rs, fn, structuredClone(args));
      n++; total++;
      if (a !== b) {
        miss++; bad++;
        console.log(`  MISMATCH ${unit} ${fn}\n    args: ${show(args).slice(0, 170)}\n    js:   ${a.slice(0, 170)}\n    rs:   ${b.slice(0, 170)}`);
      }
    }
  }
  console.log(`${unit}: ${n} cases, ${miss} mismatches`);
}
console.log(`TOTAL ${total} cases, ${bad} mismatches`);
process.exitCode = bad ? 1 : 0;
