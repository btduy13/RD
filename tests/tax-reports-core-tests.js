// The tax, financial-statement, report and payroll cores run in plain node: no window, no document, no global `state`.
const assert = require("assert");

// Same load order as index.html: the cores resolve these by name when they run.
Object.assign(globalThis, require("../js/core/chart-of-accounts.js"), require("../js/core/tax-rules.js"));
Object.assign(globalThis, require("../js/core/accounting-engine.js"));
const tax = require("../js/core/tax-reports-core.js");
const reports = require("../js/core/reports-core.js");
const payroll = require("../js/core/payroll-calc.js");

// Q1/2026, TT99. Every voucher carries explicit entries, so no expected value depends on recalculation.
//   opening: cash 111 = 10,000,000 / capital 4111
//   V1 buy goods 5,000,000 + VAT 10% from NCC1 (on credit)   V2 sell 8,000,000 + VAT 10% to KH1, cost 3,000,000
//   V3 KH1 pays 8,300,000 (still owes 500,000)               V4 pay NCC1 5,500,000
//   V5 admin expense 1,000,000 cash                          V6 KH2 prepays 1,000,000
function fixture() {
  const e = (debit, credit, amount) => ({ debit, credit, amount });
  return {
    accountingStandard: "TT99",
    initialBalances: { "111": { type: "debit", balance: 10000000 }, "4111": { type: "credit", balance: 10000000 } },
    partners: [{ id: "KH1", name: "Khách 1", type: "customer" }, { id: "KH2", name: "Khách 2", type: "customer" }, { id: "NCC1", name: "NCC 1", type: "supplier" }],
    partnerOpeningBalances: {},
    vouchers: [
      { id: "V1", type: "purchase", date: "2026-01-10", partnerId: "NCC1", vatBreakdown: { "10": { base: 5000000, tax: 500000 } },
        entries: [e("156", "331", 5000000), e("1331", "331", 500000)] },
      { id: "V2", type: "sales", date: "2026-02-05", partnerId: "KH1", vatBreakdown: { "10": { base: 8000000, tax: 800000 } },
        entries: [e("131", "511", 8000000), e("131", "33311", 800000), e("632", "156", 3000000)] },
      { id: "V3", type: "receipt", date: "2026-02-20", partnerId: "KH1", entries: [e("111", "131", 8300000)] },
      { id: "V4", type: "payment", date: "2026-03-01", partnerId: "NCC1", entries: [e("331", "111", 5500000)] },
      { id: "V5", type: "payment", date: "2026-03-10", entries: [e("642", "111", 1000000)] },
      { id: "V6", type: "receipt", date: "2026-03-15", partnerId: "KH2", entries: [e("111", "131", 1000000)] }
    ]
  };
}
const FROM = "2026-01-01", TO = "2026-03-31";
const line = (rep, code) => rep.rows.find(r => r.code === code).value;

function testRunsWithoutBrowserGlobals() {
  assert.strictEqual(typeof window, "undefined");
  assert.strictEqual(typeof document, "undefined");
  assert.strictEqual(typeof state, "undefined");
}

// 01/GTGT: input VAT 500,000 deductible, output VAT 10% x 8,000,000 = 800,000, payable 300,000.
function testVatDeclaration() {
  const v = tax.computeVat01(fixture(), FROM, TO).values;
  assert.deepStrictEqual(
    ["23", "24", "25", "32", "33", "28", "36", "40a", "40", "43"].map(k => v[k]),
    [5000000, 500000, 500000, 8000000, 800000, 800000, 300000, 300000, 300000, 0]);
}

// B02: revenue 8,000,000 − cost 3,000,000 − admin 1,000,000 = 4,000,000 before tax.
function testIncomeStatement() {
  const b02 = tax.buildIncomeStatement(fixture(), FROM, TO);
  assert.deepStrictEqual(["01", "11", "20", "50", "60"].map(c => line(b02, c)), [8000000, 3000000, 5000000, 4000000, 4000000]);
}

// B01 without the debts core: 131 nets across customers to a 500,000 credit, shown as advances (312).
// Assets: cash 12,800,000 + goods 2,000,000 + input VAT 500,000 = 15,300,000.
// Sources: output VAT 800,000 + advances 500,000 + capital 10,000,000 + unclosed profit 4,000,000 = 15,300,000.
function testBalanceSheetAccountLevel() {
  const b01 = tax.buildBalanceSheet(fixture(), TO);
  assert.strictEqual(b01.partnerBased, false);
  assert.deepStrictEqual([b01.totalAssets, b01.totalSources, b01.balanced], [15300000, 15300000, true]);
  assert.deepStrictEqual(["111", "131", "312", "314", "411"].map(c => line(b01, c)), [12800000, 0, 500000, 800000, 10000000]);
  assert.deepStrictEqual(b01.warnings, []);
}

