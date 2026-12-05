'use strict';

// "Mất vật tư": dòng hàng trên chứng từ trỏ tới mã không còn trong danh mục (mã đã xóa, hoặc khác hoa/thường).
// Dòng phải tìm được sản phẩm theo mã không phân biệt hoa/thường (khung phiếu, tồn kho, Bàn làm việc), gộp mã không
// được xóa sản phẩm vừa giữ lại, và công cụ sửa khôi phục mã đã xóa còn trên chứng từ. Plain node + assert trong vm.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildVoucherDetailModel } = require('../js/modules/voucher-detail-pane.js');
const { dedupeProductCatalogOnState, cleanGarbageProducts, findMissingProductRefs } = require('../js/core/product-case-dedupe.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const clone = v => JSON.parse(JSON.stringify(v));

function load(files, state, extra = {}) {
  const store = new Map();
  const ctx = {
    console, Date, JSON, Number, Math, Array, Object, String, Set, Map, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    state, DEFAULT_DATA: { products: [], initialBalances: {} },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById() { return null; }, addEventListener() {}, querySelectorAll() { return []; } },
    saveState() {}, refreshUI() {}, safeParseFloat: v => Number(v) || 0,
    formatVND: v => `${Math.round(v)}đ`, formatDateDisplay: String, escapeHtmlAttr: String, escapeHtmlText: String,
    currentUser: { role: 'admin', username: 'kt' }, toasts: [], confirms: [], logs: [],
    ...extra
  };
  ctx.showToast = (msg, type) => ctx.toasts.push([type, msg]);
  ctx.showConfirmModal = async opts => { ctx.confirms.push(opts); return true; };
  ctx.logUserAction = (a, d) => ctx.logs.push([a, d]);
  ctx.saveStateAndSyncVoucher = async () => true;
  ctx.window = ctx;
  vm.createContext(ctx);
  files.forEach(file => vm.runInContext(read(file), ctx, { filename: file }));
  return ctx;
}

const BOOKS = ['data.js', 'js/core/chart-of-accounts.js', 'js/core/tax-rules.js', 'js/core/accounting-engine.js', 'js/core/accounting-recalc.js', 'js/accounting.js'];
const sale = (id, lines, date = '2026-03-01') => ({ id, type: 'sales', date, partnerId: 'KH1', paymentMethod: '131', isManual: true,
  items: lines.map(([productId, qty, price]) => ({ productId, qty, price, amount: qty * price, vatRate: 0 })) });
const purchase = (id, lines, date = '2026-02-01') => ({ ...sale(id, lines, date), type: 'purchase', partnerId: 'NCC1', paymentMethod: '331' });
const books = (products, vouchers, extra) => ({
  accountingStandard: 'TT200', products, vouchers, initialBalances: {}, partnerOpeningBalances: {},
  partners: [{ id: 'KH1', name: 'Khách' }, { id: 'NCC1', name: 'NCC' }], ...extra
});

let n = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('khung phiếu: mã trên dòng khác hoa/thường với danh mục vẫn là hàng trong danh mục', () => {
  const engine = load(['js/core/chart-of-accounts.js', 'js/core/accounting-engine.js'], {});
  const productOf = engine.createProductResolver([{ id: 'OND25BM', name: 'Ống nối D25 BM', unit: 'Cái' }]);
  const m = buildVoucherDetailModel({ id: 'BH1', type: 'sales', items: [{ productId: 'ONd25BM', qty: 1, price: 1000 }] }, { productOf });
  assert.deepStrictEqual([m.lines[0].name, m.lines[0].unit, m.lines[0].inCatalog], ['Ống nối D25 BM', 'Cái', true]);
});

test('tồn kho và giá vốn: dòng bán ghi mã khác hoa/thường vẫn trừ kho và ghi 632/156', () => {
  const c = load(BOOKS, books([{ id: 'OND25BM', name: 'Ống nối', initialStock: 10, initialCost: 1000 }],
    [sale('BH1', [['ONd25BM', 3, 2000]])]));
  c.recalculateAccounting(false);
  assert.strictEqual(c.state.products[0].stock, 7);
  const cogs = c.state.vouchers[0].entries.filter(e => e.debit === '632' && e.credit === '156');
  assert.deepStrictEqual(Array.from(cogs, e => e.amount), [3000]);
});

test('tồn kho: danh mục có hai mã chỉ khác hoa/thường thì mỗi dòng về đúng mã của nó', () => {
  const c = load(BOOKS, books([{ id: 'abc', initialStock: 10, initialCost: 1 }, { id: 'ABC', initialStock: 10, initialCost: 1 }],
    [sale('BH1', [['abc', 1, 5], ['ABC', 4, 5]])]));
  c.recalculateAccounting(false);
  assert.deepStrictEqual(c.state.products.map(p => [p.id, p.stock]), [['abc', 9], ['ABC', 6]]);
});

