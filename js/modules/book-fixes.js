/* ==========================================================================
   SỬA SỔ CÓ XÁC NHẬN — trích lương/BHXH bị bỏ sót, số dư đầu kỳ chưa cân, mã hàng đã xóa còn trên chứng từ.
   Mẫu như computeCashAccountFixSuggestions / applyCashAccountFixes (debts.js): compute chỉ đọc,
   apply cần người dùng không phải "chỉ xem", hỏi xác nhận, bỏ qua kỳ đã khóa sổ, ghi sổ lại, lưu & đồng bộ.
   Không có gì được áp dụng tự động.
   ========================================================================== */

const BF_FOLD = text => String(text || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d");
const bfRound2 = n => Math.round(n * 100) / 100;
const bfMonthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const bfReadOnly = () => !!(typeof window !== "undefined" && window.currentUser && window.currentUser.role === "viewer");
const bfLocked = v => typeof isVoucherInLockedPeriod === "function" && isVoucherInLockedPeriod(state, v);
const bfMoney = v => (typeof formatVND === "function" ? formatVND(v) : String(Math.round(v)));
const bfDate = d => (typeof formatDateDisplay === "function" ? formatDateDisplay(d) : d);
const bfEsc = v => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
const bfConfirm = (title, message, confirmText) => typeof showConfirmModal === "function"
  ? showConfirmModal({ title, message, confirmText, cancelText: "Hủy bỏ", type: "warning" }) : Promise.resolve(true);

// Ngày mở sổ: ngày chứng từ ghi sổ sớm nhất (báo giá, đơn đặt hàng không ghi sổ).
function getBooksOpeningDate() {
  return (state.vouchers || []).reduce((min, v) => {
    if (!v || !v.date || v.type === "sales_quotation" || v.type === "purchase_order") return min;
    const d = String(v.date).slice(0, 10);
    return !min || d < min ? d : min;
  }, "");
}

// Kỳ nêu trong diễn giải: "T6/2025", "tháng 13 /2025", "t11", "tháng 01", "T1+ tết 2025", "tết 2025".
// Trả về { end, label, kind: "month"|"year" } hoặc null. Tháng không ghi năm: năm của ngày chi, lùi một năm khi tháng
// lớn hơn tháng chi (chi lương T12 vào tháng 1). Lương tháng 13 tính vào tháng 12.
function parseDescribedPeriod(description, payDate) {
  const desc = BF_FOLD(description);
  const payY = Number(String(payDate || "").slice(0, 4)), payM = Number(String(payDate || "").slice(5, 7));
  const mm = desc.match(/(?:^|[^a-z0-9])(?:t|thang)\s*(\d{1,2})(?!\d)(?:\s*\/\s*(\d{4}))?/);
  if (mm) {
    let month = Number(mm[1]);
    if (month >= 1 && month <= 13) {
      let year = mm[2] ? Number(mm[2]) : payY;
      if (!mm[2] && payY && (month === 13 ? payM <= 6 : month > payM)) year -= 1;
      if (year) {
        const label = `${month === 13 ? "tháng 13" : "T" + month}/${year}`;
        if (month === 13) month = 12;
        return { end: bfMonthEnd(year, month), label, kind: "month" };
      }
    }
  }
  const yy = desc.match(/(?:^|[^0-9])(20\d{2})(?![0-9])/);
  if (yy) return { end: `${yy[1]}-12-31`, label: `năm ${yy[1]}`, kind: "year" };
  return null;
}

// Loại khoản chi theo TK Nợ và diễn giải: "salary" | "bonus" | "insurance" | "vat" | null.
// Hoa hồng/trích thầu (quy tắc chuyển 641) và "lương" là tên đường/địa danh ("Lương Thế Vinh", "Đô Lương") không phải lương.
function classifyPayrollPayment(account, description) {
  const acc = String(account ?? "").trim();
  const desc = BF_FOLD(description);
  if (acc === "334") {
    if (/hoa hong|(^|[^a-z])(chi|trich) thau/.test(desc)) return null;
    if (/(^|[^a-z])(chi|tra|thanh toan) (tien )?thuong([^a-z]|$)|thuong tet|(^|[^a-z])li xi([^a-z]|$)/.test(desc)) return "bonus";
    if (/(^|[^a-z])(chi|tra|thanh toan) (tien )?luong([^a-z]|$)|(^|[^a-z])luong (t|thang)\s*\d/.test(desc)) return "salary";
    return null;
  }
  if (acc === "338") return /(^|[^a-z])bh(xh|x|yt|tn)([^a-z]|$)|bao hiem/.test(desc) ? "insurance" : null;
  if (acc === "3331" || acc === "333") {
    // Phiếu gộp thuế với phí vận chuyển/bốc xếp không phải một khoản thuế GTGT phải nộp.
    if (/\+|van chuyen|boc xep|(^|[^a-z0-9])phi([^a-z0-9]|$)|nhap khau|(^|[^a-z])nk([^a-z]|$)/.test(desc)) return null;
    return desc.includes("gtgt") ? "vat" : null;
  }
  return null;
}

// Kỳ của khoản chi so với ngày mở sổ. Không nêu kỳ: lương/BHXH/GTGT (khoản trả theo tháng, hạn nộp tháng sau)
// chi ngay trong tháng mở sổ là của tháng trước ngày mở sổ; khoản thưởng không nêu kỳ thuộc ngày chi.
function resolvePaymentPeriod(v, kind, description, openingDate) {
  const period = parseDescribedPeriod(description, v.date);
  if (period) return { ...period, preOpening: !!openingDate && period.end < openingDate, inferred: false };
  const periodic = kind !== "bonus";
  if (periodic && openingDate && String(v.date || "").slice(0, 7) === openingDate.slice(0, 7)) {
    return { end: "", label: "kỳ trước ngày mở sổ (chi trong tháng mở sổ, không ghi kỳ)", kind: "inferred", preOpening: true, inferred: true };
  }
  return null;
}

const PAYROLL_ACCRUAL_NO_SPLIT = "Chưa tách 10,5% BHXH/BHYT/BHTN phần người lao động (trừ vào lương) vì không có bảng lương";
const payrollAccrualExpenseAccount = () => (isTT99Family(state.accountingStandard) ? "642" : "6422");
const payrollAccrualId = (paymentId, account) => `${account === "338" ? "TBH" : "TL"}-${paymentId}`;

// Quét phiếu chi Nợ 334/338/3331: { rows (đề xuất trích), preOpening (khoản của kỳ trước ngày mở sổ) }.
function scanPayrollPayments() {
  const openingDate = getBooksOpeningDate();
  const accrued = new Set();
  (state.vouchers || []).forEach(v => { if (v && v.accrualFor) accrued.add(String(v.accrualFor)); });
  const ids = new Set((state.vouchers || []).map(v => v && String(v.id)));
  const out = { openingDate, rows: [], preOpening: [] };
  (state.vouchers || []).forEach(v => {
    if (!v || v.type !== "payment" || !Array.isArray(v.entries)) return;
    v.entries.forEach((e, index) => {
      if (!e) return;
      const account = String(e.debit ?? "").trim();
      const description = e.desc || v.description || "";
      const kind = classifyPayrollPayment(account, description);
      const amount = bfRound2(Number(e.amount) || 0);
      if (!kind || !(amount > 0)) return;
      const period = resolvePaymentPeriod(v, kind, description, openingDate);
      const base = { paymentId: v.id, paymentDate: v.date || "", account: kind === "vat" ? "3331" : account, amount, description, kind, period: period ? period.label : "" };
      if (period && period.preOpening) { out.preOpening.push(base); return; }
      if (kind === "vat") return; // thuế GTGT trong kỳ đã có Có 3331 từ hóa đơn bán — không trích
      const suffix = v.entries.length > 1 ? `-${index + 1}` : "";
      const id = payrollAccrualId(v.id, account) + suffix;
      if (accrued.has(String(v.id)) || ids.has(id)) return;
      const date = period && period.kind === "month" && period.end >= (openingDate || "") ? period.end : String(v.date || "").slice(0, 10);
      // Bảng lương của tháng đã ghi sổ (BL-YYYY-MM) thì lương tháng đó đã có Có 334.
      if (kind === "salary" && ids.has(`BL-${date.slice(0, 7)}`)) return;
      out.rows.push({
        ...base, id, date, expenseAccount: payrollAccrualExpenseAccount(),
        reason: `${account === "338" ? "Đã nộp BHXH (Nợ 338)" : "Đã chi lương/thưởng (Nợ 334)"} nhưng chưa có bút toán trích Có ${account}: ghi chi phí bằng số đã chi${date !== String(v.date || "").slice(0, 10) ? `, ngày cuối ${period.label}` : ", ngày chi"}. ${PAYROLL_ACCRUAL_NO_SPLIT}.`
      });
    });
  });
  const byDate = (a, b) => String(a.date || a.paymentDate).localeCompare(String(b.date || b.paymentDate)) || String(a.paymentId).localeCompare(String(b.paymentId));
  // Hai phiếu cùng TK cùng kỳ (vd. nộp BHXH T04/2026 hai lần): vẫn đề xuất theo số đã chi, nhưng đánh dấu để kế toán xem.
  const seen = new Map();
  out.rows.forEach(r => { if (r.kind !== "bonus" && r.period) { const k = `${r.account}|${r.period}`; seen.set(k, (seen.get(k) || 0) + 1); } });
  out.rows.forEach(r => { if (r.kind !== "bonus" && r.period && seen.get(`${r.account}|${r.period}`) > 1) r.warning = `Có hơn một phiếu chi ${r.account} cho ${r.period} — kiểm tra trùng.`; });
  out.rows.sort(byDate);
  out.preOpening.sort(byDate);
  return out;
}

// Đề xuất phiếu kế toán Nợ chi phí quản lý / Có 334 (Có 338) bằng số đã chi. Chỉ đọc.
// Lịch kỳ chỉ đếm một năm; thẻ lập phiếu cho mọi năm, nên ghi rõ khoảng năm khi có hơn một năm.
function accrualYearSpan(rows) {
  const years = [...new Set(rows.map(r => String(r.date || r.paymentDate).slice(0, 4)))].sort();
  return years.length > 1 ? `, năm ${years[0]} đến ${years[years.length - 1]}` : "";
}

function computePayrollAccrualSuggestions() {
  return scanPayrollPayments().rows;
}

function buildPayrollAccrualVoucher(r) {
  const what = r.account === "338" ? "Trích BHXH" : r.kind === "bonus" ? "Trích thưởng" : "Trích lương";
  const desc = `${what}${r.period && r.date !== r.paymentDate ? " " + r.period : ""} (theo phiếu chi ${r.paymentId}; ${PAYROLL_ACCRUAL_NO_SPLIT.toLowerCase()})`;
  return {
    id: r.id, type: "general_journal", date: r.date, description: desc,
    amount: r.amount, totalAmount: r.amount, accrualFor: r.paymentId, payrollAccrual: r.account, isManual: true,
    entries: [{ debit: r.expenseAccount, credit: r.account, amount: r.amount, desc }],
    _updatedAt: Date.now(), _sessionId: typeof clientSessionId !== "undefined" ? clientSessionId : ""
  };
}

async function applyPayrollAccrualSuggestions() {
  if (bfReadOnly()) { showToast("Tài khoản chỉ xem không được lập chứng từ.", "error"); return { created: [], skipped: 0 }; }
  const rows = computePayrollAccrualSuggestions();
  if (!rows.length) { showToast("Không còn khoản lương/BHXH nào cần trích.", "info"); return { created: [], skipped: 0 }; }
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const ok = await bfConfirm("Trích lương, BHXH bị bỏ sót",
    `Lập ${rows.length} phiếu kế toán Nợ ${payrollAccrualExpenseAccount()} / Có 334 hoặc Có 338, tổng ${bfMoney(total)}, bằng đúng số đã chi trên từng phiếu chi. `
    + `Ngày ghi là ngày cuối tháng nêu trong diễn giải (không nêu thì ngày chi). ${PAYROLL_ACCRUAL_NO_SPLIT}; khi có bảng lương cần lập lại theo bảng lương.`,
    "Lập phiếu trích");
  if (!ok) return { created: [], skipped: 0 };
  const created = [];
  let skipped = 0;
  rows.forEach(r => {
    const v = buildPayrollAccrualVoucher(r);
    if (bfLocked(v)) { skipped++; return; }
    state.vouchers.push(v);
    created.push(v);
  });
  const note = skipped ? ` Bỏ qua ${skipped} phiếu thuộc kỳ đã khóa sổ.` : "";
  if (!created.length) { showToast(note.trim(), "warning"); return { created, skipped }; }
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    const drop = new Set(created);
    state.vouchers = state.vouchers.filter(v => !drop.has(v));
    if (typeof recalculateAccounting === "function") recalculateAccounting(false);
    console.error("[BookFixes] Lưu phiếu trích lương thất bại:", err);
    showToast("Không lưu được phiếu trích: " + err.message, "error");
    return { created: [], skipped };
  }
  if (typeof logUserAction === "function") {
    logUserAction("Trích lương bị bỏ sót", `Lập ${created.length} phiếu (${bfMoney(created.reduce((s, v) => s + v.amount, 0))}): ${created.slice(0, 30).map(v => `${v.id} ${v.entries[0].debit}/${v.entries[0].credit} ${Math.round(v.amount)}`).join("; ")}${created.length > 30 ? "…" : ""}`);
  }
  showToast(`Đã lập ${created.length} phiếu trích lương/BHXH.${note}`, "success");
  if (typeof markAllTabsDirty === "function") markAllTabsDirty();
  renderPayrollAccrualBlock();
  return { created: created.map(v => v.id), skipped };
}

