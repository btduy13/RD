'use strict';
// Kiểm chứng các khẳng định sẽ bàn giao cho mảng khác (đo thật, không suy đoán). Chỉ đọc.
module.exports = async (qc) => qc.js(`(() => {
  const D = {};
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  recalculateAccounting(false);
  const st = state;

  // ---- 1. Dòng hàng mã lạ: SỐ TIỀN theo từng loại chứng từ (không chỉ số dòng) ----
  const known = new Set((st.products || []).map(p => p && String(p.id)));
  const byType = {};
  (st.vouchers || []).forEach(v => {
    if (!v || !Array.isArray(v.items)) return;
    v.items.forEach(it => {
      if (!it || !stockDirection(v.type, it)) return;
      if (known.has(String(it.productId))) return;
      const o = byType[v.type] || (byType[v.type] = { type: v.type, lines: 0, amount: 0 });
      o.lines++; o.amount += Number(it.amount) || 0;
    });
  });
  D.unknownProductByType = Object.keys(byType).map(k => ({ ...byType[k], amount: r2(byType[k].amount) }));

  // ---- 2. Chênh lệch 156 trên chứng từ BÁN: liệt kê đủ, không chỉ đoán ----
  const purchasePrices = lastPurchasePrices(st.vouchers);
  const bal = new Map();
  (st.products || []).forEach(p => { if (p && p.id != null) bal.set(String(p.id), stockOpening(p, purchasePrices.get(String(p.id)))); });
  const salesGapRows = [], zeroDropRows = [];
  let salesGapTotal = 0;
  [...(st.vouchers || [])].sort(compareVouchersForAccounting).forEach(v => {
    if (!v) return;
    let prodDelta = 0;
    (Array.isArray(v.items) ? v.items : []).forEach(item => {
      if (!item) return;
      const b = bal.get(String(item.productId));
      if (!b) return;
      const before = Number(b.totalValue) || 0, beforeStock = b.stock;
      const dir = stockDirection(v.type, item);
      const r = applyStockItem(b, v.type, item);
      if (!r) return;
      prodDelta += (Number(b.totalValue) || 0) - before;
      const vatInCost = (v.type === "purchase" || v.type === "purchase_return") ? Number(item.vatInCost) || 0 : 0;
      const raw = before + (dir > 0 ? r.value : -(r.value + vatInCost));
      if (b.stock === 0 && Math.abs(raw) > 0.5 && !(dir > 0 && beforeStock < 0)) zeroDropRows.push({ voucher: v.id, date: v.date, type: v.type, product: item.productId, dropped: r2(raw) });
    });
    if (v.type !== "sales") return;
    let ledgerDelta = 0;
    (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
      if (!e) return;
      const a = Number(e.amount) || 0;
      if (String(e.debit == null ? "" : e.debit).trim().indexOf("156") === 0) ledgerDelta += a;
      if (String(e.credit == null ? "" : e.credit).trim().indexOf("156") === 0) ledgerDelta -= a;
    });
    const g = ledgerDelta - prodDelta;
    if (Math.abs(g) > 1) { salesGapTotal += g; salesGapRows.push({ id: v.id, date: v.date, ledger: r2(ledgerDelta), products: r2(prodDelta), gap: r2(g), items: (v.items || []).length }); }
  });
  const zeroDropOnSales = zeroDropRows.filter(x => x.type === "sales");
  D.salesInventoryGap = { vouchers: salesGapRows.length, total: r2(salesGapTotal), rows: salesGapRows,
    zeroDropEvents: zeroDropRows.length, zeroDropTotal: r2(zeroDropRows.reduce((s, x) => s + x.dropped, 0)),
    zeroDropOnSales: zeroDropOnSales.length, zeroDropOnSalesTotal: r2(zeroDropOnSales.reduce((s, x) => s + x.dropped, 0)), zeroDropRows };

  // ---- 3. 98 sản phẩm totalValue ≠ stock×avgCost: bao nhiêu do tồn âm? ----
  const tv = (st.products || []).map(p => ({ id: p.id, stock: Number(p.stock) || 0, avgCost: Number(p.avgCost) || 0,
    totalValue: Number(p.totalValue) || 0, delta: Math.round(((Number(p.totalValue) || 0) - (Number(p.stock) || 0) * (Number(p.avgCost) || 0)) * 100) / 100 }))
    .filter(x => Math.abs(x.delta) > 1);
  D.totalValueMismatch = { count: tv.length, sumDelta: r2(tv.reduce((s, x) => s + x.delta, 0)),
    negativeStock: tv.filter(x => x.stock < 0).length, zeroStock: tv.filter(x => x.stock === 0).length, positiveStock: tv.filter(x => x.stock > 0).length,
    positiveStockRows: tv.filter(x => x.stock > 0).slice(0, 10) };

  // ---- 4. 161.631.037 đ đọc lại 331→131: có nằm trong 110 phiếu của công cụ sửa TK đối ứng không? ----
  const fixRows = (typeof computeCashAccountFixSuggestions === "function") ? computeCashAccountFixSuggestions() : [];
  const fixIds = new Set(fixRows.map(r => r && (r.id || r.voucherId)).filter(Boolean));
  const resolver = createVoucherPartnerResolver(st.partners);
  const all = calculatePartnerDebts("", "");
  const reclassPids = new Set(all.filter(d => Math.abs(Number(d.customerPayment331As131) || 0) > 0).map(d => d.id));
  let payTo331Amount = 0, payTo331Count = 0, inFixTool = 0, inFixToolAmount = 0;
  const notInTool = [];
  (st.vouchers || []).forEach(v => {
    if (!v || v.type !== "payment" || !Array.isArray(v.entries)) return;
    const pid = resolver(v) || v.partnerId;
    if (!reclassPids.has(pid)) return;
    const amt = v.entries.reduce((s, e) => s + (e && String(e.debit == null ? "" : e.debit).trim().indexOf("331") === 0 ? (Number(e.amount) || 0) : 0), 0);
    if (!amt) return;
    payTo331Count++; payTo331Amount += amt;
    if (fixIds.has(v.id)) { inFixTool++; inFixToolAmount += amt; }
    else if (notInTool.length < 10) notInTool.push({ id: v.id, date: v.date, partnerId: pid, amount: r2(amt) });
  });
  D.reclassVsFixTool = { fixToolRows: fixRows.length, reclassPartners: reclassPids.size,
    paymentVouchersOn331: payTo331Count, paymentAmountOn331: r2(payTo331Amount),
    coveredByFixTool: inFixTool, coveredAmount: r2(inFixToolAmount), notCoveredSample: notInTool,
    fixToolRowKeys: fixRows.length ? Object.keys(fixRows[0]) : [] };

  // ---- 5. 53 đối tác lệch remainingDebt: có phải do đọc lại 331→131 không? ----
  const openMap = st.partnerOpeningBalances || {};
  const DT = { sales: 1, sales_return: 1 };
  const remBy = Object.create(null);
  (st.vouchers || []).forEach(v => {
    if (!v || !DT[v.type]) return;
    const pid = resolver(v) || v.partnerId;
    if (!pid) return;
    remBy[pid] = (remBy[pid] || 0) + (Number(v.remainingDebt) || 0);
  });
  const rows = [];
  all.forEach(d => {
    if (!d || d.type === "unmatched") return;
    const op = openMap[d.id];
    if (op && ((Number(op.debit) || 0) || (Number(op.credit) || 0))) return;
    const k = getDebtKpiParts(d);
    const arNet = k.receivable - k.overpaid;
    if (!(arNet > 0)) return;
    const gap = Math.round((arNet - (remBy[d.id] || 0)) * 100) / 100;
    if (Math.abs(gap) <= 1) return;
    const recl = Number(d.customerPayment331As131) || 0;
    rows.push({ id: d.id, name: d.name, closing: r2(arNet), remaining: r2(remBy[d.id] || 0), gap, reclass: r2(recl),
      explainedByReclass: Math.abs(gap - recl) <= 1, gapNegative: gap < 0 });
  });
  D.remainingGapVsReclass = { partners: rows.length, sumGap: r2(rows.reduce((s, x) => s + x.gap, 0)),
    explainedByReclass: rows.filter(x => x.explainedByReclass).length,
    withZeroReclass: rows.filter(x => !x.reclass).length,
    gapNegative: rows.filter(x => x.gapNegative).length,
    rows: rows.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 20) };

  // ---- 6. Sổ quỹ có cột số dư lũy kế không? ----
  const head = document.querySelector("#cash-table-body") ? (document.querySelector("#cash-table-body").closest("table") || {}) : {};
  const ths = head.querySelectorAll ? [...head.querySelectorAll("thead th")].map(x => x.innerText.trim()) : [];
  D.cashTableColumns = ths;

  return D;
})()`);
