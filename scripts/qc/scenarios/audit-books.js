'use strict';
// Mảng "books" của đội đối chiếu: Bảng CĐPS, toàn vẹn chứng từ, B01 cân, B02 = computeProfitLoss = CĐPS = KPI Tổng quan.
// Dùng chung bộ kiểm của data-audit.js rồi lọc đúng mảng, để một nguồn số liệu duy nhất.
const fullAudit = require('./data-audit.js');

const MINE = /^(TB-|ABT-|VCH-|B02-|DASH-|CLOSE-)|^B01-[^-]+-BALANCE$/;
const KEEP_DETAILS = ['trialBalanceRowCount', 'trialVsLedgerBad', 'entryCount', 'entriesNoDebit', 'entriesNoCredit',
  'entriesBadAmount', 'entriesZeroAmount', 'salesTotalMismatch', 'purchaseTotalMismatch', 'duplicateVoucherIds',
  'postableWithoutEntries', 'dashboardSeries', 'dashboardSeries2025', 'dashboardSeriesMismatch',
  'dashboardSeriesMismatch_2025', 'dashboardSeriesMismatch_2026', 'dashboardKpis', 'health',
  'trialVsAccountTableGroups', 'closeNotYetDue',
  'closeResidual_2025-12-31', 'closeResidual_2026-12-31', 'b01_full', 'b01_2025', 'b01_2026Q1', 'b01_2026Q2', 'b01_2026Q3', 'b01_2026Q4'];

module.exports = async (qc) => {
  const all = await fullAudit(qc);
  const checks = (all.checks || []).filter(c => MINE.test(c.id));
  const details = {};
  KEEP_DETAILS.forEach(k => { if (all.details && all.details[k] !== undefined) details[k] = all.details[k]; });
  return {
    slice: 'books',
    meta: all.meta,
    summary: {
      total: checks.length,
      pass: checks.filter(c => c.pass === true).length,
      fail: checks.filter(c => c.pass === false).length,
      skipped: checks.filter(c => c.pass === null).length,
      failIds: checks.filter(c => c.pass === false).map(c => c.id)
    },
    checks,
    details,
    // Số của mảng khác giữ lại để bàn giao, không tính vào kết quả mảng books.
    otherSlices: (all.checks || []).filter(c => !MINE.test(c.id)).map(c => ({ id: c.id, delta: c.delta, pass: c.pass }))
  };
};