// B03: cash 10,000,000 → 12,800,000, so the net flow is 2,800,000 and it reconciles with the ledger.
function testCashFlowStatement() {
  const b03 = tax.buildCashFlowStatement(fixture(), FROM, TO);
  assert.deepStrictEqual([b03.opening, b03.netFlow, b03.closing, b03.reconciled], [10000000, 2800000, 12800000, true]);
}

// Trial balance (CĐPS): cash row and equal debit/credit totals in every column pair.
function testTrialBalance() {
  const rows = reports.trialBalanceRows(fixture());
  const cash = rows.find(r => r.code === "111");
  assert.deepStrictEqual([cash.openDebit, cash.moveDebit, cash.moveCredit, cash.closeDebit], [10000000, 9300000, 6500000, 12800000]);
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  assert.deepStrictEqual([sum("openDebit"), sum("moveDebit"), sum("closeDebit")], [sum("openCredit"), sum("moveCredit"), sum("closeCredit")]);
}

// Ledger 111 runs its balance in date order; the journal lists every entry line with its total.
function testLedgerAndJournalRows() {
  const st = fixture();
  st.vouchers.reverse();
  const ledger = reports.ledgerReportRows(st, "111");
  assert.deepStrictEqual(ledger.rows.map(r => [r.v.id, r.oppositeAcct, r.balance]),
    [["V3", "131", 18300000], ["V4", "331", 12800000], ["V5", "642", 11800000], ["V6", "131", 12800000]]);
  assert.deepStrictEqual([ledger.opening, ledger.totalDebit, ledger.totalCredit, ledger.closing], [10000000, 9300000, 6500000, 12800000]);
  const journal = reports.journalReportRows(st);
  assert.deepStrictEqual(journal.rows.map(r => `${r.v.id}.${r.idx}`), ["V1.0", "V1.1", "V2.0", "V2.1", "V2.2", "V3.0", "V4.0", "V5.0", "V6.0"]);
  assert.strictEqual(journal.total, 33100000); // 5,500,000 + 11,800,000 + 8,300,000 + 5,500,000 + 1,000,000 + 1,000,000
}

// With the debts core loaded, B01 shows each customer's side: KH1 owes 500,000 (131), KH2 prepaid 1,000,000 (312).
function testBalanceSheetByPartner() {
  Object.assign(globalThis, require("../js/core/accounting-recalc.js"), require("../js/core/debts-core.js"));
  const b01 = tax.buildBalanceSheet(fixture(), TO);
  assert.strictEqual(b01.partnerBased, true);
  assert.deepStrictEqual(["131", "312"].map(c => line(b01, c)), [500000, 1000000]);
  assert.deepStrictEqual([b01.totalAssets, b01.totalSources, b01.balanced], [15800000, 15800000, true]);
}

// Payroll without insurance: a non-resident pays 20% flat; a resident under the personal deduction pays nothing.
function payrollFixture() {
  return {
    employees: [{ id: "NV1", name: "An", resident: false, insSalary: 0 }, { id: "NV2", name: "Bình", dept: "sales", insSalary: 0 }],
    payrolls: []
  };
}
function testPayrollLineAndQuarter() {
  const st = payrollFixture();
  const l1 = payroll.computePayrollLine(st, { employeeId: "NV1", gross: 10000000, allowancesTaxFree: 0 }, "2026-01-31", "2026-01");
  const l2 = payroll.computePayrollLine(st, { employeeId: "NV2", gross: 5000000, allowancesTaxFree: 0 }, "2026-01-31", "2026-01");
  assert.deepStrictEqual([l1.name, l1.dept, l1.pit, l1.net], ["An", "admin", 2000000, 8000000]);
  assert.deepStrictEqual([l2.name, l2.dept, l2.pit, l2.net], ["Bình", "sales", 0, 5000000]);
  st.payrolls.push({ id: "2026-01", period: "2026-01", payDate: "2026-01-31", lines: [l1, l2] });
  st.payrolls.push({ id: "2026-04", period: "2026-04", payDate: "2026-04-30", lines: [l1] }); // paid in Q2: not in the Q1 summary
  const values = payroll.payrollQuarterSummaryAoa(st, 2026, 1).slice(1).map(r => r[1]);
  assert.deepStrictEqual(values, [2, 1, 1, 15000000, 5000000, 10000000, 10000000, 2000000, 0, 2000000]);
}

const tests = [
  testRunsWithoutBrowserGlobals, testVatDeclaration, testIncomeStatement, testBalanceSheetAccountLevel, testCashFlowStatement,
  testTrialBalance, testLedgerAndJournalRows, testBalanceSheetByPartner, testPayrollLineAndQuarter
];
tests.forEach(t => { t(); console.log("ok -", t.name); });
console.log(`tax/reports/payroll core tests passed (${tests.length})`);
