
// Đảm bảo dữ liệu được lưu ngay lập tức trước khi tắt hoặc tải lại ứng dụng
window.addEventListener("beforeunload", () => {
  executeSaveState(true);
});

// Tên người ký trên báo cáo (khóa trên state, cạnh companyName/taxCode/address).
const COMPANY_SIGNER_FIELDS = [
  ["preparerName", "setting-preparer-name"],
  ["chiefAccountantName", "setting-chief-accountant-name"],
  ["directorName", "setting-director-name"]
];

// Cập nhật các thông tin công ty lên giao diện
function updateCompanyUI() {
  const headerCompany = document.getElementById("header-company-name");
  headerCompany.innerText = state.companyName || "Công Ty Cổ Phần SX Và ĐT Phát Triển Rạng Đông";
  headerCompany.title = headerCompany.innerText; // tên dài bị cắt trên thanh tiêu đề: xem đủ khi rê chuột
  document.getElementById("setting-company-name").value = state.companyName || "";
  document.getElementById("setting-tax-code").value = state.taxCode || "";
  document.getElementById("setting-address").value = state.address || "";
  COMPANY_SIGNER_FIELDS.forEach(([key, id]) => {
    const input = document.getElementById(id);
    if (input) input.value = state[key] || "";
  });
  const allowNegative = document.getElementById("setting-allow-negative-stock");
  if (allowNegative) allowNegative.checked = state.allowNegativeStock === true;
  renderTaxLockSettings();

  const sidebarLabel = document.getElementById("sidebar-standard-label");
  const tt99 = isTT99Family(state.accountingStandard);
  if (sidebarLabel) sidebarLabel.innerText = tt99 ? "TT 99" : "TT 133";

  // Toggle active button Thông tư
  if (tt99) {
    document.getElementById("btn-standard-200").classList.add("active");
    document.getElementById("btn-standard-133").classList.remove("active");
  } else {
    document.getElementById("btn-standard-200").classList.remove("active");
    document.getElementById("btn-standard-133").classList.add("active");
  }
}

// Lưu thiết lập doanh nghiệp
function saveCompanySettings() {
  if (window.assertCanWriteRole?.() === false) return;
  state.companyName = document.getElementById("setting-company-name").value.trim() || "Công Ty Cổ Phần SX Và ĐT Phát Triển Rạng Đông";
  state.taxCode = document.getElementById("setting-tax-code").value.trim();
  state.address = document.getElementById("setting-address").value.trim() || "255 Trương Công Định, Phường Vũng Tàu, Thành Phố Hồ Chí Minh";
  COMPANY_SIGNER_FIELDS.forEach(([key, id]) => {
    const input = document.getElementById(id);
    if (input) state[key] = input.value.trim();
  });
  const allowNegative = document.getElementById("setting-allow-negative-stock");
  if (allowNegative) state.allowNegativeStock = allowNegative.checked;
  saveState();
  updateCompanyUI();
  showToast("Lưu thông tin doanh nghiệp thành công!", "success");
}

// Thẻ "Thuế GTGT và khóa sổ" dựng bằng JS ngay sau thẻ Chế độ kế toán. Lưu ở state.taxSettings.{vatMethod, defaultVatRate}
// và state.lockedThrough (+ lockedThroughInfo: ai, lúc nào) — đồng bộ như metadata công ty.
const VAT_METHOD_OPTIONS = [["khau_tru", "Khấu trừ"], ["truc_tiep", "Trực tiếp trên doanh thu"], ["khong_chiu", "Không chịu thuế GTGT"]];
const DEFAULT_VAT_RATE_OPTIONS = [["", "Tự động (8% trong thời gian giảm thuế, sau đó 10%)"], ["10", "10%"], ["8", "8%"], ["5", "5%"], ["0", "0% (hàng xuất khẩu)"], ["KCT", "KCT"], ["KKKNT", "KKKNT"]];

