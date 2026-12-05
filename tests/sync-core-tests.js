// The sync core runs in plain node: no window, no document, no Supabase client, no global `state`.
// Every expected value below is derived by hand from the merge/delta rules, not captured from a run.
const assert = require("assert");
const core = require("../js/core/sync-core.js");

const pendingNone = (overrides = {}) => ({ sessionId: "S-local", deletionKeys: new Set(), token: "", manifest: null, ...overrides });
const st = (extra = {}) => ({ vouchers: [], products: [], partners: [], deletedIds: [], deletedCloudKeys: [], ...extra });
const merge = (local, cloud, options = {}) =>
  core.mergeSyncStates(local, cloud, { baselineState: null, pending: pendingNone(), ...options });

function testRunsWithoutBrowserGlobals() {
  assert.equal(typeof window, "undefined");
  assert.equal(typeof document, "undefined");
  assert.equal(typeof state, "undefined");
  assert.equal(typeof core.mergeSyncStates, "function");
}

function testNewerCloudWins() {
  const local = st({ _lastModified: 100, vouchers: [{ id: "V1", amount: 1, _updatedAt: 100 }] });
  const cloud = st({ _lastModified: 200, vouchers: [{ id: "V1", amount: 2, _updatedAt: 200 }] });
  const { state: merged, stats } = merge(local, cloud, { collectStats: true });
  assert.deepStrictEqual(merged.vouchers, [{ id: "V1", amount: 2, _updatedAt: 200 }]);
  assert.deepStrictEqual(Array.from(stats.changedIdsByEntity.vouchers), ["V1"]);
  assert.equal(merged._lastModified, 200);
}

function testNewerLocalWins() {
  const local = st({ _lastModified: 300, vouchers: [{ id: "V1", amount: 3, _updatedAt: 300 }] });
  const cloud = st({ _lastModified: 200, vouchers: [{ id: "V1", amount: 2, _updatedAt: 200 }] });
  const { state: merged, stats } = merge(local, cloud, { collectStats: true });
  assert.strictEqual(merged.vouchers[0], local.vouchers[0], "the local winner is carried by reference");
  assert.deepStrictEqual(Array.from(stats.changedIdsByEntity.vouchers), []);
}

function testClockSkewAndSameStampConflicts() {
  // Cloud copy has the higher stamp but is unchanged since the last sync: keep the unpushed local edit.
  const baseline = st({ vouchers: [{ id: "V1", amount: 2, _updatedAt: 200 }] });
  const skewed = merge(
    st({ vouchers: [{ id: "V1", amount: 5, _updatedAt: 150 }] }),
    st({ vouchers: [{ id: "V1", amount: 2, _updatedAt: 200 }] }),
    { baselineState: baseline }
  ).state;
  assert.equal(skewed.vouchers[0].amount, 5);

  // Same stamp written by two different sessions: the remote copy wins so neither order is hidden.
  const tie = merge(
    st({ vouchers: [{ id: "V1", amount: 1, _updatedAt: 100, _sessionId: "A" }] }),
    st({ vouchers: [{ id: "V1", amount: 2, _updatedAt: 100, _sessionId: "B" }] })
  ).state;
  assert.equal(tie.vouchers[0].amount, 2);
}

function testTombstoneBeatsOlderRecord() {
  const messages = [];
  const local = st({ _lastModified: 100, vouchers: [{ id: "V1", _updatedAt: 100 }] });
  const cloud = st({ _lastModified: 500, deletedIds: ["V1"], deletedCloudKeys: ["v_V1"], _deletedCloudKeyTs: { v_V1: 500 } });
  const merged = merge(local, cloud, { log: m => messages.push(m) }).state;
  assert.deepStrictEqual(merged.vouchers, []);
  assert.deepStrictEqual(merged.deletedIds, ["V1"]);
  assert.deepStrictEqual(merged.deletedCloudKeys, ["v_V1"]);
  assert.deepStrictEqual(merged._deletedCloudKeyTs, { v_V1: 500 });
  assert.deepStrictEqual(messages, ['mergeStates: localTs=100, cloudTs=500, deletedIds size=1, sample=["V1"]']);

  // Even a row this session stamped loses to a tombstone that is newer than its stamp.
  const ownOlder = merge(st({ vouchers: [{ id: "V1", _updatedAt: 100, _sessionId: "S-local" }] }), cloud).state;
  assert.deepStrictEqual(ownOlder.vouchers, []);
}

