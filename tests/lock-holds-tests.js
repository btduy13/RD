// Giữ chờ duyệt thay đổi thuộc kỳ đã khóa: hai máy trạm chạy đúng js/cloud-sync.js với một cloud giả trong bộ nhớ
// (hợp đồng RPC có phiên bản của Supabase). Không có mạng, không đọc dữ liệu thật.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const plain = value => JSON.parse(JSON.stringify(value === undefined ? null : value));

class FakeCloud {
  constructor() { this.version = 1; this.rows = new Map(); this.pushes = []; }
  list(filter) { return [...this.rows.values()].filter(filter).map(plain); }
  async rpc(name, a) {
    const ok = data => ({ data, error: null });
    if (name === "rd_cloud_status") return ok({ workspace_id: "ws", sync_version: this.version });
    if (name === "rd_sync_snapshot") {
      return ok(this.list(r => !r.id.startsWith("lock_") && r.id > (a.p_after_id || "")).sort((x, y) => x.id < y.id ? -1 : 1));
    }
    if (name === "rd_sync_delta") {
      return ok(a.p_after_id ? [] : this.list(r => !r.id.startsWith("lock_") && r.sync_version > a.p_after_version)
        .sort((x, y) => x.sync_version - y.sync_version || (x.id < y.id ? -1 : 1)));
    }
    if (name === "rd_rows_by_ids") return ok(this.list(r => a.p_ids.includes(r.id)));
    if (name === "rd_find_ids") return ok(this.list(r => a.p_ids.includes(r.id)).map(r => ({ id: r.id })));
    if (name === "rd_ids_by_prefix") return ok([]);
    if (name === "rd_reserve_voucher_id") {
      if (this.rows.has(a.p_lock_id)) return ok({ reserved: false, sync_version: this.version });
      this.version += 1;
      this.rows.set(a.p_lock_id, { id: a.p_lock_id, data: plain(a.p_data), sync_version: this.version });
      return ok({ reserved: true, sync_version: this.version });
    }
    if (name === "rd_apply_sync_transaction") {
      if (this.failPush) return { data: null, error: { message: "push down" } };
      if (a.p_expected_sync_version !== this.version) return ok({ conflict: true, sync_version: this.version });
      this.version += 1;
      a.p_rows.forEach(r => this.rows.set(r.id, { ...plain(r), sync_version: this.version, last_modified: this.version }));
      this.pushes.push(a.p_rows.map(r => r.id));
      return ok({ ok: true, sync_version: this.version });
    }
    throw new Error(`unexpected rpc ${name}`);
  }
}

