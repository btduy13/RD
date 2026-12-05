'use strict';

// Lịch kỳ (js/core/period-matrix.js): lưới việc × kỳ cho 4 tab, thuần, chỉ đọc.
// Plain node + assert, nạp lõi + module vào vm sandbox (giống month-close-tests.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['data.js', 'js/core/chart-of-accounts.js', 'js/core/tax-rules.js', 'js/core/accounting-engine.js',
  'js/core/accounting-recalc.js', 'js/accounting.js', 'js/core/reports-core.js', 'js/modules/reports.js', 'js/core/tax-reports-core.js', 'js/modules/tax-reports.js', 'js/modules/dashboard.js',
  'js/modules/tax-calendar.js', 'js/core/month-close.js', 'js/core/period-matrix.js'];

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
const rowOf = (model, key) => plain(model.rows.find(r => r.key === key));
const TABS = ['reports', 'tax', 'assets', 'payroll'];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('mọi dòng của 4 tab phủ đúng 12 tháng: số ô × span cộng lại bằng 12', () => {
  const c = context();
  TABS.forEach(tab => {
    const model = c.buildPeriodMatrix(tab, c.state, 2026, '2026-12-05');
    assert.ok(model.rows.length, `${tab}: phải có dòng`);
    assert.strictEqual(model.tab, tab);
    assert.strictEqual(model.year, 2026);
    model.rows.forEach(row => {
      const span = row.cells.reduce((s, cell) => s + cell.span, 0);
      assert.strictEqual(span, 12, `${tab}/${row.key}: tổng span phải bằng 12`);
      assert.strictEqual(row.cells.length, { month: 12, quarter: 4, year: 1 }[row.grain], `${tab}/${row.key}: số ô theo grain`);
      row.cells.forEach(cell => {
        assert.ok(['done', 'todo', 'warn', 'na', 'future'].includes(cell.status), `${tab}/${row.key}: status lạ ${cell.status}`);
        assert.ok(cell.from <= cell.to && cell.from.slice(0, 4) === '2026', `${tab}/${row.key}: khoảng ngày sai`);
        assert.strictEqual(typeof cell.title, 'string');
      });
      // Các ô nối nhau, không hở và không chồng
      row.cells.forEach((cell, i) => { if (i) assert.ok(cell.from > row.cells[i - 1].to, `${tab}/${row.key}: ô ${i} chồng ô trước`); });
    });
  });
});

test('kỳ chưa kết thúc là "future"; dòng tự khai trạng thái kỳ đang mở thì không', () => {
  const c = context();
  // 05/11/2026: tháng 11 và 12 chưa xong, quý 4 chưa xong, năm 2026 chưa xong.
  const tax = c.buildPeriodMatrix('tax', c.state, 2026, '2026-11-05');
  assert.deepStrictEqual(rowOf(tax, 'close').cells.map(x => x.status),
    ['todo', 'todo', 'todo', 'future'], 'quý 1–3 đã hết kỳ, quý 4 chưa');
  assert.strictEqual(rowOf(tax, 'bctc').cells[0].status, 'future', 'BCTC năm 2026 khi năm chưa hết');
  const assets = c.buildPeriodMatrix('assets', c.state, 2026, '2026-11-05');
  assert.ok(assets.rows.every(r => r.cells.every(x => x.status !== 'future')), 'tài sản khai trạng thái cho cả kỳ đang mở');
  assert.strictEqual(rowOf(assets, 'prov').cells[0].label, 'Cuối năm');
  const reports = c.buildPeriodMatrix('reports', c.state, 2026, '2026-11-05');
  assert.strictEqual(rowOf(reports, 'opening').cells[0].status, 'done', 'sổ cân thì số dư đầu kỳ xong, kể cả năm đang chạy');
});

