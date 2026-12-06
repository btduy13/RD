// The debts core runs in plain node: no window, no document, no global `state`.
const assert = require("assert");

// Same load order as index.html: the core resolves these by name when it runs.
Object.assign(globalThis, require("../js/core/chart-of-accounts.js"), require("../js/core/tax-rules.js"));
Object.assign(globalThis, require("../js/core/accounting-engine.js"));
Object.assign(globalThis, require("../js/core/accounting-recalc.js"));
const core = require("../js/core/debts-core.js");

// Every voucher carries explicit entries, so no expected value depends on recalculation.
function fixture() {
  const sale = (id, date, partnerId, amount) => ({ id, type: "sales", date, partnerId, entries: [{ debit: "131", credit: "511", amount }] });
  return {
    accountingStandard: "TT200",
    initialBalances: { "131": { type: "debit", balance: 1000 } },
    partners: [
      { id: "KH1", name: "Anh Minh", type: "customer" },
      { id: "KH2", name: "Chị Lan", type: "customer" },
      { id: "NCC1", name: "Nhà cung cấp Sao", type: "supplier" },
      { id: "E1", name: "Công ty Alpha", type: "enterprise" },
      { id: "P1", name: "Công trình A", type: "project", parentId: "E1" }
    ],
    partnerOpeningBalances: { KH1: { debit: 1000, credit: 0 }, NCC1: { debit: 0, credit: 500 } },
    vouchers: [
      sale("V1", "2026-01-10", "KH1", 400),
      { id: "V2", type: "receipt", date: "2026-02-05", partnerId: "KH1", entries: [{ debit: "111", credit: "131", amount: 300 }] },
      { id: "V3", type: "purchase", date: "2026-02-10", partnerId: "NCC1", entries: [{ debit: "156", credit: "331", amount: 700 }] },
      { id: "V4", type: "payment", date: "2026-02-20", partnerId: "NCC1", entries: [{ debit: "331", credit: "111", amount: 200 }] },
      sale("V5", "2026-01-15", "KH2", 150),
      sale("V6", "2026-02-12", "P1", 900),
      sale("V7", "2026-02-14", "GHOST", 60),
      // refund paid to a customer with no real 331 activity: read as Nợ 131
      { id: "V8", type: "payment", date: "2026-02-15", partnerId: "KH2", entries: [{ debit: "331", credit: "111", amount: 50 }] }
    ]
  };
}

const byId = rows => Object.fromEntries(rows.map(r => [r.id, r]));
const pick = (row, keys) => Object.fromEntries(keys.map(k => [k, row[k]]));
const SIDES = ["openingDebit", "openingCredit", "debitTrans", "creditTrans", "closingDebit", "closingCredit"];

function testRunsWithoutBrowserGlobals() {
  assert.strictEqual(typeof window, "undefined");
  assert.strictEqual(typeof document, "undefined");
  assert.strictEqual(typeof state, "undefined");
  assert.strictEqual(core.partnerDebtBalances(fixture(), "", "").length, 6);
}

function testBalancesForWholePeriod() {
  const d = byId(core.partnerDebtBalances(fixture(), "", ""));
  assert.deepStrictEqual(pick(d.KH1, SIDES), { openingDebit: 1000, openingCredit: 0, debitTrans: 400, creditTrans: 300, closingDebit: 1100, closingCredit: 0 });
  // 150 sold + 50 refund read as Nợ 131
  assert.deepStrictEqual(pick(d.KH2, SIDES), { openingDebit: 0, openingCredit: 0, debitTrans: 200, creditTrans: 0, closingDebit: 200, closingCredit: 0 });
  // supplier: 500 opening credit + 700 bought - 200 paid
  assert.deepStrictEqual(pick(d.NCC1, SIDES), { openingDebit: 0, openingCredit: 500, debitTrans: 200, creditTrans: 700, closingDebit: 0, closingCredit: 1000 });
  assert.strictEqual(d.NCC1.debtRole, "supplier");
  assert.strictEqual(d.P1.closingDebit, 900);
  assert.strictEqual(d.E1.closingDebit + d.E1.closingCredit, 0);
  assert.strictEqual(d.KH2.customerPayment331As131, 50);
}

function testOrphanVoucherGoesToUnmatchedBucket() {
  const u = byId(core.partnerDebtBalances(fixture(), "", ""))[core.UNMATCHED_PARTNER_ID];
  assert.strictEqual(u.type, "unmatched");
  assert.strictEqual(u.closingDebit, 60);
  assert.deepStrictEqual(u.orphanPartnerIds, ["GHOST"]);
  assert.strictEqual(u.name, "⚠ Chưa khớp đối tác (1 mã)");
  assert.strictEqual(core.isUnmatchedDebt(u), true);
}

