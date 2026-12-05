'use strict';
/*
 * Writes core/rust/inputs/<domain file>.cases.jsonl: `record --inputs` cases that the test suite does not make.
 * All data here is made up. It follows the shapes of real books: Vietnamese names with diacritics, amounts with
 * odd đồng and fractions, dates on month, quarter, year and leap-day edges, both charts (TT99 and TT133), every
 * voucher type the code branches on, a locked period, payroll and partner openings.
 *
 * Two sources of calls:
 *  1. Every exported function whose parameters are all in ARG_BY_NAME gets one call per book in BOOKS, its
 *     arguments chosen by parameter name (`st` is the book, `from`/`to` a period, `code` an account...).
 *  2. EXTRA: hand-picked calls for exports the generic pass cannot reach (no `st`, or a parameter it cannot name).
 * Structured arguments that another export produces (payroll lines) are made by calling core/.
 * Not here, because JSON cannot carry their arguments: state-diff buildStateDelta and applyDeltaToSnapshot (a
 * snapshot of Maps), sync-core cloudSyncKeepsLocalDeletion, pendingDeletionKeysForDelta and computeSyncDelta (a Set
 * in `pending`, callbacks in `ctx`).
 *
 *   node scripts/core-cases.js           write core/rust/inputs/*.cases.jsonl
 *   node scripts/core-cases.js --check   exit 1 when those files differ from what this script writes
 */
const fs = require('fs');
const path = require('path');
const { DOMAIN_FILES } = require('./core-cjs.js');

const repoRoot = path.join(__dirname, '..');
const coreDir = path.join(repoRoot, 'core');
const outDir = path.join(coreDir, 'rust', 'inputs');
const core = file => require(path.join(coreDir, file));

const e = (debit, credit, amount) => ({ debit, credit, amount });
const it = (productId, qty, price, extra) => ({ productId, qty, price, amount: Math.round(qty * price * 100) / 100, ...extra });

