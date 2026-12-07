// Data-loss audit for the Supabase sync path (versioned-RPC mode).
// Plain node + assert; uses the in-memory fake server in tests/helpers, which
// loads the REAL js/cloud-sync.js into one vm context per station. No network.
//
// Every test here models one way a row can disappear or be silently overwritten
// between machines. A station is restarted the way js/state.js restarts it: the
// durable cache (localStorage "rd_accounting_online_cache") becomes the new
// state, and the same localStorage survives, checkpoint key included.
const assert = require("assert");
const helpers = require("./helpers/fake-versioned-cloud");
const { FakeServer } = helpers;

const CACHE_KEY = "rd_accounting_online_cache";
const CHECKPOINT_KEY = "rd_accounting_last_pulled_cloud_ts";

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const vIds = st => (st.state.vouchers || []).map(v => String(v.id)).sort();

// js/state.js: on boot the durable cache becomes `state`, the same localStorage
// is still there, and lastSyncState is deliberately NOT seeded from the cache.
function restartFromCache(name, server, old, opts = {}) {
  const cached = old.store.get(CACHE_KEY);
  const initial = cached ? JSON.parse(cached) : {};
  return helpers.makeStation(name, server, initial, Object.assign({ store: old.store }, opts));
}

// Make the durable cache write fail (full disk / SQLite down / quota).
function breakDurableCache(st) {
  const real = st.sandbox.localStorage.setItem;
  st.sandbox.localStorage.setItem = (k, v) => {
    if (k === CACHE_KEY) throw new Error("DISK_FULL");
    return real(k, v);
  };
  return () => { st.sandbox.localStorage.setItem = real; };
}

async function seeded() {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  A.state.vouchers.push({ id: "PT1", type: "receipt", amount: 1, _updatedAt: Date.now(), _sessionId: "session-A" });
  await A.push();
  const B = helpers.makeStation("B", server);
  await B.startup();
  assert.deepStrictEqual(vIds(B), ["PT1"], "precondition: B pulled the seed voucher");
  return { server, A, B };
}

// A station that worked offline first has a durable cache with no
// _lastPulledCloudTs in it. After its first cloud pull the checkpoint lives
// only in localStorage, so a cache write that never lands leaves the two
// stores disagreeing, and localStorage wins on the next boot (js/state.js:73).
async function strandedFirstPull() {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  A.state.vouchers.push({ id: "PT1", type: "receipt", amount: 1, _updatedAt: Date.now(), _sessionId: "session-A" });
  A.state.vouchers.push({ id: "PT2", type: "receipt", amount: 2, _updatedAt: Date.now(), _sessionId: "session-A" });
  await A.push();

  // B worked offline: a local voucher in its cache, no checkpoint of any kind.
  const offline = {
    companyName: "Cong ty RD",
    vouchers: [{ id: "LOCAL1", type: "payment", amount: 9, _updatedAt: Date.now(), _sessionId: "session-B" }],
    products: [], partners: [], cashEntries: [], escrowItems: [],
    initialBalances: {}, partnerOpeningBalances: {}, partnerOpeningBalanceTs: {},
    deletedIds: [], deletedCloudKeys: [], _lastModified: Date.now()
  };
  const B = helpers.makeStation("B", server, offline);
  B.store.set(CACHE_KEY, JSON.stringify(offline));
  assert.strictEqual(B.store.has(CHECKPOINT_KEY), false, "precondition: no checkpoint before the first pull");

  breakDurableCache(B);
  await B.startup();
  return { server, A, B };
}

test("first cloud pull that fails to reach the durable cache must not strand the station", async () => {
  const { server, B } = await strandedFirstPull();
  assert.deepStrictEqual(vIds(B), ["LOCAL1", "PT1", "PT2"], "precondition: the pull merged in memory");

  // Crash before anything reached the cache, then boot again.
  const B2 = restartFromCache("B2", server, B);
  assert.deepStrictEqual(vIds(B2), ["LOCAL1"], "precondition: the cache still holds only the offline voucher");
  await B2.restartStartup();
  assert.deepStrictEqual(
    vIds(B2), ["LOCAL1", "PT1", "PT2"],
    "the cloud vouchers must arrive again after the crash, not be skipped by an orphaned checkpoint"
  );
});

