// Phần tính thuần của đồng bộ cloud: khóa row, dedupe, merge local/cloud, delta, tombstone, luật xung đột.
// Mọi hàm nhận đầu vào qua tham số (st, baseline, row cloud, mốc thời gian, sessionId, ngữ cảnh ghi chờ):
// không DOM, không mạng, không client cloud, không timer, không biến module có thể đổi, không phụ thuộc file
// khác. Nạp trước js/cloud-sync.js; cloud-sync.js giữ các tên cũ làm lớp bọc truyền trạng thái toàn cục vào. Ngữ cảnh ghi chờ `pending` = { sessionId, deletionKeys (Set, có thể bị sửa), token, manifest }.

const CLOUD_SYNC_METADATA_ID = "metadata";

// A tiny row used only as the workspace change notification/watermark. Entity
// writes no longer need to rewrite the multi-megabyte metadata JSON just to
// wake other stations.
const CLOUD_SYNC_SIGNAL_ID = "sync_signal";

// Write transactions are serial: each takes `for update` on the workspace row
// and the next one's expected version is the previous one's result, so round
// trips only come down by putting more rows in each. 100 was chosen in the
// v3.4.6 durability fix and bounds lock time, statement time and how much work
// a lost acknowledgement puts in doubt. Raising it needs a live stress run.
const CLOUD_SYNC_TRANSACTION_BATCH_SIZE = 100;

const CLOUD_SYNC_ENTITY_DEFS = [
  { stateKey: "vouchers", rowPrefix: "v_", deleteType: "voucher" },
  { stateKey: "products", rowPrefix: "p_", deleteType: "product" },
  { stateKey: "partners", rowPrefix: "part_", deleteType: "partner" }
];

const CLOUD_SYNC_MERGE_ENTITY_KEYS = ["vouchers", "products", "partners", "cashEntries", "escrowItems", "employees", "payrolls", "fixedAssets"];

const CLOUD_SYNC_DELETE_DEFS = [
  ...CLOUD_SYNC_ENTITY_DEFS,
  { stateKey: "cashEntries", rowPrefix: "cash_", deleteType: "cashEntry" },
  { stateKey: "escrowItems", rowPrefix: "escrow_", deleteType: "escrowItem" },
  // Lương: ride inside the metadata row like cashEntries; typed tombstone rows only for deletions.
  { stateKey: "employees", rowPrefix: "emp_", deleteType: "employee" },
  { stateKey: "fixedAssets", rowPrefix: "fa_", deleteType: "fixedAsset" },
  { stateKey: "payrolls", rowPrefix: "pay_", deleteType: "payroll" }
];

// The big three are timestamp-stamped by computeDelta on every push, so an
// equal _updatedAt means "same version": keep the local object (no clone, no
// change flagged). cashEntries/escrowItems ride inside the metadata row without
// per-item stamping, so ties there fall back to a content compare with the old
// cloud-wins semantics (they are small arrays).
const CLOUD_SYNC_TIE_KEEP_LOCAL_KEYS = new Set(["vouchers", "products", "partners"]);

function cloudSyncClone(value) {
  return JSON.parse(JSON.stringify(value || {}));
}

function cloudSyncStableStringify(value) {
  if (value === undefined) return "__undefined__";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(cloudSyncStableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${cloudSyncStableStringify(value[key])}`).join(",")}}`;
}

function cloudSyncEqual(a, b) {
  return cloudSyncStableStringify(a) === cloudSyncStableStringify(b);
}

// Synced content of an entity: top-level "_" bookkeeping fields (_updatedAt,
// _sessionId, ...) are ignored and undefined values are dropped exactly like
// the JSON round-trip the cloud copy went through, so key order, a missing
// stamp or an undefined property never count as an edit.
function cloudSyncEntityContentKey(item) {
  const content = {};
  Object.keys(item || {}).forEach(key => {
    if (key.charAt(0) !== "_" && item[key] !== undefined) content[key] = item[key];
  });
  return cloudSyncStableStringify(JSON.parse(JSON.stringify(content)));
}

function cloudSyncEntityContentEqual(a, b) {
  return cloudSyncEntityContentKey(a) === cloudSyncEntityContentKey(b);
}

// convergeUserFields: the operator setting cloudSyncSettings.convergeEqualStampUserFields (off unless set).
function cloudSyncEntityNeedsPush(previous, current, stateKey, convergeUserFields) {
  if (!previous) return true;
  if (!current) return false;
  const previousTs = Number(previous._updatedAt) || 0;
  const currentTs = Number(current._updatedAt) || 0;
  if (currentTs > previousTs) return true;
  if (currentTs < previousTs) {
    // The stamp moved backwards (edit on a station whose clock is behind the
    // previous writer, with or without _sessionId) or was dropped against a
    // stamped baseline (Excel re-import replaces the object). Push whenever the
    // synced content really differs; computeDelta re-stamps it to previous + 1.
    // Both unstamped (legacy rows) falls through to the equal-stamp rule below.
    return !cloudSyncEntityContentEqual(previous, current);
  }
  // Recalculation/UI refresh may update derived fields without representing a
  // user edit. At an unchanged version those differences must never fan out as
  // thousands of cloud upserts.
  //
  // A USER-owned field that differs at an equal stamp is a different animal:
  // no station will ever push it, so the two machines disagree forever and
  // nothing reports it. cloudSyncFindEqualStampDivergence lists those; which
  // side is correct is a business decision, so resolving them toward the local
  // copy stays off unless an operator turns it on.
  if (stateKey && convergeUserFields) {
    return cloudSyncUserFieldDiff(stateKey, previous, current).length > 0;
  }
  return false;
}

/* ==========================================================================
   FIELD OWNERSHIP — which half of a synced row a disagreement belongs to
   --------------------------------------------------------------------------
   derived    recalc/posting owns it and recomputes it on every station from
              user fields plus other rows. Two stations disagreeing here is
              noise, and pushing it would fan out thousands of upserts.
   local-only written for local traceability and never meant for the cloud.
   user       everything else: what a person typed. A disagreement here at an
              equal _updatedAt is data that lives on exactly one machine.
   ========================================================================== */
const CLOUD_SYNC_DERIVED_FIELDS = {
  vouchers: ["entries", "vatBreakdown", "remainingDebt", "cogsAmount"],
  // actualStock is NOT here: js/modules/inventory.js writes it from the
  // opening-stock form and the Excel import seeds it, so it is typed input
  // that js/accounting.js only backfills. Treating it as derived would hide
  // exactly the opening-stock disagreements this is meant to surface.
  products: ["stock", "avgCost", "totalValue", "lastPurchasePrice"],
  partners: []
};
// Recalc-owned columns inside a row's line arrays, so that a recomputed cost
// column does not mask a typed price in the same array.
const CLOUD_SYNC_DERIVED_LINE_FIELDS = {
  vouchers: { items: ["cogsUnit", "cogsAmount"] },
  products: {},
  partners: {}
};
// Derived only on some kinds of voucher. js/accounting.js re-prices every line of an inventory adjustment at the
// running average cost and sums it into the header, so its money is recalc-owned; quantity and direction stay typed.
const CLOUD_SYNC_DERIVED_BY_VOUCHER_TYPE = {
  inventory_adjust: { fields: ["amount", "totalAmount"], lines: { items: ["price", "amount"] } }
};
// Import bookkeeping: present locally, never written to the cloud.
const CLOUD_SYNC_LOCAL_ONLY_FIELDS = ["excelRow"];

function cloudSyncIsUserOwnedField(stateKey, field) {
  const name = String(field || "");
  if (!name || name.charAt(0) === "_") return false;
  if (CLOUD_SYNC_LOCAL_ONLY_FIELDS.indexOf(name) !== -1) return false;
  const derived = CLOUD_SYNC_DERIVED_FIELDS[stateKey];
  return !(derived && derived.indexOf(name) !== -1);
}

function cloudSyncLineWithoutDerived(line, derivedColumns) {
  if (!line || typeof line !== "object") return line;
  const kept = {};
  Object.keys(line).forEach(key => {
    if (key.charAt(0) === "_" || derivedColumns.indexOf(key) !== -1) return;
    if (line[key] !== undefined) kept[key] = line[key];
  });
  return kept;
}

// Names of the user-owned fields on which two copies of the same row differ.
function cloudSyncUserFieldDiff(stateKey, a, b) {
  const left = a || {};
  const right = b || {};
  const byType = stateKey === "vouchers" && left.type === right.type ? CLOUD_SYNC_DERIVED_BY_VOUCHER_TYPE[left.type] : null;
  const derivedFields = byType ? byType.fields : [];
  const lineSpec = Object.assign({}, CLOUD_SYNC_DERIVED_LINE_FIELDS[stateKey]);
  if (byType) {
    Object.keys(byType.lines).forEach(field => {
      lineSpec[field] = (lineSpec[field] || []).concat(byType.lines[field]);
    });
  }
  const diff = [];
  const seen = new Set();
  Object.keys(left).concat(Object.keys(right)).forEach(field => {
    if (seen.has(field)) return;
    seen.add(field);
    if (!cloudSyncIsUserOwnedField(stateKey, field) || derivedFields.indexOf(field) !== -1) return;
    const derivedColumns = lineSpec[field];
    if (derivedColumns && Array.isArray(left[field]) && Array.isArray(right[field])) {
      const strip = lines => lines.map(line => cloudSyncLineWithoutDerived(line, derivedColumns));
      if (cloudSyncStableStringify(strip(left[field])) !== cloudSyncStableStringify(strip(right[field]))) diff.push(field);
      return;
    }
    const normalize = row => cloudSyncNormalizeAliasValue(stateKey, field, row[field], row);
    if (cloudSyncStableStringify(normalize(left)) !== cloudSyncStableStringify(normalize(right))) diff.push(field);
  });
  return diff.sort();
}

// Values that mean the same thing, because a load-time repair writes them without a stamp:
// - js/state.js rewrites partner type "customer" to "retail", so a cloud row still saying "customer" is the same partner.
// - js/state.js and js/accounting.js fill a missing actualStock with the row's initialStock, so a cloud row without
//   actualStock holds the same opening stock as a local one whose actualStock equals its initialStock.
function cloudSyncNormalizeAliasValue(stateKey, field, value, row) {
  if (stateKey === "partners" && field === "type" && value === "customer") return "retail";
  if (stateKey === "products" && field === "actualStock" && value === undefined && row) return row.initialStock;
  return value;
}

// Rows where this station and the cloud hold different USER data at the same
// _updatedAt. cloudSyncEntityNeedsPush is false at equal stamps and the merge
// keeps the local copy, so these never converge and nothing else reports them.
// Reporting only: the caller decides which side is right.
function cloudSyncFindEqualStampDivergence(cloudState, localState, options = {}) {
  const local = localState;
  const sampleLimit = Number(options.sampleLimit) > 0 ? Number(options.sampleLimit) : 20;
  const report = { total: 0, byEntity: {}, byField: {}, samples: [] };
  if (!cloudState || !local) return report;

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const stateKey = def.stateKey;
    report.byEntity[stateKey] = 0;
    const localById = new Map(
      (Array.isArray(local[stateKey]) ? local[stateKey] : [])
        .filter(item => item && item.id != null)
        .map(item => [String(item.id), item])
    );
    (Array.isArray(cloudState[stateKey]) ? cloudState[stateKey] : []).forEach(cloudItem => {
      if (!cloudItem || cloudItem.id == null) return;
      const localItem = localById.get(String(cloudItem.id));
      if (!localItem) return;
      if ((Number(cloudItem._updatedAt) || 0) !== (Number(localItem._updatedAt) || 0)) return;
      const fields = cloudSyncUserFieldDiff(stateKey, cloudItem, localItem);
      if (fields.length === 0) return;
      report.total += 1;
      report.byEntity[stateKey] += 1;
      fields.forEach(field => {
        const bucket = `${stateKey}.${field}`;
        report.byField[bucket] = (report.byField[bucket] || 0) + 1;
      });
      if (report.samples.length < sampleLimit) {
        report.samples.push({
          entity: stateKey,
          id: String(cloudItem.id),
          updatedAt: Number(cloudItem._updatedAt) || 0,
          fields: fields.map(field => ({
            field,
            cloud: cloudSyncStableStringify(cloudItem[field]),
            local: cloudSyncStableStringify(localItem[field])
          }))
        });
      }
    });
  });
  return report;
}

