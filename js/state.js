/* ==========================================================================
   BỘ MÁY NGHIỆP VỤ KẾ TOÁN VÀ ĐIỀU KHIỂN GIAO DIỆN (APP.JS)
   Tính toán giá vốn bình quân gia quyền liên hoàn & Quản lý Nhật ký kép
   ========================================================================== */

// 1. STATE TOÀN CỤC CỦA ỨNG DỤNG
let state = {
  companyName: "",
  address: "",
  taxCode: "",
  preparerName: "",
  chiefAccountantName: "",
  directorName: "",
  accountingStandard: "TT200",
  products: [],
  partners: [],
  initialBalances: {},
  vouchers: [],
  employees: [],
  fixedAssets: [],
  payrolls: []
};

let lastSavedState = null;

// 2. KHỞI CHẠY KHI TRANG ĐƯỢC TẢI
document.addEventListener("DOMContentLoaded", async () => {
  await initApp();
  if (typeof initMouseInteractions === "function") {
    initMouseInteractions();
  }
  setupNumberFormattingEventListeners();
});

// Helper chuyển đổi an toàn mọi giá trị (chuỗi định dạng Việt Nam/Quốc tế, số) sang kiểu Float

// Khởi tạo ứng dụng: Ở chế độ Online-Only, CSDL cục bộ sẽ bị loại bỏ hoàn toàn
async function initApp() {
  if (typeof showAppLoading === "function") {
    showAppLoading("Đang tải dữ liệu kế toán...");
  }

  try {
  window.localPersistenceHealthy = true;
  if (window.electronAPI && typeof window.electronAPI.getDatabaseHealth === 'function') {
    const databaseHealth = await window.electronAPI.getDatabaseHealth();
    window.localPersistenceHealthy = !!(databaseHealth && databaseHealth.ok);
    if (!window.localPersistenceHealthy) {
      const reason = (databaseHealth && databaseHealth.error) || 'SQLite không thể khởi tạo.';
      console.error('[SQLiteStore] Health check failed:', reason);
      if (window.cloudWriteGate) window.cloudWriteGate.setStatus('error', `SQLite chưa sẵn sàng: ${reason}`);
    }
  }
  // M6: Obsolete localStorage migration removed (was running forever)

  // Khởi tạo từ cache cục bộ (nếu có) để giao diện hiển thị ngay lập tức
  // Ưu tiên: Đọc từ file JSON (không giới hạn kích thước) | Fallback: localStorage (bị giới hạn 5MB)
  let hasCache = false;

  // === [ƯU TIÊN 1] ĐỌC TỪ FILE JSON QUA ELECTRON IPC ===
  if (window.electronAPI && typeof window.electronAPI.readStateFile === 'function') {
    try {
      let result = await window.electronAPI.readStateFile();
      // Nạp nhanh: tiến trình chính gửi CHUỖI JSON (IPC không phải nhân bản cây đối tượng 19 MiB), ở đây phân
      // tích một lần. Một dòng JSON hỏng làm JSON.parse lỗi; khi đó hỏi lại nhánh cũ để nó bỏ qua đúng dòng hỏng.
      if (result && result.ok && typeof result.data === 'string') {
        try {
          result = { ok: true, data: JSON.parse(result.data), isEmpty: result.isEmpty };
        } catch (textErr) {
          console.error('[StateFile] Chuỗi state không phân tích được, nạp lại từng dòng:', textErr);
          result = await window.electronAPI.readStateFile({ validate: true });
        }
      }
      if (result && result.ok && result.data) {
        const parsed = (typeof result.data === 'string') ? JSON.parse(result.data) : result.data;
        if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.vouchers)) {
          state = parsed;
          window.originalStateLastModified = Number(parsed._lastModified) || 0;
          // Do not seed lastSyncState from local cache: unpushed vouchers would be
          // treated as already synced and never uploaded after restart.
          window.lastSyncState = null;
          if (typeof lastSyncedCloudTs !== 'undefined') {
            const pulledTs = Number(localStorage.getItem("rd_accounting_last_pulled_cloud_ts") || parsed._lastPulledCloudTs || 0) || 0;
            lastSyncedCloudTs = pulledTs;
            if (pulledTs > 0) localStorage.setItem("rd_accounting_last_pulled_cloud_ts", String(pulledTs));
          }
          console.log(`[StateFile] Nạp từ file thành công! (${parsed.vouchers.length} chứng từ, ${(parsed.partners || []).length} đối tác)`);
          hasCache = true;
        }
      } else if (result && result.ok && result.isEmpty) {
        console.log('[StateFile] SQLite trống — khởi tạo state mặc định.');
        if (result.data && Array.isArray(result.data.vouchers)) {
          state = result.data;
          hasCache = true;
        }
      } else if (result && !result.ok) {
        // File chưa tồn tại — bình thường trong lần chạy đầu tiên
        console.log('[StateFile] File state chưa tồn tại, sẽ tạo mới khi lưu lần đầu.');
      }
    } catch (parseErr) {
      console.error('[StateFile] Lỗi parse JSON từ file:', parseErr);
    }
  }

  // === [ƯU TIÊN 2] FALLBACK: ĐỌC TỪ LOCALSTORAGE (để tương thích ngược) ===
  if (!hasCache) {
    try {
      const cache = localStorage.getItem("rd_accounting_online_cache");
      if (cache) {
        const parsed = JSON.parse(cache);
        if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.vouchers)) {
          state = parsed;
          window.originalStateLastModified = Number(parsed._lastModified) || 0;
          // Snapshot đồng bộ không còn được lưu vào localStorage (ghi đồng bộ
          // nhiều MB gây đứng UI). Không clone cache vào lastSyncState — xem nhánh Electron.
          window.lastSyncState = null;
          hasCache = true;
          const pulledTs = Number(localStorage.getItem("rd_accounting_last_pulled_cloud_ts") || parsed._lastPulledCloudTs || 0) || 0;
          lastSyncedCloudTs = pulledTs;
          if (pulledTs > 0) localStorage.setItem("rd_accounting_last_pulled_cloud_ts", String(pulledTs));
          console.log(`[Cache] Khởi tạo dữ liệu từ cache cục bộ thành công! (${(state.vouchers || []).length} chứng từ, ${(state.partners || []).length} đối tác)`);
        }
      }
    } catch (err) {
      console.error("[Cache] Lỗi đọc cache khởi động:", err);
    }
  }

  if (!hasCache) {
    window.originalStateLastModified = 0;
    // Khởi tạo state trống ban đầu (sẽ được tải từ Cloud khi Supabase Client kết nối thành công)
    state = {
      companyName: "",
      address: "",
      taxCode: "",
      accountingStandard: "TT200",
      products: [],
      partners: [],
      initialBalances: {},
      vouchers: []
    };
  }
  if (!Array.isArray(state.employees)) state.employees = [];
  if (!Array.isArray(state.fixedAssets)) state.fixedAssets = [];
  if (!Array.isArray(state.payrolls)) state.payrolls = [];

  // Đảm bảo khởi tạo các tài khoản số dư đầu kỳ và số dư đối tác
  if (!state.initialBalances || Object.keys(state.initialBalances).length === 0) {
    state.initialBalances = JSON.parse(JSON.stringify(DEFAULT_DATA.initialBalances));
  }
  if (!state.partnerOpeningBalances) {
    state.partnerOpeningBalances = {};
  }
  if (!state.partnerOpeningBalanceTs) {
    state.partnerOpeningBalanceTs = {};
  }

  if (!state.companyName || state.companyName === "Công Ty Cổ Phần Rạng Đông" || state.companyName === "CÔNG TY CỔ PHẦN RẠNG ĐÔNG") {
    state.companyName = "Công Ty Cổ Phần SX Và ĐT Phát Triển Rạng Đông";
  }

  let _productCatalogChanged = false;

  // dedupeProductCatalogCase is intentionally not run on load: it renamed products in place without a
  // tombstone for the old-case id and stamped stale cached copies (cloud clobber risk). Keep the function
  // for explicit use only.

  // Deterministic partner type normalisation (customer -> retail): applied identically by every station on
  // every load, so it is intentionally NOT stamped (nothing to push, no stale copy can clobber newer edits).
  if (Array.isArray(state.partners)) {
    state.partners.forEach(p => {
      if (p && p.type === "customer") p.type = "retail";
    });
  }

  // cleanGarbageProducts is intentionally not run on load: it deleted products silently (no deletion marker,
  // never synced) and removed legitimate products whose id merely looks like junk (e.g. PX123).

  if (_productCatalogChanged) {
    if (typeof saveState === "function") saveState();
    if (typeof recalculateAccounting === "function") recalculateAccounting(true);
  }


  // === ƯU TIÊN KHỞI CHẠY ĐẦU TIÊN: Nạp ngay các dropdown list của cửa sổ bán hàng từ cache cục bộ ===
  if (typeof initExcelIntegration === "function") {
    initExcelIntegration();
  }

  // Chạy các di trú dữ liệu lịch sử một lần duy nhất để tối ưu hóa tốc độ khởi động
  if (localStorage.getItem('rd_migrations_279_done') !== 'true') {
    console.log('[Migration] Thực thi di trú dữ liệu cũ...');
    
    // Khởi tạo các thuộc tính ban đầu cho các mặt hàng cũ nếu bị thiếu
    if (state.products) {
      state.products.forEach(p => {
        // Same reason as the opening-stock plug in recalculateAccounting: a value set here differs per machine, so
        // stamp it and let sync carry the first one to the cloud.
        if (p.initialStock === undefined || p.initialCost === undefined) p._updatedAt = Math.max(Date.now(), (Number(p._updatedAt) || 0) + 1);
        if (p.initialStock === undefined) {
          p.initialStock = p.stock !== undefined ? p.stock : 0;
        }
        if (p.initialCost === undefined) {
          p.initialCost = p.avgCost !== undefined ? p.avgCost : 0;
        }
        if (p.actualStock === undefined && p.initialStock !== undefined) {
          p.actualStock = p.initialStock;
        }
      });
    }

    // Đánh dấu các chứng từ cũ từ database là imported (trừ khi đã có isManual)
    if (state.vouchers) {
      let hasRepaired = false;
      state.vouchers.forEach(v => {
        if (v.isManual === undefined && v.isImported === undefined) {
          v.isImported = true;
        }
        // Sửa chữa các chứng từ có type bị null/undefined
        if (!v.type) {
          const u = (v.id || "").toUpperCase().trim();
          let detected = null;
          if (u.startsWith('BTL') || u.startsWith('BHTL')) detected = 'sales_return';
          else if (u.startsWith('BH') || u.startsWith('HD')) detected = 'sales';
          else if (u.startsWith('PTL') || u.startsWith('MHTL') || u.startsWith('TRH')) detected = 'purchase_return';
          else if (u.startsWith('PN') || u.startsWith('MH') || u.startsWith('NK')) detected = 'purchase';
          else if (u.startsWith('PT')) detected = 'receipt';
          else if (u.startsWith('PC')) detected = 'payment';
          
          // Nếu excelRow chỉ ra loại chứng từ
          if (!detected && v.excelRow && v.excelRow[8]) {
            const lbl = v.excelRow[8].toLowerCase();
            if (lbl.includes("thu")) detected = "receipt";
            else if (lbl.includes("chi")) detected = "payment";
            else if (lbl.includes("bán")) detected = "sales";
            else if (lbl.includes("mua")) detected = "purchase";
          }
          
          v.type = detected || "purchase";
          hasRepaired = true;
          console.log(`[State] Tự động sửa type cho chứng từ ${v.id} thành: ${v.type}`);
        }
      });

      if (hasRepaired) {
        setTimeout(() => {
          saveState();
        }, 0);
      }
    }

    // Preserve orphan openings for reconciliation; absence from a local catalog is not deletion authorization.

    localStorage.setItem('rd_migrations_279_done', 'true');
  }



  // Khởi tạo các dòng Excel mặc định nếu bị thiếu
  if (typeof initializeMissingExcelRows === "function") {
    initializeMissingExcelRows();
  }

  // Dọn dẹp và chuẩn hóa dữ liệu Excel cũ tránh giá trị undefined
  if (typeof migrateAndCleanExistingExcelRows === "function") {
    migrateAndCleanExistingExcelRows();
  }

  // cleanNumericUnitProducts() is intentionally not run on load (silent, unsynced product deletion).

  // H4 Fix: initExcelIntegration already called at line 128-130, removed duplicate call
  // initExcelIntegration();

  // Cập nhật thông tin công ty lên giao diện
  updateCompanyUI();

  // Lần tính lại lúc mở app chạy ở cuối initApp, xem chỗ gọi bên dưới.

  // Phone/address cleanup remains available as an explicit maintenance action.
  // Running it on every station startup mutates partner data and creates a
  // redundant save/push storm when many machines open at the same time.

  // Nạp cấu hình & khởi tạo đồng bộ trực tuyến
  if (typeof loadCloudSettings === "function") {
    await loadCloudSettings();
  }
  if (typeof initCloudSync === "function") {
    // SQLite is the startup cache and must make the application usable without
    // waiting for Supabase. Cloud bootstrap can legitimately take tens of
    // seconds on a slow link (or while a large delta is being paged), so keep
    // it observable but run it behind the already-rendered application shell.
    window.cloudStartupPromise = Promise.resolve()
      .then(() => initCloudSync())
      .catch(err => {
        console.error("[CloudSync] Background startup failed:", err);
        return false;
      });
  }

  // Các tích hợp tự động Excel sẽ được chạy tuần tự sau khi kéo dữ liệu đám mây hoàn tất

  // Hiển thị phiên bản cục bộ & tự động kiểm tra cập nhật nếu là Desktop App
  if (typeof initLocalVersionDisplay === "function") {
    initLocalVersionDisplay();
    // Tự động kiểm tra cập nhật ngầm khi khởi động ứng dụng
    setTimeout(() => {
      if (typeof checkForUpdates === "function") {
        checkForUpdates(false);
      }
    }, 1500); // Trì hoãn 1.5 giây để tránh chặn tài nguyên lúc khởi động
  }

  // Khôi phục tab & tùy chọn giao diện đã lưu
  if (typeof restoreUserPreferencesUI === "function") {
    restoreUserPreferencesUI();
  }
  if (typeof restoreLastNavigationTab === "function") {
    restoreLastNavigationTab();
  } else {
    switchTab("dashboard");
  }

  // Khởi tạo phím tắt Ctrl+F tìm kiếm trong tab hiện hành
  if (typeof initCtrlFShortcut === "function") {
    initCtrlFShortcut();
  }

  // Khởi tạo điều hướng bàn phím cho bảng nhập dòng đơn hàng (Tab / F1 / F2)
  if (typeof initOrderFormKeyboardNavigation === "function") {
    initOrderFormKeyboardNavigation();
  }

  // Khởi tạo trạng thái Snapshot SQLite của dữ liệu
  if (typeof initializeLastSavedState === "function") {
    initializeLastSavedState(state);
  }

  // Tính lại kế toán & giá vốn. Trước đây việc này nằm trong requestIdleCallback(timeout 2000) ở giữa initApp,
  // nhưng vì lần chụp snapshot ngay trên đây mới là mốc của phần chênh lệch khi lưu, nên nó vẫn luôn chạy SAU
  // chỗ này: gọi thẳng ở đây giữ nguyên thứ tự thật, chỉ bỏ phần chờ rảnh.
  // Vì sao đổi: mốc "đã tính lại" trước đây rơi vào lúc nào trình duyệt rảnh, nên màn hình đầu tiên có thể
  // hiện số chưa tính lại rồi mới nhảy. Đo trên dữ liệu thật, lần tính lại tốn ~80 ms và chạy sau lớp phủ
  // tải, tức người dùng nhìn thấy số đổi. Chạy ở đây thì số đúng ngay từ khung hình đầu.
  // Bọc try/catch để giữ đúng tính cô lập của lời gọi trong idle callback cũ: lỗi tính toán không được làm
  // hỏng phần còn lại của khởi động.
  try {
    recalculateAccounting(false);
  } catch (recalcErr) {
    console.error("[Startup] Tính lại kế toán lúc mở app thất bại:", recalcErr);
  }

  // Khởi tạo đăng nhập / phân quyền
  if (typeof initAuth === "function") {
    initAuth();
  }
  } finally {
    if (typeof hideAppLoading === "function") {
      hideAppLoading();
    }
    // Mốc "dùng được": lớp phủ tải đã tắt và tab đầu tiên đã vẽ. Đo khởi động bằng mốc này, vì readyState
    // "complete" còn chờ cả phông chữ tải qua mạng.
    try { performance.mark("rd-app-interactive"); } catch (e) { /* không đo được thì thôi */ }
    if (typeof updateThemeToggleIcon === "function") {
      updateThemeToggleIcon();
    }
  }
}

