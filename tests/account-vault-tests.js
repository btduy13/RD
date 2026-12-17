// Shared accounts: one password on every station, carried as an AES-GCM vault keyed by the workspace
// secret. Runs the real auth.js + account-vault.js for each station against a fake cloud field.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { webcrypto } = require("crypto");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const SECRET = "ma-bao-mat-dung-chung-1234";

function station(users, secret = SECRET) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, { id, value: "", style: {}, innerHTML: "", textContent: "", handlers: {}, addEventListener(n, f) { this.handlers[n] = f; }, querySelector: () => null });
    return elements.get(id);
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array, Date, JSON, Number, String, Promise, Map,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: el, querySelectorAll: () => [], body: { classList: { add() {}, remove() {} } } },
    state: { users, actionLogs: [] }, toasts: [], saves: 0,
    cloudSyncSettings: { workspaceSecret: secret }, cloudWorkspaceId: "ws-1",
    escapeHtmlText: String, renderEmptyState() {}, closeModal() {}, openModal() {}, alert: m => ctx.toasts.push(m),
    showToast: m => ctx.toasts.push(m), showConfirmModal: async () => true
  };
  ctx.window = ctx;
  ctx.saveState = () => { ctx.saves++; };
  vm.createContext(ctx);
  vm.runInContext(read("js/modules/auth.js"), ctx);
  vm.runInContext(read("js/modules/account-vault.js"), ctx);
  ctx.el = el;
  ctx.login = async (u, p) => {
    ctx.currentUser = null;
    el("login-username").value = u; el("login-password").value = p;
    await ctx.submitLogin({ preventDefault() {} });
    return !!ctx.currentUser;
  };
  ctx.edit = async (mode, username, password, role = "accountant") => {
    if (mode === "edit") ctx.showEditUserModal(username);
    el("user-edit-mode").value = mode; el("user-edit-username").value = username; el("user-edit-name").value = username;
    el("user-edit-password").value = password; el("user-edit-role").value = role;
    await ctx.saveUserFromModal();
  };
  ctx.change = async (current, next) => {
    el("change-pwd-current").value = current; el("change-pwd-new").value = next; el("change-pwd-confirm").value = next;
    el("change-pwd-error").textContent = "";
    await ctx.submitChangePassword();
    return el("change-pwd-error").textContent;
  };
  return ctx;
}

// What a pull does to the field: whole-blob last writer wins, then the real reconcile.
async function pull(s, cloud, cloudWins = true) {
  const before = s.state.accountVault;
  if (cloud.vault && cloudWins) s.state.accountVault = JSON.parse(JSON.stringify(cloud.vault));
  const r = await s.reconcileSharedAccounts(before, cloud.vault);
  if (r.push) cloud.vault = JSON.parse(JSON.stringify(s.state.accountVault));
  return r;
}
const user = (username, password, role = "accountant") => ({ username, name: username, role, password });

async function pair() {
  const cloud = {};
  const a = station([user("sep", "mat-khau-A", "admin"), user("lan", "lan-may-A")]);
  const b = station([user("sep", "mat-khau-B", "admin"), user("lan", "lan-may-B"), user("cu", "nhan-vien-cu")]);
  assert.ok(await a.login("sep", "mat-khau-A"));
  assert.strictEqual(await a.shareAccountsToAllStations(), true);
  cloud.vault = JSON.parse(JSON.stringify(a.state.accountVault));
  await pull(b, cloud);
  return { a, b, cloud };
}

