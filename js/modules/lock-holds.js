// Duyệt các thay đổi thuộc kỳ đã khóa mà đồng bộ giữ lại (cloudSyncHoldLockedChanges trong js/core/sync-core.js).
// state.lockHolds[key] = { entity, kind: add|edit|delete|opening, id, local, cloud, by, at, status, decidedBy, decidedAt }.
// local: bản của máy gửi (null khi xóa). cloud: bản trên sổ lúc giữ (null khi thêm).
const LOCK_HOLD_KINDS = { add: "Thêm", edit: "Sửa", delete: "Xóa", opening: "Số đầu kỳ" };
const LOCK_HOLD_ENTITIES = { vouchers: "Chứng từ", products: "Mã hàng", partners: "Đối tác", partnerOpeningBalances: "Số dư đối tác" };
const LOCK_HOLD_PRODUCT_FIELDS = ["initialStock", "initialCost", "actualStock"];
const LOCK_HOLD_FIELD_LABELS = {
  date: "Ngày", partnerId: "Đối tác", partnerName: "Đối tác", items: "Dòng hàng", description: "Diễn giải", amount: "Số tiền",
  totalAmount: "Số tiền", taxAmount: "Thuế", taxRate: "Thuế", paymentMethod: "Thanh toán", entries: "Định khoản", type: "Loại"
};
const LOCK_HOLD_MAX_ROWS = 100;
let lockHoldBusy = false;

const lockHoldEntries = () => Object.entries(state.lockHolds || {}).filter(([, h]) => h && typeof h === "object").map(([key, h]) => ({ ...h, key }));

function getPendingLockHolds() {
  return lockHoldEntries().filter(h => h.status === "pending").sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
}

const lockHoldIsAdmin = () => !!window.currentUser && window.currentUser.role === "admin";

// Bản hiện có trên sổ của đối tượng trong bản ghi (null: không có).
function lockHoldCurrent(h) {
  if (h.entity === "partnerOpeningBalances") return (state.partnerOpeningBalances || {})[h.id] || null;
  return (state[h.entity] || []).find(x => x && String(x.id) === String(h.id)) || null;
}

// Sổ đã khác với lúc giữ: duyệt sẽ ghi đè thay đổi đến sau.
function lockHoldBookMoved(h, current) {
  if (h.kind === "add") return false; // trùng số thì cấp số mới, không ghi đè
  if (!current || !h.cloud) return !!current !== !!h.cloud;
  if (h.entity === "vouchers") return cloudSyncVoucherUserChanged(current, h.cloud);
  if (h.entity === "partnerOpeningBalances") {
    return ["debit", "credit"].some(f => (Number(current[f]) || 0) !== (Number(h.cloud[f]) || 0));
  }
  return LOCK_HOLD_PRODUCT_FIELDS.slice(0, 2).some(f => (Number(current[f]) || 0) !== (Number(h.cloud[f]) || 0));
}

// Lý do không thể duyệt, "" khi được.
function lockHoldBlockedReason(h, current) {
  if (h.entity === "products" && h.kind === "opening" && !current) return `Mã hàng ${h.id} không còn trên sổ.`;
  if (h.kind !== "delete" || h.entity === "vouchers" || !current) return "";
  const id = String(h.id).trim().toLowerCase();
  const same = value => String(value ?? "").trim().toLowerCase() === id;
  const used = state.vouchers.some(v => v && (h.entity === "products"
    ? (v.items || []).some(i => i && same(i.productId)) || same(v.productId)
    : same(v.partnerId)));
  return used ? `${LOCK_HOLD_ENTITIES[h.entity]} ${h.id} đang có chứng từ sử dụng, không xóa được.` : "";
}