function cloudSyncDefaultState() {
  return {
    companyName: "",
    address: "",
    taxCode: "",
    accountingStandard: "TT200",
    initialBalances: {},
    partnerOpeningBalances: {},
    partnerOpeningBalanceTs: {},
    vouchers: [],
    products: [],
    partners: [],
    cashEntries: [],
    escrowItems: [],
    employees: [],
    fixedAssets: [],
    payrolls: [],
    deletedIds: [],
    deletedCloudKeys: []
  };
}

function cloudSyncPrefixForEntity(entityType) {
  if (entityType === "product") return "p_";
  if (entityType === "partner") return "part_";
  if (entityType === "cashEntry") return "cash_";
  if (entityType === "escrowItem") return "escrow_";
  if (entityType === "employee") return "emp_";
  if (entityType === "fixedAsset") return "fa_";
  if (entityType === "payroll") return "pay_";
  return "v_";
}

function cloudSyncGetRowDef(rowId) {
  return CLOUD_SYNC_DELETE_DEFS.find(def => rowId && rowId.startsWith(def.rowPrefix));
}

function cloudSyncGetEntityIdFromRowId(rowId, def) {
  return String(rowId || "").slice(def.rowPrefix.length);
}

function cloudSyncNormalizeDeletedCloudKey(key) {
  const rawKey = String(key || "");
  if (!rawKey) return "";
  return cloudSyncGetRowDef(rawKey) ? rawKey : `v_${rawKey}`;
}

function cloudSyncClearDeletionMarkerForActiveRow(sourceState, rowId, entityId) {
  if (!sourceState || !rowId || !entityId) return;
  const normalizedRowId = cloudSyncNormalizeDeletedCloudKey(rowId);
  const deletedCloudKeys = Array.isArray(sourceState.deletedCloudKeys) ? sourceState.deletedCloudKeys : [];
  const hadTypedMarker = deletedCloudKeys.some(key => cloudSyncNormalizeDeletedCloudKey(key) === normalizedRowId);
  sourceState.deletedCloudKeys = deletedCloudKeys.filter(
    key => cloudSyncNormalizeDeletedCloudKey(key) !== normalizedRowId
  );
  const def = cloudSyncGetRowDef(normalizedRowId);
  if ((def && def.stateKey === "vouchers") || hadTypedMarker) {
    sourceState.deletedIds = (Array.isArray(sourceState.deletedIds) ? sourceState.deletedIds : [])
      .filter(id => String(id) !== String(entityId));
  }
  if (sourceState._deletedCloudKeyTs && sourceState._deletedCloudKeyTs[normalizedRowId]) {
    delete sourceState._deletedCloudKeyTs[normalizedRowId];
  }
}

function cloudSyncGetDeletedIdsByState(sourceState) {
  const result = {};
  CLOUD_SYNC_DELETE_DEFS.forEach(def => {
    result[def.stateKey] = new Set();
  });

  const typedIds = new Set();
  (sourceState && Array.isArray(sourceState.deletedCloudKeys) ? sourceState.deletedCloudKeys : []).forEach(key => {
    const normalizedKey = cloudSyncNormalizeDeletedCloudKey(key);
    const def = cloudSyncGetRowDef(normalizedKey);
    if (!def) return;
    const entityId = cloudSyncGetEntityIdFromRowId(normalizedKey, def);
    if (!entityId) return;
    result[def.stateKey].add(entityId);
    typedIds.add(entityId);
  });

  // Old versions only persisted deletedIds and those IDs represented vouchers.
  // Use that fallback only without a typed tombstone. Otherwise deleting a
  // product/partner could erase an unrelated voucher sharing the same ID.
  (sourceState && Array.isArray(sourceState.deletedIds) ? sourceState.deletedIds : []).forEach(id => {
    if (id && !typedIds.has(id)) result.vouchers.add(id);
  });

  return result;
}

function cloudSyncGetCloudKeysFromCompleteSnapshot(snapshot) {
  const keys = new Set();
  const source = snapshot || {};
  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    (Array.isArray(source[def.stateKey]) ? source[def.stateKey] : []).forEach(item => {
      if (item && item.id) keys.add(`${def.rowPrefix}${item.id}`);
    });
  });
  (Array.isArray(source.deletedCloudKeys) ? source.deletedCloudKeys : []).forEach(key => {
    const normalizedKey = cloudSyncNormalizeDeletedCloudKey(key);
    if (normalizedKey) keys.add(normalizedKey);
  });
  return keys;
}

// Ghi dấu xóa vào st và pendingDeletionKeys; trả token để rollbackTrackedDeletedIdsIn hoàn tác.
function trackDeletedIdsIn(st, ids, entityType, pendingDeletionKeys, deletedAt) {
  if (!ids || ids.length === 0) return null;
  if (!Array.isArray(st.deletedIds)) st.deletedIds = [];
  if (!Array.isArray(st.deletedCloudKeys)) st.deletedCloudKeys = [];

  const prefix = cloudSyncPrefixForEntity(entityType);
  const rollbackToken = { deletedAt, entries: [] };
  if (!st._deletedCloudKeyTs || typeof st._deletedCloudKeyTs !== "object") {
    st._deletedCloudKeyTs = {};
  }
  ids.forEach(id => {
    if (!id) return;
    const cloudKey = `${prefix}${id}`;
    rollbackToken.entries.push({
      id,
      cloudKey,
      hadDeletedId: st.deletedIds.includes(id),
      hadCloudKey: st.deletedCloudKeys.includes(cloudKey),
      previousTs: st._deletedCloudKeyTs[cloudKey],
      pendingBefore: pendingDeletionKeys.has(cloudKey)
    });
    if (!st.deletedIds.includes(id)) st.deletedIds.push(id);
    if (!st.deletedCloudKeys.includes(cloudKey)) st.deletedCloudKeys.push(cloudKey);
    // Persist per-tombstone age locally so a restart cannot fall back to the
    // global watermark and wipe a recreated order that reused this ID.
    st._deletedCloudKeyTs[cloudKey] = Math.max(
      Number(st._deletedCloudKeyTs[cloudKey]) || 0,
      deletedAt
    );
    pendingDeletionKeys.add(cloudKey);
  });

  st._lastModified = deletedAt;
  return rollbackToken;
}

function rollbackTrackedDeletedIdsIn(st, rollbackToken, pendingDeletionKeys, now) {
  if (!rollbackToken || !Array.isArray(rollbackToken.entries)) return false;
  if (!Array.isArray(st.deletedIds)) st.deletedIds = [];
  if (!Array.isArray(st.deletedCloudKeys)) st.deletedCloudKeys = [];
  if (!st._deletedCloudKeyTs || typeof st._deletedCloudKeyTs !== "object") {
    st._deletedCloudKeyTs = {};
  }

  rollbackToken.entries.forEach(entry => {
    // A newer delete for the same entity owns the marker and must not be undone.
    if (Number(st._deletedCloudKeyTs[entry.cloudKey]) !== Number(rollbackToken.deletedAt)) return;
    if (!entry.hadDeletedId) st.deletedIds = st.deletedIds.filter(id => id !== entry.id);
    if (!entry.hadCloudKey) st.deletedCloudKeys = st.deletedCloudKeys.filter(key => key !== entry.cloudKey);
    if (entry.previousTs === undefined) delete st._deletedCloudKeyTs[entry.cloudKey];
    else st._deletedCloudKeyTs[entry.cloudKey] = entry.previousTs;
    if (!entry.pendingBefore) pendingDeletionKeys.delete(entry.cloudKey);
  });
  st._lastModified = now;
  return true;
}

