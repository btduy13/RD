/**
 * js/modules/account-vault.js
 * Tài khoản dùng chung cho mọi máy. state.users không bao giờ lên cloud; chỉ state.accountVault
 * (danh sách tài khoản mã hóa AES-GCM bằng mã bảo mật workspace) được đồng bộ như một trường cài đặt.
 * Khi đã có vault thì vault là nguồn đúng, state.users chỉ là bản mở ra trên máy này.
 */

const ACCOUNT_VAULT_MIN_SECRET = 12;
// Mỗi nhóm có mốc thời gian riêng trong account.at: máy chưa kịp nhận thay đổi mà đổi mật khẩu thì không
// kéo theo quyền cũ hay làm sống lại tài khoản đã xóa.
const ACCOUNT_VAULT_GROUPS = {
  life: ["removed"],
  name: ["name"],
  role: ["role", "wasAdmin"],
  password: ["passwordHash", "mustChangePassword"]
};
const ACCOUNT_VAULT_CHECKED_KEY = "rd_account_vault_checked";
const accountVaultKeys = new Map();
let accountVaultQueue = Promise.resolve();
let accountPublishesWaiting = 0;
let accountVaultLocked = false; // vault trên cloud không mở được bằng mã của máy này

const accountKey = username => String(username || "").trim().toLowerCase();

function accountVaultSecret() {
  return String(typeof cloudSyncSettings !== "undefined" && cloudSyncSettings && cloudSyncSettings.workspaceSecret || "").trim();
}

// Niêm phong và mở vault chạy bất đồng bộ: xếp hàng để hai thao tác không ghi đè nhau.
function accountVaultExclusive(task) {
  const run = accountVaultQueue.then(task);
  accountVaultQueue = run.catch(() => {});
  return run;
}

async function accountVaultKey(secret) {
  const id = `${cloudWorkspaceId}|${secret}`;
  if (!accountVaultKeys.has(id)) {
    const bits = await pbkdf2(secret, new TextEncoder().encode(`rd-account-vault|${cloudWorkspaceId}`), PASSWORD_HASH_ITERATIONS);
    accountVaultKeys.set(id, await crypto.subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt", "decrypt"]));
  }
  return accountVaultKeys.get(id);
}

// book = { resetAt, accounts }. resetAt là lần gần nhất có máy được chọn làm chuẩn.
async function sealAccounts(book, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await accountVaultKey(secret), new TextEncoder().encode(JSON.stringify(book)));
  // Từng khối nhỏ: authB64 trải mảng thành tham số nên không dùng được cho dữ liệu dài.
  let text = "";
  new Uint8Array(data).forEach(byte => { text += String.fromCharCode(byte); });
  return { v: 1, iv: authB64(iv), data: btoa(text) };
}

// null = sai mã hoặc dữ liệu hỏng.
async function openAccounts(vault, secret) {
  if (!vault || !secret) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: authUnB64(vault.iv) }, await accountVaultKey(secret), authUnB64(vault.data));
    const book = JSON.parse(new TextDecoder().decode(plain));
    return book && Array.isArray(book.accounts) ? book : null;
  } catch (err) {
    return null;
  }
}

const accountStamp = (account, group) => Number(account && account.at && account.at[group]) || 0;

function accountRecord(source) {
  const record = { username: source.username };
  Object.values(ACCOUNT_VAULT_GROUPS).flat().forEach(field => { if (source[field]) record[field] = source[field]; });
  record.at = {};
  Object.keys(ACCOUNT_VAULT_GROUPS).forEach(group => { record.at[group] = accountStamp(source, group); });
  return record;
}

// Với từng nhóm, bản sửa sau thắng. Trùng mốc thì so nội dung để mọi máy chọn giống nhau.
function mergeAccount(a, b) {
  const merged = { username: a.username < b.username ? a.username : b.username, at: {} };
  Object.entries(ACCOUNT_VAULT_GROUPS).forEach(([group, fields]) => {
    const value = account => JSON.stringify(fields.map(field => account[field] || null));
    const newer = accountStamp(b, group) - accountStamp(a, group);
    const winner = newer > 0 || (newer === 0 && value(b) > value(a)) ? b : a;
    fields.forEach(field => { if (winner[field]) merged[field] = winner[field]; });
    merged.at[group] = accountStamp(winner, group);
  });
  return accountRecord(merged);
}

