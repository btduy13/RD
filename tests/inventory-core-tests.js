// The inventory core runs in plain node: no window, no document, no global `state`.
const assert = require("assert");

// Same load order as index.html: utils.js provides naturalCompare and accounting-engine.js createProductResolver,
// resolved by name when the ledger is built.
const naturalCollator = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });
globalThis.naturalCompare = (a, b) => naturalCollator.compare(String(a ?? ""), String(b ?? ""));
globalThis.createProductResolver = require("../js/core/accounting-engine.js").createProductResolver;
const {
  getInventoryVoucherProductMovement, generateUniqueInventoryVoucherIdIn, getInventoryOpeningDateLabel,
  buildStockLedger, sumProductOpeningValue, computeStockAdjustment
} = require("../js/core/inventory-core.js");

function fixture() {
  const it = (productId, qty, extra) => ({ productId, qty, ...extra });
  return {
    products: [
      { id: "P1", name: "Bóng đèn", initialStock: 10, initialCost: 100 },
      { id: "P2", name: "Dây điện", initialStock: 4, initialCost: 50 },
      { id: "P3", name: "Không tồn đầu" }
    ],
    vouchers: [
      { id: "TL1", type: "purchase_return", date: "2026-01-14", items: [it("P1", 3, { price: 120, cogsUnit: 120 })] },
      { id: "DK2", type: "inventory_adjust", date: "2026-01-13", items: [it("P1", 1, { adjustDir: "out", cogsUnit: 110 })] },
      { id: "DK1", type: "inventory_adjust", date: "2026-01-12", items: [it("P1", 2, { adjustDir: "in", price: 110 })] },
      { id: "BH10", type: "sales", date: "2026-01-10", items: [it("P1", 3, { price: 200, cogsUnit: 110 })] },
      { id: "BH2", type: "sales", date: "2026-01-10", items: [it("P1", 2, { price: 200, cogsUnit: 110 })] },
      { id: "NK2", type: "purchase", date: "2026-01-06", items: [it("P2", 7, { price: 60 })] },
      { id: "NK1", type: "purchase", date: "2026-01-05", items: [it("P1", 4, { price: 120 }), it("P1", 6, { price: 120 })] },
      { id: "PT1", type: "receipt", date: "2026-01-07", items: [it("P1", 99, { price: 1 })] }
    ]
  };
}

function testRunsWithoutBrowserGlobals() {
  assert.strictEqual(typeof window, "undefined");
  assert.strictEqual(typeof document, "undefined");
  assert.strictEqual(typeof state, "undefined");
  assert.strictEqual(getInventoryOpeningDateLabel(), "01/01/2026");
}

function testMovementDirectionAndCost() {
  const st = fixture();
  const byId = Object.fromEntries(st.vouchers.map(v => [v.id, v]));
  const nk = getInventoryVoucherProductMovement(byId.NK1, "P1");
  assert.deepStrictEqual([nk.inQty, nk.outQty, nk.netQty, nk.unitCost], [10, 0, 10, 120], "both NK1 lines count");
  const tl = getInventoryVoucherProductMovement(byId.TL1, "P1");
  assert.deepStrictEqual([tl.inQty, tl.outQty, tl.netQty], [0, 3, -3], "purchase return leaves stock");
  assert.strictEqual(getInventoryVoucherProductMovement(byId.BH2, "P1").unitCost, 110, "outbound uses the recorded COGS, not the sale price");
  assert.strictEqual(getInventoryVoucherProductMovement(byId.DK1, "P1").unitCost, 110, "adjust-in uses the price");
  assert.strictEqual(getInventoryVoucherProductMovement(byId.NK1, "P2"), null, "other product");
  assert.strictEqual(getInventoryVoucherProductMovement({ type: "purchase" }, "P1"), null, "no items");
}

function testStockLedger() {
  const st = fixture();
  const led = buildStockLedger(st, "P1", "", "");
  assert.deepStrictEqual([led.initStock, led.initCost], [10, 100]);
  // BH2 sorts before BH10 (natural order) on the same date; P2 and the receipt voucher never appear.
  assert.deepStrictEqual(led.rows.map(r => r.voucher.id), ["NK1", "BH2", "BH10", "DK1", "DK2", "TL1"]);
  // 10 +10 -2 -3 +2 -1 -3
  assert.deepStrictEqual(led.rows.map(r => r.runningStock), [20, 18, 15, 17, 16, 13]);
  assert.deepStrictEqual(led.rows.map(r => r.direction), ["in", "out", "out", "in", "out", "out"]);
  assert.strictEqual(led.totalImport, 12);
  assert.strictEqual(led.totalExport, 9);
  assert.strictEqual(led.closingStock, 13);
  assert.strictEqual(led.closingStock, led.initStock + led.totalImport - led.totalExport);
  assert.strictEqual(led.rows[0].item.price, 120);
  assert.strictEqual(led.rows[1].item.cogsUnit, 110);
}

function testStockLedgerDateRange() {
  const st = fixture();
  const led = buildStockLedger(st, "P1", "2026-01-10", "2026-01-13");
  assert.deepStrictEqual(led.rows.map(r => r.voucher.id), ["BH2", "BH10", "DK1", "DK2"]);
  // The running balance of a filtered ledger starts from the opening stock (existing behaviour).
  assert.deepStrictEqual(led.rows.map(r => r.runningStock), [8, 5, 7, 6]);
  assert.strictEqual(buildStockLedger(st, "NOPE", "", ""), null);
  assert.deepStrictEqual(buildStockLedger(st, "P3", "", "").rows, []);
}

function testOpeningValue() {
  // 10 x 100 + 4 x 50; a product without opening data adds nothing.
  assert.strictEqual(sumProductOpeningValue(fixture()), 1200);
}

function testStockAdjustment() {
  const down = computeStockAdjustment({ stock: 15, avgCost: 110 }, 12);
  assert.deepStrictEqual(down, { currentStock: 15, targetQty: 12, delta: -3, avgCost: 110, absQty: 3, amount: 330, adjustDir: "out" });
  const up = computeStockAdjustment({ stock: 2, avgCost: 0, initialCost: 80 }, 5);
  assert.deepStrictEqual([up.delta, up.avgCost, up.amount, up.adjustDir], [3, 80, 240, "in"], "falls back to the opening cost");
  const same = computeStockAdjustment({ stock: 0.1 + 0.2, avgCost: 10 }, 0.3);
  assert.strictEqual(same.delta, 0, "float noise is rounded to 3 decimals");
}

function testUniqueVoucherId() {
  const st = { vouchers: [{ id: "DK1000" }, { id: "dk1000-1" }, null] };
  assert.strictEqual(generateUniqueInventoryVoucherIdIn(st, "DK", 1000), "DK1000-2");
  assert.strictEqual(generateUniqueInventoryVoucherIdIn(st, "DK", 2000), "DK2000");
  assert.strictEqual(generateUniqueInventoryVoucherIdIn({}, "DK", 5), "DK5");
}

const tests = [testRunsWithoutBrowserGlobals, testMovementDirectionAndCost, testStockLedger, testStockLedgerDateRange, testOpeningValue, testStockAdjustment, testUniqueVoucherId];
for (const t of tests) {
  t();
  console.log(`ok - ${t.name}`);
}
console.log(`inventory core tests passed (${tests.length})`);