// disk: localStorage + state đã lưu, để dựng lại máy sau khi khởi động lại.
function station(cloud, name, role, disk = {}) {
  const store = disk.store || new Map();
  const toasts = [], logs = [];
  const sandbox = {
    console: { log() {}, warn() {}, error: console.error }, setTimeout: (fn, ms) => ms ? 0 : setTimeout(fn, 0), clearTimeout,
    Promise, Date, JSON, Number, Map, Set, Error,
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById: () => null },
    state: disk.state || { vouchers: [], products: [], partners: [], deletedIds: [], deletedCloudKeys: [], lockedThrough: "", _lastModified: 0 },
    currentUser: { username: name, role },
    clientSessionId: `session-${name}`,
    lastSyncedCloudTs: 0, cloudSyncActive: true, cloudSyncSettings: { enabled: true },
    showToast: (msg, kind) => toasts.push([msg, kind]),
    logUserAction: (type, text) => logs.push([type, text]),
    showConfirmModal: async () => sandbox.confirmAnswer,
    confirmAnswer: true,
    saveStateSync: async () => {}, recalculateAccounting() {}, refreshUI() {},
    escapeHtmlText: s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    formatDateDisplay: s => String(s || ""), formatVND: n => String(n)
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const run = code => vm.runInContext(code, sandbox);
  ["js/core/sync-core.js", "js/core/accounting-engine.js"].forEach(f => vm.runInContext(read(f), sandbox, { filename: f }));
  vm.runInContext(read("js/cloud-sync.js"), sandbox, { filename: "js/cloud-sync.js" });
  if (fs.existsSync(path.join(__dirname, "..", "js/modules/lock-holds.js"))) vm.runInContext(read("js/modules/lock-holds.js"), sandbox);
  sandbox.__client = cloud;
  run(`supabaseClient = __client; cloudSyncActive = true; cloudUsesVersionedRpc = true; cloudWorkspaceId = "ws";
    isStartupPullCompleted = true; cloudSyncVersionConflictDelay = async () => {}; persistStateCacheAfterCloudPull = async () => true; cloudSyncPersistPullDeltaToCache = async () => true;`);
  const me = {
    sandbox, run, toasts, logs, store,
    get state() { return run("state"); },
    pull: (options = {}) => run("pullAndMergeFromCloud")({ reason: "test", force: true, ...options }),
    push: () => run("pushToCloud()"),
    // Sửa trên máy: đổi state rồi ghi manifest chờ đẩy như saveStateAndSyncVoucher.
    edit(fn) { fn(me.state); run("markCloudWritePending()"); },
    remove(id) {
      me.state.vouchers = me.state.vouchers.filter(v => v.id !== id);
      run("trackDeletedIds")([id], "voucher");
      run("markCloudWritePending()");
    },
    restart: (savedState = me.state) => station(cloud, name, role, { store, state: plain(savedState) }),
    vouchers: () => plain(me.state.vouchers).map(v => [v.id, v.amount]).sort(),
    holds: () => Object.values(plain(me.state.lockHolds) || {})
  };
  // saveStateAndSyncVoucher nằm trong js/state.js: ở đây chỉ cần phần ghi chờ và đẩy.
  sandbox.saveStateAndSyncVoucher = async () => {
    if (sandbox.failSave) throw new Error("disk full");
    run("markCloudWritePending()");
    return me.push();
  };
  return me;
}

const sale = (id, date, amount, at) => ({ id, type: "sales", date, amount, totalAmount: amount, partnerName: "Khách A", _updatedAt: at });
const lockOctober = s => { s.lockedThrough = "2026-10-31"; s.lockedThroughInfo = { by: "admin", at: new Date().toISOString() }; };

// A (admin) và B (kế toán) cùng có sổ ban đầu; A khóa tháng 10 và đẩy lên trong lúc B chưa nhận.
async function lockedPair() {
  const cloud = new FakeCloud();
  const a = station(cloud, "admin", "admin"), b = station(cloud, "ketoan", "accountant");
  a.edit(s => { s.vouchers = [sale("BH-001", "2026-10-05", 100, 1), sale("BH-002", "2026-10-06", 200, 1), sale("BH-010", "2026-11-02", 900, 1)]; });
  assert.equal(await a.push(), true);
  await b.pull();
  a.edit(lockOctober);
  assert.equal(await a.push(), true);
  cloud.pushes.length = 0;
  return { cloud, a, b };
}
const offlineWork = b => {
  b.edit(s => { Object.assign(s.vouchers.find(v => v.id === "BH-001"), { amount: 150, totalAmount: 150, description: "sửa giá", _updatedAt: Date.now() }); });
  b.edit(s => { s.vouchers.push(sale("BH-003", "2026-10-07", 300, Date.now()), sale("BH-011", "2026-11-03", 50, Date.now())); });
  b.remove("BH-002");
};
const BOOK = [["BH-001", 100], ["BH-002", 200], ["BH-010", 900], ["BH-011", 50]];

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("máy offline đẩy lên: cloud chỉ nhận danh sách chờ, sổ hai máy giống nhau", async () => {
  const { cloud, a, b } = await lockedPair();
  offlineWork(b);
  assert.equal(await b.push(), true);
  const ids = cloud.pushes.flat();
  assert.ok(ids.includes("v_BH-011"), "chứng từ kỳ mở vẫn đồng bộ");
  ["v_BH-001", "v_BH-002", "v_BH-003"].forEach(id => assert.ok(!ids.includes(id), `${id} không được đẩy`));
  await a.pull();
  assert.deepStrictEqual(a.vouchers(), BOOK);
  assert.deepStrictEqual(b.vouchers(), BOOK);
  assert.deepStrictEqual(a.holds().map(h => [h.kind, h.id, h.by]).sort(), [["add", "BH-003", "ketoan"], ["delete", "BH-002", "ketoan"], ["edit", "BH-001", "ketoan"]]);
  assert.ok(b.toasts.some(([m]) => /3 thay đổi/.test(m) && /duyệt/.test(m)), "người dùng máy B được báo");
  await b.pull({ forceFull: true });
  assert.equal(b.holds().length, 3, "tải lại không giữ thêm");
  assert.deepStrictEqual(b.vouchers(), BOOK);
});