function testPeriodSplitsOpeningFromMovement() {
  const d = byId(core.partnerDebtBalances(fixture(), "2026-02-01", "2026-02-28"));
  // V1 (January) moves into the opening
  assert.deepStrictEqual(pick(d.KH1, SIDES), { openingDebit: 1400, openingCredit: 0, debitTrans: 0, creditTrans: 300, closingDebit: 1100, closingCredit: 0 });
  assert.deepStrictEqual(pick(d.KH2, SIDES), { openingDebit: 150, openingCredit: 0, debitTrans: 50, creditTrans: 0, closingDebit: 200, closingCredit: 0 });
  assert.deepStrictEqual(pick(d.NCC1, SIDES), { openingDebit: 0, openingCredit: 500, debitTrans: 200, creditTrans: 700, closingDebit: 0, closingCredit: 1000 });
  // vouchers after toDate are ignored
  const early = byId(core.partnerDebtBalances(fixture(), "", "2026-01-31"));
  assert.strictEqual(early.KH1.closingDebit, 1400);
  assert.strictEqual(early.NCC1.closingCredit, 500);
}

function testDebtKpiTotalsAndCategories() {
  const all = core.partnerDebtBalances(fixture(), "", "");
  const s = core.debtOverviewStats(fixture(), all);
  assert.strictEqual(s.totalRec, 1100 + 200 + 900 + 60);
  assert.strictEqual(s.totalPay, 1000);
  assert.strictEqual(s.partnersWithDebt, 4);
  assert.strictEqual(s.partnersOverpaid, 0);
  assert.strictEqual(s.totalSupplierReceivable, 0);
  assert.strictEqual(s.totalNetRec, 2260);
  assert.deepStrictEqual(s.cats.individual, { rec: 1300, overpaid: 0, count: 2 });
  assert.deepStrictEqual(s.cats.company, { rec: 900, overpaid: 0, count: 1 });
  assert.deepStrictEqual(s.cats.unmatched, { rec: 60, overpaid: 0, count: 1 });
  assert.strictEqual(s.unmatchedBucket.id, core.UNMATCHED_PARTNER_ID);
  const b = core.debtBreakdownTotals(s.cats);
  assert.deepStrictEqual(pick(b, ["nonCompanyRec", "nonCompanyNet", "nonCompanyCount", "compRec", "compCount", "totalRowRec", "totalRowNet", "totalRowCount"]),
    { nonCompanyRec: 2200, nonCompanyNet: 2200, nonCompanyCount: 3, compRec: 900, compCount: 1, totalRowRec: 2260, totalRowNet: 2260, totalRowCount: 4 });
}

function testKpiPartsFallBackToDeclaredTypeForHandBuiltRows() {
  assert.deepStrictEqual(core.getDebtKpiParts({ type: "customer", closingDebit: 70, closingCredit: 5 }),
    { receivable: 70, overpaid: 5, payable: 0, supplierReceivable: 0 });
  assert.deepStrictEqual(core.getDebtKpiParts({ type: "supplier", closingDebit: 0, closingCredit: 40, supplierReceivable: 3 }),
    { receivable: 0, overpaid: 0, payable: 40, supplierReceivable: 3 });
}

function testLedgerRunsOnTheGivenState() {
  const st = fixture();
  const kh1 = core.partnerDebtLedger(st, [st.partners[0]], "2026-02-01", "2026-02-28", "customer");
  assert.deepStrictEqual(pick(kh1, ["role", "openingVal", "debitSum", "creditSum", "closingVal"]), { role: "customer", openingVal: 1400, debitSum: 0, creditSum: 300, closingVal: 1100 });
  assert.deepStrictEqual(kh1.ledgerEntries.map(e => [e.id, e.debit, e.credit]), [["V2", 0, 300]]);
  const ncc = core.partnerDebtLedger(st, [st.partners[2]], "", "", "supplier");
  assert.deepStrictEqual(pick(ncc, ["role", "openingVal", "debitSum", "creditSum", "closingVal"]), { role: "supplier", openingVal: 500, debitSum: 200, creditSum: 700, closingVal: 1000 });
  assert.deepStrictEqual(ncc.ledgerEntries.map(e => e.id), ["V3", "V4"]);
}

function testGroupedByPartnerName() {
  const g = Object.fromEntries(core.partnerDebtBalancesGrouped(fixture(), "", "").map(r => [r.name, r]));
  assert.strictEqual(Object.keys(g).length, 5);
  assert.strictEqual(g["Anh Minh"].closingDebit, 1100);
  assert.strictEqual(g["Nhà cung cấp Sao"].primaryType, "supplier");
  assert.strictEqual(g["Nhà cung cấp Sao"].closingCredit, 1000);
  assert.deepStrictEqual(g["Chị Lan"].childIds, ["KH2"]);
}