// The pull is not the only durable writer of the checkpoint: a committed push
// acknowledges its own version too. That must not hand back the checkpoint the
// failed pull withheld.
test("a push after a pull whose cache write failed must not advance the checkpoint either", async () => {
  const { server, B } = await strandedFirstPull();
  assert.deepStrictEqual(vIds(B), ["LOCAL1", "PT1", "PT2"], "precondition: merged in memory only");

  // B now does ordinary work and pushes it. The push commits and acks.
  B.state.vouchers.push({ id: "PC9", type: "payment", amount: 3, _updatedAt: B.run("Date.now()"), _sessionId: "session-B" });
  B.state._lastModified = B.run("Date.now()");
  assert.strictEqual(await B.push(), true);
  assert.ok(server.rows.has("v_PC9"), "precondition: the push reached the cloud");

  const B2 = restartFromCache("B2", server, B);
  await B2.restartStartup();
  assert.ok(vIds(B2).includes("PT2"), "PT2 must still come back after the restart");
});

/* ------------------------------------------------------------------------
   Equal-stamp divergence. A local repair or load-time migration that rewrites
   a user-owned field without bumping _updatedAt makes the two copies disagree
   at the same stamp. cloudSyncEntityNeedsPush is false there and the merge
   keeps the local copy, so the row never converges and nothing reports it.
   Measured on the live dataset by the lead: 281 products (initialStock),
   21 vouchers (partnerId), 48 partners (type).
   ------------------------------------------------------------------------ */

// Rewrite a field the way an unstamped local repair does: no _updatedAt bump.
function mutateWithoutRestamping(st, entityKey, id, patch) {
  const item = (st.state[entityKey] || []).find(x => String(x.id) === id);
  assert.ok(item, `precondition: ${entityKey} ${id} exists locally`);
  const stampBefore = item._updatedAt;
  Object.assign(item, patch);
  assert.strictEqual(item._updatedAt, stampBefore, "the repair must not restamp (that is the bug being modelled)");
  return item;
}

async function divergedStation() {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  const stamp = Date.now();
  A.state.products.push({ id: "A", name: "San pham A", initialStock: 0, stock: 5, _updatedAt: stamp, _sessionId: "session-A" });
  A.state.partners.push({ id: "18/", name: "Khach le", type: "customer", _updatedAt: stamp, _sessionId: "session-A" });
  A.state.vouchers.push({ id: "BH39527", type: "sales", partnerId: "BANLET02/2025(CH)", _updatedAt: stamp, _sessionId: "session-A" });
  await A.push();
  const B = helpers.makeStation("B", server);
  await B.startup();
  // B's load-time normalisation and repairs rewrite user fields in place.
  mutateWithoutRestamping(B, "products", "A", { initialStock: 1411.5 });
  // "retail" would be the load-time alias of "customer", not a disagreement; "supplier" is a real one.
  mutateWithoutRestamping(B, "partners", "18/", { type: "supplier" });
  mutateWithoutRestamping(B, "vouchers", "BH39527", { partnerId: "DT_1132" });
  return { server, A, B };
}

test("an unstamped local repair of a user field is never pushed and never pulled back", async () => {
  const { server, A, B } = await divergedStation();
  B.state._lastModified = B.run("Date.now()");
  assert.strictEqual(await B.push(), true);
  assert.strictEqual(server.rows.get("p_A").data.initialStock, 0, "the cloud still holds the original value");
  await B.pull({ reason: "poll" });
  assert.strictEqual(
    B.state.products.find(p => p.id === "A").initialStock, 1411.5,
    "and the pull keeps the local value: the two never converge"
  );
  await A.pull({ reason: "poll" });
  assert.strictEqual(A.state.products.find(p => p.id === "A").initialStock, 0, "station A never learns of B's value");
});

