// Dự phòng nợ phải thu khó đòi (TK 2293) và xóa nợ theo TT 48/2019 (sửa bởi TT 24/2022, hiệu lực đến 31/12/2026).
// Trích lập chỉ tại ngày lập BCTC năm; tuổi nợ tính từ hạn thanh toán; bù trừ phải trả cùng đối tượng (Điều 6 k3g).

const PROVISION_BANDS = [
  { months: 36, rate: 100, label: "Từ 3 năm" },
  { months: 24, rate: 70, label: "2 – dưới 3 năm" },
  { months: 12, rate: 50, label: "1 – dưới 2 năm" },
  { months: 6, rate: 30, label: "6 tháng – dưới 1 năm" }
];
const WRITE_OFF_REASONS = {
  closed: { label: "Phá sản / giải thể / ngừng hoạt động", deductible: true },
  person: { label: "Cá nhân chết / mất tích / bị truy cứu", deductible: true },
  full3y: { label: "Đã trích 100% đủ 3 năm chưa thu được", deductible: true },
  other: { label: "Khác (không đủ điều kiện TT 48 — chi phí không được trừ)", deductible: false }
};
const provisionUi = { date: "", creditDays: null, writeOffDate: "", openingDate: "", search: "", evidenceFilter: "all", band: 0, limit: 50 };

const provDate = (iso, months, days) => {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + (months || 0), d + (days || 0))).toISOString().slice(0, 10);
};
// Năm tài chính gần nhất đã kết thúc (mặc định ngày trích lập).
const lastYearEnd = () => `${Number(getLocalDateString().slice(0, 4)) - 1}-12-31`;
const provisionExpenseAccount = () => isTT99Family(state.accountingStandard) ? "6426" : "642";
// Công nợ theo đối tác đến ngày; bỏ nhóm "chưa khớp đối tác" (không phải một đối tượng nợ).
const partnerDebtsAt = date => calculatePartnerDebts("", date).filter(d => d && d.id && d.type !== "unmatched");
const isProvisionVoucher =(v, year) => v && v.type === "general_journal" && v.provisionYear && (year === undefined || v.provisionYear === year);

// Số dư Có 2293 đến ngày (skip: bỏ qua chứng từ, vd. phiếu trích lập đang tính lại).
function provisionBalance2293(date, skip) {
  const m = sumAccountMovements(state, c => c === "2293", "", date, skip);
  return -(m.beforeNet + m.debit - m.credit);
}

// Ngày số dư đầu kỳ mặc định: ngày chứng từ sớm nhất trong sổ.
const earliestVoucherDate = () => (state.vouchers || []).reduce((m, v) => v && v.date && (!m || String(v.date) < m) ? String(v.date) : m, "");

