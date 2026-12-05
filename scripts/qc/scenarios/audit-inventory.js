'use strict';
// Đối chiếu mảng KHO (auditor-inventory). Chỉ đọc, không sửa dữ liệu app.
// Mọi số đều lấy từ hàm thật của app; phép tái dựng (replay) chỉ dùng để quy nguyên nhân.
module.exports = async (qc) => qc.js(`(() => {
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const out = { checks: [], detail: {}, errors: [] };
  const push = (id, what, period, aLabel, aVal, bLabel, bVal, tol) => {
    const d = r2((Number(aVal) || 0) - (Number(bVal) || 0));
    out.checks.push({ id, what, period, a: { label: aLabel, value: r2(aVal) }, b: { label: bLabel, value: r2(bVal) },
      delta: d, pass: Math.abs(d) <= (tol === undefined ? 1 : tol) });
    return d;
  };
  const guard = (id, fn) => { try { return fn(); } catch (e) { out.errors.push(id + ": " + (e && e.message)); return null; } };

  recalculateAccounting(false);
  const st = state;
  const prods = (st.products || []).filter(Boolean);
  const vouchers = (st.vouchers || []).filter(Boolean);
  const today = (typeof getLocalDateString === "function") ? getLocalDateString() : "2026-12-01";
  const maxVoucherDate = vouchers.reduce((m, v) => (String(v.date || "") > m ? String(v.date) : m), "");
  const PERIODS = [
    { id: "full", from: "0000-01-01", to: "9999-12-31" },
    { id: "2025", from: "2025-01-01", to: "2025-12-31" },
    { id: "2026Q1", from: "2026-01-01", to: "2026-03-31" },
    { id: "2026Q2", from: "2026-04-01", to: "2026-06-30" },
    { id: "2026Q3", from: "2026-07-01", to: "2026-09-30" },
    { id: "2026Q4", from: "2026-10-01", to: "2026-12-31" }
  ];
  out.detail.meta = { today, maxVoucherDate, products: prods.length, vouchers: vouchers.length, standard: st.accountingStandard };

  const net156 = to => { const t = getAccountTurnover(st, "156", "", to === "9999-12-31" ? "" : to); return t.closeDebit - t.closeCredit; };
  const sumTotalValue = () => prods.reduce((s, p) => s + (Number(p.totalValue) || 0), 0);

  // ======== 1. Giá trị kho: sổ cái 156 vs danh mục vs hàm tính lại vs KPI vs B01 ========
  const SUMTV = sumTotalValue();
  guard("INV-LEDGER-VS-PRODUCTS", () => push("INV-LEDGER-VS-PRODUCTS", "TK156 cuối kỳ vs tổng product.totalValue", "full",
    "getAccountTurnover 156", net156("9999-12-31"), "Σ product.totalValue", SUMTV));
  guard("INV-KPI-NODATE", () => push("INV-KPI-NODATE", "KPI Tổng quan (không lọc ngày) vs tổng product.totalValue", "full",
    "getInventoryValueAt('')", getInventoryValueAt(""), "Σ product.totalValue", SUMTV));
  guard("INV-CALCAT-TODAY-VS-PRODUCTS", () => push("INV-CALCAT-TODAY-VS-PRODUCTS", "calculateInventoryValueAt(hôm nay) vs danh mục", "today",
    "calculateInventoryValueAt(" + today + ")", calculateInventoryValueAt(prods, vouchers, today), "Σ product.totalValue", SUMTV));
  guard("INV-KPI-TODAY-VS-NODATE", () => push("INV-KPI-TODAY-VS-NODATE", "KPI lọc 'hôm nay' vs KPI không lọc ngày", "today",
    "getInventoryValueAt(" + today + ")", getInventoryValueAt(today), "getInventoryValueAt('')", getInventoryValueAt("")));
  guard("INV-CALCAT-MAX-VS-PRODUCTS", () => push("INV-CALCAT-MAX-VS-PRODUCTS", "calculateInventoryValueAt(ngày chứng từ cuối) vs danh mục", "max",
    "calculateInventoryValueAt(" + maxVoucherDate + ")", calculateInventoryValueAt(prods, vouchers, maxVoucherDate), "Σ product.totalValue", SUMTV));
  guard("INV-GETBAL-VS-TURNOVER", () => push("INV-GETBAL-VS-TURNOVER", "getAccountBalance('156') vs getAccountTurnover('156')", "full",
    "getAccountBalance", getAccountBalance("156", ""), "getAccountTurnover", net156("9999-12-31")));
  guard("INV-CLOSELEDGER-VS-TURNOVER", () => {
    const l = createCloseLedger(st); vouchers.forEach(v => l.post(v));
    const n = Object.keys(l.net).filter(c => c.indexOf("156") === 0).reduce((s, c) => s + l.net[c], 0);
    return push("INV-CLOSELEDGER-VS-TURNOVER", "Sổ số dư của B01 (createCloseLedger) vs getAccountTurnover cho 156", "full",
      "createCloseLedger.net 156", n, "getAccountTurnover", net156("9999-12-31"));
  });

  PERIODS.forEach(p => {
    guard("INV-CALCAT-" + p.id, () => push("INV-CALCAT-" + p.id, "TK156 cuối kỳ vs calculateInventoryValueAt(cuối kỳ)", p.id,
      "getAccountTurnover 156 → " + p.to, net156(p.to), "calculateInventoryValueAt(" + p.to + ")", calculateInventoryValueAt(prods, vouchers, p.to)));
    guard("INV-B01-" + p.id, () => {
      const bs = buildBalanceSheet(st, p.to === "9999-12-31" ? today : p.to);
      const row = (bs.rows || []).find(r => r.code === "141");
      const l = createCloseLedger(st);
      vouchers.forEach(v => { if (!(p.to && String(v.date || "") > p.to)) l.post(v); });
      const inv15 = Object.keys(l.net).filter(c => /^15/.test(c)).reduce((s, c) => s + l.net[c], 0);
      return push("INV-B01-" + p.id, "Dòng 141 'Hàng tồn kho' trên B01 vs tổng dư Nợ TK 15x", p.id,
        "B01 mã 141", row ? row.value : null, "Σ dư TK 15x", inv15);
    });
  });

  // ======== 2. Số lượng tồn ========
  const moves = new Map(); // productId -> {in, out}
  let itemsNoProduct = 0, itemsNoProductAmount = 0, itemsNoProductQty = 0;
  const noProductIds = {};
  // Dòng ghi mã khác hoa/thường thuộc sản phẩm trong danh mục, như recalculateAccounting (createProductResolver).
  const productOf = createProductResolver(prods);
  vouchers.forEach(v => (v.items || []).forEach(item => {
    if (!item) return;
    const dir = stockDirection(v.type, item);
    if (!dir) return;
    const hit = productOf(item.productId);
    const id = hit ? String(hit.id) : String(item.productId);
    if (!hit) {
      itemsNoProduct++; itemsNoProductQty += Number(item.qty) || 0; itemsNoProductAmount += Number(item.amount) || 0;
      const k = noProductIds[id] || (noProductIds[id] = { id, lines: 0, amount: 0 });
      k.lines++; k.amount += Number(item.amount) || 0;
      return;
    }
    const m = moves.get(id) || moves.set(id, { in: 0, out: 0 }).get(id);
    if (dir > 0) m.in += Number(item.qty) || 0; else m.out += Number(item.qty) || 0;
  }));
  const stockMismatch = [], negStock = [], negAvg = [], zeroStockValue = [], valueVsAvg = [];
  let sumStockXAvg = 0;
  prods.forEach(p => {
    const m = moves.get(String(p.id)) || { in: 0, out: 0 };
    const expect = Number(((Number(p.initialStock) || 0) + m.in - m.out).toFixed(3));
    const got = Number(p.stock) || 0;
    if (Math.abs(expect - got) > 0.0005) stockMismatch.push({ id: p.id, expect, got, delta: r2(got - expect) });
    if (got < -0.0005) negStock.push({ id: p.id, stock: got, avgCost: r2(p.avgCost), totalValue: r2(p.totalValue) });
    if ((Number(p.avgCost) || 0) < 0) negAvg.push({ id: p.id, stock: got, avgCost: r2(p.avgCost), totalValue: r2(p.totalValue) });
    if (Math.abs(got) < 0.0005 && Math.abs(Number(p.totalValue) || 0) > 0.5) zeroStockValue.push({ id: p.id, totalValue: r2(p.totalValue) });
    const sxa = got * (Number(p.avgCost) || 0);
    sumStockXAvg += sxa;
    if (Math.abs(sxa - (Number(p.totalValue) || 0)) > 1) valueVsAvg.push({ id: p.id, stock: got, avgCost: r2(p.avgCost), totalValue: r2(p.totalValue), stockXAvg: r2(sxa), delta: r2(sxa - (Number(p.totalValue) || 0)) });
  });
  push("STK-QTY-VS-MOVES", "Số mã hàng có stock ≠ tồn đầu kỳ + nhập − xuất", "full", "số mã lệch", stockMismatch.length, "kỳ vọng", 0, 0);
  push("STK-VALUE-VS-STOCKXAVG", "Σ product.totalValue vs Σ stock × avgCost", "full", "Σ totalValue", SUMTV, "Σ stock×avgCost", sumStockXAvg);
  push("STK-NEGATIVE", "Số mã tồn âm", "full", "mã tồn âm", negStock.length, "kỳ vọng", 0, 0);
  // Cảnh báo "Sản phẩm âm kho" ở Tổng quan cộng −stock×avgCost (js/modules/dashboard.js:155); giá trị thật ở TK156 là −totalValue.
  push("STK-NEGWARNING-VALUE", "Số tiền cảnh báo 'Sản phẩm âm kho' ở Tổng quan vs giá trị kho âm thật của cùng các mã đó", "full",
    "mục cảnh báo 'Sản phẩm âm kho' (computeDashboardHealth)",
    (() => { try { const it = (computeDashboardHealth(state, getLocalDateString(), "") || []).find(i => i.key === "negative-stock"); return it ? it.amount : 0; } catch (e) { return null; } })(),
    "Σ −totalValue (= TK156)", negStock.reduce((s, x) => s - (Number(x.totalValue) || 0), 0));
  push("STK-AVGCOST-NEGATIVE", "Số mã giá bình quân âm", "full", "mã giá BQ âm", negAvg.length, "kỳ vọng", 0, 0);
  push("STK-ZERO-STOCK-VALUE", "Số mã tồn = 0 nhưng còn giá trị", "full", "số mã", zeroStockValue.length, "kỳ vọng", 0, 0);
  push("STK-ITEMS-NO-PRODUCT", "Số dòng hàng có mã không nằm trong danh mục sản phẩm", "full", "số dòng", itemsNoProduct, "kỳ vọng", 0, 0);
  out.detail.stock = {
    stockMismatch: stockMismatch.slice(0, 10), negStockCount: negStock.length,
    negStockSumValue: r2(negStock.reduce((s, x) => s + (x.totalValue || 0), 0)), negStockTop: negStock.sort((a, b) => a.totalValue - b.totalValue).slice(0, 8),
    negAvgCount: negAvg.length, negAvgTop: negAvg.slice(0, 8), zeroStockValue: zeroStockValue.slice(0, 8),
    valueVsAvgCount: valueVsAvg.length, valueVsAvgSum: r2(valueVsAvg.reduce((s, x) => s + x.delta, 0)), valueVsAvgTop: valueVsAvg.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 6),
    itemsNoProduct, itemsNoProductQty: r2(itemsNoProductQty), itemsNoProductAmount: r2(itemsNoProductAmount),
    noProductTop: Object.keys(noProductIds).map(k => noProductIds[k]).sort((a, b) => b.amount - a.amount).slice(0, 8).map(x => ({ id: x.id, lines: x.lines, amount: r2(x.amount) }))
  };

  // ======== 3. Thẻ kho (màn hình) vs danh mục ========
  guard("STK-LEDGER-SCREEN", () => {
    const LT = { purchase: 1, sales: 1, purchase_return: 1, sales_return: 1, inventory_adjust: 1 };
    const byProd = new Map();
    vouchers.forEach(v => { if (!LT[v.type] || !Array.isArray(v.items)) return;
      v.items.forEach(i => { if (!i) return; const id = String((productOf(i.productId) || { id: i.productId }).id); if (!byProd.has(id)) byProd.set(id, new Set()); byProd.get(id).add(v); }); });
    const bad = [];
    prods.forEach(p => {
      const vs = [...(byProd.get(String(p.id)) || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)) || naturalCompare(a.id, b.id));
      let running = p.initialStock || 0;
      vs.forEach(v => {
        const mv = getInventoryVoucherProductMovement(v, p.id, productOf);
        if (!mv) return;
        if (v.type === "purchase" || v.type === "sales_return") running += mv.inQty;
        else if (v.type === "sales" || v.type === "purchase_return") running -= mv.outQty;
        else if (v.type === "inventory_adjust") { if (mv.inQty > 0) running += mv.inQty; else running -= mv.outQty; }
      });
      const d = Number((running - (Number(p.stock) || 0)).toFixed(3));
      if (Math.abs(d) > 0.0005) bad.push({ id: p.id, ledgerScreen: Number(running.toFixed(3)), product: r2(p.stock), delta: d });
    });
    out.detail.ledgerScreen = { badCount: bad.length, top: bad.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 10) };
    return push("STK-LEDGER-SCREEN", "Tồn cuối trên thẻ kho vs product.stock", "full", "số mã lệch", bad.length, "kỳ vọng", 0, 0);
  });

  // ======== 4. Quy nguyên nhân chênh lệch 156 theo từng chứng từ ========
  guard("GAP-ATTRIBUTION", () => {
    const purchasePrices = lastPurchasePrices(vouchers);
    const bal = new Map();
    prods.forEach(p => { if (p.id != null) bal.set(String(p.id), stockOpening(p, purchasePrices.get(String(p.id)))); });
    let openingProducts = 0; bal.forEach(b => { openingProducts += Number(b.totalValue) || 0; });
    const ibv = (st.initialBalances || {})["156"];
    const opening156 = ibv ? ((ibv.type === "credit" ? -1 : 1) * (Number(ibv.balance) || 0)) : 0;
    push("INV-OPENING", "Số dư đầu kỳ TK156 vs Σ initialStock × initialCost", "opening",
      "initialBalances.156", opening156, "Σ initialStock×initialCost", openingProducts);
    const openingByProduct = prods.map(p => ({ id: p.id, v: (Number(p.initialStock) || 0) * (Number(p.initialCost) || 0) }))
      .filter(x => x.v).sort((a, b) => b.v - a.v);

    const CAUSE = {};
    const bump = (c, amt, v) => { const x = CAUSE[c] || (CAUSE[c] = { cause: c, gap: 0, vouchers: 0, sample: [] }); x.gap += amt; x.vouchers++; if (x.sample.length < 5) x.sample.push({ id: v.id, date: v.date, type: v.type, gap: r2(amt) }); };
    const byPeriodGap = {};
    const worst = [];
    const sorted = [...vouchers].sort(compareVouchersForAccounting);
    sorted.forEach(v => {
      let prodDelta = 0, missing = 0, zeroDrop = 0, cogsGuardHit = false;
      const dirs = new Set();
      (Array.isArray(v.items) ? v.items : []).forEach(item => {
        if (!item) return;
        const dir = stockDirection(v.type, item);
        if (!dir) return;
        dirs.add(dir);
        const b = bal.get(String(item.productId));
        if (!b) { missing += Number(item.amount) || 0; return; }
        const beforeStock = b.stock, beforeValue = b.totalValue;
        const r = applyStockItem(b, v.type, item);
        if (!r) return;
        const vatInCost = (v.type === "purchase" || v.type === "purchase_return") ? Number(item.vatInCost) || 0 : 0;
        const raw = beforeValue + (dir > 0 ? r.value : -(r.value + vatInCost));
        if (b.stock === 0 && Math.abs(raw) > 0.5 && !(dir > 0 && beforeStock < 0)) zeroDrop += raw; // giá trị bị ép về 0, không có bút toán
        prodDelta += (Number(b.totalValue) || 0) - beforeValue;
      });
      let ledgerDelta = 0;
      (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
        if (!e) return;
        const a = Number(e.amount) || 0;
        if (String(e.debit == null ? "" : e.debit).trim().indexOf("156") === 0) ledgerDelta += a;
        if (String(e.credit == null ? "" : e.credit).trim().indexOf("156") === 0) ledgerDelta -= a;
      });
      if ((v.type === "sales" || v.type === "sales_return") && !(v.entries || []).some(e => e && (String(e.debit).indexOf("632") === 0 || String(e.credit).indexOf("632") === 0))) cogsGuardHit = true;
      const gap = ledgerDelta - prodDelta;
      const y = String(v.date || "").slice(0, 7);
      if (Math.abs(gap) > 1) {
        byPeriodGap[y] = r2((byPeriodGap[y] || 0) + gap);
        worst.push({ id: v.id, date: v.date, type: v.type, ledger: r2(ledgerDelta), products: r2(prodDelta), gap: r2(gap), items: (v.items || []).length, entries: (v.entries || []).length });
        if (Math.abs(missing) > 1 && Math.abs(gap - missing) <= 1.5) bump("missing-product", gap, v);
        else if (Math.abs(zeroDrop) > 1 && Math.abs(gap - zeroDrop) <= 1.5) bump("zero-stock-reset", gap, v);
        else if (v.type === "inventory_adjust" && (v.entries || []).filter(e => e && e.desc !== "Điều chỉnh giá vốn xuất kho âm").length > 1) bump("adjust-multi-entry", gap, v);
        else if (v.type === "inventory_adjust" && dirs.size > 1) bump("adjust-mixed-direction", gap, v);
        else if (cogsGuardHit) bump("cogs-guard", gap, v);
        else bump("other", gap, v);
      }
    });
    let replay = 0; bal.forEach(b => { replay += Number(b.totalValue) || 0; });
    out.detail.gap = {
      opening156: r2(opening156), openingProducts: r2(openingProducts), openingGap: r2(opening156 - openingProducts),
      openingTop: openingByProduct.slice(0, 5).map(x => ({ id: x.id, value: r2(x.v) })),
      ledgerClose: r2(net156("9999-12-31")), productsClose: r2(SUMTV), replayClose: r2(replay),
      causes: Object.keys(CAUSE).map(k => ({ cause: k, gap: r2(CAUSE[k].gap), vouchers: CAUSE[k].vouchers, sample: CAUSE[k].sample })).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)),
      byMonth: Object.keys(byPeriodGap).sort().map(k => ({ month: k, gap: byPeriodGap[k] })),
      worst: worst.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap)).slice(0, 12)
    };
    return null;
  });

  // ======== 5. Giá vốn 632 ========
  // 632 không chỉ nhận giá vốn bán hàng: còn có điều chỉnh tồn âm, phiếu điều chỉnh kho, chênh giá mua trả lại.
  // Phép kiểm là đối chiếu ĐỦ VẾ, không phải so 632 với riêng giá vốn bán.
  PERIODS.forEach(p => guard("COGS-" + p.id, () => {
    const inP = v => { const d = String(v.date || ""); return d >= p.from && d <= p.to; };
    let dr = 0, cr = 0, negStockAdjust = 0, adjustEntries = 0, purchaseReturnDiff = 0, otherEntries = 0;
    vouchers.forEach(v => { if (!inP(v) || v.type === "period_close") return;
      (v.entries || []).forEach(e => { if (!e) return; const a = Number(e.amount) || 0;
        const isD = String(e.debit == null ? "" : e.debit).trim().indexOf("632") === 0;
        const isC = String(e.credit == null ? "" : e.credit).trim().indexOf("632") === 0;
        if (!isD && !isC) return;
        dr += isD ? a : 0; cr += isC ? a : 0;
        const signed = (isD ? a : 0) - (isC ? a : 0);
        if (String(e.desc || "").indexOf("Điều chỉnh giá vốn xuất kho âm") === 0) negStockAdjust += signed;
        else if (v.type === "inventory_adjust") adjustEntries += signed;
        else if (v.type === "purchase_return") purchaseReturnDiff += signed;
        else if (v.type !== "sales" && v.type !== "sales_return") otherEntries += signed;
      }); });
    const t632 = dr - cr;
    let salesCogs = 0, returnCogs = 0;
    vouchers.forEach(v => { if (!inP(v)) return;
      if (v.type === "sales") salesCogs += Number(v.cogsAmount) || 0;
      else if (v.type === "sales_return") returnCogs += Number(v.cogsAmount) || 0; });
    push("COGS-632-RECONCILED-" + p.id,
      "Phát sinh 632 trong kỳ (trừ kết chuyển) vs giá vốn phiếu bán − trả lại + điều chỉnh tồn âm + phiếu điều chỉnh kho + chênh giá mua trả lại", p.id,
      "632 Nợ−Có", t632, "giá vốn phiếu + các khoản điều chỉnh",
      (salesCogs - returnCogs) + negStockAdjust + adjustEntries + purchaseReturnDiff + otherEntries);
    const pl = computeProfitLoss(st, p.from === "0000-01-01" ? "" : p.from, p.to === "9999-12-31" ? "" : p.to);
    return push("COGS-B02-" + p.id, "Giá vốn trên B02 (computeProfitLoss) vs phát sinh 632 trong kỳ", p.id,
      "computeProfitLoss.cogs", pl.cogs, "632 Nợ−Có (trừ kết chuyển)", t632);
  }));
  guard("COGS-ITEM-SUM", () => {
    let bad = 0, sum = 0; const top = [];
    vouchers.forEach(v => {
      if (v.type !== "sales" && v.type !== "sales_return" && v.type !== "purchase_return") return;
      const s = (v.items || []).reduce((a, i) => a + (Number(i && i.cogsAmount) || 0), 0);
      const d = r2(s - (Number(v.cogsAmount) || 0));
      if (Math.abs(d) > 1) { bad++; sum += d; if (top.length < 8) top.push({ id: v.id, type: v.type, date: v.date, items: r2(s), voucher: r2(v.cogsAmount), delta: d }); }
    });
    out.detail.cogsItems = { bad, sum: r2(sum), top };
    return push("COGS-ITEM-VS-VOUCHER", "Σ item.cogsAmount vs voucher.cogsAmount", "full", "số phiếu lệch", bad, "kỳ vọng", 0, 0);
  });

  out.summary = { total: out.checks.length, failed: out.checks.filter(c => !c.pass).length };
  return out;
})()`);
