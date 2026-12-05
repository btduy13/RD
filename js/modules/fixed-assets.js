/* ==========================================================================
   TÀI SẢN CỐ ĐỊNH & CCDC (TT45/2013, sửa đổi TT147/2016, TT28/2017) — renderFixedAssetsTab() vào #fixed-assets-root
   state.fixedAssets: [{ id, name, kind "tscd"|"ccdc", group, assetAccount (211x/213x/242), expenseAccount,
                         cost, startDate "YYYY-MM" (tháng đưa vào sử dụng), months, sourceVoucherIds[], disposedDate?, note, _updatedAt }]
   Trích khấu hao: MỘT phiếu general_journal mỗi tháng (depMonth), Nợ TK chi phí / Có 2141 (213x → 2143, CCDC → 242).
   ========================================================================== */

let fixedAssetsUi = { editingId: null, draft: null, picked: [], runMonth: "" };

const FA_MIN_TSCD_COST = 30000000; // TT45 Điều 3: nguyên giá từ 30 triệu, thời gian sử dụng trên 1 năm
const FA_CCDC_MAX_MONTHS = 36; // phân bổ CCDC/chi phí trả trước tối đa 3 năm (thuế TNDN)
// Khung thời gian trích khấu hao (năm), TT45 Phụ lục I — chỉ các nhóm hay dùng.
const FA_FRAMES = {
  vehicle: { label: "Phương tiện vận tải đường bộ", min: 6, max: 10 },
  office: { label: "Thiết bị, dụng cụ quản lý", min: 3, max: 8 },
  machinery: { label: "Máy móc, thiết bị", min: 5, max: 15 },
  building: { label: "Nhà cửa, vật kiến trúc", min: 6, max: 50 },
  other: { label: "Khác (không kiểm tra khung)" }
};

const faEsc = v => escapeHtmlText(v);
const faNum = v => formatVNDNoSymbol(Math.round(Number(v) || 0));
const faEl = id => document.getElementById(id);
const faMonthLabel = m => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

function faMonthAdd(month, n) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

function faEnsureState() {
  if (!Array.isArray(state.fixedAssets)) state.fixedAssets = [];
}

function faCanEdit() {
  if (window.currentUser && window.currentUser.role === "viewer") {
    showToast("Tài khoản chỉ xem không được sửa tài sản.", "error");
    return false;
  }
  return true;
}

function faDefaultExpenseAccount(std = state.accountingStandard) {
  return typeof isTT99Family === "function" && isTT99Family(std) ? "6424" : "6422";
}

function faCreditAccount(a) {
  if (a.kind === "ccdc") return a.assetAccount || "242";
  return /^(213|2113)/.test(String(a.assetAccount || "")) ? "2143" : "2141"; // TT133: TSCĐ vô hình là 2113
}

// Lịch phân bổ đường thẳng theo tháng, bắt đầu từ tháng đưa vào sử dụng.
// Dùng floor (không round) để phần dư tháng cuối không bao giờ âm; chênh tối đa (months-1) đồng.
function faSchedule(a) {
  const cost = Math.round(Number(a.cost) || 0);
  const months = Math.max(1, parseInt(a.months, 10) || 1);
  const start = String(a.startDate || "").slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(start) || cost <= 0) return [];
  const per = Math.floor(cost / months);
  const stop = a.disposedDate ? String(a.disposedDate).slice(0, 7) : null; // thôi trích từ tháng sau tháng ghi giảm
  const rows = [];
  for (let i = 0; i < months; i++) {
    const month = faMonthAdd(start, i);
    if (stop && month > stop) break;
    rows.push({ month, amount: i === months - 1 ? cost - per * (months - 1) : per });
  }
  return rows;
}

function faAmountForMonth(a, month) {
  const row = faSchedule(a).find(r => r.month === month);
  return row ? row.amount : 0;
}

// Lũy kế và giá trị còn lại đến hết tháng chứa `date`.
function faBookValue(a, date) {
  const month = String(date || "").slice(0, 7);
  const accumulated = faSchedule(a).filter(r => r.month <= month).reduce((s, r) => s + r.amount, 0);
  const cost = Math.round(Number(a.cost) || 0);
  return { cost, accumulated, net: cost - accumulated };
}

