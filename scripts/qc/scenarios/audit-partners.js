'use strict';
// Đối chiếu công nợ đối tác: màn Công nợ ↔ Sổ cái 131/331 ↔ KPI Tổng quan ↔ B01.
// CHỈ ĐỌC: không gọi apply*/resync*, không sửa dữ liệu.
const CORE = `
  const R = n => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const fn = n => typeof window[n] === 'function';
  const O = { errors: [], periods: [], global: {} };
  const guard = (name, f) => { try { return f(); } catch (e) { O.errors.push(name + ': ' + ((e && e.message) || e)); return null; } };
  const st = state;
  const glT = (code, from, to) => {
    if (!fn('getAccountTurnover')) return null;
    const t = getAccountTurnover(st, code, from || '', to || '');
    return { net: R(t.closeDebit - t.closeCredit), openNet: R(t.openDebit - t.openCredit), debit: R(t.debit), credit: R(t.credit) };
  };
  const prevDay = iso => {
    const m = /^(\\d{4})-(\\d{2})-(\\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] - 1)).toISOString().slice(0, 10);
  };
  const sumDebts = rows => {
    const s = { rows: 0, kRec: 0, kOvp: 0, kPay: 0, kSup: 0, n131Close: 0, n131Open: 0,
      closeNet: 0, openNet: 0, dTrans: 0, cTrans: 0, refundAdj: 0, unmatched: null, byId: Object.create(null) };
    (rows || []).forEach(d => {
      const k = fn('getDebtKpiParts') ? getDebtKpiParts(d) : { receivable: 0, overpaid: 0, payable: 0, supplierReceivable: 0 };
      s.rows++;
      s.kRec += k.receivable; s.kOvp += k.overpaid; s.kPay += k.payable; s.kSup += k.supplierReceivable;
      s.n131Close += Number(d.net131Close) || 0;
      s.n131Open += Number(d.net131Open) || 0;
      s.closeNet += (Number(d.closingDebit) || 0) - (Number(d.closingCredit) || 0);
      s.openNet += (Number(d.openingDebit) || 0) - (Number(d.openingCredit) || 0);
      s.dTrans += Number(d.debitTrans) || 0; s.cTrans += Number(d.creditTrans) || 0;
      s.refundAdj += Number(d.customerPayment331As131) || 0;
      if (d.type === 'unmatched') s.unmatched = d;
      s.byId[d.id] = { close: (Number(d.closingDebit) || 0) - (Number(d.closingCredit) || 0),
        open: (Number(d.openingDebit) || 0) - (Number(d.openingCredit) || 0),
        name: d.name, dt: d.declaredType || d.type };
    });
    return s;
  };
`;

const PERIODS = `[
    { id: 'all', from: '', to: '' },
    { id: '2025', from: '2025-01-01', to: '2025-12-31' },
    { id: '2026Q1', from: '2026-01-01', to: '2026-03-31' },
    { id: '2026Q2', from: '2026-04-01', to: '2026-06-30' },
    { id: '2026Q3', from: '2026-07-01', to: '2026-09-30' },
    { id: '2026Q4', from: '2026-10-01', to: '2026-12-31' }
  ]`;

