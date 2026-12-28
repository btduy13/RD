/**
 * js/modules/auth.js
 * Quản lý tài khoản người dùng, Đăng nhập, Đăng xuất, Phân quyền sử dụng (RBAC) và CRUD người dùng.
 */

// Trạng thái phiên làm việc hiện tại
window.currentUser = null;
const AUTH_SESSION_KEY = "rd_accounting_auth_session";
let authBootSessionIdCache = null;

async function getAuthBootSessionId() {
  if (authBootSessionIdCache) return authBootSessionIdCache;
  try {
    if (window.electronAPI && typeof window.electronAPI.getBootSessionId === "function") {
      authBootSessionIdCache = await window.electronAPI.getBootSessionId();
      return authBootSessionIdCache;
    }
  } catch (err) {
    console.error("[Auth] Không thể đọc phiên khởi động máy:", err);
  }
  authBootSessionIdCache = "browser-session";
  return authBootSessionIdCache;
}

function readSavedAuthSession() {
  try {
    const raw = localStorage.getItem(AUTH_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.error("[Auth] Không thể đọc phiên đăng nhập:", err);
    return null;
  }
}

async function saveAuthSession(user) {
  if (!user || !user.username) return;
  try {
    const bootSessionId = await getAuthBootSessionId();
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({
      username: user.username,
      bootSessionId,
      savedAt: Date.now()
    }));
  } catch (err) {
    console.error("[Auth] Không thể lưu phiên đăng nhập:", err);
  }
}

function clearAuthSession() {
  try {
    localStorage.removeItem(AUTH_SESSION_KEY);
  } catch (err) {
    console.error("[Auth] Không thể xóa phiên đăng nhập:", err);
  }
}

