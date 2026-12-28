// Auth: PBKDF2 password hashes, plaintext migration on login, no auto-register,
// forced password change for the default admin. Runs the real js/modules/auth.js in a vm.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { webcrypto } = require("crypto");

function loadAuth(users) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, { id, value: "", style: {}, innerHTML: "", textContent: "", addEventListener() {}, querySelector: () => null });
    return elements.get(id);
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    crypto: webcrypto, TextEncoder, btoa, atob, Uint8Array, Date, JSON, Number, String, Promise,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: el, querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } } },
    state: { users },
    saves: 0,
    escapeHtmlText: v => String(v),
    showToast() {}
  };
  ctx.window = ctx;
  ctx.saveState = () => { ctx.saves++; };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "modules", "auth.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "modules", "account-vault.js"), "utf8"), ctx);
  const login = async (username, password) => {
    el("login-username").value = username;
    el("login-password").value = password;
    el("login-error").textContent = "";
    await ctx.submitLogin({ preventDefault() {} });
  };
  return { ctx, el, login };
}

(async () => {
  {
    const { ctx } = loadAuth([]);
    const hash = await ctx.hashPassword("bí mật");
    const [scheme, iterations, salt] = hash.split("$");
    assert.strictEqual(scheme, "pbkdf2");
    assert.ok(Number(iterations) >= 100000, "at least 100k PBKDF2 iterations");
    assert.notStrictEqual(salt, (await ctx.hashPassword("bí mật")).split("$")[2], "random salt per hash");
    assert.strictEqual(await ctx.verifyUserPassword({ passwordHash: hash }, "bí mật"), true);
    assert.strictEqual(await ctx.verifyUserPassword({ passwordHash: hash }, "sai"), false);
  }

  {
    const legacy = { username: "ketoan", name: "KT", role: "accountant", password: "old-plain" };
    const { ctx, login } = loadAuth([legacy]);
    await login("KETOAN", "wrong");
    assert.strictEqual(ctx.currentUser, null, "wrong password rejected");
    assert.strictEqual(legacy.password, "old-plain", "no migration on a failed login");
    await login("ketoan", "old-plain");
    assert.strictEqual(ctx.currentUser && ctx.currentUser.username, "ketoan");
    assert.strictEqual(legacy.password, undefined, "plaintext removed after successful login");
    assert.ok(legacy.passwordHash.startsWith("pbkdf2$"), "migrated to PBKDF2");
    assert.strictEqual(await ctx.verifyUserPassword(legacy, "old-plain"), true);
  }

  {
    const { ctx, el, login } = loadAuth([{ username: "admin", name: "A", role: "admin", password: "x" }]);
    await login("nguoi-la", "");
    assert.strictEqual(ctx.currentUser, null, "unknown username is not logged in");
    assert.strictEqual(ctx.state.users.length, 1, "unknown username is not auto-registered");
    assert.ok(el("login-error").textContent.length > 0);
    await login("admin", "");
    assert.strictEqual(ctx.currentUser, null, "every account needs its password, admin included");
  }

  {
    const { ctx, el, login } = loadAuth([]);
    await ctx.initAuth();
    assert.strictEqual(ctx.state.users.length, 0, "no default admin before the server is known not to hold accounts (v7)");
    ctx.migrateAuthUsers(); // what a server without v7 leads to; that path is in central-accounts-tests.js
    assert.strictEqual(ctx.state.users[0].mustChangePassword, true, "default admin must change password");
    await login("admin", "admin");
    assert.strictEqual(ctx.currentUser, null, "default admin/admin cannot enter before setting a new password");
    assert.ok(el("login-overlay").innerHTML.includes("forced-pwd-new"), "forced password change form shown");
  }

  {
    // Bản cũ tự tạo lại admin/admin không có cờ đổi mật khẩu: vẫn phải bắt đổi.
    const { ctx, el, login } = loadAuth([{ username: "admin", name: "A", role: "admin", password: "admin" }]);
    await login("admin", "admin");
    assert.strictEqual(ctx.currentUser, null, "legacy admin/admin must change password");
    assert.ok(el("login-overlay").innerHTML.includes("forced-pwd-new"));
  }

  {
    const { el, login } = loadAuth([{ username: "kho", name: "K", role: "accountant", password: "kho", mustChangePassword: true }]);
    await login("kho", "");
    assert.ok(el("login-error").textContent.includes("mật khẩu tạm là tên đăng nhập"), "temp-password hint shown");
  }

  {
    // State bản cũ: migrateAuthUsers chạy ngay, không cần khởi động lại.
    const { ctx, el, login } = loadAuth([{ username: "admin", name: "A", role: "admin", password: "x" }]);
    ctx.state = { users: [{ username: "kho", name: "K", role: "accountant" }] };
    assert.strictEqual(ctx.migrateAuthUsers(), true);
    await login("kho", "kho");
    assert.ok(el("login-overlay").innerHTML.includes("forced-pwd-new"), "restored legacy user logs in with temp password, must change it");
    ctx.state = { users: [] };
    ctx.migrateAuthUsers();
    assert.strictEqual(ctx.state.users[0].username, "admin", "restore without accounts gets the default admin");
  }

  {
    // Xuất / nhập JSON: chỉ quản trị viên; tài khoản (hash mật khẩu) không ra file và không bị file thay thế.
    const fs = require("fs"), path = require("path"), vm = require("vm");
    const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    const src = read("js/modules/settings.js");
    const code = src.slice(src.indexOf("function isAdminForDataFile"), src.indexOf("// Sao lưu thủ công")) +
      src.slice(src.indexOf("function importData"), src.indexOf("let lastSyncedCloudTs"));
    const users = [{ username: "admin", role: "admin", passwordHash: "pbkdf2$SECRET" }];
    const run = role => {
      const out = { href: null, toasts: [], saved: 0, logged: [] };
      const ctx = {
        console, encodeURIComponent, getLocalDateString: () => "2026-12-17",
        state: { companyName: "RD", products: [], vouchers: [{ id: "OLD" }], users },
        document: { createElement: () => ({ setAttribute(k, v) { if (k === "href") out.href = v; }, click() {}, remove() {} }), body: { appendChild() {} } },
        showToast: (m, t) => out.toasts.push(t), saveState() { out.saved++; }, updateCompanyUI() {}, recalculateAccounting() {},
        logUserAction: a => out.logged.push(a),
        FileReader: class { readAsText(text) { this.onload({ target: { result: text } }); } }
      };
      ctx.window = ctx;
      if (role) ctx.currentUser = { username: role, role };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      return { ctx, out };
    };
    const file = JSON.stringify({ companyName: "RD", products: [], vouchers: [{ id: "NEW" }], users: [{ username: "evil", role: "admin", password: "x" }] });
    for (const role of [null, "viewer", "accountant"]) {
      const { ctx, out } = run(role);
      ctx.exportData();
      assert.strictEqual(out.href, null, `${role}: export refused`);
      ctx.importData({ target: { files: [file] } });
      assert.strictEqual(ctx.state.vouchers[0].id, "OLD", `${role}: import refused`);
      assert.strictEqual(out.saved, 0);
      assert.deepStrictEqual(out.toasts, ["danger", "danger"]);
    }
    const { ctx, out } = run("admin");
    ctx.exportData();
    const exported = decodeURIComponent(out.href);
    assert.ok(exported.includes('"OLD"'));
    assert.ok(!exported.includes("SECRET") && !exported.includes('"users"'), "accounts stay out of the export");
    assert.strictEqual(ctx.state.users, users, "export leaves the live accounts alone");
    ctx.importData({ target: { files: [file] } });
    assert.strictEqual(ctx.state.vouchers[0].id, "NEW");
    assert.strictEqual(ctx.state.users, users, "import keeps this station's accounts");
    assert.strictEqual(out.logged.length, 2, "both actions are in the activity log");
    const html = read("index.html");
    assert.match(html, /data-role-required="admin" onclick="exportData\(\)"/);
    assert.match(html, /data-role-required="admin" onclick="document\.getElementById\('import-file'\)\.click\(\)"/);
  }

  console.log("auth tests passed");
})().catch(err => { console.error(err); process.exit(1); });
