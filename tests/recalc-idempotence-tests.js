'use strict';

// recalculateAccounting chạy lặp phải cho cùng kết quả. Lỗi cũ: bước D ghi p.lastPurchasePrice = giá mua cuối cùng,
// stockOpening lại lấy chính trường đó làm giá đầu kỳ dự phòng, nên lượt sau định giá phiếu xuất trước lần nhập đầu
// bằng giá của tương lai (thực tế: 89 phiếu lệch 6.218.880 ₫ trên TK 156/632).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['data.js', 'js/core/chart-of-accounts.js', 'js/core/tax-rules.js', 'js/core/accounting-engine.js', 'js/core/accounting-recalc.js', 'js/accounting.js'];

function context(products, vouchers) {
  const ctx = {
    console, saveState() {}, refreshUI() {}, safeParseFloat: Number,
    formatVND: v => `${Math.round(v)}đ`, escapeHtmlAttr: s => String(s), escapeHtmlText: s => String(s),
    state: { accountingStandard: 'TT133', products, partners: [{ id: 'KH1', name: 'Khách' }, { id: 'NCC', name: 'NCC' }],
      vouchers, initialBalances: {}, partnerOpeningBalances: {} }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  FILES.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx, { filename: file }));
  return ctx;
}

const item = (productId, qty, price) => ({ productId, qty, price, amount: qty * price, vatRate: 0 });
const snapshot = c => JSON.stringify({
  products: c.state.products.map(p => [p.id, p.stock, p.avgCost, p.totalValue]),
  entries: c.state.vouchers.map(v => [v.id, (v.entries || []).map(e => [e.debit, e.credit, e.amount])])
});
const cogs = (c, id) => {
  const v = c.state.vouchers.find(x => x.id === id);
  return (v.entries || []).filter(e => e.debit === '632' && e.credit === '156').reduce((s, e) => s + e.amount, 0);
};

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

// Tồn đầu kỳ có số lượng nhưng chưa có giá (initialCost 0); bán trước lần nhập đầu tiên.
const SCENARIO = () => context(
  [{ id: 'P1', name: 'Đai nắp bồn', initialStock: 10, initialCost: 0 }],
  [
    { id: 'BH1', type: 'sales', date: '2026-01-05', partnerId: 'KH1', paymentMethod: '131', items: [item('P1', 5, 300)], isManual: true },
    { id: 'NK1', type: 'purchase', date: '2026-01-10', partnerId: 'NCC', paymentMethod: '331', items: [item('P1', 10, 100)], isManual: true },
    { id: 'NK2', type: 'purchase', date: '2026-01-20', partnerId: 'NCC', paymentMethod: '331', items: [item('P1', 10, 200)], isManual: true },
    { id: 'BH2', type: 'sales', date: '2026-01-25', partnerId: 'KH1', paymentMethod: '131', items: [item('P1', 4, 300)], isManual: true }
  ]
);

test('tính lại hai, ba lần cho cùng tồn kho, giá vốn và bút toán', () => {
  const c = SCENARIO();
  c.recalculateAccounting(false);
  const first = snapshot(c);
  c.recalculateAccounting(false);
  assert.strictEqual(snapshot(c), first, 'lượt 2 khác lượt 1');
  c.recalculateAccounting(false);
  assert.strictEqual(snapshot(c), first, 'lượt 3 khác lượt 1');
});

test('phiếu xuất khi chưa có giá bình quân: định giá theo giá mua cuối tính từ chứng từ, ngay từ lượt đầu', () => {
  // Giữ đúng con số sổ đã hội tụ trước bản sửa (giá mua cuối), chỉ bỏ sự phụ thuộc vào lần tính trước.
  const c = SCENARIO();
  c.recalculateAccounting(false);
  assert.strictEqual(cogs(c, 'BH1'), 5 * 200, 'lượt 1');
  c.recalculateAccounting(false);
  assert.strictEqual(cogs(c, 'BH1'), 5 * 200, 'lượt 2');
});

