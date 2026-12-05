'use strict';

// Khóa sổ tháng (js/core/month-close.js): chọn tháng cần khóa, 9 bước suy ra từ dữ liệu, không tự ghi gì.
// Plain node + assert, nạp lõi + dashboard + month-close vào vm sandbox (giống dashboard-tests.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['data.js', 'js/core/chart-of-accounts.js', 'js/core/tax-rules.js', 'js/core/accounting-engine.js',
  'js/core/accounting-recalc.js', 'js/accounting.js', 'js/core/reports-core.js', 'js/modules/reports.js', 'js/core/tax-reports-core.js', 'js/modules/tax-reports.js', 'js/modules/dashboard.js', 'js/core/month-close.js'];

function context(extra = {}, stubs = {}) {
  const ctx = {
    console,
    state: { accountingStandard: 'TT133', products: [{ id: 'P1', name: 'Bồn nước 1000L', initialStock: 10, initialCost: 100 }],
      partners: [{ id: 'KH1', name: 'Khách' }], vouchers: [], initialBalances: {}, partnerOpeningBalances: {}, ...extra },
    saveState() {}, refreshUI() {}, safeParseFloat: Number,
    formatVND: v => `${Math.round(v)}đ`, escapeHtmlAttr: s => String(s), escapeHtmlText: s => String(s),
    ...stubs
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  FILES.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx, { filename: file }));
  ctx.recalculateAccounting(false);
  return ctx;
}

const plain = x => JSON.parse(JSON.stringify(x));
const byKey = steps => Object.fromEntries(plain(steps).map(s => [s.key, s]));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('pickCloseMonth: chưa khóa thì tháng trước; khóa hết tháng thì tháng kế; không vượt tháng trước', () => {
  const c = context();
  assert.strictEqual(c.pickCloseMonth({ lockedThrough: '' }, '2026-12-01'), '2026-11');
  assert.strictEqual(c.pickCloseMonth({ lockedThrough: '2026-09-30' }, '2026-12-01'), '2026-10');
  assert.strictEqual(c.pickCloseMonth({ lockedThrough: '2026-10-15' }, '2026-12-01'), '2026-10', 'khóa giữa tháng: tháng đó chưa xong');
  assert.strictEqual(c.pickCloseMonth({ lockedThrough: '2026-11-30' }, '2026-12-01'), '2026-11', 'không chọn tháng chưa kết thúc');
  assert.strictEqual(c.pickCloseMonth({}, 'không phải ngày'), '');
});

test('đủ 9 bước theo thứ tự; sổ sạch chưa khóa: chỉ bước khóa sổ còn việc', () => {
  const c = context();
  const steps = plain(c.computeMonthCloseSteps(c.state, '2026-11'));
  assert.deepStrictEqual(steps.map(s => s.key),
    ['opening', 'cash', 'cash-vouchers', 'stock', 'inventory-adjust', 'payroll', 'depreciation', 'provision', 'lock']);
  const k = byKey(steps);
  assert.strictEqual(k.lock.status, 'todo');
  assert.strictEqual(k.lock.action, 'period-lock');
  assert.strictEqual(k.provision.status, 'na', 'dự phòng chỉ xét tháng 12');
  assert.strictEqual(k.depreciation.status, 'na', 'không có TSCĐ');
  assert.strictEqual(k.payroll.status, 'na', 'không nạp phân hệ lương');
  const sum = plain(c.summarizeMonthClose(steps));
  assert.deepStrictEqual(sum, { done: 8, total: 9, complete: false });
});

test('khóa sổ hết tháng thì bước khóa xong và đủ 9/9', () => {
  const c = context({ lockedThrough: '2026-11-30' });
  const steps = c.computeMonthCloseSteps(c.state, '2026-11');
  assert.strictEqual(byKey(steps).lock.status, 'done');
  assert.strictEqual(plain(c.summarizeMonthClose(steps)).complete, true);
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-12')).lock.status, 'todo');
});

