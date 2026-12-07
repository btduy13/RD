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

test('sửa mã thiếu: khôi phục mã đã xóa có trong file sao lưu, bỏ dấu xóa, sửa mã khác hoa/thường, tính lại kho; mã không có bản ghi và mã chưa từng có giữ nguyên', async () => {
  const c = load(REPAIR_FILES, repairBooks());
  c.recalculateAccounting(false);
  const source = [
    { id: 'CUI27', name: 'Cùi inox 27', unit: 'Cái', initialStock: 5, initialCost: 2000, nature: 'Vật tư hàng hóa' },
    { id: 'ZERO', name: 'Hết tồn', unit: 'Cái', initialStock: 0, initialCost: 0, nature: 'Vật tư hàng hóa' }
  ];
  const result = await c.applyMissingProductRepair([source]);
  assert.deepStrictEqual(Array.from(result.restored).sort(), ['CUI27', 'ZERO']);
  assert.strictEqual(result.relinked, 1);

  const byId = id => c.state.products.find(p => p.id === id);
  assert.deepStrictEqual([byId('CUI27').name, byId('CUI27').unit, byId('CUI27').stock, byId('CUI27').inactive], ['Cùi inox 27', 'Cái', 3, false]);
  assert.strictEqual(byId('XOA'), undefined, 'không có bản ghi thì không khôi phục với tên = mã');
  assert.deepStrictEqual([byId('ZERO').stock, byId('ZERO').inactive], [0, true], 'hết tồn thì để Ngừng theo dõi');
  assert.ok(['CUI27', 'ZERO'].every(id => byId(id)._updatedAt > 1), 'bản khôi phục phải mới hơn dấu xóa để đồng bộ giữ lại');

  assert.deepStrictEqual(Array.from(c.state.deletedCloudKeys), ['p_XOA', 'v_OLD']);
  assert.deepStrictEqual(Array.from(c.state.deletedIds), ['XOA', 'OLD']);
  assert.deepStrictEqual(Object.keys(c.state._deletedCloudKeyTs), ['p_XOA', 'v_OLD']);

  assert.strictEqual(c.state.vouchers.find(v => v.id === 'BH2').items[0].productId, 'OND25BM');
  const bh1 = c.state.vouchers.find(v => v.id === 'BH1');
  assert.ok(bh1.entries.some(e => e.debit === '632' && e.credit === '156'), 'dòng bán của mã khôi phục có giá vốn');

  // (e) sau khi sửa một phần, mã còn lại vẫn được liệt kê để chọn file khác sau.
  const left = c.computeMissingProductRefs([]);
  assert.deepStrictEqual(Array.from(left, r => [r.id, r.source]), [['SP_GENERIC', 'never'], ['XOA', 'tombstoned']]);
});

test('sửa mã thiếu: bản khôi phục kèm bản cập nhật được chọn sẵn, không cần chọn file; file có sổ mới hơn vẫn thắng', async () => {
  const bundled = { name: 'Bản khôi phục kèm bản cập nhật', ts: 1000, products: [{ id: 'CUI27', name: 'Cùi cũ', unit: 'Cái', initialStock: 5, initialCost: 2000 }] };
  const c = load(REPAIR_FILES, repairBooks(), { RD_BUNDLED_PRODUCT_RESTORE: bundled });
  c.recalculateAccounting(false);
  const row = c.computeMissingProductRefs().find(r => r.id === 'CUI27');
  assert.strictEqual(row.candidate && row.candidate.name, 'Cùi cũ');
  const newer = { name: 'RD_Backup_moi.json', ts: 2000, products: [{ id: 'CUI27', name: 'Cùi mới', unit: 'Cái', initialStock: 5, initialCost: 2000 }] };
  assert.strictEqual(c.computeMissingProductRefs([bundled, newer]).find(r => r.id === 'CUI27').candidate.name, 'Cùi mới');
  const result = await c.applyMissingProductRepair(undefined, { only: 'CUI27' });
  assert.deepStrictEqual(Array.from(result.restored), ['CUI27']);
  assert.strictEqual(c.state.products.find(p => p.id === 'CUI27').name, 'Cùi cũ');
});