test("the equal-stamp divergence detector lists the user fields and ignores derived ones", async () => {
  const { B } = await divergedStation();
  // Recalc rewrote derived fields too; those must not be reported.
  const product = B.state.products.find(p => p.id === "A");
  product.stock = 999;
  product.avgCost = 12;
  B.state.vouchers.find(v => v.id === "BH39527").entries = [{ debit: "131", amount: 7 }];

  const result = await B.run(`(async () => {
    const rows = await cloudSyncFetchAllRows();
    return cloudSyncFindEqualStampDivergence(cloudSyncStateFromRows(rows).state, state);
  })()`);
  assert.strictEqual(result.total, 3, "one row per diverged entity: " + JSON.stringify(result.byField));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(result.byEntity)), { vouchers: 1, products: 1, partners: 1 });
  assert.deepStrictEqual(Object.keys(result.byField).sort(),
    ["partners.type", "products.initialStock", "vouchers.partnerId"],
    "derived fields (stock, avgCost, entries) must not be reported: " + JSON.stringify(result.byField));
  const productSample = result.samples.find(s => s.entity === "products");
  assert.strictEqual(
    JSON.stringify(productSample.fields.map(f => [f.field, f.cloud, f.local])),
    JSON.stringify([["initialStock", "0", "1411.5"]])
  );
});

test("an identical row reports no divergence even after recalc rewrote its derived fields", async () => {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  const stamp = Date.now();
  A.state.products.push({ id: "A", name: "San pham A", initialStock: 3, stock: 1, avgCost: 1, _updatedAt: stamp });
  A.state.vouchers.push({
    id: "BH1", type: "sales", totalAmount: 100, entries: [{ debit: "131", amount: 100 }],
    items: [{ productId: "A", price: 10, amount: 100, cogsUnit: 4, cogsAmount: 40 }], _updatedAt: stamp
  });
  await A.push();
  const B = helpers.makeStation("B", server);
  await B.startup();
  // Only recalc-owned fields move on B. actualStock is deliberately not one of
  // them: the opening-stock form and the Excel import write it.
  Object.assign(B.state.products.find(p => p.id === "A"), { stock: 77, avgCost: 9, totalValue: 693 });
  const voucher = B.state.vouchers.find(v => v.id === "BH1");
  voucher.entries = [{ debit: "131", amount: 100 }, { credit: "511", amount: 100 }];
  voucher.items[0].cogsUnit = 6;
  voucher.items[0].cogsAmount = 60;
  voucher.excelRow = 42;

  const result = await B.run(`(async () => {
    const rows = await cloudSyncFetchAllRows();
    return cloudSyncFindEqualStampDivergence(cloudSyncStateFromRows(rows).state, state);
  })()`);
  assert.strictEqual(result.total, 0, "recalc noise must not be reported as divergence: " + JSON.stringify(result.byField));

  // actualStock is typed input, so moving it must be reported.
  B.state.products.find(p => p.id === "A").actualStock = 1411.5;
  const after = await B.run(`(async () => {
    const rows = await cloudSyncFetchAllRows();
    return cloudSyncFindEqualStampDivergence(cloudSyncStateFromRows(rows).state, state);
  })()`);
  assert.strictEqual(after.total, 1, "an opening-stock change at an equal stamp must be reported");
  assert.strictEqual(after.byField["products.actualStock"], 1);
});