// Bảng tính trích lập tại ngày date. creditDays: số ngày được nợ khi chứng từ không có hạn thanh toán.
// openingDate: phần nợ không khớp hóa đơn Nợ 131 nào là số dư đầu kỳ, tính tuổi từ ngày này.
function computeDoubtfulDebtProvision(date, creditDays = 0, openingDate = "") {
  creditDays = Math.max(Number(creditDays) || 0, 0);
  openingDate = openingDate || earliestVoucherDate();
  const debts = partnerDebtsAt(date);
  const resolvePid = createVoucherPartnerResolver(state.partners);
  const invoices = new Map();
  state.vouchers.forEach(v => {
    if (!v || !Array.isArray(v.entries) || String(v.date || "") > date) return;
    const amount = v.entries.reduce((s, e) => s + (e && String(e.debit ?? "").startsWith("131") ? Number(e.amount) || 0 : 0), 0);
    if (amount <= 0) return;
    const pid = resolvePid(v);
    if (!invoices.has(pid)) invoices.set(pid, []);
    invoices.get(pid).push({ id: v.id, date: v.date, amount });
  });
  const evidence = state.provisionEvidence || {};
  const rows = [];
  debts.forEach(d => {
    const gross = Number(d.kpiReceivable) || 0;
    if (gross <= 0) return;
    const payable = Number(d.kpiPayable) || 0;
    const net = Math.max(gross - payable, 0);
    // FIFO: tiền thu đã trừ hóa đơn cũ nhất, nên số còn nợ thuộc các hóa đơn mới nhất.
    let left = gross;
    const byRate = new Map();
    (invoices.get(d.id) || []).sort((a, b) => b.date.localeCompare(a.date)).forEach(inv => {
      if (left <= 0) return;
      const open = Math.min(inv.amount, left);
      left -= open;
      const due = provDate(inv.date, 0, creditDays);
      const band = PROVISION_BANDS.find(b => provDate(due, b.months) <= date);
      if (band) byRate.set(band.rate, (byRate.get(band.rate) || 0) + open);
    });
    let opening = null;
    if (left > 0 && openingDate) {
      const band = PROVISION_BANDS.find(b => provDate(provDate(openingDate, 0, creditDays), b.months) <= date);
      opening = { amount: left, from: openingDate, rate: band ? band.rate : 0 };
      if (band) byRate.set(band.rate, (byRate.get(band.rate) || 0) + left);
      left = 0;
    }
    if (!byRate.size) return;
    // TT48 k3g: trích trên số sau bù trừ, phân bổ tỷ lệ theo từng nhóm tuổi nợ (ví dụ 30 − 10 → 1 + 5 + 4,67 triệu).
    const factor = gross ? net / gross : 0;
    const bands = PROVISION_BANDS.filter(b => byRate.has(b.rate)).map(b => {
      const amount = Math.round(byRate.get(b.rate) * factor);
      return { rate: b.rate, label: b.label, gross: byRate.get(b.rate), amount, provision: Math.round(amount * b.rate / 100) };
    });
    rows.push({
      partnerId: d.id, name: d.name, gross, payable, net, undated: left, opening, bands,
      provision: bands.reduce((s, b) => s + b.provision, 0), evidence: !!evidence[d.id]
    });
  });
  rows.sort((a, b) => b.provision - a.provision);
  const required = rows.reduce((s, r) => s + r.provision, 0);
  const deductible = rows.filter(r => r.evidence).reduce((s, r) => s + r.provision, 0);
  return { date, creditDays, openingDate, rows, required, deductible, nonDeductible: required - deductible };
}

// Phiếu kế toán trích lập/hoàn nhập năm: chỉ ghi phần chênh lệch giữa số phải trích và số dư 2293 (TT48 k3).
function buildProvisionVoucher(date, creditDays = 0, openingDate = "") {
  const year = Number(String(date).slice(0, 4));
  const calc = computeDoubtfulDebtProvision(date, creditDays, openingDate);
  const current = provisionBalance2293(date, v => isProvisionVoucher(v, year));
  const diff = calc.required - current;
  const exp = provisionExpenseAccount();
  const desc = diff >= 0 ? `Trích lập dự phòng nợ phải thu khó đòi năm ${year}` : `Hoàn nhập dự phòng nợ phải thu khó đòi năm ${year}`;
  const amount = Math.abs(diff);
  const provisionByPartner = {};
  calc.rows.forEach(r => { if (r.provision) provisionByPartner[r.partnerId] = r.provision; });
  return {
    calc, current, diff,
    voucher: {
      type: "general_journal", date, provisionYear: year, provisionCreditDays: calc.creditDays, provisionOpeningDate: calc.openingDate, provisionByPartner,
      description: desc, amount, totalAmount: amount,
      entries: amount ? [diff > 0 ? { debit: exp, credit: "2293", amount, desc } : { debit: "2293", credit: exp, amount, desc }] : []
    }
  };
}

// Dự phòng đã trích cho riêng đối tác còn dùng được tại ngày xóa nợ.
function partnerProvisionAvailable(partnerId, date) {
  const last = state.vouchers.filter(v => isProvisionVoucher(v) && String(v.date) <= date).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  if (!last) return 0;
  const used = (state.writtenOffDebts || []).filter(w => w.partnerId === partnerId && String(w.date) >= String(last.date))
    .reduce((s, w) => s + (Number(w.provisionUsed) || 0), 0);
  const own = Math.max((Number((last.provisionByPartner || {})[partnerId]) || 0) - used, 0);
  return Math.min(own, Math.max(provisionBalance2293(date), 0));
}