// Biến phục vụ tối ưu lưu trữ (Debounce saveState để tránh đơ UI khi dữ liệu lớn)
let saveStateTimeout = null;
let saveStateIsDirty = false;
let saveStateRevision = 0;
let saveStateQueue = Promise.resolve();

// Dữ liệu vừa đổi: tăng phiên bản, đánh dấu các tab đã vẽ phải vẽ lại khi mở, hẹn làm mới dải chân trời.
function noteStateChanged() {
  saveStateRevision += 1;
  if (typeof markAllTabsDirty === "function") markAllTabsDirty();
  if (typeof scheduleHorizonRefresh === "function") scheduleHorizonRefresh();
}

function saveState() {
  saveStateIsDirty = true;
  noteStateChanged();
  if (typeof window.clearActiveFormDraft === "function") {
    window.clearActiveFormDraft();
  }
  if (saveStateTimeout) {
    clearTimeout(saveStateTimeout);
  }
  // Trì hoãn lưu trữ 2000ms để gộp các yêu cầu lưu và chạy bất đồng bộ (tránh lag UI khi dữ liệu lớn)
  saveStateTimeout = setTimeout(() => {
    executeSaveState(false);
  }, 2000);
}

// Khởi tạo snapshot để so sánh chênh lệch (delta) khi lưu
function initializeLastSavedState(loadedState) {
  if (!loadedState) return;
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  // Một lượt JSON cho cả mảng thay vì một lượt cho mỗi bản ghi: cùng kết quả (phần tử luôn là đối tượng, vì
  // ngay dưới đây đã đọc .id của nó), nhưng ~21k lượt parse/stringify rút còn 3.
  const cloneById = list => {
    const rows = Array.isArray(list) ? list : [];
    const copies = rows.length ? JSON.parse(JSON.stringify(rows)) : [];
    const map = new Map();
    for (let i = 0; i < rows.length; i++) map.set(rows[i].id, copies[i]);
    return map;
  };
  lastSavedState = {
    vouchers: cloneById(loadedState.vouchers),
    products: cloneById(loadedState.products),
    partners: cloneById(loadedState.partners),
  };
  STATE_METADATA_KEYS.forEach(key => { lastSavedState[key] = clone(loadedState[key]); });
}