test('hạn tờ khai: trước hạn là việc cần làm, qua hạn thì thôi theo dõi, nhãn là "Hạn dd/mm"', () => {
  const c = context();
  // GTGT quý 3/2026 hạn 02/11/2026 (31/10 là thứ Bảy).
  const before = rowOf(c.buildPeriodMatrix('tax', c.state, 2026, '2026-11-01'), 'vat').cells[2];
  const onDue = rowOf(c.buildPeriodMatrix('tax', c.state, 2026, '2026-11-02'), 'vat').cells[2];
  const after = rowOf(c.buildPeriodMatrix('tax', c.state, 2026, '2026-11-03'), 'vat').cells[2];
  assert.strictEqual(before.status, 'todo');
  assert.strictEqual(before.label, 'Hạn 02/11');
  assert.strictEqual(onDue.status, 'todo', 'đúng ngày hạn vẫn còn kịp nộp');
  assert.strictEqual(after.status, 'na');
  assert.strictEqual(after.label, 'Hạn 02/11');
  assert.ok(/chưa lưu trạng thái đã nộp/.test(before.title), 'ô phải nói rõ app không theo dõi việc đã nộp');
});

test('kỳ khai GTGT và TNCN đổi grain theo cài đặt thuế', () => {
  const quarterly = context({ taxSettings: { vatPeriod: 'quarter', pitPeriod: 'quarter' } });
  assert.strictEqual(rowOf(quarterly.buildPeriodMatrix('tax', quarterly.state, 2026, '2027-06-01'), 'vat').grain, 'quarter');
  assert.strictEqual(rowOf(quarterly.buildPeriodMatrix('payroll', quarterly.state, 2026, '2027-06-01'), 'pit').grain, 'quarter');
  const monthly = context({ taxSettings: { vatPeriod: 'month', pitPeriod: 'month' } });
  const vat = rowOf(monthly.buildPeriodMatrix('tax', monthly.state, 2026, '2027-06-01'), 'vat');
  assert.strictEqual(vat.grain, 'month');
  assert.strictEqual(vat.cells.length, 12);
  assert.strictEqual(vat.cells[0].label, 'Hạn 23/02', 'GTGT tháng 1/2026 hạn ngày 20/02, lùi qua Tết sang 23/02');
  assert.strictEqual(vat.cells[8].label, 'Hạn 20/10', 'GTGT tháng 9/2026 hạn ngày 20 tháng sau');
  assert.strictEqual(rowOf(monthly.buildPeriodMatrix('payroll', monthly.state, 2026, '2027-06-01'), 'pit').grain, 'month');
});

test('miễn tạm nộp TNDN khi đã nhập doanh thu năm trước dưới ngưỡng', () => {
  const c = context({ taxSettings: { prevYearRevenue: { 2026: 500e6 } } });
  const cit = rowOf(c.buildPeriodMatrix('tax', c.state, 2026, '2027-06-01'), 'cit');
  assert.deepStrictEqual(cit.cells.map(x => x.status), ['na', 'na', 'na', 'na']);
  assert.ok(/miễn thuế/.test(cit.cells[0].title));
  const taxed = context({ taxSettings: { prevYearRevenue: { 2026: 5e9 } } });
  assert.strictEqual(rowOf(taxed.buildPeriodMatrix('tax', taxed.state, 2026, '2027-06-01'), 'cit').cells[0].status, 'na');
  assert.strictEqual(rowOf(taxed.buildPeriodMatrix('tax', taxed.state, 2026, '2026-05-01'), 'cit').cells[0].label, 'Hạn 04/05');
});

test('kết chuyển cuối kỳ: phiếu period_close bao trùm mọi quý kết thúc trước ngày phiếu', () => {
  const c = context();
  const row = () => rowOf(c.buildPeriodMatrix('tax', c.state, 2026, '2027-06-01'), 'close');
  assert.deepStrictEqual(row().cells.map(x => x.status), Array(4).fill('todo'));
  c.state.vouchers.push({ id: 'KC1', type: 'period_close', date: '2026-06-30', periodFrom: '2026-04-01', periodTo: '2026-06-30', entries: [] });
  assert.deepStrictEqual(row().cells.map(x => x.status), ['done', 'done', 'todo', 'todo'],
    'kết chuyển quý 2 tính dồn nên bao luôn quý 1');
  c.state.vouchers.push({ id: 'KC2', type: 'period_close', date: '2026-12-31', periodFrom: '2026-10-01', periodTo: '2026-12-31', entries: [] });
  assert.deepStrictEqual(row().cells.map(x => x.status), Array(4).fill('done'));
  assert.ok(/31\/12\/2026/.test(row().cells[3].title));
  // Phiếu năm khác không tính sang năm này
  const other = context({ vouchers: [{ id: 'KC3', type: 'period_close', date: '2025-12-31', entries: [] }] });
  assert.strictEqual(rowOf(other.buildPeriodMatrix('tax', other.state, 2026, '2027-06-01'), 'close').cells[0].status, 'todo');
});