// Ghi bản được duyệt vào sổ. Thay mảng/đối tượng chứ không sửa tại chỗ, để khôi phục được khi lưu lỗi.
function applyLockHold(h, newId) {
  const now = Date.now();
  const current = lockHoldCurrent(h);
  const stamp = item => ({
    ...item,
    _updatedAt: Math.max(now, (Number(item._updatedAt) || 0) + 1, (Number(current && current._updatedAt) || 0) + 1),
    _sessionId: cloudSyncGetSessionId()
  });
  if (h.entity === "partnerOpeningBalances") {
    const opening = { ...(state.partnerOpeningBalances || {}) };
    if (h.local) opening[h.id] = cloudSyncClone(h.local); else delete opening[h.id];
    state.partnerOpeningBalances = opening;
    const previousTs = Number((state.partnerOpeningBalanceTs || {})[h.id]) || 0;
    state.partnerOpeningBalanceTs = { ...(state.partnerOpeningBalanceTs || {}), [h.id]: Math.max(now, previousTs + 1) };
    applyPartnerOpeningTotals(state);
    return null;
  }
  if (h.kind === "delete") {
    if (!current) return null;
    state[h.entity] = state[h.entity].filter(x => x !== current);
    return trackDeletedIds([current.id], cloudSyncDeleteTypeFor(h.entity));
  }
  if (h.kind === "opening") {
    const next = { ...current };
    LOCK_HOLD_PRODUCT_FIELDS.forEach(f => { if (h.local[f] === undefined) delete next[f]; else next[f] = h.local[f]; });
    state.products = state.products.map(p => p === current ? stamp(next) : p);
    return null;
  }
  const item = stamp(cloudSyncClone(h.local));
  if (newId) {
    item.id = newId;
    delete item._originId; // số mới, nguồn gốc mới: đồng bộ tự cấp lại khi đẩy
    const refs = new Set((h.refIds || []).map(String));
    const relink = v => v && refs.has(String(v.id)) && String(v.escrowRefId) === String(h.id);
    state.vouchers = state.vouchers.map(v => relink(v)
      ? { ...v, escrowRefId: newId, _updatedAt: Math.max(now, (Number(v._updatedAt) || 0) + 1), _sessionId: cloudSyncGetSessionId() } : v).concat(item);
    // Phiếu liên kết cũng đang chờ duyệt: nối lại ngay trong bản chờ.
    state.lockHolds = Object.fromEntries(Object.entries(state.lockHolds).map(([key, x]) =>
      [key, x && x.status === "pending" && relink(x.local) ? { ...x, local: { ...x.local, escrowRefId: newId } } : x]));
  } else {
    state.vouchers = current ? state.vouchers.map(v => v === current ? item : v) : state.vouchers.concat(item);
    cloudSyncClearDeletionMarkerForActiveRow(state, `v_${item.id}`, item.id);
  }
  return null;
}

const cloudSyncDeleteTypeFor = entity => CLOUD_SYNC_ENTITY_DEFS.find(def => def.stateKey === entity).deleteType;

async function claimLockHold(key) {
  if (await cloudSyncClaimLockHold(key)) return true;
  showToast("Máy khác đang quyết định thay đổi này. Nếu nó vẫn còn chờ, hãy thử lại sau 30 phút.", "warning");
  return false;
}