function logDeltaActivity(diffResult, currentVouchers, currentProducts, currentPartners) {
  const {
    addedVouchers, updatedVouchers,
    addedProducts, updatedProducts,
    addedPartners, updatedPartners
  } = diffResult;

  if (addedVouchers.length > 0) {
    if (addedVouchers.length <= 5) {
      addedVouchers.forEach(id => {
        const v = currentVouchers.find(x => x.id === id);
        const typeLabel = v && v.type === 'sales' ? 'Hóa đơn bán hàng' : (v && v.type === 'purchase' ? 'Hóa đơn mua hàng' : 'Chứng từ');
        pushActivityLogDirectly("Thêm chứng từ", `Đã lập ${typeLabel} mới: ${id}`);
      });
    } else {
      pushActivityLogDirectly("Thêm chứng từ", `Đã lập/nhập khẩu hàng loạt ${addedVouchers.length} chứng từ mới.`);
    }
  }
  if (updatedVouchers.length > 0) {
    if (updatedVouchers.length <= 5) {
      updatedVouchers.forEach(id => {
        const v = currentVouchers.find(x => x.id === id);
        const typeLabel = v && v.type === 'sales' ? 'Hóa đơn bán hàng' : (v && v.type === 'purchase' ? 'Hóa đơn mua hàng' : 'Chứng từ');
        pushActivityLogDirectly("Sửa chứng từ", `Đã cập nhật ${typeLabel}: ${id}`);
      });
    } else {
      pushActivityLogDirectly("Sửa chứng từ", `Đã cập nhật hàng loạt ${updatedVouchers.length} chứng từ.`);
    }
  }
  if (addedProducts.length > 0) {
    if (addedProducts.length <= 5) {
      addedProducts.forEach(id => {
        const p = currentProducts.find(x => x.id === id);
        pushActivityLogDirectly("Thêm hàng hóa", `Đã thêm vật tư hàng hóa mới: ${id} - ${p ? p.name : ''}`);
      });
    } else {
      pushActivityLogDirectly("Thêm hàng hóa", `Đã thêm hàng loạt ${addedProducts.length} vật tư hàng hóa.`);
    }
  }
  if (updatedProducts.length > 0) {
    if (updatedProducts.length <= 5) {
      updatedProducts.forEach(id => {
        const p = currentProducts.find(x => x.id === id);
        pushActivityLogDirectly("Sửa hàng hóa", `Đã cập nhật vật tư hàng hóa: ${id} - ${p ? p.name : ''}`);
      });
    } else {
      pushActivityLogDirectly("Sửa hàng hóa", `Đã cập nhật hàng loạt ${updatedProducts.length} vật tư hàng hóa.`);
    }
  }
  if (addedPartners.length > 0) {
    if (addedPartners.length <= 5) {
      addedPartners.forEach(id => {
        const p = currentPartners.find(x => x.id === id);
        pushActivityLogDirectly("Thêm đối tác", `Đã thêm đối tác mới: ${id} - ${p ? p.name : ''}`);
      });
    } else {
      pushActivityLogDirectly("Thêm đối tác", `Đã thêm hàng loạt ${addedPartners.length} đối tác.`);
    }
  }
  if (updatedPartners.length > 0) {
    if (updatedPartners.length <= 5) {
      updatedPartners.forEach(id => {
        const p = currentPartners.find(x => x.id === id);
        pushActivityLogDirectly("Sửa đối tác", `Đã cập nhật đối tác: ${id} - ${p ? p.name : ''}`);
      });
    } else {
      pushActivityLogDirectly("Sửa đối tác", `Đã cập nhật hàng loạt ${updatedPartners.length} đối tác.`);
    }
  }
}