/* ------------------------- Số dư đầu kỳ chưa cân ------------------------- */

// Tổng dư Nợ / dư Có đầu kỳ như kiểm tra ở Tổng quan (dashboard.js): TT133 đọc 244/344 gộp vào 1386/3386.
function openingBalanceTotals(st = state) {
  const std = st.accountingStandard;
  const codes = new Set(Object.keys(st.initialBalances || {}).filter(code => !isHiddenOpeningAlias(code, std)));
  if (!isTT99Family(std) && typeof TT133_OPENING_ALIASES === "object") Object.keys(TT133_OPENING_ALIASES).forEach(code => codes.add(code));
  let debit = 0, credit = 0;
  codes.forEach(code => {
    const ob = getOpeningBalanceForAccount(st.initialBalances, code, std);
    if (ob.type === "credit") credit += Number(ob.balance) || 0; else debit += Number(ob.balance) || 0;
  });
  return { debit, credit, difference: bfRound2(debit - credit) };
}

const OPENING_PLUG_ACCOUNT = "4211";
const OPENING_PLUG_NOTE = "Đây là số cân đối cho phần số liệu bị thiếu trước ngày mở sổ, không phải số thật; phải thay bằng số thật (vốn góp, vay, lợi nhuận lũy kế…) khi có BCTC năm 2024.";
const openingSigned = code => {
  const ob = (state.initialBalances || {})[code];
  return ob ? (ob.type === "credit" ? -1 : 1) * (Number(ob.balance) || 0) : 0; // + dư Nợ, − dư Có
};

