// Voucher id allocation against the versioned cloud.
//
// Ten stations that all submit a voucher at the same moment each have to pick a
// free number before they can push. The allocator therefore runs once per save
// on every station, and its cost lands on one Postgres instance at once. These
// tests pin both halves of that: the allocation must stay cheap on a real-sized
// book, and it must never hand the same number to two stations.
const assert = require('assert');
const { FakeServer, makeStation } = require('./helpers/fake-versioned-cloud.js');

function buildBook(server, prefix, count, { seedLocal = true } = {}) {
  const vouchers = [];
  for (let index = 1; index <= count; index++) {
    const id = `${prefix}${index}`;
    if (seedLocal) vouchers.push({ id, type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' });
    server.rows.set(`v_${id}`, { id: `v_${id}`, data: { id }, last_modified: 1000, sync_version: 1 });
  }
  server.version = 1;
  return vouchers;
}

function countRpc(server) {
  const stats = { calls: {}, rowsDownloaded: 0 };
  const inner = server.rpc.bind(server);
  server.rpc = async (station, name, params) => {
    const result = await inner(station, name, params);
    stats.calls[name] = (stats.calls[name] || 0) + 1;
    if (Array.isArray(result.data)) stats.rowsDownloaded += result.data.length;
    return result;
  };
  return stats;
}

// A station whose book is in sync must not re-read the book to pick the next
// number. The 10-station run failed here: every save paged the whole v_BH range
// twice, so the real server answered with "canceling statement due to statement
// timeout" and the clients retried the same scan.
async function testAllocationDoesNotPageTheWholePrefixRange() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'BH', 10000);
  const stats = countRpc(server);
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 0 })`);

  assert.equal(id, 'BH10001', 'allocation must continue above the highest known number');
  assert.ok(
    stats.rowsDownloaded <= 200,
    `allocation downloaded ${stats.rowsDownloaded} cloud rows; a synced station must not re-read its own book`
  );
  assert.ok(
    (stats.calls.rd_ids_by_prefix || 0) <= 1,
    `allocation made ${stats.calls.rd_ids_by_prefix || 0} prefix-scan calls; the synced path must not need them`
  );
}

// Uniqueness is the property the stress test asserts (no duplicated rows), so it
// has to survive the cheaper path.
async function testConcurrentStationsNeverShareANumber() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'BH', 500);
  const stations = Array.from({ length: 10 }, (_, index) =>
    makeStation(`S${String(index + 1).padStart(2, '0')}`, server, { vouchers }));

  const ids = await Promise.all(stations.map(station =>
    station.run(`getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 0 })`)));

  assert.equal(new Set(ids).size, stations.length, `ten stations must get ten distinct ids, got ${ids.join(',')}`);
  ids.forEach(id => assert.ok(
    Number(String(id).slice(2)) > 500,
    `${id} must be above every number already in the book`
  ));
}

// A station that is behind the cloud may not reuse a number the cloud already
// holds, even when its own book stops far short of it.
async function testAllocationSkipsNumbersOnlyTheCloudKnows() {
  const server = new FakeServer();
  buildBook(server, 'BH', 200, { seedLocal: false });
  const localVouchers = [{ id: 'BH10', type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' }];
  const station = makeStation('S01', server, { vouchers: localVouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 0 })`);

  assert.ok(
    Number(String(id).slice(2)) > 200,
    `${id} collides with a voucher that only exists in the cloud`
  );
}

// A lock row is another station's claim on a number that has no voucher row yet.
async function testAllocationSkipsNumbersAnotherStationReserved() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'BH', 50);
  server.rows.set('lock_v_BH51', {
    id: 'lock_v_BH51',
    data: { voucherId: 'BH51', reservedBy: 'other-station' },
    last_modified: server.now(),
    sync_version: 2
  });
  server.version = 2;
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 0 })`);

  assert.notEqual(id, 'BH51', 'a number another station reserved must not be handed out again');
  assert.ok(Number(String(id).slice(2)) > 51, `${id} must continue past the reserved number`);
}

// ĐMH and DMH are two spellings of one order book, so they share a number
// line: js/modules/purchase.js passes both and formats the new id with the
// first. A number the cloud holds under the other spelling is still taken.
async function testAllocationCountsSiblingPrefixes() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'ĐMH', 50);
  server.rows.set('v_DMH51', { id: 'v_DMH51', data: { id: 'DMH51' }, last_modified: 1000, sync_version: 1 });
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "ĐMH", prefixes: ["ĐMH", "DMH"], fallbackBase: 0 })`);

  assert.equal(id, 'ĐMH52', `${id} reuses a number the sibling spelling already holds in the cloud`);
}

async function run() {
  await testAllocationDoesNotPageTheWholePrefixRange();
  await testAllocationCountsSiblingPrefixes();
  await testConcurrentStationsNeverShareANumber();
  await testAllocationSkipsNumbersOnlyTheCloudKnows();
  await testAllocationSkipsNumbersAnotherStationReserved();
  console.log('voucher id allocation tests passed');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