function book(standard) {
  return {
    accountingStandard: standard,
    companyName: 'Công ty TNHH Thử Nghiệm Ánh Dương',
    lockedThrough: '2026-01-31',
    initialBalances: {
      111: { type: 'debit', balance: 125000000.5 },
      112: { type: 'debit', balance: 48750333 },
      156: { type: 'debit', balance: 2350000 },
      331: { type: 'credit', balance: 7700000 },
      4111: { type: 'credit', balance: 168400333.5 }
    },
    partners: [
      { id: 'KH01', name: 'Công ty Cổ phần Đông Á Thử', type: 'enterprise', taxCode: '0100000001' },
      { id: 'KH02', name: 'Chị Nguyễn Thị Hằng', type: 'customer', phone: '0900000002' },
      { id: 'KH03', name: 'Công trình Nhà Ở Lô B (CT01/2026)', type: 'project' },
      { id: 'KL', name: 'Khách lẻ', type: 'retail' },
      { id: 'NCC01', name: 'Nhà cung cấp Hải Đăng', type: 'supplier', taxCode: '0300000003' },
      { id: 'NCC02', name: 'Cửa hàng Điện Nước Bảo Ngọc', type: 'supplier' },
      { id: 'NH01', name: 'Ngân hàng Thử Nghiệm', type: 'supplier' }
    ],
    partnerOpeningBalances: { KH01: { debt: 3300000 }, NCC01: { debt: 7700000 } },
    products: [
      { id: 'SP01', name: 'Dây điện đôi 2x1.5', unit: 'cuộn', initialStock: 10, initialCost: 235000 },
      { id: 'SP02', name: 'Ống nhựa Φ21', unit: 'cây', initialStock: 0, initialCost: 0 },
      { id: 'sp03', name: 'Băng keo điện', unit: 'cuộn', initialStock: 120, initialCost: 4583.33 }
    ],
    employees: [
      { id: 'NV01', name: 'Trần Văn Bình', resident: true, dependants: 1, insSalary: 6200000, region: 'I', dept: 'sales' },
      { id: 'NV02', name: 'Lê Thị Ánh', resident: true, dependants: 0, insSalary: 0, region: 'I', dept: 'admin' },
      { id: 'NV03', name: 'Phạm Quốc Huy', resident: false, insSalary: 0 }
    ],
    payrolls: [],
    fixedAssets: [],
    vouchers: [
      { id: 'MH0001', type: 'purchase', date: '2026-01-01', partnerId: 'NCC01', paymentMethod: '331', taxRate: 10,
        items: [it('SP01', 20, 241500), it('SP02', 150, 18333.33)] },
      { id: 'MH0002', type: 'purchase', date: '2026-01-31', partnerId: 'NCC02', paymentMethod: '111', taxRate: 8,
        items: [it('sp03', 400, 4250)] },
      { id: 'MH0003', type: 'purchase', date: '2026-02-28', partnerId: 'NCC02', paymentMethod: '111', taxRate: 10,
        items: [it('SP02', 1500, 18500)] },
      { id: 'BH0001', type: 'sales', date: '2026-02-01', partnerId: 'KH01', paymentMethod: '131', taxRate: 10,
        items: [it('SP01', 12, 315000), it('SP02', 90, 27500, { discountPercent: 5 })] },
      { id: 'BH0002', type: 'sales', date: '2026-02-14', partnerId: 'KL', paymentMethod: '111', taxRate: 8,
        items: [it('sp03', 37, 7000)] },
      { id: 'BH0003', type: 'sales', date: '2026-03-31', partnerId: 'KH03', paymentMethod: '131', taxRate: 10,
        items: [it('SP02', 400, 26999.5)] },
      { id: 'TL0001', type: 'sales_return', date: '2026-03-02', partnerId: 'KH01', paymentMethod: '131', taxRate: 10,
        refVoucherId: 'BH0001', items: [it('SP01', 2, 315000)] },
      { id: 'TN0001', type: 'purchase_return', date: '2026-03-03', partnerId: 'NCC01', paymentMethod: '331', taxRate: 10,
        items: [it('SP02', 10, 18333.33)] },
      { id: 'PT0001', type: 'receipt', date: '2026-02-20', partnerId: 'KH01', description: 'Thu tiền hàng HĐ BH0001',
        entries: [e('112', '131', 4000000)] },
      { id: 'PT0002', type: 'receipt', date: '2026-03-31', partnerId: 'KH02', description: 'Khách ứng trước',
        entries: [e('111', '131', 1500000.75)] },
      { id: 'PC0001', type: 'payment', date: '2026-02-05', partnerId: 'NCC01', description: 'Trả nợ nhà cung cấp',
        entries: [e('331', '112', 7700000)] },
      { id: 'PC0002', type: 'payment', date: '2026-02-29', description: 'Chi tiếp khách (ngày 29/02 không có thật: bẫy ngày)', entries: [e('642', '111', 1234567)] },
      { id: 'PC0003', type: 'payment', date: '2026-03-15', partnerId: 'NH01', description: 'Phí chuyển khoản',
        entries: [e('6427', '112', 11000)] },
      { id: 'KK0001', type: 'inventory_adjust', date: '2026-03-20', items: [it('sp03', 3, 4583.33, { adjustDir: 'out', cogsUnit: 4500 })] },
      { id: 'KK0002', type: 'inventory_adjust', date: '2026-03-21', items: [it('SP01', 1, 241500, { adjustDir: 'in' })] },
      { id: 'KT0001', type: 'general_journal', date: '2026-01-15', description: 'Góp thêm vốn',
        entries: [e('112', '4111', 50000000)] },
      { id: 'BG0001', type: 'sales_quotation', date: '2026-03-25', partnerId: 'KH03', taxRate: 10, items: [it('SP01', 50, 300000)] },
      { id: 'DH0001', type: 'purchase_order', date: '2026-03-26', partnerId: 'NCC01', taxRate: 10, items: [it('SP02', 500, 18000)] }
    ]
  };
}