const tests = {
  async "the standard station's passwords replace the other station's"() {
    const { b } = await pair();
    assert.ok(await b.login("sep", "mat-khau-A"));
    assert.ok(!(await b.login("sep", "mat-khau-B")));
    assert.ok(await b.login("lan", "lan-may-A"));
    assert.ok(!(await b.login("cu", "nhan-vien-cu")), "an account only station B had is gone");
    assert.ok(b.state.actionLogs.some(l => JSON.stringify(l).includes("cu")), "and the log names it");
  },
  async "a password changed on one station changes on the other"() {
    const { a, b, cloud } = await pair();
    assert.ok(await b.login("lan", "lan-may-A"));
    assert.strictEqual(await b.change("lan-may-A", "mat-khau-moi"), "");
    assert.ok(b.currentUser, "the station that changed it stays signed in");
    await pull(b, cloud, false);
    await pull(a, cloud);
    assert.ok(await a.login("lan", "mat-khau-moi"));
    assert.ok(!(await a.login("lan", "lan-may-A")));
  },
  async "an open session ends when its password changes elsewhere, a role change applies at once"() {
    const { a, b, cloud } = await pair();
    await b.login("lan", "lan-may-A");
    await a.edit("edit", "lan", "", "viewer");
    await pull(a, cloud, false); await pull(b, cloud);
    assert.strictEqual(b.currentUser && b.currentUser.role, "viewer");
    await a.edit("edit", "lan", "dat-lai-123", "viewer");
    await pull(a, cloud, false); await pull(b, cloud);
    assert.strictEqual(b.currentUser, null);
  },
  async "a deleted account cannot sign in on the other station and does not come back"() {
    const { a, b, cloud } = await pair();
    await b.login("lan", "lan-may-A");
    await a.deleteUser("lan");
    await pull(a, cloud, false); await pull(b, cloud);
    assert.strictEqual(b.currentUser, null);
    assert.ok(!(await b.login("lan", "lan-may-A")));
    await pull(b, cloud); await pull(a, cloud);
    assert.ok(!(await a.login("lan", "lan-may-A")));
  },
  async "edits made at the same time on two stations both survive, a delete included"() {
    const { a, b, cloud } = await pair();
    await a.edit("add", "moi", "tai-khoan-moi");
    await a.deleteUser("lan");
    await b.login("sep", "mat-khau-A");
    await b.change("mat-khau-A", "sep-doi-o-may-B");
    await pull(a, cloud, false);
    await pull(b, cloud, true); // the cloud blob overwrote B's own blob
    await pull(a, cloud);
    for (const s of [a, b]) {
      assert.ok(await s.login("moi", "tai-khoan-moi"));
      assert.ok(await s.login("sep", "sep-doi-o-may-B"));
      assert.ok(!(await s.login("lan", "lan-may-A")));
    }
  },
  async "nothing is pushed or rewritten when both sides already agree"() {
    const { a, b, cloud } = await pair();
    const before = JSON.stringify(cloud.vault);
    for (const s of [a, b, a]) assert.strictEqual((await pull(s, cloud)).push, false);
    assert.strictEqual(JSON.stringify(cloud.vault), before);
  },
  async "an old station that dropped the vault does not lose it"() {
    const { a, cloud } = await pair();
    cloud.vault = undefined;
    assert.strictEqual((await pull(a, cloud)).push, true);
    assert.ok(cloud.vault);
  },
  async "an old vault put back on the cloud does not bring the old password back"() {
    const { a, cloud } = await pair();
    const old = JSON.parse(JSON.stringify(cloud.vault));
    await a.change("mat-khau-A", "mat-khau-2");
    await pull(a, cloud, false);
    cloud.vault = old;
    await pull(a, cloud);
    assert.ok(await a.login("sep", "mat-khau-2"));
    assert.ok(!(await a.login("sep", "mat-khau-A")));
  },
  async "the cloud blob shows no name, role or hash, and a wrong secret neither opens nor overwrites it"() {
    const { cloud } = await pair();
    const text = JSON.stringify(cloud.vault);
    ["sep", "lan", "admin", "pbkdf2"].forEach(w => assert.ok(!text.includes(w)));
    const c = station([user("sep", "mat-khau-C", "admin")], "mot-ma-khac-hoan-toan");
    const r = await pull(c, cloud);
    assert.strictEqual(r.push, false);
    assert.strictEqual(JSON.stringify(cloud.vault), text);
    assert.ok(await c.login("sep", "mat-khau-C"), "its own accounts keep working");
    assert.ok(/mã bảo mật/i.test(c.toasts.join(" ")), "and it says why");
  },
  async "sharing needs an admin and a long secret; without a secret accounts stay local"() {
    const cloud = {};
    const s = station([user("sep", "mat-khau-A", "admin"), user("lan", "lan-may-A")]);
    await s.login("lan", "lan-may-A");
    assert.strictEqual(await s.shareAccountsToAllStations(), false);
    await s.login("sep", "mat-khau-A");
    s.cloudSyncSettings.workspaceSecret = "ngan";
    assert.strictEqual(await s.shareAccountsToAllStations(), false);
    s.cloudSyncSettings.workspaceSecret = "";
    assert.strictEqual(await s.change("mat-khau-A", "mat-khau-rieng"), "");
    await pull(s, cloud);
    assert.strictEqual(cloud.vault, undefined);
    assert.ok(await s.login("sep", "mat-khau-rieng"));
  },
  async "an edit from a station that is behind changes only what was edited"() {
    { // A resets the password, B renames
      const { a, b, cloud } = await pair();
      await b.login("sep", "mat-khau-A");
      await a.edit("edit", "lan", "dat-lai-123");
      b.el("user-edit-name").value = "";
      await b.edit("edit", "lan", "", "viewer");
      await pull(a, cloud, false); await pull(b, cloud); await pull(a, cloud);
      for (const s of [a, b]) {
        assert.ok(await s.login("lan", "dat-lai-123"), "the reset password holds");
        assert.ok(!(await s.login("lan", "lan-may-A")), "the old one does not come back");
        assert.strictEqual(s.state.users.find(u => u.username === "lan").role, "viewer");
      }
    }
    { // A demotes or deletes, the person changes their own password on B
      const { a, b, cloud } = await pair();
      await a.edit("add", "pho", "pho-mat-khau", "admin");
      await pull(a, cloud, false); await pull(b, cloud);
      await a.edit("edit", "pho", "", "viewer");
      await a.deleteUser("lan");
      await b.login("pho", "pho-mat-khau"); assert.strictEqual(await b.change("pho-mat-khau", "pho-mat-khau-2"), "");
      await b.login("lan", "lan-may-A"); assert.strictEqual(await b.change("lan-may-A", "lan-mat-khau-2"), "");
      await pull(a, cloud, false); await pull(b, cloud); await pull(a, cloud);
      for (const s of [a, b]) {
        assert.strictEqual(s.state.users.find(u => u.username === "pho").role, "viewer", "no way back to admin");
        assert.ok(await s.login("pho", "pho-mat-khau-2"));
        assert.ok(!(await s.login("lan", "lan-mat-khau-2")), "a deleted account stays deleted");
      }
    }
  },
  async "two administrators removing each other at the same time leaves one, the same one everywhere"() {
    for (const how of ["demote", "delete"]) {
      const { a, b, cloud } = await pair();
      await a.edit("add", "pho", "pho-mat-khau", "admin");
      await pull(a, cloud, false); await pull(b, cloud);
      await b.login("pho", "pho-mat-khau");
      if (how === "demote") { await a.edit("edit", "pho", "", "viewer"); await b.edit("edit", "sep", "", "viewer"); }
      else { await a.deleteUser("pho"); await b.deleteUser("sep"); }
      await pull(a, cloud, false); await pull(b, cloud); await pull(a, cloud);
      const admins = [a, b].map(s => s.state.users.filter(u => u.role === "admin").map(u => u.username).join());
      assert.strictEqual(admins[0], admins[1]);
      assert.ok(["sep", "pho"].includes(admins[0]), how + ": " + admins[0]);
      assert.strictEqual((await pull(b, cloud)).push, false, "and both agree");
    }
  },
  async "a pull that replaces the state while accounts are being hashed or sealed loses nothing"() {
    const swap = s => { s.state = JSON.parse(JSON.stringify(s.state)); };
    for (const delay of [0, 5, 20, 60, 120]) {
      const s = station([user("sep", "mat-khau-A", "admin"), user("lan", "lan-may-A"), user("cuong", "cuong-123")]);
      await s.login("sep", "mat-khau-A");
      let sharing = s.shareAccountsToAllStations();
      await new Promise(r => setTimeout(r, delay)); swap(s);
      assert.strictEqual(await sharing, true);
      assert.ok(s.state.accountVault, "the vault is on the live state");
      assert.ok(s.state.users.every(u => u.passwordHash), "no account without a password");
      for (const [u, p] of [["lan", "lan-may-A"], ["cuong", "cuong-123"]]) assert.ok(await s.login(u, p));
      await s.login("lan", "lan-may-A");
      const changing = s.change("lan-may-A", "lan-doi-moi");
      await new Promise(r => setTimeout(r, delay)); swap(s);
      await changing;
      await s.reconcileSharedAccounts(s.state.accountVault, undefined);
      assert.ok(await s.login("lan", "lan-doi-moi"), `the new password holds (pull after ${delay} ms)`);
    }
  },
  async "without sharing, a pull during a password change does not lose it either"() {
    for (const delay of [0, 20, 60, 120]) {
      const s = station([user("sep", "mat-khau-A", "admin")], "");
      await s.login("sep", "mat-khau-A");
      const changing = s.change("mat-khau-A", "mat-khau-rieng");
      await new Promise(r => setTimeout(r, delay));
      s.state = JSON.parse(JSON.stringify(s.state));
      await changing;
      assert.ok(await s.login("sep", "mat-khau-rieng"), `pull after ${delay} ms`);
    }
  },
  async "sharing again replaces the earlier list, even from a station that never received it"() {
    const { a, cloud } = await pair();
    const c = station([user("chu", "mat-khau-chu", "admin")]);
    await c.login("chu", "mat-khau-chu");
    assert.strictEqual(await c.shareAccountsToAllStations(), true);
    await pull(c, cloud, false); await pull(a, cloud);
    for (const s of [a, c]) assert.strictEqual(s.state.users.map(u => u.username).join(), "chu");
  },
  async "an account deleted while its owner is signing in does not get a session"() {
    for (const delay of [0, 10, 30, 60, 90]) {
      const { a, b, cloud } = await pair();
      await a.deleteUser("lan");
      await pull(a, cloud, false);
      const signing = b.login("lan", "lan-may-A");
      await new Promise(r => setTimeout(r, delay));
      await pull(b, cloud);
      await signing;
      assert.strictEqual(b.currentUser, null, `pull ${delay} ms into the sign-in`);
    }
  },
  async "a password change queued behind the pull that removed the account does not create it again"() {
    const { a, b, cloud } = await pair();
    b.state.accountVault = undefined; // first vault pull on B
    b.state.users.push({ username: "cu", name: "Cũ", role: "accountant", passwordHash: await b.hashPassword("nhan-vien-cu") });
    const pulling = pull(b, cloud);
    const publishing = b.publishAccountChange({ username: "cu", passwordHash: await b.hashPassword("cu-mat-khau-2") }, ["password"]);
    await pulling; await publishing;
    await pull(b, cloud, false); await pull(a, cloud);
    for (const s of [a, b]) assert.ok(!s.state.users.some(u => u.username === "cu"));
  },
  async "saving an edit form opened before another station's change sends only what was typed"() {
    const { a, b, cloud } = await pair();
    await a.edit("edit", "lan", "", "admin");
    await pull(a, cloud, false); await pull(b, cloud);
    await b.login("sep", "mat-khau-A");
    a.showEditUserModal("lan");
    await b.edit("edit", "lan", "", "viewer");
    await pull(b, cloud, false); await pull(a, cloud);
    a.el("user-edit-name").value = "Lan Anh";
    await a.saveUserFromModal();
    await pull(a, cloud, false); await pull(b, cloud);
    for (const s of [a, b]) {
      const lan = s.state.users.find(u => u.username === "lan");
      assert.strictEqual(`${lan.role} ${lan.name}`, "viewer Lan Anh");
    }
  },
  async "a delete made after a re-share that this station has not received yet still counts"() {
    const { a, b, cloud } = await pair();
    await a.shareAccountsToAllStations();
    await pull(a, cloud, false);
    await b.login("sep", "mat-khau-A");
    await new Promise(r => setTimeout(r, 5));
    await b.deleteUser("lan");
    await pull(b, cloud); await pull(a, cloud);
    for (const s of [a, b]) assert.ok(!(await s.login("lan", "lan-may-A")));
  },
  async "the same name added in different case on two stations settles"() {
    const { a, b, cloud } = await pair();
    await b.login("sep", "mat-khau-A");
    await a.edit("add", "Mai", "mai-o-may-A"); await b.edit("add", "mai", "mai-o-may-B");
    for (let i = 0; i < 2; i++) { await pull(a, cloud, false); await pull(b, cloud, false); }
    for (const s of [a, b]) assert.strictEqual((await pull(s, cloud)).push, false);
  },
  async "a pull that overlaps your own password change does not sign you out"() {
    const { b, cloud } = await pair();
    await b.login("lan", "lan-may-A");
    const reconcile = pull(b, cloud);
    const passwordHash = await b.hashPassword("lan-doi-moi");
    const slow = b.reconcileSharedAccounts(b.state.accountVault, cloud.vault);
    b.updateAccount("lan", { passwordHash });
    await b.publishAccountChange(b.state.users.find(u => u.username === "lan"), ["password"]);
    await reconcile; await slow;
    assert.ok(b.currentUser, "still signed in");
    assert.ok(await b.login("lan", "lan-doi-moi"));
  },
  async "a temporary password is shared hashed and still has to be changed"() {
    const s = station([user("sep", "mat-khau-A", "admin"), { ...user("tam", "tam"), mustChangePassword: true }]);
    await s.login("sep", "mat-khau-A");
    await s.shareAccountsToAllStations();
    const tam = s.state.users.find(u => u.username === "tam");
    assert.strictEqual(tam.password, undefined);
    assert.strictEqual(await s.login("tam", "tam"), false);
    assert.ok(s.el("login-overlay").innerHTML.includes("forced-pwd-new"));
  },
  async "every place that sets a password applies the same rule"() {
    const s = station([user("sep", "mat-khau-A", "admin")]);
    await s.login("sep", "mat-khau-A");
    for (const bad of ["12345", "SEP", "admin", "Admin"]) {
      assert.notStrictEqual(await s.change("mat-khau-A", bad), "", `change refuses ${bad}`);
    }
    await s.edit("add", "nhanvien", "12345");
    await s.edit("add", "nhanvien", "nhanvien");
    assert.ok(!s.state.users.some(u => u.username === "nhanvien"), "adding refuses a short or same-as-name password");
    await s.edit("add", "nhanvien", " co dau cach ");
    assert.ok(await s.login("nhanvien", " co dau cach "), "spaces are part of the password everywhere");
  },
  async "the last administrator cannot be demoted or deleted"() {
    const s = station([user("sep", "mat-khau-A", "admin"), user("lan", "lan-may-A")]);
    await s.login("sep", "mat-khau-A");
    await s.edit("edit", "sep", "", "viewer");
    assert.strictEqual(s.state.users.find(u => u.username === "sep").role, "admin");
    await s.edit("add", "pho", "pho-mat-khau", "admin");
    await s.login("pho", "pho-mat-khau");
    await s.deleteUser("sep");
    s.currentUser = { username: "khac", role: "admin" };
    await s.deleteUser("pho");
    assert.ok(s.state.users.some(u => u.username === "pho"), "the last administrator is not deleted");
  }
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "-", String(e.message).split("\n")[0]); }
  }
  console.log(failed ? `${failed} failed` : "account vault tests passed");
  process.exitCode = failed ? 1 : 0;
})();