test('bản khôi phục kèm bản cập nhật: 40 mã, có tên, ĐVT và mã không trùng', () => {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(read('js/data/bundled-product-restore.js'), ctx);
  const b = ctx.window.RD_BUNDLED_PRODUCT_RESTORE;
  assert.strictEqual(b.products.length, 40);
  assert.ok(Number(b.ts) > 0);
  assert.ok(b.products.every(p => p.id && p.name && p.unit));
  assert.strictEqual(new Set(b.products.map(p => String(p.id).toLowerCase())).size, 40);
  assert.ok(!b.products.some(p => String(p.id).toLowerCase() === 'aa'), 'mã thử AA không kèm theo');
});

test('sửa mã thiếu: khôi phục từng mã chỉ khôi phục mã đã chọn và sửa dòng ghi mã đó khác hoa/thường; mã khác giữ nguyên', async () => {
  const st = repairBooks();
  st.vouchers.push(sale('BH4', [['cui27', 1, 5000]]));
  const c = load(REPAIR_FILES, st);
  c.recalculateAccounting(false);
  const source = [
    { id: 'CUI27', name: 'Cùi inox 27', unit: 'Cái', initialStock: 5, initialCost: 2000, nature: 'Vật tư hàng hóa' },
    { id: 'ZERO', name: 'Hết tồn', unit: 'Cái', initialStock: 0, initialCost: 0, nature: 'Vật tư hàng hóa' }
  ];
  const result = await c.applyMissingProductRepair([source], { only: 'cui27' });
  assert.deepStrictEqual([Array.from(result.restored), result.relinked], [['CUI27'], 1]);
  assert.match(c.confirms[0].message, /^Khôi phục mã CUI27 "Cùi inox 27", ĐVT Cái, tồn đầu kỳ 5/);
  assert.strictEqual(c.state.vouchers.find(v => v.id === 'BH4').items[0].productId, 'CUI27', 'dòng ghi khác hoa/thường của mã đã chọn được sửa');
  assert.strictEqual(c.state.vouchers.find(v => v.id === 'BH2').items[0].productId, 'ONd25BM', 'dòng khác hoa/thường của mã khác giữ nguyên');
  assert.ok(!c.state.products.some(p => p.id === 'ZERO'), 'mã đã xóa khác không được khôi phục');
  assert.deepStrictEqual(Array.from(c.state.deletedCloudKeys), ['p_ZERO', 'p_XOA', 'v_OLD']);
  assert.strictEqual(c.state.products.find(p => p.id === 'CUI27').stock, 2);

  const again = await c.applyMissingProductRepair([source], { only: 'CUI27' });
  assert.deepStrictEqual([again.restored.length, c.confirms.length], [0, 1], 'mã đã khôi phục thì bấm lại không đổi gì');
  assert.ok(c.toasts.some(([type, msg]) => type === 'warning' && /CUI27 không còn chờ khôi phục/.test(msg)));
});

test('sửa mã thiếu: không chọn file thì chỉ sửa mã khác hoa/thường; mã đã xóa giữ nguyên, vẫn liệt kê; bấm lại không đổi gì', async () => {
  const c = load(REPAIR_FILES, repairBooks());
  c.recalculateAccounting(false);
  const first = await c.applyMissingProductRepair([]);
  assert.deepStrictEqual([first.restored.length, first.relinked], [0, 1]);
  assert.strictEqual(c.state.vouchers.find(v => v.id === 'BH2').items[0].productId, 'OND25BM');
  assert.ok(['CUI27', 'ZERO', 'XOA'].every(id => !c.state.products.some(p => p.id === id)), 'mã đã xóa không được khôi phục khi chưa có file');
  assert.deepStrictEqual(Array.from(c.state.deletedCloudKeys), ['p_CUI27', 'p_ZERO', 'p_XOA', 'v_OLD']);
  assert.ok(!/Khôi phục \d+ mã/.test(c.confirms[0].message) && /sửa 1 dòng/i.test(c.confirms[0].message), c.confirms[0].message);
  assert.deepStrictEqual(Array.from(c.computeMissingProductRefs([]), r => r.id).filter(id => id !== 'SP_GENERIC').sort(), ['CUI27', 'XOA', 'ZERO']);

  const after = JSON.stringify(c.state);
  const again = await c.applyMissingProductRepair([]);
  assert.deepStrictEqual([again.restored.length, again.relinked], [0, 0]);
  assert.strictEqual(c.confirms.length, 1, 'không có việc thì không hỏi xác nhận');
  assert.ok(c.toasts.some(([type, msg]) => type === 'warning' && /chọn file sao lưu/.test(msg)));
  assert.strictEqual(JSON.stringify(c.state), after);
});