function withPayroll(st) {
  const { computePayrollLine } = core('payroll-calc.js');
  const lines = (period, payDate) => [['NV01', 18500000], ['NV02', 9000000], ['NV03', 4000000]]
    .map(([employeeId, gross]) => computePayrollLine(st, { employeeId, gross, allowancesTaxFree: 730000 }, payDate, period));
  st.payrolls.push({ id: '2026-01', period: '2026-01', payDate: '2026-02-05', lines: lines('2026-01', '2026-02-05') });
  st.payrolls.push({ id: '2026-03', period: '2026-03', payDate: '2026-03-31', lines: lines('2026-03', '2026-03-31') });
  return st;
}

const BOOKS = [withPayroll(book('TT99')), withPayroll(book('TT133'))];

// Arguments by parameter name, for the generic pass. A function with any other parameter is left to EXTRA.
const ARG_BY_NAME = {
  st: s => s, stateObj: s => s, sourceState: s => s, targetState: s => s, currentState: s => s,
  from: () => '2026-01-01', fromDate: () => '2026-01-01', to: () => '2026-03-31', toDate: () => '2026-03-31',
  date: () => '2026-02-29', payDate: () => '2026-03-31', todayISO: () => '2026-03-15',
  month: () => '2026-02', period: () => '2026-03', year: () => 2026, quarter: () => 1, q: () => 1,
  acctCode: () => '131', code: () => '331', partnerId: () => 'KH01', std: s => s.accountingStandard,
  standard: s => s.accountingStandard
};

function params(src, name) {
  const m = src.match(new RegExp(`function ${name}\\s*\\(([^)]*)\\)`));
  if (!m) return null;
  return m[1].split(',').map(p => p.trim()).filter(Boolean).map(p => p.replace(/\s*=.*$/, ''));
}

function generic() {
  const calls = new Map(DOMAIN_FILES.map(f => [f, []]));
  DOMAIN_FILES.forEach(file => {
    const src = fs.readFileSync(path.join(coreDir, file), 'utf8');
    Object.entries(core(file)).forEach(([name, fn]) => {
      if (typeof fn !== 'function') return;
      const ps = params(src, name);
      if (!ps || !ps.length || !ps.every(p => ARG_BY_NAME[p]) || !ps.some(p => ARG_BY_NAME[p].length)) return;
      BOOKS.forEach(st => calls.get(file).push({ fn: name, args: ps.map(p => ARG_BY_NAME[p](st)) }));
    });
  });
  return calls;
}