function faWarnings(a) {
  const w = [];
  const months = parseInt(a.months, 10) || 0;
  if (a.kind === "tscd" && Number(a.cost) < FA_MIN_TSCD_COST) w.push("Nguyên giá dưới 30 triệu: không đủ điều kiện TSCĐ (TT45 Điều 3), nên ghi nhận là CCDC/TK 242.");
  if (a.kind === "ccdc" && months > FA_CCDC_MAX_MONTHS) w.push("CCDC/chi phí trả trước phân bổ tối đa 36 tháng khi tính thuế TNDN.");
  const f = FA_FRAMES[a.group];
  if (a.kind === "tscd" && f && f.min && (months < f.min * 12 || months > f.max * 12)) {
    w.push(`${f.label}: khung khấu hao ${f.min}–${f.max} năm (${f.min * 12}–${f.max * 12} tháng) theo TT45 Phụ lục I.`);
  }
  if (a.kind === "tscd" && !/^21[13]/.test(String(a.assetAccount || ""))) w.push("TSCĐ phải ghi ở TK 211/213.");
  if (a.kind === "ccdc" && !String(a.assetAccount || "").startsWith("242")) w.push("CCDC/chi phí trả trước phân bổ ghi ở TK 242.");
  return w;
}

function faIsDepVoucher(v) {
  return v && v.type === "general_journal" && !!v.depMonth;
}

/* ---------------------------- Nhận từ chứng từ ---------------------------- */

// Dòng chứng từ ghi Nợ 211/213/242 chưa gắn với tài sản nào (mua trả nhiều đợt → chọn nhiều phiếu gộp một tài sản).
function faCandidateLines() {
  faEnsureState();
  const used = new Set(state.fixedAssets.flatMap(a => a.sourceVoucherIds || []));
  const rows = [];
  (state.vouchers || []).forEach(v => {
    if (!v || faIsDepVoucher(v) || used.has(v.id)) return;
    const lines = (v.entries || []).filter(e => e && /^(21[13]|242)/.test(String(e.debit || "").trim()) && Number(e.amount) > 0);
    if (!lines.length) return;
    rows.push({
      voucherId: v.id, date: v.date || "", account: String(lines[0].debit).trim(),
      amount: lines.reduce((s, e) => s + Number(e.amount), 0),
      desc: lines[0].desc || v.description || ""
    });
  });
  return rows.sort((a, b) => a.date.localeCompare(b.date) || String(a.voucherId).localeCompare(String(b.voucherId)));
}

function faDraftFromLines(lines) {
  const last = lines[lines.length - 1];
  const ccdc = last.account.startsWith("242");
  const vehicle = /xe|ô tô|oto/i.test(lines.map(l => l.desc).join(" "));
  const group = ccdc ? "other" : vehicle ? "vehicle" : "other";
  return {
    name: lines[0].desc, kind: ccdc ? "ccdc" : "tscd", group, assetAccount: lines[0].account,
    expenseAccount: faDefaultExpenseAccount(), cost: lines.reduce((s, l) => s + l.amount, 0),
    // Đưa vào sử dụng sau đợt thanh toán cuối; kế toán sửa theo biên bản bàn giao.
    startDate: last.date.slice(0, 7), months: ccdc ? FA_CCDC_MAX_MONTHS : vehicle ? 72 : 60,
    sourceVoucherIds: lines.map(l => l.voucherId), note: ""
  };
}

function toggleFixedAssetPick(voucherId, on) {
  fixedAssetsUi.picked = fixedAssetsUi.picked.filter(id => id !== voucherId);
  if (on) fixedAssetsUi.picked.push(voucherId);
  faUpdatePickBar();
}

function createFixedAssetFromPicked() {
  if (!faCanEdit()) return;
  const lines = faCandidateLines().filter(l => fixedAssetsUi.picked.includes(l.voucherId));
  if (!lines.length) { showToast("Chọn ít nhất một chứng từ.", "warning"); return; }
  fixedAssetsUi.editingId = "";
  fixedAssetsUi.draft = faDraftFromLines(lines);
  fixedAssetsUi.picked = [];
  renderFixedAssetsTab();
}

/* ---------------------------- Danh mục ---------------------------- */