function renderTaxLockSettings() {
  const anchor = document.getElementById("btn-standard-200")?.closest?.(".chart-card");
  if (!anchor) return;
  let card = document.getElementById("settings-tax-lock-card");
  if (!card) {
    card = document.createElement("div");
    card.id = "settings-tax-lock-card";
    card.className = "chart-card";
    card.style.minHeight = "auto";
    anchor.insertAdjacentElement("afterend", card);
  }
  const s = state.taxSettings || {};
  const esc = escapeHtmlText;
  const options = (list, selected) => list.map(([value, label]) => `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(label)}</option>`).join("");
  const info = state.lockedThroughInfo || {};
  const who = info.by ? ` — ${esc(info.by)}${info.at ? `, ${esc(new Date(info.at).toLocaleString("vi-VN"))}` : ""}` : "";
  card.innerHTML = `
    <span class="card-title">Thuế GTGT và khóa sổ</span>
    <div class="form-grid">
      <div class="form-group">
        <label class="form-label" for="setting-vat-method">Phương pháp tính thuế GTGT</label>
        <select id="setting-vat-method" class="form-control">${options(s.vatMethod ? VAT_METHOD_OPTIONS : [["", "— Chưa chọn —"], ...VAT_METHOD_OPTIONS], s.vatMethod || "")}</select>
      </div>
      <div class="form-group">
        <label class="form-label" for="setting-default-vat-rate">Thuế suất mặc định cho dòng hàng mới</label>
        <select id="setting-default-vat-rate" class="form-control">${options(DEFAULT_VAT_RATE_OPTIONS, String(s.defaultVatRate ?? ""))}</select>
      </div>
    </div>
    ${s.vatMethod ? "" : `<p class="header-subtitle" style="color: var(--color-warning); margin: 4px 0;">Doanh nghiệp cần chọn phương pháp tính thuế GTGT. Khi chưa chọn, dòng hàng mới mặc định 0% như dữ liệu cũ.</p>`}
    <button class="btn btn-secondary" onclick="saveVatSettings()" style="margin-top: 8px; align-self: flex-start;">Lưu thiết lập thuế</button>
    <hr style="border: none; border-top: 1px solid var(--border-color); margin: 16px 0 12px;">
    <p class="header-subtitle" style="margin-bottom: 8px;">Khóa sổ (Luật Kế toán Điều 26, TT99 Điều 13): chứng từ đến hết ngày khóa không được thêm, sửa, xóa. Chỉ quản trị viên được đổi.</p>
    <div class="form-group">
      <label class="form-label" for="setting-locked-through">Khóa sổ đến hết ngày</label>
      <input type="date" id="setting-locked-through" class="form-control" value="${esc(state.lockedThrough || "")}">
    </div>
    <p id="setting-lock-status" style="font-size: 13px; margin: 8px 0;">${state.lockedThrough ? `Đã khóa sổ đến ngày <strong>${esc(formatDateDisplay(state.lockedThrough))}</strong>${who}` : `Chưa khóa sổ${who}`}</p>
    <div style="display: flex; gap: 10px;">
      <button class="btn btn-primary" onclick="savePeriodLock(false)">Khóa sổ</button>
      <button class="btn btn-secondary" onclick="savePeriodLock(true)"${state.lockedThrough ? "" : " disabled"}>Mở khóa</button>
    </div>
    <div id="lock-holds-host"></div>`;
  if (typeof renderLockHolds === "function") renderLockHolds();
}

function saveVatSettings() {
  if (!window.currentUser || window.currentUser.role !== "admin") {
    showToast("Chỉ quản trị viên được đổi thiết lập thuế GTGT.", "danger");
    return;
  }
  const vatMethod = document.getElementById("setting-vat-method").value;
  const defaultVatRate = document.getElementById("setting-default-vat-rate").value;
  state.taxSettings = { ...(state.taxSettings || {}), vatMethod, defaultVatRate };
  saveState();
  renderTaxLockSettings();
  showToast("Đã lưu thiết lập thuế GTGT. Áp dụng cho chứng từ lập mới; chứng từ đã lưu giữ nguyên.", "success");
}