test('khấu hao và dự phòng khớp đúng bước tương ứng của khóa sổ tháng', () => {
  const c = context({ fixedAssets: [{ id: 'TS1' }] }, { faDepEntries: () => [{ amount: 100 }] });
  const byKey = steps => Object.fromEntries(plain(steps).map(s => [s.key, s]));
  const agree = note => {
    const dep = rowOf(c.buildPeriodMatrix('assets', c.state, 2026, '2027-06-01'), 'dep');
    dep.cells.forEach((cell, i) => {
      const month = `2026-${String(i + 1).padStart(2, '0')}`;
      const step = byKey(c.computeMonthCloseSteps(c.state, month)).depreciation;
      assert.strictEqual(cell.status, step.status, `${note}: khấu hao ${month} lệch bước khóa sổ`);
    });
    const prov = rowOf(c.buildPeriodMatrix('assets', c.state, 2026, '2027-06-01'), 'prov');
    assert.strictEqual(prov.cells[0].status, byKey(c.computeMonthCloseSteps(c.state, '2026-12')).provision.status, `${note}: dự phòng lệch`);
  };
  agree('chưa lập phiếu');
  c.state.vouchers.push({ id: 'KH-2026-03', type: 'general_journal', date: '2026-03-31', depMonth: '2026-03', entries: [] });
  c.state.vouchers.push({ id: 'DP2026', type: 'general_journal', date: '2026-12-31', provisionYear: 2026, entries: [] });
  agree('đã lập phiếu');
  assert.strictEqual(rowOf(c.buildPeriodMatrix('assets', c.state, 2026, '2027-06-01'), 'dep').cells[2].status, 'done');
});

test('chi lương chưa trích: đếm theo tháng ghi chi phí, đã trích thì xong, không có thì bỏ trống', () => {
  const rows = [{ date: '2026-03-31', paymentDate: '2026-04-05', amount: 1 },
    { date: '2026-03-31', paymentDate: '2026-04-05', amount: 2 },
    { date: '2026-07-10', amount: 3 },
    { date: '2025-12-31', amount: 4 }];
  const c = context({ vouchers: [{ id: 'TL-PC1', type: 'general_journal', date: '2026-09-30', accrualFor: 'PC1', entries: [] }] },
    { computePayrollAccrualSuggestions: () => rows });
  const accrual = rowOf(c.buildPeriodMatrix('payroll', c.state, 2026, '2026-12-05'), 'accrual');
  assert.deepStrictEqual(accrual.cells.map(x => x.label), ['–', '–', '2', '–', '–', '–', '1', '–', 'Xong', '–', '–', '–']);
  assert.deepStrictEqual(accrual.cells.map(x => x.status),
    ['na', 'na', 'todo', 'na', 'na', 'na', 'todo', 'na', 'done', 'na', 'na', 'na']);
  assert.strictEqual(accrual.cells[2].count, 2);
  assert.strictEqual(rowOf(c.buildPeriodMatrix('payroll', c.state, 2025, '2026-12-05'), 'accrual').cells[11].count, 1, 'khoản năm trước đếm vào năm trước');
});

test('bảng lương đã ghi sổ: kỳ đọc từ mã BL-YYYY-MM, không theo ngày trả lương', () => {
  // Lương tháng 12/2026 trả ngày 05/01/2027: phiếu nằm ở năm sau nhưng kỳ vẫn là 12/2026.
  const c = context({ vouchers: [{ id: 'BL-2026-12', type: 'payroll', date: '2027-01-05', payrollId: '2026-12', entries: [] }] },
    { computePayrollAccrualSuggestions: () => [] });
  const accrual = rowOf(c.buildPeriodMatrix('payroll', c.state, 2026, '2027-06-01'), 'accrual');
  assert.strictEqual(accrual.cells[11].status, 'done', 'tháng 12/2026 đã có bảng lương');
  assert.strictEqual(accrual.cells[10].status, 'na');
});

