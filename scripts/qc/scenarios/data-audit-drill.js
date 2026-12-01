'use strict';
// Bóc tách nguyên nhân từng chênh lệch tìm được ở data-audit.js. Chỉ đọc.
module.exports = async (qc) => qc.js(`(() => {
  const D = {};
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  recalculateAccounting(false);
  const st = state;
  const today = (typeof getLocalDateString === "function") ? getLocalDateString() : "2026-12-01";
  const net = (s, code, from, to) => { const t = getAccountTurnover(s, code, from || "", to || ""); return t.closeDebit - t.closeCredit; };

  // ---- 1. Số dư đầu kỳ: mã nào, chiều nào ----
  const ib = st.initialBalances || {};
  const obRows = Object.keys(ib).map(c => {
    const o = getOpeningBalanceForAccount(ib, c, st.accountingStandard);
    return { code: c, type: o.type, balance: r2(Number(o.balance) || 0), hidden: isHiddenOpeningAlias(c, st.accountingStandard) };
  }).filter(x => !x.hidden).sort((a, b) => b.balance - a.balance);
  D.openingBalances = obRows;
  D.openingTotals = {
    debit: r2(obRows.filter(x => x.type !== "credit").reduce((s, x) => s + x.balance, 0)),
    credit: r2(obRows.filter(x => x.type === "credit").reduce((s, x) => s + x.balance, 0))
  };

  // ---- 2. 3331 / 1331: phát sinh theo loại chứng từ ----
  const vatMove = {};
  (st.vouchers || []).forEach(v => {
    if (!v || !Array.isArray(v.entries)) return;
    const y = String(v.date || "").slice(0, 4);
    v.entries.forEach(e => {
      if (!e) return;
      const amt = Number(e.amount) || 0;
      ["3331", "1331"].forEach(g => {
        const d = String(e.debit == null ? "" : e.debit).trim().indexOf(g) === 0;
        const c = String(e.credit == null ? "" : e.credit).trim().indexOf(g) === 0;
        if (!d && !c) return;
        const k = g + "|" + v.type + "|" + y;
        vatMove[k] = vatMove[k] || { account: g, type: v.type, year: y, debit: 0, credit: 0, count: 0 };
        if (d) vatMove[k].debit += amt;
        if (c) vatMove[k].credit += amt;
        vatMove[k].count++;
      });
    });
  });
  D.vatMovementsByType = Object.keys(vatMove).map(k => {
    const x = vatMove[k]; return { account: x.account, type: x.type, year: x.year, debit: r2(x.debit), credit: r2(x.credit), count: x.count };
  }).sort((a, b) => (b.debit + b.credit) - (a.debit + a.credit));
  // Chỉ chứng từ thuộc tờ khai (bán / mua và hàng trả lại)
  const VATV = { sales: 1, sales_return: 1, purchase: 1, purchase_return: 1 };
  const stVatOnly = Object.assign({}, st, { initialBalances: {}, vouchers: (st.vouchers || []).filter(v => v && VATV[v.type]) });
  const v01 = computeVat01(st, "0000-01-01", "9999-12-31", {});
  const m3331 = getAccountTurnover(stVatOnly, "3331", "", ""), m1331 = getAccountTurnover(stVatOnly, "1331", "", "");
  D.vatVsDeclaration = {
    out_3331_onVatVouchers: r2(m3331.credit - m3331.debit), out_listSalesTax: r2(v01.list.sales.tax), out_decl35: v01.values["35"],
    in_1331_onVatVouchers: r2(m1331.debit - m1331.credit), in_listPurchaseTax: r2(v01.list.purchase.tax), in_decl24: v01.values["24"],
    salesGroups: Object.keys(v01.list.sales.groups).map(k => ({ rate: k, base: r2(v01.list.sales.groups[k].base), tax: r2(v01.list.sales.groups[k].tax), rows: v01.list.sales.groups[k].rows.length })),
    purchaseGroups: Object.keys(v01.list.purchase.groups).map(k => ({ rate: k, base: r2(v01.list.purchase.groups[k].base), tax: r2(v01.list.purchase.groups[k].tax), rows: v01.list.purchase.groups[k].rows.length }))
  };
  // hóa đơn mua có thuế nhưng vatBreakdown rỗng?
  let purchWithTax = 0, purchWithBreakdown = 0, salesWithTax = 0, salesWithBreakdown = 0;
  (st.vouchers || []).forEach(v => {
    if (!v) return;
    if (v.type === "purchase") { if ((Number(v.taxAmount) || 0) > 0) purchWithTax++; if (v.vatBreakdown && Object.keys(v.vatBreakdown).length) purchWithBreakdown++; }
    if (v.type === "sales") { if ((Number(v.taxAmount) || 0) > 0) salesWithTax++; if (v.vatBreakdown && Object.keys(v.vatBreakdown).length) salesWithBreakdown++; }
  });
  D.vatVoucherCounts = { purchWithTax, purchWithBreakdown, salesWithTax, salesWithBreakdown,
    purchases: (st.vouchers || []).filter(v => v && v.type === "purchase").length,
    sales: (st.vouchers || []).filter(v => v && v.type === "sales").length };

  // ---- 3. Kho: bóc tách chênh lệch TK156 ----
  const prods = st.products || [];
  const purchasePrices = lastPurchasePrices(st.vouchers);
  const balances = new Map();
  prods.forEach(p => { if (p && p.id != null) balances.set(String(p.id), stockOpening(p, purchasePrices.get(String(p.id)))); });
  let openingProductValue = 0;
  balances.forEach(b => { openingProductValue += Number(b.totalValue) || 0; });
  let lossAtZero = 0, zeroEvents = 0, adjustTotal = 0, itemsNoProduct = 0, itemsNoProductQty = 0;
  const zeroTop = [];
  const sorted = [...(st.vouchers || [])].sort(compareVouchersForAccounting);
  sorted.forEach(v => {
    if (!v || !Array.isArray(v.items)) return;
    v.items.forEach(item => {
      if (!item) return;
      const b = balances.get(String(item.productId));
      if (!b) { if (stockDirection(v.type, item)) { itemsNoProduct++; itemsNoProductQty += Number(item.qty) || 0; } return; }
      const before = { stock: b.stock, totalValue: b.totalValue };
      // bản sao để đo mất mát khi stock về 0 (applyStockItem ép totalValue = 0)
      const probe = { stock: b.stock, avgCost: b.avgCost, totalValue: b.totalValue, lastPurchasePrice: b.lastPurchasePrice };
      const dir = stockDirection(v.type, item);
      const r = applyStockItem(b, v.type, item);
      if (!r) return;
      adjustTotal += Number(r.adjust) || 0;
      // tái dựng totalValue trước khi bị ép
      const qty = Number(item.qty) || 0;
      const vatInCost = (v.type === "purchase" || v.type === "purchase_return") ? Number(item.vatInCost) || 0 : 0;
      const raw = probe.totalValue + (dir > 0 ? r.value : -(r.value + vatInCost));
      if (b.stock === 0 && Math.abs(raw) > 0.5 && !(dir > 0 && before.stock < 0)) {
        lossAtZero += raw; zeroEvents++;
        if (zeroTop.length < 20) zeroTop.push({ voucher: v.id, date: v.date, type: v.type, product: item.productId, dropped: r2(raw) });
      }
    });
  });
  let replayValue = 0;
  balances.forEach(b => { replayValue += Number(b.totalValue) || 0; });
  const sumTotalValue = prods.reduce((s, p) => s + (Number(p.totalValue) || 0), 0);
  const sumStockAvg = prods.reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.avgCost) || 0), 0);
  const l156 = net(st, "156", "", "");
  const ob156 = (ib["156"] ? ((ib["156"].type === "credit" ? -1 : 1) * (Number(ib["156"].balance) || 0)) : 0);
  const m156 = getAccountTurnover(st, "156", "", "");
  D.inventory = {
    ledger156: r2(l156), ledger156Opening: r2(ob156), ledger156Debit: r2(m156.debit), ledger156Credit: r2(m156.credit),
    productsTotalValue: r2(sumTotalValue), productsStockXAvg: r2(sumStockAvg), replayTotalValue: r2(replayValue),
    openingProductValue: r2(openingProductValue), openingGap: r2(ob156 - openingProductValue),
    lossAtZero: r2(lossAtZero), zeroEvents, adjustPostedTo632: r2(adjustTotal),
    itemsWithoutProduct: itemsNoProduct, itemsWithoutProductQty: r2(itemsNoProductQty),
    gapLedgerVsProducts: r2(l156 - sumTotalValue),
    gapExplainedBy: r2((ob156 - openingProductValue) + lossAtZero),
    zeroDropSamples: zeroTop
  };
  // chênh lệch totalValue vs stock*avgCost từng sản phẩm
  const tvBad = prods.map(p => ({ id: p.id, name: p.name, stock: p.stock, avgCost: p.avgCost, totalValue: r2(Number(p.totalValue) || 0),
    delta: r2((Number(p.totalValue) || 0) - (Number(p.stock) || 0) * (Number(p.avgCost) || 0)) }))
    .filter(x => Math.abs(x.delta) > 1).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  D.totalValueVsAvgCost = { count: tvBad.length, sumDelta: r2(tvBad.reduce((s, x) => s + x.delta, 0)), top: tvBad.slice(0, 15) };
  // tồn âm: đóng góp giá trị
  const negs = prods.filter(p => (Number(p.stock) || 0) < 0);
  D.negativeStockSummary = { count: negs.length, sumTotalValue: r2(negs.reduce((s, p) => s + (Number(p.totalValue) || 0), 0)),
    withZeroValue: negs.filter(p => !(Number(p.totalValue) || 0)).length,
    top: negs.map(p => ({ id: p.id, stock: p.stock, avgCost: p.avgCost, totalValue: p.totalValue }))
      .sort((a, b) => Math.abs(b.totalValue) - Math.abs(a.totalValue)).slice(0, 10) };

  // ---- 4. Công nợ: phiếu chi Nợ 331 đọc là Nợ 131 + remainingDebt ----
  const all = calculatePartnerDebts("", "");
  const reclass = all.filter(d => Math.abs(Number(d.customerPayment331As131) || 0) > 0)
    .map(d => ({ id: d.id, name: d.name, type: d.declaredType || d.type, amount: r2(Number(d.customerPayment331As131) || 0) }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  D.payment331As131 = { partners: reclass.length, total: r2(reclass.reduce((s, x) => s + x.amount, 0)), top: reclass.slice(0, 15) };
  const kpi = { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
  all.forEach(d => { const k = getDebtKpiParts(d); Object.keys(kpi).forEach(x => { kpi[x] += Number(k[x]) || 0; }); });
  const DT = { sales: "131", sales_return: "131", purchase: "331", purchase_return: "331" };
  let rem131 = 0, rem331 = 0, remNeg131 = 0, remNeg331 = 0, remNoPartner131 = 0, remNoPartner331 = 0;
  const partnerIds = new Set((st.partners || []).map(p => p && p.id));
  (st.vouchers || []).forEach(v => {
    const acc = v && DT[v.type];
    if (!acc) return;
    const rd = Number(v.remainingDebt) || 0;
    if (acc === "131") { rem131 += rd; if (rd < 0) remNeg131 += rd; if (!partnerIds.has(v.partnerId)) remNoPartner131 += rd; }
    else { rem331 += rd; if (rd < 0) remNeg331 += rd; if (!partnerIds.has(v.partnerId)) remNoPartner331 += rd; }
  });
  D.remainingDebt = {
    rem131: r2(rem131), rem131Negative: r2(remNeg131), rem131NoPartner: r2(remNoPartner131),
    rem331: r2(rem331), rem331Negative: r2(remNeg331), rem331NoPartner: r2(remNoPartner331),
    kpiReceivable: r2(kpi.receivable), kpiOverpaid: r2(kpi.overpaid), kpiPayable: r2(kpi.payable), kpiSupplierReceivable: r2(kpi.supplierReceivable),
    gap131_vs_receivableNet: r2(rem131 - (kpi.receivable - kpi.overpaid)),
    gap331_vs_payableNet: r2(rem331 - (kpi.payable - kpi.supplierReceivable))
  };

  // ---- 5. Thẻ KPI quỹ tiền (đọc đúng định dạng VN) ----
  if (typeof recalculateCashKpis === "function") {
    recalculateCashKpis();
    const parseVN = s => { if (s == null) return null; const t = String(s).replace(/[^0-9.,\\-]/g, "").replace(/\\./g, "").replace(/,/g, "."); const n = Number(t); return Number.isFinite(n) ? n : null; };
    const txt = id => { const el = document.getElementById(id); return el ? el.innerText : null; };
    const dom = { cash: parseVN(txt("cash-kpi-cash")), bank: parseVN(txt("cash-kpi-bank")), receipts: parseVN(txt("cash-kpi-receipts")), payments: parseVN(txt("cash-kpi-payments")) };
    const cashV = (st.vouchers || []).filter(v => v && (v.type === "receipt" || v.type === "payment" || (v.type && v.type.indexOf("escrow_") === 0)));
    const lt = calculateCashListTotals(cashV);
    const fund = { d111: 0, c111: 0, d112: 0, c112: 0 };
    cashV.forEach(v => (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
      if (!e) return; const a = Number(e.amount) || 0;
      const db = String(e.debit == null ? "" : e.debit).trim(), cr = String(e.credit == null ? "" : e.credit).trim();
      if (db.indexOf("111") === 0) fund.d111 += a; if (cr.indexOf("111") === 0) fund.c111 += a;
      if (db.indexOf("112") === 0) fund.d112 += a; if (cr.indexOf("112") === 0) fund.c112 += a;
    }));
    D.cash = { dom, ledger111: r2(net(st, "111", "", "")), ledger112: r2(net(st, "112", "", "")),
      listTotals: { receipts: r2(lt.receipts), payments: r2(lt.payments), count: cashV.length },
      fundMovements: { d111: r2(fund.d111), c111: r2(fund.c111), d112: r2(fund.d112), c112: r2(fund.c112) },
      deltaReceiptsVsFundIn: r2((dom.receipts || 0) - (fund.d111 + fund.d112)),
      deltaPaymentsVsFundOut: r2((dom.payments || 0) - (fund.c111 + fund.c112)),
      vouchersWithoutAmountField: cashV.filter(v => !Number.isFinite(Number(v.amount))).length,
      vouchersAmountNeTotal: cashV.filter(v => Number.isFinite(Number(v.amount)) && Number.isFinite(Number(v.totalAmount)) && Math.abs(Number(v.amount) - Number(v.totalAmount)) > 1).length };
  }

  // ---- 6. Bút toán số tiền 0 ----
  const zeroV = [];
  (st.vouchers || []).forEach(v => {
    if (!v || !Array.isArray(v.entries)) return;
    const zeros = v.entries.filter(e => e && Number(e.amount) === 0).length;
    if (zeros) zeroV.push({ id: v.id, type: v.type, date: v.date, zeros, entries: v.entries.length, totalAmount: v.totalAmount, amount: v.amount, items: (v.items || []).length });
  });
  D.zeroAmountVouchers = { count: zeroV.length, allEntriesZero: zeroV.filter(x => x.zeros === x.entries).length,
    byType: zeroV.reduce((o, x) => { o[x.type] = (o[x.type] || 0) + 1; return o; }, {}), sample: zeroV.slice(0, 10) };

  return D;
})()`);