function mergeAccounts(...lists) {
  const byKey = new Map();
  lists.flat().forEach(item => {
    const key = accountKey(item.username);
    byKey.set(key, byKey.has(key) ? mergeAccount(byKey.get(key), item) : accountRecord(item));
  });
  return [...byKey.keys()].sort().map(key => byKey.get(key));
}

// Hai quản trị viên cùng gỡ nhau ở hai máy thì không còn ai quản trị: giữ lại người bị gỡ sau cùng.
function keepOneAdmin(accounts) {
  if (accounts.some(a => a.role === "admin" && !a.removed)) return accounts;
  const lostAt = a => Math.max(accountStamp(a, "life"), accountStamp(a, "role"));
  const last = accounts.filter(a => a.passwordHash && (a.role === "admin" || a.wasAdmin)).sort((a, b) => lostAt(b) - lostAt(a))[0];
  if (!last) return accounts;
  const stamp = lostAt(last) + 1;
  const { removed, wasAdmin, ...kept } = last;
  return accounts.map(a => a === last ? accountRecord({ ...kept, role: "admin", at: { ...last.at, life: stamp, role: stamp } }) : a);
}

// Danh sách của lần chọn máy chuẩn mới nhất thay các danh sách trước đó. Từ danh sách cũ chỉ lấy việc làm sau
// lần chọn ấy (máy chưa kịp nhận): mốc của tài khoản có sẵn tự quyết định, tài khoản lạ phải được thêm sau đó.
function mergeAccountBooks(books) {
  const resetAt = Math.max(...books.map(book => Number(book.resetAt) || 0));
  const isCurrent = book => (Number(book.resetAt) || 0) === resetAt;
  const current = mergeAccounts(...books.filter(isCurrent).map(book => book.accounts));
  const known = new Set(current.map(a => accountKey(a.username)));
  const late = books.filter(book => !isCurrent(book)).flatMap(book => book.accounts)
    .filter(a => known.has(accountKey(a.username)) || accountStamp(a, "life") > resetAt);
  return { resetAt, accounts: keepOneAdmin(mergeAccounts(current, late)) };
}

const sameAccounts = (a, b) => JSON.stringify(mergeAccounts(a)) === JSON.stringify(mergeAccounts(b));
const sameBook = (a, b) => (Number(a.resetAt) || 0) === (Number(b.resetAt) || 0) && sameAccounts(a.accounts, b.accounts);

// Đưa danh sách trong vault vào máy này. Trả về true nếu có thay đổi.
function applySharedAccounts(accounts) {
  if (isCentralAccounts()) return false; // tài khoản lấy từ máy chủ, vault cũ không được ghi đè
  const next = accounts.filter(a => !a.removed && a.passwordHash).map(accountRecord);
  if (next.length === 0) return false;
  const before = state.users || [];
  const changed = !sameAccounts(before, next) || before.some(u => u.password);
  if (changed) {
    state.users = next;
    const gone = before.filter(u => !next.some(n => accountKey(n.username) === accountKey(u.username)));
    if (gone.length > 0) {
      state.actionLogs = [{
        timestamp: Date.now(), username: "he-thong", name: "Hệ thống", action: "Đồng bộ tài khoản",
        description: `Bỏ khỏi máy này vì không có trong danh sách dùng chung: ${gone.map(u => u.username).join(", ")}`
      }, ...(state.actionLogs || [])].slice(0, 1000);
    }
  }

  // Cả khi danh sách không đổi: người dùng có thể vừa đăng nhập bằng bản ghi cũ.
  const current = window.currentUser;
  if (current) {
    const fresh = state.users.find(u => accountKey(u.username) === accountKey(current.username));
    if (!fresh || fresh.passwordHash !== current.passwordHash) {
      logoutUser();
      showToast(fresh ? "Mật khẩu của bạn đã đổi ở máy khác. Hãy đăng nhập lại bằng mật khẩu mới." : "Tài khoản này đã bị xóa ở máy khác.", "warning");
    } else if (fresh !== current) {
      window.currentUser = fresh;
      applyRolePermissions();
    }
  }
  return changed;
}

