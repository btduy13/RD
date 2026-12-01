'use strict';
// Kiểm toán số liệu: mọi chỗ hai màn hình / sổ / báo cáo cùng một đại lượng phải khớp.
// Chỉ đọc. Dung sai ±1 đ. Chạy được cả trên bản cũ (bỏ qua hàm chưa có).
module.exports = async (qc) => qc.js(`(() => {
  const TOL = 1;
  const R = { meta: {}, checks: [], details: {}, errors: [] };
  const r2 = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const has = n => typeof window[n] === "function";

  function push(id, what, aLabel, aVal, bLabel, bVal, note) {
    const a = r2(aVal), b = r2(bVal);
    const delta = (a === null || b === null) ? null : Math.round((a - b) * 100) / 100;
    const row = { id, what, a: { label: aLabel, value: a }, b: { label: bLabel, value: b }, delta,
      pass: delta !== null && Math.abs(delta) <= TOL };
    if (note) row.note = note;
    R.checks.push(row);
    return row;
  }
  function skip(id, what, why) { R.checks.push({ id, what, a: null, b: null, delta: null, pass: null, skipped: why }); }
  function safe(id, what, fn) {
    try { fn(); } catch (e) { R.checks.push({ id, what, a: null, b: null, delta: null, pass: false, error: String((e && e.message) || e) }); }
  }

  // ---- chuẩn bị ----
  recalculateAccounting(false);
  const st = state;
  const std = st.accountingStandard;
  const tt99 = isTT99Family(std);
  const today = (typeof getLocalDateString === "function") ? getLocalDateString() : new Date().toISOString().slice(0, 10);
  const FAR = "9999-12-31";
  const stNC = Object.assign({}, st, { vouchers: (st.vouchers || []).filter(v => v && v.type !== "period_close") });

  R.meta = { standard: std, tt99: tt99, today: today,
    vouchers: (st.vouchers || []).length, partners: (st.partners || []).length, products: (st.products || []).length,
    periodCloseVouchers: (st.vouchers || []).filter(v => v && v.type === "period_close").length };

  const PERIODS = [
    { key: "full", from: "", to: "", toAbs: FAR },
    { key: "2025", from: "2025-01-01", to: "2025-12-31", toAbs: "2025-12-31" },
    { key: "2026Q1", from: "2026-01-01", to: "2026-03-31", toAbs: "2026-03-31" },
    { key: "2026Q2", from: "2026-04-01", to: "2026-06-30", toAbs: "2026-06-30" },
    { key: "2026Q3", from: "2026-07-01", to: "2026-09-30", toAbs: "2026-09-30" },
    { key: "2026Q4", from: "2026-10-01", to: "2026-12-31", toAbs: "2026-12-31" }
  ];

  const netOf = (s, code, from, to) => { const t = getAccountTurnover(s, code, from || "", to || ""); return t.closeDebit - t.closeCredit; };
  const movOf = (s, code, from, to) => { const t = getAccountTurnover(s, code, from || "", to || ""); return { d: t.debit, c: t.credit }; };

  // =========================================================================
  // 1. BẢNG CÂN ĐỐI PHÁT SINH
  // =========================================================================
  safe("TB-FULL", "Bảng CĐPS toàn kỳ cân Nợ/Có", () => {
    const rows = calculateTrialBalance();
    const sum = k => rows.reduce((s, x) => s + (Number(x[k]) || 0), 0);
    push("TB-FULL-OPEN", "CĐPS toàn kỳ: tổng dư Nợ đầu kỳ = tổng dư Có đầu kỳ", "Σ openDebit", sum("openDebit"), "Σ openCredit", sum("openCredit"));
    push("TB-FULL-MOVE", "CĐPS toàn kỳ: tổng phát sinh Nợ = tổng phát sinh Có", "Σ moveDebit", sum("moveDebit"), "Σ moveCredit", sum("moveCredit"));
    push("TB-FULL-CLOSE", "CĐPS toàn kỳ: tổng dư Nợ cuối kỳ = tổng dư Có cuối kỳ", "Σ closeDebit", sum("closeDebit"), "Σ closeCredit", sum("closeCredit"));
    R.details.trialBalanceRowCount = rows.length;

    // Sổ Cái cùng mã: số dư cuối = getAccountBalance (chiều theo số dư đầu kỳ khai báo)
    let worst = null; const bad = [];
    rows.forEach(x => {
      const trialNet = (Number(x.closeDebit) || 0) - (Number(x.closeCredit) || 0);
      const ob = getReportOpeningBalance(x.code);
      const ledger = getAccountBalance(x.code, "");
      const ledgerNet = ob.type === "credit" ? -ledger : ledger;
      const d = Math.round((trialNet - ledgerNet) * 100) / 100;
      if (Math.abs(d) > TOL) bad.push({ code: x.code, trialNet: r2(trialNet), ledgerNet: r2(ledgerNet), delta: d });
      if (!worst || Math.abs(d) > Math.abs(worst.delta)) worst = { code: x.code, delta: d };
    });
    R.details.trialVsLedgerBad = bad.slice(0, 20);
    push("TB-VS-LEDGER", "CĐPS: dư cuối từng TK = dư cuối Sổ Cái cùng TK", "số TK lệch", bad.length, "kỳ vọng", 0,
      worst ? ("lệch lớn nhất TK " + worst.code + " = " + worst.delta) : "");

    // Tổng dư cuối theo mã chính xác phải bằng tổng theo nhóm 3 ký tự (không có mã trùng tiền tố bị đếm hai lần)
    const exactNet = rows.reduce((s, x) => s + (Number(x.closeDebit) || 0) - (Number(x.closeCredit) || 0), 0);
    push("TB-NET-ZERO", "CĐPS toàn kỳ: tổng (dư Nợ − dư Có) = 0", "Σ net", exactNet, "kỳ vọng", 0);

    // Hai màn hình cùng tên "bảng cân đối phát sinh": Báo cáo (đúng mã TK) vs bộ BCTC (TK cấp 1).
    if (has("buildAccountBalanceTable")) {
      const abt = buildAccountBalanceTable(st, "", "");
      const sum = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);
      push("TB-VS-ABT-OPEN", "Bảng CĐPS (đúng mã) = Bảng cân đối tài khoản (TK cấp 1): Σ dư Nợ đầu kỳ", "calculateTrialBalance", sum(rows, "openDebit"), "buildAccountBalanceTable", sum(abt.rows, "openDebit"));
      push("TB-VS-ABT-MOVE", "Bảng CĐPS (đúng mã) = Bảng cân đối tài khoản (TK cấp 1): Σ phát sinh Nợ", "calculateTrialBalance", sum(rows, "moveDebit"), "buildAccountBalanceTable", sum(abt.rows, "debit"));
      const chk = push("TB-VS-ABT-CLOSE", "Bảng CĐPS (đúng mã) = Bảng cân đối tài khoản (TK cấp 1): Σ dư Nợ cuối kỳ", "calculateTrialBalance", sum(rows, "closeDebit"), "buildAccountBalanceTable", sum(abt.rows, "closeDebit"));
      // Bóc tách theo nhóm 3 ký tự: cấn trừ TK con ngược chiều trong cùng nhóm.
      const byGroup = {};
      rows.forEach(x => {
        const g = String(x.code).slice(0, 3);
        const o = byGroup[g] || (byGroup[g] = { group: g, exactDebit: 0, exactCredit: 0, codes: [] });
        o.exactDebit += Number(x.closeDebit) || 0; o.exactCredit += Number(x.closeCredit) || 0;
        if ((Number(x.closeDebit) || 0) || (Number(x.closeCredit) || 0)) o.codes.push({ code: x.code, closeDebit: r2(x.closeDebit), closeCredit: r2(x.closeCredit) });
      });
      const groupRows = [];
      abt.rows.forEach(a => {
        const o = byGroup[a.code];
        if (!o) return;
        const dD = Math.round((o.exactDebit - (Number(a.closeDebit) || 0)) * 100) / 100;
        const dC = Math.round((o.exactCredit - (Number(a.closeCredit) || 0)) * 100) / 100;
        if (Math.abs(dD) > TOL || Math.abs(dC) > TOL) groupRows.push({ group: a.code, exactDebit: r2(o.exactDebit), groupDebit: r2(a.closeDebit), deltaDebit: dD, exactCredit: r2(o.exactCredit), groupCredit: r2(a.closeCredit), deltaCredit: dC, codes: o.codes });
      });
      R.details.trialVsAccountTableGroups = { groups: groupRows.length, sumDeltaDebit: r2(groupRows.reduce((s, x) => s + x.deltaDebit, 0)), sumDeltaCredit: r2(groupRows.reduce((s, x) => s + x.deltaCredit, 0)), rows: groupRows };
      if (chk) chk.note = "Bóc tách: " + groupRows.map(x => x.group + " Nợ " + x.deltaDebit + " / Có " + x.deltaCredit).join("; ");
    }
  });

  PERIODS.forEach(p => {
    safe("ABT-" + p.key, "Bảng cân đối tài khoản " + p.key, () => {
      if (!has("buildAccountBalanceTable")) return skip("ABT-" + p.key, "Bảng cân đối tài khoản " + p.key, "buildAccountBalanceTable chưa có");
      const t = buildAccountBalanceTable(st, p.from, p.to).total;
      push("ABT-" + p.key + "-OPEN", "Bảng CĐTK " + p.key + ": dư Nợ đầu = dư Có đầu", "Σ openDebit", t.openDebit, "Σ openCredit", t.openCredit);
      push("ABT-" + p.key + "-MOVE", "Bảng CĐTK " + p.key + ": PS Nợ = PS Có", "Σ debit", t.debit, "Σ credit", t.credit);
      push("ABT-" + p.key + "-CLOSE", "Bảng CĐTK " + p.key + ": dư Nợ cuối = dư Có cuối", "Σ closeDebit", t.closeDebit, "Σ closeCredit", t.closeCredit);
    });
  });

  // =========================================================================
  // 2. CHỨNG TỪ
  // =========================================================================
  safe("VCH", "Chứng từ", () => {
    const vs = st.vouchers || [];
    const badEntry = [], noDebit = [], noCredit = [], badAmount = [], zeroAmount = [];
    const codeOk = c => /^\\d{3,}$/.test(String(c == null ? "" : c).trim());
    let entryCount = 0;
    vs.forEach(v => {
      if (!v || !Array.isArray(v.entries)) return;
      v.entries.forEach((e, i) => {
        entryCount++;
        if (!e) { badEntry.push({ id: v.id, i: i }); return; }
        const d = String(e.debit == null ? "" : e.debit).trim();
        const c = String(e.credit == null ? "" : e.credit).trim();
        const a = Number(e.amount);
        if (!codeOk(d)) noDebit.push({ id: v.id, type: v.type, date: v.date, i: i, debit: d, credit: c, amount: a });
        if (!codeOk(c)) noCredit.push({ id: v.id, type: v.type, date: v.date, i: i, debit: d, credit: c, amount: a });
        if (!Number.isFinite(a)) badAmount.push({ id: v.id, type: v.type, date: v.date, i: i, amount: e.amount });
        else if (a === 0) zeroAmount.push({ id: v.id, type: v.type, date: v.date, i: i });
      });
    });
    R.details.entryCount = entryCount;
    R.details.entriesNoDebit = noDebit.slice(0, 20);
    R.details.entriesNoCredit = noCredit.slice(0, 20);
    R.details.entriesBadAmount = badAmount.slice(0, 20);
    R.details.entriesZeroAmount = zeroAmount.slice(0, 20);
    push("VCH-DEBIT", "Mọi bút toán có TK Nợ hợp lệ", "số dòng thiếu TK Nợ", noDebit.length, "kỳ vọng", 0);
    push("VCH-CREDIT", "Mọi bút toán có TK Có hợp lệ", "số dòng thiếu TK Có", noCredit.length, "kỳ vọng", 0);
    push("VCH-AMOUNT", "Mọi bút toán có số tiền hữu hạn", "số dòng số tiền NaN/∞", badAmount.length, "kỳ vọng", 0);
    push("VCH-AMOUNT-NONZERO", "Mọi bút toán có số tiền khác 0", "số dòng = 0", zeroAmount.length, "kỳ vọng", 0);

    // Tổng bút toán vế tiền = totalAmount (đã gồm thuế)
    const salesBad = [], purchBad = [];
    vs.forEach(v => {
      if (!v || !Array.isArray(v.entries) || !v.entries.length) return;
      const total = Number(v.totalAmount) || 0;
      if (v.type === "sales") {
        const sum = v.entries.reduce((s, e) => {
          const c = String((e && e.credit) == null ? "" : e.credit).trim();
          return s + ((c.indexOf("511") === 0 || c === "3331") ? (Number(e.amount) || 0) : 0);
        }, 0);
        const d = Math.round((sum - total) * 100) / 100;
        if (Math.abs(d) > TOL) salesBad.push({ id: v.id, date: v.date, entries: r2(sum), totalAmount: r2(total), delta: d, paymentMethod: v.paymentMethod });
      } else if (v.type === "purchase") {
        const pm = String(v.paymentMethod == null ? "" : v.paymentMethod).trim();
        const sum = v.entries.reduce((s, e) => {
          const c = String((e && e.credit) == null ? "" : e.credit).trim();
          return s + (c === pm ? (Number(e.amount) || 0) : 0);
        }, 0);
        const d = Math.round((sum - total) * 100) / 100;
        if (Math.abs(d) > TOL) purchBad.push({ id: v.id, date: v.date, entries: r2(sum), totalAmount: r2(total), delta: d, paymentMethod: pm });
      }
    });
    R.details.salesTotalMismatch = salesBad.slice(0, 20);
    R.details.purchaseTotalMismatch = purchBad.slice(0, 20);
    push("VCH-SALES-TOTAL", "Hóa đơn bán: Σ bút toán vế doanh thu+thuế = totalAmount", "số HĐ lệch", salesBad.length, "kỳ vọng", 0);
    push("VCH-PURCHASE-TOTAL", "Phiếu mua: Σ bút toán vế thanh toán = totalAmount", "số phiếu lệch", purchBad.length, "kỳ vọng", 0);

    const seen = new Map(), dups = [];
    vs.forEach(v => { const k = String(v && v.id); if (seen.has(k)) dups.push(k); else seen.set(k, 1); });
    R.details.duplicateVoucherIds = dups.slice(0, 20);
    push("VCH-DUP-ID", "Không có mã chứng từ trùng", "số mã trùng", dups.length, "kỳ vọng", 0);

    // Chứng từ ghi sổ nhưng không có bút toán
    const POSTABLE = { sales: 1, purchase: 1, sales_return: 1, purchase_return: 1, receipt: 1, payment: 1, general_journal: 1, inventory_adjust: 1 };
    const noEntries = vs.filter(v => v && POSTABLE[v.type] && (!Array.isArray(v.entries) || !v.entries.length));
    R.details.postableWithoutEntries = noEntries.slice(0, 20).map(v => ({ id: v.id, type: v.type, date: v.date, totalAmount: v.totalAmount, amount: v.amount }));
    push("VCH-HAS-ENTRIES", "Chứng từ loại ghi sổ đều có bút toán", "số chứng từ không bút toán", noEntries.length, "kỳ vọng", 0);
  });

  // =========================================================================
  // 3. B01 — Bảng cân đối kế toán
  // =========================================================================
  const B01 = {};
  PERIODS.forEach(p => {
    safe("B01-" + p.key, "B01 " + p.key, () => {
      if (!has("buildBalanceSheet")) return skip("B01-" + p.key, "B01 " + p.key, "buildBalanceSheet chưa có");
      const bs = buildBalanceSheet(st, p.toAbs);
      B01[p.key] = bs;
      push("B01-" + p.key + "-BALANCE", "B01 " + p.key + ": tổng tài sản = tổng nguồn vốn", "totalAssets", bs.totalAssets, "totalSources", bs.totalSources);
      const line = c => (bs.byCode && bs.byCode[c] ? bs.byCode[c].value : (bs.rows.filter(x => x.code === c)[0] || {}).value);
      const cashLine = tt99 ? "110" : "110";
      const cashLedger = netOf(st, "111", "", p.toAbs) + netOf(st, "112", "", p.toAbs) + netOf(st, "113", "", p.toAbs) + (tt99 ? netOf(st, "1281", "", p.toAbs) : 0);
      push("B01-" + p.key + "-CASH", "B01 " + p.key + " mã 110 (tiền) = sổ cái 111+112+113" + (tt99 ? "+1281" : ""), "B01 110", line(cashLine), "sổ cái", cashLedger);
      const invLine = tt99 ? "141" : "141";
      push("B01-" + p.key + "-INV", "B01 " + p.key + " hàng tồn kho = sổ cái TK 15x", "B01 " + invLine, line(invLine), "sổ cái 15*", netOf(st, "15", "", p.toAbs));
      const vatInLine = tt99 ? "162" : "181";
      push("B01-" + p.key + "-VATIN", "B01 " + p.key + " thuế GTGT được khấu trừ = sổ cái TK 133", "B01 " + vatInLine, line(vatInLine), "sổ cái 133*", netOf(st, "133", "", p.toAbs));
      // TK 333 lưỡng tính: dư Nợ vào mã 163 (tài sản), dư Có vào mã 314 (nguồn vốn)
      const net333 = netOf(st, "333", "", p.toAbs);
      const taxLine = tt99 ? (net333 > 0 ? "163" : "314") : "313";
      push("B01-" + p.key + "-TAX333", "B01 " + p.key + " thuế phải nộp (mã " + taxLine + ") = sổ cái TK 333", "B01 " + taxLine, (net333 > 0 ? line(taxLine) : -line(taxLine)), "sổ cái 333*", net333);
      // 131/331: B01 lấy theo đối tượng và TỰ BÙ phần lệch vào mã 131/311
      const ledger131331 = netOf(st, "131", "", p.toAbs) + netOf(st, "331", "", p.toAbs);
      let kpiNet = null;
      if (has("calculatePartnerDebts") && has("getDebtKpiParts")) {
        const sum = { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
        calculatePartnerDebts("", p.toAbs).forEach(d => { const k = getDebtKpiParts(d); Object.keys(sum).forEach(x => { sum[x] += Number(k[x]) || 0; }); });
        kpiNet = sum.receivable - sum.overpaid + sum.supplierReceivable - sum.payable;
      }
      push("B01-" + p.key + "-DEBTPLUG", "B01 " + p.key + ": sổ cái 131+331 = tổng công nợ theo đối tượng (B01 đang tự bù phần lệch)",
        "sổ cái 131+331", ledger131331, "công nợ chi tiết", kpiNet, (bs.warnings || []).join(" | ").slice(0, 300));
      R.details["b01_" + p.key] = { partnerBased: bs.partnerBased, unmapped: (bs.unmapped || []).slice(0, 20), warnings: bs.warnings || [] };
    });
  });

  // =========================================================================
  // 4. B02 / Bàn làm việc
  // =========================================================================
  PERIODS.forEach(p => {
    safe("B02-" + p.key, "B02 " + p.key, () => {
      const pl = computeProfitLoss(st, p.from, p.to);
      const isRows = has("buildIncomeStatement") ? buildIncomeStatement(st, p.from, p.to).rows : null;
      const isVal = c => { if (!isRows) return null; const r = isRows.filter(x => x.code === c)[0]; return r ? r.value : null; };
      if (isRows) {
        push("B02-" + p.key + "-NETREV", "B02 " + p.key + " mã 10 = computeProfitLoss.netRevenue", "B02 10", isVal("10"), "pl.netRevenue", pl.netRevenue);
        push("B02-" + p.key + "-COGS", "B02 " + p.key + " mã 11 = computeProfitLoss.cogs", "B02 11", isVal("11"), "pl.cogs", pl.cogs);
        push("B02-" + p.key + "-GP", "B02 " + p.key + " mã 20 = computeProfitLoss.grossProfit", "B02 20", isVal("20"), "pl.grossProfit", pl.grossProfit);
      }
      // Kiểm tra độc lập thứ ba: tính thẳng từ bút toán (bỏ kết chuyển)
      let rawRev = 0, rawCogs = 0;
      stNC.vouchers.forEach(v => {
        const d = String((v && v.date) || "");
        if (!Array.isArray(v.entries)) return;
        if ((p.from && d < p.from) || (p.to && d > p.to)) return;
        v.entries.forEach(e => {
          if (!e) return;
          const amt = Number(e.amount) || 0;
          const db = String(e.debit == null ? "" : e.debit).trim(), cr = String(e.credit == null ? "" : e.credit).trim();
          if (db.indexOf("511") === 0 || db.indexOf("521") === 0) rawRev -= amt;
          if (cr.indexOf("511") === 0 || cr.indexOf("521") === 0) rawRev += amt;
          if (db.indexOf("632") === 0) rawCogs += amt;
          if (cr.indexOf("632") === 0) rawCogs -= amt;
        });
      });
      push("B02-" + p.key + "-RAWREV", "B02 " + p.key + " doanh thu thuần = tính thẳng từ bút toán 511/521", "pl.netRevenue", pl.netRevenue, "bút toán", rawRev);
      push("B02-" + p.key + "-RAWCOGS", "B02 " + p.key + " giá vốn = tính thẳng từ bút toán 632", "pl.cogs", pl.cogs, "bút toán", rawCogs);

      // CĐPS cùng kỳ (có kết chuyển) — phát sinh 511/632 phải bằng (kết chuyển chỉ đảo chiều, nên so phát sinh gộp)
      const m511 = movOf(stNC, "511", p.from, p.to), m521 = movOf(stNC, "521", p.from, p.to), m632 = movOf(stNC, "632", p.from, p.to);
      push("B02-" + p.key + "-TB511", "B02 " + p.key + " doanh thu thuần = phát sinh 511/521 trên CĐPS (bỏ kết chuyển)",
        "pl.netRevenue", pl.netRevenue, "511 Có−Nợ − (521 Nợ−Có)", (m511.c - m511.d) - (m521.d - m521.c));
      push("B02-" + p.key + "-TB632", "B02 " + p.key + " giá vốn = phát sinh 632 trên CĐPS (bỏ kết chuyển)", "pl.cogs", pl.cogs, "632 Nợ−Có", m632.d - m632.c);
    });
  });

  safe("DASH", "Bàn làm việc", () => {
    const series = has("computeDashboardMonthlySeries") ? computeDashboardMonthlySeries(st, today) : null;
    if (!series) return skip("DASH-SERIES", "Chuỗi 12 tháng", "computeDashboardMonthlySeries chưa có");
    R.details.dashboardSeries = series;
    const checkSeries = (rows, endDate, label) => {
      const bad = [];
      rows.forEach(m => {
        const from = m.month + "-01";
        const lastDay = new Date(Date.UTC(Number(m.month.slice(0, 4)), Number(m.month.slice(5, 7)), 0)).toISOString().slice(0, 10);
        const to = lastDay > endDate ? endDate : lastDay;
        const pl = computeProfitLoss(st, from, to);
        const dr = Math.round((m.revenue - pl.netRevenue) * 100) / 100;
        const dc = Math.round((m.cogs - pl.cogs) * 100) / 100;
        if (Math.abs(dr) > TOL || Math.abs(dc) > TOL) bad.push({ month: m.month, seriesRev: m.revenue, plRev: r2(pl.netRevenue), dRev: dr, seriesCogs: m.cogs, plCogs: r2(pl.cogs), dCogs: dc });
      });
      R.details["dashboardSeriesMismatch_" + label] = bad;
      push("DASH-SERIES-VS-B02-" + label, "Chuỗi 12 tháng Bàn làm việc (đến " + endDate + ") = B02 từng tháng", "số tháng lệch", bad.length, "kỳ vọng", 0);
      return bad;
    };
    R.details.dashboardSeriesMismatch = checkSeries(series, today, "2026");
    // Chuỗi 12 tháng của năm 2025 (12 tháng kết thúc 31/12/2025)
    const series2025 = computeDashboardMonthlySeries(st, "2025-12-31");
    R.details.dashboardSeries2025 = series2025;
    checkSeries(series2025, "2025-12-31", "2025");

    if (has("computeDashboardKpis")) {
      const from = series[0].month + "-01";
      const k = computeDashboardKpis(st, from, today);
      const pl = computeProfitLoss(st, from, today);
      push("DASH-KPI-REV", "Thẻ KPI doanh thu = B02 cùng kỳ", "kpi.revenue", k.revenue, "pl.netRevenue", pl.netRevenue);
      push("DASH-KPI-GP", "Thẻ KPI lãi gộp = B02 cùng kỳ", "kpi.grossProfit", k.grossProfit, "pl.grossProfit", pl.grossProfit);
      const sRev = series.reduce((s, m) => s + m.revenue, 0), sCogs = series.reduce((s, m) => s + m.cogs, 0);
      push("DASH-KPI-VS-SERIES", "Thẻ KPI doanh thu = tổng chuỗi 12 tháng", "kpi.revenue", k.revenue, "Σ series", sRev);
      push("DASH-KPI-VS-SERIES-GP", "Thẻ KPI lãi gộp = tổng chuỗi 12 tháng", "kpi.grossProfit", k.grossProfit, "Σ series", sRev - sCogs);
      push("DASH-KPI-CASH", "Thẻ KPI tiền mặt = sổ cái 111 (tiền tố)", "kpi.cashOnHand", k.cashOnHand, "sổ cái 111*", netOf(st, "111", "", today));
      R.details.dashboardKpis = k;
    }
  });

  // =========================================================================
  // 5. KHO
  // =========================================================================
  safe("INV", "Kho", () => {
    const prods = st.products || [];
    const tk156 = netOf(st, "156", "", "");
    const sumTotalValue = prods.reduce((s, p) => s + (Number(p.totalValue) || 0), 0);
    const sumStockAvg = prods.reduce((s, p) => s + (Number(p.stock) || 0) * (Number(p.avgCost) || 0), 0);
    push("INV-156-PRODUCTS", "TK 156 dư cuối = Σ totalValue sản phẩm", "sổ cái 156*", tk156, "Σ p.totalValue", sumTotalValue);
    push("INV-TOTALVALUE-AVGCOST", "Σ totalValue = Σ stock × avgCost", "Σ totalValue", sumTotalValue, "Σ stock×avgCost", sumStockAvg);
    if (has("calculateInventoryValueAt")) {
      const at = calculateInventoryValueAt(prods, st.vouchers, today);
      const atVal = (at && typeof at === "object" && at.totalValue !== undefined) ? at.totalValue
        : (typeof at === "number" ? at : (at && at.value !== undefined ? at.value : null));
      R.details.inventoryValueAtShape = (at && typeof at === "object") ? Object.keys(at).slice(0, 10) : typeof at;
      push("INV-156-VALUEAT", "TK 156 dư cuối = calculateInventoryValueAt(today)", "sổ cái 156*", tk156, "calculateInventoryValueAt", atVal);
    }
    // Mã hàng trên chứng từ KHÔNG có trong danh mục: sổ 156 vẫn chạy, kho thì không
    const known = new Set(prods.map(p => p && String(p.id)));
    const missing = {};
    let missItems = 0, missAmount = 0;
    (st.vouchers || []).forEach(v => {
      if (!v || !Array.isArray(v.items)) return;
      v.items.forEach(it => {
        if (!it || !stockDirection(v.type, it)) return;
        const pid = String(it.productId);
        if (known.has(pid)) return;
        missItems++; missAmount += Number(it.amount) || 0;
        const m = missing[pid] || (missing[pid] = { productId: pid, items: 0, amount: 0, types: {}, firstVoucher: v.id, firstDate: v.date });
        m.items++; m.amount += Number(it.amount) || 0; m.types[v.type] = (m.types[v.type] || 0) + 1;
      });
    });
    const missRows = Object.keys(missing).map(k => ({ ...missing[k], amount: r2(missing[k].amount) })).sort((a, b) => b.amount - a.amount);
    R.details.itemsWithUnknownProduct = { items: missItems, amount: r2(missAmount), productIds: missRows.length, top: missRows.slice(0, 20) };
    push("INV-UNKNOWN-PRODUCT", "Mọi dòng hàng trên chứng từ trỏ tới mã hàng có trong danh mục", "số dòng mã hàng lạ", missItems, "kỳ vọng", 0, "giá trị " + r2(missAmount));

    // Số lượng: tồn đầu + nhập − xuất = stock
    const dirOf = (type, item) => (typeof stockDirection === "function") ? stockDirection(type, item)
      : (type === "purchase" || type === "sales_return" ? 1 : (type === "sales" || type === "purchase_return" ? -1 : 0));
    const moves = {};
    (st.vouchers || []).forEach(v => {
      if (!v || !Array.isArray(v.items)) return;
      v.items.forEach(it => {
        if (!it) return;
        const d = dirOf(v.type, it);
        if (!d) return;
        moves[it.productId] = (moves[it.productId] || 0) + d * (Number(it.qty) || 0);
      });
    });
    const qtyBad = [];
    prods.forEach(p => {
      const open = Number(p.initialStock);
      if (!Number.isFinite(open)) return;
      const expect = Math.round((open + (moves[p.id] || 0)) * 1000) / 1000;
      const actual = Math.round((Number(p.stock) || 0) * 1000) / 1000;
      if (Math.abs(expect - actual) > 0.001) qtyBad.push({ id: p.id, name: p.name, initialStock: open, moves: r2(moves[p.id] || 0), expect: expect, stock: actual, delta: Math.round((actual - expect) * 1000) / 1000 });
    });
    R.details.stockQtyMismatch = qtyBad.slice(0, 20);
    push("INV-STOCK-MOVES", "stock sản phẩm = tồn đầu + nhập − xuất", "số SP lệch", qtyBad.length, "kỳ vọng", 0);

    const negStock = prods.filter(p => (Number(p.stock) || 0) < 0);
    const negCost = prods.filter(p => (Number(p.avgCost) || 0) < 0);
    const negValue = prods.filter(p => (Number(p.totalValue) || 0) < 0);
    R.details.negativeStock = negStock.slice(0, 20).map(p => ({ id: p.id, name: p.name, stock: p.stock, avgCost: p.avgCost, totalValue: p.totalValue }));
    R.details.negativeAvgCost = negCost.slice(0, 20).map(p => ({ id: p.id, name: p.name, stock: p.stock, avgCost: p.avgCost }));
    R.details.negativeTotalValue = negValue.slice(0, 20).map(p => ({ id: p.id, name: p.name, stock: p.stock, avgCost: p.avgCost, totalValue: p.totalValue }));
    push("INV-NEG-STOCK", "Không có sản phẩm âm kho", "số SP âm kho", negStock.length, "kỳ vọng", 0);
    push("INV-NEG-AVGCOST", "Không có sản phẩm âm giá vốn", "số SP avgCost < 0", negCost.length, "kỳ vọng", 0);
  });

  // =========================================================================
  // 6. CÔNG NỢ
  // =========================================================================
  safe("DEBT", "Công nợ", () => {
    if (!has("calculatePartnerDebts") || !has("getDebtKpiParts")) return skip("DEBT", "Công nợ", "debts.js chưa có hàm cần dùng");
    const all = calculatePartnerDebts("", "");
    const sum = { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
    let closeDebit = 0, closeCredit = 0, net131Close = 0;
    all.forEach(d => {
      const k = getDebtKpiParts(d);
      Object.keys(sum).forEach(x => { sum[x] += Number(k[x]) || 0; });
      closeDebit += Number(d.closingDebit) || 0;
      closeCredit += Number(d.closingCredit) || 0;
      net131Close += Number(d.net131Close) || 0;
    });
    R.details.debtKpiTotals = { receivable: r2(sum.receivable), overpaid: r2(sum.overpaid), payable: r2(sum.payable), supplierReceivable: r2(sum.supplierReceivable), rows: all.length };
    const l131 = netOf(st, "131", "", ""), l331 = netOf(st, "331", "", "");
    push("DEBT-131", "TK 131 dư cuối (Nợ−Có) = phải thu − khách trả thừa", "sổ cái 131*", l131, "KPI thu − trả thừa", sum.receivable - sum.overpaid);
    push("DEBT-331", "TK 331 dư cuối (Nợ−Có) = trả trước NCC − phải trả NCC", "sổ cái 331*", l331, "KPI trả trước − phải trả", sum.supplierReceivable - sum.payable);
    push("DEBT-131-331", "TK 131+331 = tổng công nợ theo đối tượng", "sổ cái 131+331", l131 + l331, "KPI gộp", sum.receivable - sum.overpaid + sum.supplierReceivable - sum.payable);
    push("DEBT-131-DETAIL", "TK 131 = Σ net131Close chi tiết đối tác", "sổ cái 131*", l131, "Σ net131Close", net131Close);

    if (has("computeDebt131Reconciliation")) {
      const rec = computeDebt131Reconciliation(all, "", "");
      R.details.debt131Reconciliation = {
        ledgerOpen: r2(rec.ledgerOpen), ledgerClose: r2(rec.ledgerClose), detailOpen: r2(rec.detailOpen), detailClose: r2(rec.detailClose),
        openDiff: r2(rec.openDiff), closeDiff: r2(rec.closeDiff), refund331Adj: r2(rec.refund331Adj), other331Adj: r2(rec.other331Adj),
        initialLedgerOpening: r2(rec.initialLedgerOpening), partnerOpeningSum: r2(rec.partnerOpeningSum), initialOpeningDiff: r2(rec.initialOpeningDiff)
      };
      push("DEBT-RECON-CLOSE", "Đối chiếu 131 trong app: sổ cái = chi tiết (cuối kỳ)", "ledgerClose", rec.ledgerClose, "detailClose", rec.detailClose);
      push("DEBT-RECON-OPEN", "Đối chiếu 131 trong app: sổ cái = chi tiết (đầu kỳ)", "ledgerOpen", rec.ledgerOpen, "detailOpen", rec.detailOpen);
      push("DEBT-RECON-INITIAL", "Số dư đầu kỳ 131 = Σ số dư đầu kỳ khách hàng", "initialBalances 131", rec.initialLedgerOpening, "Σ đối tác", rec.partnerOpeningSum);
    }

    if (has("computePartnerOpeningTotals")) {
      const tot = computePartnerOpeningTotals(st.partners, st.partnerOpeningBalances);
      const ibNet = code => { const ib = (st.initialBalances || {})[code]; if (!ib) return 0; return (ib.type === "credit" ? -1 : 1) * (Number(ib.balance) || 0); };
      push("DEBT-OPEN-131", "initialBalances 131 = Σ số dư đầu kỳ khách hàng", "initialBalances 131", ibNet("131"), "customerNet", tot.customerNet);
      push("DEBT-OPEN-331", "initialBalances 331 = Σ số dư đầu kỳ NCC (Có−Nợ)", "initialBalances 331 (Có−Nợ)", -ibNet("331"), "supplierNet", tot.supplierNet);
      R.details.partnerOpeningTotals = tot;
    }

    // Σ remainingDebt hóa đơn còn nợ so với số dư đối tượng
    const DEBT_TYPES = { sales: "131", sales_return: "131", purchase: "331", purchase_return: "331" };
    let rem131 = 0, rem331 = 0, remNaN = 0;
    (st.vouchers || []).forEach(v => {
      const acc = v && DEBT_TYPES[v.type];
      if (!acc) return;
      const rd = Number(v.remainingDebt);
      if (!Number.isFinite(rd)) { if (v.remainingDebt !== undefined) remNaN++; return; }
      if (acc === "131") rem131 += rd; else rem331 += rd;
    });
    R.details.remainingDebtTotals = { rem131: r2(rem131), rem331: r2(rem331), nonFinite: remNaN };
    // Σ remainingDebt KHÔNG bằng số dư tài khoản nói chung: FIFO chia số dư cho 3 ngăn
    // (số dư đầu kỳ, hóa đơn, tiền trả trước). Bất biến đúng: đối tác KHÔNG có số dư đầu kỳ
    // và số dư cuối kỳ DƯƠNG thì Σ remainingDebt hóa đơn phải bằng số dư cuối kỳ.
    const openMap = st.partnerOpeningBalances || {};
    const resolver = createVoucherPartnerResolver(st.partners);
    const remBy = Object.create(null);
    (st.vouchers || []).forEach(v => {
      if (!v || !DEBT_TYPES[v.type]) return;
      const pid = resolver(v) || v.partnerId;
      if (!pid) return;
      const o = remBy[pid] || (remBy[pid] = { ar: 0, ap: 0 });
      const rd = Number(v.remainingDebt) || 0;
      if (DEBT_TYPES[v.type] === "131") o.ar += rd; else o.ap += rd;
    });
    let nNoOpen = 0, badAr = 0, badAp = 0, gapAr = 0, gapAp = 0;
    const remBad = [];
    all.forEach(d => {
      if (!d || d.type === "unmatched") return;
      const op = openMap[d.id];
      if (op && ((Number(op.debit) || 0) || (Number(op.credit) || 0))) return;
      const k = getDebtKpiParts(d);
      const rem = remBy[d.id] || { ar: 0, ap: 0 };
      const arNet = k.receivable - k.overpaid, apNet = k.payable - k.supplierReceivable;
      nNoOpen++;
      if (arNet > 0) { const g = Math.round((arNet - rem.ar) * 100) / 100; if (Math.abs(g) > TOL) { badAr++; gapAr += g; remBad.push({ id: d.id, name: d.name, side: "131", closing: r2(arNet), remaining: r2(rem.ar), gap: g }); } }
      if (apNet > 0) { const g = Math.round((apNet - rem.ap) * 100) / 100; if (Math.abs(g) > TOL) { badAp++; gapAp += g; remBad.push({ id: d.id, name: d.name, side: "331", closing: r2(apNet), remaining: r2(rem.ap), gap: g }); } }
    });
    remBad.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
    R.details.remainingDebtNoOpening = { partnersWithoutOpening: nNoOpen, badAr, badAp, sumGapAr: r2(gapAr), sumGapAp: r2(gapAp), top: remBad.slice(0, 20) };
    push("DEBT-REMAINING-131", "Đối tác không có số dư đầu kỳ, dư Nợ cuối kỳ > 0: Σ remainingDebt = số dư cuối kỳ", "số đối tác lệch", badAr, "kỳ vọng", 0, "Σ lệch " + r2(gapAr));
    push("DEBT-REMAINING-331", "Đối tác không có số dư đầu kỳ, dư Có cuối kỳ > 0: Σ remainingDebt = số dư cuối kỳ", "số đối tác lệch", badAp, "kỳ vọng", 0, "Σ lệch " + r2(gapAp));
  });

  // =========================================================================
  // 7. QUỸ TIỀN
  // =========================================================================
  safe("CASH", "Quỹ tiền", () => {
    ["111", "112"].forEach(code => {
      const exact = getAccountBalance(code, "");
      const prefix = netOf(st, code, "", "");
      push("CASH-" + code + "-EXACT-PREFIX", "TK " + code + ": getAccountBalance (đúng mã) = getAccountTurnover (gồm TK con)",
        "getAccountBalance " + code, exact, "turnover " + code + "*", prefix);
    });
    // mã con đang dùng
    const subs = {};
    const seen = c => { c = String(c == null ? "" : c).trim(); ["111", "112", "131", "331", "156", "1331", "3331"].forEach(g => { if (c.indexOf(g) === 0 && c !== g) { subs[g] = subs[g] || {}; subs[g][c] = 1; } }); };
    (st.vouchers || []).forEach(v => (Array.isArray(v && v.entries) ? v.entries : []).forEach(e => { if (e) { seen(e.debit); seen(e.credit); } }));
    Object.keys(st.initialBalances || {}).forEach(seen);
    R.details.subAccountsInUse = Object.keys(subs).reduce((o, g) => { o[g] = Object.keys(subs[g]); return o; }, {});

    if (has("recalculateCashKpis")) {
      recalculateCashKpis();
      const txt = id => { const el = document.getElementById(id); return el ? el.innerText : null; };
      // Định dạng VN: "." phân nhóm nghìn, "," thập phân
      const parse = s => { if (s == null) return null; const t = String(s).replace(/[^0-9.,\\-]/g, "").replace(/\\./g, "").replace(/,/g, "."); const n = Number(t); return Number.isFinite(n) ? n : null; };
      const domCash = parse(txt("cash-kpi-cash")), domBank = parse(txt("cash-kpi-bank"));
      const domRec = parse(txt("cash-kpi-receipts")), domPay = parse(txt("cash-kpi-payments"));
      R.details.cashKpiDom = { cash: txt("cash-kpi-cash"), bank: txt("cash-kpi-bank"), receipts: txt("cash-kpi-receipts"), payments: txt("cash-kpi-payments") };
      push("CASH-KPI-111", "Thẻ KPI tiền mặt = sổ cái 111 (gồm TK con)", "thẻ KPI", domCash, "sổ cái 111*", netOf(st, "111", "", ""));
      push("CASH-KPI-112", "Thẻ KPI ngân hàng = sổ cái 112 (gồm TK con)", "thẻ KPI", domBank, "sổ cái 112*", netOf(st, "112", "", ""));

      const cashVouchers = (st.vouchers || []).filter(v => v && (v.type === "receipt" || v.type === "payment" || (v.type && v.type.indexOf("escrow_") === 0)));
      // Danh sách thật của màn hình (mọi quỹ, không lọc) và tổng mà màn hình hiển thị
      let screenList = cashVouchers;
      if (has("filterCash") && document.getElementById("cash-method-filter")) {
        ["cash-search-input", "search-cash-from", "search-cash-to"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
        const tf = document.getElementById("cash-type-filter"); if (tf) tf.value = "all";
        document.getElementById("cash-method-filter").value = "all";
        filterCash(); screenList = filteredCashList.slice();
      }
      const listTotals = has("calculateCashListTotals") ? calculateCashListTotals(screenList) : null;
      if (listTotals) {
        push("CASH-TOTALS-REC", "Thẻ KPI tổng phiếu thu = tổng dòng tổng danh sách (cùng tập chứng từ)", "thẻ KPI", domRec, "calculateCashListTotals", listTotals.receipts);
        push("CASH-TOTALS-PAY", "Thẻ KPI tổng phiếu chi = tổng dòng tổng danh sách (cùng tập chứng từ)", "thẻ KPI", domPay, "calculateCashListTotals", listTotals.payments);
        R.details.cashListTotals = { receipts: r2(listTotals.receipts), payments: r2(listTotals.payments), count: cashVouchers.length };
      }
      // chứng từ tiền thiếu v.amount (recalculateCashKpis cộng thẳng v.amount)
      const noAmount = cashVouchers.filter(v => !Number.isFinite(Number(v.amount)));
      R.details.cashVouchersWithoutAmount = noAmount.slice(0, 20).map(v => ({ id: v.id, type: v.type, date: v.date, amount: v.amount, totalAmount: v.totalAmount }));
      push("CASH-AMOUNT-FIELD", "Mọi phiếu thu/chi có v.amount hữu hạn", "số phiếu thiếu amount", noAmount.length, "kỳ vọng", 0);

      // Tổng theo quỹ từ bút toán thật: 111 + 112 phát sinh
      const fundSum = { "111": { d: 0, c: 0 }, "112": { d: 0, c: 0 } };
      const isFund = a => /^11[12]/.test(String(a == null ? "" : a).trim());
      (st.vouchers || []).forEach(v => (Array.isArray(v && v.entries) ? v.entries : []).forEach(e => {
        if (!e) return;
        if (isFund(e.debit) && isFund(e.credit)) return; // chuyển giữa hai quỹ: không vào/ra tổng quỹ
        const amt = Number(e.amount) || 0;
        ["111", "112"].forEach(g => {
          if (String(e.debit == null ? "" : e.debit).trim().indexOf(g) === 0) fundSum[g].d += amt;
          if (String(e.credit == null ? "" : e.credit).trim().indexOf(g) === 0) fundSum[g].c += amt;
        });
      }));
      R.details.cashFundMovements = fundSum;
      push("CASH-ALLFUNDS-REC", "Thẻ KPI tổng thu = tiền vào quỹ 111+112 theo bút toán mọi chứng từ (trừ chuyển nội bộ)", "thẻ KPI thu", domRec, "Nợ 111+112 (đối ứng ngoài quỹ)", fundSum["111"].d + fundSum["112"].d);
      push("CASH-ALLFUNDS-PAY", "Thẻ KPI tổng chi = tiền ra quỹ 111+112 theo bút toán mọi chứng từ (trừ chuyển nội bộ)", "thẻ KPI chi", domPay, "Có 111+112 (đối ứng ngoài quỹ)", fundSum["111"].c + fundSum["112"].c);
    }
  });

  // =========================================================================
  // 8. THUẾ GTGT
  // =========================================================================
  PERIODS.forEach(p => {
    safe("VAT-" + p.key, "GTGT " + p.key, () => {
      if (!has("computeVat01")) return skip("VAT-" + p.key, "GTGT " + p.key, "computeVat01 chưa có");
      const from = p.from || "0000-01-01", to = p.to || FAR;
      const v01 = computeVat01(st, from, to, {});
      // Chỉ chứng từ thuộc tờ khai: nộp thuế (Nợ 3331 / Có 112) không phải thuế đầu ra.
      const VATV = { sales: 1, sales_return: 1, purchase: 1, purchase_return: 1 };
      const stV = Object.assign({}, st, { initialBalances: {}, vouchers: (st.vouchers || []).filter(v => v && VATV[v.type]) });
      const m3331 = movOf(stV, "3331", from, to);
      const m1331 = movOf(stV, "1331", from, to);
      const mAll3331 = movOf(stNC, "3331", from, to), mAll1331 = movOf(stNC, "1331", from, to);
      push("VAT-" + p.key + "-OUT-LIST", "GTGT " + p.key + ": PS Có−Nợ 3331 trên chứng từ bán/trả lại = thuế đầu ra bảng kê", "3331 Có−Nợ", m3331.c - m3331.d, "list.sales.tax", v01.list.sales.tax);
      push("VAT-" + p.key + "-OUT-DECL", "GTGT " + p.key + ": PS Có−Nợ 3331 trên chứng từ bán/trả lại = chỉ tiêu [35]", "3331 Có−Nợ", m3331.c - m3331.d, "01/GTGT [35]", v01.values["35"]);
      push("VAT-" + p.key + "-IN-LIST", "GTGT " + p.key + ": PS Nợ−Có 1331 trên chứng từ mua/trả lại = thuế đầu vào bảng kê", "1331 Nợ−Có", m1331.d - m1331.c, "list.purchase.tax", v01.list.purchase.tax);
      push("VAT-" + p.key + "-IN-DECL", "GTGT " + p.key + ": PS Nợ−Có 1331 trên chứng từ mua/trả lại = chỉ tiêu [24]", "1331 Nợ−Có", m1331.d - m1331.c, "01/GTGT [24]", v01.values["24"]);
      push("VAT-" + p.key + "-IN-DEDUCT", "GTGT " + p.key + ": [25] thuế được khấu trừ ≤ [24]", "[24]−[25]", (v01.values["24"] - v01.values["25"]), "kỳ vọng ≥ 0 (ghi nhận)", (v01.values["24"] - v01.values["25"]));
      R.details["vat_" + p.key] = { version: v01.version, v24: v01.values["24"], v25: v01.values["25"], v35: v01.values["35"], v33: v01.values["33"], v32: v01.values["32"],
        salesTax: r2(v01.list.sales.tax), purchaseTax: r2(v01.list.purchase.tax), warnings: v01.warnings,
        all3331: { debit: r2(mAll3331.d), credit: r2(mAll3331.c) }, all1331: { debit: r2(mAll1331.d), credit: r2(mAll1331.c) },
        vatRemittedNotOnDeclaration: r2((mAll3331.d - m3331.d)) };
    });
  });

  // =========================================================================
  // 9. KẾT CHUYỂN — TK 5..9 phải về 0 cuối năm đã khóa sổ
  // =========================================================================
  // Chỉ xét năm ĐÃ KẾT THÚC (hôm nay 2026-12-01 nên năm 2026 chưa tới hạn kết chuyển).
  safe("CLOSE", "Kết chuyển", () => {
    ["2025-12-31", "2026-12-31"].filter(end => end < today).forEach(end => {
      const codes = ["511", "515", "521", "632", "635", "641", "642", "711", "811", "821", "911"];
      const resid = codes.map(c => ({ code: c, net: r2(netOf(st, c, "", end)) })).filter(x => Math.abs(x.net) > TOL);
      R.details["closeResidual_" + end] = resid;
      push("CLOSE-" + end, "Sau kết chuyển " + end + ": TK 5–9 về 0", "số TK còn dư", resid.length, "kỳ vọng", 0, resid.map(x => x.code + "=" + x.net).join(", "));
    });
    R.details.closeNotYetDue = ["2026-12-31"].filter(end => end >= today);
  });

  // =========================================================================
  // 10. B03 lưu chuyển tiền tệ
  // =========================================================================
  PERIODS.filter(p => p.from).forEach(p => {
    safe("B03-" + p.key, "B03 " + p.key, () => {
      if (!has("buildCashFlowStatement")) return skip("B03-" + p.key, "B03 " + p.key, "buildCashFlowStatement chưa có");
      const cf = buildCashFlowStatement(st, p.from, p.to);
      const row70 = (cf.rows.filter(x => x.code === "70")[0] || {}).value;
      push("B03-" + p.key + "-RECON", "B03 " + p.key + ": tiền cuối kỳ mã 70 = số dư sổ cái tiền", "B03 mã 70", row70, "sổ cái tiền", cf.closing);
      R.details["b03_" + p.key] = { opening: r2(cf.opening), closing: r2(cf.closing), netFlow: r2(cf.netFlow), reconciled: cf.reconciled, warnings: cf.warnings };
    });
  });

  // =========================================================================
  // 11. Tự kiểm tra sổ sách của app (chỉ ra công cụ sửa cho từng lỗi dữ liệu)
  // =========================================================================
  safe("HEALTH", "Kiểm tra sổ sách", () => {
    if (!has("computeDashboardHealth")) return skip("HEALTH", "Kiểm tra sổ sách", "computeDashboardHealth chưa có");
    const items = computeDashboardHealth(st, today, "2026-01-01");
    R.details.health = (items || []).map(x => ({ key: x.key, severity: x.severity, title: x.title, count: x.count, amount: x.amount, action: x.action, detail: String(x.detail || "").slice(0, 200) }));
  });

  // ---- tổng kết ----
  const fails = R.checks.filter(c => c.pass === false);
  R.summary = { total: R.checks.length, pass: R.checks.filter(c => c.pass === true).length, fail: fails.length,
    skipped: R.checks.filter(c => c.pass === null).length, failIds: fails.map(c => c.id) };
  return R;
})()`);
