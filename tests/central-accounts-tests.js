// Central accounts (v7): sign-in is decided by Supabase, each station only remembers what the server confirmed.
// Runs the real auth.js, account-vault.js and settings.js per station against one fake Supabase server.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { webcrypto } = require("crypto");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n");
const cloudSource = read("js/cloud-sync.js");
const cloudFunction = name => {
  const start = cloudSource.indexOf(`function ${name}(`);
  return cloudSource.slice(start, cloudSource.indexOf("\n}\n", start) + 3);
};
const URL_OK = "https://x.supabase.co";
const OWNER = "chu@rangdong.vn";

// Same answers as supabase_online_v7_central_accounts.sql, in the shape supabase-js returns them.
function server(options = {}) {
  const s = {
    v7: true, online: true, secret: "", locked: false, calls: [], clients: [],
    staff: { lan: { password: "mat-khau-lan", name: "Lan" }, kho: { no_password: true, name: "Kho" } },
    owner: { email: OWNER, password: "mat-khau-chu", username: "chu", name: "Chủ" },
    ...options
  };
  const fail = (message, code = "P0001") => ({ data: null, error: { code, message } });
  s.createClient = (url, key, config) => {
    const client = { url, config, email: null };
    s.clients.push(client);
    client.rpc = async (name, args) => {
      s.calls.push({ name, args, email: client.email });
      if (!s.online) return fail("TypeError: Failed to fetch", "");
      if (!s.v7) return fail(`Could not find the function public.${name} in the schema cache`, "PGRST202");
      if (s.secret && args.p_workspace_secret !== s.secret) return fail("RD_WORKSPACE_SECRET_INVALID", "28000");
      const ok = (username, a, role) => ({ data: { username, name: a.name, role, no_password: !!a.no_password }, error: null });
      if (name === "rd_account_session") return client.email === s.owner.email ? ok(s.owner.username, s.owner, "admin") : fail("RD_ACCOUNT_INVALID");
      if (s.locked) return fail("RD_ACCOUNT_LOCKED");
      const username = args.p_username.trim().toLowerCase();
      const account = s.staff[username];
      return account && (account.no_password || account.password === args.p_password) ? ok(username, account, "accountant") : fail("RD_ACCOUNT_INVALID");
    };
    client.auth = {
      signInWithPassword: async ({ email, password }) => {
        s.calls.push({ name: "signIn" });
        if (!s.online) return { data: {}, error: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } };
        if (email.toLowerCase() !== s.owner.email || password !== s.owner.password) return { data: {}, error: { status: 400, code: "invalid_credentials", message: "Invalid login credentials" } };
        client.email = email.toLowerCase();
        return { data: {}, error: null };
      },
      signOut: async () => { s.calls.push({ name: "signOut" }); client.email = null; return { error: null }; }
    };
    return client;
  };
  return s;
}

function station(srv, { users = [], configured = true, secret = "", stored = {}, boot = "boot-1" } = {}) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, { id, value: "", checked: true, style: {}, dataset: {}, innerHTML: "", textContent: "", placeholder: "", setAttribute() {}, focus() {}, addEventListener() {}, querySelector: () => null });
    return elements.get(id);
  };
  const logged = [];
  const log = (...a) => logged.push(a.map(String).join(" "));
  const ctx = {
    console: { log, warn: log, error: log }, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, URL, setTimeout, clearTimeout, AbortController,
    localStorage: { getItem: k => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = String(v); }, removeItem: k => { delete stored[k]; } },
    document: { getElementById: el, querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } } },
    electronAPI: { getBootSessionId: async () => boot }, addEventListener() {},
    state: { users, actionLogs: [] }, saves: 0, toasts: [], syncStarts: 0, cloudWorkspaceId: "ws-1", supabase: srv,
    escapeHtmlText: v => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;"),
    renderEmptyState() {}, openModal: id => ctx.toasts.push("open " + id), closeModal() {}, alert: m => ctx.toasts.push(m),
    showToast: m => ctx.toasts.push(m), showConfirmModal: async () => true
  };
  ctx.window = ctx;
  ctx.saveState = () => { ctx.saves++; };
  ctx.initCloudSync = async () => { ctx.syncStarts++; return true; };
  vm.createContext(ctx);
  ["cloudSyncRpc", "withTimeout"].forEach(name => vm.runInContext(cloudFunction(name), ctx));
  ["settings", "auth", "account-vault"].forEach(m => vm.runInContext(read(`js/modules/${m}.js`), ctx));
  if (configured) vm.runInContext(`cloudSyncSettings = ${JSON.stringify({ enabled: true, supabaseUrl: URL_OK, supabaseAnonKey: "anon", workspaceSecret: secret })}`, ctx);
  Object.assign(ctx, { el, stored, logged });
  ctx.login = async (u, p = "") => {
    ctx.currentUser = null;
    el("login-username").value = u; el("login-password").value = p; el("login-error").textContent = "";
    await ctx.submitLogin({ preventDefault() {} });
    return ctx.currentUser ? ctx.currentUser.username : null;
  };
  ctx.error = () => el("login-error").textContent;
  ctx.connect = async (settings = { supabaseUrl: URL_OK, supabaseAnonKey: "anon", workspaceSecret: secret }) => {
    el("login-connect-code").value = typeof settings === "string" ? settings : ctx.buildCloudConnectCode(settings);
    el("login-error").textContent = "";
    await ctx.submitConnectCode({ preventDefault() {} });
    await ctx.cloudStartupPromise;
  };
  return ctx;
}
const names = s => s.state.users.map(u => u.username).join();
const legacyAdmin = () => ({ username: "sep", name: "Sếp", role: "admin", password: "mat-khau-may-nay" });