// { difference, lines: [{ account, side, amount, reason, evidence? , before?, after? }] }
// difference = dư Nợ − dư Có đầu kỳ hiện tại. Dòng 334/338/3331: khoản chi sau ngày mở sổ cho kỳ trước (chỉ khi TK chưa có
// số dư đầu kỳ). Phần còn lại vào 4211; 4211 đã có số dư thì điều chỉnh số dư đó (dùng lại được sau các lần sửa khác).
function computeOpeningBalancePlug() {
  const { difference } = openingBalanceTotals();
  const lines = [];
  const scan = scanPayrollPayments();
  const groups = new Map();
  scan.preOpening.forEach(p => {
    const g = groups.get(p.account) || { amount: 0, items: [] };
    g.amount += p.amount;
    g.items.push(p);
    groups.set(p.account, g);
  });
  const label = { "334": "lương phải trả", "338": "BHXH phải nộp", "3331": "thuế GTGT phải nộp" };
  let remaining = difference;
  ["334", "338", "3331"].forEach(account => {
    const g = groups.get(account);
    if (!g || Math.abs(openingSigned(account)) >= 0.005) return;
    const amount = bfRound2(g.amount);
    lines.push({
      account, side: "credit", amount,
      reason: `Nợ đầu kỳ có chứng từ: ${label[account]} kỳ trước ngày mở sổ, đã chi sau ngày mở sổ (${g.items.map(i => `${i.paymentId} ${bfDate(i.paymentDate)} "${i.description}"`).join("; ")}).`,
      evidence: g.items.map(i => i.paymentId)
    });
    remaining = bfRound2(remaining - amount); // ghi thêm dư Có → giảm (dư Nợ − dư Có)
  });
  if (Math.abs(remaining) >= 0.01) {
    const before = openingSigned(OPENING_PLUG_ACCOUNT);
    const after = bfRound2(before - remaining);
    const side = remaining > 0 ? "credit" : "debit";
    lines.push({
      account: OPENING_PLUG_ACCOUNT, side, amount: Math.abs(remaining),
      before: { type: before > 0 ? "debit" : "credit", balance: Math.abs(before) },
      after: { type: after > 0 ? "debit" : "credit", balance: Math.abs(after) },
      reason: `Phần chênh lệch còn lại ghi ${side === "credit" ? "Có" : "Nợ"} TK 4211 (lợi nhuận sau thuế chưa phân phối lũy kế đến cuối năm trước — TT99 ghi điều chỉnh sai sót kỳ trước vào 4211)`
        + `${Math.abs(before) >= 0.005 ? `: điều chỉnh số dư 4211 đang có (${before > 0 ? "dư Nợ" : "dư Có"} ${bfMoney(Math.abs(before))}) thành ${after > 0 ? "dư Nợ" : "dư Có"} ${bfMoney(Math.abs(after))}` : ""}. ${OPENING_PLUG_NOTE}`
    });
  }
  return { difference, openingDate: scan.openingDate, lines };
}