function saveStateSync() {
  saveStateIsDirty = true;
  noteStateChanged();
  return executeSaveState(true);
}

function persistStateLocallyWithoutCloud() {
  saveStateIsDirty = true;
  noteStateChanged();
  return executeSaveState(true, { skipCloudPush: true });
}

// Helper to push logs directly to state.actionLogs without triggering saveState loop
function pushActivityLogDirectly(actionType, description) {
  if (typeof window.currentUser === 'undefined' || !window.currentUser) return;
  const newLog = {
    timestamp: Date.now(),
    username: window.currentUser.username,
    name: window.currentUser.name,
    action: actionType,
    description: description
  };
  state.actionLogs = state.actionLogs || [];
  state.actionLogs.unshift(newLog);
  if (state.actionLogs.length > 1000) {
    state.actionLogs = state.actionLogs.slice(0, 1000);
  }
}

function queueBackgroundCloudPush(pendingToken = null) {
  if (typeof pushToCloud !== "function") return;
  void Promise.resolve(pushToCloud({ pendingToken })).then(cloudCommitted => {
    if (!cloudCommitted && typeof showToast === "function") {
      showToast("Dữ liệu đã lưu trên máy và đang chờ đồng bộ cloud.", "warning");
    }
  }).catch(err => {
    console.error("[StateFile] Background cloud push failed:", err);
  });
}