// Mã duy nhất giữa các máy (max+1 cục bộ thì hai máy cùng sinh TS010).
function faNextId() {
  return `TS${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function editFixedAsset(id) {
  fixedAssetsUi.editingId = id;
  fixedAssetsUi.draft = null;
  renderFixedAssetsTab();
}

function faForm(a) {
  const v = a || fixedAssetsUi.draft || { kind: "tscd", group: "other", assetAccount: "211", expenseAccount: faDefaultExpenseAccount(), cost: 0, startDate: getLocalDateString().slice(0, 7), months: 60, note: "" };
  const opt = (val, cur, label) => `<option value="${val}"${val === cur ? " selected" : ""}>${label}</option>`;
  const src = v.sourceVoucherIds || [];
  return `<form class="wk-form" onsubmit="saveFixedAsset(event)" aria-label="${a ? "Sửa tài sản" : "Thêm tài sản"}">
    <div class="wk-form-title">${a ? `Sửa ${faEsc(a.name)}` : src.length ? `Tài sản mới từ ${src.length} chứng từ` : "Tài sản mới"}</div>
    <fieldset><legend>Tài sản</legend>
      <label class="wk-span2">Tên tài sản<input id="fa-name" class="form-control" required value="${faEsc(v.name || "")}"></label>
      <label>Loại<select id="fa-kind" class="form-control">${opt("tscd", v.kind, "TSCĐ (khấu hao)")}${opt("ccdc", v.kind, "CCDC / chi phí trả trước (242)")}</select></label>
      <label>Nhóm (khung TT45)<select id="fa-group" class="form-control">${Object.entries(FA_FRAMES).map(([k, f]) => opt(k, v.group, f.label)).join("")}</select></label>
    </fieldset>
    <fieldset><legend>Hạch toán</legend>
      <label>TK tài sản<input id="fa-asset-acc" class="form-control" required value="${faEsc(v.assetAccount || "")}"></label>
      <label>TK chi phí<input id="fa-exp-acc" class="form-control" required value="${faEsc(v.expenseAccount || "")}"></label>
    </fieldset>
    <fieldset><legend>Giá trị và thời gian</legend>
      <label>Nguyên giá / giá trị phân bổ<input id="fa-cost" type="number" min="1" class="form-control" required value="${Number(v.cost) || 0}"></label>
      <label>Tháng đưa vào sử dụng<input id="fa-start" type="month" class="form-control" required value="${faEsc(v.startDate || "")}"></label>
      <label>Số tháng khấu hao/phân bổ<input id="fa-months" type="number" min="1" class="form-control" required value="${parseInt(v.months, 10) || 1}"></label>
      <label>Ngày ghi giảm (thanh lý)<input id="fa-disposed" type="date" class="form-control" value="${faEsc(v.disposedDate || "")}"></label>
    </fieldset>
    <label class="wk-form-note">Ghi chú<input id="fa-note" class="form-control" value="${faEsc(v.note || "")}"></label>
    <div class="wk-form-foot"><span class="wk-meta">${src.length ? `Chứng từ gốc: ${faEsc(src.join(", "))}` : ""}</span>
      <span class="wk-form-btns"><button type="button" class="btn btn-secondary" onclick="editFixedAsset(null)">Hủy</button><button type="submit" class="btn btn-primary" data-role-required="write">Lưu tài sản</button></span></div>
  </form>`;
}

function saveFixedAsset(ev) {
  ev.preventDefault();
  if (!faCanEdit()) return;
  faEnsureState();
  const existing = state.fixedAssets.find(a => a.id === fixedAssetsUi.editingId);
  const values = {
    name: faEl("fa-name").value.trim(), kind: faEl("fa-kind").value, group: faEl("fa-group").value,
    assetAccount: faEl("fa-asset-acc").value.trim(), expenseAccount: faEl("fa-exp-acc").value.trim(),
    cost: Math.round(Number(faEl("fa-cost").value) || 0), startDate: faEl("fa-start").value,
    months: parseInt(faEl("fa-months").value, 10) || 0, disposedDate: faEl("fa-disposed").value || "", note: faEl("fa-note").value.trim()
  };
  const std = state.accountingStandard;
  const bad = [values.assetAccount, values.expenseAccount].find(c => typeof isValidAccount === "function" && !isValidAccount(c, std));
  if (bad) { showToast(`TK "${bad}" không có trong danh mục tài khoản.`, "error"); return; }
  if (!(values.cost > 0) || !(values.months > 0) || !/^\d{4}-\d{2}$/.test(values.startDate)) {
    showToast("Nhập nguyên giá, tháng bắt đầu và số tháng hợp lệ.", "error");
    return;
  }
  const asset = Object.assign(existing || { id: faNextId(), sourceVoucherIds: (fixedAssetsUi.draft && fixedAssetsUi.draft.sourceVoucherIds) || [] }, values, { _updatedAt: Date.now() });
  if (!existing) state.fixedAssets.push(asset);
  fixedAssetsUi.editingId = null;
  fixedAssetsUi.draft = null;
  saveState();
  const w = faWarnings(asset);
  showToast(w.length ? `Đã lưu. Lưu ý: ${w[0]}` : "Đã lưu tài sản.", w.length ? "warning" : "success");
  renderFixedAssetsTab();
}

async function deleteFixedAsset(id) {
  if (!faCanEdit()) return;
  if ((state.vouchers || []).some(v => faIsDepVoucher(v) && (v.entries || []).some(e => e.assetId === id))) {
    showToast("Tài sản đã trích khấu hao — hãy ghi giảm (ngày thanh lý) thay vì xóa.", "warning");
    return;
  }
  if (!await showConfirmModal({ title: "Xóa tài sản", message: `Xóa tài sản ${id}?`, confirmText: "Xóa" })) return;
  state.fixedAssets = state.fixedAssets.filter(a => a.id !== id);
  if (typeof trackDeletedIds === "function") trackDeletedIds([id], "fixedAsset");
  saveState();
  renderFixedAssetsTab();
}

/* ---------------------------- Trích khấu hao ---------------------------- */

function faDepEntries(month) {
  return state.fixedAssets.map(a => ({ a, amount: faAmountForMonth(a, month) })).filter(x => x.amount > 0).map(({ a, amount }) => ({
    debit: a.expenseAccount || faDefaultExpenseAccount(), credit: faCreditAccount(a), amount,
    desc: `${a.kind === "ccdc" ? "Phân bổ" : "Khấu hao"} ${a.name} tháng ${faMonthLabel(month)}`, assetId: a.id
  }));
}

// Tháng cần trích: tháng chọn (luôn lập lại) + các tháng trước chưa có phiếu khi catchUp.
function faMonthsToPost(toMonth, catchUp) {
  if (!catchUp) return [toMonth];
  const starts = state.fixedAssets.map(a => String(a.startDate || "").slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
  if (!starts.length) return [toMonth];
  const posted = new Set(state.vouchers.filter(faIsDepVoucher).map(v => v.depMonth));
  const out = [];
  for (let m = starts[0]; m <= toMonth; m = faMonthAdd(m, 1)) {
    if (m === toMonth || (!posted.has(m) && faDepEntries(m).length)) out.push(m);
  }
  return out;
}

// Lập (hoặc thay) phiếu khấu hao cho từng tháng; tháng không còn số liệu thì xóa phiếu cũ.
async function postFixedAssetDepreciation(toMonth, catchUp = false) {
  if (!faCanEdit()) return { posted: [], removed: [] };
  faEnsureState();
  if (!/^\d{4}-\d{2}$/.test(toMonth || "")) { showToast("Chọn tháng trích khấu hao.", "warning"); return { posted: [], removed: [] }; }
  const posted = [], removed = [];
  let lockedHit = false;
  for (const month of faMonthsToPost(toMonth, catchUp)) {
    const entries = faDepEntries(month);
    const old = state.vouchers.find(v => v && v.id === `KH-${month}`) || state.vouchers.find(v => faIsDepVoucher(v) && v.depMonth === month);
    const [y, m] = month.split("-").map(Number);
    const date = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    // Khóa sổ: tháng bù thuộc kỳ đã khóa thì bỏ qua lặng lẽ; tháng đang chọn thì báo cho người dùng.
    if (typeof isVoucherInLockedPeriod === "function" && [{ type: "general_journal", date }, old].some(x => isVoucherInLockedPeriod(state, x))) {
      if (month === toMonth && typeof blockLockedPeriodEdit === "function") lockedHit = blockLockedPeriodEdit({ type: "general_journal", date }, old);
      continue;
    }
    if (!entries.length) {
      if (old) {
        state.vouchers = state.vouchers.filter(v => v !== old);
        if (typeof trackDeletedIds === "function") trackDeletedIds([old.id], "voucher");
        removed.push(old.id);
      }
      continue;
    }
    // Số phiếu cố định theo tháng (như BL- của bảng lương): hai máy cùng trích một tháng ghi đè nhau thay vì nhân đôi.
    const id = `KH-${month}`;
    const v = {
      ...(old || {}),
      id,
      type: "general_journal", depMonth: month,
      date,
      description: `Trích khấu hao TSCĐ, phân bổ CCDC tháng ${faMonthLabel(month)}`,
      amount: entries.reduce((s, e) => s + e.amount, 0), entries, isManual: true,
      _updatedAt: Math.max(Date.now(), old ? (Number(old._updatedAt) || 0) + 1 : 0),
      _sessionId: typeof clientSessionId !== "undefined" ? clientSessionId : ""
    };
    if (old && old.id !== id) {
      // Phiếu PKT cũ (bản trước) → thay bằng KH-YYYY-MM, tombstone số cũ để máy khác cũng xóa.
      state.vouchers = state.vouchers.filter(x => x !== old);
      if (typeof trackDeletedIds === "function") trackDeletedIds([old.id], "voucher");
      state.vouchers.push(v);
    } else if (old) state.vouchers[state.vouchers.indexOf(old)] = v;
    else state.vouchers.push(v);
    posted.push(v.id);
  }
  if (!posted.length && !removed.length) { if (!lockedHit) showToast("Không có tài sản nào cần trích trong kỳ.", "info"); return { posted, removed }; }
  recalculateAccounting(false);
  try {
    const cloudCommitted = await saveStateAndSyncVoucher();
    showToast(`Đã lập ${posted.length} phiếu khấu hao${removed.length ? `, xóa ${removed.length} phiếu trống` : ""}${cloudCommitted ? "." : " (đang chờ đồng bộ)."}`, cloudCommitted ? "success" : "warning");
  } catch (err) {
    console.error("[FixedAssets] Ghi sổ khấu hao thất bại:", err);
    showToast("Không lưu được phiếu khấu hao: " + err.message, "error");
  }
  if (typeof logUserAction === "function") logUserAction("Trích khấu hao", `Tháng ${toMonth}${catchUp ? " (bù các tháng thiếu)" : ""}: ${posted.join(", ")}`);
  if (typeof markAllTabsDirty === "function") markAllTabsDirty();
  if (faEl("fixed-assets-root")) renderFixedAssetsTab();
  return { posted, removed };
}

function runFixedAssetDepreciation(catchUp) {
  const month = (faEl("fa-run-month") || {}).value || fixedAssetsUi.runMonth;
  fixedAssetsUi.runMonth = month;
  return postFixedAssetDepreciation(month, catchUp);
}

/* ---------------------------- Render ---------------------------- */

// Tab con của "Tài sản & dự phòng": sổ tài sản và danh sách dự phòng (hàng trăm khách hàng) không xếp chồng nữa.
const ASSETS_VIEW_KEY = "rd.assetsView";
function getAssetsView() {
  try { return localStorage.getItem(ASSETS_VIEW_KEY) === "provisions" ? "provisions" : "assets"; } catch (_) { return "assets"; }
}
function setAssetsView(view) {
  try { localStorage.setItem(ASSETS_VIEW_KEY, view === "provisions" ? "provisions" : "assets"); } catch (_) {}
  applyAssetsView();
}
function applyAssetsView() {
  if (typeof document === "undefined") return;
  const v = getAssetsView();
  const fa = faEl("fixed-assets-root"), pr = faEl("provisions-root");
  if (fa) fa.hidden = v !== "assets";
  if (pr) pr.hidden = v !== "provisions";
  document.querySelectorAll("[data-assets-view]").forEach(b => {
    const on = b.dataset.assetsView === v;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
}
function setAssetsViewCount(view, text) {
  if (typeof document === "undefined") return;
  const el = document.querySelector(`[data-assets-view="${view}"] .wk-count`);
  if (el) { el.textContent = text; el.hidden = !text; }
}

// Thanh "đã chọn" của danh sách chứng từ mua tài sản: cập nhật tại chỗ, không vẽ lại cả tab.
function faUpdatePickBar() {
  if (typeof document === "undefined") return;
  const bar = faEl("fa-pick-bar");
  if (!bar) return;
  const picked = faCandidateLines().filter(l => fixedAssetsUi.picked.includes(l.voucherId));
  const sum = picked.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const text = bar.querySelector(".wk-pick-text");
  const go = bar.querySelector("button");
  if (text) text.textContent = picked.length ? `Đã chọn ${picked.length} chứng từ, cộng ${faNum(sum)} ₫` : "Chọn các chứng từ của cùng một tài sản";
  if (go) {
    go.disabled = !picked.length || go.dataset.onlineGateDisabled === "gate"; // chế độ chỉ đọc vẫn khóa nút
    go.textContent = picked.length > 1 ? `Gộp ${picked.length} chứng từ thành một tài sản` : "Tạo tài sản từ chứng từ đã chọn";
  }
  bar.classList.toggle("has-pick", picked.length > 0);
}

function renderFixedAssetsTab() {
  const root = faEl("fixed-assets-root");
  if (!root) return;
  faEnsureState();
  if (!fixedAssetsUi.runMonth) fixedAssetsUi.runMonth = getLocalDateString().slice(0, 7);
  const runMonth = fixedAssetsUi.runMonth;
  const runLabel = faMonthLabel(runMonth);
  const asOf = new Date(Date.UTC(Number(runMonth.slice(0, 4)), Number(runMonth.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const btn = (label, onclick, cls = "btn-secondary", extra = "") => `<button type="button" class="btn ${cls}" data-role-required="write"${extra} onclick="${onclick}">${label}</button>`;
  const editing = fixedAssetsUi.editingId;
  const assets = state.fixedAssets;
  const inUse = assets.filter(a => !a.disposedDate);

  const totals = { cost: 0, month: 0, acc: 0, net: 0 };
  const rows = assets.map(a => {
    const bv = faBookValue(a, asOf);
    const m = faAmountForMonth(a, runMonth);
    const months = parseInt(a.months, 10) || 0;
    const used = faSchedule(a).filter(s => s.month <= runMonth).length;
    const pct = months ? Math.min(100, Math.round(used / months * 100)) : 0;
    if (!a.disposedDate) { totals.cost += bv.cost; totals.month += m; totals.acc += bv.accumulated; totals.net += bv.net; }
    const warn = faWarnings(a);
    const src = a.sourceVoucherIds || [];
    return `<tr${a.disposedDate ? ' class="wk-row-off"' : ""}>
      <td><div class="wk-name">${faEsc(a.name)}</div>
        <div class="wk-meta"><span class="badge ${a.kind === "ccdc" ? "badge-info" : "badge-success"}">${a.kind === "ccdc" ? "CCDC" : "TSCĐ"}</span>
          <span>${faEsc(a.id)}</span><span>Nợ ${faEsc(a.expenseAccount)} / Có ${faEsc(faCreditAccount(a))}</span>
          ${a.disposedDate ? `<span>Ghi giảm ${faEsc(formatDateDisplay(a.disposedDate))}</span>` : ""}</div>
        ${warn.length ? `<ul class="wk-warn-list">${warn.map(w => `<li>${faEsc(w)}</li>`).join("")}</ul>` : ""}</td>
      <td><div>${faEsc(a.startDate ? faMonthLabel(a.startDate) : "")}</div>
        <div class="wk-progress" role="img" aria-label="Đã trích ${used} trên ${months} tháng"><span style="width:${pct}%"></span></div>
        <div class="wk-meta">${used}/${months} tháng</div></td>
      <td class="text-right font-numeric">${faNum(bv.cost)}</td>
      <td class="text-right font-numeric">${m ? faNum(m) : '<span class="wk-dim">0</span>'}</td>
      <td class="text-right font-numeric">${faNum(bv.accumulated)}</td>
      <td class="text-right font-numeric wk-strong">${faNum(bv.net)}</td>
      <td class="wk-src">${src.map(faEsc).join("<br>") || '<span class="wk-dim">Nhập tay</span>'}</td>
      <td class="wk-actions">${btn("Sửa", `editFixedAsset('${escapeHtmlAttr(a.id)}')`, "btn-secondary btn-sm")}${btn("Xóa", `deleteFixedAsset('${escapeHtmlAttr(a.id)}')`, "btn-secondary btn-sm")}</td></tr>`;
  }).join("");

  const cands = faCandidateLines();
  const candTotal = cands.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const candRows = cands.map(l => `<label class="wk-pick">
      <input type="checkbox"${fixedAssetsUi.picked.includes(l.voucherId) ? " checked" : ""} onchange="toggleFixedAssetPick('${escapeHtmlAttr(l.voucherId)}', this.checked)" aria-label="Chọn ${faEsc(l.voucherId)}">
      <span class="wk-pick-main"><span class="wk-name">${faEsc(l.desc || "(không có diễn giải)")}</span>
        <span class="wk-meta"><span>${faEsc(l.voucherId)}</span><span>${faEsc(formatDateDisplay(l.date))}</span><span>Nợ ${faEsc(l.account)}</span></span></span>
      <span class="wk-pick-amt font-numeric">${faNum(l.amount)}</span></label>`).join("");

  const depEntries = faDepEntries(runMonth);
  const depByPair = new Map();
  depEntries.forEach(e => { const k = `${e.debit}|${e.credit}`; depByPair.set(k, (depByPair.get(k) || 0) + e.amount); });
  const depTotal = depEntries.reduce((s, e) => s + e.amount, 0);
  const depVouchers = state.vouchers.filter(faIsDepVoucher).sort((a, b) => b.depMonth.localeCompare(a.depMonth));
  const postedNow = depVouchers.find(v => v.depMonth === runMonth);
  const missing = assets.length ? faMonthsToPost(runMonth, true).filter(m => m !== runMonth).length : 0;

  setAssetsViewCount("assets", cands.length ? `${cands.length} chờ vào sổ` : inUse.length ? String(inUse.length) : "");

  const pickCard = cands.length ? `
  <section class="wk-card wk-card-todo" data-pm="pending" aria-labelledby="fa-cand-title">
    <header class="wk-head"><div><h3 class="wk-title" id="fa-cand-title">Chứng từ mua tài sản chưa vào sổ</h3>
      <p class="wk-sub">${cands.length} chứng từ ghi Nợ 211/213/242, cộng ${faNum(candTotal)} ₫. Tài sản mua trả nhiều đợt: chọn tất cả các đợt rồi gộp thành một tài sản để có đúng nguyên giá.</p></div></header>
    <div class="wk-pick-list">${candRows}</div>
    <div class="wk-pick-bar" id="fa-pick-bar"><span class="wk-pick-text"></span>${btn("Tạo tài sản từ chứng từ đã chọn", "createFixedAssetFromPicked()", "btn-primary")}</div>
  </section>` : "";

  const register = `
  <section class="wk-card" data-pm="dep" aria-labelledby="fa-reg-title">
    <header class="wk-head"><div><h3 class="wk-title" id="fa-reg-title">Sổ tài sản cố định &amp; CCDC</h3>
      <p class="wk-sub">Khấu hao đường thẳng theo tháng từ tháng đưa vào sử dụng (TT45/2013), tháng cuối nhận phần dư. TSCĐ hữu hình ghi Có 2141, vô hình (213) Có 2143, CCDC Có 242.</p></div>
      <div class="wk-head-actions">${btn("Thêm tài sản", "editFixedAsset('')", editing !== null || cands.length ? "btn-secondary" : "btn-primary")}</div></header>
    ${editing !== null ? faForm(assets.find(a => a.id === editing)) : ""}
    ${assets.length ? `
    <dl class="wk-figs">
      <div class="wk-fig"><dt>Nguyên giá đang dùng</dt><dd class="font-numeric">${faNum(totals.cost)}</dd></div>
      <div class="wk-fig"><dt>Khấu hao tháng ${faEsc(runLabel)}</dt><dd class="font-numeric">${faNum(totals.month)}</dd></div>
      <div class="wk-fig"><dt>Lũy kế đến ${faEsc(runLabel)}</dt><dd class="font-numeric">${faNum(totals.acc)}</dd></div>
      <div class="wk-fig"><dt>Giá trị còn lại</dt><dd class="font-numeric">${faNum(totals.net)}</dd></div>
    </dl>
    <div class="table-responsive"><table class="data-table wk-table">
      <thead><tr><th>Tài sản</th><th>Đưa vào dùng</th><th class="text-right">Nguyên giá</th><th class="text-right">KH tháng ${faEsc(runLabel)}</th>
        <th class="text-right">Lũy kế</th><th class="text-right">Còn lại</th><th>Chứng từ gốc</th><th><span class="sr-only">Thao tác</span></th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="2">Cộng ${inUse.length} tài sản đang dùng</td><td class="text-right font-numeric">${faNum(totals.cost)}</td>
        <td class="text-right font-numeric">${faNum(totals.month)}</td><td class="text-right font-numeric">${faNum(totals.acc)}</td>
        <td class="text-right font-numeric">${faNum(totals.net)}</td><td colspan="2"></td></tr></tfoot></table></div>`
    : `<p class="wk-empty">Sổ chưa có tài sản nào. ${cands.length ? "Chọn chứng từ mua tài sản ở trên để tạo, hoặc thêm tài sản nhập tay." : "Bấm Thêm tài sản để ghi tài sản đầu tiên."}</p>`}
  </section>`;

  const postLines = [...depByPair].map(([k, amt]) => {
    const [d, c] = k.split("|");
    return `<div class="wk-post-line"><span class="wk-acc"><i>Nợ</i>${faEsc(d)}</span><span class="wk-acc"><i>Có</i>${faEsc(c)}</span><b class="font-numeric">${faNum(amt)}</b></div>`;
  }).join("");
  const depCard = `
  <section class="wk-card" data-pm="dep" aria-labelledby="fa-dep-title">
    <header class="wk-head"><div><h3 class="wk-title" id="fa-dep-title">Trích khấu hao / phân bổ</h3>
      <p class="wk-sub">Mỗi tháng một phiếu kế toán. Chạy lại cùng tháng sẽ lập lại phiếu đó theo sổ tài sản hiện tại.</p></div>
      <div class="wk-head-actions"><label class="wk-inline-field">Tháng <input id="fa-run-month" type="month" class="form-control" value="${faEsc(runMonth)}" onchange="fixedAssetsUi.runMonth=this.value;renderFixedAssetsTab()"></label></div></header>
    ${assets.length ? `
    <div class="wk-post">
      <div class="wk-post-head">Bút toán tháng ${faEsc(runLabel)}</div>
      <div class="wk-post-lines">${postLines || `<div class="wk-post-line wk-dim">Không có tài sản nào cần trích tháng này.</div>`}</div>
      <div class="wk-post-state">${postedNow ? `Đã có phiếu ${faEsc(postedNow.id)}, ${faNum(postedNow.amount)} ₫${Math.round(postedNow.amount) !== Math.round(depTotal) ? ". Sổ tài sản đã đổi, nên lập lại." : "."}` : "Chưa lập phiếu tháng này."}</div>
      <div class="wk-post-actions">${btn(postedNow ? `Lập lại phiếu tháng ${faEsc(runLabel)}` : `Trích khấu hao tháng ${faEsc(runLabel)}`, "runFixedAssetDepreciation(false)", "btn-primary")}
        ${btn(missing ? `Trích bù ${missing} tháng còn thiếu` : "Trích bù các tháng còn thiếu", "runFixedAssetDepreciation(true)", "btn-secondary", missing ? "" : ' disabled title="Không còn tháng nào thiếu phiếu"')}</div>
    </div>` : `<p class="wk-empty">Chưa có tài sản để trích khấu hao.</p>`}
    ${depVouchers.length ? `<details class="wk-details" open><summary>Phiếu khấu hao đã lập (${depVouchers.length})</summary>
      <div class="wk-month-strip">${depVouchers.slice(0, 24).map(v => `<div class="wk-month${v.depMonth === runMonth ? " is-current" : ""}"><span>${faEsc(faMonthLabel(v.depMonth))}</span><b class="font-numeric">${faNum(v.amount)}</b><small>${faEsc(v.id)}</small></div>`).join("")}</div></details>` : ""}
  </section>`;

  root.innerHTML = `<div class="wk">${cands.length && !assets.length ? pickCard + register : register + pickCard}${depCard}</div>`;
  faUpdatePickBar();
  applyAssetsView();
}

Object.assign(window, {
  fixedAssetsUi, renderFixedAssetsTab, setAssetsView, applyAssetsView, editFixedAsset, saveFixedAsset, deleteFixedAsset, toggleFixedAssetPick, createFixedAssetFromPicked,
  postFixedAssetDepreciation, runFixedAssetDepreciation,
  faSchedule, faBookValue, faWarnings, faCandidateLines, faDraftFromLines, faMonthsToPost
});