function extra() {
  const [tt99, tt133] = BOOKS;
  const { cloudSyncGetRowDef } = core('sync-core.js');
  const payroll = tt99.payrolls[1];
  const lockedAtMonthEnd = { ...tt99, lockedThrough: '2026-02-28' };
  const provisioned = { ...tt99, vouchers: [...tt99.vouchers, { id: 'DP2026', type: 'general_journal', date: '2026-12-31', provisionYear: 2026, entries: [e('6426', '2293', 1500000)] }] };
  const depreciated = { ...tt99, vouchers: [...tt99.vouchers, { id: 'KH-2026-02', type: 'general_journal', date: '2026-02-28', depMonth: '2026-02', entries: [e('6424', '2141', 833333)] }] };
  return {
    'month-close.js': [
      ...['2026-02', '2028-02', '2026-12', '2026-01'].map(m => ({ fn: 'monthBounds', args: [m] })),
      ...[['2026-01', -1], ['2026-12', 1], ['2026-03', -14], ['2026-02', 0]].map(args => ({ fn: 'addMonths', args })),
      ...['2026-01', '2026-12'].map(m => ({ fn: 'monthLabel', args: [m] })),
      { fn: 'pickCloseMonth', args: [tt99, '2026-03-15'] },
      { fn: 'pickCloseMonth', args: [lockedAtMonthEnd, '2026-03-15'] },
      { fn: 'pickCloseMonth', args: [{ ...tt99, lockedThrough: '' }, '2026-01-01'] },
      { fn: 'isLockedThrough', args: [tt99, '2026-01'] },
      { fn: 'isLockedThrough', args: [tt99, '2026-02'] },
      { fn: 'computeMonthCloseSteps', args: [tt133, '2026-02'] },
      { fn: 'computeMonthCloseSteps', args: [provisioned, '2026-12'] },
      { fn: 'computeMonthCloseSteps', args: [depreciated, '2026-02'] },
      { fn: 'summarizeMonthClose', args: [[{ status: 'done' }, { status: 'na' }, { status: 'todo' }]] },
      { fn: 'summarizeMonthClose', args: [[{ status: 'done' }, { status: 'na' }]] },
      { fn: 'depreciationStatus', args: [depreciated, '2026-02'] },
      { fn: 'provisionStatus', args: [provisioned, 2026] }
    ],
    'payroll-calc.js': [
      { fn: 'computePayrollLine', args: [tt99, { employeeId: 'NV01', gross: 18500000, allowancesTaxFree: 730000 }, '2026-03-31', '2026-03'] },
      { fn: 'computePayrollLine', args: [tt133, { employeeId: 'NV03', gross: 4000000, allowancesTaxFree: 0 }, '2026-01-31', '2026-01'] },
      { fn: 'payrollLinesPaidBetween', args: [tt99, '2026-01-01', '2026-03-31'] },
      { fn: 'payrollLinesPaidBetween', args: [tt99, '2026-03-01', '2026-03-30'] },
      { fn: 'findPayrollEmployee', args: [tt99, 'NV02'] },
      { fn: 'findPayrollEmployee', args: [tt99, 'NV99'] },
      { fn: 'payrollQuarterSummaryAoa', args: [tt99, 2026, 1] },
      { fn: 'payrollQuarterSummaryAoa', args: [tt133, 2026, 2] },
      { fn: 'payrollAnnualSettlementAoa', args: [tt99, 2026] },
      { fn: 'payrollSheetAoa', args: [payroll] }
    ],
    'reports-core.js': [
      { fn: 'trialBalanceRows', args: [tt99] },
      { fn: 'trialBalanceRows', args: [tt133] },
      { fn: 'journalReportRows', args: [tt99, '2026-02'] },
      { fn: 'journalReportRows', args: [tt99, ''] },
      { fn: 'ledgerReportRows', args: [tt99, '131'] },
      { fn: 'ledgerReportRows', args: [tt133, '111'] },
      { fn: 'reportOpeningBalance', args: [tt99, '331'] }
    ],
    'sync-core.js': ['p_SP01', 'part_KH01', 'v_BH0001', 'pay_2026-01', 'emp_NV01'].map(rowId => ({
      fn: 'cloudSyncGetEntityIdFromRowId', args: [rowId, cloudSyncGetRowDef(rowId)]
    })).filter(c => c.args[1])
  };
}

function cases() {
  const calls = generic();
  Object.entries(extra()).forEach(([file, list]) => calls.get(file).push(...list));
  const files = new Map();
  calls.forEach((list, file) => {
    const lines = [...new Set(list.map(c => JSON.stringify(c)))];
    if (lines.length) files.set(`${file}.cases.jsonl`, lines.join('\n') + '\n');
  });
  return files;
}

if (require.main === module) {
  const files = cases();
  const ours = n => n.endsWith('.cases.jsonl');
  if (process.argv.includes('--check')) {
    const stale = [...files.keys()].filter(n => {
      const p = path.join(outDir, n);
      return !fs.existsSync(p) || fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== files.get(n);
    });
    if (fs.existsSync(outDir)) fs.readdirSync(outDir).filter(n => ours(n) && !files.has(n)).forEach(n => stale.push(n));
    if (stale.length) { console.error(`core/rust/inputs is stale, run node scripts/core-cases.js: ${stale.join(', ')}`); process.exit(1); }
    console.log('core/rust/inputs/*.cases.jsonl match scripts/core-cases.js');
  } else {
    fs.mkdirSync(outDir, { recursive: true });
    fs.readdirSync(outDir).filter(n => ours(n) && !files.has(n)).forEach(n => fs.unlinkSync(path.join(outDir, n)));
    files.forEach((content, n) => fs.writeFileSync(path.join(outDir, n), content));
    files.forEach((content, n) => console.log(`${n}: ${content.split('\n').filter(Boolean).length} cases`));
  }
}

module.exports = { cases };