// Ghi vào vault đúng các nhóm vừa sửa ("life", "name", "role", "password"). Nơi gọi đã sửa state.users và
// tự saveState. "shared" = mọi máy sẽ nhận; "local" = chỉ máy này.
function publishAccountChange(account, groups) {
  const change = accountRecord(account);
  accountPublishesWaiting++;
  return accountVaultExclusive(async () => {
    accountPublishesWaiting--;
    if (!state.accountVault) return "local";
    const secret = accountVaultSecret();
    const book = await openAccounts(state.accountVault, secret);
    if (!book) {
      showToast("Máy này thiếu mã bảo mật đúng nên thay đổi tài khoản chỉ áp dụng trên máy này.", "warning");
      return "local";
    }
    const previous = book.accounts.find(a => accountKey(a.username) === accountKey(change.username));
    if (!previous && !groups.includes("life")) {
      // Tài khoản vừa bị bỏ bởi lần tải về xen giữa: không tạo lại từ một lần đổi mật khẩu.
      applySharedAccounts(book.accounts);
      return "local";
    }
    const stamp = Math.max(Date.now(), ...Object.values(previous ? previous.at : {}).map(at => at + 1));
    const next = previous ? { ...previous, at: { ...previous.at } } : { username: change.username, at: {} };
    groups.forEach(group => {
      ACCOUNT_VAULT_GROUPS[group].forEach(field => { next[field] = change[field]; });
      next.at[group] = stamp;
    });
    if (groups.includes("role") && next.role !== "admin") next.wasAdmin = !!previous && previous.role === "admin";
    const others = book.accounts.filter(a => a !== previous);
    const merged = { resetAt: book.resetAt, accounts: keepOneAdmin(mergeAccounts(others, [next])) };
    // Đợi xong mới gán: lần tải về xen giữa có thể đã thay cả đối tượng state.
    const sealed = await sealAccounts(merged, secret);
    state.accountVault = sealed;
    applySharedAccounts(merged.accounts);
    return "shared";
  });
}

// Sau mỗi lần tải về. vaultBefore là vault của máy ngay trước khi ghép, vì phép ghép cài đặt chọn cả cục một bên.
function reconcileSharedAccounts(vaultBefore, cloudVault) {
  return accountVaultExclusive(async () => {
    const nothing = { changed: false, push: false };
    if (isCentralAccounts()) return nothing;
    const secret = accountVaultSecret();
    if (!secret || !(vaultBefore || cloudVault || state.accountVault)) return nothing;

    const cloudBook = await openAccounts(cloudVault, secret);
    const mine = (await Promise.all([vaultBefore, state.accountVault].map(v => openAccounts(v, secret)))).filter(Boolean);
    if ((cloudVault && !cloudBook) || (!cloudBook && mine.length === 0)) {
      if (!accountVaultLocked) showToast("Mã bảo mật của máy này không mở được danh sách tài khoản dùng chung. Hãy nhập lại mã.", "danger");
      accountVaultLocked = true;
      return nothing;
    }
    accountVaultLocked = false;

    const merged = mergeAccountBooks(cloudBook ? [...mine, cloudBook] : mine);
    const push = !cloudBook || !sameBook(merged, cloudBook);
    const previousVault = state.accountVault;
    let vault = cloudVault;
    if (push) {
      // Giữ vault đang có nếu nội dung đã đúng: IV ngẫu nhiên làm mỗi lần niêm phong ra một chuỗi khác.
      vault = state.accountVault;
      const current = await openAccounts(vault, secret);
      if (!current || !sameBook(current, merged)) vault = await sealAccounts(merged, secret);
    }
    state.accountVault = vault;
    // Còn thay đổi đang chờ ghi vào vault thì để lần ghi đó áp dụng danh sách, kẻo mật khẩu vừa đổi bị coi là cũ.
    const changed = (accountPublishesWaiting === 0 && applySharedAccounts(merged.accounts)) || JSON.stringify(previousVault) !== JSON.stringify(state.accountVault);
    return { changed, push };
  });
}