function cloudSyncKeepsLocalDeletion(rowId, pending) {
  const normalizedRowId = cloudSyncNormalizeDeletedCloudKey(rowId);
  if (pending.deletionKeys.has(normalizedRowId)) return true;

  const pendingToken = pending.token;
  if (!pendingToken) return false;

  const manifest = pending.manifest;
  // An unknown pending write must fail safe: do not resurrect a user deletion
  // until startup reconciliation can recover or rebuild its manifest.
  if (!manifest || manifest.token !== pendingToken) return true;
  return manifest.rowIds.some(key =>
    cloudSyncNormalizeDeletedCloudKey(key) === normalizedRowId
  );
}

function cloudSyncSplitMetadata(sourceState) {
  const {
    vouchers,
    products,
    partners,
    // Machine-local audit history. A single appended log previously caused
    // the entire multi-megabyte metadata blob to be uploaded and fanned out
    // to every station for each voucher save.
    actionLogs,
    // V3 typed tombstone rows are authoritative. Keeping these large derived
    // arrays in the shared metadata row only duplicates deletion data.
    deletedIds,
    deletedCloudKeys,
    _deletedCloudKeyTs,
    _lastPulledCloudTs,
    _cloudWatermark,
    _cloudDatasetIdentity,
    _pendingCloudWrite,
    // Login accounts (password hashes) stay on this station; never synced.
    users,
    ...metadata
  } = sourceState || {};
  return metadata;
}

function cloudSyncMetadataForPush(st, pushTs, sessionId) {
  const metadata = cloudSyncSplitMetadata(st);
  metadata._lastModified = pushTs;
  metadata.lastModifiedBy = sessionId;
  return metadata;
}

function cloudSyncTombstoneRow(rowId, pushTs, sessionId, updatedAtIso) {
  const normalizedRowId = cloudSyncNormalizeDeletedCloudKey(rowId);
  const def = cloudSyncGetRowDef(normalizedRowId);
  const entityId = def ? cloudSyncGetEntityIdFromRowId(normalizedRowId, def) : normalizedRowId;
  return {
    id: normalizedRowId,
    data: {
      id: entityId,
      _deleted: true,
      _deletedCloudKey: normalizedRowId,
      _deletedEntity: def ? def.deleteType : "voucher",
      _deletedAt: pushTs,
      lastModifiedBy: sessionId
    },
    last_modified: pushTs,
    is_syncing: false,
    updated_at: updatedAtIso
  };
}

function cloudSyncSignalRow(pushTs, sessionId, updatedAtIso) {
  return {
    id: CLOUD_SYNC_SIGNAL_ID,
    data: { lastModifiedBy: sessionId },
    last_modified: pushTs,
    is_syncing: false,
    updated_at: updatedAtIso
  };
}

// versioning = { usesVersionedRpc, syncVersion } của kết nối hiện tại.
function cloudSyncRowsWatermark(rows, metadataRow, versioning) {
  if (versioning.usesVersionedRpc) {
    return (rows || []).reduce((max, row) => Math.max(max, Number(row && row.sync_version) || 0), versioning.syncVersion);
  }
  let watermark = Number(metadataRow && metadataRow.last_modified) || 0;
  (rows || []).forEach(row => {
    watermark = Math.max(watermark, Number(row && row.last_modified) || 0);
  });
  return watermark;
}

// Identity of the cloud dataset a cache belongs to: project origin + workspace.
function cloudSyncDatasetIdentityFor(projectUrlSetting, workspaceId) {
  let projectUrl = "";
  try {
    projectUrl = new URL(String(projectUrlSetting || "")).origin.toLowerCase();
  } catch (err) {
    projectUrl = String(projectUrlSetting || "").trim().toLowerCase();
  }
  return `${projectUrl}|${workspaceId || "legacy"}`;
}

// versioning = { usesVersionedRpc, syncVersion } của kết nối hiện tại.
function cloudSyncBuildStateFromRows(rows, options, versioning) {
  const cloudState = cloudSyncDefaultState();
  const voucherChunks = [];
  const partnerChunks = [];
  const activeEntityRows = [];
  let metadataRow = null;

  (rows || []).forEach(row => {
    if (!row || !row.id) return;

    if (row.id === CLOUD_SYNC_METADATA_ID) {
      metadataRow = row;
      // Rows come fresh from the network and are exclusively owned by this pull,
      // so a shallow copy (to safely delete keys) is enough - no deep clone.
      const metaData = { ...(row.data || {}) };
      const metaDeletedIds = metaData.deletedIds || [];
      const metaDeletedKeys = metaData.deletedCloudKeys || [];
      
      delete metaData.deletedIds;
      delete metaData.deletedCloudKeys;
      // Older stations still upload login accounts; never adopt them.
      delete metaData.users;
      
      Object.assign(cloudState, metaData);
      
      if (!Array.isArray(cloudState.deletedIds)) cloudState.deletedIds = [];
      if (!Array.isArray(cloudState.deletedCloudKeys)) cloudState.deletedCloudKeys = [];
      
      metaDeletedIds.forEach(id => {
        if (id && !cloudState.deletedIds.includes(id)) cloudState.deletedIds.push(id);
      });
      metaDeletedKeys.forEach(key => {
        if (key && !cloudState.deletedCloudKeys.includes(key)) cloudState.deletedCloudKeys.push(key);
      });
      return;
    }

    if (row.id === "products") {
      cloudState.products = Array.isArray(row.data) ? row.data : [];
      return;
    }

    if (row.id.startsWith("vouchers_")) {
      const index = Number(row.id.split("_")[1]) || 0;
      voucherChunks[index] = Array.isArray(row.data) ? row.data : [];
      return;
    }

    if (row.id.startsWith("partners_")) {
      const index = Number(row.id.split("_")[1]) || 0;
      partnerChunks[index] = Array.isArray(row.data) ? row.data : [];
      return;
    }

    const def = cloudSyncGetRowDef(row.id);
    if (def && row.data) {
      if (row.data._deleted) {
        if (!Array.isArray(cloudState.deletedIds)) cloudState.deletedIds = [];
        if (!Array.isArray(cloudState.deletedCloudKeys)) cloudState.deletedCloudKeys = [];
        const entityId = cloudSyncGetEntityIdFromRowId(row.id, def);
        if (!cloudState.deletedIds.includes(entityId)) cloudState.deletedIds.push(entityId);
        if (!cloudState.deletedCloudKeys.includes(row.id)) cloudState.deletedCloudKeys.push(row.id);
        // Ghi lại tuổi của chính tombstone để merge so sánh theo từng dấu xóa,
        // thay vì so với watermark toàn cục (watermark tiến lên theo MỌI push
        // nên một tombstone cũ vẫn có thể xóa nhầm chứng từ vừa tạo lại).
        if (!cloudState._deletedCloudKeyTs) cloudState._deletedCloudKeyTs = {};
        cloudState._deletedCloudKeyTs[row.id] =
          Number(row.last_modified) || Number(row.data._deletedAt) || 0;
        return;
      }
      if (row.data.id) {
        cloudState[def.stateKey].push(row.data);
        activeEntityRows.push({ row, entityId: row.data.id });
      }
    }
  });

  voucherChunks.forEach(chunk => {
    if (chunk) cloudState.vouchers.push(...chunk);
  });
  partnerChunks.forEach(chunk => {
    if (chunk) cloudState.partners.push(...chunk);
  });

  // Legacy metadata can retain a deletedIds marker indefinitely. A recreated
  // entity row with an equal/newer row version is authoritative and must clear
  // that stale marker; an older row still loses to a newer metadata deletion.
  const metadataVersion = Number(metadataRow && (
    versioning.usesVersionedRpc ? metadataRow.sync_version : metadataRow.last_modified
  )) || 0;
  activeEntityRows.forEach(({ row, entityId }) => {
    const rowVersion = Number(versioning.usesVersionedRpc ? row.sync_version : row.last_modified) || 0;
    if (rowVersion >= metadataVersion) {
      cloudSyncClearDeletionMarkerForActiveRow(cloudState, row.id, entityId);
    }
  });

  const watermark = options.watermark || cloudSyncRowsWatermark(rows, metadataRow, versioning);
  cloudState._lastModified = Math.max(Number(cloudState._lastModified) || 0, watermark);
  cloudState._cloudWatermark = watermark;
  return { state: cloudSyncDeduplicateState(cloudState), watermark, metadataRow };
}

// Deduplicates entity arrays by id (highest _updatedAt wins) and drops items
// listed in deletedIds. Mutates sourceState in place instead of deep-cloning
// the whole state; every call site owns its input exclusively (freshly built
// cloud snapshots), so in-place is safe.
function cloudSyncDeduplicateState(sourceState) {
  const result = sourceState || cloudSyncDefaultState();
  const deletedByState = cloudSyncGetDeletedIdsByState(result);
  CLOUD_SYNC_DELETE_DEFS.forEach(def => {
    const deleted = deletedByState[def.stateKey];
    const map = new Map();
    (result[def.stateKey] || []).forEach(item => {
      if (!item || !item.id || deleted.has(item.id)) return;
      const previous = map.get(item.id);
      if (!previous || (Number(item._updatedAt) || 0) >= (Number(previous._updatedAt) || 0)) {
        map.set(item.id, item);
      }
    });
    result[def.stateKey] = Array.from(map.values());
  });
  return result;
}

function cloudSyncNewMergeStats() {
  return {
    changed: false,
    changedIdsByEntity: { vouchers: new Set(), products: new Set(), partners: new Set() }
  };
}