test("máy khởi động lại trước khi nhận khóa: vẫn giữ đủ bản gốc", async () => {
  const { a, b } = await lockedPair();
  offlineWork(b);
  const b2 = b.restart();
  assert.equal(b2.run("cloudSyncRestoreBaselineFromConfirmedCache()"), true, "đi đúng nhánh baseline thiếu dòng chờ đẩy");
  assert.equal(await b2.push(), true);
  const edit = b2.holds().find(h => h.id === "BH-001");
  assert.deepStrictEqual([edit.kind, edit.cloud && edit.cloud.amount, edit.local.amount], ["edit", 100, 150]);
  await a.pull();
  assert.deepStrictEqual(a.vouchers(), BOOK);
  assert.equal(a.holds().length, 3);
});

test("máy tắt sau khi giữ nhưng chưa đẩy: danh sách chờ vẫn lên cloud", async () => {
  const { a, b } = await lockedPair();
  offlineWork(b);
  await b.pull();
  assert.equal(b.holds().length, 3);
  const b2 = b.restart();
  b2.run("cloudSyncRestoreBaselineFromConfirmedCache()");
  assert.equal(await b2.push(), true);
  await a.pull();
  assert.equal(a.holds().length, 3);
  assert.deepStrictEqual(a.vouchers(), BOOK);
});

// ---- Duyệt / từ chối ----
async function heldPair() {
  const pair = await lockedPair();
  offlineWork(pair.b);
  await pair.b.push();
  await pair.a.pull();
  return pair;
}
const keyOf = (s, id) => s.holds().find(h => h.id === id).key;
const decide = (s, id, approve) => s.run("decideLockHold")(keyOf(s, id), approve);

test("duyệt và từ chối: hai máy ra cùng một sổ, không bị giữ lại lần nữa", async () => {
  const { a, b } = await heldPair();
  assert.equal(await decide(a, "BH-001", true), true);
  assert.equal(await decide(a, "BH-002", true), true);
  assert.equal(await decide(a, "BH-003", false), true);
  const book = [["BH-001", 150], ["BH-010", 900], ["BH-011", 50]];
  assert.deepStrictEqual(a.vouchers(), book);
  await b.pull();
  assert.deepStrictEqual(b.vouchers(), book);
  const status = s => Object.fromEntries(s.holds().map(h => [h.id, [h.status, h.decidedBy]]));
  assert.deepStrictEqual(status(b), { "BH-001": ["approved", "admin"], "BH-002": ["approved", "admin"], "BH-003": ["rejected", "admin"] });
  assert.equal(a.logs.length, 3);
  assert.equal(b.run("getPendingLockHolds()").length, 0);
  await a.pull({ forceFull: true });
  assert.deepStrictEqual(a.vouchers(), book);
});

test("duyệt chứng từ thêm mới: vào sổ dù kỳ vẫn khóa; số đã bị dùng thì cấp số mới", async () => {
  const { a, b } = await heldPair();
  a.edit(s => { s.vouchers.push(sale("BH-003", "2026-11-09", 7, Date.now())); });
  await a.push();
  assert.equal(await decide(a, "BH-003", true), true);
  const added = a.vouchers().filter(([, amount]) => amount === 300);
  assert.equal(added.length, 1);
  assert.notEqual(added[0][0], "BH-003");
  assert.ok(a.vouchers().some(([id, amount]) => id === "BH-003" && amount === 7), "chứng từ của máy khác còn nguyên");
  await b.pull();
  assert.deepStrictEqual(b.vouchers(), a.vouchers());
});