test('Bàn làm việc: dòng ghi mã khác hoa/thường không bị đếm là "không có trong danh mục"', () => {
  const c = load([...BOOKS, 'js/core/reports-core.js', 'js/modules/reports.js', 'js/core/tax-reports-core.js', 'js/modules/tax-reports.js', 'js/modules/dashboard.js'],
    books([{ id: 'OND25BM', initialStock: 10, initialCost: 1000 }], [sale('BH1', [['ONd25BM', 1, 2000], ['XOA', 1, 2000]])]));
  c.recalculateAccounting(false);
  const orphan = c.computeDashboardHealth(c.state, '2026-12-31').find(i => i.key === 'orphan-product-lines');
  assert.strictEqual(orphan && orphan.count, 1, 'chỉ mã XOA không có trong danh mục');
});

test('gộp mã: không bao giờ ghi dấu xóa cho mã vẫn còn trong danh mục; mã cũ đổi tên thì có dấu xóa', () => {
  const st = {
    products: [{ id: 'OLBMd34', name: 'Ống lạnh', stock: 5 }, { id: 'OLBMD34', name: 'Ống lạnh', stock: 0 }],
    vouchers: [{ id: 'BH1', items: [{ productId: 'OLBMd34' }] }],
    deletedCloudKeys: []
  };
  dedupeProductCatalogOnState(st);
  assert.deepStrictEqual(st.products.map(p => p.id), ['OLBMD34']);
  assert.ok(!st.deletedCloudKeys.includes('p_OLBMD34'), 'dấu xóa trùng mã còn lại làm đồng bộ xóa luôn sản phẩm đã gộp');
  assert.ok(st.deletedCloudKeys.includes('p_OLBMd34'), 'dòng cloud của mã cũ phải có dấu xóa, không thì nó quay lại');
  assert.strictEqual(st.vouchers[0].items[0].productId, 'OLBMD34');
});

test('gộp mã: đổi tên một mã đơn lẻ sang chữ hoa cũng ghi dấu xóa cho mã cũ', () => {
  const st = { products: [{ id: 'abc', name: 'A' }], vouchers: [], deletedCloudKeys: [] };
  dedupeProductCatalogOnState(st);
  assert.deepStrictEqual(st.products.map(p => p.id), ['ABC']);
  assert.deepStrictEqual(st.deletedCloudKeys, ['p_abc']);
});

test('gộp mã: dòng hàng ghi mã khác hoa/thường với mã đã chuẩn được sửa về đúng mã', () => {
  const st = {
    products: [{ id: 'OND25BM', name: 'Ống nối' }],
    vouchers: [{ id: 'BH1', items: [{ productId: 'ONd25BM' }, { productId: 'SP_GENERIC' }] }],
    deletedCloudKeys: ['p_ONd25BM']
  };
  const r = dedupeProductCatalogOnState(st);
  assert.deepStrictEqual(st.vouchers[0].items.map(i => i.productId), ['OND25BM', 'SP_GENERIC']);
  assert.strictEqual(r.voucherItemUpdates, 1);
  assert.ok(r.changed);
  assert.ok(st.vouchers[0]._updatedAt > 0, 'chứng từ sửa phải được đóng dấu để đồng bộ');
});

test('dọn mã rác: không xóa mã còn trên chứng từ dù dòng ghi khác hoa/thường', () => {
  const st = { products: [{ id: 'd', stock: 0 }, { id: 'v', stock: 0 }], vouchers: [{ id: 'BH1', items: [{ productId: 'D' }] }] };
  cleanGarbageProducts(st);
  assert.deepStrictEqual(st.products.map(p => p.id), ['d']);
});

test('quét mã thiếu: phân loại khác hoa/thường, đã xóa (có bản cũ hoặc không), chưa từng có', () => {
  const st = {
    products: [{ id: 'OND25BM', name: 'Ống nối' }],
    vouchers: [
      sale('BH1', [['CUI27', 2, 5000], ['CUI27', 1, 5000], ['ONd25BM', 1, 1000]]),
      sale('BH2', [['XOA', 1, 1000]]),
      { id: 'DH1', type: 'purchase_order', items: [{ productId: 'SP_GENERIC', qty: 1, price: 1 }, { productId: '', qty: 1 }] }
    ],
    deletedCloudKeys: ['p_CUI27', 'p_XOA', 'v_OLD']
  };
  const before = clone(st);
  const refs = findMissingProductRefs(st, [[{ id: 'CUI27', name: 'Cùi inox 27', unit: 'Cái' }]]);
  assert.deepStrictEqual(refs.map(r => [r.id, r.refs, r.source, r.candidate && r.candidate.id, r.candidate && r.candidate.name]), [
    ['CUI27', 2, 'tombstoned', 'CUI27', 'Cùi inox 27'],
    ['ONd25BM', 1, 'case', 'OND25BM', 'Ống nối'],
    ['SP_GENERIC', 1, 'never', null, null],
    ['XOA', 1, 'tombstoned', null, null]
  ]);
  assert.deepStrictEqual(st, before, 'quét chỉ đọc');
});