async function applyOpeningBalancePlug() {
  if (bfReadOnly()) { showToast("Tài khoản chỉ xem không được sửa số dư.", "error"); return false; }
  const plug = computeOpeningBalancePlug();
  if (!plug.lines.length) { showToast("Số dư đầu kỳ đã cân, không cần bổ sung.", "info"); return false; }
  // Cùng đường sửa số dư đầu kỳ như các màn hình khác: đã khóa sổ thì chỉ quản trị viên, và phải xác nhận.
  if (typeof confirmOpeningBalanceEdit === "function" && !(await confirmOpeningBalanceEdit())) return false;
  const text = plug.lines.map(l => `${l.side === "credit" ? "Có" : "Nợ"} ${l.account} ${bfMoney(l.amount)}`).join("; ");
  const ok = await bfConfirm("Bổ sung số dư đầu kỳ cho cân",
    `Số dư đầu kỳ đang lệch ${bfMoney(Math.abs(plug.difference))} (dư ${plug.difference > 0 ? "Nợ" : "Có"} lớn hơn). Sẽ ghi: ${text}. `
    + `Các dòng 334/338/3331 có chứng từ chi sau ngày mở sổ cho kỳ trước. Dòng 4211 là số cân đối cho phần số liệu bị thiếu trước ngày mở sổ`
    + `${plug.openingDate ? ` (${bfDate(plug.openingDate)})` : ""}, KHÔNG phải số thật: khi có BCTC năm 2024 phải thay bằng số thật (vốn góp, vay, lợi nhuận lũy kế…). Số dư TK 131/331 không đổi.`,
    "Ghi số dư đầu kỳ");
  if (!ok) return false;
  const snapshot = JSON.parse(JSON.stringify(state.initialBalances || {}));
  state.initialBalances = state.initialBalances || {};
  const names = { "334": "Phải trả người lao động", "338": "Phải trả, phải nộp khác", "3331": "Thuế GTGT phải nộp", "4211": "Lợi nhuận sau thuế chưa phân phối lũy kế đến cuối năm trước" };
  plug.lines.forEach(l => {
    const old = state.initialBalances[l.account];
    const name = (old && old.name) || (typeof getAccountName === "function" && getAccountName(l.account, state.accountingStandard)) || names[l.account];
    const signed = bfRound2(openingSigned(l.account) + (l.side === "debit" ? l.amount : -l.amount));
    state.initialBalances[l.account] = { ...(old || {}), name, type: signed > 0 ? "debit" : "credit", balance: Math.abs(signed) };
  });
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    state.initialBalances = snapshot;
    if (typeof recalculateAccounting === "function") recalculateAccounting(false);
    console.error("[BookFixes] Lưu số dư đầu kỳ thất bại:", err);
    showToast("Không lưu được số dư đầu kỳ: " + err.message, "error");
    return false;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Sửa số dư đầu kỳ", `Bổ sung số dư đầu kỳ cho cân (lệch ${Math.round(plug.difference)}): ${text}. Số 4211 là số cân đối tạm, thay khi có BCTC 2024.`);
  }
  showToast("Đã ghi số dư đầu kỳ bổ sung. Nhớ thay số 4211 bằng số thật khi có BCTC năm 2024.", "success");
  if (typeof markAllTabsDirty === "function") markAllTabsDirty();
  renderOpeningBalancePlugBanner();
  return true;
}

/* -------------- Mã hàng còn trên chứng từ nhưng không có trong danh mục -------------- */

// Các file sao lưu người dùng đã chọn: { name, ts, products }. ts = _lastModified của sổ trong file (null nếu không có).
// Lấy lại tên, ĐVT, nhóm, tài khoản, tồn đầu kỳ của mã đã xóa từ products của file.
// Bản khôi phục kèm bản cập nhật (js/data/bundled-product-restore.js) được chọn sẵn.
const bfBundledRestore = typeof window !== "undefined" && window.RD_BUNDLED_PRODUCT_RESTORE;
let bfProductSources = bfBundledRestore && Array.isArray(bfBundledRestore.products) ? [bfBundledRestore] : [];

// Mới nhất trước theo ts; file không có ts coi như cũ nhất. Cùng ts (hoặc cùng không có) thì file chọn sau đứng trước.
// Nhận cả mảng products trần (gọi cũ, test).
function bfBackupList(sources) {
  const list = (sources || []).map((s, order) => Array.isArray(s) ? { name: "", ts: null, order, products: s }
    : s && Array.isArray(s.products) ? { name: s.name || "", ts: Number(s.ts) || null, order, products: s.products } : null)
    .filter(Boolean);
  const tsOf = s => s.ts || 0;
  return list.sort((a, b) => (tsOf(a) !== tsOf(b) ? tsOf(b) - tsOf(a) : b.order - a.order));
}

// Bản ghi của mã trong file mới nhất có mã đó; trong một file ưu tiên đúng mã rồi mới đến khác hoa/thường.
function bfFindBackupRecord(list, id) {
  const key = ProductCaseDedupe.productIdKey(id);
  for (const s of list) {
    const hit = s.products.find(p => p && String(p.id) === String(id))
      || s.products.find(p => p && p.id !== undefined && p.id !== null && ProductCaseDedupe.productIdKey(p.id) === key);
    if (hit) return { record: hit, from: s };
  }
  return null;
}

// Một kế hoạch cho cả thẻ, hộp xác nhận và lệnh khôi phục: mã đã xóa gộp theo mã không phân biệt hoa/thường.
// restore: mã có bản ghi trong file đã chọn. waiting: mã chưa có bản ghi, giữ nguyên dấu xóa, chờ file khác.
function bfMissingProductPlan(sources = bfProductSources) {
  const list = bfBackupList(sources);
  const refs = ProductCaseDedupe.findMissingProductRefs(state, list.map(s => s.products));
  const restore = [], waiting = [], byKey = new Map();
  refs.filter(r => r.source === "tombstoned").forEach(r => {
    const key = ProductCaseDedupe.productIdKey(r.id);
    let row = byKey.get(key);
    if (!row) {
      const hit = bfFindBackupRecord(list, r.id);
      row = { key, id: r.id, ids: [], refs: 0, record: hit ? hit.record : null, from: hit ? hit.from : null };
      byKey.set(key, row);
      (hit ? restore : waiting).push(row);
    }
    row.ids.push(r.id);
    row.refs += r.refs;
    r.candidate = row.record;
  });
  return { refs, byKey, restore, waiting, cased: refs.filter(r => r.source === "case"), never: refs.filter(r => r.source === "never") };
}

