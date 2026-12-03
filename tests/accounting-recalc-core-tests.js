// The accounting core runs in plain node: no window, no document, no global `state`.
const assert = require("assert");

// Same load order as index.html: the core resolves these by name when it runs.
Object.assign(globalThis, require("../js/core/chart-of-accounts.js"), require("../js/core/tax-rules.js"));
Object.assign(globalThis, require("../js/core/accounting-engine.js"));
const { recalculateAccountingState, computeAccountBalance } = require("../js/core/accounting-recalc.js");

function fixture() {
  return {
    accountingStandard: "TT200",
    products: [{ id: "P1", name: "Bóng đèn", initialStock: 10, initialCost: 100 }],
    partners: [{ id: "NCC1", name: "Nhà cung cấp 1", type: "supplier" }, { id: "KH1", name: "Khách 1", type: "customer" }],
    partnerOpeningBalances: {},
    initialBalances: { "331": { type: "credit", balance: 0 } },
    vouchers: [
      { id: "PT1", type: "receipt", date: "2026-01-15", partnerId: "KH1", entries: [{ debit: "111", credit: "131", amount: 600 }] },
      { id: "BH1", type: "sales", date: "2026-01-10", partnerId: "KH1", paymentMethod: "131", taxRate: 10,
        items: [{ productId: "P1", qty: 5, price: 200, amount: 1000 }] },
      { id: "NK1", type: "purchase", date: "2026-01-05", partnerId: "NCC1", paymentMethod: "331", taxRate: 10,
        items: [{ productId: "P1", qty: 10, price: 120, amount: 1200 }] }
    ]
  };
}

const lines = v => v.entries.map(e => `${e.debit}/${e.credit} ${e.amount}`);

function testRunsWithoutBrowserGlobals() {
  assert.strictEqual(typeof window, "undefined");
  assert.strictEqual(typeof document, "undefined");
  assert.strictEqual(typeof state, "undefined");
  assert.strictEqual(recalculateAccountingState(fixture()), undefined);
}

function testStockAndCost() {
  const st = fixture();
  recalculateAccountingState(st);
  const p = st.products[0];
  // 10 @ 100 opening + 10 @ 120 bought = 20 @ 110; 5 sold at 110.
  assert.strictEqual(p.stock, 15);
  assert.strictEqual(p.avgCost, 110);
  assert.strictEqual(p.totalValue, 1650);
}

function testJournalEntriesAndOrder() {
  const st = fixture();
  recalculateAccountingState(st);
  assert.deepStrictEqual(st.vouchers.map(v => v.id), ["NK1", "BH1", "PT1"], "vouchers sorted by date");
  const [nk, bh] = st.vouchers;
  assert.deepStrictEqual(lines(nk), ["156/331 1200", "1331/331 120"]);
  assert.strictEqual(nk.totalAmount, 1320);
  assert.deepStrictEqual(lines(bh), ["131/511 1000", "131/3331 100", "632/156 550"]);
  assert.strictEqual(bh.totalAmount, 1100);
  assert.strictEqual(bh.items[0].cogsUnit, 110);
}

function testRemainingDebtFifo() {
  const st = fixture();
  recalculateAccountingState(st);
  const byId = Object.fromEntries(st.vouchers.map(v => [v.id, v]));
  assert.strictEqual(byId.BH1.remainingDebt, 500, "1100 invoiced, 600 received");
  assert.strictEqual(byId.NK1.remainingDebt, 1320, "nothing paid to the supplier");
}

function testAccountBalance() {
  const st = fixture();
  recalculateAccountingState(st);
  assert.strictEqual(computeAccountBalance(st, "131"), 500);
  assert.strictEqual(computeAccountBalance(st, "331"), 1320);
  assert.strictEqual(computeAccountBalance(st, "131", "2026-01-12"), 1100);
}

function testRecalcIsStable() {
  const st = fixture();
  recalculateAccountingState(st);
  const once = JSON.stringify(st);
  recalculateAccountingState(st);
  assert.strictEqual(JSON.stringify(st), once);
}

const tests = [testRunsWithoutBrowserGlobals, testStockAndCost, testJournalEntriesAndOrder, testRemainingDebtFifo, testAccountBalance, testRecalcIsStable];
for (const t of tests) {
  t();
  console.log(`ok - ${t.name}`);
}
console.log(`accounting recalc core tests passed (${tests.length})`);