test("the partner type alias customer = retail is not reported as divergence", async () => {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  A.state.partners.push({ id: "KH1", name: "Khach", type: "customer", _updatedAt: Date.now() });
  await A.push();
  const B = helpers.makeStation("B", server);
  await B.startup();
  // js/state.js rewrites customer to retail on every load, unstamped.
  B.state.partners.find(p => p.id === "KH1").type = "retail";
  const result = await B.run(`(async () => {
    const rows = await cloudSyncFetchAllRows();
    return cloudSyncFindEqualStampDivergence(cloudSyncStateFromRows(rows).state, state);
  })()`);
  assert.strictEqual(result.total, 0, "alias reported as divergence: " + JSON.stringify(result.byField));
});

test("recalc-priced inventory adjustments and the actualStock backfill are not divergence; typed changes still are", async () => {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  const stamp = Date.now();
  A.state.products.push({ id: "P", name: "San pham P", initialStock: 11, initialCost: 5, _updatedAt: stamp });
  A.state.vouchers.push({
    id: "DK1", type: "inventory_adjust", amount: 6480, totalAmount: 6480,
    items: [{ productId: "P", qty: 2, adjustDir: "out", price: 3240, amount: 6480 }], _updatedAt: stamp
  });
  A.state.vouchers.push({
    id: "BH1", type: "sales", amount: 100, totalAmount: 100,
    items: [{ productId: "P", qty: 1, price: 100, amount: 100 }], _updatedAt: stamp
  });
  await A.push();
  const B = helpers.makeStation("B", server);
  await B.startup();
  // B's recalc priced the adjustment at a different running average; its load filled actualStock from initialStock.
  const dk = B.state.vouchers.find(v => v.id === "DK1");
  Object.assign(dk, { amount: 0, totalAmount: 0 });
  Object.assign(dk.items[0], { price: 0, amount: 0 });
  const product = B.state.products.find(p => p.id === "P");
  product.actualStock = 11;
  const divergence = () => B.run(`(async () => {
    const rows = await cloudSyncFetchAllRows();
    return cloudSyncFindEqualStampDivergence(cloudSyncStateFromRows(rows).state, state);
  })()`);
  assert.strictEqual((await divergence()).total, 0, "recalc noise reported: " + JSON.stringify((await divergence()).byField));

  // A typed quantity on the adjustment, a typed sales price, and an actualStock that is not the backfill are data.
  dk.items[0].qty = 3;
  B.state.vouchers.find(v => v.id === "BH1").items[0].price = 90;
  product.actualStock = 12;
  const after = await divergence();
  assert.deepStrictEqual(Object.keys(after.byField).sort(), ["products.actualStock", "vouchers.items"]);
  assert.strictEqual(after.byField["vouchers.items"], 2);
});

test("equal-stamp convergence is off by default and pushes the user field when switched on", async () => {
  const { server, B } = await divergedStation();
  B.state._lastModified = B.run("Date.now()");
  await B.push();
  assert.strictEqual(server.rows.get("part_18/").data.type, "customer", "off by default: nothing is resolved");

  B.run("cloudSyncSettings.convergeEqualStampUserFields = true");
  B.state._lastModified = B.run("Date.now()");
  assert.strictEqual(await B.push(), true);
  assert.strictEqual(server.rows.get("part_18/").data.type, "supplier", "switched on: the local user value is pushed");
  assert.strictEqual(server.rows.get("p_A").data.initialStock, 1411.5);
  assert.strictEqual(server.rows.get("v_BH39527").data.partnerId, "DT_1132");
});

/* ------------------------------------------------------------------------
   Crash and concurrency around the write path.
   ------------------------------------------------------------------------ */