test("chỉ quản trị viên được quyết định, và mỗi bản ghi chỉ quyết định một lần", async () => {
  const { a, b } = await heldPair();
  assert.equal(await decide(b, "BH-001", true), false);
  assert.deepStrictEqual(b.vouchers(), BOOK);
  a.sandbox.currentUser = null;
  assert.equal(await decide(a, "BH-001", false), false);
  a.sandbox.currentUser = { username: "admin", role: "admin" };
  assert.equal(await decide(a, "BH-001", false), true);
  assert.equal(await decide(a, "BH-001", true), false);
  assert.deepStrictEqual(a.vouchers(), BOOK);
});

test("sổ đã đổi sau khi giữ: hỏi lại, không đồng ý thì không ghi đè", async () => {
  const { a } = await heldPair();
  a.edit(s => { Object.assign(s.vouchers.find(v => v.id === "BH-001"), { amount: 111, _updatedAt: Date.now() + 5 }); });
  a.sandbox.confirmAnswer = false;
  assert.equal(await decide(a, "BH-001", true), false);
  assert.ok(a.vouchers().some(([id, amount]) => id === "BH-001" && amount === 111));
  assert.equal(a.run("getPendingLockHolds()").length, 3);
  a.sandbox.confirmAnswer = true;
  assert.equal(await decide(a, "BH-001", true), true);
  assert.ok(a.vouchers().some(([id, amount]) => id === "BH-001" && amount === 150));
});

test("lưu lỗi: sổ và danh sách chờ trở về như cũ", async () => {
  const { a } = await heldPair();
  const before = plain(a.state);
  a.sandbox.failSave = true;
  for (const id of ["BH-001", "BH-002", "BH-003"]) assert.equal(await decide(a, id, true), false);
  ["vouchers", "lockHolds", "deletedIds", "deletedCloudKeys"].forEach(k => assert.deepStrictEqual(plain(a.state[k]), before[k], k));
  a.sandbox.failSave = false;
  assert.equal(await decide(a, "BH-002", true), true);
  assert.ok(!a.vouchers().some(([id]) => id === "BH-002"));
});

test("duyệt số dư và tồn đầu kỳ", async () => {
  const cloud = new FakeCloud();
  const a = station(cloud, "admin", "admin"), b = station(cloud, "ketoan", "accountant");
  a.edit(s => {
    s.partners = [{ id: "KH1", name: "Khách A", type: "retail", _updatedAt: 1 }];
    s.products = [{ id: "P1", name: "Ống", initialStock: 5, initialCost: 2, actualStock: 5, _updatedAt: 1 }];
    s.initialBalances = { 131: { type: "debit", balance: 10 } };
    s.partnerOpeningBalances = { KH1: { debit: 10, credit: 0 } };
    s.partnerOpeningBalanceTs = { KH1: 1 };
  });
  await a.push(); await b.pull();
  a.edit(lockOctober); await a.push();
  b.edit(s => {
    s.partnerOpeningBalances = { KH1: { debit: 70, credit: 0 } };
    s.partnerOpeningBalanceTs = { KH1: Date.now() };
    s.initialBalances = { 131: { type: "debit", balance: 70 } };
    Object.assign(s.products[0], { initialStock: 50, actualStock: 50, _updatedAt: Date.now() });
  });
  await b.push(); await a.pull();
  const books = s => [s.state.partnerOpeningBalances.KH1.debit, s.state.initialBalances[131].balance, s.state.products[0].initialStock];
  assert.deepStrictEqual([books(a), books(b)], [[10, 10, 5], [10, 10, 5]]);
  await decide(a, "KH1", true);
  await decide(a, "P1", true);
  await b.pull();
  assert.deepStrictEqual([books(a), books(b)], [[70, 70, 50], [70, 70, 50]]);
});