test('số dư đầu kỳ lệch và âm kho thành việc cần làm, kèm action của bàn làm việc', () => {
  const c = context({ initialBalances: { '111': { balance: 1000, type: 'debit' } } });
  c.state.products[0].stock = -2;
  c.state.products[0].avgCost = 100;
  const k = byKey(c.computeMonthCloseSteps(c.state, '2026-11'));
  assert.strictEqual(k.opening.status, 'todo');
  assert.strictEqual(k.stock.status, 'todo');
  assert.strictEqual(k.stock.action, 'inventory');
});

test('lương: mọi khoản đã chi đến hết tháng cần khóa, chưa trích chi phí', () => {
  const rows = [{ date: '2026-10-25', amount: 1 }, { date: '2026-11-28', amount: 2 }];
  const c = context({}, { computePayrollAccrualSuggestions: () => rows });
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-11')).payroll.status, 'todo');
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-09')).payroll.status, 'done');
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-12')).payroll.status, 'todo', 'khoản tháng trước còn sót vẫn chặn khóa sổ');
});

test('khấu hao: có TSCĐ cần trích mà chưa có phiếu là việc; có phiếu KH-tháng là xong', () => {
  const c = context({ fixedAssets: [{ id: 'TS1' }] }, { faDepEntries: () => [{ amount: 100 }] });
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-11')).depreciation.status, 'todo');
  c.state.vouchers.push({ id: 'KH-2026-11', type: 'general_journal', date: '2026-11-30', depMonth: '2026-11', entries: [] });
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-11')).depreciation.status, 'done');
});

test('dự phòng tháng 12: chưa có phiếu năm là việc, có phiếu provisionYear là xong', () => {
  const c = context();
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-12')).provision.status, 'todo');
  c.state.vouchers.push({ id: 'DP2026', type: 'general_journal', date: '2026-12-31', provisionYear: 2026, entries: [] });
  assert.strictEqual(byKey(c.computeMonthCloseSteps(c.state, '2026-12')).provision.status, 'done');
});

test('hàng đợi Tổng quan: nhóm khóa sổ trước, rồi hạn thuế trong 30 ngày, rồi theo dõi thường kỳ', () => {
  const c = context();
  const health = [{ key: 'negative-stock', severity: 'warning', title: 'Âm kho', detail: '', action: 'inventory' },
    { key: 'sales-no-vat', severity: 'info', title: 'HĐ không thuế', detail: '', action: 'sales' }];
  const close = { month: '2026-11', steps: [{ key: 'lock', status: 'todo', label: 'Khóa sổ', detail: '', action: 'period-lock' },
    { key: 'stock', status: 'todo', label: 'Tồn kho không âm', detail: '', action: 'inventory' }] };
  const tax = [{ label: 'Tờ khai GTGT tháng 11/2026', dueDate: '2026-12-21' }, { label: 'Quá xa', dueDate: '2027-02-01' },
    { label: 'Đã qua', dueDate: '2026-11-20' }];
  const groups = plain(c.computeDashboardQueue(health, close, tax, '2026-12-01'));
  assert.deepStrictEqual(groups.map(g => g.key), ['close', 'tax-2026-12-21', 'routine']);
  assert.strictEqual(groups[0].title, 'Trước khi khóa sổ tháng 11/2026');
  assert.deepStrictEqual(groups[0].items.map(i => i.key), ['negative-stock', 'close-lock'], 'bước tồn kho đã có mục health, không lặp');
  assert.strictEqual(groups[1].items[0].detail, 'Còn 20 ngày');
  assert.deepStrictEqual(groups[2].items.map(i => i.key), ['sales-no-vat']);
});

test('chỉ đọc: không thêm hay sửa chứng từ', () => {
  const c = context();
  const before = JSON.stringify(c.state.vouchers);
  c.computeMonthCloseSteps(c.state, '2026-11');
  assert.strictEqual(JSON.stringify(c.state.vouchers), before);
});

let failed = 0;
tests.forEach(({ name, fn }) => {
  try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}\n  ${e.stack}`); }
});
if (failed) { console.error(`${failed} month-close test(s) failed`); process.exit(1); }
console.log(`month close tests passed (${tests.length})`);
