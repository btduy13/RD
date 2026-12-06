// Voucher id allocation against the versioned cloud.
//
// Ten stations that all submit a voucher at the same moment each have to pick a
// free number before they can push. The allocator therefore runs once per save
// on every station, and its cost lands on one Postgres instance at once. These
// tests pin both halves of that: the allocation must stay cheap on a real-sized
// book, and it must never hand the same number to two stations.
const assert = require('assert');
const { FakeServer, makeStation } = require('./helpers/fake-versioned-cloud.js');

function buildBook(server, prefix, count, { seedLocal = true, padLength = 0 } = {}) {
  const vouchers = [];
  for (let index = 1; index <= count; index++) {
    const id = `${prefix}${padLength > 0 ? String(index).padStart(padLength, '0') : index}`;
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

// The number is the identity; the padding is only how one station spells it.
// js/modules/purchase.js writes ĐMH00051, a row the cloud kept from an older
// build is spelled ĐMH51, and renumber spells a new id with the pad width of
// the id it collided with. The scan this allocator replaced read all three as
// number 51, because it parsed the digits off the end and ignored their width.
async function testAllocationCountsUnpaddedSpellings() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'DMH', 50, { padLength: 5 });
  server.rows.set('v_DMH51', { id: 'v_DMH51', data: { id: 'DMH51' }, last_modified: 1000, sync_version: 1 });
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "DMH", padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'DMH00052', `${id} reuses number 51, which the cloud already holds as v_DMH51`);
}

