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

// A row can be padded wider still, past every spelling the probe asks for. The
// probe sends a finite list of ids, so such a row is invisible to it, while the
// scan it replaced read the digits off the end at any width and counted the
// row. The one place a station can learn that its book is spelled that way is
// its own book, so a station holding such an id falls back to that scan.
async function testAllocationCountsSpellingsWiderThanTheProbeCap() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'DMH', 50, { padLength: 5 });
  // The evidence carries a different number from the cloud row below, so it is
  // the fallback that keeps 51 out of this station's hands, not the base.
  const wideLocalId = 'DMH0000000007';
  vouchers.push({ id: wideLocalId, type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' });
  server.rows.set(`v_${wideLocalId}`,
    { id: `v_${wideLocalId}`, data: { id: wideLocalId }, last_modified: 1000, sync_version: 1 });
  server.rows.set('v_DMH000000051',
    { id: 'v_DMH000000051', data: { id: 'DMH000000051' }, last_modified: 1000, sync_version: 1 });
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "DMH", padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'DMH00052', `${id} reuses number 51, which the cloud already holds as v_DMH000000051`);
}

// The same evidence reaches the station as a tombstone, and the number it would
// reuse is held by another station's lock rather than by a voucher row.
async function testAllocationCountsWideSpellingsKnownFromATombstone() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'DMH', 50, { padLength: 5 });
  server.rows.set('lock_v_DMH000000051', {
    id: 'lock_v_DMH000000051',
    data: { voucherId: 'DMH000000051', reservedBy: 'other-station' },
    last_modified: server.now(),
    sync_version: 2
  });
  server.version = 2;
  const station = makeStation('S01', server, { vouchers, deletedIds: ['DMH0000000007'] });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "DMH", padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'DMH00052', `${id} reuses number 51, which another station holds as lock_v_DMH000000051`);
}