async function savePeriodLock(unlock) {
  const user = window.currentUser;
  if (!user || user.role !== "admin") {
    showToast("Chỉ quản trị viên được khóa hoặc mở khóa sổ.", "danger");
    return;
  }
  const date = unlock ? "" : document.getElementById("setting-locked-through").value;
  if (!unlock && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    showToast("Vui lòng chọn ngày khóa sổ.", "danger");
    return;
  }
  if (!unlock && date > getLocalDateString()) {
    showToast("Không khóa sổ đến ngày trong tương lai.", "danger");
    return;
  }
  const ok = await showConfirmModal({
    title: unlock ? "Mở khóa sổ" : "Khóa sổ kế toán",
    message: unlock
      ? `Mở khóa sổ (đang khóa đến ngày ${formatDateDisplay(state.lockedThrough)})? Chứng từ các kỳ đã khóa sẽ sửa được.`
      : `Khóa sổ đến hết ngày ${formatDateDisplay(date)}? Mọi máy trạm sẽ không thêm, sửa, xóa được chứng từ đến ngày này.`,
    confirmText: unlock ? "Mở khóa" : "Khóa sổ",
    cancelText: "Hủy bỏ",
    type: "warning"
  });
  if (!ok) return;
  state.lockedThrough = date;
  state.lockedThroughInfo = { by: user.name || user.username || "", at: new Date(Math.max(Date.now(), (Date.parse((state.lockedThroughInfo || {}).at) || 0) + 1)).toISOString() }; // luôn mới hơn lần trước, kể cả khi đồng hồ máy chậm
  if (typeof logUserAction === "function") logUserAction(unlock ? "Mở khóa sổ" : "Khóa sổ", unlock ? "Mở khóa sổ kế toán" : `Khóa sổ đến ngày ${formatDateDisplay(date)}`);
  saveState();
  renderTaxLockSettings();
  if (typeof invalidateHorizon === "function") invalidateHorizon();
  // Thẻ khóa sổ và hàng đợi việc trên Tổng quan đọc cùng trạng thái: vẽ lại ngay.
  if (typeof renderDashboard === "function") renderDashboard();
  showToast(unlock ? "Đã mở khóa sổ." : `Đã khóa sổ đến ngày ${formatDateDisplay(date)}.`, "success");
}

// Thay đổi chế độ kế toán (TT99 — thay TT200 — / TT133)
async function setAccountingStandard(standard) {
  if (isTT99Family(standard) === isTT99Family(state.accountingStandard)) return;
  if (!window.currentUser || window.currentUser.role !== "admin") {
    showToast("Chỉ quản trị viên được đổi chế độ kế toán.", "danger");
    return;
  }
  const label = isTT99Family(standard) ? "Thông tư 99/2025/TT-BTC" : "Thông tư 133/2016/TT-BTC";
  // Phiếu kế toán nhập tay không tự đổi TK (trừ phiếu tạm tính TNDN) — báo trước số phiếu sẽ có TK ngoài danh mục mới.
  const invalidJournals = state.vouchers.filter(v => v && v.type === "general_journal" && !v.citProvision && (v.entries || [])
    .some(e => e && [e.debit, e.credit].some(code => !isValidAccount(code, standard)))).length;
  if (invalidJournals && !(await showConfirmModal({
    title: "Phiếu kế toán ngoài danh mục",
    message: `Có ${invalidJournals} phiếu kế toán dùng tài khoản không có trong danh mục ${label}. Các phiếu này vẫn ghi sổ nhưng cần sửa tay. Tiếp tục?`,
    confirmText: "Tiếp tục",
    cancelText: "Hủy bỏ",
    type: "warning"
  }))) return;
  const ok = await showConfirmModal({
    title: "Xác nhận đổi chế độ kế toán",
    message: `Chuyển sang chế độ kế toán theo ${label}? Thay đổi này áp dụng cho mọi trạm làm việc và hệ thống sẽ tính toán lại (ghi sổ lại) toàn bộ sổ sách kế toán.`,
    confirmText: "Đổi chế độ",
    cancelText: "Hủy bỏ",
    type: "warning"
  });
  if (!ok) return;
  // Lưu "TT200" cho nhóm TT99: trạm chạy bản cũ (so sánh === "TT200") và dữ liệu cloud vẫn hiểu đúng.
  state.accountingStandard = isTT99Family(standard) ? "TT200" : "TT133";
  saveState();
  updateCompanyUI();
  recalculateAccounting();
  showToast(`Đã chuyển sang chế độ kế toán theo ${label}`, "info");
}