// The same gap reached through the sibling spelling: the cloud row is both
// unpadded and written under the other prefix of the one book.
async function testAllocationCountsUnpaddedSiblingSpellings() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'ĐMH', 50, { padLength: 5 });
  server.rows.set('v_DMH51', { id: 'v_DMH51', data: { id: 'DMH51' }, last_modified: 1000, sync_version: 1 });
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(
    `getCloudSafeVoucherId({ prefix: "ĐMH", prefixes: ["ĐMH", "DMH"], padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'ĐMH00052', `${id} reuses number 51, which the cloud already holds as v_DMH51`);
}

// A lock is a claim on a number, not on a string. The renumber path in
// js/cloud-sync.js derives its pad width from the id it collided with, so the
// station next to this one can hold number 51 as lock_v_DMH51 while this one
// is about to ask for lock_v_DMH00051. Both inserts succeed; the number goes
// out twice. The old scan parsed the lock range the same way as the voucher
// range, so it never did that.
async function testAllocationCountsUnpaddedLockSpellings() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'DMH', 50, { padLength: 5 });
  server.rows.set('lock_v_DMH51', {
    id: 'lock_v_DMH51',
    data: { voucherId: 'DMH51', reservedBy: 'other-station' },
    last_modified: server.now(),
    sync_version: 2
  });
  server.version = 2;
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "DMH", padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'DMH00052', `${id} reuses number 51, which another station holds as lock_v_DMH51`);
}

function escapeRegExpForTest(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The rule js/cloud-sync.js getMaxVoucherSequenceFromRows applied to every
// scanned page: case-sensitive prefix match, because rd_ids_by_prefix is a
// LIKE, then the whole remainder parsed as digits.
function oldScanTakenNumbers(ids, prefixes, rowPrefix = 'v_') {
  const taken = new Set();
  ids.forEach(id => {
    prefixes.forEach(prefix => {
      if (!String(id).startsWith(`${rowPrefix}${prefix}`)) return;
      const match = String(id).slice(rowPrefix.length)
        .match(new RegExp(`^${escapeRegExpForTest(prefix)}(\\d+)$`, 'i'));
      if (match) taken.add(Number(match[1]) || 0);
    });
  });
  return taken;
}

// Deterministic LCG, so a failing round is reproducible from its seed alone.
function makeRandom(seed) {
  let value = seed;
  return () => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value / 2147483648;
  };
}

const SPELLING_PREFIXES = ['ĐMH', 'DMH'];
// What the station under test writes: prefix ĐMH padded to 5.
const OWN_PREFIX = 'ĐMH';
const OWN_PAD = 5;

// Scatter rows over the given numbers, each under a random spelling of the one
// book: either prefix, any width of leading zeros the probe claims to cover,
// as a voucher row live or tombstoned, or as another station's reservation
// lock. maxDigits comes from the allocator's own cap, so widening the cap
// widens the test instead of leaving it behind.
function seedMixedSpellings(server, numbers, count, nextRandom, maxDigits) {
  for (let index = 0; index < count; index++) {
    const number = numbers[Math.floor(nextRandom() * numbers.length)];
    const prefix = SPELLING_PREFIXES[Math.floor(nextRandom() * SPELLING_PREFIXES.length)];
    const natural = String(number).length;
    const isLock = nextRandom() < 0.35;
    let width = natural + Math.floor(nextRandom() * (maxDigits - natural + 1));
    const spell = padTo => `${prefix}${String(number).padStart(padTo, '0')}`;
    // The lock the station would take for itself is deliberately not probed:
    // rd_reserve_voucher_id checks and ages that one. Seeding it would assert
    // behaviour the allocator does not promise, so spell locks another way.
    // Past 99999 padLength 5 stops padding, so the own spelling is whatever
    // width the number naturally has, not width 5.
    const ownSpelling = `${OWN_PREFIX}${String(number).padStart(OWN_PAD, '0')}`;
    if (isLock && spell(width) === ownSpelling) width = Math.min(width + 1, maxDigits);
    const voucherId = spell(width);
    const rowPrefix = isLock && voucherId !== ownSpelling ? 'lock_v_' : 'v_';
    const data = rowPrefix === 'lock_v_'
      ? { voucherId, reservedBy: 'other-station' }
      : { id: voucherId, _deleted: nextRandom() < 0.25 || undefined };
    server.rows.set(`${rowPrefix}${voucherId}`, {
      id: `${rowPrefix}${voucherId}`,
      data,
      last_modified: server.now(),
      sync_version: 1
    });
  }
}

// Hold the allocator to the old scan's answer on books that mix the spellings:
// a number that scan counted as taken must never come back out, whatever width
// of zeros or which prefix the cloud row happens to carry.
async function testAllocationNeverReturnsANumberTheOldScanCounted() {
  const nextRandom = makeRandom(20261206);
  const maxDigits = makeStation('probe', new FakeServer()).run('CLOUD_SYNC_ID_PROBE_MAX_DIGITS');

  for (let round = 0; round < 25; round++) {
    const server = new FakeServer();
    const vouchers = buildBook(server, 'ĐMH', 40, { padLength: 5 });
    const numbers = [];
    for (let number = 41; number <= 90; number++) numbers.push(number);
    seedMixedSpellings(server, numbers, 12, nextRandom, maxDigits);
    const station = makeStation(`S${round}`, server, { vouchers });
    // Snapshot before allocating: the reservation this call takes would
    // otherwise show up in the oracle as a row that claims its own number.
    const ids = [...server.rows.keys()];

    const id = await station.run(
      `getCloudSafeVoucherId({ prefix: "ĐMH", prefixes: ["ĐMH", "DMH"], padLength: 5, fallbackBase: 0 })`);

    const taken = new Set([
      ...oldScanTakenNumbers(ids, SPELLING_PREFIXES, 'v_'),
      ...oldScanTakenNumbers(ids, SPELLING_PREFIXES, 'lock_v_')
    ]);
    const allocated = Number(String(id).replace(/^\D+/, ''));
    assert.ok(
      !taken.has(allocated),
      `round ${round}: ${id} is number ${allocated}, which the old scan already counted as taken`
    );
  }
}

// The allocator can only be as right as its probe, so pin the probe itself:
// over one window its set of taken numbers must equal, in both directions,
// what the old scan would have read off the same rows. Equality is the point.
// Missing one hands a number out twice; inventing one burns a number.
async function testProbeMatchesTheOldScanExactly() {
  const nextRandom = makeRandom(70114);
  const maxDigits = makeStation('probe', new FakeServer()).run('CLOUD_SYNC_ID_PROBE_MAX_DIGITS');
  // Windows that straddle a digit-count change, where padLength 5 stops
  // padding: 99 to 100, and 99999 to 100000.
  const windows = [[41, 90], [80, 129], [99975, 100024]];

  for (let round = 0; round < 30; round++) {
    const [first, last] = windows[round % windows.length];
    const numbers = [];
    for (let number = first; number <= last; number++) numbers.push(number);
    const server = new FakeServer();
    seedMixedSpellings(server, numbers, 16, nextRandom, maxDigits);
    const station = makeStation(`S${round}`, server);

    const probed = await station.run(`fetchTakenVoucherSequenceNumbers(${JSON.stringify(numbers)}, {
      prefix: ${JSON.stringify(OWN_PREFIX)}, prefixes: ${JSON.stringify(SPELLING_PREFIXES)},
      padLength: ${OWN_PAD}, rowPrefix: "v_", client: supabaseClient })`);

    const ids = [...server.rows.keys()];
    const inWindow = new Set(numbers);
    const expected = [
      ...oldScanTakenNumbers(ids, SPELLING_PREFIXES, 'v_'),
      ...oldScanTakenNumbers(ids, SPELLING_PREFIXES, 'lock_v_')
    ].filter(number => inWindow.has(number));
    const sort = values => [...new Set(values)].sort((a, b) => a - b);

    assert.deepEqual(
      sort([...probed]),
      sort(expected),
      `round ${round}: window ${first}-${last} probed ${sort([...probed])}, old scan read ${sort(expected)}`
    );
  }
}

async function run() {
  await testAllocationDoesNotPageTheWholePrefixRange();
  await testAllocationCountsSiblingPrefixes();
  await testAllocationCountsUnpaddedSpellings();
  await testAllocationCountsUnpaddedSiblingSpellings();
  await testAllocationCountsUnpaddedLockSpellings();
  await testAllocationNeverReturnsANumberTheOldScanCounted();
  await testProbeMatchesTheOldScanExactly();
  await testConcurrentStationsNeverShareANumber();
  await testAllocationSkipsNumbersOnlyTheCloudKnows();
  await testAllocationSkipsNumbersAnotherStationReserved();
  console.log('voucher id allocation tests passed');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