// Merge one entity array. Local items are carried by reference (they already
// belong to the caller's local state); cloud winners are cloned only when
// options.cloneWinners is set, so the same object never ends up in both the
// live state and the lastSyncState snapshot.
function cloudSyncMergeEntityArrays(stateKey, localArr, cloudArr, deleted, options) {
  const stats = options.stats || null;
  const changedIds = stats ? stats.changedIdsByEntity[stateKey] : null;
  const tieKeepsLocal = CLOUD_SYNC_TIE_KEEP_LOCAL_KEYS.has(stateKey);
  const map = new Map();

  // Baseline of the last confirmed sync: used to tell "the cloud row actually
  // changed remotely" apart from "another machine's clock stamped a higher
  // timestamp". Built lazily — only rows where cloud would win pay for it.
  let baselineMap = null;
  const getBaselineItem = id => {
    if (baselineMap === null) {
      const baselineArr = options.baselineState && Array.isArray(options.baselineState[stateKey])
        ? options.baselineState[stateKey]
        : [];
      baselineMap = new Map(baselineArr.filter(it => it && it.id).map(it => [it.id, it]));
    }
    return baselineMap.get(id);
  };

  (localArr || []).forEach(item => {
    if (item && item.id && !deleted.has(item.id)) map.set(item.id, item);
  });

  (cloudArr || []).forEach(item => {
    if (!item || !item.id || deleted.has(item.id)) return;
    const localItem = map.get(item.id);
    let applyCloud = false;
    if (!localItem) {
      applyCloud = true;
    } else {
      const localTs = Number(localItem._updatedAt) || 0;
      const cloudTs = Number(item._updatedAt) || 0;
      if (cloudTs > localTs) {
        applyCloud = true;
        // Clock-skew guard: nếu bản cloud KHÔNG đổi so với baseline của lần
        // sync trước (không có chỉnh sửa thật từ máy khác) thì timestamp cao
        // hơn chỉ là lệch đồng hồ — giữ bản sửa cục bộ chưa push.
        if (options.baselineState) {
          const baselineItem = getBaselineItem(item.id);
          if (baselineItem && cloudSyncEqual(baselineItem, item) && !cloudSyncEntityContentEqual(localItem, item)) {
            applyCloud = false;
          }
        }
      } else if (cloudTs === localTs) {
        if (!tieKeepsLocal) {
          applyCloud = !cloudSyncEqual(localItem, item);
        } else if (
          localItem._sessionId &&
          item._sessionId &&
          localItem._sessionId !== item._sessionId &&
          !cloudSyncEqual(localItem, item)
        ) {
          // Same timestamp from two machines: keep the remote copy so orders are not hidden.
          applyCloud = true;
        }
      }
    }
    if (!applyCloud) return;
    map.set(item.id, options.cloneWinners ? cloudSyncClone(item) : item);
    if (stats) {
      stats.changed = true;
      if (changedIds) changedIds.add(item.id);
    }
  });

  const mergedArr = Array.from(map.values());
  // Covers removals via deletedIds and local duplicate collapse.
  if (stats && mergedArr.length !== (localArr || []).length) stats.changed = true;
  return mergedArr;
}

// Metadata comparable for "did the pull change anything user-visible" checks.
// Bookkeeping keys that legitimately churn on every push/pull are excluded so
// echo pulls of our own pushes do not trigger recalc/refresh/persist.
function cloudSyncMetaComparable(meta) {
  const comparable = { ...(meta || {}) };
  delete comparable._lastModified;
  delete comparable._cloudWatermark;
  delete comparable._lastPulledCloudTs;
  delete comparable.lastModifiedBy;
  delete comparable.deletedIds;
  delete comparable.deletedCloudKeys;
  delete comparable.cashEntries;
  delete comparable.escrowItems;
  delete comparable.employees;
  delete comparable.fixedAssets;
  delete comparable.payrolls;
  return cloudSyncStableStringify(comparable);
}

const cloudSyncLockDecisionAt = meta => Date.parse(((meta && meta.lockedThroughInfo) || {}).at) || 0;

// Máy này giữ quyết định khóa/mở khóa mới hơn cloud (máy trạm cũ ghi đè): phải đẩy lại để các máy khác nhận.
function cloudSyncLockNeedsPush(mergedState, cloudState) {
  return cloudSyncLockDecisionAt(mergedState) > cloudSyncLockDecisionAt(cloudState);
}

// ---- Giữ chờ duyệt thay đổi thuộc kỳ đã khóa -----------------------------
const CLOUD_SYNC_PRODUCT_OPENING_FIELDS = ["initialStock", "initialCost", "actualStock"];

// Khóa sổ từ cloud mới hơn quyết định trên máy này: các thay đổi chưa đẩy được làm khi máy chưa biết khóa.
function cloudSyncLockJustArrived(localState, cloudState) {
  return !!(cloudState && cloudState.lockedThrough) && cloudSyncLockDecisionAt(cloudState) > cloudSyncLockDecisionAt(localState);
}

// Bút toán của phiếu kế toán, và tài khoản của phiếu thu/chi/kiểm kê, do người nhập (recalc giữ nguyên, chỉ dựng
// khi trống); các loại khác recalc tự dựng lại.
function cloudSyncVoucherUserChanged(a, b) {
  if (cloudSyncUserFieldDiff("vouchers", a, b).length > 0) return true;
  if (a.type === "general_journal") return !cloudSyncEqual(a.entries || [], b.entries || []);
  if (!["inventory_adjust", "receipt", "payment"].includes(a.type)) return false;
  const accounts = v => (v.entries || []).map(e => e && [e.debit, e.credit]);
  return !cloudSyncEqual(accounts(a), accounts(b));
}

// Bản ghi đã duyệt đúng thay đổi này: duyệt rồi nhưng chưa kịp đẩy, khóa sổ mới hơn về thì không giữ lại lần nữa.
function cloudSyncLockHoldApproved(lockHolds, entity, kind, id, local) {
  return Object.values(lockHolds || {}).some(h => {
    if (!h || h.status !== "approved" || h.entity !== entity || String(h.newId || h.id) !== String(id)) return false;
    if (!local || !h.local) return !local && !h.local;
    return entity === "vouchers" ? !cloudSyncVoucherUserChanged(h.local, { ...local, id: h.local.id }) : kind === "opening" && cloudSyncEqual(h.local, local);
  });
}

const cloudSyncOpeningHasValue = o => !!o && ((Number(o.debit) || 0) !== 0 || (Number(o.credit) || 0) !== 0);

// Chuyển các thay đổi chưa đẩy thuộc kỳ vừa khóa từ merged sang merged.lockHolds và trả merged về đúng bản cloud.
// merged: kết quả mergeSyncStates(ctx.local, cloud). Sửa merged tại chỗ, trả về danh sách bản ghi vừa giữ.
// ctx = { local, isLocked(state, voucher), pending, by, now, convergeUserFields }.
function cloudSyncHoldLockedChanges(merged, cloud, ctx) {
  const held = [];
  if (!cloudSyncLockJustArrived(ctx.local, cloud)) return held;
  const lockAt = cloudSyncLockDecisionAt(cloud);
  const approved = (entity, kind, id, local) => cloudSyncLockHoldApproved(merged.lockHolds, entity, kind, id, local);
  const record = (entity, kind, id, local, cloudValue, extra) => {
    const content = { local: local ? cloudSyncClone(local) : null, cloud: cloudValue ? cloudSyncClone(cloudValue) : null };
    // Khóa tất định: pull lặp lại sau khi máy tắt giữa chừng không tạo bản ghi trùng.
    const key = `${entity}:${id}@${lockAt}@${cloudSyncHashContent(cloudSyncStableStringify(content))}`;
    held.push({ key, entity, kind, id, ...content, ...extra, by: ctx.by || "", at: ctx.now, status: "pending" });
  };
  const cloudById = {};
  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    cloudById[def.stateKey] = new Map((cloud[def.stateKey] || []).filter(x => x && x.id).map(x => [String(x.id), x]));
  });
  const needsPush = (def, item) => cloudSyncEntityNeedsPush(cloudById[def.stateKey].get(String(item.id)), item, def.stateKey, ctx.convergeUserFields);

  // Phiếu của máy này đang liên kết tới chứng từ bị giữ (chưa được cloud xác nhận từ trước): duyệt với số mới thì nối lại.
  const refsTo = id => (ctx.local.vouchers || []).filter(v => {
    if (!v || v.escrowRefId === undefined || v.escrowRefId === null || String(v.escrowRefId) !== String(id)) return false;
    const base = cloudById.vouchers.get(String(v.id));
    return !base || String(base.escrowRefId) !== String(id);
  }).map(v => v.id);
  const sameCode = (a, b) => a !== undefined && a !== null && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const usedInLock = (def, id) => merged.vouchers.some(v => ctx.isLocked(merged, v) && (def.stateKey === "partners"
    ? sameCode(v.partnerId, id)
    : sameCode(v.productId, id) || (v.items || []).some(i => i && sameCode(i.productId, id))));

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    if (def.stateKey === "vouchers") {
      merged.vouchers = (merged.vouchers || []).filter(v => v && v.id).flatMap(v => {
        const base = cloudById.vouchers.get(String(v.id));
        if (!needsPush(def, v) || !(ctx.isLocked(merged, v) || (base && ctx.isLocked(merged, base)))) return [v];
        if (approved("vouchers", base ? "edit" : "add", v.id, v)) return [v];
        if (!base) {
          record("vouchers", "add", v.id, v, null, { refIds: refsTo(v.id) });
          return [];
        }
        if (cloudSyncVoucherUserChanged(v, base)) record("vouchers", "edit", v.id, v, base);
        return [cloudSyncClone(base)];
      });
    } else if (def.stateKey === "products") {
      const pick = p => Object.fromEntries(CLOUD_SYNC_PRODUCT_OPENING_FIELDS.filter(f => p[f] !== undefined).map(f => [f, p[f]]));
      merged.products = (merged.products || []).map(p => {
        const base = p && p.id && cloudById.products.get(String(p.id));
        if (!base || !needsPush(def, p)) return p;
        if (!cloudSyncUserFieldDiff("products", p, base).some(f => CLOUD_SYNC_PRODUCT_OPENING_FIELDS.includes(f))) return p;
        if (approved("products", "opening", p.id, pick(p))) return p;
        record("products", "opening", p.id, pick(p), pick(base));
        const restored = { ...p };
        CLOUD_SYNC_PRODUCT_OPENING_FIELDS.forEach(f => delete restored[f]);
        return Object.assign(restored, pick(base));
      });
    }
    // Xóa trên máy này trong khi cloud vẫn còn dòng đó.
    const active = new Set((merged[def.stateKey] || []).filter(x => x && x.id).map(x => String(x.id)));
    const touchesLock = item => def.stateKey === "vouchers" ? ctx.isLocked(merged, item)
      : def.stateKey === "products" ? CLOUD_SYNC_PRODUCT_OPENING_FIELDS.slice(0, 2).some(f => (Number(item[f]) || 0) !== 0)
        : cloudSyncOpeningHasValue((cloud.partnerOpeningBalances || {})[item.id]);
    cloudSyncGetDeletedIdsByState(merged)[def.stateKey].forEach(id => {
      const base = cloudById[def.stateKey].get(String(id));
      if (!base || active.has(String(id)) || approved(def.stateKey, "delete", base.id, null)) return;
      if (!touchesLock(base) && (def.stateKey === "vouchers" || !usedInLock(def, base.id))) return;
      record(def.stateKey, "delete", base.id, null, base);
      const rowId = `${def.rowPrefix}${base.id}`;
      cloudSyncClearDeletionMarkerForActiveRow(merged, rowId, base.id);
      ctx.pending.deletionKeys.delete(rowId);
      merged[def.stateKey] = merged[def.stateKey].concat(cloudSyncClone(base));
    });
  });

  const opening = { ...(merged.partnerOpeningBalances || {}) }, openingTs = { ...(merged.partnerOpeningBalanceTs || {}) };
  const cloudOpening = cloud.partnerOpeningBalances || {}, cloudOpeningTs = cloud.partnerOpeningBalanceTs || {};
  const amounts = o => [Number(o && o.debit) || 0, Number(o && o.credit) || 0];
  Object.keys({ ...opening, ...cloudOpening }).forEach(id => {
    if (cloudSyncEqual(amounts(opening[id]), amounts(cloudOpening[id]))) return;
    if (approved("partnerOpeningBalances", "opening", id, opening[id])) return;
    record("partnerOpeningBalances", "opening", id, opening[id], cloudOpening[id]);
    if (cloudOpening[id] === undefined) delete opening[id]; else opening[id] = cloudSyncClone(cloudOpening[id]);
    if (cloudOpeningTs[id] === undefined) delete openingTs[id]; else openingTs[id] = cloudOpeningTs[id];
  });
  if (held.some(h => h.entity === "partnerOpeningBalances")) {
    merged.partnerOpeningBalances = opening;
    merged.partnerOpeningBalanceTs = openingTs;
  }

  if (held.length > 0) {
    merged.lockHolds = { ...(merged.lockHolds || {}) };
    held.forEach(h => { if (!merged.lockHolds[h.key]) merged.lockHolds[h.key] = h; });
  }
  return held;
}