function computeMissingProductRefs(sources = bfProductSources) {
  return bfMissingProductPlan(sources).refs;
}

const bfStamp = ts => {
  const d = new Date(ts), z = v => String(v).padStart(2, "0");
  return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
};
const bfBackupLabel = s => `${s.name || "file sao lưu"}${s.ts ? ` (sổ lưu lúc ${bfStamp(s.ts)})` : ""}`;
const bfQty = v => (Number(v) || 0).toLocaleString("vi-VN", { maximumFractionDigits: 3 });

// Khôi phục mã đã xóa có bản ghi trong file sao lưu đã chọn (bỏ dấu xóa để đồng bộ giữ bản khôi phục), sửa dòng ghi mã
// khác hoa/thường về đúng mã trong danh mục, tính lại kho. Mã chưa có bản ghi và mã chưa từng có trong danh mục giữ nguyên.
// Mã khôi phục hết tồn để Ngừng theo dõi. options.only = productIdKey của một mã: chỉ khôi phục mã đó (và sửa dòng ghi
// mã đó khác hoa/thường), các mã khác giữ nguyên.
async function applyMissingProductRepair(sources = bfProductSources, options = {}) {
  const none = { restored: [], relinked: 0 };
  if (bfReadOnly()) { showToast("Tài khoản chỉ xem không được sửa danh mục.", "error"); return none; }
  const plan = bfMissingProductPlan(sources);
  const only = options && options.only ? ProductCaseDedupe.productIdKey(options.only) : null;
  const restore = only ? plan.restore.filter(r => r.key === only) : plan.restore;
  const waiting = only ? [] : plan.waiting;
  const cased = only ? [] : plan.cased;
  if (only && !restore.length) { showToast(`Mã ${options.only} không còn chờ khôi phục hoặc chưa có trong file sao lưu đã chọn.`, "warning"); return none; }
  if (!restore.length && !waiting.length && !cased.length) { showToast("Không còn dòng hàng nào trỏ tới mã đã xóa.", "info"); return none; }
  if (!restore.length && !cased.length) {
    showToast(`Chưa có bản sao lưu cho ${waiting.length} mã đã xóa: chọn file sao lưu (.json) có các mã này rồi bấm lại.`, "warning");
    return none;
  }
  const openingValue = restore.reduce((s, r) => s + (Number(r.record.initialStock) || 0) * (Number(r.record.initialCost) || 0), 0);
  const caseLines = cased.reduce((s, r) => s + r.refs, 0);
  const parts = [];
  if (only) {
    const rec = restore[0].record;
    parts.push(`Khôi phục mã ${restore[0].id} "${rec.name || rec.id}", ĐVT ${rec.unit || "(trống)"}, tồn đầu kỳ ${bfQty(rec.initialStock)}, lấy từ bản sao lưu`
      + `${openingValue ? ` (giá trị tồn đầu kỳ ${bfMoney(openingValue)})` : ""}`);
  } else if (restore.length) {
    parts.push(`Khôi phục ${restore.length} mã đã xóa, lấy tên, ĐVT, tài khoản, tồn đầu kỳ từ bản sao lưu`
      + `${openingValue ? ` (tổng giá trị tồn đầu kỳ ${bfMoney(openingValue)})` : ""}`);
  }
  if (caseLines) parts.push(`sửa ${caseLines} dòng ghi mã khác hoa/thường`);
  let message = parts.join(" và ");
  message = message.charAt(0).toUpperCase() + message.slice(1) + ".";
  if (waiting.length) message += ` Giữ nguyên ${waiting.length} mã đã xóa chưa có trong file sao lưu đã chọn.`;
  message += " Tồn kho và giá vốn được tính lại; mã khôi phục hết tồn để Ngừng theo dõi.";
  const touchesLocked = typeof productsTouchLockedPeriod === "function" && productsTouchLockedPeriod([...restore, ...cased].map(r => r.id));
  if ((openingValue || touchesLocked) && typeof confirmOpeningBalanceEdit === "function"
    && !(await confirmOpeningBalanceEdit("khôi phục mã hàng có số liệu trong kỳ đã khóa", "Khôi phục mã hàng khi đã khóa sổ"))) return none;
  const ok = await bfConfirm("Khôi phục mã hàng còn trên chứng từ", message, "Khôi phục");
  if (!ok) return none;

  const before = JSON.parse(JSON.stringify({
    products: state.products, deletedIds: state.deletedIds || [], deletedCloudKeys: state.deletedCloudKeys || [],
    deletedTs: state._deletedCloudKeyTs || {}
  }));
  const now = Date.now();
  const session = typeof clientSessionId !== "undefined" ? clientSessionId : "";
  const restored = [];
  // Một mã một bản ghi; dòng ghi cùng mã khác hoa/thường được sửa về mã vừa khôi phục.
  restore.forEach(r => {
    if (ProductCaseDedupe.findProductIndexById(r.id, state.products) >= 0) return; // máy khác vừa khôi phục trong lúc chờ xác nhận
    const p = { ...JSON.parse(JSON.stringify(r.record)), _updatedAt: now, _sessionId: session };
    state.products.push(p);
    cloudSyncClearDeletionMarkerForActiveRow(state, `p_${p.id}`, p.id);
    restored.push(p);
  });
  // Dòng sửa mã giữ nguyên khi lưu lỗi: cùng một mặt hàng, chỉ khác hoa/thường.
  const relinked = ProductCaseDedupe.relinkVoucherProductIds(state, typeof touchEntityUpdatedAt === "function" ? touchEntityUpdatedAt : null,
    only ? new Set([only]) : undefined);
  if (typeof recalculateAccounting === "function") recalculateAccounting(false);
  restored.forEach(p => {
    p.inactive = Math.abs(Number(p.stock) || 0) < 0.0005;
    if (typeof ensureProductExcelRow === "function") ensureProductExcelRow(p);
  });
  try {
    if (typeof saveStateAndSyncVoucher === "function") await saveStateAndSyncVoucher();
    else saveState();
  } catch (err) {
    state.products = before.products;
    state.deletedIds = before.deletedIds;
    state.deletedCloudKeys = before.deletedCloudKeys;
    state._deletedCloudKeyTs = before.deletedTs;
    if (typeof recalculateAccounting === "function") recalculateAccounting(false);
    console.error("[BookFixes] Lưu khôi phục mã hàng thất bại:", err);
    showToast("Không lưu được khôi phục mã hàng: " + err.message, "error");
    return none;
  }
  if (typeof logUserAction === "function") {
    logUserAction("Khôi phục mã hàng", `Khôi phục ${restored.length} mã đã xóa còn trên chứng từ, sửa ${relinked} dòng ghi mã khác hoa/thường: `
      + `${restored.slice(0, 30).map(p => p.id).join(", ")}${restored.length > 30 ? "…" : ""}`);
  }
  showToast(`Đã khôi phục ${restored.length} mã hàng và sửa ${relinked} dòng hàng.`, "success");
  if (typeof markAllTabsDirty === "function") markAllTabsDirty();
  if (typeof renderInventoryTable === "function") renderInventoryTable();
  renderMissingProductsBlock();
  return { restored: restored.map(p => p.id), relinked };
}