// A long number is not a wide spelling. The probe asks for every number at its
// own width first, so BH123456789 is on the list it sends and gives the station
// no reason to read its whole book back. Counting digits alone would put the
// scan this branch removed back on every save of such a book.
async function testALongNumberDoesNotPutTheScanBackOnEverySave() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'BH', 50);
  const longId = 'BH123456789';
  vouchers.push({ id: longId, type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' });
  server.rows.set(`v_${longId}`, { id: `v_${longId}`, data: { id: longId }, last_modified: 1000, sync_version: 1 });
  const stats = countRpc(server);
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "BH", fallbackBase: 0 })`);

  assert.equal(id, 'BH123456790', 'allocation must continue above the highest known number');
  assert.equal(
    stats.calls.rd_ids_by_prefix || 0, 0,
    `allocation made ${stats.calls.rd_ids_by_prefix || 0} prefix-scan calls; a long number is a spelling the probe asks for`
  );
}

// The other half of the scan's rule for locks: one older than 15 minutes holds
// nothing. rd_reserve_voucher_id purges at 30 minutes, so between the two a
// lock is visible and dead, and the number must come back out. This station
// takes the scan path, so it is the scan's own age rule under test here.
async function testAllocationReusesANumberHeldOnlyByAStaleLock() {
  const server = new FakeServer();
  const vouchers = buildBook(server, 'DMH', 50, { padLength: 5 });
  vouchers.push({ id: 'DMH0000000007', type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' });
  server.rows.set('lock_v_DMH000000051', {
    id: 'lock_v_DMH000000051',
    data: { voucherId: 'DMH000000051', reservedBy: 'other-station' },
    last_modified: server.now() - 20 * 60 * 1000,
    sync_version: 2
  });
  server.version = 2;
  const station = makeStation('S01', server, { vouchers });

  const id = await station.run(`getCloudSafeVoucherId({ prefix: "DMH", padLength: 5, fallbackBase: 0 })`);

  assert.equal(id, 'DMH00051', `${id} skips number 51, which only a lock the old scan had let go still claims`);
}

function escapeRegExpForTest(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SPELLING_PREFIXES = ['ĐMH', 'DMH'];
// What the station under test writes: prefix ĐMH padded to 5.
const OWN_PREFIX = 'ĐMH';
const OWN_PAD = 5;

// The rule js/cloud-sync.js getMaxVoucherSequenceFromRows applied to every
// scanned page: case-sensitive prefix match, because rd_ids_by_prefix is a
// LIKE, then the whole remainder parsed as digits. A reservation lock older
// than 15 minutes was skipped, on the client and again in the SQL behind
// rd_ids_by_prefix, so a lock that old never held a number.
const OLD_SCAN_LOCK_MAX_AGE_MS = 15 * 60 * 1000;

function oldScanTakenNumbers(rows, prefixes, rowPrefix, options = {}) {
  const now = Number(options.now) || Date.now();
  const ageLocks = options.ageLocks !== false;
  const isLockRow = rowPrefix.startsWith('lock_');
  const taken = new Set();
  rows.forEach(row => {
    const id = String((row && row.id) || '');
    const lastModified = Number(row && row.last_modified);
    if (isLockRow && ageLocks && lastModified > 0 && now - lastModified > OLD_SCAN_LOCK_MAX_AGE_MS) return;
    prefixes.forEach(prefix => {
      if (!id.startsWith(`${rowPrefix}${prefix}`)) return;
      const match = id.slice(rowPrefix.length)
        .match(new RegExp(`^${escapeRegExpForTest(prefix)}(\\d+)$`, 'i'));
      if (match) taken.add(Number(match[1]) || 0);
    });
  });
  return taken;
}

// Both halves of the scan over one book: the voucher rows, then the locks.
function oldScanTakenNumbersForBook(rows, options) {
  return new Set([
    ...oldScanTakenNumbers(rows, SPELLING_PREFIXES, 'v_', options),
    ...oldScanTakenNumbers(rows, SPELLING_PREFIXES, 'lock_v_', options)
  ]);
}

// Deterministic LCG, so a failing round is reproducible from its seed alone.
function makeRandom(seed) {
  let value = seed;
  return () => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value / 2147483648;
  };
}

// Widths of leading zeros to scatter rows over, written out as literals: the
// allocator's own cap must not get a say in what these tests ask of it, or the
// tests move whenever it does. Width 0 means the number's natural width.
const WIDTHS_WITHIN_PROBE_CAP = [0, 3, 5, 6, 8];
const WIDTHS_PAST_PROBE_CAP = [9, 10];

// Lock ages, clear of both cutoffs a lock meets: 15 minutes for the scan's own
// rule, 30 minutes for the purge inside rd_reserve_voucher_id.
const LOCK_AGES_MS = [5 * 60 * 1000, 20 * 60 * 1000, 40 * 60 * 1000];

// Scatter rows over the given numbers, each under a random spelling of the one
// book: either prefix, any of the given widths of leading zeros, as a voucher
// row live or tombstoned, or as another station's reservation lock at one of
// the ages above.
function seedMixedSpellings(server, numbers, count, nextRandom, widths) {
  const pick = list => list[Math.floor(nextRandom() * list.length)];
  const spell = (prefix, number, width) => `${prefix}${String(number).padStart(width, '0')}`;
  for (let index = 0; index < count; index++) {
    const number = pick(numbers);
    const prefix = pick(SPELLING_PREFIXES);
    const isLock = nextRandom() < 0.35;
    // Past 99999 padLength 5 stops padding, so the own spelling is whatever
    // width the number naturally has, not width 5.
    const ownSpelling = spell(OWN_PREFIX, number, OWN_PAD);
    let voucherId = spell(prefix, number, pick(widths));
    // The lock the station would take for itself is deliberately not probed:
    // rd_reserve_voucher_id checks and ages that one. Seeding it would assert
    // behaviour the allocator does not promise, so spell locks another way.
    if (isLock && voucherId === ownSpelling) {
      const other = widths.map(width => spell(prefix, number, width)).find(id => id !== ownSpelling);
      if (!other) continue;
      voucherId = other;
    }
    const rowPrefix = isLock ? 'lock_v_' : 'v_';
    const data = isLock
      ? { voucherId, reservedBy: 'other-station' }
      : { id: voucherId, _deleted: nextRandom() < 0.25 || undefined };
    server.rows.set(`${rowPrefix}${voucherId}`, {
      id: `${rowPrefix}${voucherId}`,
      data,
      last_modified: isLock ? server.now() - pick(LOCK_AGES_MS) : 1000,
      sync_version: 1
    });
  }
}

// Hold the allocator to the old scan's answer on books that mix the spellings:
// a number that scan counted as taken must never come back out, whatever width
// of zeros or which prefix the cloud row happens to carry.
//
// Two populations of rounds, because the allocator answers each with a
// different mechanism. Even rounds stay inside the widths the probe spells, so
// they hold the probe's own coverage. Odd rounds use only widths past it,
// which the probe cannot name at all, and hand the station one id of its own
// spelled that wide: that is the evidence it needs to fall back to the scan,
// and without the fallback the window reads empty and the station hands out a
// number the cloud already holds.
async function testAllocationNeverReturnsANumberTheOldScanCounted() {
  const nextRandom = makeRandom(20261206);

  for (let round = 0; round < 24; round++) {
    const wideRound = round % 2 === 1;
    const server = new FakeServer();
    const vouchers = buildBook(server, OWN_PREFIX, 40, { padLength: OWN_PAD });
    const numbers = [];
    for (let number = 41; number <= 90; number++) numbers.push(number);
    if (wideRound) {
      // The bottom of the window, where the station looks first, held by a
      // spelling it cannot ask for.
      const id = `${OWN_PREFIX}${String(numbers[0]).padStart(10, '0')}`;
      server.rows.set(`v_${id}`, { id: `v_${id}`, data: { id }, last_modified: 1000, sync_version: 1 });
    }
    seedMixedSpellings(server, numbers, 12, nextRandom,
      wideRound ? WIDTHS_PAST_PROBE_CAP : WIDTHS_WITHIN_PROBE_CAP);
    // The station's own wide id, a voucher in one wide round and a tombstone
    // in the next, so the evidence is read from both places it can live. Its
    // number is far below the window, so it moves no base of its own.
    const wideLocalId = `${OWN_PREFIX}${String(7).padStart(11, '0')}`;
    const deletedIds = [];
    if (wideRound && round % 4 === 1) {
      vouchers.push({ id: wideLocalId, type: 'sales', date: '2026-07-23', _updatedAt: 1000, _sessionId: 'seed' });
    } else if (wideRound) {
      deletedIds.push(wideLocalId);
    }
    const station = makeStation(`S${round}`, server, { vouchers, deletedIds });
    // Snapshot before allocating: the reservation this call takes would
    // otherwise show up in the oracle as a row that claims its own number, and
    // it purges the locks the server has already let go.
    const now = server.now();
    const rows = [...server.rows.values()];

    const id = await station.run(`getCloudSafeVoucherId({ prefix: ${JSON.stringify(OWN_PREFIX)},
      prefixes: ${JSON.stringify(SPELLING_PREFIXES)}, padLength: ${OWN_PAD}, fallbackBase: 0 })`);

    const taken = oldScanTakenNumbersForBook(rows, { now });
    const allocated = Number(String(id).replace(/^\D+/, ''));
    assert.ok(
      !taken.has(allocated),
      `round ${round}: ${id} is number ${allocated}, which the old scan already counted as taken`
    );
  }
}

// The allocator can only be as right as its probe, so pin the probe itself
// over one window against the same rows the old scan would have read.
//
// It must miss nothing that scan counted: a number it misses goes out twice.
// It may hold one number the scan let go, a lock too old for the 15-minute
// rule, because rd_find_ids answers with ids alone and cannot see a row's age;
// that costs a number and never duplicates one. So the probe is pinned between
// the two readings, and on a round that seeds no stale lock the two readings
// are the same set and the pin is exact.
async function testProbeCoversEveryNumberTheOldScanCounted() {
  const nextRandom = makeRandom(70114);
  // Windows that straddle a digit-count change, where padLength 5 stops
  // padding: 99 to 100, and 99999 to 100000.
  const windows = [[41, 90], [80, 129], [99975, 100024]];

  for (let round = 0; round < 30; round++) {
    const [first, last] = windows[round % windows.length];
    const numbers = [];
    for (let number = first; number <= last; number++) numbers.push(number);
    const server = new FakeServer();
    // Widths past the cap are the allocator's contract, not the probe's:
    // testAllocationCountsSpellingsWiderThanTheProbeCap holds those.
    seedMixedSpellings(server, numbers, 16, nextRandom, WIDTHS_WITHIN_PROBE_CAP);
    const station = makeStation(`S${round}`, server);
    const now = server.now();
    const rows = [...server.rows.values()];

    const probed = await station.run(`fetchTakenVoucherSequenceNumbers(${JSON.stringify(numbers)}, {
      prefix: ${JSON.stringify(OWN_PREFIX)}, prefixes: ${JSON.stringify(SPELLING_PREFIXES)},
      padLength: ${OWN_PAD}, rowPrefix: "v_", client: supabaseClient })`);

    const inWindow = new Set(numbers);
    const keep = values => [...new Set([...values])].filter(number => inWindow.has(number)).sort((a, b) => a - b);
    const counted = keep(oldScanTakenNumbersForBook(rows, { now }));
    const countedIgnoringLockAge = keep(oldScanTakenNumbersForBook(rows, { now, ageLocks: false }));
    const got = keep(probed);

    counted.forEach(number => assert.ok(
      got.includes(number),
      `round ${round}: window ${first}-${last} probed ${got}, missing ${number} the old scan counted`
    ));
    got.forEach(number => assert.ok(
      countedIgnoringLockAge.includes(number),
      `round ${round}: window ${first}-${last} probed ${number}, which no row of the book holds`
    ));
  }
}

async function run() {
  await testAllocationDoesNotPageTheWholePrefixRange();
  await testAllocationCountsSiblingPrefixes();
  await testAllocationCountsUnpaddedSpellings();
  await testAllocationCountsUnpaddedSiblingSpellings();
  await testAllocationCountsUnpaddedLockSpellings();
  await testAllocationCountsSpellingsWiderThanTheProbeCap();
  await testAllocationCountsWideSpellingsKnownFromATombstone();
  await testALongNumberDoesNotPutTheScanBackOnEverySave();
  await testAllocationReusesANumberHeldOnlyByAStaleLock();
  await testAllocationNeverReturnsANumberTheOldScanCounted();
  await testProbeCoversEveryNumberTheOldScanCounted();
  await testConcurrentStationsNeverShareANumber();
  await testAllocationSkipsNumbersOnlyTheCloudKnows();
  await testAllocationSkipsNumbersAnotherStationReserved();
  console.log('voucher id allocation tests passed');
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