// Mỗi thay đổi chờ duyệt là một bản ghi độc lập: gộp cả hai phía. Duyệt thắng từ chối vì đã ghi vào sổ; cùng loại thì mới hơn thắng.
function cloudSyncMergeLockHolds(local, cloud) {
  const merged = { ...(cloud || {}) };
  const rank = h => h.status === "approved" ? 1 : 0;
  Object.keys(local || {}).forEach(key => {
    const mine = local[key], theirs = merged[key];
    if (!mine) return;
    const newer = theirs && (rank(mine) - rank(theirs) || (Number(mine.decidedAt) || 0) - (Number(theirs.decidedAt) || 0)) > 0;
    if (!theirs || newer) merged[key] = mine;
  });
  return merged;
}

// originalStateLastModified: mốc _lastModified của state lúc renderer nạp (originalStateLastModified), nếu có.
function cloudSyncMergeMetadata(localState, cloudState, baselineState = null, originalStateLastModified) {
  const localMeta = cloudSyncSplitMetadata(localState || {});
  const cloudMeta = cloudSyncSplitMetadata(cloudState || {});
  const localTs = Number(localState._lastModified) || Number(originalStateLastModified || localMeta._lastModified) || 0;
  const cloudTs = Number(cloudMeta._lastModified || cloudState && cloudState._cloudWatermark) || 0;
  const cloudWins = cloudTs >= localTs;
  const merged = cloudWins ? { ...localMeta, ...cloudMeta } : { ...cloudMeta, ...localMeta };

  // 3-way merge theo TỪNG TRƯỜNG khi biết baseline của lần sync trước:
  // trường chỉ đổi ở MỘT phía luôn lấy phía đó, bất kể timestamp cả cục.
  // Trước đây metadata (cài đặt, users, ...) merge kiểu "cả cục ai ghi sau
  // thắng" nên hai máy chỉnh hai cài đặt khác nhau cùng lúc sẽ đè lẫn nhau.
  const baseState = baselineState || null;
  if (baseState) {
    const baseMeta = cloudSyncSplitMetadata(baseState);
    const fieldKeys = new Set([...Object.keys(localMeta), ...Object.keys(cloudMeta)]);
    fieldKeys.forEach(key => {
      if (key === "_lastModified" || key === "lastModifiedBy") return;
      // Các khối có cơ chế merge chuyên biệt phía dưới.
      if (key === "partnerOpeningBalances" || key === "partnerOpeningBalanceTs" || key === "initialBalances") return;
      const localChanged = !cloudSyncEqual(localMeta[key], baseMeta[key]);
      // A key the cloud row lacks but the baseline had was dropped by an older
      // station that does not know it, not deleted: keep ours.
      const cloudChanged = (key in cloudMeta || !(key in baseMeta)) && !cloudSyncEqual(cloudMeta[key], baseMeta[key]);
      if (localChanged === cloudChanged) return; // cả hai đổi (giữ ts winner) hoặc không ai đổi
      const winnerMeta = localChanged ? localMeta : cloudMeta;
      if (Object.prototype.hasOwnProperty.call(winnerMeta, key)) {
        merged[key] = winnerMeta[key];
      } else {
        delete merged[key];
      }
    });
    // Tax inputs are keyed by period/year and edited independently per station.
    // A cloud row missing the key/field (older station) counts as unchanged.
    const localTax = localMeta.taxSettings || {};
    const baseTax = baseMeta.taxSettings || {};
    const cloudTax = "taxSettings" in cloudMeta ? (cloudMeta.taxSettings || {}) : baseTax;
    ["vatInputs", "prevYearRevenue"].forEach(field => {
      const cloudField = field in cloudTax ? cloudTax[field] : baseTax[field];
      if (!localTax[field] && !cloudField) return;
      const mergedField = cloudSyncMergeKeyed3Way(localTax[field] || {}, cloudField || {}, baseTax[field] || {}, cloudWins);
      merged.taxSettings = { ...(merged.taxSettings || {}), [field]: mergedField };
    });
  }

  // Khóa sổ là quyết định của quản trị viên, có mốc riêng: bản mới hơn thắng cả khi máy trạm cũ
  // ghi metadata khác sau đó; thiếu mốc = máy chưa biết khóa.
  const localLockAt = cloudSyncLockDecisionAt(localMeta);
  const cloudLockAt = cloudSyncLockDecisionAt(cloudMeta);
  if (localLockAt !== cloudLockAt) {
    const lockMeta = localLockAt > cloudLockAt ? localMeta : cloudMeta;
    merged.lockedThrough = lockMeta.lockedThrough || "";
    merged.lockedThroughInfo = lockMeta.lockedThroughInfo;
  }

  if (localMeta.lockHolds || cloudMeta.lockHolds) {
    merged.lockHolds = cloudSyncMergeLockHolds(localMeta.lockHolds, cloudMeta.lockHolds);
  }

  const localOP = localMeta.partnerOpeningBalances || {};
  const cloudOP = cloudMeta.partnerOpeningBalances || {};
  const localOPTS = localMeta.partnerOpeningBalanceTs || {};
  const cloudOPTS = cloudMeta.partnerOpeningBalanceTs || {};
  const mergedOP = {};
  const mergedOPTS = {};
  const opKeys = new Set([...Object.keys(localOP), ...Object.keys(cloudOP), ...Object.keys(localOPTS), ...Object.keys(cloudOPTS)]);
  opKeys.forEach(key => {
    const lTs = Number(localOPTS[key]) || 0;
    const cTs = Number(cloudOPTS[key]) || 0;
    if (cTs > lTs) {
      if (cloudOP[key] !== undefined) mergedOP[key] = cloudOP[key];
      mergedOPTS[key] = cTs;
    } else if (lTs > cTs) {
      if (localOP[key] !== undefined) mergedOP[key] = localOP[key];
      mergedOPTS[key] = lTs;
    } else {
      const opening = localOP[key] !== undefined ? localOP[key] : cloudOP[key];
      if (opening !== undefined) mergedOP[key] = opening;
      mergedOPTS[key] = lTs || cTs;
    }
  });
  merged.partnerOpeningBalances = mergedOP;
  merged.partnerOpeningBalanceTs = mergedOPTS;

  merged.initialBalances = {
    ...(cloudMeta.initialBalances || {}),
    ...(localTs > cloudTs ? (localMeta.initialBalances || {}) : {})
  };
  if (cloudTs >= localTs && localMeta.initialBalances) {
    merged.initialBalances = {
      ...localMeta.initialBalances,
      ...(cloudMeta.initialBalances || {})
    };
  }
  if (baseState) {
    // 3-way theo TỪNG TÀI KHOẢN: chỉ một phía đổi thì lấy phía đó; cả hai đổi
    // thì phía thắng timestamp (giống các trường metadata khác).
    merged.initialBalances = cloudSyncMergeKeyed3Way(
      localMeta.initialBalances || {},
      cloudMeta.initialBalances || {},
      cloudSyncSplitMetadata(baseState).initialBalances || {},
      cloudWins
    );
  }

  return merged;
}

// Per-key 3-way merge of a keyed object: a key changed on one side only takes
// that side; changed on both sides takes the timestamp winner.
function cloudSyncMergeKeyed3Way(local, cloud, base, cloudWins) {
  const merged = {};
  new Set([...Object.keys(local), ...Object.keys(cloud), ...Object.keys(base)]).forEach(key => {
    const localChanged = !cloudSyncEqual(local[key], base[key]);
    const cloudChanged = !cloudSyncEqual(cloud[key], base[key]);
    const src = (localChanged === cloudChanged ? cloudWins : cloudChanged) ? cloud : local;
    if (Object.prototype.hasOwnProperty.call(src, key)) merged[key] = src[key];
  });
  return merged;
}