// File sao lưu .json (RD_Backup_*.json, rd_state*.json): thêm danh sách products của nó vào các bản cũ đã chọn.
// Chọn được nhiều file; mã có trong nhiều file lấy bản ghi của file mới nhất (_lastModified của sổ trong file).
async function loadMissingProductSource(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const products = data && data.products;
    if (!Array.isArray(products)) throw new Error("file không có danh mục hàng hóa (products)");
    const ts = Number(data._lastModified || data.last_modified) || null;
    const entry = { name: file.name || "", ts, products };
    bfProductSources = bfProductSources.filter(s => !(s.name === entry.name && s.ts === entry.ts)).concat([entry]);
    showToast(`Đã đọc ${products.length} mã hàng từ ${bfBackupLabel(entry)}.`, "success");
  } catch (err) {
    showToast("Không đọc được file sao lưu: " + err.message, "error");
  }
  renderMissingProductsBlock();
}

/* ---------------------------- Giao diện ---------------------------- */

function renderPayrollAccrualBlock() {
  const root = typeof document !== "undefined" && document.getElementById("payroll-accrual-root");
  if (!root) return;
  const scan = scanPayrollPayments();
  const rows = scan.rows;
  const pre = scan.preOpening.filter(p => p.account !== "3331");
  if (!rows.length && !pre.length) { root.innerHTML = ""; return; }
  const ro = bfReadOnly() ? " disabled" : "";
  const num = v => formatVNDNoSymbol(Math.round(Number(v) || 0));
  const exp = payrollAccrualExpenseAccount();
  // Ma trận tháng × loại: mỗi tháng ghi chi phí một dòng, nhìn là thấy tháng thiếu lương hoặc nộp BHXH hai lần.
  const COLS = [
    { key: "salary", label: "Lương", acc: "334" },
    { key: "insurance", label: "BHXH", acc: "338" },
    { key: "bonus", label: "Thưởng", acc: "334" }
  ];
  const colOf = r => (r.kind === "insurance" ? "insurance" : r.kind === "bonus" ? "bonus" : "salary");
  const sums = { salary: 0, insurance: 0, bonus: 0 }, counts = { salary: 0, insurance: 0, bonus: 0 };
  rows.forEach(r => { sums[colOf(r)] += r.amount; counts[colOf(r)]++; });
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const warnCount = rows.filter(r => r.warning).length;
  const months = new Map();
  rows.forEach(r => {
    const m = String(r.date || r.paymentDate).slice(0, 7);
    if (!months.has(m)) months.set(m, { salary: [], insurance: [], bonus: [] });
    months.get(m)[colOf(r)].push(r);
  });
  const keys = [...months.keys()].sort();
  const cell = list => list.length ? list.map(r => `<div class="wk-cell-item${r.warning ? " is-warn" : ""}"${r.warning ? ` title="${bfEsc(r.warning)}"` : ""}>
      <b class="font-numeric">${num(r.amount)}</b>
      <span class="wk-cell-desc">${bfEsc(r.description)}</span>
      <span class="wk-meta">${bfEsc(r.paymentId)}, chi ${bfEsc(bfDate(r.paymentDate))}</span>
      ${r.warning ? `<span class="wk-cell-warn">${bfEsc(r.warning)}</span>` : ""}</div>`).join("") : '<span class="wk-dim" aria-label="Không có">–</span>';
  let lastYear = "";
  const body = keys.map(m => {
    const g = months.get(m);
    const y = m.slice(0, 4);
    const all = [...g.salary, ...g.insurance, ...g.bonus];
    let head = "";
    if (y !== lastYear) {
      lastYear = y;
      const yr = rows.filter(r => String(r.date || r.paymentDate).startsWith(y));
      head = `<tr class="wk-group-row"><th scope="rowgroup" colspan="4">Năm ${bfEsc(y)}</th><td class="text-right font-numeric">${num(yr.reduce((s, r) => s + r.amount, 0))}</td></tr>`;
    }
    return `${head}<tr><th scope="row" class="wk-month-cell">T${Number(m.slice(5, 7))}/${bfEsc(y)}</th>${COLS.map(c => `<td class="wk-mx">${cell(g[c.key])}</td>`).join("")}
      <td class="text-right font-numeric wk-strong">${num(all.reduce((s, r) => s + r.amount, 0))}</td></tr>`;
  }).join("");
  const has334 = sums.salary + sums.bonus, has338 = sums.insurance;

  root.innerHTML = `<section class="wk"><div class="wk-card wk-card-todo" id="payroll-accrual-block" aria-labelledby="pa-title">
    <header class="wk-head"><div><h3 class="wk-title" id="pa-title">Lương, BHXH đã chi nhưng chưa trích chi phí</h3>
      <p class="wk-sub">Các phiếu chi Nợ 334 (lương, thưởng) và Nợ 338 (BHXH) chưa có bút toán trích Có 334/338, nên hai tài khoản này dư Nợ và chi phí bị thiếu.
      Phiếu trích ghi đúng số đã chi, ngày cuối tháng nêu trong diễn giải. ${bfEsc(PAYROLL_ACCRUAL_NO_SPLIT)}. Hoa hồng, trích thầu không thuộc diện này.</p></div></header>
    ${rows.length ? `
    <dl class="wk-figs">
      ${COLS.map(c => `<div class="wk-fig"><dt>${c.label} (Có ${c.acc})</dt><dd class="font-numeric">${num(sums[c.key])}</dd><dd class="wk-fig-note">${counts[c.key]} phiếu chi</dd></div>`).join("")}
      <div class="wk-fig${warnCount ? " wk-fig-warn" : ""}"><dt>Cần xem lại</dt><dd class="font-numeric">${warnCount}</dd><dd class="wk-fig-note">${warnCount ? "phiếu chi trùng kỳ" : "không có trùng kỳ"}</dd></div>
    </dl>
    <div class="wk-post">
      <div class="wk-post-head">${rows.length} phiếu trích sẽ lập${accrualYearSpan(rows)}</div>
      <div class="wk-post-lines">
        ${has334 ? `<div class="wk-post-line"><span class="wk-acc"><i>Nợ</i>${bfEsc(exp)}</span><span class="wk-acc"><i>Có</i>334</span><b class="font-numeric">${num(has334)}</b></div>` : ""}
        ${has338 ? `<div class="wk-post-line"><span class="wk-acc"><i>Nợ</i>${bfEsc(exp)}</span><span class="wk-acc"><i>Có</i>338</span><b class="font-numeric">${num(has338)}</b></div>` : ""}
      </div>
      <div class="wk-post-state">Cộng ${num(total)} ₫. Số phiếu TL-/TBH- theo số phiếu chi.</div>
      <div class="wk-post-actions"><button type="button" class="btn btn-primary" data-role-required="write"${ro} onclick="applyPayrollAccrualSuggestions()">Lập ${rows.length} phiếu trích</button></div>
    </div>
    <details class="wk-details"><summary>Theo tháng ghi chi phí (${keys.length} tháng)</summary>
      <div class="table-responsive"><table class="data-table wk-table wk-matrix">
        <thead><tr><th scope="col">Tháng</th>${COLS.map(c => `<th scope="col">${c.label} <span class="wk-meta">Có ${c.acc}</span></th>`).join("")}<th scope="col" class="text-right">Cộng</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th scope="row">Cộng</th>${COLS.map(c => `<td class="font-numeric">${num(sums[c.key])}</td>`).join("")}<td class="text-right font-numeric">${num(total)}</td></tr></tfoot>
      </table></div></details>` : ""}
    ${pre.length ? `<details class="wk-details"><summary>${pre.length} khoản của kỳ trước ngày mở sổ ${bfEsc(bfDate(scan.openingDate))}: không trích</summary>
      <p class="wk-sub">Đây là nợ đầu kỳ, xử lý ở Báo cáo, Số dư đầu kỳ. <a href="#" onclick="openOpeningBalancePlug(); return false;">Mở số dư đầu kỳ</a></p>
      <ul class="wk-plain-list">${pre.map(p => `<li><span>${bfEsc(p.paymentId)}, chi ${bfEsc(bfDate(p.paymentDate))}</span><span>${bfEsc(p.description)}</span><b class="font-numeric">${num(p.amount)}</b></li>`).join("")}</ul></details>` : ""}
  </div></section>`;
}

