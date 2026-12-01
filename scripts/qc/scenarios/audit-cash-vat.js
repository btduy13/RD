'use strict';
// Kiểm toán mảng "cash-vat": quỹ tiền (111/112) và thuế GTGT (1331/3331) phải khớp giữa
// màn hình, sổ cái và báo cáo. Chỉ đọc, dung sai ±1 đ. Chạy được cả trên bản cũ (bỏ hàm chưa có).
module.exports = async (qc) => qc.js(`(() => {
  const TOL = 1;
  const R = { meta: {}, probe: {}, checks: [], details: {}, errors: [] };
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const has = n => typeof window[n] === "function";

  function push(id, what, period, aLabel, aVal, bLabel, bVal, note) {
    const a = r2(aVal), b = r2(bVal);
    const delta = (a === null || b === null) ? null : Math.round((a - b) * 100) / 100;
    const row = { id, what, period, a: { label: aLabel, value: a }, b: { label: bLabel, value: b }, delta,
      pass: delta !== null && Math.abs(delta) <= TOL };
    if (note) row.note = note;
    R.checks.push(row);
    return row;
  }
  function skip(id, what, period, why) { R.checks.push({ id, what, period, a: null, b: null, delta: null, pass: null, skipped: why }); }
  function safe(id, fn) { try { fn(); } catch (e) { R.errors.push({ id, error: String((e && e.stack) || e).slice(0, 400) }); } }

  // ---------------- chuẩn bị ----------------
  recalculateAccounting(false);
  const st = state;
  const tt99 = isTT99Family(st.accountingStandard);
  const today = has("getLocalDateString") ? getLocalDateString() : new Date().toISOString().slice(0, 10);
  const FAR = "9999-12-31";
  const V = (st.vouchers || []);
  const IB = st.initialBalances || {};

  const PERIODS = [
    { key: "full", from: "", to: "", toAbs: FAR },
    { key: "2025", from: "2025-01-01", to: "2025-12-31", toAbs: "2025-12-31" },
    { key: "2026Q1", from: "2026-01-01", to: "2026-03-31", toAbs: "2026-03-31" },
    { key: "2026Q2", from: "2026-04-01", to: "2026-06-30", toAbs: "2026-06-30" },
    { key: "2026Q3", from: "2026-07-01", to: "2026-09-30", toAbs: "2026-09-30" },
    { key: "2026Q4", from: "2026-10-01", to: "2026-12-31", toAbs: "2026-12-31" }
  ];
  const VAT_TYPES = { sales: 1, sales_return: -1, purchase: 1, purchase_return: -1 };
  const REC_TYPES = { receipt: 1, escrow_receive: 1, escrow_refund_pay: 1 };
  const PAY_TYPES = { payment: 1, escrow_pay: 1, escrow_refund_receive: 1 };
  const isCashScreenType = v => !!v && (v.type === "receipt" || v.type === "payment" || v.type === "general_journal" || (v.type && v.type.startsWith("escrow_")));

  const netOf = (s, code, from, to) => { const t = getAccountTurnover(s, code, from || "", to || ""); return t.closeDebit - t.closeCredit; };
  const movOf = (s, code, from, to) => { const t = getAccountTurnover(s, code, from || "", to || ""); return { d: t.debit, c: t.credit }; };

  // phát sinh Nợ/Có của tiền tố mã TK, lọc theo vị từ chứng từ — đối chứng thứ ba từ bút toán thật
  function rawMove(pred, prefix, from, to) {
    let d = 0, c = 0;
    V.forEach(v => {
      if (!v || !Array.isArray(v.entries) || !pred(v)) return;
      const date = String(v.date || "").slice(0, 10);
      if (from && date < from) return;
      if (to && date > to) return;
      v.entries.forEach(e => {
        if (!e) return;
        const amt = Number(e.amount) || 0;
        if (String(e.debit || "").trim().startsWith(prefix)) d += amt;
        if (String(e.credit || "").trim().startsWith(prefix)) c += amt;
      });
    });
    return { d: r2(d), c: r2(c) };
  }

  R.meta = { standard: st.accountingStandard, tt99, today, vouchers: V.length,
    partners: (st.partners || []).length, products: (st.products || []).length };

  // ---------------- PROBE ----------------
  safe("probe", () => {
    const fns = ["getAccountBalance","getAccountTurnover","getOpeningBalanceForAccount","cashFundsOf","cashFundLabel",
      "calculateCashListTotals","recalculateCashKpis","computeDashboardKpis","computeVat01","buildVatInvoiceList",
      "buildBalanceSheet","buildVatReductionAppendix","getNonDeductibleCashSettlements","trClosingNets",
      "computeVatBreakdown","vatRateKey","getTaxRule","formatVND","taxReportPeriod"];
    R.probe.missingFns = fns.filter(n => !has(n));

    // mã TK chi tiết thực dùng trong bút toán và số dư khai báo
    const codes = {};
    const bump = (c, side) => { c = String(c || "").trim(); if (!/^(11|133|333)/.test(c)) return;
      (codes[c] || (codes[c] = { debit: 0, credit: 0, n: 0 }))[side] += 1; codes[c].n += 1; };
    V.forEach(v => (Array.isArray(v && v.entries) ? v.entries : []).forEach(e => { if (e) { bump(e.debit, "debit"); bump(e.credit, "credit"); } }));
    R.probe.entryCodes11_133_333 = codes;
    R.probe.openingKeys = Object.keys(IB).filter(k => /^(11|133|333)/.test(k)).map(k => ({ code: k, type: IB[k].type, balance: r2(Number(IB[k].balance) || 0) }));
    R.probe.opening111 = getOpeningBalanceForAccount(IB, "111", st.accountingStandard);
    R.probe.opening112 = getOpeningBalanceForAccount(IB, "112", st.accountingStandard);

    // hình dạng ngày + chứng từ ngày tương lai
    const badDate = V.filter(v => v && !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(v.date || "")));
    R.probe.badDateCount = badDate.length;
    R.probe.badDateSample = badDate.slice(0, 5).map(v => ({ id: v.id, type: v.type, date: v.date }));
    const future = V.filter(v => v && String(v.date || "").slice(0, 10) > today);
    R.probe.futureCount = future.length;
    R.probe.futureTouchingCash = future.filter(v => (Array.isArray(v.entries) ? v.entries : []).some(e => e && (String(e.debit||"").startsWith("11") || String(e.credit||"").startsWith("11")))).length;
    R.probe.futureSample = future.slice(0, 5).map(v => ({ id: v.id, type: v.type, date: v.date, amount: v.amount }));
    R.probe.maxVoucherDate = V.reduce((m, v) => { const d = String((v && v.date) || ""); return d > m ? d : m; }, "");

    // kiểu v.amount trên chứng từ màn hình quỹ
    const hist = {};
    let missAmount = 0, amtNeTotal = 0;
    V.filter(isCashScreenType).forEach(v => {
      const t = (v.amount === null) ? "null" : typeof v.amount;
      hist[t] = (hist[t] || 0) + 1;
      if (!Number.isFinite(Number(v.amount))) missAmount++;
      if (v.totalAmount !== undefined && Number(v.amount) !== Number(v.totalAmount)) amtNeTotal++;
    });
    R.probe.cashAmountTypes = hist;
    R.probe.cashAmountNotFinite = missAmount;
    R.probe.cashAmountNeTotalAmount = amtNeTotal;

    // phát sinh 111/112/1331/3331 bóc theo loại chứng từ
    const byType = {};
    V.forEach(v => {
      if (!v || !Array.isArray(v.entries)) return;
      const t = v.type || "(none)";
      const row = byType[t] || (byType[t] = { n: 0 });
      row.n++;
      v.entries.forEach(e => {
        if (!e) return;
        const amt = Number(e.amount) || 0;
        ["111", "112", "1331", "3331"].forEach(p => {
          if (String(e.debit || "").trim().startsWith(p)) row[p + "D"] = r2((row[p + "D"] || 0) + amt);
          if (String(e.credit || "").trim().startsWith(p)) row[p + "C"] = r2((row[p + "C"] || 0) + amt);
        });
      });
    });
    R.probe.turnoverByVoucherType = byType;
  });

  // ---------------- 1. QUỸ TIỀN ----------------
  safe("cash", () => {
    // 1a. đúng mã (thẻ KPI) vs tiền tố (sổ cái / Bàn làm việc / B01)
    ["111", "112"].forEach(code => {
      push("CASH-" + code + "-EXACT-VS-PREFIX", "getAccountBalance đúng mã = getAccountTurnover theo tiền tố", "full",
        "getAccountBalance('" + code + "')", getAccountBalance(code),
        "netOf('" + code + "') toàn kỳ", netOf(st, code, "", ""));
    });

    // 1b. thẻ KPI trên DOM = hàm sổ cái
    if (has("recalculateCashKpis")) {
      recalculateCashKpis();
      const parseVnd = el => { if (!el) return null;
        const s = String(el.innerText || "").replace(/[^0-9.,\\-]/g, "").replace(/\\./g, "").replace(/,/g, ".");
        const n = Number(s); return Number.isFinite(n) ? n : null; };
      const dom = {
        cash: parseVnd(document.getElementById("cash-kpi-cash")),
        bank: parseVnd(document.getElementById("cash-kpi-bank")),
        rec: parseVnd(document.getElementById("cash-kpi-receipts")),
        pay: parseVnd(document.getElementById("cash-kpi-payments"))
      };
      R.details.cashKpiDom = dom;
      push("CASH-KPI-DOM-111", "Thẻ KPI Tiền mặt (DOM) = getAccountBalance('111')", "full", "DOM cash-kpi-cash", dom.cash, "getAccountBalance('111')", getAccountBalance("111"));
      push("CASH-KPI-DOM-112", "Thẻ KPI Ngân hàng (DOM) = getAccountBalance('112')", "full", "DOM cash-kpi-bank", dom.bank, "getAccountBalance('112')", getAccountBalance("112"));
    } else skip("CASH-KPI-DOM-111", "Thẻ KPI Tiền mặt (DOM)", "full", "recalculateCashKpis chưa có");

    // 1c. mốc ngày: thẻ KPI Quỹ không truyền toDate (gồm chứng từ ngày tương lai),
    //     Bàn làm việc tính đến hôm nay
    ["111", "112"].forEach(code => {
      push("CASH-" + code + "-CUTOFF", "Thẻ KPI Quỹ (không chặn ngày) = sổ cái đến hôm nay", "full",
        "getAccountBalance('" + code + "') không toDate", getAccountBalance(code),
        "netOf('" + code + "') đến " + today, netOf(st, code, "", today));
    });
    if (has("computeDashboardKpis")) {
      const k = computeDashboardKpis(st, "2026-01-01", today);
      R.details.dashKpis = { cashOnHand: r2(k.cashOnHand), bank: r2(k.bank), cash: r2(k.cash) };
      push("CASH-DASH-VS-QUY", "KPI tiền Bàn làm việc = thẻ KPI Quỹ (111+112)", "full",
        "computeDashboardKpis.cash (đến " + today + ")", k.cash,
        "getAccountBalance 111+112", getAccountBalance("111") + getAccountBalance("112"));
    } else skip("CASH-DASH-VS-QUY", "KPI tiền Bàn làm việc = thẻ KPI Quỹ", "full", "computeDashboardKpis chưa có");

    // 1d. "Tất cả quỹ" = quỹ 111 + quỹ 112 (bộ lọc Quỹ trên màn hình Thu/Chi)
    if (has("cashFundsOf") && has("calculateCashListTotals")) {
      const screen = V.filter(isCashScreenType);
      const fundOf = v => cashFundsOf(v);
      const all = calculateCashListTotals(screen);
      const f111 = calculateCashListTotals(screen.filter(v => fundOf(v).has("111")));
      const f112 = calculateCashListTotals(screen.filter(v => fundOf(v).has("112")));
      const both = screen.filter(v => { const f = fundOf(v); return f.has("111") && f.has("112"); });
      const none = screen.filter(v => fundOf(v).size === 0);
      R.details.fundSplit = {
        all: { receipts: r2(all.receipts), payments: r2(all.payments) },
        f111: { receipts: r2(f111.receipts), payments: r2(f111.payments) },
        f112: { receipts: r2(f112.receipts), payments: r2(f112.payments) },
        bothCount: both.length,
        bothSample: both.slice(0, 8).map(v => ({ id: v.id, type: v.type, date: v.date, amount: r2(Number(v.amount) || 0) })),
        bothReceipts: r2(both.filter(v => REC_TYPES[v.type]).reduce((s, v) => s + (Number(v.amount) || 0), 0)),
        bothPayments: r2(both.filter(v => PAY_TYPES[v.type]).reduce((s, v) => s + (Number(v.amount) || 0), 0)),
        noneCount: none.length,
        noneSample: none.slice(0, 8).map(v => ({ id: v.id, type: v.type, date: v.date, amount: r2(Number(v.amount) || 0) })),
        noneReceipts: r2(none.filter(v => REC_TYPES[v.type]).reduce((s, v) => s + (Number(v.amount) || 0), 0)),
        nonePayments: r2(none.filter(v => PAY_TYPES[v.type]).reduce((s, v) => s + (Number(v.amount) || 0), 0))
      };
      push("CASH-FUNDSPLIT-REC", "Tổng phiếu thu 'Tất cả quỹ' = quỹ 111 + quỹ 112", "full",
        "footer 'Tất cả quỹ'", all.receipts, "footer 111 + footer 112", f111.receipts + f112.receipts);
      push("CASH-FUNDSPLIT-PAY", "Tổng phiếu chi 'Tất cả quỹ' = quỹ 111 + quỹ 112", "full",
        "footer 'Tất cả quỹ'", all.payments, "footer 111 + footer 112", f111.payments + f112.payments);

      // 1e. footer theo quỹ = phát sinh thật vế tiền của chính quỹ đó
      ["111", "112"].forEach(code => {
        const sel = screen.filter(v => fundOf(v).has(code));
        const t = calculateCashListTotals(sel);
        const raw = rawMove(v => isCashScreenType(v), code, "", "");
        push("CASH-FUND" + code + "-REC-VS-LEDGER", "Tổng phiếu thu lọc quỹ " + code + " = phát sinh Nợ " + code + " của chứng từ quỹ", "full",
          "footer lọc quỹ " + code, t.receipts, "Nợ " + code + " (chứng từ màn hình quỹ)", raw.d);
        push("CASH-FUND" + code + "-PAY-VS-LEDGER", "Tổng phiếu chi lọc quỹ " + code + " = phát sinh Có " + code + " của chứng từ quỹ", "full",
          "footer lọc quỹ " + code, t.payments, "Có " + code + " (chứng từ màn hình quỹ)", raw.c);
      });
    } else skip("CASH-FUNDSPLIT-REC", "Tổng 'Tất cả quỹ' = quỹ 111 + 112", "full", "cashFundsOf/calculateCashListTotals chưa có");

    // 1f. thẻ KPI thu/chi (cộng thẳng v.amount) = footer (amount ?? totalAmount)
    if (has("calculateCashListTotals")) {
      let kRec = 0, kPay = 0;
      V.forEach(v => {
        const isCash = v && (v.type === "receipt" || v.type === "payment" || (v.type && v.type.startsWith("escrow_")));
        if (!isCash) return;
        if (REC_TYPES[v.type]) kRec += v.amount; else if (PAY_TYPES[v.type]) kPay += v.amount;
      });
      const foot = calculateCashListTotals(V.filter(isCashScreenType));
      push("CASH-KPI-VS-FOOTER-REC", "Thẻ KPI tổng thu = footer danh sách (không lọc)", "full", "recalculateCashKpis", kRec, "calculateCashListTotals", foot.receipts);
      push("CASH-KPI-VS-FOOTER-PAY", "Thẻ KPI tổng chi = footer danh sách (không lọc)", "full", "recalculateCashKpis", kPay, "calculateCashListTotals", foot.payments);
    }

    // 1g. số dư lũy kế sổ quỹ = số dư đầu kỳ khai báo + Σ Nợ − Σ Có (mọi chứng từ)
    ["111", "112"].forEach(code => {
      const ob = getOpeningBalanceForAccount(IB, code, st.accountingStandard);
      const obSigned = (ob.type === "credit" ? -1 : 1) * (Number(ob.balance) || 0);
      const raw = rawMove(() => true, code, "", "");
      push("CASH-BOOK-" + code, "Số dư lũy kế sổ quỹ " + code + " = sổ cái " + code, "full",
        "đầu kỳ khai báo + Σ Nợ − Σ Có (bút toán thật)", obSigned + raw.d - raw.c,
        "netOf('" + code + "')", netOf(st, code, "", ""));
      R.details["cashBook" + code] = { opening: r2(obSigned), debit: raw.d, credit: raw.c };
    });

    // 1h. theo kỳ: thu/chi màn hình (lọc ngày) = phát sinh vế tiền 111+112 của chính nhóm chứng từ đó
    PERIODS.forEach(p => {
      const sel = V.filter(v => isCashScreenType(v) && (!p.from || String(v.date || "") >= p.from) && (!p.to || String(v.date || "") <= p.to));
      const t = has("calculateCashListTotals") ? calculateCashListTotals(sel) : null;
      if (!t) return;
      const d111 = rawMove(isCashScreenType, "111", p.from, p.to), d112 = rawMove(isCashScreenType, "112", p.from, p.to);
      push("CASH-" + p.key + "-REC", "Tổng phiếu thu trong kỳ = Nợ 111 + Nợ 112 của chứng từ quỹ", p.key,
        "footer lọc ngày", t.receipts, "Nợ 111 + Nợ 112", d111.d + d112.d);
      push("CASH-" + p.key + "-PAY", "Tổng phiếu chi trong kỳ = Có 111 + Có 112 của chứng từ quỹ", p.key,
        "footer lọc ngày", t.payments, "Có 111 + Có 112", d111.c + d112.c);
    });
  });

  // ---------------- 2. THUẾ GTGT ----------------
  safe("vat", () => {
    if (!has("computeVat01")) { skip("VAT-full-OUT", "Tờ khai 01/GTGT", "full", "computeVat01 chưa có"); return; }
    const isVatV = v => !!(v && VAT_TYPES[v.type]);
    const notVatV = v => !!v && !VAT_TYPES[v.type] && v.type !== "period_close";

    PERIODS.forEach(p => {
      const from = p.from || "0000-01-01", to = p.to || FAR;
      const vat = computeVat01(st, from, to, {});
      const val = vat.values, list = vat.list;
      const out = rawMove(isVatV, "3331", p.from, p.to);
      const inp = rawMove(isVatV, "1331", p.from, p.to);
      const offOut = rawMove(notVatV, "3331", p.from, p.to);
      const offIn = rawMove(notVatV, "1331", p.from, p.to);

      push("VAT-" + p.key + "-OUT-LEDGER", "[35] thuế đầu ra = phát sinh Có − Nợ 3331 trên chứng từ khai thuế", p.key,
        "tờ khai [35]", val["35"], "3331 Có − Nợ (sales/purchase ±)", out.c - out.d);
      push("VAT-" + p.key + "-OUT-LIST", "[35] = tổng thuế bảng kê bán ra", p.key,
        "tờ khai [35]", val["35"], "list.sales.tax", list.sales.tax);
      push("VAT-" + p.key + "-IN25-LEDGER", "[25] thuế đầu vào được khấu trừ = phát sinh Nợ − Có 1331 trên chứng từ khai thuế", p.key,
        "tờ khai [25]", val["25"], "1331 Nợ − Có (purchase ±)", inp.d - inp.c);
      push("VAT-" + p.key + "-IN24-LIST", "[24] = tổng thuế bảng kê mua vào", p.key,
        "tờ khai [24]", val["24"], "list.purchase.tax", list.purchase.tax);
      const nonDed = Object.values(list.purchase.groups).flatMap(g => g.rows).filter(x => x.nonDeductible).reduce((s, x) => s + x.tax, 0);
      push("VAT-" + p.key + "-IN24-25-GAP", "[24] − [25] = thuế mua vào không được khấu trừ (cờ vatNonDeductible)", p.key,
        "[24] − [25]", val["24"] - val["25"], "Σ thuế dòng nonDeductible", nonDed);
      push("VAT-" + p.key + "-REV-TOTAL", "[34] tổng doanh thu chịu thuế + KCT = tổng giá trị bảng kê bán ra", p.key,
        "tờ khai [34]", val["34"], "list.sales.base", list.sales.base);
      const g10 = list.sales.groups["10"] || { base: 0, tax: 0 }, g8 = list.sales.groups["8"] || { base: 0, tax: 0 };
      push("VAT-" + p.key + "-33-RECOMP", "[33] (10% × [32] − phụ lục giảm) = thuế thật của nhóm 10% + 8%", p.key,
        "tờ khai [33]", val["33"], "thuế hóa đơn nhóm 10% + 8%", g10.tax + g8.tax);
      if (has("buildVatReductionAppendix")) {
        const app = buildVatReductionAppendix(st, from, to);
        push("VAT-" + p.key + "-8PCT-BASE", "Giá trị 8% trên phụ lục giảm thuế (từ v.items) = nhóm 8% bảng kê (từ v.vatBreakdown)", p.key,
          "phụ lục NĐ174 base", app.base, "list.sales.groups['8'].base", g8.base);
      }
      push("VAT-" + p.key + "-OFFDECL-OUT", "Không có thuế đầu ra (Có 3331) ngoài chứng từ khai thuế", p.key,
        "Có 3331 trên chứng từ KHÁC", offOut.c, "0", 0, "Nợ 3331 ngoài tờ khai (nộp thuế) = " + offIn.d);
      push("VAT-" + p.key + "-OFFDECL-IN", "Không có thuế đầu vào (Nợ 1331) ngoài chứng từ khai thuế", p.key,
        "Nợ 1331 trên chứng từ KHÁC", offIn.d, "0", 0);
      R.details["vat_" + p.key] = {
        values: ["22","23","24","25","26","27","28","29","30","31","32","32a","33","34","35","36","40","41","43"]
          .reduce((o, k) => { o[k] = r2(val[k]); return o; }, {}),
        warnings: vat.warnings, version: vat.version,
        salesGroups: Object.keys(list.sales.groups).reduce((o, k) => { o[k] = { n: list.sales.groups[k].rows.length, base: r2(list.sales.groups[k].base), tax: r2(list.sales.groups[k].tax) }; return o; }, {}),
        purchaseGroups: Object.keys(list.purchase.groups).reduce((o, k) => { o[k] = { n: list.purchase.groups[k].rows.length, base: r2(list.purchase.groups[k].base), tax: r2(list.purchase.groups[k].tax) }; return o; }, {}),
        off3331: offOut, off1331: offIn, on3331: out, on1331: inp
      };
    });

    // 2b. từng chứng từ: Σ thuế trên vatBreakdown = bút toán 3331 / 1331 của chính chứng từ đó
    const mism = [];
    let sumDelta = 0, nBreak = 0, noBreakWithTax = 0;
    V.forEach(v => {
      if (!VAT_TYPES[v.type]) return;
      const bd = v.vatBreakdown || {};
      const bdTax = Object.values(bd).reduce((s, b) => s + (Number(b && b.tax) || 0), 0);
      let eTax = 0;
      const acct = (v.type === "sales" || v.type === "sales_return") ? "3331" : "1331";
      (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
        if (!e) return;
        const amt = Number(e.amount) || 0;
        if (String(e.debit || "").trim().startsWith(acct)) eTax -= amt;
        if (String(e.credit || "").trim().startsWith(acct)) eTax += amt;
      });
      if (acct === "1331") eTax = -eTax; // 1331 dư Nợ
      if (Object.keys(bd).length) nBreak++;
      if (!Object.keys(bd).length && Math.abs(eTax) > TOL) noBreakWithTax++;
      const d = Math.round((bdTax - eTax) * 100) / 100;
      if (Math.abs(d) > TOL) { sumDelta += d; if (mism.length < 12) mism.push({ id: v.id, type: v.type, date: v.date, bdTax: r2(bdTax), entryTax: r2(eTax), delta: d, nonDed: !!v.vatNonDeductible }); }
    });
    R.details.vatVoucherMismatch = { count: mism.length ? mism.length : 0, sumDelta: r2(sumDelta), sample: mism, vouchersWithBreakdown: nBreak, noBreakdownButTaxPosted: noBreakWithTax };
    push("VAT-VOUCHER-BREAKDOWN", "Từng chứng từ: Σ thuế vatBreakdown = bút toán 3331/1331 của chứng từ", "full",
      "số chứng từ lệch", mism.length, "0", 0, "tổng lệch " + r2(sumDelta) + " đ");

    // 2c. cờ vatNonDeductible đã lưu = tập tính lại theo ngưỡng tiền mặt
    if (has("getNonDeductibleCashSettlements")) {
      const computed = getNonDeductibleCashSettlements(st);
      const computedVat = computed.reduce((s, x) => s + (Number(x.vat) || 0), 0);
      const stored = V.filter(v => v && v.vatNonDeductible);
      R.details.nonDeductible = { computedSettlements: computed.length, computedVat: r2(computedVat),
        storedFlagVouchers: stored.length, storedVat: r2(stored.reduce((s, v) => s + (Number(v.taxAmount) || 0), 0)),
        sample: computed.slice(0, 6) };
      push("VAT-NONDED-COUNT", "Cảnh báo thuế không được khấu trừ (ngưỡng tiền mặt) có chứng từ tương ứng", "full",
        "getNonDeductibleCashSettlements", computed.length, "số phiếu mua cờ vatNonDeductible", stored.length,
        "hai tập khác nhau về bản chất: cờ = trả tiền ngay, danh sách = trả sau bằng tiền mặt");
    }
  });

  // ---------------- 3. B01: dòng 111/112/1331/3331 ----------------
  safe("b01", () => {
    if (!has("buildBalanceSheet")) { skip("B01-full-CASH", "B01 dòng tiền", "full", "buildBalanceSheet chưa có"); return; }
    const cashLine = tt99 ? "111" : "110";
    const eqLine = tt99 ? "112" : null;
    const vatInLine = tt99 ? "162" : "181";
    const vatOutLine = tt99 ? "314" : "313";
    const vatOverLine = tt99 ? "163" : "182";

    PERIODS.forEach(p => {
      const to = p.toAbs;
      const bs = buildBalanceSheet(st, to);
      const byCode = {};
      bs.rows.forEach(r => { byCode[r.code] = r.value; });
      const ledgerCash = netOf(st, "111", "", to) + netOf(st, "112", "", to) + netOf(st, "113", "", to);
      push("B01-" + p.key + "-CASH", "B01 dòng tiền = sổ cái 111 + 112 + 113", p.key,
        "B01 mã " + cashLine, byCode[cashLine], "netOf 111+112+113", ledgerCash);
      if (eqLine) push("B01-" + p.key + "-CASHEQ", "B01 tương đương tiền = sổ cái 1281", p.key,
        "B01 mã " + eqLine, byCode[eqLine], "netOf 1281", netOf(st, "1281", "", to));
      push("B01-" + p.key + "-VATIN", "B01 thuế GTGT được khấu trừ = sổ cái 133", p.key,
        "B01 mã " + vatInLine, byCode[vatInLine], "netOf 133", netOf(st, "133", "", to));

      // 333 tách theo DẤU của TỪNG mã chi tiết (buildBalanceSheet map ["163","314"])
      let pos = 0, neg = 0;
      if (has("trClosingNets")) {
        const nets = trClosingNets(st, to);
        Object.keys(nets).forEach(c => {
          if (!c.startsWith("333")) return;
          const n = Math.round((nets[c] || 0) * 100) / 100;
          if (!n) return;
          if (n > 0) pos += n; else neg += -n;
        });
      }
      push("B01-" + p.key + "-VATOUT", "B01 thuế phải nộp = Σ mã chi tiết 333 dư Có", p.key,
        "B01 mã " + vatOutLine, byCode[vatOutLine], "Σ 333* dư Có", neg);
      push("B01-" + p.key + "-VATOVER", "B01 thuế nộp thừa = Σ mã chi tiết 333 dư Nợ", p.key,
        "B01 mã " + vatOverLine + " (gồm cả TK khác)", byCode[vatOverLine], "Σ 333* dư Nợ", pos,
        tt99 ? "" : "TT133: mã 182 gộp cả 242");
      const unm = (bs.unmapped || []).filter(u => /^(11|133|333)/.test(u.code));
      if (unm.length) R.details["b01Unmapped_" + p.key] = unm;
      if (p.key === "full") R.details.b01FullWarnings = bs.warnings;
    });
  });

  // ---------------- 4. ĐỐI CHIẾU SÂU ----------------
  // 4a. Sổ quỹ trên màn hình Thu/Chi có giải thích hết số dư 111/112 không?
  safe("reconcile", () => {
    const screenTypes = new Set();
    V.forEach(v => { if (isCashScreenType(v)) screenTypes.add(v.type); });
    R.details.cashScreenTypes = [...screenTypes];
    const offByType = {};
    ["111", "112"].forEach(code => {
      const ob = getOpeningBalanceForAccount(IB, code, st.accountingStandard);
      const obSigned = (ob.type === "credit" ? -1 : 1) * (Number(ob.balance) || 0);
      // Danh sách thật của màn hình: lọc theo quỹ rồi lấy tổng thu/chi mà màn hình hiển thị (calculateCashListTotals).
      let onScreen = rawMove(isCashScreenType, code, "", "");
      if (typeof filterCash === "function" && typeof calculateCashListTotals === "function" && document.getElementById("cash-method-filter")) {
        const sel = document.getElementById("cash-method-filter");
        const ids = ["cash-search-input", "search-cash-from", "search-cash-to"];
        ids.forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
        const tf = document.getElementById("cash-type-filter"); if (tf) tf.value = "all";
        sel.value = code; filterCash();
        const t = calculateCashListTotals(filteredCashList, code);
        onScreen = { d: t.receipts, c: t.payments };
        sel.value = "all"; filterCash();
      }
      const off = rawMove(v => !isCashScreenType(v), code, "", "");
      offByType[code] = off;
      push("CASH-SCREEN-RECONCILE-" + code, "Số dư lũy kế sổ quỹ " + code + " dựng từ danh sách màn hình Thu/Chi = thẻ KPI " + code, "full",
        "đầu kỳ + Σ Nợ − Σ Có (chỉ chứng từ có trên màn hình)", obSigned + onScreen.d - onScreen.c,
        "getAccountBalance('" + code + "')", getAccountBalance(code),
        "phần thiếu = bút toán quỹ của chứng từ KHÔNG hiện trên màn hình Thu/Chi: Nợ " + off.d + " / Có " + off.c);
    });
    // bóc phần thiếu theo loại chứng từ
    const detail = {};
    V.forEach(v => {
      if (!v || isCashScreenType(v) || !Array.isArray(v.entries)) return;
      v.entries.forEach(e => {
        if (!e) return;
        const amt = Number(e.amount) || 0;
        ["111", "112"].forEach(p => {
          if (String(e.debit || "").trim().startsWith(p)) { const k = (v.type || "?") + "/" + p + "/D"; detail[k] = r2((detail[k] || 0) + amt); }
          if (String(e.credit || "").trim().startsWith(p)) { const k = (v.type || "?") + "/" + p + "/C"; detail[k] = r2((detail[k] || 0) + amt); }
        });
      });
    });
    R.details.cashOffScreenByType = detail;
    R.details.cashOffScreenTotals = offByType;

    // 4b. B01 gộp số dư Có của 111/112/113 vào dòng Tiền (không tách sang nợ vay)
    if (has("trClosingNets")) {
      PERIODS.forEach(p => {
        const nets = trClosingNets(st, p.toAbs);
        let neg = 0, negCodes = [];
        Object.keys(nets).forEach(c => {
          if (!/^11[123]/.test(c)) return;
          const n = Math.round((nets[c] || 0) * 100) / 100;
          if (n < 0) { neg += -n; negCodes.push(c); }
        });
        push("B01-" + p.key + "-CASH-NO-NETTING", "B01 không gộp số dư Có của quỹ tiền vào dòng Tiền (phải trình bày bên nguồn vốn)", p.key,
          "Σ mã 111/112/113 dư Có bị gộp vào dòng Tiền", neg, "0", 0, negCodes.length ? "mã: " + negCodes.join(",") : "");
      });
    }

    // 4c. Thuế GTGT đã nộp bằng tiền so với số phải nộp theo tờ khai
    if (has("computeVat01")) {
      let declared = 0;
      ["2025", "2026Q1", "2026Q2", "2026Q3", "2026Q4"].forEach(k => {
        const p = PERIODS.find(x => x.key === k);
        declared += computeVat01(st, p.from, p.to, {}).values["40"];
      });
      const paid = rawMove(v => !VAT_TYPES[v.type] && v.type !== "period_close", "3331", "", "").d;
      push("VAT-PAID-VS-DECL", "Thuế GTGT đã nộp (Nợ 3331 trên phiếu chi) = Σ [40] phải nộp các kỳ", "full",
        "Nợ 3331 ngoài chứng từ khai thuế", paid, "Σ [40] 2025 + 4 quý 2026", declared);
      push("VAT-3331-CLOSING", "TK 3331 không còn dư Nợ (nộp thừa) cuối kỳ", "full",
        "netOf('3331') toàn kỳ", netOf(st, "3331", "", ""), "0", 0);
      R.details.vat3331 = { closing333: r2(netOf(st, "333", "", "")), closing3331: r2(netOf(st, "3331", "", "")) };
    }

    // 4d. Mã TK 333 cấp 1 / 3338 dùng thẳng trong bút toán
    const odd = [];
    V.forEach(v => (Array.isArray(v && v.entries) ? v.entries : []).forEach(e => {
      if (!e) return;
      [["debit", e.debit], ["credit", e.credit]].forEach(([side, c]) => {
        c = String(c || "").trim();
        if (c === "333" || c === "3338") odd.push({ id: v.id, type: v.type, date: v.date, side, code: c, amount: r2(Number(e.amount) || 0), desc: String(e.desc || "").slice(0, 60) });
      });
    }));
    R.details.odd333Entries = odd.slice(0, 20);
    push("VAT-333-LEVEL1", "Không hạch toán thẳng vào TK cấp 1 '333'", "full", "số bút toán dùng mã '333' hoặc '3338'", odd.length, "0", 0);
  });

  // 4e. Sổ Cái (màn hình Báo cáo) số dư cuối kỳ = thẻ KPI Quỹ
  safe("ledgerDom", () => {
    const typeSel = document.getElementById("select-report-type");
    const acctSel = document.getElementById("select-report-account");
    if (!typeSel || !acctSel || !has("generateReport") || !has("populateReportAccountDropdown")) {
      skip("LEDGER-DOM-111", "Sổ Cái 111 số dư cuối kỳ = getAccountBalance('111')", "full", "màn hình Báo cáo chưa sẵn sàng"); return;
    }
    populateReportAccountDropdown();
    if (has("showFullReport")) { /* giữ giới hạn dòng: tổng và số dư cuối vẫn tính đủ */ }
    ["111", "112", "3331"].forEach(code => {
      typeSel.value = "ledger"; acctSel.value = code;
      generateReport();
      const area = document.getElementById("printable-report-area");
      const txt = area ? area.innerText : "";
      const m = /SỐ DƯ CUỐI KỲ[\\s\\S]{0,120}?([\\-0-9.,]+)\\s*₫/.exec(txt);
      const parsed = m ? Number(m[1].replace(/\\./g, "").replace(/,/g, ".")) : null;
      push("LEDGER-DOM-" + code, "Sổ Cái " + code + " (màn hình Báo cáo) số dư cuối kỳ = getAccountBalance('" + code + "')", "full",
        "DOM SỐ DƯ CUỐI KỲ", parsed, "getAccountBalance('" + code + "')", getAccountBalance(code));
    });
  });

  // 4f. Phiếu ký quỹ: nhãn màn hình quỹ vs tiêu đề chứng từ xuất Excel vs chiều tiền thật
  safe("escrow", () => {
    const TYPES = ["escrow_pay", "escrow_receive", "escrow_refund_pay", "escrow_refund_receive"];
    const screenReceipt = t => (t === "receipt" || t === "escrow_receive" || t === "escrow_refund_pay");   // cash.js:180
    const printPreview = t => (t === "escrow_receive" || t === "escrow_refund_pay" || t === "receipt");   // ui-framework.js:1311
    const excelTitle = t => (t === "receipt" || t === "escrow_receive") ? "PHIẾU THU"
      : (t === "payment" || t === "escrow_refund_pay") ? "PHIẾU CHI" : "CHỨNG TỪ KẾ TOÁN";               // ui-framework.js:2937-2938
    const rows = TYPES.map(t => {
      const vs = V.filter(v => v && v.type === t);
      // chiều tiền thật từ bút toán
      let inAmt = 0, outAmt = 0;
      vs.forEach(v => (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
        if (!e) return; const a = Number(e.amount) || 0;
        if (/^11[12]/.test(String(e.debit || "").trim())) inAmt += a;
        if (/^11[12]/.test(String(e.credit || "").trim())) outAmt += a;
      }));
      const realIn = inAmt > outAmt;
      return { type: t, n: vs.length, cashIn: r2(inAmt), cashOut: r2(outAmt), moneyIn: vs.length ? realIn : null,
        screen: screenReceipt(t) ? "Phiếu Thu" : "Phiếu Chi", preview: printPreview(t) ? "PHIẾU THU" : "PHIẾU CHI", excel: excelTitle(t) };
    });
    R.details.escrowLabels = rows;
    const bad = rows.filter(r => (r.screen === "Phiếu Thu" ? "PHIẾU THU" : "PHIẾU CHI") !== r.excel);
    const badLive = bad.filter(r => r.n > 0);
    push("ESCROW-LABEL-SCREEN-VS-EXCEL", "Nhãn loại phiếu trên màn hình quỹ = tiêu đề chứng từ khi xuất Excel", "full",
      "số loại lệch (có chứng từ thật)", badLive.length, "0", 0,
      "lệch kể cả loại chưa có chứng từ: " + bad.map(r => r.type + " màn hình=" + r.screen + " excel=" + r.excel).join("; "));
  });

  R.summary = {
    total: R.checks.length,
    pass: R.checks.filter(c => c.pass === true).length,
    fail: R.checks.filter(c => c.pass === false).length,
    skipped: R.checks.filter(c => c.pass === null).length,
    failIds: R.checks.filter(c => c.pass === false).map(c => c.id)
  };
  return R;
})()`);