// A tombstone older than the local row's _updatedAt can still be the newest
// cloud version: a station whose clock is behind stamps its delete with an
// older time. The local row only outranks the tombstone when it may carry a
// change the cloud has not seen: it differs from the confirmed baseline copy,
// it is absent from the baseline (recreated/new), or - without a baseline -
// this session stamped it or a durable pending write covers it (unknown
// manifest fails safe).
function cloudSyncLocalItemMayOutrankTombstone(def, rowId, entityId, localItem, baselineState, pending) {
  if (baselineState) {
    const baselineItem = (Array.isArray(baselineState[def.stateKey]) ? baselineState[def.stateKey] : [])
      .find(item => item && String(item.id) === String(entityId));
    if (!baselineItem) return true;
    return !cloudSyncEntityContentEqual(baselineItem, localItem);
  }
  if (localItem._sessionId && localItem._sessionId === pending.sessionId) return true;
  const pendingToken = pending.token;
  if (!pendingToken) return false;
  const manifest = pending.manifest;
  if (!manifest || manifest.token !== pendingToken) return true;
  return manifest.rowIds.some(key => cloudSyncNormalizeDeletedCloudKey(key) === rowId);
}

// Which of the cloud-tombstoned product ids a live voucher line still needs.
// Live voucher = in either input and not deleted by the merge. Ids match as in
// createProductResolver (exact, else trimmed + case-insensitive). A line that
// still resolves to a product surviving the merge (e.g. the case-normalized id
// that replaced a dedupe-deleted variant) does not need the tombstoned one.
// Pure: reads its inputs only.
function cloudSyncFindProductsOnLiveVouchers(candidateIds, deletedProductIds, localState, cloudState, deletedVoucherIds) {
  const keyOf = id => String(id).trim().toLowerCase();
  const candidateKeys = new Set(candidateIds.map(keyOf));
  const survivingKeys = new Set();
  [localState.products, cloudState.products].forEach(list => (Array.isArray(list) ? list : []).forEach(p => {
    if (!p || p.id === undefined || p.id === null || deletedProductIds.has(String(p.id))) return;
    survivingKeys.add(keyOf(p.id));
  }));
  const neededKeys = new Set();
  [localState.vouchers, cloudState.vouchers].forEach(list => (Array.isArray(list) ? list : []).forEach(v => {
    if (!v || !v.id || deletedVoucherIds.has(v.id) || !Array.isArray(v.items)) return;
    v.items.forEach(item => {
      if (!item || item.productId === undefined || item.productId === null || item.productId === "") return;
      const key = keyOf(item.productId);
      if (candidateKeys.has(key) && !survivingKeys.has(key)) neededKeys.add(key);
    });
  }));
  return candidateIds.filter(id => neededKeys.has(keyOf(id)));
}

// Core merge. Builds the merged state with Maps keyed by entity id; items are
// carried by reference wherever safe and cloned only when they cross the
// state/lastSyncState boundary (options.cloneWinners). Dedupe-by-id and the
// deletedIds filter are integrated (the maps are unique by construction), so
// no follow-up full-state dedupe clone is needed.
// options:
//   cloneWinners  - clone cloud items that win the merge (required when the
//                   result becomes the live `state` while the cloud input
//                   becomes/feeds lastSyncState).
//   cloneMetadata - deep-clone the merged metadata (required for the live
//                   state so nested objects like actionLogs/initialBalances
//                   never alias the cloud snapshot).
//   collectStats  - track whether/which items changed vs localState.
//   baselineState - last confirmed cloud snapshot (lastSyncState) or null.
//   pending       - pending-write context { sessionId, deletionKeys, token, manifest }.
//   originalStateLastModified - see cloudSyncMergeMetadata.
//   log           - optional message sink for the deletion summary.
//   keepReferencedProducts - (default true) a cloud product tombstone does not
//                   drop the local product while a live voucher line still
//                   uses it. False only when merging two cloud snapshots: the
//                   snapshot must mirror the cloud so the kept product is
//                   pushed back.
function mergeSyncStates(localState, cloudState, options = {}) {
  const stats = options.collectStats ? cloudSyncNewMergeStats() : null;
  const keepReferencedProducts = options.keepReferencedProducts !== false;
  const keptReferencedProducts = [];
  const baselineState = options.baselineState || null;
  const pending = options.pending;
  const mergeOptions = { cloneWinners: !!options.cloneWinners, stats, baselineState };

  const localTs = Number(localState._lastModified) || 0;
  const cloudTs = Number(cloudState._lastModified || cloudState._cloudWatermark) || 0;
  const localDeletedByState = cloudSyncGetDeletedIdsByState(localState);
  const cloudDeletedByState = cloudSyncGetDeletedIdsByState(cloudState);
  const deletedByState = {};
  const deletedCloudKeys = [];
  // Tuổi per-tombstone gộp từ cả hai phía để map sống sót qua các lần merge
  // liên tiếp (pull incremental không tải lại tombstone row cũ).
  const tombstoneTsByKey = {
    ...(localState._deletedCloudKeyTs || {}),
    ...(cloudState._deletedCloudKeyTs || {})
  };

  CLOUD_SYNC_DELETE_DEFS.forEach(def => {
    const deleted = new Set();
    const cloudActive = new Map((cloudState[def.stateKey] || []).filter(item => item && item.id).map(item => [item.id, item]));
    const localActive = new Map((localState[def.stateKey] || []).filter(item => item && item.id).map(item => [item.id, item]));
    localDeletedByState[def.stateKey].forEach(id => {
      const cloudItem = cloudActive.get(id);
      const rowId = `${def.rowPrefix}${id}`;
      // A cloud-active row resolves stale tombstones left on another station.
      // Preserve the local deletion only when this station still has an
      // explicit in-memory or durable pending delete for the same row.
      if (cloudItem && !cloudSyncKeepsLocalDeletion(rowId, pending)) return;
      deleted.add(id);
    });
    cloudDeletedByState[def.stateKey].forEach(id => {
      const localItem = localActive.get(id);
      const rowId = `${def.rowPrefix}${id}`;
      const knownTs = Number(tombstoneTsByKey[rowId]) || 0;
      if (!knownTs) {
        // Không biết tuổi tombstone (vd: restart mất map, pull incremental
        // không tải lại row cũ). Không dùng watermark toàn cục để xoá — watermark
        // thường >> _updatedAt của đơn vừa tạo lại cùng ID. Giữ bản local;
        // reconcile qua rd_rows_by_ids sẽ xác nhận sau.
        if (localItem) return;
        deleted.add(id);
        return;
      }
      if (
        localItem &&
        (Number(localItem._updatedAt) || 0) > knownTs &&
        cloudSyncLocalItemMayOutrankTombstone(def, rowId, id, localItem, baselineState, pending)
      ) return;
      deleted.add(id);
    });
    // Dấu xóa mã hàng từ cloud (vd. máy bản cũ chưa chặn xóa mã còn dùng) không được làm mất mã mà dòng hàng của
    // chứng từ còn sống vẫn dùng: giữ bản local và bỏ dấu xóa; cloud thiếu mã nên pull xếp lịch push sửa lại.
    // vouchers đứng trước products trong CLOUD_SYNC_DELETE_DEFS nên deletedByState.vouchers đã có.
    if (def.stateKey === "products" && keepReferencedProducts) {
      const candidates = Array.from(deleted).filter(id =>
        localActive.has(id) &&
        cloudDeletedByState.products.has(id) &&
        !localDeletedByState.products.has(id)
      );
      if (candidates.length > 0) {
        cloudSyncFindProductsOnLiveVouchers(candidates, deleted, localState, cloudState, deletedByState.vouchers || new Set())
          .forEach(id => {
            deleted.delete(id);
            keptReferencedProducts.push(id);
          });
      }
    }
    deletedByState[def.stateKey] = deleted;
    deleted.forEach(id => deletedCloudKeys.push(`${def.rowPrefix}${id}`));
  });
  if (keptReferencedProducts.length > 0 && options.log) {
    options.log(`mergeStates: kept ${keptReferencedProducts.length} product(s) still used by live voucher lines against cloud tombstones, sample=${JSON.stringify(keptReferencedProducts.slice(0, 5))}`);
  }

  const deletedIds = Array.from(new Set(CLOUD_SYNC_DELETE_DEFS.flatMap(def => Array.from(deletedByState[def.stateKey]))));
  if (deletedIds.length > 0 && options.log) {
    options.log(`mergeStates: localTs=${localTs}, cloudTs=${cloudTs}, deletedIds size=${deletedIds.length}, sample=${JSON.stringify(deletedIds.slice(0, 5))}`);
  }

  const entityArrays = {};
  CLOUD_SYNC_MERGE_ENTITY_KEYS.forEach(key => {
    entityArrays[key] = cloudSyncMergeEntityArrays(key, localState[key], cloudState[key], deletedByState[key] || new Set(), mergeOptions);
  });

  const mergedMeta = cloudSyncMergeMetadata(localState, cloudState, baselineState, options.originalStateLastModified);
  // Overridden by the entity merge below; drop before compare/clone.
  delete mergedMeta.cashEntries;
  delete mergedMeta.escrowItems;
  delete mergedMeta.employees;
  delete mergedMeta.fixedAssets;
  delete mergedMeta.payrolls;
  if (stats && !stats.changed) {
    stats.changed = cloudSyncMetaComparable(mergedMeta) !== cloudSyncMetaComparable(cloudSyncSplitMetadata(localState));
  }

  const uniqueDeletedCloudKeys = Array.from(new Set(deletedCloudKeys));
  const mergedTombstoneTs = {};
  uniqueDeletedCloudKeys.forEach(key => {
    const ts = Number(tombstoneTsByKey[key]);
    if (ts > 0) mergedTombstoneTs[key] = ts;
  });
  const merged = {
    ...(options.cloneMetadata ? cloudSyncClone(mergedMeta) : mergedMeta),
    ...entityArrays,
    deletedIds,
    deletedCloudKeys: uniqueDeletedCloudKeys,
    _lastModified: Math.max(localTs, cloudTs),
    _cloudWatermark: Math.max(Number(localState._cloudWatermark) || 0, Number(cloudState._cloudWatermark) || cloudTs)
  };
  if (Object.keys(mergedTombstoneTs).length > 0) {
    merged._deletedCloudKeyTs = mergedTombstoneTs;
  }
  // Audit logs and login accounts intentionally stay on the machine that
  // recorded them. Preserve them explicitly because cloudSyncSplitMetadata
  // excludes them from both sides of the cloud merge.
  ["actionLogs", "users"].forEach(key => {
    if (!Object.prototype.hasOwnProperty.call(localState || {}, key)) return;
    merged[key] = options.cloneMetadata ? cloudSyncClone(localState[key] || []) : (localState[key] || []);
  });

  return { state: merged, stats };
}

