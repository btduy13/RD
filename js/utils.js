// Ghi đè hộp thoại confirm bằng hộp thoại native an toàn của Electron để tránh lỗi treo UI/brick
if (window.electronAPI && typeof window.electronAPI.confirm === 'function') {
  window.confirm = (message) => {
    return window.electronAPI.confirm(message);
  };
}

// Sau khi xuất Excel: lưu vào Downloads và mở file ngay (mọi chỗ gọi XLSX.writeFile).
if (typeof XLSX !== "undefined" && XLSX && typeof XLSX.writeFile === "function") {
  const originalExcelWriteFile = XLSX.writeFile.bind(XLSX);
  XLSX.writeFile = function writeExcelAndOpen(wb, filename, opts) {
    try {
      if (window.electronAPI && typeof window.electronAPI.saveExcelAndOpen === "function") {
        const name = String(filename || "export.xlsx");
        const lower = name.toLowerCase();
        const bookType = lower.endsWith(".xls") ? "xls"
          : lower.endsWith(".csv") ? "csv"
          : lower.endsWith(".ods") ? "ods"
          : "xlsx";
        const base64 = XLSX.write(wb, { bookType, type: "base64" });
        Promise.resolve(window.electronAPI.saveExcelAndOpen(name, base64))
          .then((res) => {
            if (res && res.ok) {
              if (res.openError) showToast(`Đã lưu ${res.filePath} nhưng không mở được: ${res.openError}`, "warning");
              else if (res.renamed) showToast(`File cũ đang mở trong Excel nên bản mới được lưu thành: ${res.fileName}`, "warning");
              return;
            }
            showToast(`Chưa lưu được file Excel: ${(res && res.error) || "không rõ lỗi"}. Hãy chọn nơi lưu khác.`, "danger");
            console.warn("[Excel] Không mở được file đã xuất, fallback download:", res && res.error);
            originalExcelWriteFile(wb, filename, opts);
          })
          .catch((err) => {
            showToast(`Chưa lưu được file Excel: ${(err && err.message) || err}. Hãy chọn nơi lưu khác.`, "danger");
            console.warn("[Excel] Lỗi saveExcelAndOpen, fallback download:", err);
            originalExcelWriteFile(wb, filename, opts);
          });
        return;
      }
    } catch (err) {
      console.warn("[Excel] Không ghi/mở được qua Electron, fallback download:", err);
    }
    return originalExcelWriteFile(wb, filename, opts);
  };
}

// Hộp thoại xác nhận UI hiện đại (Custom Confirmation Modal)
function showConfirmModal(options) {
  return new Promise((resolve) => {
    const overlay = document.getElementById("modal-custom-confirm");
    if (!overlay) {
      const msg = typeof options === "string" ? options : (options?.message || "Bạn có chắc chắn không?");
      const res = (window.electronAPI && typeof window.electronAPI.confirm === 'function')
        ? window.electronAPI.confirm(msg)
        : true;
      resolve(res);
      return;
    }

    let title = "Xác nhận thao tác";
    let message = "";
    let confirmText = "Đồng ý";
    let cancelText = "Hủy bỏ";
    let type = "danger";

    if (typeof options === "string") {
      message = options;
      if (/xóa|hủy|delete|remove/i.test(message)) {
        type = "danger";
        confirmText = "Đồng ý xóa";
      } else {
        type = "info";
      }
    } else if (options && typeof options === "object") {
      title = options.title || title;
      message = options.message || "";
      confirmText = options.confirmText || confirmText;
      cancelText = options.cancelText || cancelText;
      type = options.type || (/xóa|hủy|delete/i.test(message + title) ? "danger" : "info");
    }

    const titleEl = document.getElementById("custom-confirm-title");
    const messageEl = document.getElementById("custom-confirm-message");
    const btnCancel = document.getElementById("custom-confirm-btn-cancel");
    const btnOk = document.getElementById("custom-confirm-btn-ok");
    const iconBox = document.getElementById("custom-confirm-icon-box");
    const iconDanger = document.getElementById("custom-confirm-icon-danger");
    const iconWarning = document.getElementById("custom-confirm-icon-warning");
    const iconInfo = document.getElementById("custom-confirm-icon-info");

    if (titleEl) titleEl.textContent = title;
    if (messageEl) messageEl.textContent = message;
    if (btnCancel) btnCancel.textContent = cancelText;
    if (btnOk) {
      btnOk.textContent = confirmText;
      btnOk.className = `btn-custom-confirm-ok ${type}`;
    }

    if (iconBox) iconBox.className = `custom-confirm-icon-wrapper ${type}`;
    if (iconDanger) iconDanger.style.display = type === "danger" ? "block" : "none";
    if (iconWarning) iconWarning.style.display = type === "warning" ? "block" : "none";
    if (iconInfo) iconInfo.style.display = type === "info" ? "block" : "none";

    overlay.style.display = "flex";
    overlay.classList.add("is-active");
    if (btnOk) btnOk.focus();

    let resolved = false;
    function cleanup(result) {
      if (resolved) return;
      resolved = true;
      overlay.classList.remove("is-active");
      overlay.style.display = "none";
      document.removeEventListener("keydown", onKeyDown);
      if (btnCancel) btnCancel.removeEventListener("click", onCancel);
      if (btnOk) btnOk.removeEventListener("click", onOk);
      overlay.removeEventListener("click", onOverlayClick);
      resolve(result);
    }

    function onCancel() { cleanup(false); }
    function onOk() { cleanup(true); }
    function onOverlayClick(e) {
      if (e.target === overlay) cleanup(false);
    }
    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup(false);
      } else if (e.key === "Enter") {
        e.preventDefault();
        cleanup(true);
      }
    }

    if (btnCancel) btnCancel.addEventListener("click", onCancel);
    if (btnOk) btnOk.addEventListener("click", onOk);
    overlay.addEventListener("click", onOverlayClick);
    document.addEventListener("keydown", onKeyDown);
  });
}
window.showConfirmModal = showConfirmModal;

