'use strict';
// Trên CSDL harness đang mở: (1) xóa tài khoản trùng QC_DELETE_USER (giữ tài khoản gốc), (2) cân số dư đầu kỳ bằng công cụ
// của app (applyOpeningBalancePlug: 334/338/3331 có chứng từ, phần còn lại vào 4211, không đổi 131/331), (3) lưu qua
// đường chuẩn, (4) chứng minh công nợ từng đối tác, KPI công nợ và sổ 131/331 không đổi; số dư đầu kỳ cân.
const deleteUser = process.env.QC_DELETE_USER || 'nhung\\';
const keepUser = process.env.QC_KEEP_USER || 'nhung';

module.exports = async (qc) => qc.js(`(async () => {
  const today = getLocalDateString();
  const debtsMap = () => {
    const m = {};
    (calculatePartnerDebts() || []).forEach(d => { const p = getDebtKpiParts(d); m[d.id] = [Math.round(p.receivable), Math.round(p.payable), Math.round(p.overpaid || 0), Math.round(p.supplierReceivable || 0)]; });
    return m;
  };
  const ledger = code => { const t = getAccountTurnover(state, code, '', ''); return Math.round((t.closeDebit - t.closeCredit) * 100) / 100; };
  const kpiTotals = m => Object.values(m).reduce((s, v) => ({ rec: s.rec + v[0], pay: s.pay + v[1] }), { rec: 0, pay: 0 });
  recalculateAccounting(false);

  const before = {
    users: (state.users || []).map(u => ({ username: u.username, name: u.name, role: u.role })),
    opening: openingBalanceTotals(), plug: computeOpeningBalancePlug(),
    debts: debtsMap(), ledger131: ledger('131'), ledger331: ledger('331'), ledger4211: ledger('4211'),
    vouchers: state.vouchers.length, partners: (state.partners || []).length
  };

  // (1) Xóa tài khoản trùng như deleteUser trong app (auth.js), không xóa tài khoản đang đăng nhập.
  const target = (state.users || []).find(u => u.username === ${JSON.stringify(deleteUser)});
  const keep = (state.users || []).find(u => u.username === ${JSON.stringify(keepUser)});
  let userResult = 'not-found';
  if (target && keep && !(window.currentUser && window.currentUser.username === target.username)) {
    state.users = state.users.filter(u => u.username !== ${JSON.stringify(deleteUser)});
    if (typeof logUserAction === 'function') logUserAction('Xóa tài khoản', 'Đã xóa tài khoản trùng: ' + ${JSON.stringify(deleteUser)} + ' (giữ ' + ${JSON.stringify(keepUser)} + ')');
    userResult = 'deleted';
  } else if (target && !keep) userResult = 'skipped: tài khoản gốc không có';

  // (2) Cân số dư đầu kỳ: hộp xác nhận của app được chấp nhận tự động (người dùng đã yêu cầu).
  const origConfirm = window.showConfirmModal;
  window.showConfirmModal = async () => true;
  let plugApplied = false;
  try { plugApplied = await applyOpeningBalancePlug(); } finally { window.showConfirmModal = origConfirm; }

  // (3) Lưu (applyOpeningBalancePlug đã gọi saveStateAndSyncVoucher; lưu thêm phần xóa tài khoản).
  await saveStateSync();
  await new Promise(r => setTimeout(r, 1500));

  recalculateAccounting(false);
  const after = {
    users: (state.users || []).map(u => ({ username: u.username, name: u.name, role: u.role })),
    opening: openingBalanceTotals(), debts: debtsMap(),
    ledger131: ledger('131'), ledger331: ledger('331'), ledger4211: ledger('4211'),
    vouchers: state.vouchers.length, partners: (state.partners || []).length
  };
  const changedPartners = Object.keys(before.debts).filter(id => JSON.stringify(before.debts[id]) !== JSON.stringify(after.debts[id]));
  return { summary: {
    userResult, plugApplied, plugLines: before.plug.lines.map(l => ({ account: l.account, side: l.side, amount: l.amount })),
    openingBefore: before.opening, openingAfter: after.opening,
    usersBefore: before.users.map(u => u.username), usersAfter: after.users.map(u => u.username + ':' + u.role),
    debtKpiBefore: kpiTotals(before.debts), debtKpiAfter: kpiTotals(after.debts), partnersWithChangedDebt: changedPartners.length,
    ledger131: [before.ledger131, after.ledger131], ledger331: [before.ledger331, after.ledger331], ledger4211: [before.ledger4211, after.ledger4211],
    vouchers: [before.vouchers, after.vouchers], partners: [before.partners, after.partners]
  } };
})()`);