function renderOpeningBalancePlugBanner() {
  const root = typeof document !== "undefined" && document.getElementById("opening-plug-root");
  if (!root) return;
  const plug = computeOpeningBalancePlug();
  if (!plug.lines.length) { root.innerHTML = ""; return; }
  const ro = bfReadOnly() ? " disabled" : "";
  const totals = openingBalanceTotals();
  root.innerHTML = `<div class="card" id="opening-plug-banner" style="margin-bottom:16px;border-left:4px solid var(--color-warning,#b45309);">
    <div class="card-header-bar"><span class="card-title">Số dư đầu kỳ chưa cân: lệch ${bfMoney(Math.abs(plug.difference))}</span></div>
    <p style="font-size:12px;">Dư Nợ đầu kỳ ${bfMoney(totals.debit)} · Dư Có ${bfMoney(totals.credit)}. Phần lệch là số liệu bị thiếu trước ngày mở sổ${plug.openingDate ? ` ${bfEsc(bfDate(plug.openingDate))}` : ""}. Đề xuất ghi số dư đầu kỳ:</p>
    <div style="overflow-x:auto;"><table class="data-table" style="width:100%;font-size:12px;"><thead><tr><th>TK</th><th>Bên</th><th style="text-align:right;">Số tiền</th><th>Căn cứ</th></tr></thead>
      <tbody>${plug.lines.map(l => `<tr><td>${bfEsc(l.account)}</td><td>${l.side === "credit" ? "Có" : "Nợ"}</td><td style="text-align:right;">${bfMoney(l.amount)}</td><td>${bfEsc(l.reason)}</td></tr>`).join("")}</tbody></table></div>
    <p style="font-size:12px;color:var(--color-warning,#b45309);">${bfEsc(OPENING_PLUG_NOTE)}</p>
    <button type="button" class="btn btn-primary btn-sm" data-role-required="write"${ro} onclick="applyOpeningBalancePlug()">Ghi số dư đầu kỳ bổ sung</button>
  </div>`;
}