// Xóa nợ: Nợ 2293 (tối đa dự phòng của đối tác) + Nợ 642 (phần thiếu) / Có 131 — không qua quỹ (TT48 k4c).
function buildWriteOffVoucher(partnerId, date, reasonKey) {
  const d = partnerDebtsAt(date).find(x => String(x.id) === String(partnerId));
  const amount = d ? Math.round(Number(d.kpiReceivable) || 0) : 0;
  const reason = WRITE_OFF_REASONS[reasonKey];
  if (!amount || !reason) return null;
  const provisionUsed = Math.min(partnerProvisionAvailable(partnerId, date), amount);
  const desc = `Xóa nợ phải thu khó đòi ${d.name || partnerId}: ${reason.label}`;
  const entries = [];
  if (provisionUsed) entries.push({ debit: "2293", credit: "131", amount: provisionUsed, desc });
  if (amount > provisionUsed) entries.push({ debit: provisionExpenseAccount(), credit: "131", amount: amount - provisionUsed, desc });
  return {
    voucher: { type: "general_journal", date, partnerId, partnerName: d.name || "", writeOff: true, description: desc, amount, totalAmount: amount, entries },
    record: { partnerId, partnerName: d.name || "", amount, provisionUsed, date, reason: reasonKey, deductible: reason.deductible }
  };
}

// Thu tiền sau ngày xóa nợ: phải ghi Có 711 (thu nhập khác, chịu thuế — NĐ 320 Điều 3).
function findReceiptsAfterWriteOff() {
  const list = state.writtenOffDebts || [];
  if (!list.length) return [];
  const resolvePid = createVoucherPartnerResolver(state.partners);
  return state.vouchers.filter(v => v && v.type === "receipt").map(v => {
    const pid = resolvePid(v);
    const w = list.find(x => x.partnerId === pid && String(v.date || "") > String(x.date));
    if (!w) return null;
    const on711 = (v.entries || []).some(e => e && String(e.credit ?? "").startsWith("711"));
    return on711 ? null : { id: v.id, date: v.date, partnerId: pid, partnerName: w.partnerName, amount: Number(v.amount) || 0 };
  }).filter(Boolean);
}

const provisionReadOnly = () => !!(window.currentUser && window.currentUser.role === "viewer");
const provConfirm = (title, message) => typeof showConfirmModal === "function"
  ? showConfirmModal({ title, message, confirmText: "Đồng ý", cancelText: "Hủy bỏ", type: "warning" }) : Promise.resolve(confirm(message));

// Thêm/thay chứng từ, ghi sổ lại, lưu & đồng bộ; lỗi thì hoàn tác (mẫu applyCashAccountFixes / phiếu kế toán).
async function saveProvisionVoucher(voucher, matches, after) {
  const idx = matches ? state.vouchers.findIndex(matches) : -1;
  const old = idx >= 0 ? state.vouchers[idx] : null;
  if (typeof blockLockedPeriodEdit === "function" && blockLockedPeriodEdit(voucher, old)) return;
  const id = voucher.id || (old ? old.id : await getCloudSafeVoucherId({ prefix: "PKT", fallbackBase: 0 }));
  if (typeof blockLockedPeriodEdit === "function" && blockLockedPeriodEdit(voucher, old)) return; // khóa sổ về trong lúc chờ cấp số
  const next = { ...(old || {}), ...voucher, id, isManual: true, _updatedAt: Math.max(Date.now(), (Number(old && old._updatedAt) || 0) + 1) };
  if (typeof clientSessionId !== "undefined") next._sessionId = clientSessionId;
  const snapshot = { evidence: state.provisionEvidence, writtenOff: state.writtenOffDebts };
  if (old) state.vouchers[idx] = next; else state.vouchers.push(next);
  // Phiếu trích lập bản cũ mang số PKT: thay bằng DP-YYYY, tombstone số cũ để máy khác cũng xóa.
  const tomb = old && old.id !== id && typeof trackDeletedIds === "function" ? trackDeletedIds([old.id], "voucher") : null;
  if (after) after(next);
  try {
    recalculateAccounting(false);
    const synced = await saveStateAndSyncVoucher();
    showToast(synced ? `Đã lưu phiếu kế toán ${id}.` : `Đã lưu phiếu kế toán ${id} trên máy này, đang chờ đồng bộ.`, synced ? "success" : "warning");
  } catch (err) {
    const at = state.vouchers.indexOf(next);
    if (at >= 0) { if (old) state.vouchers[at] = old; else state.vouchers.splice(at, 1); }
    if (tomb && typeof rollbackTrackedDeletedIds === "function") rollbackTrackedDeletedIds(tomb);
    state.provisionEvidence = snapshot.evidence;
    state.writtenOffDebts = snapshot.writtenOff;
    recalculateAccounting(false);
    console.error("[Provisions] Lưu phiếu kế toán thất bại:", err);
    showToast("Không thể lưu phiếu kế toán: " + err.message, "danger");
  }
  if (typeof refreshUI === "function") refreshUI();
  renderProvisionsTab();
}