test("thẻ duyệt: thoát HTML, nút chỉ có với quản trị viên", async () => {
  const { a, b } = await heldPair();
  Object.values(a.state.lockHolds).forEach(h => { if (h.local) h.local.partnerName = "<img src=x onerror=alert(1)>"; h.by = "<b>x</b>"; });
  const html = a.run("lockHoldsHtml()");
  assert.ok(!/<img|<b>x/.test(html));
  assert.ok(/Duyệt/.test(html) && /Từ chối/.test(html) && /BH-001/.test(html) && /100 → 150/.test(html));
  assert.ok(/Đổi: Diễn giải, Đối tác, Số tiền/.test(html), "nêu mục bị đổi");
  assert.ok(!/decideLockHold/.test(b.run("lockHoldsHtml()")));
  const host = { innerHTML: "" };
  a.sandbox.document.getElementById = id => id === "lock-holds-host" ? host : null;
  await decide(a, "BH-001", false);
  assert.ok(/chờ duyệt \(2\)/.test(host.innerHTML), "thẻ vẽ lại sau quyết định");
});

// ---- Các tình huống do người soát độc lập tìm ra ----
test("phiếu thu/chi chỉ đổi tài khoản vẫn được giữ, không mất", async () => {
  const cloud = new FakeCloud();
  const a = station(cloud, "admin", "admin"), b = station(cloud, "ketoan", "accountant");
  const pay = { id: "PC-1", type: "payment", date: "2026-10-05", amount: 10, paymentMethod: "111", entries: [{ debit: "331", credit: "111", amount: 10 }], _updatedAt: 1 };
  a.edit(s => { s.vouchers = [pay]; });
  await a.push(); await b.pull();
  a.edit(lockOctober); await a.push();
  b.edit(s => { s.vouchers = [{ ...s.vouchers[0], entries: [{ debit: "642", credit: "111", amount: 10 }], _updatedAt: Date.now() }]; });
  await b.push();
  assert.deepStrictEqual(b.holds().map(h => [h.kind, h.id, h.local.entries[0].debit]), [["edit", "PC-1", "642"]]);
});

test("xóa đối tác mà chứng từ kỳ khóa còn dùng cũng bị giữ", async () => {
  const cloud = new FakeCloud();
  const a = station(cloud, "admin", "admin"), b = station(cloud, "ketoan", "accountant");
  a.edit(s => {
    s.partners = [{ id: "KH1", name: "A", type: "retail", _updatedAt: 1 }, { id: "KH9", name: "B", type: "retail", _updatedAt: 1 }];
    s.vouchers = [{ ...sale("BH-001", "2026-10-05", 100, 1), partnerId: "kh1" }];
  });
  await a.push(); await b.pull();
  a.edit(lockOctober); await a.push();
  b.remove("BH-001");
  b.edit(s => { s.partners = []; b.run("trackDeletedIds")(["KH1", "KH9"], "partner"); });
  await b.push(); await a.pull();
  [a, b].forEach(s => assert.deepStrictEqual(plain(s.state.partners).map(p => p.id), ["KH1"], "đối tác không liên quan vẫn xóa được"));
  assert.deepStrictEqual(a.holds().map(h => h.id).sort(), ["BH-001", "KH1"]);
});

async function withSecondAdmin() {
  const pair = await heldPair();
  const c = station(pair.cloud, "admin2", "admin");
  await c.pull();
  return { ...pair, c };
}

test("hai quản trị viên cùng duyệt một bản ghi: chỉ vào sổ một lần", async () => {
  const { a, b, c } = await withSecondAdmin();
  b.edit(s => { s.vouchers.push(sale("BH-003", "2026-11-09", 7, Date.now())); });
  await b.push(); await a.pull(); await c.pull();
  const results = await Promise.all([decide(a, "BH-003", true), decide(c, "BH-003", true)]);
  assert.equal(results.filter(Boolean).length, 1);
  await a.push(); await c.pull(); await a.pull(); await b.pull();
  [a, b, c].forEach(s => assert.equal(s.vouchers().filter(([, amount]) => amount === 300).length, 1));
});