let localSaveFailed = false;
let localSaveRetryTimer = null;

// A failed SQLite write must not be silent: lock entry (write gate), tell the
// user, and retry once in 5s (one pending retry at a time).
function handleLocalSaveFailure(reason) {
  localSaveFailed = true;
  window.localPersistenceHealthy = false;
  const message = `Lưu dữ liệu trên máy thất bại: ${reason}`;
  if (window.cloudWriteGate) window.cloudWriteGate.setStatus("error", message);
  if (typeof showToast === "function") showToast(`${message} Sẽ thử lại sau 5 giây.`, "danger");
  if (localSaveRetryTimer) return;
  localSaveRetryTimer = setTimeout(() => {
    localSaveRetryTimer = null;
    void saveStateSync();
  }, 5000);
}

async function executeSaveState(sync = false, options = {}) {
  if (!saveStateIsDirty) return;

  const doSave = async () => {
    const revisionAtStart = saveStateRevision;
    const saveStartedAt = Date.now();
    let savePhase = "prepare";
    const slowSaveTimer = setTimeout(() => {
      console.warn(`[StateFile] Local persistence is still running after 5000ms (phase=${savePhase}).`);
    }, 5000);
    try {
      if (window.cloudWriteGate && !window.cloudWriteGate.canWrite()) {
        console.warn('[StateFile] Cloud chưa sẵn sàng; vẫn lưu SQLite và xếp hàng đợi đồng bộ nền.');
      }
      // Luôn cập nhật timestamp trước khi lưu và push
      state._lastModified = Date.now();
      if (state.schemaVersion === undefined) {
        state.schemaVersion = 4;
      }

      // Dọn dẹp deletedIds: Loại bỏ bất kỳ ID nào hiện đang hoạt động trong hệ thống
      if (typeof pruneResolvedDeletionMarkers === "function") {
        pruneResolvedDeletionMarkers(state);
      }

      let persisted = false;

      if (!lastSavedState) {
        savePhase = "serialize-full-state";
        const jsonString = JSON.stringify(state);
        savePhase = "persist-full-state";
        const result = await persistFullState(jsonString);
        if (result && result.ok) {
          initializeLastSavedState(JSON.parse(jsonString));
          persisted = true;
        } else {
          console.error('[StateFile] Ghi file full thất bại:', result && result.error);
        }
      } else {
        if (["companyName", "taxCode", "address"].some(key => (state[key] || "") !== (lastSavedState[key] || ""))) {
          pushActivityLogDirectly("Thay đổi cấu hình", `Đã cập nhật thông tin doanh nghiệp (Tên: ${state.companyName})`);
        }
        if ((state.accountingStandard || "TT200") !== (lastSavedState.accountingStandard || "TT200")) {
          pushActivityLogDirectly("Thay đổi cấu hình", `Đã chuyển chế độ kế toán sang ${state.accountingStandard}`);
        }

        savePhase = "build-delta";
        const diffResult = buildStateDelta(state, lastSavedState);
        if (diffResult.hasChanges) {
          logDeltaActivity(
            diffResult,
            state.vouchers || [],
            state.products || [],
            state.partners || []
          );

          // logDeltaActivity only appends to actionLogs; re-diff just that key.
          if (!sameJsonValue(state.actionLogs, lastSavedState.actionLogs)) {
            diffResult.delta.metadata.actionLogs = JSON.stringify(state.actionLogs || null);
          }
          // The live entity objects may change while IPC is awaiting SQLite.
          const committedDelta = JSON.parse(JSON.stringify(diffResult.delta));
          savePhase = "persist-delta";
          const result = await persistStateDelta(committedDelta);
          if (result && result.ok) {
            applyDeltaToSnapshot(lastSavedState, committedDelta);
            persisted = true;
          } else {
            console.error('[StateFile] Ghi delta thất bại:', result && result.error);
            savePhase = "persist-full-fallback";
            const fallbackJson = JSON.stringify(state);
            const fallback = await persistFullState(fallbackJson);
            if (fallback && fallback.ok) {
              initializeLastSavedState(JSON.parse(fallbackJson));
              persisted = true;
            }
          }
        } else {
          persisted = true;
        }
      }

      if (!persisted) {
        handleLocalSaveFailure("SQLite từ chối ghi dữ liệu.");
        return;
      }

      if (saveStateRevision === revisionAtStart) {
        saveStateIsDirty = false;
      }
      if (localSaveFailed) {
        localSaveFailed = false;
        window.localPersistenceHealthy = true;
        if (window.cloudWriteGate) window.cloudWriteGate.setStatus("ready", "Đã lưu lại dữ liệu trên máy.");
      }
      return true;
    } catch (err) {
      console.error("Lỗi khi lưu trạng thái dữ liệu:", err);
      handleLocalSaveFailure(err && err.message ? err.message : String(err));
    } finally {
      clearTimeout(slowSaveTimer);
      const elapsed = Date.now() - saveStartedAt;
      if (elapsed >= 2000) {
        console.warn(`[StateFile] Local persistence completed in ${elapsed}ms (last phase=${savePhase}).`);
      }
      if (saveStateTimeout) {
        clearTimeout(saveStateTimeout);
        saveStateTimeout = null;
      }
    }
  };

  const enqueueSave = () => {
    const queued = saveStateQueue.then(doSave, doSave);
    saveStateQueue = queued.catch(() => false);
    return queued;
  };

  const saveThenQueueCloud = async () => {
    // Create the durable marker before SQLite persistence. If the process dies
    // immediately after the database commit, startup can still distinguish
    // local-only changes from the confirmed cloud baseline.
    const pendingToken = !options.skipCloudPush && typeof pushToCloud === "function" &&
      typeof window.markCloudWritePending === "function"
      ? window.markCloudWritePending()
      : null;
    const saved = await enqueueSave();
    if (saved && !options.skipCloudPush && typeof pushToCloud === "function") {
      queueBackgroundCloudPush(pendingToken);
    }
    return saved;
  };

  if (sync) {
    return await saveThenQueueCloud();
  } else if (window.requestIdleCallback) {
    window.requestIdleCallback(() => { void saveThenQueueCloud(); }, { timeout: 1000 });
  } else {
    setTimeout(() => { void saveThenQueueCloud(); }, 50);
  }
}

