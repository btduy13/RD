// Sync throughput bench against the in-memory fake server. NOT part of `npm test`:
// it reports numbers, it does not assert them.
//
// What each number means:
//   rpc        round trips to the server, by RPC name. This is what a real
//              deployment pays wall-clock latency for; the fake answers in
//              microseconds, so it is the honest unit here.
//   bytes      JSON size of what crossed the boundary, in and out.
//   cpuMs      client time with a zero-latency server: JSON clone + merge only.
//   latencyMs  cpuMs plus rpc * the per-round-trip latency named on the line.
//              Modelled, not measured: the fake server has no network.
//
// Usage: node tests/sync-throughput-bench.js [voucherCount]
const helpers = require("./helpers/fake-versioned-cloud");
const { FakeServer } = helpers;

const VOUCHERS = Number(process.argv[2]) || 10000;
const PRODUCTS = Math.round(VOUCHERS * 0.14);
const PARTNERS = Math.round(VOUCHERS * 0.95);
// Supabase round-trip from a Vietnamese desktop to the nearest region.
const LATENCIES_MS = [40, 120];

const bytes = value => Buffer.byteLength(JSON.stringify(value === undefined ? null : value));

function instrument(server) {
  // `waves` is the sequential depth: a call that starts while another is still
  // in flight joins the current wave instead of adding one. Round trips are
  // what the server handles; waves are what the user waits for, and the two
  // differ wherever the client fans out.
  const meter = { calls: {}, out: 0, in: 0, waves: 0, inFlight: 0 };
  const inner = server.rpc.bind(server);
  server.rpc = async (station, name, p) => {
    meter.calls[name] = (meter.calls[name] || 0) + 1;
    if (meter.inFlight === 0) meter.waves += 1;
    meter.inFlight += 1;
    meter.out += bytes(p);
    try {
      const result = await inner(station, name, p);
      meter.in += bytes(result && result.data);
      return result;
    } finally {
      meter.inFlight -= 1;
    }
  };
  meter.reset = () => { meter.calls = {}; meter.out = 0; meter.in = 0; meter.waves = 0; };
  meter.total = () => Object.values(meter.calls).reduce((a, b) => a + b, 0);
  return meter;
}

function synthetic() {
  const stamp = Date.now() - 86400000;
  const state = {
    companyName: "Cong ty RD", accountingStandard: "TT200",
    vouchers: [], products: [], partners: [],
    cashEntries: [], escrowItems: [], initialBalances: {},
    partnerOpeningBalances: {}, partnerOpeningBalanceTs: {},
    deletedIds: [], deletedCloudKeys: [], _lastModified: stamp
  };
  for (let i = 0; i < PRODUCTS; i++) {
    state.products.push({ id: `SP${i}`, name: `San pham ${i}`, unit: "cai", initialStock: i % 50,
      stock: i % 50, avgCost: 1000 + i, _updatedAt: stamp, _sessionId: "seed" });
  }
  for (let i = 0; i < PARTNERS; i++) {
    state.partners.push({ id: `DT_${i}`, name: `Doi tac ${i}`, type: "retail", taxCode: `03${i}`,
      _updatedAt: stamp, _sessionId: "seed" });
  }
  for (let i = 0; i < VOUCHERS; i++) {
    const items = [];
    for (let k = 0; k < 3; k++) {
      items.push({ productId: `SP${(i * 3 + k) % PRODUCTS}`, qty: k + 1, price: 10000 + k,
        amount: (k + 1) * (10000 + k), cogsUnit: 8000, cogsAmount: (k + 1) * 8000 });
    }
    const total = items.reduce((s, it) => s + it.amount, 0);
    state.vouchers.push({
      id: `BH${String(i).padStart(6, "0")}`, type: "sales", date: "2025-06-01",
      partnerId: `DT_${i % PARTNERS}`, partnerName: `Doi tac ${i % PARTNERS}`,
      items, totalAmount: total, taxAmount: Math.round(total * 0.08),
      entries: [{ debit: "131", credit: "511", amount: total }],
      _updatedAt: stamp, _sessionId: "seed"
    });
  }
  return state;
}

function row(name, meter, cpuMs, extra = "") {
  const calls = Object.entries(meter.calls).map(([k, v]) => `${k}=${v}`).join(" ");
  const lat = LATENCIES_MS.map(ms => `${Math.round(cpuMs + meter.waves * ms)}ms@${ms}ms`).join(" / ");
  console.log(
    `${name.padEnd(30)} rpc=${String(meter.total()).padStart(4)} waves=${String(meter.waves).padStart(4)}  ` +
    `out=${(meter.out / 1048576).toFixed(2)}MB in=${(meter.in / 1048576).toFixed(2)}MB  ` +
    `cpu=${Math.round(cpuMs)}ms  modelled ${lat}  [${calls}]${extra ? "  " + extra : ""}`
  );
}

(async () => {
  const dataset = synthetic();
  console.log(`dataset: ${VOUCHERS} vouchers, ${PRODUCTS} products, ${PARTNERS} partners ` +
    `(${(bytes(dataset) / 1048576).toFixed(1)}MB of state)\n`);

  // Seed the cloud through the app's own push path, so the rows are exactly
  // what the app writes.
  const server = new FakeServer();
  const seeder = helpers.makeStation("seed", server, dataset);
  await seeder.startup();
  const meter = instrument(server);

  let t = Date.now();
  await seeder.push();
  row(`first push (${VOUCHERS + PRODUCTS + PARTNERS} rows)`, meter, Date.now() - t);
  const cloudRows = server.rows.size;

  // Cold full pull: a new machine.
  meter.reset();
  const cold = helpers.makeStation("cold", server);
  t = Date.now();
  await cold.startup();
  row(`cold full pull (${cloudRows} rows)`, meter, Date.now() - t,
    `vouchers=${cold.state.vouchers.length}`);

  // Quiet poll on a station that is already up to date.
  meter.reset();
  t = Date.now();
  await cold.pull({ reason: "poll", force: false });
  row("no-op poll", meter, Date.now() - t);

  // One voucher edited on the cold station, pushed.
  meter.reset();
  cold.state.vouchers[0].totalAmount += 1;
  cold.state.vouchers[0]._updatedAt = cold.run("Date.now()");
  cold.state._lastModified = cold.run("Date.now()");
  t = Date.now();
  await cold.push();
  row("one-voucher push", meter, Date.now() - t);

  // The other station picks that one row up.
  meter.reset();
  t = Date.now();
  await seeder.pull({ reason: "poll", force: false });
  row("incremental pull of 1 row", meter, Date.now() - t);
})();