async function applyProvisionEntry() {
  if (provisionReadOnly()) { showToast("Tài khoản chỉ xem không được lập chứng từ.", "error"); return; }
  const { voucher, calc, current, diff } = buildProvisionVoucher(provisionUi.date, provisionUi.creditDays, provisionUi.openingDate);
  const exists = state.vouchers.some(v => isProvisionVoucher(v, voucher.provisionYear));
  if (!diff && !exists) { showToast(`Số dư 2293 đã bằng số phải trích (${formatVND(calc.required)}).`, "info"); return; }
  const line = voucher.entries[0];
  const msg = `${exists ? "Cập nhật" : "Lập"} phiếu kế toán ngày ${formatDateDisplay(voucher.date)}: phải trích ${formatVND(calc.required)}, `
    + `số dư 2293 hiện có ${formatVND(current)}. ${line ? `Nợ ${line.debit} / Có ${line.credit} ${formatVND(line.amount)}.` : "Không cần bút toán."}`;
  if (!(await provConfirm("Trích lập dự phòng nợ khó đòi", msg))) return;
  // Số phiếu cố định theo năm (như BL- của bảng lương): hai máy cùng trích một năm ghi đè nhau thay vì nhân đôi.
  const id = `DP-${voucher.provisionYear}`;
  const hasOwn = state.vouchers.some(v => v && v.id === id);
  await saveProvisionVoucher({ ...voucher, id }, v => hasOwn ? v.id === id : isProvisionVoucher(v, voucher.provisionYear));
}

async function applyDebtWriteOff() {
  if (provisionReadOnly()) { showToast("Tài khoản chỉ xem không được lập chứng từ.", "error"); return; }
  const pid = (document.getElementById("prov-wo-partner") || {}).value || "";
  const reason = (document.getElementById("prov-wo-reason") || {}).value || "";
  const date = (document.getElementById("prov-wo-date") || {}).value || "";
  if (!pid || !reason || !date) { showToast("Chọn đối tác, lý do xóa nợ theo TT 48 và ngày.", "warning"); return; }
  const built = buildWriteOffVoucher(pid, date, reason);
  if (!built) { showToast("Đối tác không còn nợ phải thu tại ngày này.", "warning"); return; }
  const { voucher, record } = built;
  const msg = `Xóa nợ ${record.partnerName}: ${formatVND(record.amount)} (Nợ 2293 ${formatVND(record.provisionUsed)}, Nợ ${provisionExpenseAccount()} ${formatVND(record.amount - record.provisionUsed)} / Có 131). `
    + (record.deductible ? "Cần lưu biên bản Hội đồng xử lý nợ, quyết định xóa nợ và chứng cứ theo TT 48." : "Lý do không thuộc TT 48: phần chi phí KHÔNG được trừ khi tính thuế TNDN.");
  if (!(await provConfirm("Xóa nợ phải thu khó đòi", msg))) return;
  await saveProvisionVoucher(voucher, null, saved => {
    state.writtenOffDebts = [...(state.writtenOffDebts || []), { ...record, voucherId: saved.id }];
  });
}

async function toggleProvisionEvidence(partnerId, checked) {
  if (provisionReadOnly()) return;
  state.provisionEvidence = { ...(state.provisionEvidence || {}), [partnerId]: !!checked };
  if (!checked) delete state.provisionEvidence[partnerId];
  saveState();
  renderProvisionsTab();
}

