'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const state = {
  accountingStandard: 'TT200',
  initialBalances: {
    '111': { type: 'debit', balance: 100 },
    '331': { type: 'credit', balance: 50 }
  },
  vouchers: [
    { id: 'NK1', entries: [{ debit: '111', credit: '331', amount: 200 }] },
    { id: 'IMPORTED', entries: null }
  ]
};
const sandbox = { window: {}, state, console, Date, setTimeout };
vm.createContext(sandbox);
// Tên tài khoản lấy từ danh mục theo chế độ
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'chart-of-accounts.js'), 'utf8'),
  sandbox,
  { filename: 'chart-of-accounts.js' }
);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'accounting-engine.js'), 'utf8'),
  sandbox,
  { filename: 'accounting-engine.js' }
);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'reports-core.js'), 'utf8'),
  sandbox,
  { filename: 'reports-core.js' }
);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'reports.js'), 'utf8'),
  sandbox,
  { filename: 'reports.js' }
);

const rows = sandbox.window.calculateTrialBalance();
const cash = rows.find(row => row.code === '111');
const payable = rows.find(row => row.code === '331');
assert.deepEqual(
  { open: cash.openDebit, movement: cash.moveDebit, close: cash.closeDebit },
  { open: 100, movement: 200, close: 300 }
);
assert.deepEqual(
  { open: payable.openCredit, movement: payable.moveCredit, close: payable.closeCredit },
  { open: 50, movement: 200, close: 250 }
);

state.initialBalances['3388'] = { type:'credit', balance:'25', name:'Khoản phải trả khác' };
state.vouchers.push({ id:'ADJUST', entries:[{ debit:'156', credit:'711', amount:'75' }] });
state.vouchers.push({ id:'BANK', entries:[{ debit:'1121', credit:'131', amount:'10' }] });
const complete = sandbox.window.calculateTrialBalance();
assert.equal(complete.find(r => r.code === '711').moveCredit, 75, 'inventory adjustment income must not disappear from the trial balance');
assert.equal(complete.find(r => r.code === '1121').moveDebit, 10, 'imported subaccounts must appear');
assert.equal(complete.find(r => r.code === '3388').openCredit, 25, 'non-default opening accounts must appear');
assert.equal(complete.reduce((s,r) => s+r.moveDebit, 0), complete.reduce((s,r) => s+r.moveCredit, 0), 'every double-entry movement stays balanced');
// Tài khoản có số liệu lấy tên chuẩn từ danh mục; tên người dùng đặt ở số dư đầu kỳ được ưu tiên
assert.equal(complete.find(r => r.code === '711').name, 'Thu nhập khác', 'catalog names known accounts');
assert.equal(complete.find(r => r.code === '3388').name, 'Khoản phải trả khác', 'user-entered opening name wins over catalog');
assert.ok(!complete.some(r => r.code === '911'), 'catalog must not add zero accounts to the trial balance');
state.vouchers.push({ id:'EXP', entries:[{ debit:'642', credit:'111', amount:'5' }, { debit:'9999', credit:'111', amount:'1' }] });
assert.equal(sandbox.getReportAccounts().find(a => a.code === '642').name, 'Chi phí quản lý doanh nghiệp', 'TT200 name for 642');
assert.equal(sandbox.getReportAccounts().find(a => a.code === '9999').name, 'Tài khoản 9999', 'unknown accounts keep generic name');
state.accountingStandard = 'TT133';
assert.equal(sandbox.getReportAccounts().find(a => a.code === '642').name, 'Chi phí quản lý kinh doanh', 'TT133 name for 642');
state.accountingStandard = 'TT200';
const elements = { 'printable-report-area':{}, 'select-report-type':{value:'ledger'}, 'select-report-account':{value:'111'} };
sandbox.document = {getElementById:id => elements[id]};
sandbox.formatDateDisplay = value => value || '';
const formatted = [];
sandbox.formatVND = value => { formatted.push(value); return String(value); };
state.vouchers = [{id:'SELF', entries:[{debit:111,credit:'111 ',amount:'25'}]}];
sandbox.generateReport();
assert.equal(formatted.at(-1), 100, 'same-account debit/credit movement must not inflate ledger closing balance');
sandbox.populateReportAccountDropdown();
assert.match(elements['select-report-account'].innerHTML, /3388/);
assert.equal(elements['select-report-account'].value, '111', 'refresh preserves selected account');
// Screen view caps detail rows, totals stay complete, journal is chronological
const many = [];
for (let i = 0; i < 700; i++) many.push({ id: 'PT' + String(i).padStart(4, '0'), date: i % 2 ? '2026-02-01' : '2026-01-01', entries: [{ debit: '111', credit: '131', amount: 1, desc: 'd' + i }] });
state.vouchers = many;
elements['select-report-type'].value = 'journal';
sandbox.resetReportRowLimit();
sandbox.generateReport();
let html = elements['printable-report-area'].innerHTML;
assert.equal((html.match(/<tr>/g) || []).length, 500, 'screen shows 500 detail rows');
assert.match(html, /Đang hiện 500 \/ 700 dòng/);
assert.match(html, />700<\/td>/, 'journal total still sums all 700 rows');
assert.ok(html.indexOf('2026-01-01') < html.indexOf('2026-02-01'), 'journal runs in date order');
sandbox.showFullReport();
html = elements['printable-report-area'].innerHTML;
assert.equal((html.match(/<tr>/g) || []).length, 700, '"Hiện toàn bộ" renders every row');
console.log('reports regression tests passed');