// Trả về true khi quyết định đã ghi và lưu.
async function decideLockHold(key, approve) {
  if (!window.currentUser || window.currentUser.role !== "admin") {
    showToast("Chỉ quản trị viên được duyệt thay đổi thuộc kỳ đã khóa.", "danger");
    return false;
  }
  if (lockHoldBusy) return false;
  const find = () => getPendingLockHolds().find(h => h.key === key);
  if (!find()) return false;
  lockHoldBusy = true;
  try {
    let newId = "";
    if (!(await cloudSyncRefreshForDecision())) {
      showToast("Cần kết nối đám mây để quyết định, tránh hai máy cùng duyệt một thay đổi. Vui lòng thử lại.", "warning");
      return false;
    }
    let hold = find();
    if (!hold) {
      showToast("Thay đổi này đã được quyết định trên máy khác.", "warning");
      return false;
    }
    if (approve) {
      const blocked = lockHoldBlockedReason(hold, lockHoldCurrent(hold));
      if (blocked) {
        showToast(blocked, "danger");
        return false;
      }
      const confirmedBook = lockHoldCurrent(hold);
      if (lockHoldBookMoved(hold, confirmedBook) && !(await showConfirmModal({
        title: "Sổ đã thay đổi",
        message: `${LOCK_HOLD_ENTITIES[hold.entity] || ""} ${hold.id} trên sổ đã khác so với lúc thay đổi này được giữ lại. Duyệt sẽ ghi đè bản đang có trên sổ. Tiếp tục?`,
        confirmText: "Ghi đè",
        cancelText: "Hủy bỏ",
        type: "warning"
      }))) return false;
      if (!(await claimLockHold(key))) return false;
      if (hold.kind === "add" && lockHoldCurrent(hold)) {
        const { prefix, padLength } = cloudSyncSplitVoucherSequenceId(String(hold.id));
        newId = await getCloudSafeVoucherId({ prefix, padLength });
        if (!newId) throw new Error("Không cấp được số chứng từ mới.");
      }
      // Trong lúc chờ, đồng bộ có thể đã đổi sổ hoặc máy khác đã quyết định.
      hold = find();
      if (!hold || !lockHoldIsAdmin()) return false;
      if (lockHoldCurrent(hold) !== confirmedBook && lockHoldBookMoved(hold, lockHoldCurrent(hold))) {
        showToast("Sổ vừa thay đổi, vui lòng xem lại rồi duyệt.", "warning");
        return false;
      }
      if (hold.kind === "add" && !newId && lockHoldCurrent(hold)) {
        showToast(`Số chứng từ ${hold.id} vừa được máy khác dùng, vui lòng bấm Duyệt lại.`, "warning");
        return false;
      }
    } else {
      if (!(await claimLockHold(key))) return false;
      hold = find();
      if (!hold || !lockHoldIsAdmin()) return false;
    }

    const user = window.currentUser;
    const before = {};
    ["vouchers", "products", "partners", "partnerOpeningBalances", "partnerOpeningBalanceTs", "lockHolds"].forEach(k => { before[k] = state[k]; });
    before.initialBalances = state.initialBalances && { ...state.initialBalances };
    before.deletedIds = (state.deletedIds || []).slice();
    before.deletedCloudKeys = (state.deletedCloudKeys || []).slice();
    const deletion = approve ? applyLockHold(hold, newId) : null;
    state.lockHolds = {
      ...state.lockHolds,
      [key]: {
        ...state.lockHolds[key],
        status: approve ? "approved" : "rejected",
        decidedBy: user.name || user.username || "",
        decidedAt: Date.now(),
        ...(newId ? { newId } : {})
      }
    };
    if (typeof recalculateAccounting === "function") recalculateAccounting(false);
    try {
      await saveStateAndSyncVoucher();
    } catch (err) {
      if (deletion) rollbackTrackedDeletedIds(deletion);
      Object.keys(before).forEach(k => { if (before[k] === undefined) delete state[k]; else state[k] = before[k]; });
      if (typeof recalculateAccounting === "function") recalculateAccounting(false);
      throw err;
    }
    const what = `${LOCK_HOLD_KINDS[hold.kind] || ""} ${(LOCK_HOLD_ENTITIES[hold.entity] || "").toLowerCase()} ${hold.id}`;
    if (typeof logUserAction === "function") {
      logUserAction(approve ? "Duyệt thay đổi kỳ khóa" : "Từ chối thay đổi kỳ khóa", `${what} (gửi từ ${hold.by || "máy trạm"})${newId ? `, số mới ${newId}` : ""}`);
    }
    showToast(approve ? `Đã duyệt: ${what}.${newId ? ` Số chứng từ mới: ${newId}.` : ""}` : `Đã từ chối: ${what}. Sổ giữ nguyên.`, "success");
    return true;
  } catch (err) {
    showToast("Chưa ghi được quyết định: " + err.message, "danger");
    return false;
  } finally {
    lockHoldBusy = false;
    renderLockHolds();
    if (typeof refreshUI === "function") refreshUI();
  }
}

// Các mục người dùng đã đổi, để biết đang duyệt gì khi số tiền không đổi.
function lockHoldChangedFields(h) {
  if (h.kind !== "edit" || !h.local || !h.cloud) return "";
  const fields = cloudSyncUserFieldDiff("vouchers", h.local, h.cloud);
  const labels = [...new Set((fields.length ? fields : ["entries"]).map(f => LOCK_HOLD_FIELD_LABELS[f] || "Mục khác"))];
  return `Đổi: ${labels.sort((a, b) => a.localeCompare(b, "vi")).join(", ")}`;
}

function lockHoldAmount(h, side) {
  const v = h[side];
  if (!v) return "—";
  if (h.entity === "vouchers") return formatVND(Number(v.totalAmount ?? v.amount) || 0);
  if (h.entity === "partnerOpeningBalances") return `Nợ ${formatVND(Number(v.debit) || 0)} / Có ${formatVND(Number(v.credit) || 0)}`;
  return `Tồn ${Number(v.initialStock) || 0} × ${formatVND(Number(v.initialCost) || 0)}`;
}