function testRecreatedRecordAfterTombstone() {
  const tombstone = st({ deletedCloudKeys: ["v_V1"], _deletedCloudKeyTs: { v_V1: 500 } });
  const recreated = { id: "V1", amount: 9, _updatedAt: 900 };

  // Newer than the tombstone and absent from the confirmed baseline: a recreated voucher survives.
  const kept = merge(st({ vouchers: [recreated] }), tombstone, { baselineState: st() }).state;
  assert.deepStrictEqual(kept.vouchers, [recreated]);
  assert.deepStrictEqual(kept.deletedCloudKeys, []);
  assert.equal(kept._deletedCloudKeyTs, undefined);

  // Newer stamp but identical to the confirmed copy: a station with a slow clock deleted it, the delete wins.
  const unchanged = merge(st({ vouchers: [recreated] }), tombstone, { baselineState: st({ vouchers: [{ ...recreated }] }) }).state;
  assert.deepStrictEqual(unchanged.vouchers, []);

  // Without a baseline only this session's stamp (or a pending write) outranks the tombstone.
  const ours = merge(st({ vouchers: [{ ...recreated, _sessionId: "S-local" }] }), tombstone).state;
  assert.equal(ours.vouchers.length, 1);
  const theirs = merge(st({ vouchers: [{ ...recreated, _sessionId: "S-other" }] }), tombstone).state;
  assert.equal(theirs.vouchers.length, 0);

  // Tombstone of unknown age never deletes a live local row.
  const unknownAge = merge(st({ vouchers: [{ id: "V1", _updatedAt: 1 }] }), st({ deletedCloudKeys: ["v_V1"] })).state;
  assert.equal(unknownAge.vouchers.length, 1);
}

function testLocalDeletionAgainstActiveCloudRow() {
  const local = st({ deletedIds: ["V2"], deletedCloudKeys: ["v_V2"] });
  const cloud = st({ vouchers: [{ id: "V2", _updatedAt: 5 }] });
  // Deleted in this session: the delete holds until it is pushed.
  const pendingDelete = merge(local, cloud, { pending: pendingNone({ deletionKeys: new Set(["v_V2"]) }) }).state;
  assert.deepStrictEqual(pendingDelete.vouchers, []);
  assert.deepStrictEqual(pendingDelete.deletedCloudKeys, ["v_V2"]);
  // Stale marker with no pending write: the active cloud row resolves it.
  const stale = merge(local, cloud).state;
  assert.deepStrictEqual(stale.vouchers.map(v => v.id), ["V2"]);
  assert.deepStrictEqual(stale.deletedCloudKeys, []);
  // A pending write whose manifest is unknown fails safe and keeps the delete.
  const unknownManifest = merge(local, cloud, {
    pending: pendingNone({ token: "T1", manifest: { version: 1, token: "T2", rowIds: [] } })
  }).state;
  assert.deepStrictEqual(unknownManifest.vouchers, []);
}

function testDedupeOfDuplicateCloudRows() {
  const rows = [
    { id: "metadata", data: { companyName: "Co", users: [{ username: "admin" }], deletedIds: ["Z"] }, last_modified: 1 },
    { id: "vouchers_0", data: [{ id: "A", amount: 1, _updatedAt: 10 }, { id: "B", amount: 7, _updatedAt: 10 }] },
    { id: "v_A", data: { id: "A", amount: 2, _updatedAt: 20 }, last_modified: 20 },
    { id: "v_B", data: { id: "B", _deleted: true, _deletedAt: 30 }, last_modified: 30 },
    { id: "p_P1", data: { id: "P1", name: "x", _updatedAt: 5 }, last_modified: 5 },
    { id: "p_P1", data: { id: "P1", name: "y", _updatedAt: 6 }, last_modified: 6 }
  ];
  const built = core.cloudSyncBuildStateFromRows(rows, {}, { usesVersionedRpc: false, syncVersion: 0 });
  assert.equal(built.watermark, 30);
  assert.deepStrictEqual(built.state.vouchers, [{ id: "A", amount: 2, _updatedAt: 20 }], "newest copy wins, tombstoned B dropped");
  assert.deepStrictEqual(built.state.products, [{ id: "P1", name: "y", _updatedAt: 6 }]);
  assert.deepStrictEqual(built.state.deletedIds, ["Z", "B"]);
  assert.deepStrictEqual(built.state.deletedCloudKeys, ["v_B"]);
  assert.deepStrictEqual(built.state._deletedCloudKeyTs, { v_B: 30 });
  assert.equal(built.state.companyName, "Co");
  assert.equal(built.state.users, undefined, "login accounts from the cloud are never adopted");
  assert.equal(built.state._cloudWatermark, 30);

  const tie = core.cloudSyncDeduplicateState(st({ vouchers: [{ id: "A", n: 1, _updatedAt: 5 }, { id: "A", n: 2, _updatedAt: 5 }] }));
  assert.deepStrictEqual(tie.vouchers, [{ id: "A", n: 2, _updatedAt: 5 }], "equal stamps: the later row wins");
}

