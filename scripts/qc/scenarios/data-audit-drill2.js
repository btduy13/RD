'use strict';
// Bóc tách chênh lệch TK 156 ↔ giá trị kho theo từng chứng từ, và công nợ FIFO. Chỉ đọc.
module.exports = async (qc) => qc.js(`(() => {
  const D = {};
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  recalculateAccounting(false);
  const st = state;

  // ---- A. 156 sổ cái vs giá trị kho, theo từng chứng từ ----
  const prods = st.products || [];
  const purchasePrices = lastPurchasePrices(st.vouchers);
  const bal = new Map();
  prods.forEach(p => { if (p && p.id != null) bal.set(String(p.id), stockOpening(p, purchasePrices.get(String(p.id)))); });
  let openProd = 0; bal.forEach(b => { openProd += Number(b.totalValue) || 0; });

  const byType = {};
  const worst = [];
  const sorted = [...(st.vouchers || [])].sort(compareVouchersForAccounting);
  let missingProductAmount = 0, missingProductItems = 0;
  sorted.forEach(v => {
    if (!v) return;
    let prodDelta = 0;
    (Array.isArray(v.items) ? v.items : []).forEach(item => {
      if (!item) return;
      const b = bal.get(String(item.productId));
      if (!b) { if (stockDirection(v.type, item)) { missingProductItems++; missingProductAmount += Number(item.amount) || 0; } return; }
      const before = Number(b.totalValue) || 0;
      applyStockItem(b, v.type, item);
      prodDelta += (Number(b.totalValue) || 0) - before;
    });
    let ledgerDelta = 0;
    (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
      if (!e) return;
      const a = Number(e.amount) || 0;
      if (String(e.debit == null ? "" : e.debit).trim().indexOf("156") === 0) ledgerDelta += a;
      if (String(e.credit == null ? "" : e.credit).trim().indexOf("156") === 0) ledgerDelta -= a;
    });
    if (!prodDelta && !ledgerDelta) return;
    const t = byType[v.type] || (byType[v.type] = { type: v.type, ledger: 0, products: 0, vouchers: 0, mismatched: 0, gap: 0 });
    t.ledger += ledgerDelta; t.products += prodDelta; t.vouchers++;
    const g = ledgerDelta - prodDelta;
    if (Math.abs(g) > 1) { t.mismatched++; t.gap += g; worst.push({ id: v.id, date: v.date, type: v.type, ledger: r2(ledgerDelta), products: r2(prodDelta), gap: r2(g), items: (v.items || []).length, entries: (v.entries || []).length }); }
  });
  worst.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
  let replay = 0; bal.forEach(b => { replay += Number(b.totalValue) || 0; });
  const ibv = (st.initialBalances || {})["156"];
  const ob156 = ibv ? ((ibv.type === "credit" ? -1 : 1) * (Number(ibv.balance) || 0)) : 0;
  const t156 = getAccountTurnover(st, "156", "", "");
  D.inv156 = {
    openingLedger: r2(ob156), openingProducts: r2(openProd), openingGap: r2(ob156 - openProd),
    ledgerClose: r2(t156.closeDebit - t156.closeCredit), productsClose: r2(prods.reduce((s, p) => s + (Number(p.totalValue) || 0), 0)), replayClose: r2(replay),
    movementGapTotal: r2(Object.keys(byType).reduce((s, k) => s + byType[k].gap, 0)),
    byType: Object.keys(byType).map(k => ({ type: k, ledger: r2(byType[k].ledger), products: r2(byType[k].products), gap: r2(byType[k].ledger - byType[k].products), vouchers: byType[k].vouchers, mismatched: byType[k].mismatched })),
    mismatchedVouchers: worst.length, worst: worst.slice(0, 25),
    missingProductItems, missingProductAmount: r2(missingProductAmount)
  };

  // ---- B. Công nợ FIFO: đối tác KHÔNG có số dư đầu kỳ thì Σ remainingDebt phải bằng số dư cuối ----
  const all = calculatePartnerDebts("", "");
  const openMap = st.partnerOpeningBalances || {};
  const remByPartner = Object.create(null);
  const resolver = createVoucherPartnerResolver(st.partners);
  const DT = { sales: 1, purchase: 1, sales_return: 1, purchase_return: 1 };
  (st.vouchers || []).forEach(v => {
    if (!v || !DT[v.type]) return;
    const pid = resolver(v) || v.partnerId;
    if (!pid) return;
    const o = remByPartner[pid] || (remByPartner[pid] = { ar: 0, ap: 0 });
    const rd = Number(v.remainingDebt) || 0;
    if (v.type === "sales" || v.type === "sales_return") o.ar += rd; else o.ap += rd;
  });
  let noOpenCount = 0, noOpenBadAr = 0, noOpenBadAp = 0, sumGapAr = 0, sumGapAp = 0;
  const badRows = [];
  all.forEach(d => {
    if (!d || d.type === "unmatched") return;
    const op = openMap[d.id];
    if (op && ((Number(op.debit) || 0) || (Number(op.credit) || 0))) return;
    noOpenCount++;
    const k = getDebtKpiParts(d);
    const rem = remByPartner[d.id] || { ar: 0, ap: 0 };
    const gapAr = Math.round(((k.receivable - k.overpaid) - rem.ar) * 100) / 100;
    const gapAp = Math.round(((k.payable - k.supplierReceivable) - rem.ap) * 100) / 100;
    if (Math.abs(gapAr) > 1) { noOpenBadAr++; sumGapAr += gapAr; }
    if (Math.abs(gapAp) > 1) { noOpenBadAp++; sumGapAp += gapAp; }
    if (Math.abs(gapAr) > 1 || Math.abs(gapAp) > 1) badRows.push({ id: d.id, name: d.name, type: d.declaredType || d.type,
      kpiAr: r2(k.receivable - k.overpaid), remAr: r2(rem.ar), gapAr: gapAr, kpiAp: r2(k.payable - k.supplierReceivable), remAp: r2(rem.ap), gapAp: gapAp });
  });
  badRows.sort((a, b) => (Math.abs(b.gapAr) + Math.abs(b.gapAp)) - (Math.abs(a.gapAr) + Math.abs(a.gapAp)));
  D.remainingDebtNoOpening = { partnersWithoutOpening: noOpenCount, badAr: noOpenBadAr, badAp: noOpenBadAp,
    sumGapAr: r2(sumGapAr), sumGapAp: r2(sumGapAp), top: badRows.slice(0, 15) };

  // ---- C. Số dư đầu kỳ 156: so với Σ initialStock × initialCost ----
  let sumInit = 0, prodsNoInit = 0;
  prods.forEach(p => { if (p.initialStock === undefined) prodsNoInit++; sumInit += (Number(p.initialStock) || 0) * (Number(p.initialCost) || 0); });
  D.openingInventory = { initialBalances156: r2(ob156), sumInitialStockXCost: r2(sumInit), gap: r2(ob156 - sumInit), productsWithoutInitialStock: prodsNoInit };

  return D;
})()`);