function lockHoldRowHtml(h, canDecide) {
  const esc = escapeHtmlText;
  const doc = h.local || h.cloud || {};
  const dates = [h.cloud && h.cloud.date, h.local && h.local.date].filter(Boolean).map(d => formatDateDisplay(d));
  const name = h.entity === "partnerOpeningBalances"
    ? ((state.partners || []).find(p => p && String(p.id) === String(h.id)) || {}).name
    : h.entity === "vouchers" ? doc.partnerName || doc.description : doc.name || (lockHoldCurrent(h) || {}).name;
  const when = ms => ms ? new Date(Number(ms)).toLocaleString("vi-VN") : "";
  const last = h.status !== "pending"
    ? esc(`${h.status === "approved" ? "Đã duyệt" : "Đã từ chối"}${h.newId ? ` (số mới ${h.newId})` : ""} — ${h.decidedBy || ""}, ${when(h.decidedAt)}`)
    : canDecide
      ? `<button type="button" class="btn btn-primary btn-sm" data-key="${esc(h.key)}" onclick="decideLockHold(this.dataset.key, true)">Duyệt</button>
         <button type="button" class="btn btn-secondary btn-sm" data-key="${esc(h.key)}" onclick="decideLockHold(this.dataset.key, false)">Từ chối</button>`
      : "Chờ quản trị viên";
  return `<tr>
      <td>${esc(LOCK_HOLD_KINDS[h.kind] || h.kind)} ${esc((LOCK_HOLD_ENTITIES[h.entity] || "").toLowerCase())}</td>
      <td><strong>${esc(h.id)}</strong><br>${esc([...new Set(dates)].join(" → "))}</td>
      <td>${esc(name || "")}</td>
      <td class="font-numeric">${esc(lockHoldAmount(h, "cloud"))} → ${esc(lockHoldAmount(h, "local"))}<br>${esc(lockHoldChangedFields(h))}</td>
      <td>${esc(h.by || "Không rõ")}<br>${esc(when(h.at))}</td>
      <td style="white-space: nowrap;">${last}</td>
    </tr>`;
}

// Phần "Thay đổi chờ duyệt" trong thẻ khóa sổ; "" khi chưa từng có bản ghi nào.
function lockHoldsHtml() {
  const all = lockHoldEntries();
  if (!all.length) return "";
  const pending = getPendingLockHolds();
  const decided = all.filter(h => h.status !== "pending").sort((a, b) => (Number(b.decidedAt) || 0) - (Number(a.decidedAt) || 0));
  const canDecide = lockHoldIsAdmin();
  const table = rows => `<div style="overflow-x: auto;"><table class="data-table" style="width: 100%; font-size: 13px;">
      <thead><tr><th>Thay đổi</th><th>Số / ngày</th><th>Đối tượng</th><th>Trên sổ → đề nghị</th><th>Người gửi</th><th></th></tr></thead>
      <tbody>${rows.slice(0, LOCK_HOLD_MAX_ROWS).map(h => lockHoldRowHtml(h, canDecide)).join("")}</tbody></table></div>
      ${rows.length > LOCK_HOLD_MAX_ROWS ? `<p class="header-subtitle">Đang hiện ${LOCK_HOLD_MAX_ROWS}/${rows.length} dòng.</p>` : ""}`;
  return `<div id="lock-holds-section">
    <hr style="border: none; border-top: 1px solid var(--border-color); margin: 16px 0 12px;">
    <span class="card-title">Thay đổi chờ duyệt (${pending.length})</span>
    <p class="header-subtitle" style="margin: 4px 0 8px;">Các thay đổi thuộc kỳ đã khóa, làm trên máy chưa nhận được khóa sổ. Chúng chưa vào sổ cho đến khi được duyệt.</p>
    ${pending.length ? table(pending) : '<p style="font-size: 13px;">Không còn thay đổi nào chờ duyệt.</p>'}
    ${decided.length ? `<details style="margin-top: 8px;"><summary>Đã quyết định (${decided.length})</summary>${table(decided)}</details>` : ""}
  </div>`;
}

// Vẽ riêng phần chờ duyệt: đồng bộ chạy nền không được xóa ngày khóa đang nhập dở trong cùng thẻ.
function renderLockHolds() {
  const host = document.getElementById("lock-holds-host");
  if (host) host.innerHTML = lockHoldsHtml();
}

// Một dòng cho hàng đợi việc trên Tổng quan, null khi không có gì cần người này duyệt.
function lockHoldQueueItem() {
  const count = lockHoldIsAdmin() ? getPendingLockHolds().length : 0;
  return count ? {
    key: "lock-holds", severity: "warning", title: "Thay đổi thuộc kỳ đã khóa chờ duyệt",
    detail: `${count} thay đổi chưa vào sổ`, action: "lock-holds"
  } : null;
}

window.decideLockHold = decideLockHold;
window.lockHoldsHtml = lockHoldsHtml;
window.renderLockHolds = renderLockHolds;
window.lockHoldQueueItem = lockHoldQueueItem;
window.getPendingLockHolds = getPendingLockHolds;