window.initializeLastSavedState = initializeLastSavedState;
window.saveStateSync = saveStateSync;
window.persistStateLocallyWithoutCloud = persistStateLocallyWithoutCloud;

/**
 * Immediate local save + cloud push for vouchers/orders.
 * Bypasses the 2s debounce so other machines see new orders quickly.
 */
async function saveStateAndSyncVoucher() {
  saveStateIsDirty = true;
  noteStateChanged();
  // Chứng từ vừa ghi sổ: bỏ nháp của form đang mở như saveState(), nếu không lần mở form sau lại hỏi khôi phục nháp.
  if (typeof window.clearActiveFormDraft === "function") window.clearActiveFormDraft();
  if (saveStateTimeout) {
    clearTimeout(saveStateTimeout);
    saveStateTimeout = null;
  }

  // Persist locally first, then wait for the first cloud commit attempt before
  // the business form reports success. Previously this function queued the
  // push and returned immediately, so a user could close the app while the
  // order existed only in SQLite and other stations never saw it.
  const cloudExpected = typeof cloudSyncSettings !== "undefined"
    ? cloudSyncSettings.enabled !== false
    : typeof window.markCloudWritePending === "function";
  const cloudCanCommit = typeof cloudSyncActive !== "undefined" && cloudSyncActive &&
    typeof supabaseClient !== "undefined" && !!supabaseClient &&
    typeof pushToCloud === "function";
  const pendingToken = cloudExpected && typeof window.markCloudWritePending === "function"
    ? window.markCloudWritePending()
    : null;
  const saved = await executeSaveState(true, { skipCloudPush: true });
  if (!saved) {
    if (pendingToken && typeof window.clearCloudWritePending === "function") {
      window.clearCloudWritePending(pendingToken);
    }
    throw new Error("Không thể lưu chứng từ vào SQLite.");
  }

  let cloudCommitted = !cloudExpected;
  if (cloudCanCommit) {
    try {
      cloudCommitted = await pushToCloud({ pendingToken });
    } catch (err) {
      // Local SQLite persistence already succeeded. A cloud transport failure
      // must stay a pending sync result, not masquerade as a local save failure
      // that callers may roll back in-memory state for.
      cloudCommitted = false;
      console.error("[StateFile] Cloud commit attempt failed after local persistence:", err);
    }
    if (!cloudCommitted && pendingToken) {
      await waitForPushToComplete(7000);
      cloudCommitted = typeof window.getPendingCloudWriteToken !== "function" ||
        window.getPendingCloudWriteToken() !== pendingToken;
    }
    if (!cloudCommitted) {
      console.warn("[StateFile] Chứng từ đã lưu SQLite nhưng cloud chưa xác nhận; giữ pending marker để tự thử lại.");
      if (typeof showToast === "function") {
        showToast("Chứng từ đã lưu trên máy này và đang chờ đồng bộ sang máy khác.", "warning");
      }
    }
  } else if (pendingToken && typeof showToast === "function") {
    showToast("Chứng từ đã lưu trên máy này; cloud chưa kết nối nên sẽ tự đồng bộ lại.", "warning");
  }
  return cloudCommitted;
}