// Mật khẩu lưu dạng "pbkdf2$<vòng lặp>$<salt base64>$<hash base64>" (PBKDF2-SHA256).
const PASSWORD_HASH_ITERATIONS = 150000;
const authB64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const authUnB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PASSWORD_HASH_ITERATIONS}$${authB64(salt)}$${authB64(await pbkdf2(password, salt, PASSWORD_HASH_ITERATIONS))}`;
}

function isPbkdf2Hash(value) {
  return typeof value === "string" && value.startsWith("pbkdf2$");
}

// Kiểm tra mật khẩu; tài khoản cũ còn mật khẩu thô được chuyển sang hash ngay khi đăng nhập đúng.
async function verifyUserPassword(user, password) {
  if (!user || !password) return false;
  if (isPbkdf2Hash(user.passwordHash)) {
    const [, iterations, salt, expected] = user.passwordHash.split("$");
    return authB64(await pbkdf2(password, authUnB64(salt), Number(iterations))) === expected;
  }
  if (typeof user.password !== "string" || user.password === "" || user.password !== password) return false;
  await hashStoredPassword(user);
  saveState();
  return true;
}

function isGuessablePassword(username, password) {
  const text = String(password).toLowerCase();
  return text === "admin" || text === String(username || "").toLowerCase();
}

// Đổi mật khẩu thô còn lưu từ bản cũ sang hash. Mật khẩu dễ đoán (vd. do bản cũ tự tạo lại) phải đổi ngay.
async function hashStoredPassword(user) {
  if (isPbkdf2Hash(user.passwordHash) || !user.password) return;
  if (isGuessablePassword(user.username, user.password)) user.mustChangePassword = true;
  user.passwordHash = await hashPassword(user.password);
  delete user.password;
}

// Quy tắc chung cho mọi chỗ đặt mật khẩu. Trả về lỗi, hoặc "" nếu dùng được.
const PASSWORD_MIN_LENGTH = 6;
function newPasswordProblem(username, password) {
  if (String(password).length < PASSWORD_MIN_LENGTH) return `Mật khẩu mới phải dài tối thiểu ${PASSWORD_MIN_LENGTH} ký tự.`;
  if (isGuessablePassword(username, password)) return "Mật khẩu mới không được trùng tên đăng nhập hoặc là \"admin\".";
  return "";
}

function isLastAdmin(username) {
  const admins = (state.users || []).filter(u => u.role === "admin");
  return admins.length === 1 && admins[0].username === username;
}

// Sửa tài khoản trong một bước, không chờ ở giữa: lần tải về từ cloud có thể thay cả state.users.
// password: hash đã tính xong. Trả về tài khoản đang dùng, hoặc null nếu không còn.
function updateAccount(username, { passwordHash, ...fields }) {
  const user = (state.users || []).find(u => u.username === username);
  if (!user) return null;
  Object.assign(user, fields);
  if (passwordHash) {
    user.passwordHash = passwordHash;
    delete user.password;
    delete user.mustChangePassword;
  }
  if (window.currentUser && window.currentUser.username === username) window.currentUser = user;
  return user;
}

// ===========================================================================
// TÀI KHOẢN TẬP TRUNG TRÊN SUPABASE (v7, xem docs/central-accounts-spec.md)
// ===========================================================================

// Máy đã thấy máy chủ v7 một lần thì ở chế độ tập trung luôn: chỉ bản nhớ có central: true mới đăng nhập được.
const CENTRAL_ACCOUNTS_KEY = "rd_accounting_central_accounts";
const ACCOUNT_SERVER_TIMEOUT_MS = 12000;
let accountServerRefused = false; // máy chủ không nhận mã bảo mật của máy này

function isCentralAccounts() {
  return localStorage.getItem(CENTRAL_ACCOUNTS_KEY) === "true" || (state.users || []).some(u => u.central);
}

// Tài khoản đăng nhập được trên máy này. Ở chế độ tập trung, tài khoản riêng cũ của máy bị bỏ qua.
function accountsOnThisMachine() {
  const users = state.users || [];
  return isCentralAccounts() ? users.filter(u => u.central) : users;
}

function isAccountServerConfigured() {
  return typeof cloudSyncSettings !== "undefined" && cloudSyncSettings.enabled !== false &&
    !!cloudSyncSettings.supabaseUrl && !!cloudSyncSettings.supabaseAnonKey;
}

// Client riêng cho đăng nhập, không lưu phiên: client đồng bộ trong cloud-sync.js phải luôn chạy bằng anon.
function createAccountClient() {
  if (typeof supabase === "undefined" || !supabase.createClient) throw new Error("Chưa tải được thư viện Supabase.");
  return supabase.createClient(cloudSyncSettings.supabaseUrl, cloudSyncSettings.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}

// status: "ok" (kèm account) | "invalid" | "locked" | "missing" (máy chủ chưa có v7) | "refused" (sai mã bảo mật)
// | "offline" (không hỏi được máy chủ).
async function callAccountRpc(client, name, args) {
  const { data, error } = await withTimeout(cloudSyncRpc(client, name, { p_workspace_id: cloudWorkspaceId, ...args }), ACCOUNT_SERVER_TIMEOUT_MS);
  const code = String(error && error.code || "");
  // Lời từ chối của rd_account_login là một giá trị trả về kèm mã 400; nếu máy chủ gửi nó với mã 200 thì vẫn phải
  // đọc được, kẻo mật khẩu vừa đặt lại bị coi là "mất mạng" và máy nhận mật khẩu cũ.
  const message = String(error && error.message || (data && !data.username && data.message) || "");
  // 42883 cũng xảy ra khi thiếu một hàm khác bên trong RPC, nên phải đúng tên RPC này.
  if (code === "PGRST202" || (code === "42883" && message.includes(name))) return { status: "missing" };
  accountServerRefused = message.includes("RD_WORKSPACE_SECRET_INVALID");
  if (accountServerRefused) return { status: "refused" };
  const status = message.includes("RD_ACCOUNT_INVALID") ? "invalid"
    : message.includes("RD_ACCOUNT_LOCKED") ? "locked"
    : !error && data && data.username ? "ok" : "offline";
  if (status === "offline") console.warn("[Auth] Máy chủ tài khoản trả lời không dùng được:", code, message);
  else localStorage.setItem(CENTRAL_ACCOUNTS_KEY, "true");
  return { status, account: data };
}

// Hỏi máy chủ có v7 không, bằng một tên trống nên không đụng tới tài khoản nào.
function probeAccountServer() {
  return callAccountRpc(createAccountClient(), "rd_account_login", { p_username: "", p_password: null });
}

function isWrongEmailLogin(error) {
  return /^(invalid_credentials|user_banned|email_not_confirmed|user_not_found)$/.test(error.code || "") ||
    /invalid login credentials|user is banned|email not confirmed/i.test(error.message || "");
}

// Chủ phần mềm: Supabase Authentication kiểm tra mật khẩu, rồi rd_account_session trả về dòng admin cùng email.
async function signInWithEmail(email, password) {
  const client = createAccountClient();
  const { error } = await withTimeout(client.auth.signInWithPassword({ email, password }), ACCOUNT_SERVER_TIMEOUT_MS);
  if (error) {
    if (isWrongEmailLogin(error)) {
      // Authentication có sẵn trên mọi máy chủ: máy chưa ở chế độ tập trung phải hỏi thêm máy chủ có v7 không.
      return isCentralAccounts() ? { status: "invalid" } : probeAccountServer();
    }
    return { status: isCentralAccounts() && error.status === 429 ? "locked" : "offline" };
  }
  try {
    return await callAccountRpc(client, "rd_account_session", {});
  } finally {
    try {
      await withTimeout(client.auth.signOut({ scope: "local" }), ACCOUNT_SERVER_TIMEOUT_MS);
    } catch (err) {
      console.warn("[Auth] Không đăng xuất được phiên Supabase tạm:", err && err.message);
    }
  }
}

async function askAccountServer(ask) {
  if (!isAccountServerConfigured()) return { status: "offline" };
  try {
    return await ask();
  } catch (err) {
    console.warn("[Auth] Không hỏi được máy chủ tài khoản:", err && err.message);
    return { status: "offline" };
  }
}

// Bản nhớ của admin chỉ khớp theo email: gõ tên thường trên máy chủ không bao giờ trúng admin.
function isRememberedAs(user, typed) {
  const key = typed.toLowerCase();
  return !!user.central && (key.includes("@") ? user.email === key : !user.email && user.username.toLowerCase() === key);
}

async function rememberCentralAccount(typed, password, account) {
  const copy = { username: account.username, name: account.name || account.username, role: account.role, central: true };
  if (typed.includes("@")) copy.email = typed.toLowerCase();
  if (account.no_password && !copy.email) copy.noPassword = true;
  else copy.passwordHash = await hashPassword(password);
  const replaced = u => u.username.toLowerCase() === copy.username.toLowerCase() || (copy.email && u.email === copy.email);
  state.users = [...(state.users || []).filter(u => !replaced(u)), copy];
  saveState();
  return copy;
}

function forgetCentralAccount(typed) {
  const kept = (state.users || []).filter(u => !isRememberedAs(u, typed));
  if (kept.length === (state.users || []).length) return;
  state.users = kept;
  saveState();
}

// Không hỏi được máy chủ: kiểm tra với bản nhớ của lần đăng nhập có mạng gần nhất.
async function signInRemembered(typed, password, serverStatus) {
  const find = () => (state.users || []).find(u => isRememberedAs(u, typed));
  const known = find();
  const verified = !!known && (known.noPassword || await verifyUserPassword(known, password));
  const user = verified && find(); // lần tải về xen giữa có thể đã thay cả state
  if (user) return completeLogin(user);
  if (known) return showLoginError("Tên đăng nhập hoặc mật khẩu không chính xác. Máy đang không hỏi được máy chủ nên chỉ nhận mật khẩu của lần đăng nhập có mạng gần nhất.");
  showLoginError(unknownOfflineMessage(serverStatus));
}

function unknownOfflineMessage(serverStatus) {
  if (!isAccountServerConfigured()) return "Máy này chưa kết nối máy chủ nên chưa đăng nhập được. Hãy dán mã kết nối.";
  if (serverStatus === "refused") return "Máy chủ không nhận mã bảo mật của máy này. Hãy dán lại mã kết nối.";
  if (serverStatus === "missing") return "Máy chủ không còn phần quản lý tài khoản. Hãy báo chủ phần mềm.";
  return "Không kết nối được máy chủ và máy này chưa từng đăng nhập tài khoản đó. Hãy kiểm tra mạng, mở lại phần mềm rồi thử lại.";
}

// Khởi chạy hệ thống Auth khi ứng dụng nạp xong dữ liệu
// Dùng khi khởi động: bảo đảm có tài khoản đăng nhập được.
function migrateAuthUsers() {
  if (isCentralAccounts()) return false;
  let migrated = false;
  if (!(state.users || []).length) {
    // CSDL trống: tạo admin/admin, bắt buộc đổi mật khẩu ở lần đăng nhập đầu.
    console.log('[Auth] CSDL chưa có tài khoản nào. Đang tạo tài khoản admin mặc định...');
    state.users = [{ username: "admin", password: "admin", name: "Administrator", role: "admin", mustChangePassword: true }];
    migrated = true;
  }
  // Tài khoản cũ không có mật khẩu: tạm dùng tên đăng nhập (hoặc "admin" cho kiểu hash cũ) và bắt đổi.
  state.users.forEach(u => {
    if (!u.password && !isPbkdf2Hash(u.passwordHash)) {
      u.password = u.passwordHash ? "admin" : u.username;
      delete u.passwordHash;
      u.mustChangePassword = true;
      migrated = true;
    }
  });
  if (migrated) saveState();
  return migrated;
}

// initApp đã nạp xong cấu hình cloud trước khi gọi hàm này.
async function initAuth() {
  // Máy chưa có tài khoản nào: chưa tạo admin/admin vội, chờ biết máy chủ có v7 không (submitLogin, submitConnectCode).
  if ((state.users || []).length) migrateAuthUsers();
  const users = accountsOnThisMachine();

  const savedSession = readSavedAuthSession();
  const bootSessionId = await getAuthBootSessionId();
  if (savedSession && savedSession.username && savedSession.bootSessionId === bootSessionId) {
    const savedUser = users.find(u => u.username && u.username.toLowerCase() === String(savedSession.username).toLowerCase());
    if (savedUser && !savedUser.mustChangePassword) {
      window.currentUser = savedUser;
      hideLoginOverlay();
      applyRolePermissions();
      return;
    }
    clearAuthSession();
  } else if (savedSession) {
    clearAuthSession();
  }

  // Hiển thị màn hình đăng nhập tiêu chuẩn
  showLoginForm();
}

// ===========================================================================
// GIAO DIỆN MÀN HÌNH ĐĂNG NHẬP OVERLAY
// ===========================================================================

// Ai cũng tới được màn hình này, nên chỉ cho dán mã khi máy không còn đường nào khác: có admin thì admin đổi mã
// trong Cài đặt; máy đã nối đúng máy chủ thì không cho trỏ sang máy chủ khác.
function canEnterConnectCode() {
  const accounts = accountsOnThisMachine();
  if (isAccountServerConfigured() && !accountServerRefused) return accounts.length === 0 && !isCentralAccounts();
  return !accounts.some(u => u.role === "admin");
}

function connectBoxHtml() {
  if (!canEnterConnectCode()) return "";
  const connected = isAccountServerConfigured() && !accountServerRefused;
  return `
      <details class="login-connect" style="margin-bottom: 16px;" ${connected ? "" : "open"}>
        <summary class="login-label" style="cursor: pointer; margin-bottom: 7px;">${connected ? "Dán lại mã kết nối" : "Dán mã kết nối do chủ phần mềm cấp"}</summary>
        <form class="login-form" onsubmit="submitConnectCode(event)">
          <div class="login-input-shell">
            <input type="password" id="login-connect-code" class="login-input" required placeholder="RDKN1..." aria-label="Mã kết nối" autocomplete="off" spellcheck="false">
          </div>
          <button type="submit" id="login-connect-btn" class="btn btn-secondary">Kết nối</button>
        </form>
      </details>`;
}

// Kết nối trước, rồi mới biết máy chủ có v7 hay còn dùng tài khoản riêng từng máy.
async function submitConnectCode(event) {
  if (event) event.preventDefault();
  if (loginInProgress || !canEnterConnectCode()) return;
  setLoginBusy(true);
  try {
    const problem = await connectCloudFromLogin(document.getElementById('login-connect-code').value);
    if (problem) return showLoginError(problem);
    const { status } = await askAccountServer(probeAccountServer);
    if (status === "missing") {
      const created = !(state.users || []).length && migrateAuthUsers();
      showLoginForm(created ? "Đã kết nối. Lần đầu đăng nhập bằng admin, mật khẩu admin, rồi đặt mật khẩu mới." : "Đã kết nối. Hãy đăng nhập.");
    } else if (status === "refused" || status === "offline") {
      showLoginForm();
      showLoginError(status === "refused" ? unknownOfflineMessage(status) : "Đã lưu mã nhưng chưa kết nối được máy chủ. Hãy kiểm tra mạng, mở lại phần mềm rồi thử lại.");
    } else {
      showLoginForm("Đã kết nối. Đăng nhập bằng tài khoản do chủ phần mềm cấp.");
    }
  } finally {
    setLoginBusy(false);
  }
}

function showLoginForm(notice = "Đăng nhập để tiếp tục phiên làm việc") {
  const overlay = document.getElementById('login-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  overlay.innerHTML = `
    <div class="login-card">
      <div class="login-header">
        <div class="login-logo-frame">
          <img src="logo.jpg" alt="Logo Rạng Đông" class="login-logo">
        </div>
        <span class="login-eyebrow">RD Accounting</span>
        <h2 class="login-title">Kế toán Rạng Đông</h2>
        <p class="login-subtitle">${escapeHtmlText(notice)}</p>
      </div>
      
      <div id="login-error" class="login-error-msg" style="display: none;"></div>
      <div id="login-connect-box">${connectBoxHtml()}</div>
      
      <form id="login-form-submit" class="login-form" onsubmit="submitLogin(event)">
        <div class="login-field">
          <label class="login-label" for="login-username">Tên đăng nhập</label>
          <div class="login-input-shell">
            <svg class="login-input-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.75 7.5a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.5 20.25a8.25 8.25 0 0115 0"></path>
            </svg>
            <input type="text" id="login-username" class="login-input" required placeholder="Nhập tên đăng nhập" autocomplete="username" autofocus>
          </div>
        </div>
        
        <div id="login-password-group" class="login-field">
          <label class="login-label" for="login-password">Mật khẩu</label>
          <div class="login-input-shell">
            <svg class="login-input-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16.5 10.5V7.75a4.5 4.5 0 00-9 0v2.75M6.75 10.5h10.5a1.5 1.5 0 011.5 1.5v6.25a1.5 1.5 0 01-1.5 1.5H6.75a1.5 1.5 0 01-1.5-1.5V12a1.5 1.5 0 011.5-1.5z"></path>
            </svg>
            <input type="password" id="login-password" class="login-input" placeholder="Nhập mật khẩu (nếu có)" autocomplete="current-password">
          </div>
        </div>
        
        <button type="submit" id="login-submit-btn" class="login-submit-btn">
          <span>Đăng nhập</span>
          <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3"></path>
          </svg>
        </button>
      </form>
    </div>
  `;
}

function hideLoginOverlay() {
  const overlay = document.getElementById('login-overlay');
  if (overlay) {
    overlay.style.display = 'none';
  }
}

function showLoginError(msg) {
  const el = document.getElementById('login-error');
  if (el) {
    el.textContent = msg;
    el.style.display = 'block';
  }
}

// Hỏi máy chủ mất vài giây khi mạng chậm: khóa nút để không gửi hai lần.
let loginInProgress = false;
function setLoginBusy(busy) {
  loginInProgress = busy;
  ['login-submit-btn', 'login-connect-btn'].forEach(id => {
    const button = document.getElementById(id);
    if (button) button.disabled = busy;
  });
}

// Xử lý sự kiện đăng nhập. Không tự tạo tài khoản.
async function submitLogin(event) {
  if (event) event.preventDefault();
  if (loginInProgress) return;

  const usernameEl = document.getElementById('login-username');
  const passwordEl = document.getElementById('login-password');
  if (!usernameEl) return;

  const username = usernameEl.value.trim();
  const password = passwordEl ? passwordEl.value : '';
  if (!username) return;
  if (username.includes("@") && !password) return showLoginError("Hãy nhập mật khẩu.");

  setLoginBusy(true);
  try {
    await signIn(username, password);
  } finally {
    setLoginBusy(false);
  }
}

async function signIn(username, password) {
  const server = await askAccountServer(() => username.includes("@")
    ? signInWithEmail(username, password)
    : callAccountRpc(createAccountClient(), "rd_account_login", { p_username: username, p_password: password || null }));
  if (server.status === "ok") return completeLogin(await rememberCentralAccount(username, password, server.account));
  if (server.status === "invalid") {
    forgetCentralAccount(username);
    return showLoginError("Tên đăng nhập hoặc mật khẩu không chính xác.");
  }
  if (server.status === "locked") return showLoginError("Tài khoản đang tạm khóa vì nhập sai nhiều lần. Hãy chờ vài phút rồi thử lại.");
  if (server.status === "refused") {
    const box = document.getElementById('login-connect-box');
    if (box) box.innerHTML = connectBoxHtml();
  }
  if (isCentralAccounts()) return signInRemembered(username, password, server.status);
  await signInLegacy(username, password, server.status);
}

// Máy chủ chưa có v7, hoặc máy chưa thấy v7 lần nào: tài khoản riêng của máy này.
async function signInLegacy(username, password, serverStatus) {
  const created = serverStatus === "missing" && !(state.users || []).length && migrateAuthUsers();
  if (!(state.users || []).length) return showLoginError(unknownOfflineMessage(serverStatus));

  const find = () => (state.users || []).find(u => u.username && u.username.toLowerCase() === username.toLowerCase());
  let user = find();
  let verified = await verifyUserPassword(user, password);
  // Tài khoản có thể vừa đổi ở máy khác trong lúc kiểm tra mật khẩu: xét lại trên bản mới nhất.
  for (let latest = find(); verified && latest !== user; latest = find()) {
    user = latest;
    verified = await verifyUserPassword(user, password);
  }
  if (!verified) {
    if (!user && isAccountServerConfigured() && serverStatus !== "missing") return showLoginError(unknownOfflineMessage(serverStatus));
    const tempHint = created || user && user.mustChangePassword && !isPbkdf2Hash(user.passwordHash)
      ? " Lần đăng nhập đầu sau khi cập nhật: mật khẩu tạm là tên đăng nhập (tài khoản admin mặc định: admin)." : "";
    showLoginError("Tên đăng nhập hoặc mật khẩu không chính xác." + tempHint);
    return;
  }
  if (user.mustChangePassword) {
    showForcedPasswordChange(user);
    return;
  }
  await completeLogin(user);
}

async function completeLogin(user) {
  window.currentUser = user;
  await saveAuthSession(user);
  hideLoginOverlay();
  applyRolePermissions();
  logUserAction("Đăng nhập", `Người dùng ${user.name} (${user.username}) đã đăng nhập thành công.`);
  if (typeof showToast === 'function') showToast(`Đăng nhập thành công! Chào mừng ${user.name}`, 'success');
}

// Mật khẩu mặc định/tạm: phải đặt mật khẩu mới trước khi vào phần mềm.
function showForcedPasswordChange(user) {
  const overlay = document.getElementById('login-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  overlay.innerHTML = `
    <div class="login-card">
      <div class="login-header">
        <h2 class="login-title">Đặt mật khẩu mới</h2>
        <p class="login-subtitle">Tài khoản ${escapeHtmlText(user.username)} đang dùng mật khẩu tạm. Hãy đặt mật khẩu mới.</p>
      </div>
      <div id="login-error" class="login-error-msg" style="display: none;"></div>
      <form class="login-form" id="forced-password-form">
        <div class="login-field">
          <label class="login-label" for="forced-pwd-new">Mật khẩu mới</label>
          <input type="password" id="forced-pwd-new" class="login-input" required minlength="6" autocomplete="new-password">
        </div>
        <div class="login-field">
          <label class="login-label" for="forced-pwd-confirm">Nhập lại mật khẩu mới</label>
          <input type="password" id="forced-pwd-confirm" class="login-input" required minlength="6" autocomplete="new-password">
        </div>
        <button type="submit" class="login-submit-btn"><span>Lưu và đăng nhập</span></button>
      </form>
    </div>
  `;
  document.getElementById('forced-password-form').addEventListener('submit', async event => {
    event.preventDefault();
    const next = document.getElementById('forced-pwd-new').value;
    const problem = newPasswordProblem(user.username, next);
    if (problem) return showLoginError(problem);
    if (next !== document.getElementById('forced-pwd-confirm').value) return showLoginError("Mật khẩu xác nhận không trùng khớp.");
    if (await verifyUserPassword(user, next)) return showLoginError("Mật khẩu mới phải khác mật khẩu tạm.");
    const passwordHash = await hashPassword(next);
    const updated = updateAccount(user.username, { passwordHash });
    if (!updated) return showLoginError("Tài khoản này đã bị xóa.");
    await publishAccountChange(updated, ["password"]);
    saveState();
    const signedIn = state.users.find(u => u.username === user.username);
    if (!signedIn || signedIn.passwordHash !== passwordHash) return showLoginError("Tài khoản vừa thay đổi ở máy khác. Hãy đăng nhập lại.");
    await completeLogin(signedIn);
  });
}

async function confirmLogoutUser() {
  const ok = typeof showConfirmModal === "function"
    ? await showConfirmModal({ title: "Đăng xuất", message: "Bạn muốn đăng xuất khỏi phần mềm?", confirmText: "Đăng xuất", cancelText: "Ở lại", type: "danger" })
    : true;
  if (ok) logoutUser();
}
window.confirmLogoutUser = confirmLogoutUser;

function logoutUser() {
  if (window.currentUser) {
    // Ghi nhật ký đăng xuất mấu chốt
    logUserAction("Đăng xuất", `Người dùng ${window.currentUser.name} (${window.currentUser.username}) đã đăng xuất.`);
  }
  window.currentUser = null;
  clearAuthSession();
  showLoginForm();
  applyRolePermissions();
  if (typeof showToast === 'function') {
    showToast("Đã đăng xuất khỏi hệ thống.", "info");
  }
}

// ===========================================================================
// THIẾT LẬP VÀ ÁP DỤNG QUYỀN HẠN (RBAC)
// ===========================================================================

function applyRolePermissions() {
  const role = window.currentUser ? window.currentUser.role : 'viewer';
  console.log(`[Auth] Đang áp dụng phân quyền cho vai trò: ${role}`);
  
  // 1. Gắn các class vai trò vào body để xử lý CSS Selector
  document.body.classList.remove('role-admin', 'role-accountant', 'role-viewer');
  document.body.classList.add(`role-${role}`);
  
  // 2. Hiển thị thông tin người dùng lên Header
  const userInfoDisplay = document.getElementById('user-info-display');
  if (userInfoDisplay) {
    if (window.currentUser) {
      const roleName = role === 'admin' ? 'Quản trị' : (role === 'accountant' ? 'Kế toán' : 'Xem');
      // Menu người dùng: "Đổi mật khẩu" và "Đăng xuất" nằm trong menu thả xuống thay vì hai link
      // chữ nhỏ cạnh tên (dễ bấm nhầm Thoát).
      const esc = v => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      userInfoDisplay.innerHTML = `
        <details class="user-menu">
          <summary class="user-menu-trigger" aria-label="Tài khoản">
            <span class="chip-dot" style="background-color: var(--color-primary);"></span>
            <span>${esc(window.currentUser.name)} (${roleName})</span>
            <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
          </summary>
          <div class="user-menu-list" role="menu">
            ${isCentralAccounts() ? "" : `<button type="button" role="menuitem" onclick="this.closest('details').open=false; showChangePasswordModal()">Đổi mật khẩu</button>`}
            <button type="button" role="menuitem" class="user-menu-danger" onclick="this.closest('details').open=false; confirmLogoutUser()">Đăng xuất</button>
          </div>
        </details>
      `;
      userInfoDisplay.style.display = 'inline-flex';
      // Toast góc phải trên (z-index cao hơn header) nằm đè lên menu thả xuống ngay sau khi đăng nhập
      // — mở menu thì đóng các toast đang hiện để bấm được "Đăng xuất".
      const userMenu = userInfoDisplay.querySelector('details.user-menu');
      if (userMenu) {
        userMenu.addEventListener('toggle', () => {
          if (userMenu.open) document.querySelectorAll('.toast-container .toast').forEach(t => t.remove());
        });
      }
    } else {
      userInfoDisplay.style.display = 'none';
    }
  }
  
  // 3. Tải danh sách người dùng lên bảng UI nếu là admin
  if (role === 'admin') {
    renderUserListTable();
    if (typeof renderActivityLogTable === 'function') {
      renderActivityLogTable();
    }
  }
}

// ===========================================================================
// QUẢN LÝ NGƯỜI DÙNG (CHỈ DÀNH CHO ADMIN)
// ===========================================================================

function renderUserListTable() {
  const tbody = document.getElementById('user-list-tbody');
  if (!tbody) return;
  
  // Tài khoản tập trung: chỉ xem danh sách máy này đã nhớ.
  const central = isCentralAccounts();
  ['user-management-actions', 'account-sharing-status', 'user-list-actions-heading'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = central ? 'none' : '';
  });
  const note = document.getElementById('user-management-note');
  if (note && central) note.textContent = "Tài khoản do chủ phần mềm quản lý trên máy chủ. Dưới đây là các tài khoản máy này đã nhớ.";
  const sharing = document.getElementById('account-sharing-status');
  if (sharing && !central) sharing.textContent = accountSharingStatus().text;
  
  const users = accountsOnThisMachine();
  if (users.length === 0) {
    renderEmptyState(tbody, 4, 'Không có dữ liệu người dùng', 'Thêm tài khoản người dùng trong phần quản lý');
    return;
  }
  
  let html = '';
  users.forEach(u => {
    const roleText = u.role === 'admin' ? 'Quản trị viên' : (u.role === 'accountant' ? 'Kế toán' : 'Người xem báo cáo');
    const isSelf = window.currentUser && window.currentUser.username === u.username;
    
    html += `
      <tr>
        <td style="font-weight: 600; color: var(--text-primary);">${escapeHtmlText(u.name)}</td>
        <td><code>${escapeHtmlText(u.username)}</code></td>
        <td><span class="badge badge-${u.role === 'admin' ? 'danger' : (u.role === 'accountant' ? 'success' : 'info')}">${roleText}</span></td>
        ${central ? "" : `<td>
          <button class="btn btn-secondary btn-sm" onclick="showEditUserModal(${escapeHtmlText(JSON.stringify(u.username))})" style="padding: 2px 8px; font-size: 11px;">
            Sửa
          </button>
          ${!isSelf ? `
            <button class="btn btn-danger btn-sm" onclick="deleteUser(${escapeHtmlText(JSON.stringify(u.username))})" style="padding: 2px 8px; font-size: 11px; margin-left: 4px;">
              Xóa
            </button>
          ` : ''}
        </td>`}
      </tr>
    `;
  });
  
  tbody.innerHTML = html;
}

// Hiển thị modal thêm người dùng mới
function showAddUserModal() {
  document.getElementById('user-modal-title').textContent = "Thêm người dùng mới";
  document.getElementById('user-edit-username').value = "";
  document.getElementById('user-edit-username').disabled = false;
  document.getElementById('user-edit-name').value = "";
  document.getElementById('user-edit-password').value = "";
  document.getElementById('user-edit-password').placeholder = "Nhập mật khẩu...";
  document.getElementById('user-edit-role').value = "accountant";
  document.getElementById('user-edit-mode').value = "add";
  
  openModal('modal-edit-user');
}

// Giá trị lúc mở form: khi lưu chỉ gửi phần người dùng thật sự sửa, vì máy khác có thể đã đổi phần còn lại.
let editedAccount = null;

// Hiển thị modal sửa thông tin người dùng
function showEditUserModal(username) {
  const users = state.users || [];
  const user = users.find(u => u.username === username);
  if (!user) return;
  
  document.getElementById('user-modal-title').textContent = `Chỉnh sửa: ${user.name}`;
  document.getElementById('user-edit-username').value = user.username;
  document.getElementById('user-edit-username').disabled = true;
  document.getElementById('user-edit-name').value = user.name;
  document.getElementById('user-edit-password').value = "";
  document.getElementById('user-edit-password').placeholder = "Để trống nếu không đổi mật khẩu";
  document.getElementById('user-edit-role').value = user.role;
  document.getElementById('user-edit-mode').value = "edit";
  editedAccount = { username: user.username, name: user.name, role: user.role };
  
  openModal('modal-edit-user');
}

// Lưu người dùng (Cả Add và Edit)
function isAdminForUsers() {
  if (isCentralAccounts()) {
    if (typeof showToast === "function") showToast("Tài khoản do chủ phần mềm quản lý trên máy chủ.", "warning");
    return false;
  }
  if (window.currentUser && window.currentUser.role === "admin") return true;
  if (typeof showToast === "function") showToast("Chỉ quản trị viên được quản lý tài khoản.", "danger");
  return false;
}

async function saveUserFromModal() {
  if (!isAdminForUsers()) return;
  const mode = document.getElementById('user-edit-mode').value;
  const username = document.getElementById('user-edit-username').value.trim();
  const name = document.getElementById('user-edit-name').value.trim();
  const password = document.getElementById('user-edit-password').value;
  const role = document.getElementById('user-edit-role').value;
  
  if (!username || !name) {
    alert("Vui lòng nhập đầy đủ Tên đăng nhập và Họ tên.");
    return;
  }
  
  state.users = state.users || [];
  const passwordProblem = password ? newPasswordProblem(username, password) : "";
  if (passwordProblem) {
    alert(passwordProblem);
    return;
  }
  let sharing;
  
  if (mode === "add") {
    if (state.users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      alert("Tên đăng nhập đã tồn tại trên hệ thống.");
      return;
    }
    if (!password) {
      alert("Vui lòng nhập mật khẩu cho tài khoản mới.");
      return;
    }
    
    const newUser = { username, name, role, passwordHash: await hashPassword(password) };
    state.users.push(newUser);
    sharing = await publishAccountChange(newUser, ["life", "name", "role", "password"]);
    
    logUserAction("Thêm tài khoản", `Đã tạo tài khoản mới: ${username} (${name}), vai trò: ${role}`);
  } else {
    if (role !== "admin" && isLastAdmin(username)) {
      alert("Đây là quản trị viên cuối cùng nên không thể hạ quyền.");
      return;
    }
    const passwordHash = password ? await hashPassword(password) : "";
    const opened = editedAccount && editedAccount.username === username ? editedAccount : {};
    const changes = {};
    if (name !== opened.name) changes.name = name;
    if (role !== opened.role) changes.role = role;
    const user = updateAccount(username, { ...changes, passwordHash });
    if (!user) {
      alert("Tài khoản này vừa bị xóa ở máy khác.");
      return;
    }
    const groups = [...Object.keys(changes), ...(passwordHash ? ["password"] : [])];
    if (window.currentUser === user) saveAuthSession(user);
    sharing = await publishAccountChange(user, groups);
    
    logUserAction("Sửa tài khoản", `Đã cập nhật tài khoản: ${username} (${name})`);
  }
  
  saveState();
  closeModal('modal-edit-user');
  applyRolePermissions();
  if (typeof showToast === 'function') {
    showToast(`Đã cập nhật tài khoản ${sharing === "shared" ? "cho mọi máy" : "trên máy này"}.`, "success");
  }
}

// Xóa tài khoản người dùng
async function deleteUser(username) {
  if (!isAdminForUsers()) return;
  if (window.currentUser && window.currentUser.username === username) {
    alert("Không thể tự xóa tài khoản của chính mình khi đang đăng nhập.");
    return;
  }
  
  const ok = await showConfirmModal({
    title: "Xác nhận xóa tài khoản",
    message: `Bạn có chắc chắn muốn xóa tài khoản "${username}" không?`,
    confirmText: "Xóa tài khoản",
    cancelText: "Hủy bỏ",
    type: "danger"
  });
  if (!ok || !isAdminForUsers()) return;
  if (isLastAdmin(username)) {
    alert("Đây là quản trị viên cuối cùng nên không thể xóa.");
    return;
  }

  state.users = (state.users || []).filter(u => u.username !== username);
  const sharing = await publishAccountChange({ username, removed: true }, ["life"]);
  saveState();
  logUserAction("Xóa tài khoản", `Đã xóa tài khoản nhân viên: ${username}`);
  applyRolePermissions();
  if (typeof showToast === 'function') {
    showToast(`Đã xóa tài khoản ${sharing === "shared" ? "trên mọi máy" : "trên máy này"}.`, "success");
  }
}

// ===========================================================================
// ĐỔI MẬT KHẨU CÁ NHÂN & NHẬT KÝ HOẠT ĐỘNG MẤU CHỐT (AUDIT LOG)
// ===========================================================================

// Đổi mật khẩu cá nhân
function showChangePasswordModal() {
  if (isCentralAccounts()) return;
  const errDiv = document.getElementById('change-pwd-error');
  if (errDiv) errDiv.style.display = 'none';
  
  document.getElementById('change-pwd-current').value = '';
  document.getElementById('change-pwd-new').value = '';
  document.getElementById('change-pwd-confirm').value = '';
  
  openModal('modal-change-password');
}

async function submitChangePassword() {
  if (isCentralAccounts()) return;
  const currentPassword = document.getElementById('change-pwd-current').value;
  const newPassword = document.getElementById('change-pwd-new').value;
  const confirmPassword = document.getElementById('change-pwd-confirm').value;
  const errDiv = document.getElementById('change-pwd-error');
  
  if (!currentPassword || !newPassword || !confirmPassword) {
    if (errDiv) {
      errDiv.textContent = 'Vui lòng điền đầy đủ các trường.';
      errDiv.style.display = 'block';
    }
    return;
  }
  
  if (!window.currentUser) return;
  
  if (!(await verifyUserPassword(window.currentUser, currentPassword))) {
    if (errDiv) {
      errDiv.textContent = 'Mật khẩu hiện tại không chính xác.';
      errDiv.style.display = 'block';
    }
    return;
  }
  
  const problem = newPasswordProblem(window.currentUser.username, newPassword);
  if (problem) {
    if (errDiv) {
      errDiv.textContent = problem;
      errDiv.style.display = 'block';
    }
    return;
  }
  
  if (newPassword !== confirmPassword) {
    if (errDiv) {
      errDiv.textContent = 'Mật khẩu xác nhận không trùng khớp.';
      errDiv.style.display = 'block';
    }
    return;
  }
  
  const passwordHash = await hashPassword(newPassword);
  const user = window.currentUser && updateAccount(window.currentUser.username, { passwordHash });
  if (user) {
    const sharing = await publishAccountChange(user, ["password"]);
    saveState();
    if (!window.currentUser) return; // tài khoản đã bị xóa ở máy khác
    logUserAction("Đổi mật khẩu", `Đã tự thay đổi mật khẩu của tài khoản: ${window.currentUser.username}`);
    
    closeModal('modal-change-password');
    if (typeof showToast === 'function') {
      showToast(`Đã đổi mật khẩu ${sharing === "shared" ? "cho mọi máy" : "trên máy này"}.`, "success");
    }
  }
}

// Ghi nhật ký hoạt động
function logUserAction(actionType, description) {
  if (!window.currentUser) return;
  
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
  
  saveState();
}

// Nạp nhật ký lên bảng UI
function renderActivityLogTable() {
  const tbody = document.getElementById('activity-log-tbody');
  if (!tbody) return;
  
  const logs = state.actionLogs || [];
  if (logs.length === 0) {
    renderEmptyState(tbody, 5, 'Không có hoạt động nào được ghi nhận', 'Nhật ký sẽ cập nhật khi có thao tác trên hệ thống');
    return;
  }
  
  let html = '';
  logs.forEach(log => {
    const formattedTime = formatDateAndTime(log.timestamp);
    html += `
      <tr>
        <td style="color: var(--text-secondary);">${formattedTime}</td>
        <td><code>${escapeHtmlText(log.username)}</code></td>
        <td style="font-weight: 500;">${escapeHtmlText(log.name)}</td>
        <td><span class="badge badge-info" style="font-weight: 600;">${escapeHtmlText(log.action)}</span></td>
        <td style="color: var(--text-primary);">${escapeHtmlText(log.description)}</td>
      </tr>
    `;
  });
  tbody.innerHTML = html;
}

function formatDateAndTime(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Tự động gắn nhãn vai trò dựa trên văn bản và hành động
function autoTagRoleButtons() {
  const writeKeywords = ["lập", "thêm", "sửa", "xóa", "nhập excel", "lưu", "ghi sổ", "bỏ ghi", "trộn", "revert"];
  const adminKeywords = ["sao lưu", "khôi phục", "tính lại", "cấu hình", "thiết lập", "reset", "đồng bộ lại"];

  // Lọc "chưa gắn nhãn" đặt thẳng trong bộ chọn, thay cho câu lệnh thoát sớm ở đầu vòng lặp: cùng một tập
  // phần tử, cùng thứ tự tài liệu, nhưng không dựng danh sách 1.069 nút rồi bỏ đi quá nửa mỗi lần DOM đổi.
  // Quan sát viên này chạy ~113 lần trong lúc mở app, nên phần bỏ đi ấy là phần lớn chi phí của nó.
  document.querySelectorAll(
    "button:not([data-role-required]), a.btn:not([data-role-required]), .btn:not([data-role-required]), .icon-btn:not([data-role-required])"
  ).forEach(btn => {
    const text = (btn.innerText || btn.textContent || "").toLowerCase().trim();
    const onclick = (btn.getAttribute("onclick") || "").toLowerCase();

    const isAdmin = adminKeywords.some(kw => text.includes(kw)) ||
                    onclick.includes("recalibrate") ||
                    (onclick.includes("reset") && !onclick.includes("form")) ||
                    onclick.includes("backup");
                    
    if (isAdmin) {
      btn.setAttribute("data-role-required", "admin");
      return;
    }

    const isWrite = writeKeywords.some(kw => text.includes(kw)) ||
                    onclick.includes("showadd") ||
                    onclick.includes("delete") ||
                    onclick.includes("edit") ||
                    onclick.includes("import") ||
                    onclick.includes("save") ||
                    onclick.includes("submit");
                    
    if (isWrite) {
      if (text.includes("đóng") || text.includes("hủy") || onclick.includes("closemodal")) {
        return;
      }
      btn.setAttribute("data-role-required", "write");
    }
  });
}

// Gắn nhãn khi DOM thay đổi (modal/bảng vừa render) thay vì quét mỗi giây.
autoTagRoleButtons();
if (typeof MutationObserver === "function") {
  new MutationObserver(autoTagRoleButtons).observe(document.body, { childList: true, subtree: true });
}

// Đăng ký toàn cục các hàm để HTML onclick có thể gọi
window.initAuth = initAuth;
window.submitLogin = submitLogin;
window.submitConnectCode = submitConnectCode;
window.hashPassword = hashPassword;
window.verifyUserPassword = verifyUserPassword;
window.logoutUser = logoutUser;
window.showAddUserModal = showAddUserModal;
window.showEditUserModal = showEditUserModal;
window.saveUserFromModal = saveUserFromModal;
window.deleteUser = deleteUser;
window.autoTagRoleButtons = autoTagRoleButtons;
window.showChangePasswordModal = showChangePasswordModal;
window.submitChangePassword = submitChangePassword;
window.logUserAction = logUserAction;
window.renderActivityLogTable = renderActivityLogTable;
