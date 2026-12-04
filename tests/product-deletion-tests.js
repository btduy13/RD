'use strict';

// Xóa vật tư còn trên chứng từ làm dòng hàng thành "ngoài danh mục" (mất tên, mất giá vốn, mất tồn).
// Xóa đơn lẻ và xóa hàng loạt phải chặn khi còn dòng hàng tham chiếu (kể cả mã ghi khác hoa/thường), và đề nghị
// chuyển sang "Ngừng theo dõi" thay vì xóa. Plain node + assert trong vm, theo mẫu partner-deletion-tests.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadInventory({ vouchers = [], selected = [], answers = [] } = {}) {
  const calls = { confirms: [], save: 0, sync: 0, recalc: 0, deleted: [], toasts: [] };
  const checkboxes = selected.map(value => ({ value, checked: true }));
  const sandbox = {
    console, Date, JSON, Number, Math, Array, Object, String, Set, Map, Promise, setTimeout,
    state: {
      products: [
        { id: 'CUI27', name: 'Cùi inox 27', unit: 'Cái', stock: 3 },
        { id: 'FREE', name: 'Chưa dùng', unit: 'Cái', stock: 0 }
      ],
      vouchers: JSON.parse(JSON.stringify(vouchers)),
      deletedIds: ['PREVIOUS'],
      deletedCloudKeys: ['p_PREVIOUS']
    },
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll(s) { return s === '.product-checkbox' ? checkboxes : []; } },
    showToast(...args) { calls.toasts.push(args); },
    async showConfirmModal(opts) { calls.confirms.push(opts); return answers.length ? answers.shift() : true; },
    saveState() { calls.save++; return true; },
    async saveStateAndSyncVoucher() { calls.sync++; return true; },
    recalculateAccounting() { calls.recalc++; },
    trackDeletedIds(ids, type) {
      calls.deleted.push({ ids: Array.from(ids), type });
      sandbox.state.deletedIds.push(...ids);
      sandbox.state.deletedCloudKeys.push(...ids.map(id => `p_${id}`));
    },
    resetBatchSelectionUI() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  ['js/core/chart-of-accounts.js', 'js/core/accounting-engine.js', 'js/modules/inventory.js'].forEach(file =>
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), sandbox, { filename: file }));
  sandbox.renderInventoryTable = () => {};
  return { sandbox, calls };
}

const sale = (id, productId, type = 'sales') => ({ id, type, date: '2026-07-01', items: [{ productId, qty: 1, price: 100, amount: 100 }] });
const ids = s => s.state.products.map(p => p.id);

async function expectBlocked(options, batch, label) {
  const { sandbox, calls } = loadInventory({ ...options, answers: [false] });
  const before = JSON.stringify(sandbox.state);
  if (batch) await sandbox.batchDeleteProducts();
  else await sandbox.deleteProduct('CUI27');
  assert.strictEqual(JSON.stringify(sandbox.state), before, `${label}: không đổi gì khi người dùng không chọn ngừng theo dõi`);
  assert.deepStrictEqual(calls.deleted, [], `${label}: không ghi dấu xóa`);
  assert.strictEqual(calls.save + calls.sync, 0, `${label}: không lưu`);
  assert.strictEqual(calls.confirms.length, 1, `${label}: hỏi một lần, đề nghị ngừng theo dõi`);
  assert.match(calls.confirms[0].message, /CUI27/, `${label}: nêu mã còn trên chứng từ`);
  assert.match(calls.confirms[0].confirmText, /Ngừng theo dõi/, `${label}: nút đề nghị là Ngừng theo dõi`);
}

async function run() {
  await expectBlocked({ vouchers: [sale('BH1', 'CUI27')] }, false, 'xóa đơn lẻ mã còn trên hóa đơn bán');
  await expectBlocked({ vouchers: [sale('BG1', 'CUI27', 'sales_quotation')] }, false, 'xóa đơn lẻ mã còn trên báo giá');
  await expectBlocked({ vouchers: [sale('BH1', 'cui27')] }, false, 'dòng hàng ghi mã khác hoa/thường');
  await expectBlocked({ vouchers: [sale('BH1', 'CUI27')], selected: ['FREE', 'CUI27'] }, true, 'xóa hàng loạt có mã còn trên chứng từ');

  for (const batch of [false, true]) {
    const label = batch ? 'hàng loạt' : 'đơn lẻ';
    const { sandbox, calls } = loadInventory({ vouchers: [sale('BH1', 'CUI27')], selected: ['FREE', 'CUI27'], answers: [true] });
    if (batch) await sandbox.batchDeleteProducts();
    else await sandbox.deleteProduct('CUI27');
    assert.deepStrictEqual(ids(sandbox), ['CUI27', 'FREE'], `${label}: đồng ý ngừng theo dõi thì không xóa mã nào`);
    assert.strictEqual(sandbox.state.products[0].inactive, true, `${label}: mã còn trên chứng từ chuyển Ngừng theo dõi`);
    assert.ok(sandbox.state.products[0]._updatedAt > 0, `${label}: đóng dấu để đồng bộ`);
    assert.ok(!sandbox.state.products[1].inactive, `${label}: mã không chặn không bị đổi`);
    assert.deepStrictEqual(calls.deleted, [], `${label}: không ghi dấu xóa`);
    assert.ok(calls.save + calls.sync > 0, `${label}: lưu thay đổi`);
  }

  for (const batch of [false, true]) {
    const label = batch ? 'hàng loạt' : 'đơn lẻ';
    const { sandbox, calls } = loadInventory({ vouchers: [sale('BH1', 'CUI27')], selected: ['FREE'] });
    if (batch) await sandbox.batchDeleteProducts();
    else await sandbox.deleteProduct('FREE');
    assert.deepStrictEqual(ids(sandbox), ['CUI27'], `${label}: mã không còn trên chứng từ vẫn xóa được`);
    assert.deepStrictEqual(calls.deleted, [{ ids: ['FREE'], type: 'product' }], `${label}: dấu xóa đúng mã`);
    assert.strictEqual(calls.confirms.length, 1, `${label}: hỏi xác nhận xóa`);
  }

  console.log('product-deletion-tests.js: all tests passed');
}

run().catch(err => { console.error(err); process.exit(1); });
