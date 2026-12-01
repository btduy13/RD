'use strict';
// Chỉ đọc: công nợ hiện tại (131/331), công nợ đầu kỳ bàn giao theo đối tác, và số dư đầu kỳ theo tài khoản (vì sao lệch).
module.exports = async (qc) => qc.js(`(() => {
  recalculateAccounting(false);
  const std = state.accountingStandard;
  const ib = state.initialBalances || {};
  const signed = c => { const ob = getOpeningBalanceForAccount(ib, c, std); return (ob.type === 'credit' ? -1 : 1) * (Number(ob.balance) || 0); };
  const accounts = Object.keys(ib).filter(c => !isHiddenOpeningAlias(c, std)).map(c => ({ code: c, name: (ib[c] && ib[c].name) || '', signed: Math.round(signed(c)) }))
    .filter(a => a.signed !== 0).sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed));
  const pob = state.partnerOpeningBalances || {};
  let pDebit = 0, pCredit = 0, pCount = 0;
  Object.values(pob).forEach(o => { const d = Number(o && o.debit) || 0, c = Number(o && o.credit) || 0; if (d || c) pCount++; pDebit += d; pCredit += c; });
  const debts = calculatePartnerDebts() || [];
  let rec = 0, pay = 0, over = 0, supRec = 0, nRec = 0, nPay = 0;
  debts.forEach(d => { const p = getDebtKpiParts(d); rec += p.receivable; pay += p.payable; over += p.overpaid || 0; supRec += p.supplierReceivable || 0; if (p.receivable > 0) nRec++; if (p.payable > 0) nPay++; });
  const t = c => { const x = getAccountTurnover(state, c, '', ''); return { open: Math.round(x.openDebit - x.openCredit), close: Math.round(x.closeDebit - x.closeCredit) }; };
  const totals = openingBalanceTotals();
  return { summary: {
    today: getLocalDateString(),
    debtNow: { receivable: Math.round(rec), payable: Math.round(pay), customerOverpaid: Math.round(over), supplierPrepaid: Math.round(supRec), customersOwing: nRec, suppliersOwed: nPay },
    ledger: { '131': t('131'), '331': t('331') },
    partnerOpening: { partners: pCount, debit131: Math.round(pDebit), credit331: Math.round(pCredit) },
    openingByAccount: accounts.slice(0, 25),
    openingTotals: { debit: Math.round(totals.debit), credit: Math.round(totals.credit), difference: Math.round(totals.difference) }
  } };
})()`);