test('bảng lương: có kỳ trong state.payrolls là xong', () => {
  const c = context({ payrolls: [{ id: '2026-05', period: '2026-05', lines: [{}, {}], locked: true }] });
  const sheet = rowOf(c.buildPeriodMatrix('payroll', c.state, 2026, '2026-12-05'), 'sheet');
  assert.strictEqual(sheet.cells[4].status, 'done');
  assert.strictEqual(sheet.cells[4].count, 2);
  assert.ok(/đã chốt/.test(sheet.cells[4].title));
  assert.strictEqual(sheet.cells[5].status, 'na');
});

test('sổ nhật ký chung đếm chứng từ có bút toán; khóa sổ thì xong', () => {
  const c = context({ lockedThrough: '2026-02-28' });
  c.state.vouchers.push({ id: 'A', type: 'general_journal', date: '2026-02-10', entries: [{ debit: '111', credit: '511', amount: 10 }] });
  c.state.vouchers.push({ id: 'B', type: 'general_journal', date: '2026-03-10', entries: [{ debit: '111', credit: '511', amount: 10 }] });
  c.state.vouchers.push({ id: 'BG1', type: 'sales_quotation', date: '2026-04-10', items: [] });
  const journal = rowOf(c.buildPeriodMatrix('reports', c.state, 2026, '2026-12-05'), 'journal');
  assert.deepStrictEqual(journal.cells.map(x => x.status).slice(0, 4), ['na', 'done', 'todo', 'na']);
  assert.strictEqual(journal.cells[1].label, '1');
  assert.strictEqual(journal.cells[3].label, '–', 'báo giá không có bút toán nên không vào sổ nhật ký');
});

test('số dư đầu kỳ lệch thành ô "Lệch"; chứng từ chờ vào sổ đếm theo tháng', () => {
  const c = context({ initialBalances: { '111': { balance: 1000, type: 'debit' } } },
    { faCandidateLines: () => [{ date: '2026-08-04', voucherId: 'PC1' }, { date: '2026-08-20', voucherId: 'PC2' }] });
  const opening = rowOf(c.buildPeriodMatrix('reports', c.state, 2026, '2026-12-05'), 'opening');
  assert.strictEqual(opening.cells[0].status, 'warn');
  assert.strictEqual(opening.cells[0].label, 'Lệch');
  const pending = rowOf(c.buildPeriodMatrix('assets', c.state, 2026, '2026-12-05'), 'pending');
  assert.strictEqual(pending.cells[7].label, '2');
  assert.strictEqual(pending.cells[7].status, 'todo');
  assert.strictEqual(pending.cells[6].status, 'na');
});

test('khoảng năm chọn được bao trọn sổ và luôn có năm hiện tại', () => {
  const c = context({ vouchers: [{ id: 'A', date: '2024-03-01', entries: [] }, { id: 'B', date: '2026-03-01', entries: [] }] });
  assert.deepStrictEqual(plain(c.periodMatrixYears(c.state, '2025-06-01')), { min: 2024, max: 2026, current: 2025 });
  assert.deepStrictEqual(plain(c.periodMatrixYears({ vouchers: [] }, '2026-12-05')), { min: 2026, max: 2026, current: 2026 });
});

test('chỉ đọc: không thêm hay sửa chứng từ', () => {
  const c = context();
  const before = JSON.stringify(c.state);
  TABS.forEach(tab => c.buildPeriodMatrix(tab, c.state, 2026, '2026-12-05'));
  assert.strictEqual(JSON.stringify(c.state), before);
});

let failed = 0;
tests.forEach(({ name, fn }) => {
  try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}\n  ${e.stack}`); }
});
if (failed) { console.error(`${failed} period-matrix test(s) failed`); process.exit(1); }
console.log(`period matrix tests passed (${tests.length})`);