function repairBooks() {
  return books([{ id: 'OND25BM', name: 'Ống nối', unit: 'Cái', initialStock: 10, initialCost: 1000 }], [
    purchase('NK1', [['ZERO', 1, 3000]]),
    sale('BH1', [['CUI27', 2, 5000], ['ZERO', 1, 4000]]),
    sale('BH2', [['ONd25BM', 1, 2000]]),
    sale('BH3', [['XOA', 1, 1000]]),
    { id: 'DH1', type: 'purchase_order', date: '2026-03-02', partnerId: 'NCC1', items: [{ productId: 'SP_GENERIC', qty: 1, price: 1, amount: 1 }] }
  ], {
    deletedIds: ['CUI27', 'ZERO', 'XOA', 'OLD'],
    deletedCloudKeys: ['p_CUI27', 'p_ZERO', 'p_XOA', 'v_OLD'],
    _deletedCloudKeyTs: { p_CUI27: 1, p_ZERO: 1, p_XOA: 1, v_OLD: 1 }
  });
}
const REPAIR_FILES = [...BOOKS, 'js/core/product-case-dedupe.js', 'js/core/sync-core.js', 'js/cloud-sync.js', 'js/modules/book-fixes.js'];

test('sửa mã thiếu: khôi phục mã đã xóa, bỏ dấu xóa, sửa mã khác hoa/thường, tính lại kho; mã chưa từng có giữ nguyên', async () => {
  const c = load(REPAIR_FILES, repairBooks());
  c.recalculateAccounting(false);
  const source = [{ id: 'CUI27', name: 'Cùi inox 27', unit: 'Cái', initialStock: 5, initialCost: 2000, nature: 'Vật tư hàng hóa' }];
  const result = await c.applyMissingProductRepair([source]);
  assert.deepStrictEqual(Array.from(result.restored).sort(), ['CUI27', 'XOA', 'ZERO']);
  assert.strictEqual(result.relinked, 1);

  const byId = id => c.state.products.find(p => p.id === id);
  assert.deepStrictEqual([byId('CUI27').name, byId('CUI27').unit, byId('CUI27').stock, byId('CUI27').inactive], ['Cùi inox 27', 'Cái', 3, false]);
  assert.deepStrictEqual([byId('XOA').name, byId('XOA').stock, byId('XOA').inactive], ['XOA', -1, false]);
  assert.deepStrictEqual([byId('ZERO').stock, byId('ZERO').inactive], [0, true], 'hết tồn thì để Ngừng theo dõi');
  assert.ok(['CUI27', 'XOA', 'ZERO'].every(id => byId(id)._updatedAt > 1), 'bản khôi phục phải mới hơn dấu xóa để đồng bộ giữ lại');

  assert.deepStrictEqual(Array.from(c.state.deletedCloudKeys), ['v_OLD']);
  assert.deepStrictEqual(Array.from(c.state.deletedIds), ['OLD']);
  assert.deepStrictEqual(Object.keys(c.state._deletedCloudKeyTs), ['v_OLD']);

  assert.strictEqual(c.state.vouchers.find(v => v.id === 'BH2').items[0].productId, 'OND25BM');
  const bh1 = c.state.vouchers.find(v => v.id === 'BH1');
  assert.ok(bh1.entries.some(e => e.debit === '632' && e.credit === '156'), 'dòng bán của mã khôi phục có giá vốn');

  const left = c.ProductCaseDedupe.findMissingProductRefs(c.state, []);
  assert.deepStrictEqual(left.map(r => [r.id, r.source]), [['SP_GENERIC', 'never']]);
});

test('sửa mã thiếu: chạy lại lần hai không đổi gì', async () => {
  const c = load(REPAIR_FILES, repairBooks());
  c.recalculateAccounting(false);
  await c.applyMissingProductRepair([]);
  const after = JSON.stringify(c.state.products) + JSON.stringify(c.state.vouchers) + JSON.stringify(c.state.deletedCloudKeys);
  const again = await c.applyMissingProductRepair([]);
  assert.deepStrictEqual([again.restored.length, again.relinked], [0, 0]);
  assert.strictEqual(JSON.stringify(c.state.products) + JSON.stringify(c.state.vouchers) + JSON.stringify(c.state.deletedCloudKeys), after);
});

test('sửa mã thiếu: tài khoản chỉ xem không sửa được', async () => {
  const c = load(REPAIR_FILES, repairBooks(), { currentUser: { role: 'viewer', username: 'xem' } });
  const before = JSON.stringify(c.state);
  const result = await c.applyMissingProductRepair([]);
  assert.deepStrictEqual([result.restored.length, result.relinked], [0, 0]);
  assert.strictEqual(JSON.stringify(c.state), before);
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      n++;
      console.log(`ok - ${t.name}`);
    } catch (err) {
      failed++;
      console.log(`not ok - ${t.name}\n  ${String(err && err.message).split('\n')[0]}`);
    }
  }
  if (failed) {
    console.error(`orphaned-product-refs-tests.js: ${failed} of ${tests.length} tests failed`);
    process.exit(1);
  }
  console.log(`orphaned-product-refs-tests.js: ${n} tests passed`);
})();