// Sổ giống bản thật: OND25BM bị xóa, dòng hàng ghi cả OND25BM và ONd25BM; OLD1 xóa từ lâu, không có trong file nào.
function deletedOndBooks() {
  return books([], [
    purchase('NK1', [['OND25BM', 20, 1000]]),
    sale('BH1', [['OND25BM', 3, 2000], ['ONd25BM', 2, 2000]]),
    sale('BH2', [['OLD1', 1, 500]])
  ], {
    deletedIds: ['OND25BM', 'ONd25BM', 'OLD1'],
    deletedCloudKeys: ['p_OND25BM', 'p_ONd25BM', 'p_OLD1'],
    _deletedCloudKeyTs: { p_OND25BM: 1, p_ONd25BM: 1, p_OLD1: 1 }
  });
}
const backupFile = (name, products, extra = {}) => ({ name, text: async () => JSON.stringify({ ...extra, products }) });
const ond = (id, unit, initialStock) => ({ id, name: 'Ống nóng PP-R 25', unit, nature: 'Vật tư hàng hóa', initialStock, initialCost: 1000 });
function withRoot(c) {
  const root = { innerHTML: '', querySelector: () => null };
  c.document.getElementById = id => (id === 'missing-products-root' ? root : null);
  return root;
}

test('sửa mã thiếu: file có OND25BM thì chỉ khôi phục OND25BM (gộp ONd25BM), tên/ĐVT từ file; OLD1 giữ nguyên', async () => {
  const c = load(REPAIR_FILES, deletedOndBooks());
  c.recalculateAccounting(false);
  const root = withRoot(c);
  c.renderMissingProductsBlock();
  assert.ok(/<button[^>]*disabled[^>]*>Chọn file sao lưu/.test(root.innerHTML), 'chưa có file: nút bị khóa và nhắc chọn file');

  await c.loadMissingProductSource(backupFile('RD_Backup_20261110.json', [ond('OND25BM', 'Mét', 10)], { _lastModified: 1794278059625 }));
  assert.ok(/ĐVT Mét, tồn đầu kỳ 10, lấy từ RD_Backup_20261110\.json \(sổ lưu lúc \d\d\/11\/2026/.test(root.innerHTML), 'thẻ cho thấy ĐVT, tồn đầu kỳ và file nguồn');
  assert.ok(/Khôi phục và sửa tất cả 1 mã<\/button>/.test(root.innerHTML) && !/<button[^>]*disabled/.test(root.innerHTML));
  assert.strictEqual((root.innerHTML.match(/data-key="ond25bm"[^>]*>Khôi phục mã này<\/button>/g) || []).length, 1,
    'một nút khôi phục riêng cho OND25BM, không lặp ở dòng ONd25BM');

  const result = await c.applyMissingProductRepair();
  assert.deepStrictEqual(Array.from(result.restored), ['OND25BM']);
  const p = c.state.products.find(x => x.id === 'OND25BM');
  assert.deepStrictEqual([p.name, p.unit, p.initialStock, p.stock], ['Ống nóng PP-R 25', 'Mét', 10, 25]);
  assert.strictEqual(c.state.products.length, 1, 'OLD1 không được khôi phục với tên = mã');
  assert.ok(c.state.vouchers.find(v => v.id === 'BH1').items.every(i => i.productId === 'OND25BM'), 'dòng ONd25BM được sửa về OND25BM');
  assert.ok(c.state.deletedCloudKeys.includes('p_OLD1') && !c.state.deletedCloudKeys.includes('p_OND25BM'));
  assert.deepStrictEqual(Array.from(c.computeMissingProductRefs(), r => [r.id, r.source]), [['OLD1', 'tombstoned']]);
  assert.ok(/chưa có trong file sao lưu đã chọn/.test(root.innerHTML), 'mã còn lại vẫn hiện trên thẻ');
});

test('sửa mã thiếu: xác nhận đếm mã khác hoa/thường một lần, cộng giá trị tồn đầu kỳ một lần', async () => {
  const c = load(REPAIR_FILES, deletedOndBooks());
  c.recalculateAccounting(false);
  // File cũ có cả hai cách ghi: trước đây đếm 2 mã và cộng giá trị hai lần.
  await c.loadMissingProductSource(backupFile('old.json', [ond('OND25BM', 'Mét', 15), ond('ONd25BM', 'Mét', 15)]));
  await c.applyMissingProductRepair();
  const msg = c.confirms[0].message;
  assert.ok(/^Khôi phục 1 mã đã xóa/.test(msg), msg);
  assert.ok(msg.includes('15000đ') && !msg.includes('30000đ'), msg);
  assert.ok(msg.includes('Giữ nguyên 1 mã đã xóa chưa có trong file'), msg);
  assert.strictEqual(c.state.products.filter(p => p.id.toLowerCase() === 'ond25bm').length, 1);
});

test('sửa mã thiếu: hai file thì bản ghi của sổ mới hơn thắng (theo thời điểm lưu trong file, không theo thứ tự chọn)', async () => {
  const c = load(REPAIR_FILES, deletedOndBooks());
  c.recalculateAccounting(false);
  const root = withRoot(c);
  await c.loadMissingProductSource(backupFile('new.json', [ond('OND25BM', 'Mét', 10)], { _lastModified: 2000 }));
  // File cũ chọn sau, lại có đúng cách ghi ONd25BM: vẫn không được thắng bản mới.
  await c.loadMissingProductSource(backupFile('june.json', [ond('ONd25BM', 'Cái', 5), ond('OND25BM', 'Cái', 6)], { _lastModified: 1000 }));
  assert.strictEqual(vm.runInContext('bfProductSources.length', c), 2);
  assert.ok(Array.from(c.computeMissingProductRefs()).filter(r => r.source === 'tombstoned' && r.id !== 'OLD1').every(r => r.candidate.unit === 'Mét'));
  assert.ok(/lấy từ new\.json/.test(root.innerHTML) && !/lấy từ june\.json/.test(root.innerHTML));
  await c.applyMissingProductRepair();
  const p = c.state.products.find(x => x.id.toLowerCase() === 'ond25bm');
  assert.deepStrictEqual([p.id, p.unit, p.initialStock], ['OND25BM', 'Mét', 10]);

  // File không có thời điểm lưu: file chọn sau được coi là mới hơn.
  const d = load(REPAIR_FILES, deletedOndBooks());
  d.recalculateAccounting(false);
  await d.loadMissingProductSource(backupFile('a.json', [ond('OND25BM', 'Cái', 6)]));
  await d.loadMissingProductSource(backupFile('b.json', [ond('OND25BM', 'Mét', 7)]));
  await d.applyMissingProductRepair();
  assert.strictEqual(d.state.products.find(x => x.id === 'OND25BM').unit, 'Mét');

  // Một file có thời điểm lưu, một file không: file không có thời điểm coi như cũ nhất, dù chọn sau.
  const e = load(REPAIR_FILES, deletedOndBooks());
  e.recalculateAccounting(false);
  await e.loadMissingProductSource(backupFile('dated.json', [ond('OND25BM', 'Mét', 10)], { _lastModified: 2000 }));
  await e.loadMissingProductSource(backupFile('undated.json', [ond('OND25BM', 'Cái', 6)]));
  await e.applyMissingProductRepair();
  assert.strictEqual(e.state.products.find(x => x.id === 'OND25BM').unit, 'Mét');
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
