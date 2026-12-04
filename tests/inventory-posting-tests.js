'use strict';

// Sổ 156 phải bằng giá trị kho (Σ product.totalValue) sau khi tính lại. Hai lỗi cũ làm lệch:
// B1: tồn về đúng 0 thì phần giá trị còn dư bị xóa mà không có bút toán (thực tế −4.626.990 ₫, 8 lần).
// B2: phiếu bán có tổng giá vốn ≤ 0 thì bỏ hẳn bút toán 632/156 dù kho vẫn đổi (thực tế BH39589 −204.000 ₫).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['data.js', 'js/core/chart-of-accounts.js', 'js/core/tax-rules.js', 'js/core/accounting-engine.js', 'js/core/accounting-recalc.js', 'js/accounting.js'];

function build(products, vouchers) {
  const ctx = {
    console, saveState() {}, refreshUI() {}, safeParseFloat: Number,
    formatVND: v => `${Math.round(v)}đ`, escapeHtmlAttr: s => String(s), escapeHtmlText: s => String(s),
    state: { accountingStandard: 'TT200', products, vouchers,
      partners: [{ id: 'KH1', name: 'Khách' }, { id: 'NCC1', name: 'NCC' }], initialBalances: {}, partnerOpeningBalances: {} }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  FILES.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx, { filename: file }));
  ctx.recalculateAccounting(false);
  return ctx;
}

// Thay đổi sổ 156 trong kỳ = thay đổi giá trị kho (đầu kỳ của sổ 156 không khai trong các ca này).
const gap = (c, openingValue) => {
  const t = c.getAccountTurnover(c.state, '156', '', '');
  const ledgerMove = (t.closeDebit - t.closeCredit) - (t.openDebit - t.openCredit);
  const kho = c.state.products.reduce((s, p) => s + (Number(p.totalValue) || 0), 0);
  return Math.round(ledgerMove - (kho - openingValue));
};
const sale = (id, lines) => ({ id, type: 'sales', date: '2026-03-01', partnerId: 'KH1', paymentMethod: '131', isManual: true,
  items: lines.map(([productId, qty, price]) => ({ productId, qty, price, amount: qty * price, vatRate: 0 })) });

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test('B1: bán hết tồn (về đúng 0) có giá trị dư thì ghi điều chỉnh, sổ 156 khớp kho', () => {
  // Tồn 1 cái, đầu kỳ chưa có giá (giá trị 0), giá dự phòng 4.627.000: bán hết thì kho còn giá trị −4.627.000 rồi bị xóa
  // về 0 mà sổ 156 vẫn ghi Có 4.627.000 (đúng ca BH41175 trên dữ liệu thật).
  const c = build([{ id: 'P1', name: 'Bồn', initialStock: 1, initialCost: 0, lastPurchasePrice: 4627000 }],
    [sale('BH1', [['P1', 1, 5000000]])]);
  assert.strictEqual(c.state.products[0].stock, 0);
  assert.strictEqual(gap(c, 0), 0, 'sổ 156 lệch kho khi tồn về 0');
});

test('B2: phiếu bán có tổng giá vốn âm vẫn ghi bút toán (đảo vế), sổ 156 khớp kho', () => {
  // P2: đầu kỳ chưa có giá, giá dự phòng âm (dữ liệu cũ) làm giá vốn dòng âm lớn hơn dòng P1.
  const c = build([
    { id: 'P1', name: 'A', initialStock: 10, initialCost: 10000 },
    { id: 'P2', name: 'B', initialStock: 10, initialCost: 0, lastPurchasePrice: -300000 }
  ], [sale('BH1', [['P1', 2, 0], ['P2', 1, 0]])]);
  const v = c.state.vouchers.find(x => x.id === 'BH1');
  const cogsEntries = (v.entries || []).filter(e => e.debit === '632' || e.credit === '632');
  assert.ok(cogsEntries.length > 0, 'không có bút toán giá vốn');
  assert.ok(cogsEntries.every(e => e.amount > 0), 'số tiền bút toán phải dương (đảo vế khi âm)');
  assert.strictEqual(gap(c, 10 * 10000), 0, 'sổ 156 lệch kho khi giá vốn âm');
});

test('tính lại lần hai không đổi bút toán điều chỉnh mới', () => {
  const c = build([{ id: 'P1', name: 'Bồn', initialStock: 1, initialCost: 0, lastPurchasePrice: 4627000 }], [sale('BH1', [['P1', 1, 5000000]])]);
  const first = JSON.stringify(c.state.vouchers.map(v => v.entries));
  c.recalculateAccounting(false);
  assert.strictEqual(JSON.stringify(c.state.vouchers.map(v => v.entries)), first);
});

console.log(`inventory posting tests passed (${n})`);