const tests = {
  async "a successful sign-in remembers a PBKDF2 copy and sends no secret when none is set"() {
    const srv = server(), s = station(srv);
    assert.strictEqual(await s.login("LAN", "mat-khau-lan"), "lan");
    const [copy] = s.state.users;
    assert.ok(copy.central && copy.passwordHash.startsWith("pbkdf2$"));
    assert.strictEqual(await s.verifyUserPassword(copy, "mat-khau-lan"), true);
    assert.ok(!JSON.stringify(s.state).includes("mat-khau-lan"), "no readable password is stored");
    assert.ok(s.saves > 0);
    assert.strictEqual(JSON.stringify(srv.calls[0].args), JSON.stringify({ p_workspace_id: "ws-1", p_username: "LAN", p_password: "mat-khau-lan" }));
    assert.strictEqual(srv.clients[0].config.auth.persistSession, false);
  },
  async "every station gets the server's answer, whatever its own old accounts say"() {
    const srv = server();
    const a = station(srv), b = station(srv, { users: [{ username: "lan", name: "Lan cũ", role: "admin", password: "rieng-may-B" }] });
    for (const s of [a, b]) {
      assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
      assert.strictEqual(s.currentUser.role, "accountant");
      assert.strictEqual(await s.login("lan", "rieng-may-B"), null);
    }
    srv.staff.lan.password = "mat-khau-moi";
    for (const s of [a, b]) assert.strictEqual(await s.login("lan", "mat-khau-moi"), "lan");
  },
  async "a refused password removes that person's remembered copy only"() {
    const srv = server(), s = station(srv);
    await s.login("lan", "mat-khau-lan"); await s.login("kho"); await s.login(OWNER, "mat-khau-chu");
    assert.strictEqual(await s.login("lan", "sai"), null);
    assert.match(s.error(), /không chính xác/);
    assert.strictEqual(names(s), "kho,chu");
    assert.strictEqual(await s.login("chu", "gi-do"), null, "the owner signs in by email only");
    assert.strictEqual(names(s), "kho,chu", "typing the owner's plain name does not remove the owner's copy");
    srv.online = false;
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), null);
  },
  async "offline: the remembered copy signs in, a wrong password and an unknown account do not"() {
    const srv = server(), s = station(srv);
    await s.login("lan", "mat-khau-lan"); await s.login("kho"); await s.login(OWNER, "mat-khau-chu");
    srv.online = false;
    assert.strictEqual(await s.login("Lan", "mat-khau-lan"), "lan");
    assert.strictEqual(await s.login("kho"), "kho", "passwordless account");
    assert.strictEqual(await s.login(OWNER.toUpperCase(), "mat-khau-chu"), "chu");
    assert.strictEqual(await s.login("lan", "sai"), null);
    assert.match(s.error(), /không chính xác/);
    assert.strictEqual(names(s), "lan,kho,chu", "nothing is forgotten while offline");
    assert.strictEqual(await s.login("moi", "x"), null);
    assert.match(s.error(), /chưa từng đăng nhập/);
    s.supabase = undefined; // the library itself comes from a CDN
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
  },
  async "a request that never answers counts as offline"() {
    const srv = server(), s = station(srv);
    await s.login("lan", "mat-khau-lan");
    s.setTimeout = fn => setTimeout(fn, 5);
    srv.createClient = () => ({ rpc: () => new Promise(() => {}) });
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
  },
  async "a passwordless account needs only its name; a password account does not open without one"() {
    const s = station(server());
    assert.strictEqual(await s.login("kho"), "kho");
    assert.strictEqual(s.state.users[0].noPassword, true);
    assert.strictEqual(s.state.users[0].passwordHash, undefined);
    assert.strictEqual(await s.login("lan"), null);
    s.showLoginForm();
    assert.doesNotMatch(s.el("login-overlay").innerHTML.match(/<input type="password" id="login-password"[^>]*>/)[0], /required/);
  },
  async "the owner's email signs in through Supabase Auth on its own client, then signs out"() {
    const srv = server({ secret: "bi-mat-workspace" }), s = station(srv, { secret: "bi-mat-workspace" });
    assert.strictEqual(await s.login(OWNER, "mat-khau-chu"), "chu");
    assert.strictEqual(srv.calls.map(c => c.name).join(), "signIn,rd_account_session,signOut");
    assert.strictEqual(srv.calls[1].email, OWNER, "the RPC runs on the signed-in client");
    assert.strictEqual(srv.calls[1].args.p_workspace_secret, "bi-mat-workspace");
    assert.ok(srv.clients.every(c => c.email === null && c.config.auth.persistSession === false));
    assert.strictEqual(s.currentUser.role, "admin");
    assert.strictEqual(await s.login(OWNER, "sai"), null);
    assert.strictEqual(s.state.users.length, 0);
  },
  async "a refusal that arrives as returned data, not as an error, is still a refusal"() {
    const srv = server(), s = station(srv);
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
    srv.createClient = () => ({ rpc: async () => ({ data: { code: "P0001", message: "RD_ACCOUNT_INVALID", details: null, hint: null }, error: null }) });
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), null, "the remembered password must not let them in");
    assert.match(s.error(), /không chính xác/);
  },
  async "an email with no admin row is refused and still signed out; a failing sign-out does not block the owner"() {
    const srv = server(), s = station(srv);
    srv.owner.email = "nguoi-khac@rangdong.vn";
    const create = srv.createClient;
    srv.createClient = (...a) => { const c = create(...a), rpc = c.rpc; c.rpc = async (n, x) => n === "rd_account_session" ? { error: { code: "P0001", message: "RD_ACCOUNT_INVALID" } } : rpc(n, x); return c; };
    assert.strictEqual(await s.login("nguoi-khac@rangdong.vn", "mat-khau-chu"), null);
    assert.strictEqual(srv.calls.at(-1).name, "signOut");
    srv.owner.email = OWNER;
    srv.createClient = (...a) => { const c = create(...a); c.auth.signOut = async () => { throw new Error("mất mạng"); }; return c; };
    assert.strictEqual(await s.login(OWNER, "mat-khau-chu"), "chu");
  },
  async "a locked account is told to wait and keeps its copy"() {
    const srv = server(), s = station(srv);
    await s.login("lan", "mat-khau-lan");
    srv.locked = true;
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), null);
    assert.match(s.error(), /chờ vài phút/);
    assert.strictEqual(names(s), "lan");
  },
  async "a server without v7: per-station accounts and user management work as before"() {
    const srv = server({ v7: false }), s = station(srv, { users: [legacyAdmin()] });
    await s.initAuth();
    assert.strictEqual(await s.login("sep", "mat-khau-may-nay"), "sep");
    assert.ok(s.el("user-info-display").innerHTML.includes("Đổi mật khẩu"));
    assert.ok(s.el("user-list-tbody").innerHTML.includes("showEditUserModal"));
    assert.strictEqual(s.el("user-management-actions").style.display, "");
    Object.entries({ mode: "add", username: "moi", name: "Mới", password: "mat-khau-moi", role: "accountant" }).forEach(([k, v]) => { s.el("user-edit-" + k).value = v; });
    await s.saveUserFromModal();
    assert.strictEqual(await s.login("moi", "mat-khau-moi"), "moi");
    assert.strictEqual(await s.login("la@x.vn", "sai"), null, "an email is not taken as proof of v7");
    assert.strictEqual(s.isCentralAccounts(), false);
  },
  async "a server without v7 still gives an empty station its first admin"() {
    for (const code of ["PGRST202", "42883"]) {
      const srv = server({ v7: false }), s = station(srv), create = srv.createClient;
      srv.createClient = (...a) => ({ ...create(...a), rpc: async n => ({ error: { code, message: `function public.${n}(uuid) does not exist` } }) });
      await s.initAuth();
      assert.strictEqual(s.state.users.length, 0, "nothing is created before the server is asked");
      assert.strictEqual(await s.login("admin", "admin"), null);
      assert.ok(s.el("login-overlay").innerHTML.includes("forced-pwd-new"));
    }
  },
  async "a missing function inside the v7 RPC is not mistaken for an old server"() {
    const srv = server(), s = station(srv);
    srv.createClient = () => ({ rpc: async () => ({ error: { code: "42883", message: "function crypt(text, text) does not exist" } }) });
    assert.strictEqual(await s.login("admin", "admin"), null);
    assert.strictEqual(s.state.users.length, 0);
  },
  async "once v7 has answered the station stays central: no admin/admin, no old accounts, after a restart too"() {
    const srv = server(), stored = {}, users = [legacyAdmin()];
    const s = station(srv, { users, stored });
    assert.strictEqual(await s.login("sep", "mat-khau-may-nay"), null, "the server decides");
    srv.online = false;
    for (const next of [station(srv, { users, stored }), station(srv, { users: [], stored })]) {
      await next.initAuth();
      assert.strictEqual(await next.login("sep", "mat-khau-may-nay"), null);
      assert.strictEqual(await next.login("admin", "admin"), null);
      assert.ok(!next.state.users.some(u => u.username === "admin"));
    }
    srv.online = true; srv.v7 = false;
    const later = station(srv, { stored });
    assert.strictEqual(await later.login("admin", "admin"), null, "not even if the server loses v7");
    assert.strictEqual(later.state.users.length, 0);
  },
  async "a saved session comes back for a remembered account, not for an old per-station one"() {
    const srv = server(), stored = {};
    const s = station(srv, { stored });
    await s.login("kho");
    const calls = srv.calls.length;
    const again = station(srv, { stored, users: s.state.users });
    await again.initAuth();
    assert.strictEqual(again.currentUser && again.currentUser.username, "kho");
    assert.strictEqual(srv.calls.length, calls);
    const old = station(srv, { stored, users: [{ username: "kho", name: "Kho", role: "admin", password: "x" }] });
    await old.initAuth();
    assert.strictEqual(old.currentUser, null);
  },
  async "central mode takes account management out of the app"() {
    const srv = server(), s = station(srv, { users: [legacyAdmin()] });
    srv.owner.name = "<img src=x>";
    await s.login(OWNER, "mat-khau-chu");
    const menu = s.el("user-info-display").innerHTML, list = s.el("user-list-tbody").innerHTML;
    assert.ok(!menu.includes("Đổi mật khẩu") && menu.includes("Đăng xuất"));
    assert.ok(list.includes("<code>chu</code>") && !list.includes("<button") && !list.includes("sep") && !list.includes("<img"));
    ["user-management-actions", "account-sharing-status", "user-list-actions-heading"].forEach(id => assert.strictEqual(s.el(id).style.display, "none"));
    assert.match(s.el("user-management-note").textContent, /chủ phần mềm quản lý/);
    const html = read("index.html");
    ["user-management-actions", "account-sharing-status", "user-list-actions-heading", "user-management-note"].forEach(id => assert.ok(html.includes(`id="${id}"`), id));
    const before = JSON.stringify(s.state.users);
    s.showChangePasswordModal(); await s.submitChangePassword(); await s.saveUserFromModal(); await s.deleteUser("sep");
    assert.strictEqual(await s.shareAccountsToAllStations(), false);
    assert.strictEqual(JSON.stringify(s.state.users), before);
    assert.ok(!s.toasts.includes("open modal-change-password"));
  },
  async "the old account vault never overwrites accounts in central mode"() {
    const secret = "ma-bao-mat-dung-chung-1234";
    const old = station(server({ v7: false }), { users: [legacyAdmin()], secret });
    await old.login("sep", "mat-khau-may-nay");
    assert.strictEqual(await old.shareAccountsToAllStations(), true);
    const vault = old.state.accountVault;

    const legacy = station(server({ v7: false }), { secret });
    assert.strictEqual((await legacy.reconcileSharedAccounts(undefined, vault)).changed, true, "the vault opens and applies in legacy mode");
    assert.strictEqual(names(legacy), "sep");

    const s = station(server(), { secret });
    await s.login("kho");
    assert.strictEqual(s.accountVaultNeedsFullPull(), false);
    s.state.accountVault = vault;
    assert.deepStrictEqual({ ...await s.reconcileSharedAccounts(undefined, vault) }, { changed: false, push: false });
    await s.onWorkspaceSecretChanged();
    assert.strictEqual(names(s), "kho");
    assert.strictEqual(s.currentUser.username, "kho", "and nobody is signed out");

    // The mode is decided while a reconcile is already opening the vault.
    const racing = station(server(), { secret });
    const reconcile = racing.reconcileSharedAccounts(undefined, vault);
    racing.localStorage.setItem("rd_accounting_central_accounts", "true");
    await reconcile;
    assert.strictEqual(names(racing), "");
  },
  async "a new machine pastes the connection code at the login screen, then signs in"() {
    const srv = server({ secret: "bi-mat-workspace" });
    const s = station(srv, { configured: false, secret: "bi-mat-workspace" });
    await s.initAuth();
    assert.strictEqual(s.state.users.length, 0, "no admin/admin");
    assert.ok(s.el("login-overlay").innerHTML.includes("login-connect-code"));
    await s.login("admin", "admin");
    assert.match(s.error(), /mã kết nối/);
    await s.connect("RDKN1.hong");
    assert.match(s.error(), /không đúng/);
    assert.strictEqual(s.syncStarts, 0);
    await s.connect();
    assert.strictEqual(s.error(), "");
    assert.strictEqual(s.syncStarts, 1, "data sync starts too");
    assert.ok(s.stored["rd_accounting_cloud_settings"].includes(URL_OK));
    assert.ok(!s.el("login-overlay").innerHTML.includes("login-connect-code"), "the box goes away once connected");
    assert.strictEqual(s.state.users.length, 0, "still no admin/admin");
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
  },
  async "a new machine connecting to a server without v7 gets the first admin"() {
    const s = station(server({ v7: false }), { configured: false });
    await s.initAuth();
    await s.connect();
    assert.strictEqual(names(s), "admin");
    await s.login("admin", "admin");
    assert.ok(s.el("login-overlay").innerHTML.includes("forced-pwd-new"));
  },
  async "a code that does not work can be pasted again"() {
    const srv = server({ online: false, secret: "bi-mat-workspace" });
    const s = station(srv, { configured: false, secret: "ma-cu" });
    await s.initAuth();
    await s.connect();
    assert.match(s.error(), /chưa kết nối được/);
    srv.online = true;
    await s.connect();
    assert.match(s.error(), /không nhận mã bảo mật/);
    await s.connect({ supabaseUrl: URL_OK, supabaseAnonKey: "anon", workspaceSecret: "bi-mat-workspace" });
    assert.strictEqual(s.error(), "");
    assert.strictEqual(await s.login("lan", "mat-khau-lan"), "lan");
  },
  async "nobody can point a working station at another server from the login screen"() {
    const srv = server(), evil = { supabaseUrl: "https://evil.supabase.co", supabaseAnonKey: "k", workspaceSecret: "" };
    const central = station(srv);
    await central.login("lan", "mat-khau-lan");
    await central.login("lan", "sai"); // the last remembered copy is gone
    const legacy = station(server({ v7: false }), { users: [legacyAdmin()], configured: false });
    for (const s of [central, legacy]) {
      s.showLoginForm();
      assert.ok(!s.el("login-overlay").innerHTML.includes("login-connect-code"));
      await s.connect(evil);
      assert.strictEqual(s.syncStarts, 0);
      assert.ok(!String(s.stored["rd_accounting_cloud_settings"]).includes("evil"));
    }
  },
  async "a second submit while the first is waiting is ignored, and passwords never reach the log"() {
    const srv = server(), s = station(srv);
    const first = s.login("lan", "mat-khau-lan");
    await s.submitLogin();
    await first;
    assert.strictEqual(srv.calls.length, 1);
    srv.online = false;
    await s.login("lan", "mat-khau-lan"); await s.login(OWNER, "mat-khau-chu");
    assert.ok(!s.logged.join("\n").includes("mat-khau"));
  }
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "-", String(e.stack).split("\n").slice(0, 6).join("\n")); }
  }
  console.log(failed ? `${failed} failed` : `central accounts tests passed (${Object.keys(tests).length})`);
  process.exitCode = failed ? 1 : 0;
})();