// After a successful push the cloud mirrors the pushed rows, so lastSyncState
// must too. Instead of deep-cloning the entire state (previous behavior),
// re-apply only the rows that were actually uploaded onto the prior snapshot.
// Returns the next snapshot; baseline (the previous lastSyncState) is not mutated.
function cloudSyncSnapshotAfterPush(baseline, pushedEntityRows, pushTs, pushedMetadata = null) {
  const previousSnapshot = baseline || cloudSyncDefaultState();

  // Reuse the exact metadata row only when it was uploaded. Entity-only pushes
  // update the lightweight signal row, so their cloud baseline must retain the
  // server-confirmed metadata instead of copying unrelated live metadata.
  const baselineMetadata = pushedMetadata || cloudSyncSplitMetadata(previousSnapshot);
  const next = cloudSyncClone(baselineMetadata);
  // Deletion arrays are no longer uploaded in metadata, but the confirmed
  // baseline still needs them locally. Dropping them here makes computeDelta
  // believe every historical tombstone is new after the next entity-only
  // push, replaying thousands of deletes in one transaction.
  next.deletedIds = Array.from(new Set(
    Array.isArray(previousSnapshot.deletedIds) ? previousSnapshot.deletedIds : []
  ));
  next.deletedCloudKeys = Array.from(new Set(
    (Array.isArray(previousSnapshot.deletedCloudKeys) ? previousSnapshot.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  ));
  next._deletedCloudKeyTs = { ...(previousSnapshot._deletedCloudKeyTs || {}) };
  next._lastModified = Math.max(Number(next._lastModified) || 0, Number(pushTs) || 0);
  next._cloudWatermark = Number(pushTs) || 0;

  const rowsByDef = new Map();
  (pushedEntityRows || []).forEach(row => {
    if (!row || !row.id) return;
    const def = cloudSyncGetRowDef(row.id);
    if (!def) return;
    if (!rowsByDef.has(def)) rowsByDef.set(def, []);
    rowsByDef.get(def).push(row);
  });

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const map = new Map();
    (previousSnapshot[def.stateKey] || []).forEach(item => {
      if (item && item.id) map.set(item.id, item);
    });
    (rowsByDef.get(def) || []).forEach(row => {
      const entityId = cloudSyncGetEntityIdFromRowId(row.id, def);
      if (row.data && row.data._deleted) {
        map.delete(entityId);
        if (!next.deletedIds.includes(entityId)) next.deletedIds.push(entityId);
        if (!next.deletedCloudKeys.includes(row.id)) next.deletedCloudKeys.push(row.id);
        next._deletedCloudKeyTs[row.id] =
          Number(row.last_modified) || Number(row.data._deletedAt) || Number(pushTs) || 0;
      } else if (row.data && row.data.id) {
        // Clone: row.data is the live state item; snapshot must not alias it.
        map.set(row.data.id, cloudSyncClone(row.data));
        cloudSyncClearDeletionMarkerForActiveRow(next, row.id, row.data.id);
      }
    });
    next[def.stateKey] = Array.from(map.values());
  });

  return next;
}

// Immutable document identity of a voucher: "<id>|<session>:<time>:<random>".
// Minted once when a new voucher first heads for the cloud and carried over
// whenever a module rebuilds the voucher object for an edit. Two copies with the
// same id and the same origin are the same document (edits merge normally);
// different origins are two documents that were issued the same number.
// The id prefix invalidates origins copied along with a whole voucher into a
// different number (quotation -> order conversion, number change on edit).
function cloudSyncValidVoucherOrigin(item) {
  if (!item || !item.id || typeof item._originId !== "string") return "";
  return item._originId.startsWith(`${item.id}|`) ? item._originId : "";
}

function cloudSyncHashContent(text) {
  const source = String(text || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ source.length;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x5bd1e995) >>> 0;
  }
  return `${source.length.toString(36)}.${h1.toString(36)}.${h2.toString(36)}`;
}

// A local voucher collides with a foreign cloud voucher when it is ours and
// unconfirmed (absent from the baseline, and either created against this
// process's real baseline or listed in the durable ledger) while the cloud
// holds a live voucher with the same id whose content differs and which was
// not written by us: not one of our recorded push attempts, not our
// updated_by token, not stamped with the local copy's/our session id.
// ctx = { baselineIds (Set of confirmed voucher ids, or null without a real
// baseline), ledger (new-voucher ledger), excludedRowIds (Set), sessionId,
// updatedByToken }.
function cloudSyncForeignVoucherCollisions(localVouchers, cloudVouchers, rows, ctx) {
  const { baselineIds, ledger } = ctx;
  // Cheap pass first: only unconfirmed local vouchers can collide.
  const candidates = localVouchers.filter(local => {
    if (!local || !local.id) return false;
    const entityId = String(local.id);
    if (baselineIds && baselineIds.has(entityId)) return false;
    const rowId = `v_${entityId}`;
    return !!ledger[rowId] || (!!baselineIds && !ctx.excludedRowIds.has(rowId));
  });
  if (candidates.length === 0) return [];
  const cloudById = new Map(cloudVouchers.filter(item => item && item.id).map(item => [String(item.id), item]));
  const rowById = new Map((rows || []).filter(row => row && row.id).map(row => [row.id, row]));
  const sessionId = ctx.sessionId;
  const collisions = [];
  candidates.forEach(local => {
    const entityId = String(local.id);
    const rowId = `v_${entityId}`;
    const cloudItem = cloudById.get(entityId);
    if (!cloudItem) return;
    const entry = ledger[rowId] && typeof ledger[rowId] === "object" ? ledger[rowId] : null;
    // Imported documents keep their external number on every station.
    if (local.isImported || cloudItem.isImported) return;
    const localOrigin = cloudSyncValidVoucherOrigin(local);
    const cloudOrigin = cloudSyncValidVoucherOrigin(cloudItem);
    if (localOrigin && cloudOrigin) {
      // Same origin: the same document (e.g. our committed push whose ack was
      // lost, edited since by another station). Different: two documents.
      if (localOrigin !== cloudOrigin) collisions.push({ oldId: entityId });
      return;
    }
    // Legacy copies without an origin: fall back to authorship heuristics.
    const cloudKey = cloudSyncEntityContentKey(cloudItem);
    if (cloudKey === cloudSyncEntityContentKey(local)) return;
    if (entry && Array.isArray(entry.sent) && entry.sent.includes(cloudSyncHashContent(cloudKey))) return;
    const row = rowById.get(rowId);
    if (row && !!row.updated_by && String(row.updated_by) === ctx.updatedByToken) return;
    if (cloudItem._sessionId && (cloudItem._sessionId === sessionId || cloudItem._sessionId === local._sessionId)) return;
    collisions.push({ oldId: entityId });
  });
  return collisions;
}

function cloudSyncMetadataDiffers(localMeta, cloudMeta) {
  const localComparable = cloudSyncClone(localMeta || {});
  const cloudComparable = cloudSyncClone(cloudMeta || {});
  delete localComparable.lastModifiedBy;
  delete cloudComparable.lastModifiedBy;
  // The workspace watermark now lives on CLOUD_SYNC_SIGNAL_ID. Advancing the
  // global timestamp alone is not a metadata content change.
  delete localComparable._lastModified;
  delete cloudComparable._lastModified;
  delete localComparable._lastPulledCloudTs;
  delete cloudComparable._lastPulledCloudTs;
  // Typed tombstone rows are the authoritative deletion record. These local
  // bookkeeping arrays must not force a full metadata rewrite on every delete.
  delete localComparable.deletedIds;
  delete cloudComparable.deletedIds;
  delete localComparable.deletedCloudKeys;
  delete cloudComparable.deletedCloudKeys;
  return !cloudSyncEqual(localComparable, cloudComparable);
}