// Helper đọc file Excel: ưu tiên dùng IPC (Electron), fallback sang fetch (web)
async function readExcelViaIPC(filename) {
  if (window.electronAPI && typeof window.electronAPI.readExcelFile === 'function') {
    const result = await window.electronAPI.readExcelFile(filename);
    if (!result.ok) {
      throw new Error(result.error || `Không đọc được file: ${filename}`);
    }
    if (result.encoding === 'base64' && typeof result.data === 'string') {
      const binary = atob(result.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (Array.isArray(result.data)) {
      return new Uint8Array(result.data);
    }
    return new Uint8Array(result.data);
  }
  // Fallback: dùng fetch cho môi trường web thông thường
  const response = await fetch('excel/' + filename);
  if (!response.ok) {
    throw new Error(`fetch failed: ${response.status} ${response.statusText}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

// Vai trò "Xem" (viewer) chỉ được đọc. CSS chỉ ẩn nút; phím tắt Ctrl+S, F8 hay onclick sót lại vẫn gọi được hàm ghi.
function assertCanWriteRole() {
  const user = typeof window !== "undefined" ? window.currentUser : null;
  if (user && user.role !== "viewer") return true;
  if (typeof showToast === "function") showToast(user ? "Tài khoản chỉ có quyền xem, không được thay đổi dữ liệu." : "Hãy đăng nhập trước khi thay đổi dữ liệu.", "danger");
  return false;
}
window.assertCanWriteRole = assertCanWriteRole;

// Ô tìm kiếm: lọc lại sau khi ngừng gõ 150ms thay vì lọc toàn bộ danh sách ở mỗi phím.
const debounceTimers = new Map();
function debounceCall(fn, ms = 150) {
  clearTimeout(debounceTimers.get(fn));
  debounceTimers.set(fn, setTimeout(fn, ms));
}
window.debounceCall = debounceCall;

function setupNumberFormattingEventListeners() {
  document.addEventListener("input", function (e) {
    if (e.target && e.target.classList.contains("number-format")) {
      const input = e.target;
      const selectionStart = input.selectionStart;
      const valBefore = input.value;
      
      // Đếm số lượng chữ số đứng trước con trỏ trước khi format lại
      let digitsBeforeCursor = 0;
      for (let i = 0; i < selectionStart; i++) {
        if (/\d/.test(valBefore[i])) {
          digitsBeforeCursor++;
        }
      }
      
      const rawVal = valBefore.replace(/\D/g, "");
      let formattedVal = "";
      if (rawVal) {
        formattedVal = Number(rawVal).toLocaleString("vi-VN");
      }
      
      input.value = formattedVal;
      
      // Tìm vị trí mới của con trỏ dựa trên số lượng chữ số digitsBeforeCursor
      let newCursorPos = 0;
      let digitsCount = 0;
      while (newCursorPos < formattedVal.length && digitsCount < digitsBeforeCursor) {
        if (/\d/.test(formattedVal[newCursorPos])) {
          digitsCount++;
        }
        newCursorPos++;
      }
      
      input.setSelectionRange(newCursorPos, newCursorPos);
    }

    // Qty format: allow digits, comma, dot, and negative sign
    if (e.target && e.target.classList.contains("qty-format")) {
      const input = e.target;
      const val = input.value;
      
      // Xác định sản phẩm và đơn vị để quyết định có cho phép nhập số thập phân hay không
      let allowDecimals = true;
      // Quy tắc "Cái = số nguyên" chỉ áp cho ô số lượng; ô chiết khấu % cùng dòng vẫn được gõ "2,5".
      const row = input.classList.contains("item-qty") ? input.closest("tr") : null;
      if (row) {
        const prodInput = row.querySelector(".item-productId");
        if (prodInput) {
          const prodVal = prodInput.value;
          const resolver = typeof resolveProduct === "function" ? resolveProduct : (window.resolveProduct || null);
          if (resolver) {
            const prod = resolver(prodVal);
            if (prod) {
              const unit = (prod.unit || "").trim().toLowerCase();
              const name = (prod.name || "").trim().toLowerCase();
              if (unit === "cái" && !name.includes("ống")) {
                allowDecimals = false;
              }
            }
          }
        }
      } else {
        let unitVal = "";
        let nameVal = "";
        if (input.id === "prod-stock" || input.id === "prod-min-stock") {
          const unitEl = document.getElementById("prod-unit");
          const nameEl = document.getElementById("prod-name");
          if (unitEl) unitVal = unitEl.value;
          if (nameEl) nameVal = nameEl.value;
        } else if (input.id === "edit-prod-initial-stock" || input.id === "edit-prod-min-stock") {
          const unitEl = document.getElementById("edit-prod-unit");
          const nameEl = document.getElementById("edit-prod-name");
          if (unitEl) unitVal = unitEl.value;
          if (nameEl) nameVal = nameEl.value;
        } else if (input.id === "qap-prod-stock") {
          const unitEl = document.getElementById("qap-prod-unit");
          const nameEl = document.getElementById("qap-prod-name");
          if (unitEl) unitVal = unitEl.value;
          if (nameEl) nameVal = nameEl.value;
        } else if (input.id === "quick-import-qty") {
          const prodIdEl = document.getElementById("quick-import-prod-id");
          const resolver = typeof resolveProduct === "function" ? resolveProduct : (window.resolveProduct || null);
          if (prodIdEl && prodIdEl.value && resolver) {
            const prod = resolver(prodIdEl.value);
            if (prod) {
              unitVal = prod.unit || "";
              nameVal = prod.name || "";
            }
          }
        }
        
        if (unitVal) {
          const unit = unitVal.trim().toLowerCase();
          const name = nameVal.trim().toLowerCase();
          if (unit === "cái" && !name.includes("ống")) {
            allowDecimals = false;
          }
        }
      }

      // Nếu cho phép số thập phân: cho phép số, dấu chấm, dấu phẩy, dấu trừ
      // Nếu không cho phép (đơn vị Cái): chỉ cho phép số nguyên và dấu trừ
      let cleaned = allowDecimals ? val.replace(/[^0-9.,-]/g, "") : val.replace(/[^0-9-]/g, "");
      
      if (allowDecimals) {
        // Đảm bảo tối đa 1 ký tự phân tách thập phân (chấm hoặc phẩy)
        const firstSepIdx = cleaned.search(/[.,]/);
        if (firstSepIdx !== -1) {
          const before = cleaned.substring(0, firstSepIdx + 1);
          const after = cleaned.substring(firstSepIdx + 1).replace(/[.,]/g, "");
          cleaned = before + after;
        }
      }
      
      if (val !== cleaned) {
        const selectionStart = input.selectionStart;
        input.value = cleaned;
        input.setSelectionRange(selectionStart, selectionStart);
      }
    }
  });

  // Tự động làm sạch ô Số lượng về Số nguyên khi thay đổi đơn vị tính / chọn mặt hàng là "Cái"
  document.addEventListener("blur", function (e) {
    if (e.target && (e.target.id === "prod-unit" || e.target.id === "edit-prod-unit" || e.target.id === "qap-prod-unit")) {
      const unitVal = e.target.value.trim().toLowerCase();
      let qtyInputId = "";
      let nameElId = "";
      if (e.target.id === "prod-unit") {
        qtyInputId = "prod-stock";
        nameElId = "prod-name";
      } else if (e.target.id === "edit-prod-unit") {
        qtyInputId = "edit-prod-initial-stock";
        nameElId = "edit-prod-name";
      } else if (e.target.id === "qap-prod-unit") {
        qtyInputId = "qap-prod-stock";
        nameElId = "qap-prod-name";
      }
      
      const qtyInput = document.getElementById(qtyInputId);
      const nameEl = document.getElementById(nameElId);
      const nameVal = nameEl ? nameEl.value.trim().toLowerCase() : "";
      if (qtyInput && unitVal === "cái" && !nameVal.includes("ống")) {
        const val = qtyInput.value;
        const cleaned = val.replace(/[^0-9-]/g, "");
        if (val !== cleaned) {
          qtyInput.value = cleaned;
          qtyInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }
    
    stripQtyDecimalsForCaiRow(e.target);
  }, true);

  // Cũng hỗ trợ làm sạch ngay khi người dùng chọn/nhập xong mặt hàng (oninput event)
  document.addEventListener("input", e => stripQtyDecimalsForCaiRow(e.target));
}

// Mặt hàng ĐVT "Cái" (trừ ống) bán nguyên chiếc: bỏ phần thập phân ở ô số lượng cùng dòng.
function stripQtyDecimalsForCaiRow(target) {
  if (!target || !target.classList.contains("item-productId")) return;
  const row = target.closest("tr");
  const qtyInput = row && row.querySelector(".item-qty");
  const resolver = typeof resolveProduct === "function" ? resolveProduct : (window.resolveProduct || null);
  const prod = qtyInput && resolver ? resolver(target.value) : null;
  if (!prod) return;
  const unit = (prod.unit || "").trim().toLowerCase();
  const name = (prod.name || "").trim().toLowerCase();
  if (unit !== "cái" || name.includes("ống")) return;
  const val = qtyInput.value;
  const cleaned = val.replace(/[^0-9-]/g, "");
  if (val !== cleaned) {
    qtyInput.value = cleaned;
    qtyInput.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

// Bảng tra đối tác của `state` toàn cục, dựng lại khi state.partners đổi tham chiếu hoặc độ dài.
// Sửa đối tác tại chỗ (cùng độ dài) thì gọi invalidatePartnerCache().
let statePartnerLookup = null;
let statePartnerLookupRef = null;
let statePartnerLookupLength = 0;

function invalidatePartnerCache() {
  statePartnerLookup = null;
  statePartnerLookupRef = null;
  statePartnerLookupLength = 0;
  // Bảng tra của createVoucherPartnerResolver cũng dựng từ id/tên đối tác, nên cùng chung một lần làm mới.
  if (typeof window !== "undefined" && typeof window.invalidateVoucherPartnerResolverCache === "function") {
    window.invalidateVoucherPartnerResolverCache();
  }
}

function currentStatePartnerLookup() {
  if (state.partners !== statePartnerLookupRef || (state.partners && state.partners.length !== statePartnerLookupLength)) {
    statePartnerLookup = null;
    statePartnerLookupRef = state.partners;
    statePartnerLookupLength = state.partners ? state.partners.length : 0;
  }
  if (!statePartnerLookup) statePartnerLookup = buildPartnerLookup(state.partners);
  return statePartnerLookup;
}

// Tên cũ: tra đối tác trên `state` toàn cục (logic ở js/core/utils-core.js).
function getPartnerForVoucher(v, options = {}) {
  return v ? findPartnerForVoucher(state, v, options, currentStatePartnerLookup()) : null;
}

// Thay cho state.partners.find(x => x.id === id): danh mục có 9.5k đối tác nên mỗi lần quét là O(n),
// và nó nằm trong vòng lặp dựng bảng (một lần cho mỗi dòng).
function getPartnerByExactId(id) {
  return currentStatePartnerLookup().byExactId.get(id);
}
window.getPartnerByExactId = getPartnerByExactId;

function getPartnerNameForVoucher(v) {
  return partnerNameForVoucher(state, v, v ? currentStatePartnerLookup() : undefined);
}

// Gộp mã hàng trùng khác hoa/thường trên `state` toàn cục (logic ở js/core/product-case-dedupe.js), rồi tính lại sổ hoặc lưu.
function dedupeProductCatalogCase(options) {
  const opts = options || {};
  if (typeof ProductCaseDedupe === "undefined" || typeof state === "undefined") {
    return { ok: false, error: "ProductCaseDedupe unavailable" };
  }

  const result = ProductCaseDedupe.dedupeProductCatalogOnState(state, {
    touchUpdatedAt: typeof touchEntityUpdatedAt === "function" ? touchEntityUpdatedAt : null
  });

  if (result.changed && opts.recalculate !== false) {
    if (typeof recalculateAccounting === "function") recalculateAccounting(true);
    else if (typeof saveStateSync === "function") saveStateSync();
    else if (typeof saveState === "function") saveState();
  }

  return result;
}

// Giao diện đổi Theme Tối/Sáng
function updateThemeToggleIcon() {
  const icon = document.getElementById("theme-toggle-icon");
  if (!icon) return;
  const isLight = document.body.classList.contains("light-theme");
  icon.innerHTML = isLight
    ? '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"></path>'
    : '<path stroke-linecap="round" stroke-linejoin="round" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"></path>';
}

function toggleTheme() {
  const body = document.body;
  body.classList.toggle("light-theme");
  const isLight = body.classList.contains("light-theme");
  if (typeof saveUserPrefs === "function") {
    saveUserPrefs({ theme: isLight ? "light" : "dark" });
  } else {
    localStorage.setItem("theme", isLight ? "light" : "dark");
  }
  if (document.documentElement) {
    document.documentElement.classList.toggle("pref-light", isLight);
    document.documentElement.dataset.theme = isLight ? "light" : "dark";
  }
  updateThemeToggleIcon();
  showToast(`Đã chuyển sang giao diện ${isLight ? 'Sáng' : 'Tối'}`, "info");
}

// Báo thông báo nổi (Toast Notifications)
const TOAST_MAX_VISIBLE = 4;

function showToast(message, type = "primary") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  while (container.children.length >= TOAST_MAX_VISIBLE) {
    container.firstElementChild?.remove();
  }

  if (type === "error") type = "danger";

  const colors = {
    primary: "var(--color-primary)",
    success: "var(--color-success)",
    danger: "var(--color-danger)",
    warning: "var(--color-warning)",
    info: "var(--color-info)"
  };

  const icons = {
    success: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:20px;height:20px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>',
    danger: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:20px;height:20px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>',
    warning: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:20px;height:20px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>',
    info: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:20px;height:20px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>',
    primary: '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:20px;height:20px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>'
  };

  const color = colors[type] || colors.primary;
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.style.setProperty("--toast-color", color);

  const iconDiv = document.createElement("div");
  iconDiv.className = "toast-icon";
  iconDiv.style.color = color;
  iconDiv.innerHTML = icons[type] || icons.primary;

  const msgSpan = document.createElement("span");
  msgSpan.className = "toast-message";
  msgSpan.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.className = "toast-close-btn";
  closeBtn.setAttribute("type", "button");
  closeBtn.setAttribute("aria-label", "Đóng thông báo");
  closeBtn.innerHTML = '<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" style="width:14px;height:14px;"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"></path></svg>';

  const progress = document.createElement("div");
  progress.className = "toast-progress";

  toast.appendChild(iconDiv);
  toast.appendChild(msgSpan);
  toast.appendChild(closeBtn);
  toast.appendChild(progress);
  container.appendChild(toast);

  const duration = 4000;
  let timeoutId;

  function dismissToast() {
    clearTimeout(timeoutId);
    toast.style.animation = "slideInLeft 0.3s ease reverse forwards";
    setTimeout(() => toast.remove(), 300);
  }

  closeBtn.addEventListener("click", dismissToast);
  timeoutId = setTimeout(dismissToast, duration);
}
window.toggleTheme = toggleTheme;
window.updateThemeToggleIcon = updateThemeToggleIcon;
window.showToast = showToast;