function testDeleteBatchFromDelta() {
  const nowIso = "2026-01-01T00:00:00.000Z";
  const local = st({
    _lastModified: 1000,
    companyName: "Co",
    vouchers: [{ id: "V1", amount: 1, _updatedAt: 50 }, { id: "V3", amount: 3, _updatedAt: 10 }],
    deletedCloudKeys: ["v_V2", "p_P9", "v_OLD"]
  });
  const baseline = st({
    _lastModified: 900,
    companyName: "Co",
    vouchers: [{ id: "V1", amount: 1, _updatedAt: 50 }, { id: "V2", amount: 2, _updatedAt: 1500 }],
    deletedIds: ["OLD"],
    deletedCloudKeys: ["v_OLD"]
  });
  const pending = pendingNone({ sessionId: "S1", deletionKeys: new Set(["v_V2", "p_P9", "v_V3"]) });
  const originCalls = [];
  const delta = core.computeSyncDelta(local, baseline, {
    now: 2000, nowIso, pending, ensureVoucherOrigin: (item, previous) => originCalls.push([item.id, previous])
  });
  const tombstone = (id, entityId, entity, ts) => ({
    id,
    data: { id: entityId, _deleted: true, _deletedCloudKey: id, _deletedEntity: entity, _deletedAt: ts, lastModifiedBy: "S1" },
    last_modified: ts, is_syncing: false, updated_at: nowIso
  });
  assert.deepStrictEqual(delta, {
    rowsToUpsert: [
      { id: "v_V3", data: { id: "V3", amount: 3, _updatedAt: 2000 }, last_modified: 1000, is_syncing: false, updated_at: nowIso },
      // A delete outranks the last version this station saw: 1500 + 1.
      tombstone("v_V2", "V2", "voucher", 1501),
      tombstone("p_P9", "P9", "product", 1000)
    ],
    idsToDelete: []
  }, "V1 unchanged, v_OLD already known to the cloud, metadata unchanged");
  assert.deepStrictEqual(Array.from(pending.deletionKeys), ["v_V2", "p_P9"], "recreated V3 cancels its pending delete");
  assert.deepStrictEqual(originCalls, [["V3", undefined]]);

  const payload = core.pushPayloadFromDelta(delta, 1000, local, "S1", nowIso);
  assert.equal(payload.finalMetadataRow, null);
  assert.deepStrictEqual(payload.tombstoneRows.map(r => r.id), ["v_V2", "p_P9"]);
  assert.deepStrictEqual(payload.signalRow, { id: "sync_signal", data: { lastModifiedBy: "S1" }, last_modified: 1000, is_syncing: false, updated_at: nowIso });
  assert.deepStrictEqual(core.cloudSyncBuildTransactionBatches(payload.rowsForPush).map(b => b.map(r => r.id)),
    [["v_V3", "v_V2", "p_P9", "sync_signal"]]);

  // A real metadata edit adds the metadata row, stamped for the push.
  const edited = core.computeSyncDelta({ ...local, companyName: "New", deletedCloudKeys: [] }, baseline, {
    now: 2000, nowIso, pending: pendingNone({ sessionId: "S1" }), ensureVoucherOrigin() {}
  });
  // V3 is still absent from the baseline, so it is pushed again alongside the metadata row.
  assert.deepStrictEqual(edited.rowsToUpsert.map(r => r.id), ["v_V3", "metadata"]);
  assert.deepStrictEqual(edited.rowsToUpsert[1].data, { _lastModified: 1000, companyName: "New", lastModifiedBy: "S1" });
}