// 14. SAO LƯU SAO CHÉP CƠ SỞ DỮ LIỆU (DATABASE BACKUP & RESTORE)

// File JSON chứa toàn bộ sổ sách và nhật ký hoạt động: chỉ quản trị viên được xuất / nhập.
function isAdminForDataFile() {
  if (window.currentUser && window.currentUser.role === "admin") return true;
  showToast("Chỉ quản trị viên được xuất hoặc nhập dữ liệu JSON.", "danger");
  return false;
}

// Xuất file dữ liệu kế toán JSON
function exportData() {
  if (!isAdminForDataFile()) return;
  if (typeof logUserAction === "function") logUserAction("Xuất dữ liệu", "Xuất toàn bộ dữ liệu ra file JSON");
  // Tài khoản và hash mật khẩu ở lại máy này, không ra file.
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify({ ...state, users: undefined, accountVault: undefined }, null, 2));
  const downloadAnchor = document.createElement("a");
  downloadAnchor.setAttribute("href", dataStr);
  downloadAnchor.setAttribute("download", `RD_Accounting_Backup_${getLocalDateString()}.json`);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
  showToast("Xuất dữ liệu lưu trữ thành công!", "success");
}

// Sao lưu thủ công ngay lập tức vào thư mục backup/ (chỉ hoạt động trong Electron)
async function manualBackupNow() {
  if (window.electronAPI && window.electronAPI.saveBackupOnExit) {
    try {
      const jsonData = JSON.stringify(state);
      const result = await window.electronAPI.saveBackupOnExit(jsonData);
      if (result && result.ok) {
        const fileName = result.path ? result.path.split(/[/\\]/).pop() : "";
        showToast(`Đã sao lưu thành công${fileName ? ": " + fileName : ""}`, "success");
      } else {
        showToast("Sao lưu thất bại: " + (result && result.error ? result.error : "Lỗi không rõ"), "danger");
      }
    } catch (err) {
      showToast("Lỗi khi sao lưu: " + err.message, "danger");
    }
  } else {
    // Fallback: tải file qua trình duyệt nếu không chạy trong Electron
    exportData();
  }
}

// Mở thư mục backup trong File Explorer (chỉ hoạt động trong Electron)
async function openBackupFolder() {
  if (window.electronAPI && typeof window.electronAPI.openBackupFolder === "function") {
    try {
      const result = await window.electronAPI.openBackupFolder();
      if (!result || !result.ok) {
        throw new Error(result && result.error ? result.error : "Không thể mở thư mục backup.");
      }
    } catch (err) {
      showToast("Không thể mở thư mục backup: " + err.message, "danger");
    }
  } else {
    showToast("Tính năng này chỉ khả dụng trong ứng dụng Desktop.", "info");
  }
}

// Nhập dữ liệu kế toán từ file JSON ngoài
function importData(event) {
  if (!isAdminForDataFile()) return;
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    try {
      const imported = JSON.parse(e.target.result);
      // Kiểm tra sơ bộ tính toàn vẹn
      if (imported.companyName && imported.products && imported.vouchers) {
        imported.accountVault = state.accountVault;
        imported.users = state.users; // giữ tài khoản của máy này: file không được thêm hoặc đổi quyền người dùng
        state = imported;
        if (typeof logUserAction === "function") logUserAction("Nhập dữ liệu", `Khôi phục toàn bộ dữ liệu từ file JSON${file.name ? ` ${file.name}` : ""}`);
        saveState();
        updateCompanyUI();
        recalculateAccounting();
        showToast("Khôi phục cơ sở dữ liệu kế toán thành công!", "success");
      } else {
        showToast("Cấu trúc file JSON không tương thích!", "danger");
      }
    } catch (err) {
      showToast("Lỗi đọc file JSON. Hãy thử lại!", "danger");
    }
  };
  reader.readAsText(file);
}