function testCompanyGroupingUnderParentEnterprise() {
  const st = fixture();
  const rows = core.partnerDebtBalances(st, "", "").filter(d => ["project", "enterprise"].includes(d.declaredType || d.type));
  const groups = core.companyGroupedDebts(st, rows);
  assert.strictEqual(groups.length, 1);
  assert.strictEqual(groups[0].displayName, "Công ty Alpha");
  assert.deepStrictEqual(groups[0].childIds.sort(), ["E1", "P1"]);
  assert.strictEqual(groups[0].closingDebit, 900);
}

function testDateRangeFromFilterValues() {
  assert.deepStrictEqual(core.debtDateRangeFor("month", "2026-02", "", "", ""), { fromDate: "2026-02-01", toDate: "2026-02-28" });
  assert.deepStrictEqual(core.debtDateRangeFor("month", "2028-02", "", "", ""), { fromDate: "2028-02-01", toDate: "2028-02-29" });
  assert.deepStrictEqual(core.debtDateRangeFor("year", "", "2026", "", ""), { fromDate: "2026-01-01", toDate: "2026-12-31" });
  assert.deepStrictEqual(core.debtDateRangeFor("custom", "", "", "2026-03-05", "2026-04-06"), { fromDate: "2026-03-05", toDate: "2026-04-06" });
  assert.deepStrictEqual(core.debtDateRangeFor("all", "2026-02", "2026", "x", "y"), { fromDate: "", toDate: "" });
  assert.strictEqual(core.getPreviousIsoDate("2026-03-01"), "2026-02-28");
}

function testLedger131Reconciliation() {
  const st = fixture();
  const r = core.debt131Reconciliation(st, core.partnerDebtBalances(st, "", ""), "", "");
  assert.strictEqual(r.available, true);
  // ledger: 1000 opening + 400 + 150 + 900 + 60 - 300; the 50 refund is Nợ 331 in the ledger
  assert.deepStrictEqual(pick(r, ["ledgerClose", "detailClose", "closeDiff", "closeMatched", "refund331Adj", "kpiNet", "other331Adj"]),
    { ledgerClose: 2210, detailClose: 2210, closeDiff: 0, closeMatched: true, refund331Adj: 50, kpiNet: 2260, other331Adj: 0 });
  assert.deepStrictEqual(pick(r, ["partnerOpeningSum", "initialLedgerOpening", "initialOpeningMatched"]), { partnerOpeningSum: 1000, initialLedgerOpening: 1000, initialOpeningMatched: true });
  // scanners owned by other modules arrive as dependencies; none given means empty lists
  assert.deepStrictEqual(r.retailDoubleCash, []);
  const withScanner = core.debt131Reconciliation(st, [], "", "", { orphanPartnerRelinks: () => ["x"] });
  assert.deepStrictEqual(withScanner.orphanPartnerRelinks, ["x"]);
}

function testCashVouchersThatBypassDebt() {
  const st = fixture();
  st.vouchers.push({ id: "V9", type: "receipt", date: "2026-02-18", partnerId: "KH1", entries: [{ debit: "111", credit: "511", amount: 80 }] });
  st.vouchers.push({ id: "V10", type: "payment", date: "2026-02-19", partnerId: "KH2", entries: [{ debit: "334", credit: "111", amount: 120 }] });
  const r = core.partnerCashWithoutDebtLines(st, "", "");
  assert.deepStrictEqual(pick(r, ["count", "total"]), { count: 2, total: 200 });
  assert.deepStrictEqual(r.review, { count: 1, total: 80 }); // 511 needs review
  assert.deepStrictEqual(r.normal, { count: 1, total: 120 }); // 334 payroll is normal
  assert.deepStrictEqual(r.rows.map(x => x.id), ["V9", "V10"]);
}

const tests = [
  testRunsWithoutBrowserGlobals, testBalancesForWholePeriod, testOrphanVoucherGoesToUnmatchedBucket,
  testPeriodSplitsOpeningFromMovement, testDebtKpiTotalsAndCategories, testKpiPartsFallBackToDeclaredTypeForHandBuiltRows,
  testLedgerRunsOnTheGivenState, testGroupedByPartnerName, testCompanyGroupingUnderParentEnterprise,
  testDateRangeFromFilterValues, testLedger131Reconciliation, testCashVouchersThatBypassDebt
];
tests.forEach(t => { t(); console.log("ok -", t.name); });
console.log(`debts core tests passed (${tests.length})`);