test('đầu kỳ đã có giá: phiếu xuất dùng giá đầu kỳ', () => {
  const c = context(
    [{ id: 'P1', name: 'Bồn', initialStock: 10, initialCost: 150 }],
    [{ id: 'BH1', type: 'sales', date: '2026-01-05', partnerId: 'KH1', paymentMethod: '131', items: [item('P1', 5, 300)], isManual: true },
     { id: 'NK1', type: 'purchase', date: '2026-01-10', partnerId: 'NCC', paymentMethod: '331', items: [item('P1', 10, 100)], isManual: true }]
  );
  c.recalculateAccounting(false);
  c.recalculateAccounting(false);
  assert.strictEqual(cogs(c, 'BH1'), 5 * 150);
});

test('giá trị kho tại một ngày (calculateInventoryValueAt) khớp kết quả tính lại', () => {
  const c = SCENARIO();
  c.recalculateAccounting(false);
  c.recalculateAccounting(false);
  const atEnd = c.calculateInventoryValueAt(c.state.products, c.state.vouchers, '2026-12-31');
  const p = c.state.products[0];
  assert.strictEqual(Math.round(atEnd), Math.round(p.totalValue));
});

test('phiếu trả hàng ghi trước hóa đơn gốc trả tiền mặt từ ngưỡng: thuế ghi giảm 156 ngay từ lượt đầu', () => {
  // Lỗi cũ: phiếu trả đọc vatNonDeductible của phiếu mua gốc, trường chỉ ghi khi lượt tính tới phiếu mua đó,
  // nên lượt 1 ghi giảm 1331, lượt 2 ghi giảm 156.
  const vat = (productId, qty, price) => ({ ...item(productId, qty, price), vatRate: 5 });
  const c = context(
    [{ id: 'P1', name: 'Bồn nước', initialStock: 100, initialCost: 100000 }],
    [{ id: 'NK-01', type: 'purchase', date: '2026-12-10', partnerId: 'NCC', paymentMethod: '111', taxRate: 5, invoiceNo: '1006',
       items: [vat('P1', 50, 400000)], isManual: true },
     { id: 'MTL-02', type: 'purchase_return', date: '2026-02-01', partnerId: 'NCC', paymentMethod: '111', taxRate: 5,
       originalInvoiceNo: '1006', items: [vat('P1', 4, 400000)], isManual: true }]
  );
  const vatEntry = () => c.state.vouchers.find(v => v.id === 'MTL-02').entries.filter(e => e.amount === 80000).map(e => `${e.debit}/${e.credit}`).join(',');
  c.recalculateAccounting(false);
  const first = snapshot(c);
  assert.strictEqual(vatEntry(), '111/156', 'lượt 1');
  c.recalculateAccounting(false);
  assert.strictEqual(snapshot(c), first, 'lượt 2 khác lượt 1');
});

// Tồn đầu kỳ chốt từ actualStock trừ lịch sử máy đang có: mỗi máy chốt một số khác. Phải có dấu mới để sync đẩy lần
// chốt đầu tiên lên cloud; lượt tính sau không chốt lại nên giữ nguyên dấu (không đẩy lại).
test('chốt tồn đầu kỳ ghi dấu _updatedAt mới một lần để sync đẩy lên', () => {
  const c = context(
    [{ id: 'P2', name: 'Van bi', actualStock: 7, _updatedAt: 5 }, { id: 'P3', name: 'Co ren', initialStock: 2, initialCost: 10, _updatedAt: 5 }],
    [{ id: 'NK9', type: 'purchase', date: '2026-01-10', partnerId: 'NCC', paymentMethod: '331', items: [item('P2', 3, 100)], isImported: true }]
  );
  c.recalculateAccounting(false);
  const p2 = c.state.products.find(p => p.id === 'P2');
  assert.strictEqual(p2.initialStock, 4, 'tồn đầu = actualStock − nhập của phiếu nạp Excel');
  assert.ok(p2._updatedAt > 5, 'sản phẩm vừa chốt có dấu mới');
  assert.strictEqual(c.state.products.find(p => p.id === 'P3')._updatedAt, 5, 'sản phẩm đã chốt giữ dấu cũ');
  const stamped = p2._updatedAt;
  c.recalculateAccounting(false);
  assert.strictEqual(p2._updatedAt, stamped, 'lượt sau không chốt lại');
});

console.log(`recalc idempotence tests passed (${n})`);