let lastSyncedCloudTs = 0; // Timestamp cloud đã đồng bộ thành công lần cuối (tách biệt khỏi state._lastModified)
let foundOldChunkIds = [];
let migrationPending = false;
const clientSessionId = "client_" + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
let cloudSyncSettings = {
  enabled: true,
  supabaseUrl: "",
  supabaseAnonKey: "",
  workspaceSecret: ""
};

const CLOUD_SYNC_SETTINGS_KEY = "rd_accounting_cloud_settings";
let cloudConfigSaveInProgress = false;

// Key và mã bảo mật nằm trong "sealed", mã hóa theo tài khoản Windows (safeStorage). Nơi không có cầu nối
// mã hóa (trình duyệt, bản Tauri) vẫn lưu đọc được như trước.
async function persistCloudSettings() {
  const { supabaseAnonKey, workspaceSecret, ...open } = cloudSyncSettings;
  let stored = cloudSyncSettings;
  if (window.electronAPI && typeof window.electronAPI.protectText === "function") {
    const result = await window.electronAPI.protectText(JSON.stringify({ supabaseAnonKey, workspaceSecret }));
    if (result && result.ok) stored = { ...open, sealed: result.data };
    else console.warn("Không mã hóa được khóa cloud trên máy này; lưu như trước.", result && result.error);
  }
  localStorage.setItem(CLOUD_SYNC_SETTINGS_KEY, JSON.stringify(stored));
}

async function unsealCloudSettings(sealed) {
  const api = window.electronAPI;
  const result = api && typeof api.unprotectText === "function" ? await api.unprotectText(sealed) : null;
  if (result && result.ok) return JSON.parse(result.data);
  showToast("Máy này không mở được khóa cloud đã lưu. Hãy dán lại mã kết nối trong phần Đồng bộ đám mây.", "danger");
  return { supabaseAnonKey: "", workspaceSecret: "" };
}

// Mã kết nối: URL, key và mã bảo mật trong một chuỗi, để mỗi máy chỉ dán một lần.
const CLOUD_CONNECT_PREFIX = "RDKN1.";

function buildCloudConnectCode(settings) {
  const bytes = new TextEncoder().encode(JSON.stringify([settings.supabaseUrl, settings.supabaseAnonKey, settings.workspaceSecret || ""]));
  return CLOUD_CONNECT_PREFIX + btoa(String.fromCharCode(...bytes));
}

function parseCloudConnectCode(code) {
  const text = String(code).trim();
  if (!text.startsWith(CLOUD_CONNECT_PREFIX)) return null;
  try {
    const bytes = Uint8Array.from(atob(text.slice(CLOUD_CONNECT_PREFIX.length)), c => c.charCodeAt(0));
    const [supabaseUrl, supabaseAnonKey, workspaceSecret] = JSON.parse(new TextDecoder().decode(bytes));
    return supabaseUrl && supabaseAnonKey ? { supabaseUrl, supabaseAnonKey, workspaceSecret: workspaceSecret || "" } : null;
  } catch (err) {
    return null;
  }
}

function isAdminForCloudConfig() {
  if (window.currentUser && window.currentUser.role === "admin") return true;
  showToast("Chỉ quản trị viên được đổi hoặc chép cấu hình đám mây.", "danger");
  return false;
}

async function copyCloudConnectCode() {
  if (!isAdminForCloudConfig()) return;
  if (!cloudSyncSettings.supabaseUrl || !cloudSyncSettings.supabaseAnonKey) {
    showToast("Máy này chưa có cấu hình đám mây để chép.", "warning");
    return;
  }
  await navigator.clipboard.writeText(buildCloudConnectCode(cloudSyncSettings));
  showToast("Đã chép mã kết nối. Mã này mở được toàn bộ dữ liệu: chỉ dán vào phần mềm trên máy của công ty.", "success");
}

// 32 ký tự từ bảng 32 chữ, tức 160 bit ngẫu nhiên; bỏ các chữ dễ đọc nhầm.
function generateWorkspaceSecret() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789_";
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => alphabet[byte % 32]).join("");
  document.getElementById("setting-cloud-workspace-secret").value = secret;
  showToast("Đã tạo mã bảo mật mới. Bấm Lưu & kết nối để dùng trên máy này.", "info");
}