test("máy có dữ liệu cũ không quyết định ngược lại; duyệt thắng từ chối khi gộp", async () => {
  const { a, c } = await withSecondAdmin();
  assert.equal(await decide(a, "BH-001", true), true);
  assert.equal(await decide(c, "BH-001", false), false, "đã tải về trước khi quyết định");
  assert.equal(c.holds().find(h => h.id === "BH-001").status, "approved");
  const merge = a.run("cloudSyncMergeLockHolds");
  const yes = { x: { status: "approved", decidedAt: 1 } }, no = { x: { status: "rejected", decidedAt: 9 } };
  assert.deepStrictEqual([plain(merge(yes, no)), plain(merge(no, yes))], [yes, yes]);
});

test("mất kết nối cloud thì chưa cho quyết định", async () => {
  const { a } = await heldPair();
  a.run("cloudSyncActive = false");
  assert.equal(await decide(a, "BH-001", true), false);
  assert.deepStrictEqual(a.vouchers(), BOOK);
  a.sandbox.cloudSyncSettings.enabled = false;
  assert.equal(await decide(a, "BH-001", true), true, "máy dùng riêng, không bật đồng bộ");
});

test("đã duyệt nhưng chưa đẩy được, khóa sổ lại mở rộng: không bị giữ lại", async () => {
  const { cloud, a, c } = await withSecondAdmin();
  cloud.failPush = true;
  for (const id of ["BH-001", "BH-002", "BH-003"]) assert.equal(await decide(a, id, true), true);
  cloud.failPush = false;
  c.edit(s => { s.lockedThrough = "2026-11-01"; s.lockedThroughInfo = { by: "admin2", at: new Date(Date.now() + 5000).toISOString() }; });
  assert.equal(await c.push(), true);
  assert.equal(await a.push(), true);
  await c.pull();
  const book = [["BH-001", 150], ["BH-003", 300], ["BH-010", 900], ["BH-011", 50]];
  [a, c].forEach(s => { assert.deepStrictEqual(s.vouchers(), book); assert.equal(s.run("getPendingLockHolds()").length, 0); });
});

test("máy tắt sau khi giữ nhưng trước khi ghi đĩa: không mất thay đổi nào", async () => {
  const { a, b } = await lockedPair();
  offlineWork(b);
  const onDisk = plain(b.state);
  b.run("cloudSyncPersistPullDeltaToCache = async () => { throw new Error('crash'); }");
  await b.pull().catch(() => {});
  const b2 = b.restart(onDisk);
  b2.run("cloudSyncRestoreBaselineFromConfirmedCache()");
  await b2.push(); await a.pull();
  assert.deepStrictEqual(a.holds().map(h => h.id).sort(), ["BH-001", "BH-002", "BH-003"]);
  assert.deepStrictEqual(a.vouchers(), BOOK);
});

test("duyệt với số mới: phiếu liên kết của chứng từ đó trỏ sang số mới", async () => {
  const { a, b } = await lockedPair();
  offlineWork(b);
  b.edit(s => { s.vouchers.push({ ...sale("PT-1", "2026-11-04", 5, Date.now()), type: "receipt", escrowRefId: "BH-003" }); });
  await b.push(); await a.pull();
  a.edit(s => { s.vouchers.push(sale("BH-003", "2026-11-09", 7, Date.now()), { ...sale("PT-2", "2026-11-09", 5, Date.now()), type: "receipt", escrowRefId: "BH-003" }); });
  await a.push();
  assert.equal(await decide(a, "BH-003", true), true);
  const newId = a.vouchers().find(([, amount]) => amount === 300)[0];
  const ref = id => a.state.vouchers.find(v => v.id === id).escrowRefId;
  assert.deepStrictEqual([ref("PT-1"), ref("PT-2")], [newId, "BH-003"]);
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}\n  ${e.stack}`); }
  }
  if (failed) { console.error(`${failed} lock-holds test(s) failed`); process.exit(1); }
  console.log(`lock holds tests passed (${tests.length})`);
})();