function testTrackAndRollbackDeletionMarkers() {
  const s = { deletedIds: [], deletedCloudKeys: [] };
  const keys = new Set();
  assert.equal(core.trackDeletedIdsIn(s, [], "product", keys, 1), null);
  const first = core.trackDeletedIdsIn(s, ["P1", ""], "product", keys, 5000);
  assert.deepStrictEqual(s, { deletedIds: ["P1"], deletedCloudKeys: ["p_P1"], _deletedCloudKeyTs: { p_P1: 5000 }, _lastModified: 5000 });
  assert.deepStrictEqual(Array.from(keys), ["p_P1"]);
  assert.deepStrictEqual(first, {
    deletedAt: 5000,
    entries: [{ id: "P1", cloudKey: "p_P1", hadDeletedId: false, hadCloudKey: false, previousTs: undefined, pendingBefore: false }]
  });

  assert.equal(core.rollbackTrackedDeletedIdsIn(s, first, keys, 6000), true);
  assert.deepStrictEqual(s, { deletedIds: [], deletedCloudKeys: [], _deletedCloudKeyTs: {}, _lastModified: 6000 });
  assert.equal(keys.size, 0);

  // A newer delete of the same row owns the marker; undoing the older one leaves it.
  const older = core.trackDeletedIdsIn(s, ["P1"], "product", keys, 7000);
  core.trackDeletedIdsIn(s, ["P1"], "product", keys, 8000);
  core.rollbackTrackedDeletedIdsIn(s, older, keys, 9000);
  assert.deepStrictEqual(s.deletedCloudKeys, ["p_P1"]);
  assert.deepStrictEqual(s._deletedCloudKeyTs, { p_P1: 8000 });
}

function testSnapshotAfterPush() {
  const baseline = st({
    companyName: "Co",
    vouchers: [{ id: "V1", _updatedAt: 1 }, { id: "V2", _updatedAt: 1 }],
    deletedCloudKeys: ["v_V3"],
    _deletedCloudKeyTs: { v_V3: 100 }
  });
  const rows = [
    { id: "v_V1", data: { id: "V1", _deleted: true, _deletedAt: 300 }, last_modified: 300 },
    { id: "v_V3", data: { id: "V3", amount: 9 }, last_modified: 300 }
  ];
  const next = core.cloudSyncSnapshotAfterPush(baseline, rows, 300, null);
  assert.deepStrictEqual(next, {
    companyName: "Co",
    deletedIds: ["V1"],
    deletedCloudKeys: ["v_V1"],
    _deletedCloudKeyTs: { v_V1: 300 },
    _lastModified: 300,
    _cloudWatermark: 300,
    vouchers: [{ id: "V2", _updatedAt: 1 }, { id: "V3", amount: 9 }],
    products: [],
    partners: []
  });
  assert.notStrictEqual(next.vouchers[1], rows[1].data, "the snapshot never aliases the live item");
  assert.deepStrictEqual(baseline.deletedCloudKeys, ["v_V3"], "the previous snapshot is not mutated");
}

function testKeysAndDatasetIdentity() {
  assert.equal(core.cloudSyncDatasetIdentityFor("https://Abc.Example.co/rest/v1", "ws-1"), "https://abc.example.co|ws-1");
  assert.equal(core.cloudSyncDatasetIdentityFor(" Not A Url ", ""), "not a url|legacy");
  assert.equal(core.cloudSyncNormalizeDeletedCloudKey("ABC"), "v_ABC", "legacy bare ids are vouchers");
  assert.equal(core.cloudSyncNormalizeDeletedCloudKey("p_X"), "p_X");
  assert.equal(core.cloudSyncPrefixForEntity("fixedAsset"), "fa_");
  const byState = core.cloudSyncGetDeletedIdsByState({ deletedCloudKeys: ["p_X"], deletedIds: ["X", "Y"] });
  assert.deepStrictEqual(Array.from(byState.products), ["X"]);
  assert.deepStrictEqual(Array.from(byState.vouchers), ["Y"], "a typed marker suppresses the legacy voucher fallback");
}

const tests = [
  testRunsWithoutBrowserGlobals, testNewerCloudWins, testNewerLocalWins, testClockSkewAndSameStampConflicts,
  testTombstoneBeatsOlderRecord, testRecreatedRecordAfterTombstone, testLocalDeletionAgainstActiveCloudRow,
  testDedupeOfDuplicateCloudRows, testDeleteBatchFromDelta, testTrackAndRollbackDeletionMarkers, testSnapshotAfterPush,
  testKeysAndDatasetIdentity
];
tests.forEach(t => { t(); console.log("ok -", t.name); });
console.log(`sync core tests passed (${tests.length})`);