// Quản trị viên chọn máy này làm chuẩn: danh sách ở đây thay danh sách trên mọi máy.
async function shareAccountsToAllStations() {
  if (!isAdminForUsers()) return false;
  const secret = accountVaultSecret();
  if (secret.length < ACCOUNT_VAULT_MIN_SECRET) {
    showToast(`Cần mã bảo mật dài ít nhất ${ACCOUNT_VAULT_MIN_SECRET} ký tự trong phần Đồng bộ đám mây trước khi dùng chung tài khoản.`, "danger");
    return false;
  }
  const ok = await showConfirmModal({
    title: "Dùng tài khoản máy này cho mọi máy",
    message: "Tài khoản, quyền và mật khẩu trên máy này sẽ thay thế ở mọi máy khác. Tài khoản chỉ có ở máy khác sẽ bị bỏ. Tiếp tục?",
    confirmText: "Dùng cho mọi máy", cancelText: "Hủy bỏ", type: "danger"
  });
  if (!ok || !isAdminForUsers()) return false;

  const shared = await accountVaultExclusive(async () => {
    const users = (state.users || []).map(user => ({ ...user }));
    for (const user of users) await hashStoredPassword(user);
    if (users.some(user => !isPbkdf2Hash(user.passwordHash))) return false;
    const existing = await openAccounts(state.accountVault, secret);
    const stamp = Math.max(Date.now(), existing ? existing.resetAt + 1 : 0);
    const at = Object.fromEntries(Object.keys(ACCOUNT_VAULT_GROUPS).map(group => [group, stamp]));
    const accounts = mergeAccounts(users.map(user => ({ ...user, at })));
    const sealed = await sealAccounts({ resetAt: stamp, accounts }, secret);
    state.accountVault = sealed;
    accountVaultLocked = false;
    const signedIn = window.currentUser && accounts.find(a => accountKey(a.username) === accountKey(window.currentUser.username));
    if (signedIn) window.currentUser.passwordHash = signedIn.passwordHash;
    applySharedAccounts(accounts);
    return true;
  });
  if (!shared) {
    showToast("Có tài khoản chưa có mật khẩu. Hãy đặt mật khẩu cho mọi tài khoản rồi thử lại.", "danger");
    return false;
  }
  logUserAction("Dùng chung tài khoản", "Đặt tài khoản trên máy này làm chuẩn cho mọi máy");
  saveState();
  showToast("Đã đặt tài khoản máy này làm chuẩn. Các máy có cùng mã bảo mật sẽ nhận khi đồng bộ.", "success");
  return true;
}

// Máy vừa nâng cấp hoặc vừa đổi mã có thể đã bỏ qua dòng cài đặt chứa vault: tải toàn bộ một lần.
function accountVaultNeedsFullPull() {
  return !isCentralAccounts() && !!accountVaultSecret() && !state.accountVault && localStorage.getItem(ACCOUNT_VAULT_CHECKED_KEY) !== "true";
}

function markAccountVaultChecked() {
  if (accountVaultSecret()) localStorage.setItem(ACCOUNT_VAULT_CHECKED_KEY, "true");
}

// Sau khi lưu mã bảo mật: mở vault đã có sẵn trên máy, hoặc để lần tải về kế tiếp đi tìm.
async function onWorkspaceSecretChanged() {
  localStorage.removeItem(ACCOUNT_VAULT_CHECKED_KEY);
  accountVaultLocked = false;
  if ((await reconcileSharedAccounts(state.accountVault, undefined)).changed) saveState();
}

function accountSharingStatus() {
  if (accountVaultSecret().length < ACCOUNT_VAULT_MIN_SECRET) return { ok: false, text: "Mật khẩu đang riêng từng máy: máy này chưa có mã bảo mật workspace (từ 12 ký tự)." };
  if (accountVaultLocked) return { ok: false, text: "Mật khẩu đang riêng từng máy: mã bảo mật của máy này không khớp với các máy khác." };
  if (!state.accountVault) return { ok: false, text: "Mật khẩu đang riêng từng máy: chưa chọn máy chuẩn." };
  return { ok: true, text: "Tài khoản và mật khẩu dùng chung cho mọi máy có cùng mã bảo mật." };
}

Object.assign(window, { shareAccountsToAllStations, reconcileSharedAccounts, publishAccountChange, accountSharingStatus });
