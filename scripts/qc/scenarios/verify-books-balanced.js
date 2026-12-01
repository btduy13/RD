'use strict';
// Sau khi nạp lại CSDL: tài khoản người dùng, số dư đầu kỳ cân, B01 cân, Bảng CĐPS cân, công nợ KPI.
module.exports = async (qc) => qc.js(`(() => {
  recalculateAccounting(false);
  const out = { users: (state.users || []).map(u => u.username + ':' + u.role + (u.mustChangePassword ? ':mustChange' : '')),
    vouchers: state.vouchers.length, partners: (state.partners || []).length, opening: openingBalanceTotals() };
  try {
    const tb = calculateTrialBalance();
    const rows = Array.isArray(tb) ? tb : (tb.rows || tb.trialRows || []);
    const sum = k => Math.round(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));
    out.trialBalance = { openDebit: sum('openDebit'), openCredit: sum('openCredit'), closeDebit: sum('closeDebit'), closeCredit: sum('closeCredit'), keys: rows[0] ? Object.keys(rows[0]).slice(0, 12) : [] };
  } catch (e) { out.trialBalanceError = String(e.message || e); }
  try {
    const bs = buildBalanceSheet(state, getLocalDateString());
    out.b01 = { totalAssets: bs.totalAssets, totalSources: bs.totalSources, keys: Object.keys(bs).slice(0, 15) };
  } catch (e) { out.b01Error = String(e.message || e); }
  const debts = calculatePartnerDebts() || [];
  out.debtKpi = debts.reduce((s, d) => { const p = getDebtKpiParts(d); return { rec: s.rec + p.receivable, pay: s.pay + p.payable }; }, { rec: 0, pay: 0 });
  return { summary: out };
})()`);