function renderMissingProductsBlock() {
  const root = typeof document !== "undefined" && document.getElementById("missing-products-root");
  if (!root) return;
  const plan = bfMissingProductPlan();
  const refs = plan.refs;
  const fixable = refs.filter(r => r.source !== "never");
  if (!fixable.length) { root.innerHTML = ""; return; }
  const never = plan.never;
  const work = plan.restore.length + plan.cased.length;
  const ro = bfReadOnly() || !work ? " disabled" : "";
  const action = r => {
    if (r.source === "case") return `Ghi khác hoa/thường với ${bfEsc(r.candidate.id)}: sửa về ${bfEsc(r.candidate.id)}`;
    const row = plan.byKey.get(ProductCaseDedupe.productIdKey(r.id));
    if (!row || !row.record) return "Đã xóa: chưa có trong file sao lưu đã chọn, chưa khôi phục. Chọn file sao lưu có mã này.";
    if (row.id !== r.id) return `Cùng mã với ${bfEsc(row.id)}: sửa về ${bfEsc(row.record.id)} sau khi khôi phục`;
    const rec = row.record;
    return `Đã xóa: khôi phục "${bfEsc(rec.name || rec.id)}", ĐVT ${bfEsc(rec.unit || "(trống)")}, tồn đầu kỳ ${bfQty(rec.initialStock)}`
      + `, lấy từ ${bfEsc(bfBackupLabel(row.from))}`;
  };
  // Nút khôi phục riêng mã này: chỉ ở dòng chính của mã có bản ghi trong file đã chọn.
  const rowButton = r => {
    if (r.source !== "tombstoned") return "";
    const row = plan.byKey.get(ProductCaseDedupe.productIdKey(r.id));
    if (!row || !row.record || row.id !== r.id) return "";
    return `<button type="button" class="btn btn-secondary btn-sm" data-role-required="write"${bfReadOnly() ? " disabled" : ""} data-key="${bfEsc(row.key)}"`
      + ` onclick="applyMissingProductRepair(undefined, { only: this.dataset.key })">Khôi phục mã này</button>`;
  };
  const loaded = bfBackupList(bfProductSources);
  const lines = fixable.reduce((s, r) => s + r.refs, 0);
  // Thu gọn mặc định: thẻ mở sẵn chiếm hết chiều cao tab ở cửa sổ 1024x700 hoặc phóng 130%, bảng tồn kho bên dưới còn 2px, không cuộn được.
  const open = root.querySelector("details[open]") ? " open" : "";
  root.innerHTML = `<details class="card" id="missing-products-banner"${open} style="margin-bottom:12px;flex-shrink:0;border-left:4px solid var(--color-warning,#b45309);">
    <summary class="card-title" style="cursor:pointer;padding:10px 14px;">${fixable.length} mã hàng còn trên ${lines} dòng chứng từ nhưng không có trong danh mục — bấm để xem và khôi phục</summary>
    <p style="font-size:12px;">Các dòng này hiện "ngoài danh mục": không có tên, không vào tồn kho, không có giá vốn. Mã đã xóa chỉ được khôi phục
      khi file sao lưu cũ (.json) đã chọn có mã đó (lấy lại tên, ĐVT, tài khoản, tồn đầu kỳ; bỏ dấu xóa để máy khác cũng nhận lại); mã chưa có trong file giữ nguyên,
      chọn thêm file khác sau. Mã ghi khác hoa/thường được sửa về đúng mã.</p>
    ${loaded.length ? `<p style="font-size:12px;">Đã chọn ${loaded.length} file (mã có trong nhiều file lấy bản mới nhất): ${loaded.map(s => bfEsc(bfBackupLabel(s))).join("; ")}.</p>` : ""}
    <input type="search" class="form-control" placeholder="Tìm mã hoặc tên trong danh sách" aria-label="Tìm mã cần khôi phục" style="max-width:320px;margin:4px 0 6px;font-size:12px;"
      oninput="const q = this.value.trim().toLowerCase(); this.parentElement.querySelectorAll('tbody tr').forEach(tr => { tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none'; })">
    <div style="overflow:auto;max-height:200px;"><table class="data-table" style="width:100%;font-size:12px;"><thead><tr><th>Mã trên chứng từ</th><th style="text-align:right;">Số dòng</th><th>Xử lý</th><th></th></tr></thead>
      <tbody>${fixable.map(r => `<tr><td>${bfEsc(r.id)}</td><td style="text-align:right;">${r.refs}</td><td>${action(r)}</td><td>${rowButton(r)}</td></tr>`).join("")}</tbody></table></div>
    ${never.length ? `<p style="font-size:12px;">Giữ nguyên ${never.length} mã chưa từng có trong danh mục (dòng ghi tay không chọn mã): ${never.slice(0, 8).map(r => `${bfEsc(r.id)} (${r.refs} dòng)`).join(", ")}${never.length > 8 ? "…" : ""}.</p>` : ""}
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <label class="btn btn-secondary btn-sm" style="cursor:pointer;">Chọn file sao lưu (.json)
        <input type="file" accept=".json,.bak,application/json" style="display:none;" onchange="loadMissingProductSource(this.files[0])"></label>
      <button type="button" class="btn btn-primary btn-sm" data-role-required="write"${ro} onclick="applyMissingProductRepair()">${work ? `Khôi phục và sửa tất cả ${work} mã` : "Chọn file sao lưu (.json) có mã đã xóa để khôi phục"}</button>
    </div>
  </details>`;
}

function openMissingProductRepair() {
  if (typeof switchTab === "function") switchTab("inventory");
  renderMissingProductsBlock();
  const banner = typeof document !== "undefined" && document.getElementById("missing-products-banner");
  if (banner) banner.open = true;
  bfScrollTo("missing-products-root");
}

function bfScrollTo(id) {
  const el = typeof document !== "undefined" && document.getElementById(id);
  if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "start" });
}

function openPayrollAccrualFixes() {
  if (typeof switchTab === "function") switchTab("payroll");
  renderPayrollAccrualBlock();
  bfScrollTo("payroll-accrual-root");
}

function openOpeningBalancePlug() {
  if (typeof switchTab === "function") switchTab("reports");
  renderOpeningBalancePlugBanner();
  bfScrollTo("opening-plug-root");
}

Object.assign(window, {
  getBooksOpeningDate, parseDescribedPeriod, classifyPayrollPayment, computePayrollAccrualSuggestions, applyPayrollAccrualSuggestions,
  computeOpeningBalancePlug, applyOpeningBalancePlug, openingBalanceTotals, renderPayrollAccrualBlock, renderOpeningBalancePlugBanner,
  openPayrollAccrualFixes, openOpeningBalancePlug, computeMissingProductRefs, applyMissingProductRepair, loadMissingProductSource,
  renderMissingProductsBlock, openMissingProductRepair
});