async function removeWorkspaceSecret() {
  if (!isAdminForCloudConfig()) return;
  const ok = await showConfirmModal({
    title: "Xóa mã bảo mật khỏi máy này",
    message: "Máy này sẽ không nhận mật khẩu dùng chung nữa, và bị chặn nếu máy chủ đã bật mã bảo mật. Tiếp tục?",
    confirmText: "Xóa mã", cancelText: "Giữ lại", type: "danger"
  });
  if (!ok) return;
  cloudSyncSettings = { ...cloudSyncSettings, workspaceSecret: "" };
  await persistCloudSettings();
  fillCloudConfigForm();
}

async function copyWorkspaceSecretSql() {
  if (!isAdminForCloudConfig()) return;
  const secret = String(cloudSyncSettings.workspaceSecret || "").trim();
  if (!secret) {
    showToast("Hãy lưu mã bảo mật trên máy này trước.", "warning");
    return;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  const hash = [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
  await navigator.clipboard.writeText(
    `insert into public.rd_workspace_secrets(workspace_id, secret_hash)\nvalues ('${cloudWorkspaceId}', '${hash}')\n` +
    "on conflict (workspace_id) do update set secret_hash = excluded.secret_hash;");
  showToast("Đã chép câu SQL. Chỉ chạy trên Supabase sau khi mọi máy đã có mã bảo mật.", "success");
}

function getCloudConfigElements() {
  return {
    form: document.getElementById("form-cloud-sync"),
    enabledInput: document.getElementById("setting-cloud-enabled"),
    inputsGroup: document.getElementById("cloud-sync-inputs-group"),
    urlInput: document.getElementById("setting-cloud-supabase-url"),
    keyInput: document.getElementById("setting-cloud-supabase-key"),
    secretInput: document.getElementById("setting-cloud-workspace-secret"),
    codeInput: document.getElementById("setting-cloud-connect-code"),
    submitButton: document.getElementById("btn-save-cloud-config")
  };
}

function isCloudConfigSaveInProgress() {
  return cloudConfigSaveInProgress;
}

function setCloudConfigBusy(isBusy) {
  cloudConfigSaveInProgress = !!isBusy;
  const elements = getCloudConfigElements();

  if (elements.form) elements.form.setAttribute("aria-busy", isBusy ? "true" : "false");
  if (elements.submitButton) {
    if (!elements.submitButton.dataset.idleLabel) {
      elements.submitButton.dataset.idleLabel = elements.submitButton.textContent.trim();
    }
    elements.submitButton.disabled = !!isBusy;
    elements.submitButton.textContent = isBusy
      ? "Đang lưu & kết nối..."
      : elements.submitButton.dataset.idleLabel;
  }
  if (elements.enabledInput) elements.enabledInput.disabled = !!isBusy;

  ["btn-manual-cloud-sync", "btn-force-pull", "btn-force-push", "btn-cloud-sync-now"].forEach(id => {
    const button = document.getElementById(id);
    if (button) button.disabled = !!isBusy;
  });

  toggleCloudSyncInputs();
  if (!isBusy && typeof window.refreshCloudSyncControls === "function") {
    window.refreshCloudSyncControls();
  }
}

async function loadCloudSettings() {
  try {
    const saved = localStorage.getItem(CLOUD_SYNC_SETTINGS_KEY);
    if (saved) {
      let parsed = null;
      try {
        parsed = JSON.parse(saved);
      } catch (parseError) {
        console.warn("Cấu hình cloud đã lưu không hợp lệ; khôi phục cấu hình mặc định.", parseError);
      }

      // A disabled configuration may intentionally have blank credentials. Treat
      // it as valid so turning cloud sync off survives an application restart.
      const isSupportedConfig = parsed && typeof parsed === "object" && (
        parsed.enabled === false || typeof parsed.supabaseUrl === "string"
      );
      if (isSupportedConfig) {
        const { sealed, ...open } = parsed;
        cloudSyncSettings = {
          ...cloudSyncSettings,
          ...open,
          ...(sealed ? await unsealCloudSettings(sealed) : {}),
          enabled: parsed.enabled !== false
        };
        if (!sealed) await persistCloudSettings(); // bản cũ lưu đọc được: mã hóa ngay
      } else {
        // Cấu hình cũ (Firebase) hoặc không hợp lệ: chờ quản trị viên nhập mã kết nối.
        cloudSyncSettings.enabled = true;
      }
    }
    fillCloudConfigForm();
  } catch (e) {
    console.error("Lỗi đọc cấu hình cloud:", e);
  }
}

// Không điền lại key và mã bảo mật vào ô: để trống khi lưu nghĩa là giữ nguyên.
function fillCloudConfigForm() {
  const elements = getCloudConfigElements();
  if (elements.enabledInput) elements.enabledInput.checked = cloudSyncSettings.enabled !== false;
  if (elements.urlInput) elements.urlInput.value = cloudSyncSettings.supabaseUrl || "";
  [[elements.keyInput, cloudSyncSettings.supabaseAnonKey], [elements.secretInput, cloudSyncSettings.workspaceSecret]].forEach(([input, saved]) => {
    if (!input) return;
    input.value = "";
    input.placeholder = saved ? "Đã lưu. Để trống nếu không đổi." : "Chưa có";
  });
  if (elements.codeInput) elements.codeInput.value = "";
  toggleCloudSyncInputs();
}

function toggleCloudSyncInputs() {
  const elements = getCloudConfigElements();
  if (!elements.enabledInput || !elements.inputsGroup) return;

  const enabled = !!elements.enabledInput.checked;
  const actionBusy = typeof window.isCloudSyncActionBusy === "function" && window.isCloudSyncActionBusy();
  const inputsDisabled = !enabled || cloudConfigSaveInProgress || actionBusy;

  elements.inputsGroup.hidden = !enabled;
  elements.inputsGroup.style.display = enabled ? "flex" : "none";
  elements.enabledInput.setAttribute("aria-expanded", enabled ? "true" : "false");
  if (elements.urlInput) elements.urlInput.disabled = inputsDisabled;
  if (elements.keyInput) elements.keyInput.disabled = inputsDisabled;
  if (elements.secretInput) elements.secretInput.disabled = inputsDisabled;
  if (elements.codeInput) elements.codeInput.disabled = inputsDisabled;
}

function isSupportedSupabaseUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch (err) {
    return false;
  }
}

async function saveCloudConfig(e) {
  if (e && typeof e.preventDefault === "function") e.preventDefault();
  if (!isAdminForCloudConfig()) return false;
  if (cloudConfigSaveInProgress) return false;
  if (typeof window.isCloudSyncActionBusy === "function" && window.isCloudSyncActionBusy()) {
    showToast("Vui lòng chờ thao tác đồng bộ hiện tại hoàn tất.", "warning");
    return false;
  }

  const elements = getCloudConfigElements();
  if (!elements.enabledInput || !elements.urlInput || !elements.keyInput) {
    showToast("Không tìm thấy biểu mẫu cấu hình đám mây.", "danger");
    return false;
  }

  const enabled = elements.enabledInput.checked;
  const code = elements.codeInput ? elements.codeInput.value.trim() : "";
  const fromCode = code ? parseCloudConnectCode(code) : {};
  if (!fromCode) {
    showToast("Mã kết nối không đúng hoặc bị thiếu. Hãy chép lại từ máy quản trị.", "danger");
    return false;
  }
  const supabaseUrl = (fromCode.supabaseUrl || elements.urlInput.value).trim().replace(/\/+$/, "");
  const supabaseAnonKey = fromCode.supabaseAnonKey || elements.keyInput.value.trim() || cloudSyncSettings.supabaseAnonKey;
  const workspaceSecret = fromCode.workspaceSecret || (elements.secretInput && elements.secretInput.value.trim()) || cloudSyncSettings.workspaceSecret || "";

  if (enabled && (!supabaseUrl || !supabaseAnonKey)) {
    showToast("Vui lòng điền Supabase URL và Anon Key!", "danger");
    return false;
  }
  if (enabled && !isSupportedSupabaseUrl(supabaseUrl)) {
    showToast("Supabase URL không hợp lệ. URL phải bắt đầu bằng http:// hoặc https://.", "danger");
    elements.urlInput.focus();
    return false;
  }

  setCloudConfigBusy(true);
  try {
    const secretChanged = workspaceSecret !== (cloudSyncSettings.workspaceSecret || "");
    cloudSyncSettings = {
      enabled,
      supabaseUrl,
      supabaseAnonKey,
      workspaceSecret
    };
    await persistCloudSettings();
    fillCloudConfigForm();
    if (secretChanged && typeof onWorkspaceSecretChanged === "function") await onWorkspaceSecretChanged();

    if (!enabled) {
      if (typeof window.disconnectCloudSync === "function") {
        await window.disconnectCloudSync();
      } else {
        cloudSyncActive = false;
        updateCloudSyncBadge(false, "Mây: Tắt", "#64748b");
      }
      showToast("Đã tắt đồng bộ trực tuyến đám mây.", "info");
      return true;
    }

    const connected = typeof window.initCloudSync === "function"
      ? await window.initCloudSync()
      : false;
    if (connected) {
      showToast("Đã lưu cấu hình và kết nối đám mây thành công!", "success");
      return true;
    }

    showToast("Đã lưu cấu hình nhưng chưa thể kết nối. Hãy kiểm tra URL, Anon Key và Internet.", "danger");
    return false;
  } catch (err) {
    if (typeof addErrorLog === "function") {
      addErrorLog("saveCloudConfig", err.message, err);
    }
    showToast("Không thể lưu cấu hình đám mây: " + err.message, "danger");
    return false;
  } finally {
    setCloudConfigBusy(false);
  }
}

// Máy mới dán mã kết nối ở màn hình đăng nhập (js/modules/auth.js quyết định lúc nào được dán). Trả về lỗi, hoặc
// "" nếu đã lưu. Đồng bộ chạy nền như lúc mở app; nơi gọi tự hỏi máy chủ để biết đã nối được chưa.
async function connectCloudFromLogin(code) {
  const fromCode = parseCloudConnectCode(code);
  const supabaseUrl = fromCode ? String(fromCode.supabaseUrl).trim().replace(/\/+$/, "") : "";
  if (!isSupportedSupabaseUrl(supabaseUrl)) return "Mã kết nối không đúng hoặc bị thiếu. Hãy chép lại từ máy quản trị.";
  cloudSyncSettings = { enabled: true, ...fromCode, supabaseUrl };
  try {
    await persistCloudSettings();
  } catch (err) {
    return "Không lưu được mã kết nối trên máy này: " + err.message;
  }
  fillCloudConfigForm();
  if (typeof onWorkspaceSecretChanged === "function") await onWorkspaceSecretChanged();
  // Chờ lần kết nối bằng mã cũ (nếu còn) kết thúc, nếu không initCloudSync chỉ trả về chính lần đó.
  window.cloudStartupPromise = Promise.resolve(window.cloudStartupPromise)
    .then(() => window.initCloudSync())
    .catch(err => {
      console.error("[CloudSync] Kết nối từ màn hình đăng nhập thất bại:", err);
      return false;
    });
  return "";
}

function openCloudSyncModal() {
  const modal = document.getElementById("modal-cloud-sync");
  if (!modal) {
    showToast("Không tìm thấy cửa sổ quản lý đồng bộ.", "danger");
    return false;
  }
  if (modal.style.display !== "flex" && modal.style.display !== "block") {
    fillCloudConfigForm();
  }
  openModal("modal-cloud-sync");
  return true;
}

function closeCloudSyncModal() {
  closeModal("modal-cloud-sync");
}

window.loadCloudSettings = loadCloudSettings;
window.saveCloudConfig = saveCloudConfig;
window.toggleCloudSyncInputs = toggleCloudSyncInputs;
window.openCloudSyncModal = openCloudSyncModal;
window.closeCloudSyncModal = closeCloudSyncModal;
window.isCloudConfigSaveInProgress = isCloudConfigSaveInProgress;