test("a push that dies between transaction batches loses nothing on restart", async () => {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  const stamp = Date.now();
  for (let i = 0; i < 600; i++) {
    A.state.vouchers.push({ id: `BH${String(i).padStart(4, "0")}`, type: "sales", totalAmount: i,
      _updatedAt: stamp, _sessionId: "session-A" });
  }
  A.state._lastModified = A.run("Date.now()");
  // SQLite already holds the local edits; only the cloud write is in flight.
  A.store.set(CACHE_KEY, JSON.stringify(A.state));

  let commits = 0;
  server.hooks.rd_apply_sync_transaction = () => {
    commits += 1;
    if (commits === 2) throw new Error("NETWORK_DOWN");
  };
  await A.push().then(() => {}, () => {});
  const committed = [...server.rows.keys()].filter(k => k.startsWith("v_BH")).length;
  assert.ok(committed > 0 && committed < 600, `a partial push is expected, got ${committed} of 600`);

  // The machine comes back. Everything must still reach the cloud.
  delete server.hooks.rd_apply_sync_transaction;
  const A2 = restartFromCache("A2", server, A, { sessionId: "session-A" });
  await A2.restartStartup();
  await A2.push();
  assert.strictEqual(
    [...server.rows.keys()].filter(k => k.startsWith("v_BH")).length, 600,
    "every voucher of the interrupted push must be in the cloud after the restart"
  );
  assert.deepStrictEqual(vIds(A2).length, 600, "and the station still holds them all");
});

test("a row committed behind the snapshot cursor during a full pull arrives on the next poll", async () => {
  const server = new FakeServer();
  const A = helpers.makeStation("A", server, { companyName: "Cong ty RD", _lastModified: Date.now() - 50000 });
  await A.startup();
  const stamp = Date.now();
  const pageSize = A.run("CLOUD_SYNC_PAGE_SIZE");
  // Enough rows that the snapshot needs more than one page.
  for (let i = 0; i < pageSize + 50; i++) {
    A.state.vouchers.push({ id: `BH${String(i).padStart(5, "0")}`, type: "sales", totalAmount: i,
      _updatedAt: stamp, _sessionId: "session-A" });
  }
  A.state._lastModified = A.run("Date.now()");
  await A.push();

  // While B pages through the snapshot two rows change, in this order:
  //   1. v_AAAA-LATE, whose id sorts BEFORE the cursor, so no page can carry it;
  //   2. the last voucher, which is still AHEAD of the cursor and so arrives on
  //      page 2 carrying a HIGHER version than the row that was missed.
  // Taking the watermark from the rows that did arrive would therefore park the
  // checkpoint past the missed row and skip it for good.
  const B = helpers.makeStation("B", server);
  const lastVoucherKey = `v_BH${String(pageSize + 49).padStart(5, "0")}`;
  let page = 0;
  server.hooks.rd_sync_snapshot = () => {
    page += 1;
    if (page !== 2) return; // page 1 has been served; the cursor is past this id
    server.version += 1;
    server.rows.set("v_AAAA-LATE", {
      id: "v_AAAA-LATE",
      data: { id: "AAAA-LATE", type: "sales", totalAmount: 42, _updatedAt: stamp + 1, _sessionId: "session-C" },
      last_modified: stamp + 1, sync_version: server.version, updated_by: "C|session-C"
    });
    server.version += 1;
    const ahead = server.rows.get(lastVoucherKey);
    ahead.data = Object.assign({}, ahead.data, { totalAmount: 777, _updatedAt: stamp + 2, _sessionId: "session-C" });
    ahead.sync_version = server.version;
  };
  await B.startup();
  delete server.hooks.rd_sync_snapshot;
  assert.ok(!vIds(B).includes("AAAA-LATE"), "precondition: the snapshot could not contain the missed row");
  assert.strictEqual(
    B.state.vouchers.find(v => `v_${v.id}` === lastVoucherKey).totalAmount, 777,
    "precondition: the later, higher-version change did arrive on page 2"
  );

  await B.pull({ reason: "poll", force: false });
  assert.ok(
    vIds(B).includes("AAAA-LATE"),
    "the checkpoint must stay at the pre-pagination version so the next delta refetches the missed row"
  );
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try { await fn(); console.log("ok - " + name); }
    catch (err) { failed++; console.error("FAIL - " + name + "\n  " + (err && err.message)); }
  }
  if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
  console.log(`${tests.length} sync loss-audit tests passed`);
})();
