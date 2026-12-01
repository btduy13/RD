'use strict';
// Tồn kho và giá vốn sau khi tính lại: so bản mới với bản cũ trên cùng dữ liệu. Đọc trước và sau recalculateAccounting(false).
module.exports = async (qc) => qc.js(`(() => {
  const snap = () => {
    const prods = state.products || [];
    const roon = prods.find(p => p.id === 'ROON58') || {};
    const sumStock = prods.reduce((s, p) => s + (Number(p.stock) || 0), 0);
    const sumValue = prods.reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.avgCost) || 0), 0);
    const sellable = prods.filter(p => Number(p.stock) >= 3 && Number(p.avgCost) > 0 && p.id).length;
    const t = (code) => { try { const x = getAccountTurnover(state, code, '', ''); return Math.round(x.closeDebit - x.closeCredit); } catch (e) { return null; } };
    return { roonStock: roon.stock, roonAvg: roon.avgCost, sumStock: Math.round(sumStock), sumValue: Math.round(sumValue), sellable, tk156: t('156'), tk632: t('632'), tk131: t('131'), tk111: t('111') };
  };
  const before = snap();
  recalculateAccounting(false);
  const after = snap();
  recalculateAccounting(false);
  const again = snap();
  return { summary: { before, after, again, stableAfterRecalc: JSON.stringify(after) === JSON.stringify(again) } };
})()`);