module.exports = async (qc) => {
  const out = {};

  // ---- 1. Số liệu theo kỳ (thuần tính toán, dùng hàm thật của app) ----
  out.math = await qc.js(`(() => {
  ${CORE}
  if (fn('recalculateAccounting')) recalculateAccounting(false);

  ${PERIODS}.forEach(p => {
    const row = { id: p.id, from: p.from, to: p.to, checks: {} };
    const debts = guard(p.id + '.calculatePartnerDebts', () => calculatePartnerDebts(p.from, p.to));
    if (!debts) { O.periods.push(row); return; }
    const s = sumDebts(debts);
    const g131 = glT('131', p.from, p.to), g331 = glT('331', p.from, p.to);
    row.detail = { rows: s.rows, kpiRec: R(s.kRec), kpiOvp: R(s.kOvp), kpiPay: R(s.kPay), kpiSupRec: R(s.kSup),
      sumNet131Close: R(s.n131Close), sumNet131Open: R(s.n131Open), sumCloseNet: R(s.closeNet), sumOpenNet: R(s.openNet),
      sumDebitTrans: R(s.dTrans), sumCreditTrans: R(s.cTrans), refundAdj: R(s.refundAdj) };
    row.ledger = { gl131: g131, gl331: g331 };

    if (g131) {
      row.checks.c1_131_close = { a: g131.net, b: R(s.n131Close), delta: R(g131.net - s.n131Close) };
      const lf = fn('getLedgerNetDebitBalance') ? R(getLedgerNetDebitBalance('131', p.to)) : null;
      row.checks.c2_131_twoLedgerFns = { a: lf, b: g131.net, delta: lf === null ? null : R(lf - g131.net) };
    }
    if (g131 && g331) {
      const glBoth = R(g131.net + g331.net);
      row.checks.c3_both_close = { a: glBoth, b: R(s.closeNet), delta: R(glBoth - s.closeNet) };
      const kpiSigned = R(s.kRec - s.kOvp + s.kSup - s.kPay);
      row.checks.c4_b01_plug = { a: glBoth, b: kpiSigned, delta: R(glBoth - kpiSigned) };
      row.checks.c5_331_close = { a: R(g331.net), b: R(s.closeNet - s.n131Close), delta: R(g331.net - (s.closeNet - s.n131Close)) };
      row.checks.c6_turnover_debit = { a: R(g131.debit + g331.debit), b: R(s.dTrans), delta: R(g131.debit + g331.debit - s.dTrans) };
      row.checks.c7_turnover_credit = { a: R(g131.credit + g331.credit), b: R(s.cTrans), delta: R(g131.credit + g331.credit - s.cTrans) };
      row.checks.c8_open_both = { a: R(g131.openNet + g331.openNet), b: R(s.openNet), delta: R(g131.openNet + g331.openNet - s.openNet) };
      row.checks.c9_kpi131_bridge = { a: R(s.kRec - s.kOvp - g131.net), b: R(s.refundAdj), delta: R(s.kRec - s.kOvp - g131.net - s.refundAdj) };
    }

    const rec = guard(p.id + '.computeDebt131Reconciliation', () => computeDebt131Reconciliation(debts, p.from, p.to));
    if (rec) row.recon = { ledgerClose: R(rec.ledgerClose), detailClose: R(rec.detailClose), closeDiff: R(rec.closeDiff), closeMatched: rec.closeMatched,
      ledgerOpen: R(rec.ledgerOpen), detailOpen: R(rec.detailOpen), openDiff: R(rec.openDiff), openMatched: rec.openMatched,
      refund331Adj: R(rec.refund331Adj), other331Adj: R(rec.other331Adj), kpiNet: R(rec.kpiNet),
      initialLedgerOpening: R(rec.initialLedgerOpening), partnerOpeningSum: R(rec.partnerOpeningSum),
      initialOpeningDiff: R(rec.initialOpeningDiff), initialOpeningMatched: rec.initialOpeningMatched };

    // B01 — phải truyền ĐÚNG state toàn cục, nếu không trPartnerDebtSides trả null
    const bs = guard(p.id + '.buildBalanceSheet', () => (fn('buildBalanceSheet') ? buildBalanceSheet(state, p.to || '') : null));
    if (bs) {
      const by = {}; (bs.rows || []).forEach(r => { if (r && r.code) by[r.code] = Number(r.value) || 0; });
      row.b01 = { form: bs.form, partnerBased: bs.partnerBased, balanced: bs.balanced,
        l131: R(by['131']), l132: R(by['132']), l311: R(by['311']), l312: R(by['312']),
        warnings: (bs.warnings || []).filter(w => /131|331/.test(String(w))).slice(0, 3) };
      row.checks.c10_b01_vs_kpi = { a: R((by['131'] || 0) - (by['312'] || 0) + (by['132'] || 0) - (by['311'] || 0)),
        b: R(s.kRec - s.kOvp + s.kSup - s.kPay), delta: null };
      row.checks.c10_b01_vs_kpi.delta = R(row.checks.c10_b01_vs_kpi.a - row.checks.c10_b01_vs_kpi.b);
    }

    // Liên tục kỳ: số dư cuối đến (from−1) phải = số dư đầu kỳ của kỳ (from, to)
    if (p.from) {
      const prev = guard(p.id + '.prevClose', () => calculatePartnerDebts('', prevDay(p.from)));
      if (prev) {
        const ps = sumDebts(prev);
        let bad = 0, sumGap = 0; const top = [];
        Object.keys(s.byId).forEach(id => {
          const a = ps.byId[id] ? ps.byId[id].close : 0;
          const b = s.byId[id].open;
          const g = R(a - b);
          if (Math.abs(g) > 1) { bad++; sumGap += g; if (top.length < 10) top.push({ id: id, name: s.byId[id].name, dt: s.byId[id].dt, prevClose: R(a), open: R(b), gap: g }); }
        });
        row.checks.c11_continuity = { a: R(ps.closeNet), b: R(s.openNet), delta: R(ps.closeNet - s.openNet), badPartners: bad, sumGap: R(sumGap), top: top };
      }
    }
    O.periods.push(row);
  });
  return O;
})()`);

  // ---- 2. Số dư đầu kỳ, chứng từ mồ côi, chứng từ không ngày, remainingDebt ----
  out.global = await qc.js(`(() => {
  ${CORE}
  const G = {};

  // A. Tổng số dư đầu kỳ đối tác ↔ initialBalances 131/331
  const tot = fn('computePartnerOpeningTotals') ? computePartnerOpeningTotals(st.partners, st.partnerOpeningBalances) : null;
  const ibNet = code => { const ib = (st.initialBalances || {})[code]; return ib ? ((ib.type === 'credit' ? -1 : 1) * (Number(ib.balance) || 0)) : null; };
  G.opening = { declared131: R(ibNet('131')), declared331: R(ibNet('331')),
    partners131: tot ? R(tot.customerNet) : null, partners331: tot ? R(tot.supplierNet) : null,
    gap131: tot && ibNet('131') !== null ? R(ibNet('131') - tot.customerNet) : null,
    gap331: tot && ibNet('331') !== null ? R(-ibNet('331') - tot.supplierNet) : null,
    has131Account: !!(st.initialBalances || {})['131'], has331Account: !!(st.initialBalances || {})['331'] };

  // Đối tác type='both' — computePartnerOpeningTotals dồn hết sang 131
  let bothWithOpening = 0, bothOpeningNet = 0, typeCount = Object.create(null);
  (st.partners || []).forEach(p => {
    if (!p) return;
    typeCount[p.type || '(rỗng)'] = (typeCount[p.type || '(rỗng)'] || 0) + 1;
    const op = (st.partnerOpeningBalances || {})[p.id];
    if (!op) return;
    const net = (Number(op.debit) || 0) - (Number(op.credit) || 0);
    if (p.type === 'both' && net !== 0) { bothWithOpening++; bothOpeningNet += net; }
  });
  G.opening.partnerTypes = typeCount;
  G.opening.bothWithOpening = bothWithOpening;
  G.opening.bothOpeningNet = R(bothOpeningNet);

  // B. Phân loại TỪNG chứng từ: sổ cái thấy gì, công nợ chi tiết thấy gì
  const partnerIds = new Set((st.partners || []).map(p => p && p.id));
  const resolve = fn('createVoucherPartnerResolver') ? createVoucherPartnerResolver(st.partners) : (v => v && v.partnerId);
  const B = { catalog131: 0, catalog331: 0, unmatched131: 0, unmatched331: 0, dropped131: 0, dropped331: 0,
    droppedRows: [], noDate: 0, noDate131: 0, noDate331: 0, inferredVouchers: 0, inferred131: 0, inferred331: 0,
    emptyPartnerIdResolvedToCatalog: 0, ledger131: 0, ledger331: 0, ledgerNoEntries: 0 };
  (st.vouchers || []).forEach(v => {
    if (!v) return;
    let d131 = 0, c131 = 0, d331 = 0, c331 = 0;
    (Array.isArray(v.entries) ? v.entries : []).forEach(e => {
      if (!e) return;
      const a = Number(e.amount) || 0;
      const dr = String(e.debit == null ? '' : e.debit), cr = String(e.credit == null ? '' : e.credit);
      if (dr.indexOf('131') === 0) d131 += a;
      if (cr.indexOf('131') === 0) c131 += a;
      if (dr.indexOf('331') === 0) d331 += a;
      if (cr.indexOf('331') === 0) c331 += a;
    });
    const n131 = d131 - c131, n331 = d331 - c331;
    B.ledger131 += n131; B.ledger331 += n331;
    const dateStr = String(v.date == null ? '' : v.date);
    if (!/^\\d{4}-\\d{2}-\\d{2}/.test(dateStr) && (n131 || n331)) { B.noDate++; B.noDate131 += n131; B.noDate331 += n331; }

    const hasEntries = Array.isArray(v.entries) && v.entries.length > 0;
    const de = fn('getVoucherDebtEntries') ? getVoucherDebtEntries(v) : [];
    if (!hasEntries && de.length > 0) {
      B.inferredVouchers++;
      de.forEach(e => {
        const a = Number(e.amount) || 0;
        if (String(e.debit || '').indexOf('131') === 0) B.inferred131 += a;
        if (String(e.credit || '').indexOf('131') === 0) B.inferred131 -= a;
        if (String(e.debit || '').indexOf('331') === 0) B.inferred331 += a;
        if (String(e.credit || '').indexOf('331') === 0) B.inferred331 -= a;
      });
    }
    if (!n131 && !n331) return;
    const pid = resolve(v);
    const inCatalog = partnerIds.has(pid);
    if (!v.partnerId && inCatalog) B.emptyPartnerIdResolvedToCatalog++;
    if (v.partnerId && inCatalog) { B.catalog131 += n131; B.catalog331 += n331; return; }
    const auditable = fn('isPartnerAuditVoucher') ? isPartnerAuditVoucher(v) : true;
    if (!inCatalog && auditable && de.length > 0) { B.unmatched131 += n131; B.unmatched331 += n331; return; }
    B.dropped131 += n131; B.dropped331 += n331;
    if (B.droppedRows.length < 25) B.droppedRows.push({ id: v.id, date: v.date, type: v.type,
      partnerId: v.partnerId == null ? null : String(v.partnerId), resolved: String(pid || ''),
      inCatalog: inCatalog, auditable: auditable, debtEntries: de.length,
      n131: R(n131), n331: R(n331) });
  });
  ['catalog131','catalog331','unmatched131','unmatched331','dropped131','dropped331','noDate131','noDate331','inferred131','inferred331','ledger131','ledger331'].forEach(k => { B[k] = R(B[k]); });
  G.buckets = B;

  // C. remainingDebt FIFO ↔ số dư đối tác (chỉ toàn kỳ — remainingDebt là trạng thái hiện tại)
  const all = guard('all.calculatePartnerDebts', () => calculatePartnerDebts('', ''));
  if (all) {
    const rem = Object.create(null);
    (st.vouchers || []).forEach(v => {
      if (!v) return;
      const t = v.type;
      if (t !== 'sales' && t !== 'purchase' && t !== 'sales_return' && t !== 'purchase_return') return;
      const pid = resolve(v);
      if (!pid) return;
      const o = rem[pid] || (rem[pid] = { ar: 0, ap: 0 });
      const rd = Number(v.remainingDebt) || 0;
      if (t === 'sales' || t === 'sales_return') o.ar += rd; else o.ap += rd;
    });
    let sumAr = 0, sumAp = 0, badAr = 0, badAp = 0, gapAr = 0, gapAp = 0; const top = [];
    all.forEach(d => {
      if (!d || d.type === 'unmatched') return;
      const k = getDebtKpiParts(d);
      const r = rem[d.id] || { ar: 0, ap: 0 };
      sumAr += r.ar; sumAp += r.ap;
      const ga = R((k.receivable - k.overpaid) - r.ar);
      const gp = R((k.payable - k.supplierReceivable) - r.ap);
      if (Math.abs(ga) > 1) { badAr++; gapAr += ga; }
      if (Math.abs(gp) > 1) { badAp++; gapAp += gp; }
      if ((Math.abs(ga) > 1 || Math.abs(gp) > 1) && top.length < 400) top.push({ id: d.id, name: d.name, dt: d.declaredType || d.type, ga: ga, gp: gp });
    });
    top.sort((a, b) => (Math.abs(b.ga) + Math.abs(b.gp)) - (Math.abs(a.ga) + Math.abs(a.gp)));
    const s = sumDebts(all);
    G.remainingDebt = { sumRemainAr: R(sumAr), sumRemainAp: R(sumAp), kpiNetAr: R(s.kRec - s.kOvp), kpiNetAp: R(s.kPay - s.kSup),
      totalGapAr: R(s.kRec - s.kOvp - sumAr), totalGapAp: R(s.kPay - s.kSup - sumAp),
      badPartnersAr: badAr, badPartnersAp: badAp, sumGapAr: R(gapAr), sumGapAp: R(gapAp), top: top.slice(0, 12) };
  }
  G.errors = O.errors;
  return G;
})()`);

  // ---- 2b. Tuổi nợ Tổng quan ↔ KPI phải thu, và Sổ chi tiết ↔ dòng danh sách ----
  out.aging = await qc.js(`(() => {
  ${CORE}
  const A = {};
  const debts = calculatePartnerDebts('', '');
  const s = sumDebts(debts);
  A.kpiReceivableGross = R(s.kRec);
  A.kpiReceivableNet = R(s.kRec - s.kOvp);

  if (fn('buildDashboardDebtItems')) {
    const items = buildDashboardDebtItems('');
    let invoice = 0, opening = 0, invN = 0, opN = 0;
    items.forEach(it => {
      if (!it.receivable) return;
      const v = Number(it.remainingDebt) || 0;
      if (it.isOpening) { opening += v; opN++; } else { invoice += v; invN++; }
    });
    A.agingTotal = R(invoice + opening);
    A.agingFromInvoices = R(invoice); A.agingInvoiceCount = invN;
    A.agingFromOpening = R(opening); A.agingOpeningCount = opN;
    // KIỂM TRA: biểu đồ tuổi nợ và thẻ KPI nằm trên CÙNG màn Tổng quan, phải bằng nhau.
    A.check_aging_vs_kpi = { a: R(invoice + opening), b: R(s.kRec), delta: R(invoice + opening - s.kRec), pass: Math.abs(invoice + opening - s.kRec) <= 1 };
  }

  // Tách HAI nguyên nhân của phần tuổi nợ ghi thừa:
  //   (a) đọc opening.debit GỘP thay vì ròng (debit − credit) — sai ngay từ ngày đầu;
  //   (b) phần số dư đầu kỳ RÒNG đã được thu sau đó, FIFO đã trừ vào openingRemaining.
  const byId = Object.create(null); debts.forEach(d => { byId[d.id] = d; });
  const SP = { partners: 0, bothSides: 0, sumDebitGross: 0, sumNetPositive: 0, grossVsNetPart: 0,
    settledPart: 0, excessTotal: 0, unsettledNet: 0 };
  const SUP = { partners: 0, bothSides: 0, sumCreditGross: 0, sumNetPositive: 0, grossVsNetPart: 0,
    settledPart: 0, excessTotal: 0, unsettledNet: 0 };
  const exTop = [];
  (st.partners || []).forEach(p => {
    if (!p) return;
    const op = (st.partnerOpeningBalances || {})[p.id];
    if (!op) return;
    const dr = Number(op.debit) || 0, cr = Number(op.credit) || 0;
    const supplier = p.type === 'supplier';
    const gross = supplier ? cr : dr;
    if (gross <= 0) return;
    const netPos = Math.max(supplier ? cr - dr : dr - cr, 0);
    const d = byId[p.id];
    const k = d ? getDebtKpiParts(d) : null;
    const bal = k ? Math.max(supplier ? k.payable - k.supplierReceivable : k.receivable - k.overpaid, 0) : 0;
    const T = supplier ? SUP : SP;
    T.partners++;
    if (dr > 0 && cr > 0) T.bothSides++;
    if (supplier) T.sumCreditGross += gross; else T.sumDebitGross += gross;
    T.sumNetPositive += netPos;
    T.excessTotal += Math.max(0, gross - bal);
    T.settledPart += Math.max(0, netPos - bal);
    T.grossVsNetPart += Math.max(0, gross - bal) - Math.max(0, netPos - bal);
    T.unsettledNet += Math.min(netPos, bal);
    const excess = Math.max(0, gross - bal);
    if (!supplier && excess > 1 && exTop.length < 400) exTop.push({ id: p.id, name: p.name,
      openDebit: R(dr), openCredit: R(cr), openNet: R(netPos), balance: R(bal), excess: R(excess),
      fromGrossVsNet: R(Math.max(0, gross - bal) - Math.max(0, netPos - bal)) });
  });
  [SP, SUP].forEach(T => Object.keys(T).forEach(k => { if (typeof T[k] === 'number') T[k] = R(T[k]); }));
  exTop.sort((a, b) => b.excess - a.excess);
  A.openingExcessReceivable = SP;
  A.openingExcessPayable = SUP;
  A.openingExcessTop = exTop.slice(0, 8);

  // Sổ chi tiết (modal) ↔ dòng danh sách: 40 đối tác số dư lớn nhất, cả hai vai trò
  const rows = debts.filter(d => d && d.type !== 'unmatched')
    .map(d => ({ d: d, abs: Math.abs((Number(d.closingDebit) || 0) - (Number(d.closingCredit) || 0)) }))
    .sort((x, y) => y.abs - x.abs).slice(0, 40);
  const bad = []; let checked = 0;
  rows.forEach(({ d }) => {
    const p = (st.partners || []).find(x => x && x.id === d.id);
    if (!p || !fn('calculatePartnerDebtLedger')) return;
    const role = d.debtRole === 'supplier' ? 'supplier' : 'customer';
    const L = guard('ledger.' + d.id, () => calculatePartnerDebtLedger([p], '', '', role));
    if (!L) return;
    checked++;
    const rowNet = (Number(d.closingDebit) || 0) - (Number(d.closingCredit) || 0);
    const ledNet = L.closingBothSides
      ? L.closingBothSides.debit - L.closingBothSides.credit
      : (L.role === 'supplier' ? -L.closingVal : L.closingVal);
    const g = R(rowNet - ledNet);
    if (Math.abs(g) > 1) bad.push({ id: d.id, name: d.name, role: L.role, rowNet: R(rowNet), ledgerNet: R(ledNet), gap: g });
  });
  A.ledgerModalVsRow = { checked: checked, mismatched: bad.length, top: bad.slice(0, 10) };
  A.errors = O.errors;
  return A;
})()`);

  // ---- 3. Màn hình: KPI Tổng quan ↔ KPI Công nợ ↔ panel đối chiếu ----
  out.screens = await qc.js(`(async () => {
    const txt = id => { const el = document.getElementById(id); return el ? (el.innerText || '').replace(/\\s+/g, ' ').trim() : null; };
    const num = s => { if (s == null) return null; const neg = /[-−]/.test(s); const d = String(s).replace(/[^0-9]/g, ''); return d ? (neg ? -1 : 1) * Number(d) : 0; };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const S = {};
    try { if (typeof switchTab === 'function') switchTab('dashboard'); } catch (e) { S.dashErr = String(e && e.message || e); }
    await sleep(2500);
    S.dashboard = { receivable: num(txt('kpi-debt-receivable')), payable: num(txt('kpi-debt-payable')),
      supplierReceivable: num(txt('kpi-debt-supplier-receivable')),
      rawRec: txt('kpi-debt-receivable'), rawPay: txt('kpi-debt-payable') };
    try { if (typeof switchTab === 'function') switchTab('debts'); } catch (e) { S.debtErr = String(e && e.message || e); }
    await sleep(500);
    try { if (typeof switchDebtsViewTab === 'function') switchDebtsViewTab('overview'); } catch (e) { S.viewErr = String(e && e.message || e); }
    await sleep(3000);
    const kpiText = txt('debt-overview-kpis') || '';
    S.debtsKpiRaw = kpiText.slice(0, 400);
    const grab = label => { const i = kpiText.indexOf(label); if (i < 0) return null; const m = /([0-9][0-9.]*)\\s*[\\u0111\\u20ab]/.exec(kpiText.slice(i, i + 160)); return m ? num(m[1]) : null; };
    S.debtsScreen = { receivable: grab('Tổng Phải Thu'), payable: grab('Tổng Phải Trả NCC'), supplierReceivable: grab('NCC Trả Thừa') };
    const audit = txt('debt-audit-content') || '';
    S.auditHasKhop = /Khớp/.test(audit);
    const pick = label => { const i = audit.indexOf(label); if (i < 0) return null; const m = /([-\\u2212+]?[0-9][0-9.]*)\\s*[\\u0111\\u20ab]/.exec(audit.slice(i + label.length, i + label.length + 120)); return m ? num(m[1]) : null; };
    S.audit = {
      ledger131: pick('Sổ cái TK 131 (số dư'),
      detail131: pick('Công nợ chi tiết (Σ 131)'),
      closeDiff: pick('Chênh lệch (Sổ cái − Chi tiết)'),
      declaredOpening: pick('Số dư đầu kỳ khai báo trên Sổ cái TK 131'),
      partnerOpeningSum: pick('Σ số dư đầu kỳ đối tác (phía 131)'),
      openingDiff: pick('Chênh lệch số dư đầu kỳ')
    };
    S.auditMentions331 = /TK 331|Σ 331/.test(audit);
    S.dateRange = (typeof getDebtDateRange === 'function') ? getDebtDateRange() : null;
    return S;
  })()`);

  return out;
};
