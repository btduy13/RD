'use strict';

// Khung phiếu bên cạnh danh sách (js/modules/voucher-detail-pane.js): phần dựng dữ liệu phiếu.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { buildVoucherDetailModel, columnRoles } = require('../js/modules/voucher-detail-pane.js');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

const engine = {};
engine.window = engine;
vm.createContext(engine);
['js/core/chart-of-accounts.js', 'js/core/accounting-engine.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), engine, { filename: f }));
const products = [
  { id: 'P1', name: 'Ống lạnh BM Ø 90x2,6mm', unit: 'Mét' },
  { id: 'P2', name: 'Co BM Ø 34 dày', unit: 'Cái' }
];
const names = { 156: 'Hàng hóa', 111: 'Tiền mặt', 331: 'Phải trả cho người bán', 632: 'Giá vốn hàng bán' };
const ctx = { productOf: engine.createProductResolver(products), partnerName: 'Công ty TNHH Điện Tri Cương', accountName: c => names[c] || '' };

test('hóa đơn mua hàng: dòng hàng lấy tên/ĐVT từ danh mục, tổng và bút toán khớp chứng từ', () => {
  const v = {
    id: 'NK08629', type: 'purchase', date: '2026-11-23', paymentMethod: '111', description: 'Mua vật tư', taxRate: 0, taxAmount: 0,
    totalAmount: 31577760,
    items: [{ productId: 'P1', qty: 240, price: 61374, discount: 0, amount: 14729760 }, { productId: 'P2', qty: 2000, price: 8424, amount: 16848000 }],
    entries: [{ debit: '156', credit: '111', amount: 31577760 }]
  };
  const m = buildVoucherDetailModel(v, ctx);
  assert.strictEqual(m.typeLabel, 'Hóa đơn mua hàng');
  assert.strictEqual(m.date, '23/11/2026');
  assert.strictEqual(m.payment, 'Tiền mặt (111)');
  assert.strictEqual(m.partner, 'Công ty TNHH Điện Tri Cương');
  assert.deepStrictEqual(m.lines.map(l => [l.name, l.unit, l.amount, l.inCatalog]), [
    ['Ống lạnh BM Ø 90x2,6mm', 'Mét', 14729760, true], ['Co BM Ø 34 dày', 'Cái', 16848000, true]
  ]);
  assert.strictEqual(m.subtotal, 31577760);
  assert.strictEqual(m.total, 31577760);
  assert.deepStrictEqual(m.entries[0], { debit: '156', credit: '111', amount: 31577760, debitName: 'Hàng hóa', creditName: 'Tiền mặt', desc: '' });
  assert.strictEqual(m.edit, 'editPurchaseVoucher');
  assert.strictEqual(m.copy, 'copyPurchaseVoucher');
});

test('mã ngoài danh mục: giữ mã làm tên và đánh dấu, thành tiền tính lại khi thiếu amount', () => {
  const v = { id: 'BH1', type: 'sales', items: [{ productId: 'SP_GENERIC', qty: 2, price: 1000, discount: 10 }], entries: [] };
  const m = buildVoucherDetailModel(v, ctx);
  assert.strictEqual(m.lines[0].name, 'SP_GENERIC');
  assert.strictEqual(m.lines[0].inCatalog, false);
  assert.strictEqual(m.lines[0].amount, 1800);
  assert.strictEqual(m.total, 1800);
});

test('phiếu chi không có dòng hàng: tổng lấy từ amount, không có nút nhân bản', () => {
  const v = { id: 'PC1', type: 'payment', amount: 5000000, paymentMethod: '111', entries: [{ debit: '331', credit: '111', amount: 5000000 }] };
  const m = buildVoucherDetailModel(v, ctx);
  assert.strictEqual(m.lines.length, 0);
  assert.strictEqual(m.total, 5000000);
  assert.strictEqual(m.edit, 'editPaymentVoucher');
  assert.strictEqual(m.copy, '');
});

test('loại chứng từ lạ và dữ liệu thiếu không làm hỏng phiếu', () => {
  const m = buildVoucherDetailModel({ id: 'X1', type: 'escrow_receive', items: [null], entries: [null, { debit: 112, credit: 3388, amount: '10' }] }, {});
  assert.strictEqual(m.typeLabel, 'Chứng từ');
  assert.strictEqual(m.lines.length, 0);
  assert.deepStrictEqual(m.entries.map(e => [e.debit, e.credit, e.amount]), [['112', '3388', 10]]);
  assert.strictEqual(m.edit, '');
});

// Tiêu đề cột thật của các bảng trong index.html (hàng tiêu đề đầu tiên).
const HEADERS = {
  purchase: ['', 'Số chứng từ', 'Ngày lập', 'Nhà cung cấp', 'Diễn giải', 'Phương thức', 'Tổng cộng', 'Định khoản', 'Thao tác'],
  purchaseOrder: ['', 'Số đơn hàng', 'Ngày lập', 'Nhà cung cấp', 'Diễn giải', 'Phương thức', 'Tổng cộng', 'Định khoản', 'Thao tác'],
  sales: ['', 'Số chứng từ', 'Ngày lập', 'Khách hàng', 'Diễn giải', 'Phương thức', 'Doanh thu', 'Giá vốn', 'Tổng thanh toán', 'Định khoản', 'Thao tác'],
  quotation: ['', 'Số báo giá', 'Ngày lập', 'Khách hàng', 'Diễn giải', 'Phương thức', 'Tổng cộng thanh toán', 'Thao tác'],
  cash: ['', 'Ngày hạch toán', 'Ngày chứng từ', 'Số chứng từ', 'Đối tượng', 'Diễn giải / Lý do thu chi', 'Số tiền (đ)', 'Loại chứng từ', 'Quỹ tiền', 'In mẫu']
};

test('danh sách hai dòng: mỗi bảng có đủ ô chọn, số, ngày, đối tượng, hình thức, tiền', () => {
  for (const [name, h] of Object.entries(HEADERS)) {
    const { roles } = columnRoles(h);
    assert.deepStrictEqual(Object.keys(roles).sort(), ['amt', 'chk', 'date', 'id', 'meth', 'who'], name);
  }
});

test('bán hàng lấy "Tổng thanh toán" làm số tiền, quỹ lấy "Ngày chứng từ" làm ngày; cột còn lại ẩn', () => {
  const sales = columnRoles(HEADERS.sales);
  assert.strictEqual(sales.roles.amt, 9);
  assert.deepStrictEqual(sales.hidden, [5, 7, 8, 10, 11]);
  const cash = columnRoles(HEADERS.cash);
  assert.strictEqual(cash.roles.date, 3);
  assert.deepStrictEqual(cash.hidden, [2, 6, 9, 10]);
});

console.log(`${n} tests passed`);