function setProvisionUi(field, value) {
  provisionUi[field] = field === "creditDays" ? Math.max(Number(value) || 0, 0) : value;
  renderProvisionsTab();
}

// Danh sách khách hàng có thể lên tới vài trăm dòng: lọc/tìm/xem thêm chỉ vẽ lại phần danh sách để ô tìm kiếm giữ focus.
const PROVISION_PAGE = 50;
let provisionLastCalc = null;

function setProvisionFilter(field, value) {
  if (field === "band") provisionUi.band = Number(provisionUi.band) === Number(value) ? 0 : Number(value) || 0;
  else provisionUi[field] = value;
  if (field !== "limit") provisionUi.limit = PROVISION_PAGE;
  renderProvisionList();
}

function provisionFilteredRows(calc) {
  const q = String(provisionUi.search || "").trim().toLowerCase();
  const band = Number(provisionUi.band) || 0;
  return calc.rows.filter(r => (provisionUi.evidenceFilter === "missing" ? !r.evidence : provisionUi.evidenceFilter === "has" ? r.evidence : true)
    && (!band || r.bands.some(b => b.rate === band))
    && (!q || String(r.name || "").toLowerCase().includes(q) || String(r.partnerId || "").toLowerCase().includes(q)));
}

function renderProvisionList() {
  const box = typeof document !== "undefined" && document.getElementById("prov-list");
  const calc = provisionLastCalc;
  if (!box || !calc) return;
  const esc = escapeHtmlText;
  const money = v => formatVNDNoSymbol(Math.round(Number(v) || 0));
  const ro = provisionReadOnly() ? " disabled" : "";
  const all = provisionFilteredRows(calc);
  const limit = Number(provisionUi.limit) || PROVISION_PAGE;
  const shown = all.slice(0, limit);
  const sum = all.reduce((s, r) => s + r.provision, 0);
  const band = Number(provisionUi.band) || 0;
  document.querySelectorAll("[data-prov-band]").forEach(b => {
    const on = Number(b.dataset.provBand) === band;
    b.classList.toggle("is-on", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const rows = shown.map(r => `<tr>
      <td><div class="wk-name">${esc(r.name || r.partnerId)}</div>
        ${r.opening ? `<div class="wk-meta">${r.opening.amount >= r.gross ? "Toàn bộ là số dư đầu kỳ" : `Gồm số dư đầu kỳ ${money(r.opening.amount)}`}, tính tuổi từ ${esc(formatDateDisplay(r.opening.from))}</div>` : ""}</td>
      <td class="text-right font-numeric">${money(r.gross)}</td>
      <td class="text-right font-numeric">${r.payable ? money(r.payable) : '<span class="wk-dim">0</span>'}</td>
      <td>${r.bands.map(b => `<div class="wk-stack"><span class="wk-band wk-band-${b.rate}">${b.rate}%</span> ${esc(b.label)}</div>`).join("")}</td>
      <td class="text-right font-numeric">${r.bands.map(b => `<div class="wk-stack">${money(b.amount)}</div>`).join("")}</td>
      <td class="text-right font-numeric wk-strong">${r.bands.length > 1 ? r.bands.map(b => `<div class="wk-stack wk-dim">${money(b.provision)}</div>`).join("") : ""}<div class="wk-stack">${money(r.provision)}</div></td>
      <td class="text-center"><input type="checkbox" aria-label="${esc(r.name || r.partnerId)} có hồ sơ TT 48"${r.evidence ? " checked" : ""}${ro}
        onchange="toggleProvisionEvidence(${esc(JSON.stringify(String(r.partnerId)))}, this.checked)"></td></tr>`).join("");
  box.innerHTML = `
    <div class="table-responsive"><table class="data-table wk-table">
      <thead><tr><th>Khách hàng</th><th class="text-right">Phải thu</th><th class="text-right">Bù trừ phải trả</th><th>Tuổi nợ quá hạn</th>
        <th class="text-right">Nợ tính dự phòng</th><th class="text-right">Dự phòng</th><th class="text-center">Có hồ sơ</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="wk-empty-cell">${calc.rows.length ? "Không có khách hàng nào khớp bộ lọc." : `Không có khoản nợ quá hạn từ 6 tháng tại ngày ${esc(formatDateDisplay(calc.date))}.`}</td></tr>`}</tbody>
      ${all.length ? `<tfoot><tr><td colspan="5">${all.length === calc.rows.length ? `Cộng ${all.length} khách hàng` : `Cộng ${all.length} khách hàng đang lọc`}</td><td class="text-right font-numeric">${money(sum)}</td><td></td></tr></tfoot>` : ""}
    </table></div>
    ${all.length > shown.length ? `<div class="wk-more"><span>Đang hiện ${shown.length}/${all.length} khách hàng, xếp theo số dự phòng giảm dần.</span>
      <button type="button" class="btn btn-secondary btn-sm" onclick="setProvisionFilter('limit', ${limit + PROVISION_PAGE})">Xem thêm ${Math.min(PROVISION_PAGE, all.length - shown.length)}</button>
      <button type="button" class="btn btn-secondary btn-sm" onclick="setProvisionFilter('limit', ${all.length})">Xem tất cả</button></div>` : ""}`;
  const count = document.getElementById("prov-filter-count");
  if (count) count.textContent = all.length === calc.rows.length ? `${all.length} khách hàng` : `${all.length}/${calc.rows.length} khách hàng`;
}

function renderProvisionsTab() {
  const root = document.getElementById("provisions-root");
  if (!root) return;
  const esc = escapeHtmlText;
  const money = v => formatVNDNoSymbol(Math.round(Number(v) || 0));
  if (!provisionUi.date) provisionUi.date = lastYearEnd();
  if (!provisionUi.writeOffDate) provisionUi.writeOffDate = getLocalDateString();
  const year = Number(provisionUi.date.slice(0, 4));
  const booked = state.vouchers.find(v => isProvisionVoucher(v, year));
  if (provisionUi.creditDays === null) provisionUi.creditDays = booked ? Number(booked.provisionCreditDays) || 0 : 0;
  if (!provisionUi.openingDate) provisionUi.openingDate = (booked && booked.provisionOpeningDate) || earliestVoucherDate();
  const { voucher, calc, current, diff } = buildProvisionVoucher(provisionUi.date, provisionUi.creditDays, provisionUi.openingDate);
  provisionLastCalc = calc;
  const ro = provisionReadOnly() ? " disabled" : "";
  const withEvidence = calc.rows.filter(r => r.evidence).length;
  const ladder = PROVISION_BANDS.slice().reverse().map(b => {
    const rs = calc.rows.filter(r => r.bands.some(x => x.rate === b.rate));
    const amount = rs.reduce((s, r) => s + r.bands.filter(x => x.rate === b.rate).reduce((t, x) => t + x.amount, 0), 0);
    const provision = rs.reduce((s, r) => s + r.bands.filter(x => x.rate === b.rate).reduce((t, x) => t + x.provision, 0), 0);
    return { ...b, count: rs.length, amount, provision };
  });
  const maxProv = Math.max(1, ...ladder.map(l => l.provision));
  // Đổi ngày/số ngày nợ làm bậc đang lọc hết khách hàng: bỏ lọc, vì nút của bậc trống không còn hiện.
  if (provisionUi.band && !ladder.some(l => l.rate === Number(provisionUi.band) && l.count)) provisionUi.band = 0;
  const reg = state.writtenOffDebts || [];
  const late = findReceiptsAfterWriteOff();
  const debtors = partnerDebtsAt(provisionUi.writeOffDate).filter(d => d.kpiReceivable > 0)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "vi"));
  const e = voucher.entries[0];
  if (typeof setAssetsViewCount === "function") setAssetsViewCount("provisions", calc.rows.length ? String(calc.rows.length) : "");
  const evFilter = provisionUi.evidenceFilter || "all";
  const evOpt = (v, label) => `<option value="${v}"${evFilter === v ? " selected" : ""}>${label}</option>`;

  root.innerHTML = `<div class="wk">
  <section class="wk-card" aria-labelledby="prov-title">
    <header class="wk-head"><div><h3 class="wk-title" id="prov-title">Dự phòng nợ phải thu khó đòi (TK 2293)</h3>
      <p class="wk-sub">Trích lập tại ngày lập BCTC năm theo TT 48/2019 (sửa bởi TT 24/2022, hiệu lực đến 31/12/2026). Chỉ khách hàng có hồ sơ được tính vào chi phí được trừ.</p></div></header>
    <div class="wk-params">
      <label>Ngày trích lập <input type="date" class="form-control" value="${esc(provisionUi.date)}" onchange="setProvisionUi('date', this.value)"></label>
      <label>Số ngày được nợ <input type="number" min="0" class="form-control" value="${provisionUi.creditDays}" onchange="setProvisionUi('creditDays', this.value)"></label>
      <label>Ngày số dư đầu kỳ <input type="date" class="form-control" value="${esc(provisionUi.openingDate)}" onchange="setProvisionUi('openingDate', this.value)"></label>
      <details class="wk-details wk-params-note"><summary>Cách tính</summary>
        <p>Chứng từ không lưu hạn thanh toán, nên hạn = ngày hóa đơn + ${provisionUi.creditDays} ngày. Tiền thu trừ vào hóa đơn cũ nhất (FIFO); phần nợ không có hóa đơn là số dư đầu kỳ, tính tuổi từ ngày số dư đầu kỳ.
        Số dư phải trả cùng đối tượng (Dư Có 331) được bù trừ, phân bổ theo tỷ lệ. Chưa áp dụng thang nhanh cho bán lẻ trả góp (TT 48 k2b).</p>
        <p>Hồ sơ mỗi khoản nợ: hợp đồng hoặc cam kết nợ, biên bản đối chiếu hoặc công văn đòi nợ có bằng chứng gửi.</p></details>
    </div>
    <dl class="wk-figs">
      <div class="wk-fig wk-fig-lead"><dt>Phải trích tại ${esc(formatDateDisplay(calc.date))}</dt><dd class="font-numeric">${money(calc.required)}</dd></div>
      <div class="wk-fig"><dt>Được trừ khi tính thuế</dt><dd class="font-numeric">${money(calc.deductible)}</dd><dd class="wk-fig-note">${withEvidence}/${calc.rows.length} khách hàng có hồ sơ</dd></div>
      <div class="wk-fig"><dt>Không được trừ</dt><dd class="font-numeric">${money(calc.nonDeductible)}</dd></div>
      <div class="wk-fig"><dt>Số dư 2293 hiện có</dt><dd class="font-numeric">${money(current)}</dd></div>
    </dl>
    <div class="wk-post">
      <div class="wk-post-head">${diff > 0 ? "Trích thêm" : diff < 0 ? "Hoàn nhập" : "Không chênh lệch"}</div>
      <div class="wk-post-lines">${e ? `<div class="wk-post-line"><span class="wk-acc"><i>Nợ</i>${esc(e.debit)}</span><span class="wk-acc"><i>Có</i>${esc(e.credit)}</span><b class="font-numeric">${money(e.amount)}</b></div>`
        : `<div class="wk-post-line wk-dim">Số dư 2293 đã bằng số phải trích.</div>`}</div>
      <div class="wk-post-state">${booked ? `Năm ${year} đã có phiếu ${esc(booked.id)}. Lập lại sẽ cập nhật phiếu này.` : `Năm ${year} chưa có phiếu trích lập.`}</div>
      <div class="wk-post-actions"><button type="button" class="btn btn-primary" data-role-required="write"${ro} onclick="applyProvisionEntry()">Lập bút toán trích lập</button></div>
    </div>
    ${calc.rows.length ? `
    <div class="wk-ladder" role="group" aria-label="Lọc theo tuổi nợ">
      ${ladder.filter(l => l.count).map(l => `<button type="button" class="wk-rung wk-band-${l.rate}" data-prov-band="${l.rate}" aria-pressed="false" onclick="setProvisionFilter('band', ${l.rate})">
        <span class="wk-rung-top"><b>${l.rate}%</b> ${esc(l.label)}</span>
        <span class="wk-rung-bar"><span style="width:${Math.round(l.provision / maxProv * 100)}%"></span></span>
        <span class="wk-rung-val font-numeric">${money(l.provision)}</span>
        <span class="wk-meta">${l.count} khách hàng, nợ ${money(l.amount)}</span></button>`).join("")}
    </div>
    <div class="wk-toolbar">
      <input type="search" class="form-control wk-search" placeholder="Tìm khách hàng" aria-label="Tìm khách hàng" value="${esc(provisionUi.search || "")}" oninput="setProvisionFilter('search', this.value)">
      <select class="form-control" aria-label="Lọc hồ sơ" onchange="setProvisionFilter('evidenceFilter', this.value)">${evOpt("all", "Tất cả")}${evOpt("missing", "Chưa có hồ sơ")}${evOpt("has", "Có hồ sơ")}</select>
      <span class="wk-meta" id="prov-filter-count"></span>
    </div>` : ""}
    <div id="prov-list"></div>
  </section>
  <section class="wk-card" aria-labelledby="prov-wo-title">
    <header class="wk-head"><div><h3 class="wk-title" id="prov-wo-title">Xóa nợ phải thu khó đòi</h3>
      <p class="wk-sub">Bút toán Nợ 2293 (tối đa dự phòng đã trích cho đối tượng) + Nợ ${esc(provisionExpenseAccount())} (phần thiếu) / Có 131, không qua quỹ.
      Cần biên bản Hội đồng xử lý nợ, quyết định xóa nợ và chứng cứ theo TT 48 Điều 6 k4.</p></div></header>
    <div class="wk-params">
      <label class="wk-grow">Đối tượng <select id="prov-wo-partner" class="form-control"><option value="">Chọn khách hàng còn nợ</option>
        ${debtors.map(d => `<option value="${esc(d.id)}">${esc(d.name || d.id)}: ${money(d.kpiReceivable)}</option>`).join("")}</select></label>
      <label class="wk-grow">Lý do <select id="prov-wo-reason" class="form-control"><option value="">Chọn lý do theo TT 48</option>
        ${Object.entries(WRITE_OFF_REASONS).map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`).join("")}</select></label>
      <label>Ngày <input type="date" id="prov-wo-date" class="form-control" value="${esc(provisionUi.writeOffDate)}" onchange="setProvisionUi('writeOffDate', this.value)"></label>
      <button type="button" class="btn btn-danger" data-role-required="write"${ro} onclick="applyDebtWriteOff()">Xóa nợ</button>
    </div>
    ${late.map(r => `<p class="wk-alert">Phiếu thu ${esc(r.id)} ngày ${esc(formatDateDisplay(r.date))} của ${esc(r.partnerName || r.partnerId)} (${money(r.amount)} ₫) lập sau ngày xóa nợ:
      nên ghi Có 711 (thu nhập khác) thay vì Có 131.</p>`).join("")}
    <h4 class="wk-subtitle">Sổ theo dõi nợ đã xóa <span class="wk-meta">lưu tối thiểu 10 năm</span></h4>
    ${reg.length ? `<div class="table-responsive"><table class="data-table wk-table"><thead><tr><th>Ngày</th><th>Đối tượng</th><th class="text-right">Số tiền</th><th class="text-right">Dùng dự phòng</th>
      <th>Lý do</th><th>Chi phí được trừ</th><th>Phiếu</th></tr></thead><tbody>
      ${reg.map(w => `<tr><td>${esc(formatDateDisplay(w.date))}</td><td>${esc(w.partnerName || w.partnerId)}</td><td class="text-right font-numeric">${money(w.amount)}</td>
        <td class="text-right font-numeric">${money(w.provisionUsed || 0)}</td><td>${esc((WRITE_OFF_REASONS[w.reason] || {}).label || w.reason)}</td>
        <td>${w.deductible ? '<span class="badge badge-success">Có</span>' : '<span class="badge badge-warning">Không</span>'}</td><td>${esc(w.voucherId || "")}</td></tr>`).join("")}
    </tbody></table></div>` : `<p class="wk-empty">Chưa xóa khoản nợ nào.</p>`}
  </section></div>`;
  renderProvisionList();
}

Object.assign(window, {
  computeDoubtfulDebtProvision, buildProvisionVoucher, buildWriteOffVoucher, partnerProvisionAvailable, findReceiptsAfterWriteOff,
  applyProvisionEntry, applyDebtWriteOff, toggleProvisionEvidence, setProvisionUi, renderProvisionsTab, setProvisionFilter, renderProvisionList
});