function pendingDeletionKeysForDelta(st, pending) {
  const pendingKeys = new Set(
    Array.from(pending.deletionKeys)
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  const pendingToken = pending.token;
  const manifest = pendingToken ? pending.manifest : null;
  if (!manifest || manifest.token !== pendingToken) return pendingKeys;

  const typedMarkers = new Set(
    (Array.isArray(st.deletedCloudKeys) ? st.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  const legacyVoucherMarkers = new Set(
    (Array.isArray(st.deletedIds) ? st.deletedIds : []).map(String)
  );
  manifest.rowIds.forEach(rowId => {
    const normalizedKey = cloudSyncNormalizeDeletedCloudKey(rowId);
    const def = cloudSyncGetRowDef(normalizedKey);
    if (!def) return;
    const entityId = cloudSyncGetEntityIdFromRowId(normalizedKey, def);
    const active = (Array.isArray(st[def.stateKey]) ? st[def.stateKey] : [])
      .some(item => item && String(item.id) === String(entityId));
    const hasDeletionMarker = typedMarkers.has(normalizedKey)
      || (def.stateKey === "vouchers" && legacyVoucherMarkers.has(String(entityId)));
    if (!active && hasDeletionMarker) pendingKeys.add(normalizedKey);
  });
  return pendingKeys;
}

// Rows to push for st against baseline (the last confirmed cloud snapshot, or
// null). Mutates st items (_updatedAt stamp, voucher origin via
// ctx.ensureVoucherOrigin) and ctx.pending.deletionKeys (recreated entities).
// ctx = { now, nowIso, pending, ensureVoucherOrigin(item, previous), convergeUserFields }.
function computeSyncDelta(st, baseline, ctx) {
  const pending = ctx.pending;
  const rowsToUpsert = [];
  const now = ctx.now;
  const pushTs = Number(st._lastModified) || now;

  function makeRow(id, data) {
    return {
      id,
      data,
      last_modified: pushTs,
      is_syncing: false,
      updated_at: ctx.nowIso
    };
  }

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const currentItems = Array.isArray(st[def.stateKey]) ? st[def.stateKey] : [];
    const previousItems = Array.isArray(baseline && baseline[def.stateKey]) ? baseline[def.stateKey] : [];
    const previousMap = new Map(previousItems.filter(item => item && item.id).map(item => [item.id, item]));

    currentItems.forEach(item => {
      if (!item || !item.id) return;
      // Recreating an entity cancels any uncommitted deletion from this
      // renderer session before delta generation.
      pending.deletionKeys.delete(`${def.rowPrefix}${item.id}`);
      const previous = previousMap.get(item.id);
      if (cloudSyncEntityNeedsPush(previous, item, def.stateKey, ctx.convergeUserFields)) {
        item._updatedAt = Math.max(Number(item._updatedAt) || 0, (Number(previous && previous._updatedAt) || 0) + 1, now);
        if (def.stateKey === "vouchers") ctx.ensureVoucherOrigin(item, previous);
        rowsToUpsert.push(makeRow(`${def.rowPrefix}${item.id}`, item));
      }
    });
  });

  // Upload only deletions initiated locally and still pending. Historical
  // tombstones received from cloud remain in st.deletedCloudKeys for local
  // filtering, but replaying one against a later active row turns stale state
  // into a brand-new deletion and can erase a restored voucher on every station.
  const pendingDeletionKeys = pendingDeletionKeysForDelta(st, pending);
  // A deletion must outrank the last version of the row this station saw, even
  // when the local clock is behind the station that wrote that version.
  const tombstoneTs = rowKey => {
    const def = cloudSyncGetRowDef(rowKey);
    if (!def || !baseline || !Array.isArray(baseline[def.stateKey])) return pushTs;
    const entityId = cloudSyncGetEntityIdFromRowId(rowKey, def);
    const baselineItem = baseline[def.stateKey].find(item => item && String(item.id) === entityId);
    return Math.max(pushTs, (Number(baselineItem && baselineItem._updatedAt) || 0) + 1);
  };
  const cloudKnownTombstones = new Set(
    (baseline && Array.isArray(baseline.deletedCloudKeys) ? baseline.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  if (Array.isArray(st.deletedCloudKeys)) {
    st.deletedCloudKeys.forEach(key => {
      const normalizedKey = cloudSyncNormalizeDeletedCloudKey(key);
      if (
        normalizedKey &&
        pendingDeletionKeys.has(normalizedKey) &&
        !cloudKnownTombstones.has(normalizedKey)
      ) {
        rowsToUpsert.push(cloudSyncTombstoneRow(normalizedKey, tombstoneTs(normalizedKey), pending.sessionId, ctx.nowIso));
      }
    });
  } else if (Array.isArray(st.deletedIds)) {
    st.deletedIds.forEach(id => {
      const key = `v_${id}`;
      if (id && pendingDeletionKeys.has(key) && !cloudKnownTombstones.has(key)) {
        rowsToUpsert.push(cloudSyncTombstoneRow(key, tombstoneTs(key), pending.sessionId, ctx.nowIso));
      }
    });
  }

  const localMeta = cloudSyncMetadataForPush(st, pushTs, pending.sessionId);
  const cloudMeta = cloudSyncSplitMetadata(baseline || {});
  if (!baseline || cloudSyncMetadataDiffers(localMeta, cloudMeta)) {
    rowsToUpsert.push(makeRow(CLOUD_SYNC_METADATA_ID, localMeta));
  }

  return {
    rowsToUpsert: Array.from(new Map(rowsToUpsert.map(row => [row.id, row])).values()),
    idsToDelete: []
  };
}

function rescueCandidateKeys(st, baseline, convergeUserFields) {
  const keys = [];

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const currentItems = Array.isArray(st[def.stateKey]) ? st[def.stateKey] : [];
    const previousItems = Array.isArray(baseline && baseline[def.stateKey]) ? baseline[def.stateKey] : [];
    const previousMap = new Map(previousItems.filter(item => item && item.id).map(item => [item.id, item]));

    currentItems.forEach(item => {
      if (!item || !item.id) return;
      const previous = previousMap.get(item.id);
      if (cloudSyncEntityNeedsPush(previous, item, def.stateKey, convergeUserFields)) {
        keys.push(`${def.rowPrefix}${item.id}`);
      }
    });
  });

  return keys;
}

// Push payload from a computeSyncDelta result; st supplies the final metadata.
function pushPayloadFromDelta(delta, pushTs, st, sessionId, nowIso) {
  const { rowsToUpsert, idsToDelete } = delta;
  const entityRows = rowsToUpsert.filter(row => row.id !== CLOUD_SYNC_METADATA_ID);
  const metadataDeltaRow = rowsToUpsert.find(row => row.id === CLOUD_SYNC_METADATA_ID) || null;
  const finalMetadata = metadataDeltaRow ? cloudSyncMetadataForPush(st, pushTs, sessionId) : null;
  const tombstoneRows = entityRows.filter(row => row.data && row.data._deleted);
  const finalMetadataRow = finalMetadata
    ? {
        id: CLOUD_SYNC_METADATA_ID,
        data: finalMetadata,
        last_modified: pushTs,
        is_syncing: false,
        updated_at: nowIso
      }
    : null;
  const signalRow = cloudSyncSignalRow(pushTs, sessionId, nowIso);
  return {
    rowsToUpsert,
    idsToDelete,
    entityRows,
    finalMetadata,
    tombstoneRows,
    finalMetadataRow,
    signalRow,
    rowsForPush: [
      ...entityRows,
      ...(finalMetadataRow ? [finalMetadataRow] : []),
      signalRow
    ]
  };
}

function cloudSyncBuildTransactionBatches(rows) {
  const source = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const signalRows = source.filter(row => row.id === CLOUD_SYNC_SIGNAL_ID);
  const dataRows = source.filter(row => row.id !== CLOUD_SYNC_SIGNAL_ID);
  const batches = [];
  for (let i = 0; i < dataRows.length; i += CLOUD_SYNC_TRANSACTION_BATCH_SIZE) {
    batches.push(dataRows.slice(i, i + CLOUD_SYNC_TRANSACTION_BATCH_SIZE));
  }
  if (batches.length === 0) batches.push([]);
  if (signalRows.length > 0) {
    const finalBatch = batches[batches.length - 1];
    if (finalBatch.length + signalRows.length > CLOUD_SYNC_TRANSACTION_BATCH_SIZE) {
      batches.push(signalRows.slice());
    } else {
      finalBatch.push(...signalRows);
    }
  }
  return batches.filter(batch => batch.length > 0);
}

if (typeof window !== "undefined") {
  window.mergeSyncStates = mergeSyncStates;
  window.computeSyncDelta = computeSyncDelta;
  window.cloudSyncBuildStateFromRows = cloudSyncBuildStateFromRows;
  window.trackDeletedIdsIn = trackDeletedIdsIn;
  window.rollbackTrackedDeletedIdsIn = rollbackTrackedDeletedIdsIn;
  window.cloudSyncFindEqualStampDivergence = cloudSyncFindEqualStampDivergence;
  window.cloudSyncUserFieldDiff = cloudSyncUserFieldDiff;
}

const SYNC_CORE_API = {
  CLOUD_SYNC_METADATA_ID, CLOUD_SYNC_SIGNAL_ID, CLOUD_SYNC_TRANSACTION_BATCH_SIZE, CLOUD_SYNC_ENTITY_DEFS,
  CLOUD_SYNC_MERGE_ENTITY_KEYS, CLOUD_SYNC_DELETE_DEFS, CLOUD_SYNC_TIE_KEEP_LOCAL_KEYS, cloudSyncClone,
  cloudSyncStableStringify, cloudSyncEqual, cloudSyncEntityContentKey, cloudSyncEntityContentEqual, cloudSyncEntityNeedsPush,
  cloudSyncDefaultState, cloudSyncPrefixForEntity, cloudSyncGetRowDef, cloudSyncGetEntityIdFromRowId,
  cloudSyncNormalizeDeletedCloudKey, cloudSyncClearDeletionMarkerForActiveRow, cloudSyncGetDeletedIdsByState,
  cloudSyncGetCloudKeysFromCompleteSnapshot, trackDeletedIdsIn, rollbackTrackedDeletedIdsIn, cloudSyncKeepsLocalDeletion,
  cloudSyncSplitMetadata, cloudSyncMetadataForPush, cloudSyncTombstoneRow, cloudSyncSignalRow, cloudSyncRowsWatermark,
  cloudSyncDatasetIdentityFor, cloudSyncBuildStateFromRows, cloudSyncDeduplicateState, cloudSyncNewMergeStats,
  cloudSyncMergeEntityArrays, cloudSyncMetaComparable, cloudSyncMergeMetadata, cloudSyncLockNeedsPush,
  cloudSyncLockJustArrived, cloudSyncHoldLockedChanges, cloudSyncMergeKeyed3Way,
  cloudSyncLocalItemMayOutrankTombstone, mergeSyncStates, cloudSyncSnapshotAfterPush, cloudSyncValidVoucherOrigin,
  cloudSyncHashContent, cloudSyncForeignVoucherCollisions, cloudSyncMetadataDiffers, pendingDeletionKeysForDelta,
  computeSyncDelta, rescueCandidateKeys, pushPayloadFromDelta, cloudSyncBuildTransactionBatches,
  CLOUD_SYNC_DERIVED_FIELDS, CLOUD_SYNC_DERIVED_LINE_FIELDS, CLOUD_SYNC_DERIVED_BY_VOUCHER_TYPE, CLOUD_SYNC_LOCAL_ONLY_FIELDS,
  cloudSyncIsUserOwnedField, cloudSyncLineWithoutDerived, cloudSyncUserFieldDiff, cloudSyncNormalizeAliasValue,
  cloudSyncFindEqualStampDivergence
};
if (typeof module !== "undefined" && module.exports) module.exports = SYNC_CORE_API;