window.saveStateAndSyncVoucher = saveStateAndSyncVoucher;

async function waitForPushToComplete(maxWaitMs = 7000) {
  const startTime = Date.now();
  while (true) {
    const pushing = typeof isPushing !== 'undefined' && isPushing;
    const queued = typeof pushPending !== 'undefined' && pushPending;
    const pendingToken = typeof window.getPendingCloudWriteToken === 'function'
      ? window.getPendingCloudWriteToken()
      : '';
    if (!pushing && !queued && !pendingToken) break;
    if (Date.now() - startTime > maxWaitMs) {
      console.warn('[AutoSave] Hết thời gian chờ hàng đợi đồng bộ đám mây.');
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/**
 * Gọi từ main.js khi cửa sổ sắp đóng.
 * Đảm bảo dữ liệu được lưu localStorage VÀ đẩy lên Cloud (nếu kết nối).
 * Trả về Promise — main.js sẽ chờ resolve rồi mới destroy cửa sổ.
 */
async function autoSaveBeforeClose() {
  try {
    // 1. Hủy bỏ bộ đếm debounce để tránh push trùng lặp
    if (saveStateTimeout) {
      clearTimeout(saveStateTimeout);
      saveStateTimeout = null;
    }

    const wasDirty = saveStateIsDirty;

    // 2. Chạy đồng bộ ghi cache cục bộ lập tức (await IPC SQLite)
    await executeSaveState(true);

    // 3. Nếu Cloud đang kết nối VÀ có thay đổi cần đẩy -> đồng bộ lên Cloud
    // Guard the optional cloud engine so local persistence remains independent.
    if (typeof cloudSyncActive !== 'undefined' && cloudSyncActive && typeof supabaseClient !== 'undefined' && supabaseClient) {
      const alreadyPushing = typeof isPushing !== 'undefined' && isPushing;
      const pendingToken = typeof window.getPendingCloudWriteToken === 'function'
        ? window.getPendingCloudWriteToken()
        : '';
      
      if (wasDirty || pendingToken) {
        state._lastModified = Date.now();
        if (alreadyPushing) {
          pushPending = true;
        } else {
          await pushToCloud({ pendingToken: pendingToken || null });
        }
      }
      
      // Chờ cả push đang chạy, push đã xếp hàng và durable pending marker.
      await waitForPushToComplete(7000);
      console.log("[AutoSave] Đã đảm bảo tất cả dữ liệu được đẩy lên Cloud trước khi đóng.");
    } else {
      console.log("[AutoSave] Cloud không kết nối hoặc không có thay đổi mới, chỉ lưu cục bộ.");
    }
    return wasDirty;
  } catch (err) {
    console.error("[AutoSave] Lỗi khi lưu trước khi đóng:", err);
    return false;
  }
}
