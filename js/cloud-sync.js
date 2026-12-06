// ==========================================================================
// CLOUD SYNC - the single synchronization engine used by the application.
// ==========================================================================

let supabaseClient = null;
let cloudSyncActive = false;
let isStartupPullCompleted = false;
let realtimeChannel = null;
let lastSyncState = window.lastSyncState || null;
const CLOUD_SYNC_DATASET_KEY = "rd_accounting_sync_dataset";
const CLOUD_SYNC_LEGACY_DATASET_KEY = "rd_accounting_sync_v2_dataset";
let isPulling = false;
let isPushing = false;
let pullPending = false;
let pendingPullOptions = null;
let pushPending = false;
let deferredCloudPull = false;
let deferredCloudPullReason = "";
let cloudMetadataPollTimer = null;
let cloudMetadataInitialPollTimer = null;
let activeCloudMetadataPollIntervalMs = 0;
let cloudMetadataCheckInFlight = false;
let cloudMetadataFailureCount = 0;
let cloudMetadataNextAttemptAt = 0;
let cloudFocusCheckAttached = false;
let realtimeReconnectTimer = null;
let realtimeReconnectAttempt = 0;
let realtimeChangeConfirmed = false;
let lastRealtimeFilter = "";
let lastRealtimeSelect = [];
let lastCloudMetadataPollAt = 0;
let lastCheckpointRecoveryAt = 0;
let lastLegacyOverlapPullAt = 0;
let lastPulledCloudWatermark = 0;
let pushRetryTimeout = null;
let pushRetryAttempt = 0;
let scheduledPullTimer = null;
let lastPullCompletedAt = 0;
let manualCloudSyncAction = "";
let cloudWorkspaceId = "00000000-0000-4000-8000-000000000001";
let cloudSyncVersion = 0;
let cloudUsesVersionedRpc = false;
// Set when a pull merged rows the local cache refused to take, cleared by the
// next cache write that lands. While it is set NO durable checkpoint write is
// allowed, from the pull or from a push acknowledging its own version: a
// Local Storage checkpoint that outlives the rows it stands for is what makes
// the next boot skip them (js/state.js reads it before the cached state).
let cloudSyncDurableCacheBehind = false;
let cloudSyncWriteQueue = Promise.resolve();
let cloudStartupConnectPromise = null;
let cloudStartupReconnectTimer = null;
let cloudStartupReconnectAttempt = 0;
let cloudSyncTaskSequence = 0;
const cloudSyncTasks = [];
// Deletions initiated during this renderer session must survive a pull that
// races the local save/pending-manifest write. Confirmed tombstones are removed
// from this set after the cloud transaction commits.
const cloudSyncPendingDeletionKeys = new Set();
// Rows this process removed from the baseline it restored from the SQLite cache
// (pending-manifest rows). They are local edits OR local creations; only the
// durable new-voucher ledger can tell which.
const cloudSyncBaselineExcludedRowIds = new Set();

const CLOUD_SYNC_CHECKPOINT_KEY = "rd_accounting_last_pulled_cloud_ts";
const CLOUD_SYNC_PENDING_WRITE_KEY = "rd_accounting_cloud_push_pending";
const CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY = "rd_accounting_cloud_push_pending_manifest";
// Durable ledger of vouchers created on this machine that the cloud has not
// confirmed yet: { "v_<id>": { at, sent: [contentHash, ...] } }. "sent" holds
// the content of every push attempt, so a row we committed whose ack was lost
// is recognised as ours even after a restart (new session id).
const CLOUD_SYNC_NEW_VOUCHER_LEDGER_KEY = "rd_accounting_cloud_new_voucher_ledger";
const CLOUD_SYNC_NEW_VOUCHER_LEDGER_MAX_IDS = 2000;
const CLOUD_SYNC_NEW_VOUCHER_LEDGER_MAX_SENT = 8;
const CLOUD_SYNC_TABLE = "rd_accounting_data";
const CLOUD_SYNC_METADATA_ID = "metadata";
// A tiny row used only as the workspace change notification/watermark. Entity
// writes no longer need to rewrite the multi-megabyte metadata JSON just to
// wake other stations.
const CLOUD_SYNC_SIGNAL_ID = "sync_signal";
// 1000 is the server's own ceiling for every paged RPC
// (`least(greatest(p_limit, 1), 1000)` in supabase_online_v3_migration.sql and
// v5), so asking for less only buys extra round trips. Keyset pagination is
// serial by construction, and the row budgets below are halved to keep the
// safety limits at the same row counts they guarded at 500 per page.
const CLOUD_SYNC_PAGE_SIZE = 1000;
const CLOUD_SYNC_FULL_MAX_PAGES = 100;
const CLOUD_SYNC_DELTA_MAX_PAGES = 40;
const CLOUD_SYNC_BATCH_SIZE = 300;
// Independent read chunks for rd_find_ids. The SQL caps nothing, but
// PostgREST's max-rows does, and a truncated answer here reads as "absent from
// the cloud", so this stays well under the usual 1000. The legacy branch puts
// the ids in a GET query string instead, where the URL length is the limit.
const CLOUD_SYNC_FIND_IDS_CHUNK_SIZE = 500;
const CLOUD_SYNC_FIND_IDS_LEGACY_CHUNK_SIZE = 100;
const CLOUD_SYNC_FIND_IDS_CONCURRENCY = 6;
// Write transactions are serial: each takes `for update` on the workspace row
// and the next one's expected version is the previous one's result, so round
// trips only come down by putting more rows in each. 100 was chosen in the
// v3.4.6 durability fix and bounds lock time, statement time and how much work
// a lost acknowledgement puts in doubt. Raising it needs a live stress run.
const CLOUD_SYNC_TRANSACTION_BATCH_SIZE = 100;
const CLOUD_SYNC_DELETE_BATCH_SIZE = 100;
// Poll quickly until Realtime proves that it can deliver a database event in
// this deployment. Afterwards the RPC becomes a low-frequency safety net.
const CLOUD_SYNC_FALLBACK_POLL_INTERVAL_MS = 5000;
const CLOUD_SYNC_CONFIRMED_REALTIME_POLL_INTERVAL_MS = 120000;
const CLOUD_SYNC_POLL_MIN_GAP_MS = 1500;
const CLOUD_SYNC_PULL_DEBOUNCE_MS = 1500;
const CLOUD_SYNC_PRE_PUSH_PULL_COOLDOWN_MS = 2000;
const CLOUD_SYNC_STALE_LOCK_MS = 30 * 60 * 1000;
const CLOUD_SYNC_RECOVERY_GAP_MS = 60 * 1000;
const CLOUD_SYNC_REALTIME_RECONNECT_BASE_MS = 15000;
const CLOUD_SYNC_STARTUP_RECONNECT_BASE_MS = 30000;
const CLOUD_SYNC_PUSH_RETRY_BASE_MS = 30000;
const CLOUD_SYNC_FAILURE_BACKOFF_MAX_MS = 5 * 60 * 1000;
const CLOUD_SYNC_METADATA_FAILURE_BASE_MS = 15000;
const CLOUD_SYNC_LEGACY_OVERLAP_MS = 2 * 60 * 1000;
const CLOUD_SYNC_LEGACY_OVERLAP_INTERVAL_MS = 30 * 1000;
const CLOUD_SYNC_VERSION_CONFLICT_MAX_RETRIES = 20;
const CLOUD_SYNC_VERSION_CONFLICT_BASE_DELAY_MS = 40;

const cloudSyncStartupMetrics = {
  active: false,
  connectStartedAt: 0,
  pullStartedAt: 0,
  completedAt: 0,
  connectMs: 0,
  pullMs: 0,
  mode: "",
  checkpoint: 0,
  snapshotPages: 0,
  snapshotRows: 0,
  deltaPages: 0,
  deltaRows: 0,
  ok: false,
  error: ""
};
window.cloudSyncStartupMetrics = cloudSyncStartupMetrics;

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

const cloudSyncEgressMetrics = {
  enabled: false,
  statusResponses: 0,
  statusBytes: 0,
  snapshotResponses: 0,
  snapshotRows: 0,
  snapshotBytes: 0,
  deltaResponses: 0,
  deltaRows: 0,
  deltaBytes: 0,
  realtimeEvents: 0,
  realtimeBytes: 0,
  realtimeEventsWithData: 0,
  pollChecks: 0,
  pushTransactions: 0,
  pushRows: 0,
  skippedNoopPushes: 0
};

function cloudSyncPayloadBytes(value) {
  try {
    const serialized = JSON.stringify(value === undefined ? null : value);
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(serialized).length;
    return encodeURIComponent(serialized).replace(/%[0-9A-F]{2}|./gi, "x").length;
  } catch (err) {
    return 0;
  }
}

function cloudSyncRecordIncoming(kind, payload, rowCount = 0) {
  if (!cloudSyncEgressMetrics.enabled) return;
  const bytes = cloudSyncPayloadBytes(payload);
  if (kind === "status") {
    cloudSyncEgressMetrics.statusResponses += 1;
    cloudSyncEgressMetrics.statusBytes += bytes;
  } else if (kind === "snapshot") {
    cloudSyncEgressMetrics.snapshotResponses += 1;
    cloudSyncEgressMetrics.snapshotRows += rowCount;
    cloudSyncEgressMetrics.snapshotBytes += bytes;
  } else if (kind === "delta") {
    cloudSyncEgressMetrics.deltaResponses += 1;
    cloudSyncEgressMetrics.deltaRows += rowCount;
    cloudSyncEgressMetrics.deltaBytes += bytes;
  } else if (kind === "realtime") {
    cloudSyncEgressMetrics.realtimeEvents += 1;
    cloudSyncEgressMetrics.realtimeBytes += bytes;
    if (payload && payload.new && payload.new.data !== undefined) {
      cloudSyncEgressMetrics.realtimeEventsWithData += 1;
    }
  }
}

function resetCloudSyncEgressMetrics() {
  const enabled = cloudSyncEgressMetrics.enabled;
  Object.keys(cloudSyncEgressMetrics).forEach(key => {
    if (key !== "enabled") cloudSyncEgressMetrics[key] = 0;
  });
  cloudSyncEgressMetrics.enabled = enabled;
}

function setCloudSyncEgressMetricsEnabled(enabled) {
  cloudSyncEgressMetrics.enabled = !!enabled;
}

function getCloudSyncEgressMetrics() {
  return {
    ...cloudSyncEgressMetrics,
    activePollIntervalMs: activeCloudMetadataPollIntervalMs,
    realtimeChangeConfirmed,
    realtimeFilter: lastRealtimeFilter,
    realtimeSelect: lastRealtimeSelect.slice()
  };
}

function cloudSyncLog(message) {
  console.log(`[CloudSync] ${message}`);
  if (window.electronAPI && typeof window.electronAPI.writeLog === "function") {
    window.electronAPI.writeLog(`[CloudSync] ${message}`).catch(err => console.error("CloudSync log error:", err));
  }
}

function cloudSyncErrorSummary(error) {
  if (!error) return "Unknown cloud error";
  const raw = String(error.message || error);
  const status = Number(error.status || error.statusCode) || 0;
  const htmlCode = raw.match(/error code\s*(\d{3})/i);
  const code = status || Number(htmlCode && htmlCode[1]) || 0;
  if (/<(?:!doctype|html|head|body)\b/i.test(raw)) {
    const title = raw.match(/<title>([^<]+)<\/title>/i);
    const titleText = title ? title[1].replace(/\s+/g, " ").trim() : "Cloud gateway error";
    return code ? `Cloud HTTP ${code}: ${titleText}` : titleText;
  }
  const compact = raw.replace(/\s+/g, " ").trim();
  const prefix = code && !compact.includes(String(code)) ? `Cloud HTTP ${code}: ` : "";
  return `${prefix}${compact || "Unknown cloud error"}`.slice(0, 320);
}

function cloudSyncGetBackoffDelayMs(attempt, baseMs, maxMs = CLOUD_SYNC_FAILURE_BACKOFF_MAX_MS, randomValue = Math.random()) {
  const safeAttempt = Math.max(1, Number(attempt) || 1);
  const exponential = Math.min(maxMs, Math.max(1, Number(baseMs) || 1) * (2 ** (safeAttempt - 1)));
  const jitter = Math.floor(exponential * 0.5 * Math.max(0, Math.min(1, Number(randomValue) || 0)));
  return Math.min(maxMs, exponential + jitter);
}

function updateStartupStatus(text) {
  console.log(`[StartupStatus] ${text}`);
}

function hideStartupOverlay() {
  // Startup overlay removed in current app.
}

function cloudSyncClone(value) {
  return JSON.parse(JSON.stringify(value || {}));
}

// Cede the main thread for one macrotask so the renderer can paint between
// heavy phases of a pull. Only call at safe boundaries (never between reading
// `state` for a merge and re-assigning it).
function cloudSyncYieldToUi() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// One-time cleanup: the full lastSyncState snapshot used to be persisted to
// localStorage ("rd_accounting_last_sync_cache", a multi-MB synchronous write on
// every pull/push and a major UI-freeze source). The snapshot is now kept in
// memory only; drop any stale legacy blob so nothing can restore outdated data.
try {
  localStorage.removeItem("rd_accounting_last_sync_cache");
} catch (err) {}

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

function cloudSyncEntityNeedsPush(previous, current, stateKey) {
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
  if (stateKey && cloudSyncShouldConvergeEqualStampUserFields()) {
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

function cloudSyncShouldConvergeEqualStampUserFields() {
  return !!(typeof cloudSyncSettings !== "undefined" && cloudSyncSettings &&
    cloudSyncSettings.convergeEqualStampUserFields === true);
}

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
  const local = localState || (typeof state !== "undefined" ? state : null);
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

window.cloudSyncFindEqualStampDivergence = cloudSyncFindEqualStampDivergence;
window.cloudSyncUserFieldDiff = cloudSyncUserFieldDiff;

// Every anon-callable RPC takes p_workspace_secret once the v6 migration is
// installed. Sent only when configured: pre-v6 servers reject unknown params.
function cloudSyncRpc(client, name, args) {
  const secret = String(typeof cloudSyncSettings !== "undefined" && cloudSyncSettings && cloudSyncSettings.workspaceSecret || "").trim();
  return client.rpc(name, secret ? { ...args, p_workspace_secret: secret } : args);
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

function cloudSyncGetSessionId() {
  if (typeof clientSessionId !== "undefined") return clientSessionId;
  return "client_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function cloudSyncGetUpdatedByToken() {
  const username = window.currentUser
    ? String(window.currentUser.username || window.currentUser.name || "app-user")
    : "app-user";
  return `${username}|${cloudSyncGetSessionId()}`;
}

function cloudSyncIsOwnUpdatedByToken(value) {
  return !!value && String(value) === cloudSyncGetUpdatedByToken();
}

function getStoredLastPulledCloudTs() {
  const stateTs = Number(typeof state !== "undefined" && state ? state._lastPulledCloudTs : 0);
  if (Number.isFinite(stateTs) && stateTs > 0) return stateTs;

  let stored = 0;
  try {
    const raw = localStorage.getItem(CLOUD_SYNC_CHECKPOINT_KEY);
    const parsed = raw ? Number(raw) : 0;
    stored = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch (err) {
    stored = 0;
  }

  if (stored > 0) return stored;
  return 0;
}

// options.durable === false advances only the in-process watermark and the
// state field, leaving the Local Storage copy where it was. Use it while the
// merged rows are still only in memory: js/state.js reads the Local Storage
// checkpoint in preference to the cached state's own _lastPulledCloudTs, so a
// checkpoint that outlives the rows makes every later boot skip them for good.
function persistLastPulledCloudTs(ts, options = {}) {
  const safeTs = Math.max(0, Number(ts) || 0);
  lastPulledCloudWatermark = safeTs;
  if (typeof lastSyncedCloudTs !== "undefined") {
    lastSyncedCloudTs = safeTs;
  }
  if (typeof state !== "undefined" && state) {
    state._lastPulledCloudTs = safeTs;
  }
  // safeTs === 0 only ever clears the key, which can never strand a station.
  if (options.durable === false || (cloudSyncDurableCacheBehind && safeTs > 0)) return;
  try {
    if (safeTs > 0) {
      localStorage.setItem(CLOUD_SYNC_CHECKPOINT_KEY, String(safeTs));
    } else {
      localStorage.removeItem(CLOUD_SYNC_CHECKPOINT_KEY);
    }
  } catch (err) {
    console.warn("[CloudSync] Cannot persist pull checkpoint:", err);
  }
}

function getPullCheckpointTs() {
  const stored = getStoredLastPulledCloudTs();
  if (stored > 0) {
    if (typeof lastSyncedCloudTs !== "undefined") lastSyncedCloudTs = stored;
    return stored;
  }
  return Number(typeof lastSyncedCloudTs !== "undefined" ? lastSyncedCloudTs : 0) || 0;
}

function getStartupPullCheckpointTs() {
  return getPullCheckpointTs();
}

function getLegacyStartupCheckpointTs() {
  const currentState = typeof state !== "undefined" ? state : null;
  const stateTs = Number((typeof window !== "undefined" && window.originalStateLastModified) || (currentState && currentState._lastModified) || 0);
  const hasCachedEntities = !!(currentState && (
    (Array.isArray(currentState.vouchers) && currentState.vouchers.length > 0) ||
    (Array.isArray(currentState.products) && currentState.products.length > 0) ||
    (Array.isArray(currentState.partners) && currentState.partners.length > 0)
  ));
  return hasCachedEntities && Number.isFinite(stateTs) && stateTs > 0 ? stateTs : 0;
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

function trackDeletedIds(ids, entityType = "voucher") {
  if (!ids || ids.length === 0) return null;
  if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
  if (!Array.isArray(state.deletedCloudKeys)) state.deletedCloudKeys = [];

  const prefix = cloudSyncPrefixForEntity(entityType);
  const deletedAt = Date.now();
  const rollbackToken = { deletedAt, entries: [] };
  if (!state._deletedCloudKeyTs || typeof state._deletedCloudKeyTs !== "object") {
    state._deletedCloudKeyTs = {};
  }
  ids.forEach(id => {
    if (!id) return;
    const cloudKey = `${prefix}${id}`;
    rollbackToken.entries.push({
      id,
      cloudKey,
      hadDeletedId: state.deletedIds.includes(id),
      hadCloudKey: state.deletedCloudKeys.includes(cloudKey),
      previousTs: state._deletedCloudKeyTs[cloudKey],
      pendingBefore: cloudSyncPendingDeletionKeys.has(cloudKey)
    });
    if (!state.deletedIds.includes(id)) state.deletedIds.push(id);
    if (!state.deletedCloudKeys.includes(cloudKey)) state.deletedCloudKeys.push(cloudKey);
    // Persist per-tombstone age locally so a restart cannot fall back to the
    // global watermark and wipe a recreated order that reused this ID.
    state._deletedCloudKeyTs[cloudKey] = Math.max(
      Number(state._deletedCloudKeyTs[cloudKey]) || 0,
      deletedAt
    );
    cloudSyncPendingDeletionKeys.add(cloudKey);
  });

  state._lastModified = deletedAt;
  return rollbackToken;
}

function rollbackTrackedDeletedIds(rollbackToken) {
  if (!rollbackToken || !Array.isArray(rollbackToken.entries)) return false;
  if (!Array.isArray(state.deletedIds)) state.deletedIds = [];
  if (!Array.isArray(state.deletedCloudKeys)) state.deletedCloudKeys = [];
  if (!state._deletedCloudKeyTs || typeof state._deletedCloudKeyTs !== "object") {
    state._deletedCloudKeyTs = {};
  }

  rollbackToken.entries.forEach(entry => {
    // A newer delete for the same entity owns the marker and must not be undone.
    if (Number(state._deletedCloudKeyTs[entry.cloudKey]) !== Number(rollbackToken.deletedAt)) return;
    if (!entry.hadDeletedId) state.deletedIds = state.deletedIds.filter(id => id !== entry.id);
    if (!entry.hadCloudKey) state.deletedCloudKeys = state.deletedCloudKeys.filter(key => key !== entry.cloudKey);
    if (entry.previousTs === undefined) delete state._deletedCloudKeyTs[entry.cloudKey];
    else state._deletedCloudKeyTs[entry.cloudKey] = entry.previousTs;
    if (!entry.pendingBefore) cloudSyncPendingDeletionKeys.delete(entry.cloudKey);
  });
  state._lastModified = Date.now();
  return true;
}

// Adopt `newState` as the in-memory cloud snapshot used by computeDelta.
// IMPORTANT: no deep clone and no localStorage write happens here anymore (both
// froze the UI on multi-MB states). The caller must guarantee that `newState`
// shares no item object references with the live `state` (the merge pipeline
// clones every cloud item it copies into `state`, so cloud snapshots stay
// exclusive). After a push use cloudSyncApplyPushToLastSyncState instead.
function updateLastSyncState(newState) {
  if (!newState) {
    lastSyncState = null;
    window.lastSyncState = null;
    return;
  }

  lastSyncState = newState;
  window.lastSyncState = lastSyncState;
}

function cloudSyncResetCloudBaseline() {
  updateLastSyncState(null);
}

// After a successful push the cloud mirrors the pushed rows, so lastSyncState
// must too. Instead of deep-cloning the entire state (previous behavior),
// re-apply only the rows that were actually uploaded onto the prior snapshot.
function cloudSyncApplyPushToLastSyncState(pushedEntityRows, pushTs, pushedMetadata = null) {
  lastSyncState = window.lastSyncState || lastSyncState;
  const previousSnapshot = lastSyncState || cloudSyncDefaultState();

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

  lastSyncState = next;
  window.lastSyncState = lastSyncState;
}

function cloudSyncGetRowDef(rowId) {
  return CLOUD_SYNC_DELETE_DEFS.find(def => rowId && rowId.startsWith(def.rowPrefix));
}

function cloudSyncShouldUseFullPull(checkpoint, hasCompleteBaseline, cloudWatermark = null) {
  const safeCheckpoint = Number(checkpoint) || 0;
  if (!(safeCheckpoint > 0) || !hasCompleteBaseline) return true;
  if (cloudWatermark === null || cloudWatermark === undefined || cloudWatermark === "") return false;
  const safeCloudWatermark = Number(cloudWatermark);
  return Number.isFinite(safeCloudWatermark) && safeCloudWatermark < safeCheckpoint;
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

function cloudSyncMakeTombstoneRow(rowId, pushTs) {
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
      lastModifiedBy: cloudSyncGetSessionId()
    },
    last_modified: pushTs,
    is_syncing: false,
    updated_at: new Date().toISOString()
  };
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

function cloudSyncBuildMetadataForPush(pushTs) {
  const metadata = cloudSyncSplitMetadata(state);
  metadata._lastModified = pushTs;
  metadata.lastModifiedBy = cloudSyncGetSessionId();
  return metadata;
}

function cloudSyncMakeSignalRow(pushTs) {
  return {
    id: CLOUD_SYNC_SIGNAL_ID,
    data: { lastModifiedBy: cloudSyncGetSessionId() },
    last_modified: pushTs,
    is_syncing: false,
    updated_at: new Date().toISOString()
  };
}

function isElementVisible(el) {
  if (!el) return false;
  const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
  return el.style.display === "flex" || el.style.display === "block" || (style && (style.display === "flex" || style.display === "block"));
}

function isVoucherEntryModalOpen() {
  const entryModalIds = [
    "modal-add-sales",
    "modal-add-purchase",
    "modal-add-purchase-order",
    "modal-add-purchase-return",
    "modal-add-sales-return",
    "modal-add-sales-quotation",
    "modal-add-receipt",
    "modal-general-journal",
    "modal-add-payment",
    "modal-edit-debt"
  ];
  return entryModalIds.some(id => {
    // Workspace tabs preserve inactive drafts with display:none. Only the
    // visible editor defers applying incoming state; hidden drafts must not
    // pause Realtime/polling for every other tab.
    return isElementVisible(document.getElementById(id));
  });
}

function isCloudSyncLockActive(row, reason = "") {
  if (!row || !row.is_syncing) return false;
  const updatedAtMs = row.updated_at ? Date.parse(row.updated_at) : NaN;
  if (!Number.isFinite(updatedAtMs)) return true;
  const ageMs = Date.now() - updatedAtMs;
  if (ageMs >= CLOUD_SYNC_STALE_LOCK_MS) {
    console.warn(`[CloudSync] Ignoring stale lock from ${reason}; age=${ageMs}ms`);
    return false;
  }
  return true;
}

function cloudSyncNoteLegacyLock(row, reason = "") {
  if (isCloudSyncLockActive(row, reason)) {
    cloudSyncLog(`Legacy global lock observed during ${reason || "sync"}; continuing with row-level sync.`);
  }
}

function withTimeout(promise, ms = 10000) {
  let timeoutId;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let request = promise;
  if (controller && request && typeof request.abortSignal === "function") {
    request = request.abortSignal(controller.signal);
  }
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error(`Cloud request timed out after ${ms}ms.`));
    }, ms);
  });
  return Promise.race([
    Promise.resolve(request).finally(() => clearTimeout(timeoutId)),
    timeoutPromise
  ]);
}

function cloudSyncHasPendingLocalWrite() {
  if (state && Object.prototype.hasOwnProperty.call(state, "_pendingCloudWrite")) {
    return !!(state._pendingCloudWrite && state._pendingCloudWrite.token);
  }
  try {
    return !!localStorage.getItem(CLOUD_SYNC_PENDING_WRITE_KEY);
  } catch (err) {
    return false;
  }
}

function cloudSyncGetPendingLocalWriteToken() {
  if (state && Object.prototype.hasOwnProperty.call(state, "_pendingCloudWrite")) {
    return state._pendingCloudWrite && state._pendingCloudWrite.token || "";
  }
  try {
    return localStorage.getItem(CLOUD_SYNC_PENDING_WRITE_KEY) || "";
  } catch (err) {
    return "";
  }
}

function cloudSyncGetPendingWriteManifest() {
  try {
    const raw = localStorage.getItem(CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY);
    const parsed = raw
      ? JSON.parse(raw)
      : state && state._pendingCloudWrite && state._pendingCloudWrite.manifest;
    if (!parsed || parsed.version !== 1 || !parsed.token || !Array.isArray(parsed.rowIds)) return null;
    return parsed;
  } catch (err) {
    const parsed = state && state._pendingCloudWrite && state._pendingCloudWrite.manifest;
    return parsed && parsed.version === 1 && parsed.token && Array.isArray(parsed.rowIds) ? parsed : null;
  }
}

function cloudSyncShouldKeepLocalDeletion(rowId) {
  const normalizedRowId = cloudSyncNormalizeDeletedCloudKey(rowId);
  if (cloudSyncPendingDeletionKeys.has(normalizedRowId)) return true;

  const pendingToken = cloudSyncGetPendingLocalWriteToken();
  if (!pendingToken) return false;

  const manifest = cloudSyncGetPendingWriteManifest();
  // An unknown pending write must fail safe: do not resurrect a user deletion
  // until startup reconciliation can recover or rebuild its manifest.
  if (!manifest || manifest.token !== pendingToken) return true;
  return manifest.rowIds.some(key =>
    cloudSyncNormalizeDeletedCloudKey(key) === normalizedRowId
  );
}

function cloudSyncCapturePendingWriteManifest(token) {
  try {
    lastSyncState = window.lastSyncState || lastSyncState;
    if (!lastSyncState) return null;
    const pendingDelta = computeDelta();
    cloudSyncNoteNewVoucherRows(pendingDelta.rowsToUpsert);
    const manifest = {
      version: 1,
      token,
      rowIds: pendingDelta.rowsToUpsert
        .filter(row => row && row.id && row.id !== CLOUD_SYNC_METADATA_ID && row.id !== CLOUD_SYNC_SIGNAL_ID)
        .map(row => row.id),
      metadataDirty: pendingDelta.rowsToUpsert.some(row => row && row.id === CLOUD_SYNC_METADATA_ID)
    };
    state._pendingCloudWrite = { token, manifest, createdAt: Date.now() };
    localStorage.setItem(CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY, JSON.stringify(manifest));
    return manifest;
  } catch (err) {
    console.warn("[CloudSync] Cannot persist pending-write manifest:", err);
    try {
      localStorage.removeItem(CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY);
    } catch (cleanupErr) {}
    return null;
  }
}

function markCloudWritePending() {
  const token = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  try {
    localStorage.setItem(CLOUD_SYNC_PENDING_WRITE_KEY, token);
    const manifest = cloudSyncCapturePendingWriteManifest(token);
    if (!manifest) state._pendingCloudWrite = { token, manifest: null, createdAt: Date.now() };
  } catch (err) {
    console.warn("[CloudSync] Cannot persist pending-write marker:", err);
    state._pendingCloudWrite = { token, manifest: null, createdAt: Date.now() };
  }
  return token;
}

function cloudSyncClearPendingLocalWrite(expectedToken = null) {
  let localToken = "";
  try {
    localToken = localStorage.getItem(CLOUD_SYNC_PENDING_WRITE_KEY) || "";
  } catch (err) {
    console.warn("[CloudSync] Cannot read pending-write marker from Local Storage:", err);
  }
  const stateToken = state && state._pendingCloudWrite && state._pendingCloudWrite.token || "";
  const currentToken = localToken || stateToken;
  let clearRotatedMarker = false;
  if (currentToken && currentToken !== expectedToken) {
    // Covers two cases: (1) a second autosave rotated the marker while the
    // first transaction was in flight, and (2) a token-less retry/queued push
    // (expectedToken=null) finishing while a NEW pending marker protects a
    // save that has not been pushed yet. In both cases the marker may only be
    // cleared when the committed transaction already covered every current
    // delta. Never clear it while any entity/metadata change still differs
    // from the server-confirmed baseline — otherwise a crash in that window
    // bakes the unpushed voucher into the "confirmed" baseline forever.
    lastSyncState = window.lastSyncState || lastSyncState;
    const remainingDelta = lastSyncState ? computeDelta() : null;
    if (
      !remainingDelta ||
      remainingDelta.rowsToUpsert.length > 0 ||
      remainingDelta.idsToDelete.length > 0
    ) {
      return false;
    }
    cloudSyncLog("Clearing a rotated pending marker already covered by the committed transaction.");
    clearRotatedMarker = true;
  }

  try {
    localStorage.removeItem(CLOUD_SYNC_PENDING_WRITE_KEY);
    localStorage.removeItem(CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY);
  } catch (err) {
    console.warn("[CloudSync] Cannot clear pending-write marker from Local Storage:", err);
  }
  if (
    state &&
    state._pendingCloudWrite &&
    (clearRotatedMarker || !expectedToken || state._pendingCloudWrite.token === expectedToken)
  ) {
    // Persist an explicit null. Deleting the property produces `undefined`,
    // which JSON drops from a delta payload and leaves the old token in SQLite.
    state._pendingCloudWrite = null;
    if (typeof window.persistStateLocallyWithoutCloud === "function") {
      void Promise.resolve(window.persistStateLocallyWithoutCloud()).catch(err => {
        console.warn("[CloudSync] Cannot persist cleared pending-write marker:", err);
      });
    }
  }
  return true;
}

window.markCloudWritePending = markCloudWritePending;
window.getPendingCloudWriteToken = cloudSyncGetPendingLocalWriteToken;
window.clearCloudWritePending = cloudSyncClearPendingLocalWrite;

function cloudSyncRenderTasks() {
  const list = document.getElementById("cloud-sync-task-list");
  const empty = document.getElementById("cloud-sync-task-empty");
  const summary = document.getElementById("cloud-sync-task-summary");
  if (!list) return;
  list.innerHTML = "";
  if (empty) empty.hidden = cloudSyncTasks.length > 0;
  if (summary) {
    const runningCount = cloudSyncTasks.filter(task => task.status === "running").length;
    summary.textContent = runningCount > 0
      ? `${runningCount} tác vụ đang chạy`
      : (cloudSyncTasks.length > 0 ? `${cloudSyncTasks.length} tác vụ gần nhất` : "Hoạt động nền gần nhất trên máy này");
  }
  cloudSyncTasks.slice(0, 30).forEach(task => {
    const item = document.createElement("li");
    item.className = `cloud-sync-task cloud-sync-task-${task.status}`;
    const title = document.createElement("span");
    title.textContent = task.label;
    const status = document.createElement("strong");
    status.textContent = task.status === "running" ? "Đang chạy" : (task.status === "done" ? "Hoàn tất" : "Lỗi");
    const time = document.createElement("small");
    const elapsedMs = task.finishedAt ? task.finishedAt - task.startedAt : 0;
    const elapsedLabel = elapsedMs >= 1000 ? ` · ${(elapsedMs / 1000).toFixed(1)}s` : "";
    time.textContent = `${new Date(task.startedAt).toLocaleTimeString("vi-VN")}${elapsedLabel}`;
    item.append(title, status, time);
    list.appendChild(item);
  });
}

function cloudSyncStartTask(type, label) {
  const task = { id: ++cloudSyncTaskSequence, type, label, status: "running", startedAt: Date.now() };
  cloudSyncTasks.unshift(task);
  if (cloudSyncTasks.length > 50) cloudSyncTasks.length = 50;
  cloudSyncRenderTasks();
  return task;
}

function cloudSyncFinishTask(task, ok) {
  if (!task) return;
  task.status = ok ? "done" : "error";
  task.finishedAt = Date.now();
  cloudSyncRenderTasks();
}

function cloudSyncShouldRetryRequestError(error) {
  if (!error) return false;
  const code = String(error.code || "").toUpperCase();
  const status = Number(error.status || error.statusCode) || 0;
  const message = String(error.message || error).toLowerCase();
  if (
    code === "23505" ||
    code === "PGRST202" ||
    code === "42883" ||
    message.includes("duplicate key") ||
    message.includes("unique constraint")
  ) return false;
  if (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return false;
  return status >= 500 ||
    [408, 409, 425, 429].includes(status) ||
    code === "57014" ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("canceling statement") ||
    message.includes("fetch failed") ||
    message.includes("network") ||
    message.includes("gateway") ||
    message.includes("rate limit") ||
    message.includes("temporarily unavailable");
}

async function cloudSyncReadWithRetry(createRequest, label, options = {}) {
  const attempts = Math.max(1, Number(options.attempts) || 2);
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 15000);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const result = await withTimeout(createRequest(), timeoutMs);
      if (!result || !result.error || attempt >= attempts || !cloudSyncShouldRetryRequestError(result.error)) return result;
      lastError = result.error;
      cloudSyncLog(`${label} failed (${attempt}/${attempts}): ${cloudSyncErrorSummary(lastError)}; retrying...`);
    } catch (err) {
      lastError = err;
      if (attempt >= attempts) break;
      cloudSyncLog(`${label} failed (${attempt}/${attempts}): ${cloudSyncErrorSummary(err)}; retrying...`);
    }
    const retryDelayMs = Math.min(10000, 350 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 350);
    await new Promise(resolve => setTimeout(resolve, retryDelayMs));
  }
  throw lastError;
}

async function cloudSyncFetchMetadata(options = {}) {
  if (cloudUsesVersionedRpc) {
    const { data, error } = await cloudSyncReadWithRetry(
      () => cloudSyncRpc(supabaseClient, "rd_cloud_status", {
        p_workspace_id: cloudWorkspaceId
      }),
      "cloud status read",
      { timeoutMs: 15000 }
    );
    if (error) throw error;
    cloudSyncRecordIncoming("status", data);
    const workspace = Array.isArray(data) ? data[0] : data;
    cloudSyncVersion = Math.max(cloudSyncVersion, Number(workspace && workspace.sync_version) || 0);
    return {
      id: CLOUD_SYNC_METADATA_ID,
      data: {},
      last_modified: cloudSyncVersion,
      is_syncing: false,
      updated_at: new Date().toISOString()
    };
  }
  // summaryOnly: skip the heavy `data` JSON blob when only timestamps/locks are needed (polling path).
  const columns = options.summaryOnly
    ? "id, last_modified, is_syncing, updated_at"
    : "id, data, last_modified, is_syncing, updated_at";
  const { data, error } = await cloudSyncReadWithRetry(
    () => supabaseClient
      .from(CLOUD_SYNC_TABLE)
      .select(columns)
      .eq("id", CLOUD_SYNC_METADATA_ID)
      .maybeSingle(),
    "metadata read"
  );
  if (error) throw error;
  cloudSyncRecordIncoming("status", data);
  return data || null;
}

async function cloudSyncEnsureMetadataRow(options = {}) {
  const existing = await cloudSyncFetchMetadata(options);
  if (existing) return existing;

  const now = Date.now();
  const row = {
    id: CLOUD_SYNC_METADATA_ID,
    // A brand-new cloud must inherit the already-loaded local metadata. A
    // timestamp-only row would otherwise make blank cloudSyncDefaultState fields
    // look newer and overwrite company settings/opening balances on first pull.
    data: cloudSyncBuildMetadataForPush(now),
    last_modified: now,
    is_syncing: false,
    updated_at: new Date().toISOString()
  };
  // Insert-only avoids a check-then-upsert race where two clients starting at
  // once could overwrite the metadata row that the other client just created.
  const { error } = await supabaseClient.from(CLOUD_SYNC_TABLE).insert(row);
  if (error) {
    if (isCloudDuplicateKeyError(error)) {
      const racedExisting = await cloudSyncFetchMetadata(options);
      if (racedExisting) return racedExisting;
    }
    throw error;
  }
  return row;
}

async function cloudSyncFetchLatestRowSummary() {
  if (cloudUsesVersionedRpc) return { id: CLOUD_SYNC_METADATA_ID, last_modified: cloudSyncVersion };
  const { data, error } = await cloudSyncReadWithRetry(
    () => supabaseClient
      .from(CLOUD_SYNC_TABLE)
      .select("id, last_modified")
      .order("last_modified", { ascending: false })
      .limit(1),
    "watermark read"
  );
  if (error) throw error;
  return (data && data[0]) || null;
}

function cloudSyncWatermarkFromRows(rows, metadataRow = null) {
  if (cloudUsesVersionedRpc) {
    return (rows || []).reduce((max, row) => Math.max(max, Number(row && row.sync_version) || 0), cloudSyncVersion);
  }
  let watermark = Number(metadataRow && metadataRow.last_modified) || 0;
  (rows || []).forEach(row => {
    watermark = Math.max(watermark, Number(row && row.last_modified) || 0);
  });
  return watermark;
}

async function cloudSyncGetCloudWatermark(metadataRow = null) {
  if (cloudUsesVersionedRpc) return cloudSyncVersion;
  const latest = await cloudSyncFetchLatestRowSummary();
  return Math.max(
    Number(metadataRow && metadataRow.last_modified) || 0,
    Number(latest && latest.last_modified) || 0
  );
}

function cloudSyncGetDatasetIdentity() {
  let projectUrl = "";
  try {
    projectUrl = new URL(String(cloudSyncSettings && cloudSyncSettings.supabaseUrl || "")).origin.toLowerCase();
  } catch (err) {
    projectUrl = String(cloudSyncSettings && cloudSyncSettings.supabaseUrl || "").trim().toLowerCase();
  }
  return `${projectUrl}|${cloudWorkspaceId || "legacy"}`;
}

function cloudSyncGetStoredDatasetIdentity() {
  const stateIdentity = String(typeof state !== "undefined" && state && state._cloudDatasetIdentity || "");
  if (stateIdentity) return stateIdentity;
  try {
    return localStorage.getItem(CLOUD_SYNC_DATASET_KEY)
      || localStorage.getItem(CLOUD_SYNC_LEGACY_DATASET_KEY)
      || "";
  } catch (err) {
    return "";
  }
}

function cloudSyncPersistDatasetIdentity() {
  const identity = cloudSyncGetDatasetIdentity();
  if (typeof state !== "undefined" && state) state._cloudDatasetIdentity = identity;
  try {
    localStorage.setItem(CLOUD_SYNC_DATASET_KEY, identity);
    localStorage.removeItem(CLOUD_SYNC_LEGACY_DATASET_KEY);
  } catch (err) {
    console.warn("[CloudSync] Cannot persist cloud dataset identity:", err);
  }
}

// In online-first mode SQLite only contains server-confirmed state. Reusing that
// cache as the comparison baseline makes a normal restart an incremental pull,
// without writing a second multi-megabyte snapshot to localStorage.
function cloudSyncRestoreBaselineFromConfirmedCache() {
  const checkpoint = getPullCheckpointTs();
  if (!(checkpoint > 0) || !state) {
    cloudSyncLog(`Confirmed cache rejected: checkpoint=${checkpoint}, state=${state ? "loaded" : "missing"}.`);
    return false;
  }
  const storedDatasetIdentity = cloudSyncGetStoredDatasetIdentity();
  const currentDatasetIdentity = cloudSyncGetDatasetIdentity();
  if (storedDatasetIdentity !== currentDatasetIdentity) {
    cloudSyncLog(`Confirmed cache rejected: dataset identity mismatch (${storedDatasetIdentity || "missing"} != ${currentDatasetIdentity}).`);
    return false;
  }

  const baseline = cloudSyncClone(state);
  const pendingToken = cloudSyncGetPendingLocalWriteToken();
  if (pendingToken) {
    const manifest = cloudSyncGetPendingWriteManifest();
    if (
      !manifest ||
      manifest.token !== pendingToken ||
      manifest.metadataDirty ||
      manifest.rowIds.length === 0
    ) {
      cloudSyncLog(
        `Confirmed cache rejected: pending manifest unsafe ` +
        `(present=${!!manifest}, tokenMatch=${!!manifest && manifest.token === pendingToken}, ` +
        `metadataDirty=${!!manifest && !!manifest.metadataDirty}, rows=${manifest && manifest.rowIds.length || 0}).`
      );
      return false;
    }

    // SQLite already contains these local edits. Remove only their rows from
    // the synthetic cloud baseline so an incremental startup still uploads
    // them instead of treating them as server-confirmed.
    manifest.rowIds.forEach(rowId => {
      const def = cloudSyncGetRowDef(rowId);
      if (!def) return;
      cloudSyncBaselineExcludedRowIds.add(cloudSyncNormalizeDeletedCloudKey(rowId));
      const entityId = cloudSyncGetEntityIdFromRowId(rowId, def);
      baseline[def.stateKey] = (baseline[def.stateKey] || [])
        .filter(item => !item || String(item.id) !== String(entityId));
      baseline.deletedCloudKeys = (baseline.deletedCloudKeys || [])
        .filter(key => cloudSyncNormalizeDeletedCloudKey(key) !== cloudSyncNormalizeDeletedCloudKey(rowId));
      if (def.stateKey === "vouchers") {
        baseline.deletedIds = (baseline.deletedIds || [])
          .filter(id => String(id) !== String(entityId));
      }
    });
    cloudSyncLog(`Restored pending-aware baseline from SQLite (${manifest.rowIds.length} local row(s), checkpoint=${checkpoint}).`);
  } else {
    cloudSyncLog(`Restored confirmed cloud baseline from SQLite cache (checkpoint=${checkpoint}).`);
  }
  baseline._cloudWatermark = checkpoint;
  baseline._lastPulledCloudTs = checkpoint;
  updateLastSyncState(baseline);
  return true;
}

function cloudSyncSetWriteReady(detail) {
  if (!window.cloudWriteGate) return;
  if (window.localPersistenceHealthy === false) {
    window.cloudWriteGate.setStatus("error", "SQLite chưa sẵn sàng; không thể ghi dữ liệu an toàn.");
  } else {
    window.cloudWriteGate.setStatus("ready", detail || "Cloud đã sẵn sàng.");
  }
}

async function cloudSyncAuthenticateAndBootstrap() {
  const { data, error } = await cloudSyncReadWithRetry(
    () => cloudSyncRpc(supabaseClient, "rd_cloud_status", {
      p_workspace_id: cloudWorkspaceId
    }),
    "cloud bootstrap",
    // Use one bounded probe per startup cycle. Longer recovery is handled by
    // the jittered outer reconnect loop so several stations cannot hammer an
    // already saturated database with overlapping immediate attempts.
    { attempts: 1, timeoutMs: 12000 }
  );
  if (error) {
    const code = String(error.code || "");
    const message = String(error.message || "").toLowerCase();
    const missingRpc = code === "PGRST202" || code === "42883" ||
      message.includes("rd_cloud_status") && (message.includes("not found") || message.includes("does not exist"));
    if (missingRpc && String(cloudSyncSettings && cloudSyncSettings.workspaceSecret || "").trim()) {
      // Có Mã bảo mật mà RPC không nhận chữ ký có p_workspace_secret: máy chủ chưa chạy v6 — không lùi về đọc bảng trực tiếp.
      throw new Error("Máy chủ chưa chạy bản cập nhật bảo mật v6 (supabase_online_v6_security_migration.sql) — xóa Mã bảo mật hoặc cập nhật máy chủ");
    }
    if (missingRpc) {
      cloudUsesVersionedRpc = false;
      cloudSyncVersion = 0;
      cloudSyncLog("Cloud chưa có RPC transaction; tiếp tục bằng schema tương thích hiện tại.");
      return;
    }
    throw error;
  }
  const workspace = Array.isArray(data) ? data[0] : data;
  if (!workspace || !workspace.workspace_id) throw new Error("Cloud không trả về workspace hợp lệ.");
  cloudSyncVersion = Number(workspace.sync_version) || 0;
  cloudUsesVersionedRpc = true;
}

async function cloudSyncFetchAllRows() {
  const rows = [];
  let lastSeenId = "";
  let reachedEnd = false;

  for (let page = 0; page < CLOUD_SYNC_FULL_MAX_PAGES; page++) {
    if (typeof updateCloudSyncBadge === "function") {
      updateCloudSyncBadge(false, `Mây: Đang tải dữ liệu (${page + 1})...`, "#f59e0b");
    }
    updateStartupStatus(`Dang tai cloud snapshot: trang ${page + 1}...`);

    let createRequest;
    if (cloudUsesVersionedRpc) {
      createRequest = () => cloudSyncRpc(supabaseClient, "rd_sync_snapshot", {
        p_workspace_id: cloudWorkspaceId,
        p_after_id: lastSeenId || null,
        p_limit: CLOUD_SYNC_PAGE_SIZE
      });
    } else {
      createRequest = () => {
        let query = supabaseClient
          .from(CLOUD_SYNC_TABLE)
          .select("id, data, last_modified")
          .not("id", "like", "lock_%")
          .order("id")
          .limit(CLOUD_SYNC_PAGE_SIZE);
        if (lastSeenId) query = query.gt("id", lastSeenId);
        return query;
      };
    }
    const { data, error } = await cloudSyncReadWithRetry(
      createRequest,
      `snapshot page ${page + 1} read`,
      { attempts: 10, timeoutMs: 20000 }
    );
    if (error) throw error;
    if (cloudSyncStartupMetrics.active) {
      cloudSyncStartupMetrics.snapshotPages += 1;
      cloudSyncStartupMetrics.snapshotRows += Array.isArray(data) ? data.length : 0;
    }
    cloudSyncRecordIncoming("snapshot", data || [], Array.isArray(data) ? data.length : 0);
    // Only an EMPTY page ends a keyset walk. A short one does not mean the end:
    // PostgREST's max-rows setting sits in front of the function and can return
    // fewer rows than p_limit asked for, and reading that as "done" would make
    // a new machine accept a truncated snapshot as the whole dataset.
    if (!data || data.length === 0) { reachedEnd = true; break; }

    rows.push(...data);
    lastSeenId = data[data.length - 1].id;
  }

  if (!reachedEnd) {
    throw new Error("Cloud full pull reached safety limit; refusing partial startup data.");
  }

  return rows;
}

function cloudSyncQuotePostgrestLogicValue(value) {
  // `.or()` accepts raw PostgREST logic-tree syntax. Values therefore need
  // grammar-level quoting; URI encoding is applied later by URLSearchParams.
  const escaped = String(value == null ? "" : value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  return `"${escaped}"`;
}

async function cloudSyncFetchRowsSince(sinceTs) {
  const rows = [];
  let lastSeenId = "";
  let lastSeenVersion = Number(sinceTs) || 0;
  let reachedEnd = false;

  for (let page = 0; page < CLOUD_SYNC_DELTA_MAX_PAGES; page++) {
    if (typeof updateCloudSyncBadge === "function") {
      updateCloudSyncBadge(false, `Mây: Quét thay đổi (${page + 1})...`, "#f59e0b");
    }

    let request;
    let createLegacyRequest = null;
    if (cloudUsesVersionedRpc) {
      request = cloudSyncRpc(supabaseClient, "rd_sync_delta", {
        p_workspace_id: cloudWorkspaceId,
        p_after_version: lastSeenVersion,
        p_after_id: lastSeenId || null,
        p_limit: CLOUD_SYNC_PAGE_SIZE
      });
    } else {
      createLegacyRequest = () => {
        let query = supabaseClient
          .from(CLOUD_SYNC_TABLE)
          .select("id, data, last_modified")
          .not("id", "like", "lock_%")
          .order("last_modified", { ascending: true })
          .order("id", { ascending: true })
          .limit(CLOUD_SYNC_PAGE_SIZE);
        if (lastSeenId) {
          // Keyset pagination by (last_modified, id). Filtering by id alone can
          // skip rows and forces Postgres to sort every changed row on large data.
          const safeCursorId = cloudSyncQuotePostgrestLogicValue(lastSeenId);
          query = query.or(`last_modified.gt.${lastSeenVersion},and(last_modified.eq.${lastSeenVersion},id.gt.${safeCursorId})`);
        } else {
          query = query.gt("last_modified", lastSeenVersion);
        }
        return query;
      };
    }
    const { data, error } = cloudUsesVersionedRpc
      ? await withTimeout(request, 15000)
      : await cloudSyncReadWithRetry(createLegacyRequest, "delta page read", { timeoutMs: 20000 });
    if (error) throw error;
    if (cloudSyncStartupMetrics.active) {
      cloudSyncStartupMetrics.deltaPages += 1;
      cloudSyncStartupMetrics.deltaRows += Array.isArray(data) ? data.length : 0;
    }
    cloudSyncRecordIncoming("delta", data || [], Array.isArray(data) ? data.length : 0);
    // As in the snapshot walk: only an empty page proves the end.
    if (!data || data.length === 0) { reachedEnd = true; break; }

    rows.push(...data);
    const lastRow = data[data.length - 1];
    lastSeenId = lastRow.id;
    lastSeenVersion = Number(cloudUsesVersionedRpc ? lastRow.sync_version : lastRow.last_modified) || lastSeenVersion;
  }

  if (!reachedEnd) {
    const limitError = new Error("Cloud incremental pull reached safety limit; retry full sync.");
    limitError.code = "CLOUD_DELTA_LIMIT";
    throw limitError;
  }

  return rows;
}

function cloudSyncStateFromRows(rows, options = {}) {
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
    cloudUsesVersionedRpc ? metadataRow.sync_version : metadataRow.last_modified
  )) || 0;
  activeEntityRows.forEach(({ row, entityId }) => {
    const rowVersion = Number(cloudUsesVersionedRpc ? row.sync_version : row.last_modified) || 0;
    if (rowVersion >= metadataVersion) {
      cloudSyncClearDeletionMarkerForActiveRow(cloudState, row.id, entityId);
    }
  });

  const watermark = options.watermark || cloudSyncWatermarkFromRows(rows, metadataRow);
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

// The big three are timestamp-stamped by computeDelta on every push, so an
// equal _updatedAt means "same version": keep the local object (no clone, no
// change flagged). cashEntries/escrowItems ride inside the metadata row without
// per-item stamping, so ties there fall back to a content compare with the old
// cloud-wins semantics (they are small arrays).
const CLOUD_SYNC_TIE_KEEP_LOCAL_KEYS = new Set(["vouchers", "products", "partners"]);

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

function cloudSyncMergeMetadata(localState, cloudState, baselineState = null) {
  const localMeta = cloudSyncSplitMetadata(localState || {});
  const cloudMeta = cloudSyncSplitMetadata(cloudState || {});
  const localTs = Number(localState._lastModified) || Number((typeof window !== "undefined" && window.originalStateLastModified) || localMeta._lastModified) || 0;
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
function cloudSyncLocalItemMayOutrankTombstone(def, rowId, entityId, localItem, baselineState) {
  if (baselineState) {
    const baselineItem = (Array.isArray(baselineState[def.stateKey]) ? baselineState[def.stateKey] : [])
      .find(item => item && String(item.id) === String(entityId));
    if (!baselineItem) return true;
    return !cloudSyncEntityContentEqual(baselineItem, localItem);
  }
  if (localItem._sessionId && localItem._sessionId === cloudSyncGetSessionId()) return true;
  const pendingToken = cloudSyncGetPendingLocalWriteToken();
  if (!pendingToken) return false;
  const manifest = cloudSyncGetPendingWriteManifest();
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
//   keepReferencedProducts - (default true) a cloud product tombstone does not
//                   drop the local product while a live voucher line still
//                   uses it. False only when merging two cloud snapshots: the
//                   snapshot must mirror the cloud so the kept product is
//                   pushed back.
function cloudSyncMergeStatesCore(localState, cloudState, options = {}) {
  const stats = options.collectStats ? cloudSyncNewMergeStats() : null;
  const keepReferencedProducts = options.keepReferencedProducts !== false;
  const keptReferencedProducts = [];
  const baselineState = options.baselineState !== undefined
    ? options.baselineState
    : (typeof lastSyncState !== "undefined" && lastSyncState ? lastSyncState : null);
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
      if (cloudItem && !cloudSyncShouldKeepLocalDeletion(rowId)) return;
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
        cloudSyncLocalItemMayOutrankTombstone(def, rowId, id, localItem, baselineState)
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
  if (keptReferencedProducts.length > 0) {
    cloudSyncLog(`mergeStates: kept ${keptReferencedProducts.length} product(s) still used by live voucher lines against cloud tombstones, sample=${JSON.stringify(keptReferencedProducts.slice(0, 5))}`);
  }

  const deletedIds = Array.from(new Set(CLOUD_SYNC_DELETE_DEFS.flatMap(def => Array.from(deletedByState[def.stateKey]))));
  if (deletedIds.length > 0) {
    cloudSyncLog(`mergeStates: localTs=${localTs}, cloudTs=${cloudTs}, deletedIds size=${deletedIds.length}, sample=${JSON.stringify(deletedIds.slice(0, 5))}`);
  }

  const entityArrays = {};
  CLOUD_SYNC_MERGE_ENTITY_KEYS.forEach(key => {
    entityArrays[key] = cloudSyncMergeEntityArrays(key, localState[key], cloudState[key], deletedByState[key] || new Set(), mergeOptions);
  });

  const mergedMeta = cloudSyncMergeMetadata(localState, cloudState, baselineState);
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

function mergeStates(localState, cloudState) {
  if (!localState) return cloudSyncClone(cloudState);
  if (!cloudState) return cloudSyncClone(localState);
  return cloudSyncMergeStatesCore(localState, cloudState, { cloneWinners: true, cloneMetadata: true }).state;
}

// Builds the next cloud snapshot (future lastSyncState) from the previous one
// plus the freshly fetched partial rows. No cloning: the previous snapshot is
// replaced wholesale and never aliases the live state, and partial rows are
// exclusively owned by this pull.
function cloudSyncMergeCloudSnapshot(baseCloudState, partialCloudState) {
  if (!baseCloudState) return partialCloudState ? partialCloudState : cloudSyncDefaultState();
  if (!partialCloudState) return baseCloudState;
  return cloudSyncMergeStatesCore(baseCloudState, partialCloudState, {
    cloneWinners: false,
    cloneMetadata: false,
    keepReferencedProducts: false
  }).state;
}

async function persistStateCacheAfterCloudPull(cacheState = state) {
  try {
    const json = JSON.stringify(cacheState);
    if (window.electronAPI && typeof window.electronAPI.writeStateFile === "function") {
      const result = await window.electronAPI.writeStateFile(json);
      if (result && result.ok && typeof initializeLastSavedState === "function") {
        initializeLastSavedState(cacheState);
      } else if (result && !result.ok) {
        console.error("[CloudSync] Cannot write state file:", result.error);
      }
      return !!(result && result.ok);
    } else {
      localStorage.setItem("rd_accounting_online_cache", json);
      if (typeof initializeLastSavedState === "function") initializeLastSavedState(cacheState);
    }
    return true;
  } catch (err) {
    console.error("[CloudSync] Cannot persist local cache:", err);
    return false;
  }
}

// Persist only what the cloud pull actually changed, via the efficient SQLite delta path.
// Diffs against lastSavedState (the SQLite snapshot from js/state.js) so unsaved local edits
// pending in the debounced save queue are not accidentally marked as persisted.
// Returns true when handled (delta written or nothing changed); false => caller must full-persist.
// changedIdsByEntity (optional): Sets of ids the pull actually touched, per state
// key. When provided, the expensive per-item JSON compare is limited to those
// ids; items with pending unsaved local edits stay dirty and are persisted by
// the debounced executeSaveState path as before.
async function cloudSyncPersistPullDeltaToCache(mergedState, changedIdsByEntity = null) {
  if (!window.electronAPI || typeof window.electronAPI.writeStateDelta !== "function") return false;
  if (typeof lastSavedState === "undefined" || !lastSavedState) return false;

  try {
    const delta = {
      metadata: {},
      vouchers: { upsert: [], deleteIds: [] },
      products: { upsert: [], deleteIds: [] },
      partners: { upsert: [], deleteIds: [] }
    };
    let hasChanges = false;

    CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
      const snapshotMap = lastSavedState[def.stateKey];
      if (!(snapshotMap instanceof Map)) throw new Error(`lastSavedState.${def.stateKey} is not a Map`);
      const changedIds = changedIdsByEntity ? changedIdsByEntity[def.stateKey] : null;
      const currentIds = new Set();
      (mergedState[def.stateKey] || []).forEach(item => {
        if (!item || !item.id) return;
        currentIds.add(item.id);
        if (changedIds && !changedIds.has(item.id)) return;
        const prev = snapshotMap.get(item.id);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(item)) {
          delta[def.stateKey].upsert.push(item);
          hasChanges = true;
        }
      });
      for (const id of snapshotMap.keys()) {
        if (!currentIds.has(id)) {
          delta[def.stateKey].deleteIds.push(id);
          hasChanges = true;
        }
      }
    });

    // Shared key list (js/core/state-diff.js), plus _lastModified which the
    // full save path also persists.
    [...STATE_METADATA_KEYS, '_lastModified'].forEach(key => {
      const currentValStr = JSON.stringify(mergedState[key] !== undefined ? mergedState[key] : null);
      const prevValStr = JSON.stringify(lastSavedState[key] !== undefined ? lastSavedState[key] : null);
      if (currentValStr !== prevValStr) {
        delta.metadata[key] = currentValStr;
        hasChanges = true;
      }
    });

    if (!hasChanges) {
      cloudSyncLog("Pull delta persist: khong co thay doi cuc bo, bo qua ghi SQLite.");
      return true;
    }

    const result = await window.electronAPI.writeStateDelta(delta);
    if (!result || !result.ok) {
      console.error("[CloudSync] Pull delta write failed:", result && result.error);
      return false;
    }

    // Apply the delta to the SQLite snapshot, mirroring executeSaveState's bookkeeping.
    Object.keys(delta.metadata).forEach(key => {
      lastSavedState[key] = JSON.parse(delta.metadata[key]);
    });
    CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
      delta[def.stateKey].upsert.forEach(item => {
        lastSavedState[def.stateKey].set(item.id, JSON.parse(JSON.stringify(item)));
      });
      delta[def.stateKey].deleteIds.forEach(id => {
        lastSavedState[def.stateKey].delete(id);
      });
    });

    cloudSyncLog(`Pull delta persist: vouchers +${delta.vouchers.upsert.length}/-${delta.vouchers.deleteIds.length}, products +${delta.products.upsert.length}/-${delta.products.deleteIds.length}, partners +${delta.partners.upsert.length}/-${delta.partners.deleteIds.length}, metadata ${Object.keys(delta.metadata).length} keys.`);
    return true;
  } catch (err) {
    console.error("[CloudSync] Pull delta persist error, falling back to full persist:", err);
    return false;
  }
}

function cloudSyncRefreshUiAfterPull() {
  const run = () => {
    if (typeof recalculateAccounting === "function") recalculateAccounting(false);
    if (typeof filterDebts === "function") filterDebts();
    if (typeof filterPartners === "function") filterPartners();
    if (typeof filterCash === "function") filterCash();
    if (typeof initExcelIntegration === "function") initExcelIntegration();
    if (typeof refreshOpenPartnerLedgerModal === "function") refreshOpenPartnerLedgerModal();
    if (typeof refreshUI === "function") refreshUI();
  };

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 1500 });
  } else {
    setTimeout(run, 0);
  }
}

// Mutates mergedState in place (its entity arrays are freshly built by the
// merge, so no defensive clone is needed) and returns how many items were
// pruned so the caller can factor it into the "anything changed" decision.
function cloudSyncPruneStaleLocalOnlyItems(mergedState, localBeforePull, cloudSnapshot, checkpointTs) {
  // Disabled time-based pruning: local-only vouchers that have not reached cloud yet
  // were being dropped during concurrent pulls on other machines. Unpushed items are
  // handled by cloudSyncRescueLocalOnlyItems instead.
  void mergedState;
  void localBeforePull;
  void cloudSnapshot;
  void checkpointTs;
  return 0;
}

// ---- Voucher number collisions -------------------------------------------
// A voucher number reservation only protects for 15 min (client) / 30 min
// (server lock purge). A local voucher whose push is delayed longer can share
// its number with a voucher another station issued meanwhile. The merge would
// then keep only one of the two, so such a local voucher is renumbered first.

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

function cloudSyncMintVoucherOrigin(voucherId) {
  return `${voucherId}|${cloudSyncGetSessionId()}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`;
}

// Runs for every voucher row computeDelta is about to push (also when a
// cloud-bound save captures its pending manifest, before SQLite persistence),
// so every creation and edit path is covered without touching the modules.
function cloudSyncEnsureVoucherOrigin(item, previous) {
  if (!item || !item.id) return;
  const confirmedOrigin = cloudSyncValidVoucherOrigin(previous);
  if (confirmedOrigin) {
    // The confirmed cloud copy fixes the identity of this id.
    if (item._originId !== confirmedOrigin) item._originId = confirmedOrigin;
    return;
  }
  if (cloudSyncValidVoucherOrigin(item)) return;
  // Restored-baseline rows (pending at restart) are absent from the baseline:
  // carry the identity from the last SQLite-persisted copy when the module
  // rebuilt the object without it.
  const savedVouchers = typeof lastSavedState !== "undefined" && lastSavedState ? lastSavedState.vouchers : null;
  const saved = savedVouchers instanceof Map ? savedVouchers.get(item.id) : null;
  const savedOrigin = cloudSyncValidVoucherOrigin(saved);
  if (savedOrigin) {
    item._originId = savedOrigin;
    return;
  }
  if (previous) {
    // Legacy confirmed voucher without an origin: never invent one for an
    // existing document (other stations could not match it).
    if (item._originId !== undefined) delete item._originId;
    return;
  }
  item._originId = cloudSyncMintVoucherOrigin(item.id);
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

function cloudSyncReadNewVoucherLedger() {
  try {
    const raw = localStorage.getItem(CLOUD_SYNC_NEW_VOUCHER_LEDGER_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return {};
  }
}

function cloudSyncWriteNewVoucherLedger(ledger) {
  try {
    let keys = Object.keys(ledger || {});
    if (keys.length > CLOUD_SYNC_NEW_VOUCHER_LEDGER_MAX_IDS) {
      keys.sort((a, b) => (Number(ledger[a] && ledger[a].at) || 0) - (Number(ledger[b] && ledger[b].at) || 0));
      keys.slice(0, keys.length - CLOUD_SYNC_NEW_VOUCHER_LEDGER_MAX_IDS).forEach(key => delete ledger[key]);
      keys = Object.keys(ledger);
    }
    if (keys.length === 0) localStorage.removeItem(CLOUD_SYNC_NEW_VOUCHER_LEDGER_KEY);
    else localStorage.setItem(CLOUD_SYNC_NEW_VOUCHER_LEDGER_KEY, JSON.stringify(ledger));
  } catch (err) {
    console.warn("[CloudSync] Cannot persist new-voucher ledger:", err);
  }
}

function cloudSyncBaselineVoucherIds() {
  lastSyncState = window.lastSyncState || lastSyncState;
  if (!lastSyncState) return null;
  return new Set((Array.isArray(lastSyncState.vouchers) ? lastSyncState.vouchers : [])
    .filter(item => item && item.id)
    .map(item => String(item.id)));
}

// Records voucher rows that are new on this machine (absent from a real
// confirmed baseline). options.sent also records the content being uploaded.
function cloudSyncNoteNewVoucherRows(rows, options = {}) {
  const voucherRows = (rows || []).filter(row =>
    row && typeof row.id === "string" && row.id.startsWith("v_") && row.data && !row.data._deleted && row.data.id
  );
  if (voucherRows.length === 0) return;
  const baselineIds = cloudSyncBaselineVoucherIds();
  const ledger = cloudSyncReadNewVoucherLedger();
  let dirty = false;
  voucherRows.forEach(row => {
    let entry = ledger[row.id];
    if (!entry || typeof entry !== "object") {
      if (!baselineIds || baselineIds.has(String(row.data.id)) || cloudSyncBaselineExcludedRowIds.has(row.id)) return;
      entry = { at: Date.now(), sent: [] };
      ledger[row.id] = entry;
      dirty = true;
    }
    if (!Array.isArray(entry.sent)) entry.sent = [];
    if (options.sent) {
      const hash = cloudSyncHashContent(cloudSyncEntityContentKey(row.data));
      if (!entry.sent.includes(hash)) {
        entry.sent.push(hash);
        if (entry.sent.length > CLOUD_SYNC_NEW_VOUCHER_LEDGER_MAX_SENT) entry.sent.shift();
        dirty = true;
      }
    }
  });
  if (dirty) cloudSyncWriteNewVoucherLedger(ledger);
}

// Entries are dropped once the voucher is in the confirmed baseline (pushed or
// our own row pulled back) or no longer exists locally.
function cloudSyncPruneNewVoucherLedger(protectedRowIds = []) {
  const ledger = cloudSyncReadNewVoucherLedger();
  const keep = new Set(protectedRowIds);
  const keys = Object.keys(ledger).filter(key => !keep.has(key));
  if (keys.length === 0) return;
  const baselineIds = cloudSyncBaselineVoucherIds();
  if (!baselineIds) return;
  const localIds = new Set((Array.isArray(state && state.vouchers) ? state.vouchers : [])
    .filter(item => item && item.id)
    .map(item => String(item.id)));
  let dirty = false;
  keys.forEach(key => {
    const entityId = key.slice(2);
    if (baselineIds.has(entityId) || !localIds.has(entityId)) {
      delete ledger[key];
      dirty = true;
    }
  });
  if (dirty) cloudSyncWriteNewVoucherLedger(ledger);
}

// A local voucher collides with a foreign cloud voucher when it is ours and
// unconfirmed (absent from the baseline, and either created against this
// process's real baseline or listed in the durable ledger) while the cloud
// holds a live voucher with the same id whose content differs and which was
// not written by us: not one of our recorded push attempts, not our
// updated_by token, not stamped with the local copy's/our session id.
function cloudSyncFindForeignVoucherCollisions(cloudSnapshot, rows) {
  const cloudVouchers = Array.isArray(cloudSnapshot && cloudSnapshot.vouchers) ? cloudSnapshot.vouchers : [];
  if (cloudVouchers.length === 0 || !Array.isArray(state && state.vouchers)) return [];
  const baselineIds = cloudSyncBaselineVoucherIds();
  const ledger = cloudSyncReadNewVoucherLedger();
  // Cheap pass first: only unconfirmed local vouchers can collide.
  const candidates = state.vouchers.filter(local => {
    if (!local || !local.id) return false;
    const entityId = String(local.id);
    if (baselineIds && baselineIds.has(entityId)) return false;
    const rowId = `v_${entityId}`;
    return !!ledger[rowId] || (!!baselineIds && !cloudSyncBaselineExcludedRowIds.has(rowId));
  });
  if (candidates.length === 0) return [];
  const cloudById = new Map(cloudVouchers.filter(item => item && item.id).map(item => [String(item.id), item]));
  const rowById = new Map((rows || []).filter(row => row && row.id).map(row => [row.id, row]));
  const sessionId = cloudSyncGetSessionId();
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
    if (row && cloudSyncIsOwnUpdatedByToken(row.updated_by)) return;
    if (cloudItem._sessionId && (cloudItem._sessionId === sessionId || cloudItem._sessionId === local._sessionId)) return;
    collisions.push({ oldId: entityId });
  });
  return collisions;
}

function cloudSyncSplitVoucherSequenceId(voucherId) {
  const match = String(voucherId || "").match(/^(.*?)(\d+)$/);
  if (match && match[1]) {
    const digits = match[2];
    return { prefix: match[1], padLength: digits.length > 1 && digits.charAt(0) === "0" ? digits.length : 0 };
  }
  return { prefix: `${voucherId}-`, padLength: 0 };
}

// Voucher edit forms whose editing id must follow a renumber. Item-table forms
// come from the dynamic form-table registry; other forms (cash) register here.
const cloudSyncVoucherEditForms = [];
// Identity of the voucher each edit form opened: { [key]: { id, originId } }.
const cloudSyncVoucherEditOrigins = Object.create(null);

function registerVoucherEditForm(form) {
  if (form && form.key && typeof form.getEditingId === "function" && typeof form.setEditingId === "function") {
    cloudSyncVoucherEditForms.push(form);
  }
}

function cloudSyncListVoucherEditForms() {
  const forms = cloudSyncVoucherEditForms.slice();
  const configs = typeof getDynamicFormTableConfigs === "function" ? getDynamicFormTableConfigs() : [];
  (configs || []).forEach(config => {
    if (!config || typeof config.getEditingId !== "function" || typeof config.setEditingId !== "function") return;
    forms.push({
      key: config.key,
      formId: config.formId,
      idInputId: config.fieldIds && config.fieldIds.id,
      getEditingId: config.getEditingId,
      setEditingId: config.setEditingId
    });
  });
  return forms;
}

function cloudSyncFindVoucherEditForm(key) {
  return cloudSyncListVoucherEditForms().find(form => form.key === key) || null;
}

function cloudSyncSetVoucherEditInput(form, fromId, toId) {
  if (!form.idInputId || typeof document === "undefined" || !document || typeof document.getElementById !== "function") return;
  const input = document.getElementById(form.idInputId);
  if (input && "value" in input && String(input.value).trim() === String(fromId)) input.value = toId || "";
}

// Called when an edit form opens a voucher: remembers which document it edits.
function noteVoucherEditOpened(key, voucher) {
  if (!key) return;
  if (!voucher || !voucher.id) {
    delete cloudSyncVoucherEditOrigins[key];
    return;
  }
  cloudSyncVoucherEditOrigins[key] = { id: String(voucher.id), originId: cloudSyncValidVoucherOrigin(voucher) };
}

// Re-points open edit forms (editing id, id input, saved draft) from oldId to
// newId after this station's voucher was renumbered.
function cloudSyncRepointVoucherEditForms(oldId, newId, newOriginId) {
  cloudSyncListVoucherEditForms().forEach(form => {
    let editingId = null;
    try { editingId = form.getEditingId(); } catch (err) { editingId = null; }
    if (editingId !== null && editingId !== undefined && String(editingId) === oldId) {
      form.setEditingId(newId);
      cloudSyncSetVoucherEditInput(form, oldId, newId);
    }
    const record = cloudSyncVoucherEditOrigins[form.key];
    if (record && record.id === oldId) cloudSyncVoucherEditOrigins[form.key] = { id: newId, originId: newOriginId || "" };
    if (!form.formId) return;
    try {
      const draftKey = `rd_draft_${form.formId}`;
      const raw = localStorage.getItem(draftKey);
      const draft = raw ? JSON.parse(raw) : null;
      if (!draft || String(draft.editingId || "") !== oldId) return;
      draft.editingId = newId;
      if (draft.fields && String(draft.fields.id || "").trim() === oldId) draft.fields.id = newId;
      localStorage.setItem(draftKey, JSON.stringify(draft));
    } catch (err) {
      console.warn("[CloudSync] Cannot repoint voucher draft:", err);
    }
  });
}

// Save-side guard: before an edit form saves, make sure the voucher at its
// editing id is still the document it opened. If another document now holds
// that number (renumber/sync while the form was open), follow our document to
// its current number, or save as a new voucher when it is gone, never
// overwriting the other document.
function reconcileVoucherEditForm(key) {
  const form = cloudSyncFindVoucherEditForm(key);
  const record = cloudSyncVoucherEditOrigins[key];
  if (!form || !record || !record.originId) return;
  const editingId = form.getEditingId();
  if (editingId === null || editingId === undefined || String(editingId) !== record.id) return;
  const vouchers = Array.isArray(state && state.vouchers) ? state.vouchers : [];
  const current = vouchers.find(v => v && String(v.id) === record.id);
  const currentOrigin = cloudSyncValidVoucherOrigin(current);
  if (!current || !currentOrigin || currentOrigin === record.originId) return;
  const own = vouchers.find(v => cloudSyncValidVoucherOrigin(v) === record.originId);
  if (own) {
    const newId = String(own.id);
    form.setEditingId(newId);
    cloudSyncSetVoucherEditInput(form, record.id, newId);
    cloudSyncVoucherEditOrigins[key] = { id: newId, originId: record.originId };
    cloudSyncLog(`Edit form ${key}: voucher ${record.id} now belongs to another document; saving to ${newId}.`);
    return;
  }
  form.setEditingId(null);
  cloudSyncSetVoucherEditInput(form, record.id, "");
  delete cloudSyncVoucherEditOrigins[key];
  cloudSyncLog(`Edit form ${key}: voucher ${record.id} now belongs to another document; saving as a new voucher.`);
}

// Moves each colliding local voucher to a fresh cloud-reserved number and
// repoints local references (escrowRefId) that this machine created. The
// foreign voucher is left untouched and wins the following merge.
async function cloudSyncRenumberForeignVoucherCollisions(collisions) {
  const renumbered = [];
  for (const collision of collisions || []) {
    const { prefix, padLength } = cloudSyncSplitVoucherSequenceId(collision.oldId);
    const newId = await getCloudSafeVoucherId({ prefix, padLength });
    // Re-resolve after the await: the user may have edited state meanwhile.
    const index = state.vouchers.findIndex(v => v && String(v.id) === collision.oldId);
    if (index === -1 || !newId || state.vouchers.some(v => v && String(v.id) === String(newId))) continue;
    lastSyncState = window.lastSyncState || lastSyncState;
    const baselineById = new Map((lastSyncState && Array.isArray(lastSyncState.vouchers) ? lastSyncState.vouchers : [])
      .filter(item => item && item.id)
      .map(item => [String(item.id), item]));
    const now = Date.now();
    const sessionId = cloudSyncGetSessionId();
    const previous = state.vouchers[index];
    const moved = { ...previous, id: newId, _updatedAt: Math.max(Number(previous._updatedAt) || 0, now), _sessionId: sessionId };
    moved._originId = cloudSyncMintVoucherOrigin(newId);
    state.vouchers[index] = moved;
    cloudSyncRepointVoucherEditForms(collision.oldId, String(newId), moved._originId);
    const refIds = [];
    state.vouchers.forEach(v => {
      if (!v || v === moved || v.escrowRefId === undefined || v.escrowRefId === null) return;
      if (String(v.escrowRefId) !== collision.oldId) return;
      const base = baselineById.get(String(v.id));
      // A link the cloud already confirmed points at the foreign voucher.
      if (base && String(base.escrowRefId) === collision.oldId) return;
      v.escrowRefId = newId;
      v._updatedAt = Math.max(now, (Number(v._updatedAt) || 0) + 1, (Number(base && base._updatedAt) || 0) + 1);
      v._sessionId = sessionId;
      refIds.push(String(v.id));
    });
    // The old entry stays until the pull has persisted the renumbered state
    // (cloudSyncFinishVoucherRenumber); a crash before that must still find it.
    const ledger = cloudSyncReadNewVoucherLedger();
    ledger[`v_${newId}`] = { at: now, sent: [] };
    cloudSyncWriteNewVoucherLedger(ledger);
    cloudSyncLog(`Voucher id collision: local ${collision.oldId} renumbered to ${newId} (references: ${refIds.join(", ") || "none"}).`);
    renumbered.push({ oldId: collision.oldId, newId: String(newId), refIds });
  }
  return renumbered;
}

// Refreshes the durable pending manifest after a renumber. Until the pull has
// persisted the renumbered state to SQLite, the old row ids stay listed too:
// a crash in between restarts from the pre-renumber SQLite copy, whose old-id
// voucher must still count as unconfirmed (and be detected again).
function cloudSyncRefreshManifestForRenumber(renumbered, keepOldIds) {
  let token = cloudSyncGetPendingLocalWriteToken();
  if (!token) token = markCloudWritePending();
  const manifest = cloudSyncCapturePendingWriteManifest(token);
  if (!manifest || !keepOldIds) return;
  const rowIds = new Set(manifest.rowIds);
  (renumbered || []).forEach(({ oldId }) => rowIds.add(`v_${oldId}`));
  manifest.rowIds = Array.from(rowIds);
  try {
    if (state._pendingCloudWrite && state._pendingCloudWrite.token === token) state._pendingCloudWrite.manifest = manifest;
    localStorage.setItem(CLOUD_SYNC_PENDING_WRITE_MANIFEST_KEY, JSON.stringify(manifest));
  } catch (err) {
    console.warn("[CloudSync] Cannot persist renumber manifest:", err);
  }
}

function cloudSyncFinishVoucherRenumber(renumbered) {
  const ledger = cloudSyncReadNewVoucherLedger();
  (renumbered || []).forEach(({ oldId }) => delete ledger[`v_${oldId}`]);
  cloudSyncWriteNewVoucherLedger(ledger);
  cloudSyncRefreshManifestForRenumber(renumbered, false);
}

function cloudSyncNotifyRenumberedVouchers(renumbered) {
  (renumbered || []).forEach(({ oldId, newId }) => {
    const message = `Số chứng từ ${oldId} đã được máy khác dùng trong lúc máy này chưa đồng bộ. Chứng từ của máy này đã được đổi thành ${newId}.`;
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.voucherRenumber", message);
    if (typeof showToast === "function") showToast(message, "warning");
  });
}

function deferCloudPull(reason) {
  deferredCloudPull = true;
  deferredCloudPullReason = reason || "editing";
  updateCloudSyncBadge(false, "Mây: Chờ lưu phiếu để đồng bộ", "#f59e0b");
}

function queuePendingPull(options = {}) {
  const previous = pendingPullOptions || {};
  pullPending = true;
  pendingPullOptions = {
    ...previous,
    ...options,
    reason: options.reason || previous.reason || "pending",
    force: !!(previous.force || options.force),
    forceFull: !!(previous.forceFull || options.forceFull),
    retryFullIfNoChanges: !!(previous.retryFullIfNoChanges || options.retryFullIfNoChanges)
  };
}

function takePendingPullOptions() {
  if (!pullPending) return null;
  const options = pendingPullOptions || { reason: "pending" };
  pullPending = false;
  pendingPullOptions = null;
  return options;
}

function scheduleCloudPull(reason, options = {}) {
  if (!options.force && isVoucherEntryModalOpen()) {
    deferCloudPull(reason);
    return;
  }

  if (options.force || options.startup || options.forceFull) {
    if (scheduledPullTimer) {
      clearTimeout(scheduledPullTimer);
      scheduledPullTimer = null;
    }
    cloudSyncRunPullInBackground({ reason, ...options });
    return;
  }

  if (scheduledPullTimer) clearTimeout(scheduledPullTimer);
  scheduledPullTimer = setTimeout(() => {
    scheduledPullTimer = null;
    cloudSyncRunPullInBackground({ reason, ...options });
  }, CLOUD_SYNC_PULL_DEBOUNCE_MS);
}

function cloudSyncRunPullInBackground(options = {}) {
  void pullAndMergeFromCloud(options).catch(err => {
    console.warn(`[CloudSync] Background pull failed (${options.reason || "unknown"}):`, err);
  });
}

async function flushDeferredCloudSync() {
  if (!deferredCloudPull || isVoucherEntryModalOpen()) return;
  deferredCloudPull = false;
  const reason = deferredCloudPullReason;
  deferredCloudPullReason = "";
  // A deferred Realtime signal can legitimately collapse to an empty delta
  // (for example, another queued pull already applied it). Do not turn that
  // normal case into a full-snapshot download.
  await pullAndMergeFromCloud({ reason: reason || "deferred", force: true });
}

function finishStartupPull() {
  isStartupPullCompleted = true;
  isPulling = false;
  hideStartupOverlay();

  const queuedPull = takePendingPullOptions();
  if (queuedPull) {
    setTimeout(() => cloudSyncRunPullInBackground({ reason: "pending-after-startup", ...queuedPull }), 250);
  }

  if (pushPending && !queuedPull) {
    pushPending = false;
    setTimeout(() => pushToCloud(), 300);
  }

}

async function pullAndMergeFromCloud(options = {}) {
  if (!cloudSyncActive || !supabaseClient) return false;

  if (!isStartupPullCompleted && !options.startup) {
    queuePendingPull(options);
    return false;
  }

  if (isPushing && !options.allowDuringPush) {
    queuePendingPull(options);
    return false;
  }

  if (!options.force && isVoucherEntryModalOpen()) {
    deferCloudPull(options.reason || "editing");
    return false;
  }

  if (isPulling) {
    queuePendingPull(options);
    return false;
  }

  isPulling = true;
  const syncTask = cloudSyncStartTask("pull", options.startup ? "Kiểm tra dữ liệu khi khởi động" : "Tải thay đổi từ cloud");
  let syncTaskOk = false;
  if (window.cloudWriteGate) window.cloudWriteGate.setStatus("syncing", "Đang tải và kiểm tra thay đổi từ cloud.");
  pullPending = false;
  pendingPullOptions = null;
  cloudSyncLog(`pullAndMergeFromCloud bat dau, ly do: ${options.reason || "unknown"}, forceFull: ${!!options.forceFull}`);

  try {
    // The pull only needs lock/watermark fields up front. In legacy deployments
    // the metadata JSON can be several megabytes, and the changed metadata row
    // normally arrives again in the delta/snapshot response.
    let metadata = await cloudSyncEnsureMetadataRow({ summaryOnly: true });
    cloudSyncNoteLegacyLock(metadata, options.reason || "pull");

    const checkpoint = options.forceFull ? 0 : getPullCheckpointTs();
    const legacyOverlap = !cloudUsesVersionedRpc && options.legacyOverlap === true && checkpoint > 0;
    const fetchCheckpoint = legacyOverlap
      ? Math.max(0, checkpoint - CLOUD_SYNC_LEGACY_OVERLAP_MS)
      : checkpoint;
    lastSyncState = window.lastSyncState || lastSyncState;
    const hasCompleteBaseline = !!lastSyncState;
    let rows;
    let watermark;
    let cloudSnapshot;
    let cloudWatermark = null;
    let useFullPull = options.forceFull || cloudSyncShouldUseFullPull(checkpoint, hasCompleteBaseline);

    if (!useFullPull) {
      cloudWatermark = await cloudSyncGetCloudWatermark(metadata);
      if (cloudSyncShouldUseFullPull(checkpoint, true, cloudWatermark)) {
        cloudSyncLog(`Cloud watermark rollback detected (${cloudWatermark} < ${checkpoint}); forcing full reconcile.`);
        useFullPull = true;
      } else if (cloudWatermark <= checkpoint && !options.retryFullIfNoChanges && !legacyOverlap) {
        cloudSyncLog("Cloud watermark <= checkpoint, khong co thay doi, thoat.");
        updateCloudSyncBadge(true, "Mây: Đã kết nối", "#10b981");
        cloudSyncSetWriteReady("Cloud da san sang.");
        syncTaskOk = true;
        return true;
      }
    }

    if (useFullPull) {
      cloudSyncLog(`Full reconcile pull (${options.reason || "unknown"}).`);
      // Snapshot pagination chạy qua nhiều transaction nên KHÔNG nhất quán:
      // một dòng phía sau con trỏ có thể được máy khác cập nhật giữa chừng và
      // không bao giờ xuất hiện trong trang nào. Chốt checkpoint ở version
      // TRƯỚC khi phân trang để lần delta pull kế tiếp (> checkpoint) tải lại
      // mọi thay đổi commit trong lúc phân trang.
      const snapshotStartVersion = cloudUsesVersionedRpc ? (Number(cloudSyncVersion) || 0) : 0;
      rows = await cloudSyncFetchAllRows();
      watermark = cloudSyncWatermarkFromRows(rows, metadata);
      if (snapshotStartVersion > 0 && watermark > snapshotStartVersion) {
        cloudSyncLog(`Full pull watermark clamped ${watermark} -> ${snapshotStartVersion} (concurrent commits during pagination).`);
        watermark = snapshotStartVersion;
      }
      cloudSnapshot = cloudSyncStateFromRows(rows, { watermark }).state;
    } else {
      cloudSyncLog(`Kiem tra incremental: cloudWatermark=${cloudWatermark}, checkpoint=${checkpoint}`);
      // A station that fell too far behind exceeds the delta page budget; switch
      // to the full reconcile in this same call instead of failing forever.
      let deltaBacklogTooLarge = false;
      try {
        rows = await cloudSyncFetchRowsSince(fetchCheckpoint);
      } catch (deltaErr) {
        if (!deltaErr || deltaErr.code !== "CLOUD_DELTA_LIMIT") throw deltaErr;
        deltaBacklogTooLarge = true;
        rows = [];
        cloudSyncLog("Incremental backlog exceeds the delta limit; falling back to full reconcile.");
      }
      cloudSyncLog(`Da tai ${rows.length} dong thay doi tu cloud since ${fetchCheckpoint}${legacyOverlap ? " (legacy overlap)" : ""}`);
      if (deltaBacklogTooLarge || (rows.length === 0 && options.retryFullIfNoChanges)) {
        cloudSyncLog(deltaBacklogTooLarge
          ? "Delta backlog qua lon, chuyen sang full reconcile..."
          : "Khong co dong thay doi incremental, thuc hien full pull de bao dam...");
        const snapshotStartVersion = cloudUsesVersionedRpc ? (Number(cloudSyncVersion) || 0) : 0;
        rows = await cloudSyncFetchAllRows();
        watermark = cloudSyncWatermarkFromRows(rows, metadata);
        if (snapshotStartVersion > 0 && watermark > snapshotStartVersion) {
          cloudSyncLog(`Full pull watermark clamped ${watermark} -> ${snapshotStartVersion} (concurrent commits during pagination).`);
          watermark = snapshotStartVersion;
        }
        cloudSnapshot = cloudSyncStateFromRows(rows, { watermark }).state;
      } else {
        // Versioned mode: a metadata row with empty data is only a summary
        // stand-in, never real content -> treat it as absent.
        if (cloudUsesVersionedRpc) {
          rows = rows.filter(row => !(row && row.id === CLOUD_SYNC_METADATA_ID &&
            (!row.data || Object.keys(row.data).length === 0)));
        }
        const hasMetadataRow = rows.some(row => row.id === CLOUD_SYNC_METADATA_ID);
        const hasSignalRow = rows.some(row => row.id === CLOUD_SYNC_SIGNAL_ID);
        if (!hasMetadataRow) {
          if ((hasSignalRow || cloudUsesVersionedRpc) && lastSyncState) {
            // A signal-only/entity-only delta deliberately omits the large
            // metadata row. In versioned mode the delta can also be empty (e.g.
            // rd_reserve_voucher_id bumps sync_version but its lock_ row is
            // filtered out), so always seed from the confirmed baseline instead
            // of the summary-only stand-in, which would read as "all fields
            // deleted". No additional network payload is required.
            rows.push({
              id: CLOUD_SYNC_METADATA_ID,
              data: cloudSyncSplitMetadata(lastSyncState),
              last_modified: cloudWatermark,
              sync_version: cloudWatermark
            });
          } else {
            // Backward compatibility for writes made by older clients, which
            // used metadata itself as their change signal.
            if (!cloudUsesVersionedRpc && (!metadata.data || Object.keys(metadata.data).length === 0)) {
              metadata = await cloudSyncFetchMetadata();
            }
            rows.push(metadata);
          }
        }
        watermark = Math.max(cloudWatermark, cloudSyncWatermarkFromRows(rows, metadata));
        const partialCloud = cloudSyncStateFromRows(rows, { watermark }).state;
        cloudSnapshot = cloudSyncMergeCloudSnapshot(lastSyncState || cloudSyncDefaultState(), partialCloud);
        cloudSnapshot._cloudWatermark = watermark;
        cloudSnapshot._lastModified = Math.max(Number(cloudSnapshot._lastModified) || 0, watermark);
      }
    }

    // A local voucher that never reached the cloud must not be replaced by (or
    // overwrite) another station's voucher issued the same number meanwhile.
    let renumberedVouchers = [];
    const voucherCollisions = cloudSyncFindForeignVoucherCollisions(cloudSnapshot, rows);
    if (voucherCollisions.length > 0) {
      renumberedVouchers = await cloudSyncRenumberForeignVoucherCollisions(voucherCollisions);
    }

    // Let the renderer paint after the network fetch / snapshot build, before
    // the synchronous merge phase.
    await cloudSyncYieldToUi();

    // From here until `state` is updated there must be NO awaits: the merge
    // reads the live state and user edits mid-merge would otherwise be lost.
    const vouchersBefore = Array.isArray(state.vouchers) ? state.vouchers.length : 0;
    const hasDurablePendingField = Object.prototype.hasOwnProperty.call(state, "_pendingCloudWrite");
    const durablePendingWrite = hasDurablePendingField
      ? cloudSyncClone(state._pendingCloudWrite)
      : undefined;
    const mergeResult = cloudSyncMergeStatesCore(state, cloudSnapshot, {
      cloneWinners: true,
      cloneMetadata: true,
      collectStats: true
    });
    const merged = mergeResult.state;
    // This marker is machine-local crash-recovery state and is deliberately
    // excluded from cloud metadata. Preserve it when the merge replaces the
    // top-level state object.
    if (hasDurablePendingField) merged._pendingCloudWrite = durablePendingWrite;
    const stats = mergeResult.stats;
    // Số dư đầu kỳ đối tác/loại đối tác vừa ghép từ máy khác: cộng lại tổng 131/331 để Sổ cái khớp
    // công nợ chi tiết (tổng đồng bộ cả tài khoản nên có thể là bản cũ). Đẩy lên cloud ở lần push sau.
    if (typeof applyPartnerOpeningTotals === "function" &&
        partnerOpeningTotalsInputKey(merged) !== partnerOpeningTotalsInputKey(state) &&
        applyPartnerOpeningTotals(merged)) {
      stats.changed = true;
      pushPending = true;
      cloudSyncLog("Pull: số dư đầu kỳ đối tác thay đổi, đã cộng lại tổng TK 131/331.");
    }
    const prunedCount = cloudSyncPruneStaleLocalOnlyItems(merged, state, cloudSnapshot, checkpoint);
    renumberedVouchers.forEach(({ oldId, newId, refIds }) => {
      [oldId, newId, ...refIds].forEach(id => stats.changedIdsByEntity.vouchers.add(id));
    });
    const hasChanges = stats.changed || prunedCount > 0 || renumberedVouchers.length > 0;

    if (hasChanges) {
      state = merged;
    } else {
      // Nothing user-visible changed: keep the current state object and only
      // refresh the sync bookkeeping fields.
      state._lastModified = merged._lastModified;
      state._cloudWatermark = merged._cloudWatermark;
      state.deletedIds = merged.deletedIds;
      state.deletedCloudKeys = merged.deletedCloudKeys;
      if (merged.lastModifiedBy !== undefined) state.lastModifiedBy = merged.lastModifiedBy;
    }

    updateLastSyncState(cloudSnapshot);
    if (renumberedVouchers.length > 0) {
      // The renumbered voucher and its references are unconfirmed local rows:
      // refresh the durable manifest so a restart before the push still treats
      // them as pending instead of baking them into the restored baseline.
      cloudSyncRefreshManifestForRenumber(renumberedVouchers, true);
    }
    const localRowsNeedingCloudRepair = cloudSyncGetRescueCandidateKeys();
    if (localRowsNeedingCloudRepair.length > 0) {
      // The merge kept one or more newer local active rows against missing or
      // tombstoned cloud rows. Queue an entity-only repair push so other
      // stations converge instead of leaving the winner local to this machine.
      pushPending = true;
      cloudSyncLog(
        `Post-pull repair queued for ${localRowsNeedingCloudRepair.length} local winner(s): ` +
        `${localRowsNeedingCloudRepair.slice(0, 5).join(", ")}${localRowsNeedingCloudRepair.length > 5 ? ", ..." : ""}.`
      );
    }
    persistLastPulledCloudTs(watermark, { durable: false });
    cloudSyncPersistDatasetIdentity();
    cloudSyncLog(`Ket qua merge: vouchers truoc=${vouchersBefore}, sau=${state.vouchers.length}, thay doi=${hasChanges ? "co" : "khong"}, pruned=${prunedCount}`);

    let pullPersisted = true;
    if (hasChanges) {
      const deltaPersisted = await cloudSyncPersistPullDeltaToCache(state, stats.changedIdsByEntity);
      if (!deltaPersisted) {
        // Fallback: no SQLite snapshot available or delta write failed -> full rewrite.
        pullPersisted = await persistStateCacheAfterCloudPull(state);
      }
      // One more paint opportunity before the heavy recalc/refresh.
      await cloudSyncYieldToUi();
      cloudSyncRefreshUiAfterPull();
    } else {
      cloudSyncLog("Pull khong lam thay doi du lieu; bo qua recalc/refreshUI/persist.");
    }
    // Only now are the merged rows durable, so the checkpoint may become
    // durable too. If the cache write failed the old checkpoint stays, here and
    // in every later push ack, until a cache write lands.
    if (hasChanges) cloudSyncDurableCacheBehind = !pullPersisted;
    if (!cloudSyncDurableCacheBehind) {
      persistLastPulledCloudTs(watermark);
    } else {
      cloudSyncLog(`Local cache behind memory; durable pull checkpoint not advanced to ${watermark} so the next startup refetches these rows.`);
    }
    if (renumberedVouchers.length > 0 && pullPersisted) cloudSyncFinishVoucherRenumber(renumberedVouchers);
    cloudSyncPruneNewVoucherLedger(renumberedVouchers.length > 0 && !pullPersisted
      ? renumberedVouchers.map(({ oldId }) => `v_${oldId}`)
      : []);
    cloudSyncNotifyRenumberedVouchers(renumberedVouchers);

    updateCloudSyncBadge(true, "Mây: Đã kết nối", "#10b981");
    cloudSyncSetWriteReady("Cloud đã sẵn sàng.");
    syncTaskOk = true;
    return true;
  } catch (err) {
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.pull", err.message, err);
    updateCloudSyncBadge(false, "Mây: Lỗi kết nối", "#ef4444");
    if (window.cloudWriteGate) window.cloudWriteGate.setStatus("error", "Cloud tạm thời gián đoạn; dữ liệu vẫn lưu trên máy và sẽ tự đồng bộ lại.");
    throw err;
  } finally {
    cloudSyncFinishTask(syncTask, syncTaskOk);
    isPulling = false;
    lastPullCompletedAt = Date.now();
    const queuedPull = takePendingPullOptions();
    if (queuedPull) {
      setTimeout(() => cloudSyncRunPullInBackground(queuedPull), 250);
    } else if (pushPending) {
      pushPending = false;
      setTimeout(() => pushToCloud(), 300);
    }
  }
}

async function pullFromCloudOnStartup() {
  if (!cloudSyncActive || !supabaseClient) return false;

  // Restore the server-confirmed SQLite cache as the baseline. The dataset identity
  // prevents a checkpoint/snapshot from one Supabase project being reused for another.
  const startupCheckpoint = getPullCheckpointTs();
  lastSyncState = window.lastSyncState || lastSyncState;
  if (!lastSyncState) cloudSyncRestoreBaselineFromConfirmedCache();
  lastSyncState = window.lastSyncState || lastSyncState;
  const needFullPull = cloudSyncShouldUseFullPull(startupCheckpoint, !!lastSyncState);
  cloudSyncStartupMetrics.pullStartedAt = Date.now();
  cloudSyncStartupMetrics.mode = needFullPull ? "full" : "incremental";
  cloudSyncStartupMetrics.checkpoint = startupCheckpoint;
  updateStartupStatus(needFullPull ? "Dang full-reconcile du lieu cloud..." : "Dang dong bo thay doi tu cloud...");
  cloudSyncLog(`Startup pull mode: ${needFullPull ? "full" : `incremental (checkpoint=${startupCheckpoint})`}.`);

  try {
    await pullAndMergeFromCloud({
      startup: true,
      forceFull: needFullPull,
      force: true,
      legacyOverlap: !needFullPull && !cloudUsesVersionedRpc,
      reason: "startup"
    });
    await cloudSyncReconcileStaleDeletionMarkers();
    if (needFullPull) {
      await cloudSyncRescueLocalOnlyItems({ completeCloudSnapshot: true });
    }
    finishStartupPull();
    cloudSyncStartupMetrics.completedAt = Date.now();
    cloudSyncStartupMetrics.pullMs = cloudSyncStartupMetrics.completedAt - cloudSyncStartupMetrics.pullStartedAt;
    cloudSyncStartupMetrics.connectMs = cloudSyncStartupMetrics.completedAt - cloudSyncStartupMetrics.connectStartedAt;
    cloudSyncStartupMetrics.ok = true;
    cloudSyncStartupMetrics.active = false;
    updateCloudSyncBadge(true, "Mây: Đã kết nối", "#10b981");
    cloudSyncLog("Startup reconcile completed.");
    if (cloudSyncHasPendingLocalWrite()) {
      cloudSyncLog("Pending local cloud write detected; queued background recovery push.");
      setTimeout(() => pushToCloud({ pendingToken: cloudSyncGetPendingLocalWriteToken() }), 300);
    }
    return true;
  } catch (err) {
    console.error("[CloudSync] Startup reconcile failed:", err);
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.startup", err.message, err);
    updateCloudSyncBadge(false, "Mây: Lỗi tải khi khởi động", "#ef4444");
    finishStartupPull();
    cloudSyncStartupMetrics.completedAt = Date.now();
    cloudSyncStartupMetrics.pullMs = cloudSyncStartupMetrics.completedAt - cloudSyncStartupMetrics.pullStartedAt;
    cloudSyncStartupMetrics.connectMs = cloudSyncStartupMetrics.completedAt - cloudSyncStartupMetrics.connectStartedAt;
    cloudSyncStartupMetrics.ok = false;
    cloudSyncStartupMetrics.error = String(err && err.message || err);
    cloudSyncStartupMetrics.active = false;
    return false;
  }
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

function cloudSyncGetPendingDeletionKeysForDelta() {
  const pendingKeys = new Set(
    Array.from(cloudSyncPendingDeletionKeys)
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  const pendingToken = cloudSyncGetPendingLocalWriteToken();
  const manifest = pendingToken ? cloudSyncGetPendingWriteManifest() : null;
  if (!manifest || manifest.token !== pendingToken) return pendingKeys;

  const typedMarkers = new Set(
    (Array.isArray(state.deletedCloudKeys) ? state.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  const legacyVoucherMarkers = new Set(
    (Array.isArray(state.deletedIds) ? state.deletedIds : []).map(String)
  );
  manifest.rowIds.forEach(rowId => {
    const normalizedKey = cloudSyncNormalizeDeletedCloudKey(rowId);
    const def = cloudSyncGetRowDef(normalizedKey);
    if (!def) return;
    const entityId = cloudSyncGetEntityIdFromRowId(normalizedKey, def);
    const active = (Array.isArray(state[def.stateKey]) ? state[def.stateKey] : [])
      .some(item => item && String(item.id) === String(entityId));
    const hasDeletionMarker = typedMarkers.has(normalizedKey)
      || (def.stateKey === "vouchers" && legacyVoucherMarkers.has(String(entityId)));
    if (!active && hasDeletionMarker) pendingKeys.add(normalizedKey);
  });
  return pendingKeys;
}

function computeDelta() {
  lastSyncState = window.lastSyncState || lastSyncState;
  const rowsToUpsert = [];
  const now = Date.now();
  const pushTs = Number(state._lastModified) || now;

  function makeRow(id, data) {
    return {
      id,
      data,
      last_modified: pushTs,
      is_syncing: false,
      updated_at: new Date().toISOString()
    };
  }

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const currentItems = Array.isArray(state[def.stateKey]) ? state[def.stateKey] : [];
    const previousItems = Array.isArray(lastSyncState && lastSyncState[def.stateKey]) ? lastSyncState[def.stateKey] : [];
    const previousMap = new Map(previousItems.filter(item => item && item.id).map(item => [item.id, item]));

    currentItems.forEach(item => {
      if (!item || !item.id) return;
      // Recreating an entity cancels any uncommitted deletion from this
      // renderer session before delta generation.
      cloudSyncPendingDeletionKeys.delete(`${def.rowPrefix}${item.id}`);
      const previous = previousMap.get(item.id);
      if (cloudSyncEntityNeedsPush(previous, item, def.stateKey)) {
        item._updatedAt = Math.max(Number(item._updatedAt) || 0, (Number(previous && previous._updatedAt) || 0) + 1, now);
        if (def.stateKey === "vouchers") cloudSyncEnsureVoucherOrigin(item, previous);
        rowsToUpsert.push(makeRow(`${def.rowPrefix}${item.id}`, item));
      }
    });
  });

  // Upload only deletions initiated locally and still pending. Historical
  // tombstones received from cloud remain in state.deletedCloudKeys for local
  // filtering, but replaying one against a later active row turns stale state
  // into a brand-new deletion and can erase a restored voucher on every station.
  const pendingDeletionKeys = cloudSyncGetPendingDeletionKeysForDelta();
  // A deletion must outrank the last version of the row this station saw, even
  // when the local clock is behind the station that wrote that version.
  const tombstoneTs = rowKey => {
    const def = cloudSyncGetRowDef(rowKey);
    if (!def || !lastSyncState || !Array.isArray(lastSyncState[def.stateKey])) return pushTs;
    const entityId = cloudSyncGetEntityIdFromRowId(rowKey, def);
    const baselineItem = lastSyncState[def.stateKey].find(item => item && String(item.id) === entityId);
    return Math.max(pushTs, (Number(baselineItem && baselineItem._updatedAt) || 0) + 1);
  };
  const cloudKnownTombstones = new Set(
    (lastSyncState && Array.isArray(lastSyncState.deletedCloudKeys) ? lastSyncState.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  );
  if (Array.isArray(state.deletedCloudKeys)) {
    state.deletedCloudKeys.forEach(key => {
      const normalizedKey = cloudSyncNormalizeDeletedCloudKey(key);
      if (
        normalizedKey &&
        pendingDeletionKeys.has(normalizedKey) &&
        !cloudKnownTombstones.has(normalizedKey)
      ) {
        rowsToUpsert.push(cloudSyncMakeTombstoneRow(normalizedKey, tombstoneTs(normalizedKey)));
      }
    });
  } else if (Array.isArray(state.deletedIds)) {
    state.deletedIds.forEach(id => {
      const key = `v_${id}`;
      if (id && pendingDeletionKeys.has(key) && !cloudKnownTombstones.has(key)) {
        rowsToUpsert.push(cloudSyncMakeTombstoneRow(key, tombstoneTs(key)));
      }
    });
  }

  const localMeta = cloudSyncBuildMetadataForPush(pushTs);
  const cloudMeta = cloudSyncSplitMetadata(lastSyncState || {});
  if (!lastSyncState || cloudSyncMetadataDiffers(localMeta, cloudMeta)) {
    rowsToUpsert.push(makeRow(CLOUD_SYNC_METADATA_ID, localMeta));
  }

  return {
    rowsToUpsert: Array.from(new Map(rowsToUpsert.map(row => [row.id, row])).values()),
    idsToDelete: []
  };
}

async function cloudSyncPrePullBeforePush() {
  // A versioned transaction may safely acknowledge its own committed version
  // only after the local checkpoint has observed every earlier version. The
  // legacy cooldown can otherwise skip a concurrent row forever.
  if (!cloudUsesVersionedRpc && Date.now() - lastPullCompletedAt < CLOUD_SYNC_PRE_PUSH_PULL_COOLDOWN_MS) {
    return;
  }

  const metadata = await cloudSyncEnsureMetadataRow({ summaryOnly: true });
  cloudSyncNoteLegacyLock(metadata, "pre-push");

  const cloudWatermark = await cloudSyncGetCloudWatermark(metadata);
  const checkpoint = getPullCheckpointTs();
  if (cloudSyncShouldUseFullPull(checkpoint, !!lastSyncState, cloudWatermark)) {
    cloudSyncLog(`Pre-push full reconcile because baseline/checkpoint is unsafe (cloud=${cloudWatermark}, checkpoint=${checkpoint}).`);
    await pullAndMergeFromCloud({ reason: "pre-push-reconcile", force: true, forceFull: true, allowDuringPush: true });
  } else if (cloudWatermark > checkpoint) {
    cloudSyncLog(`Pre-push pull because cloud ${cloudWatermark} > checkpoint ${checkpoint}.`);
    await pullAndMergeFromCloud({ reason: "pre-push", force: true, allowDuringPush: true });
  }
}

function cloudSyncGetRescueCandidateKeys() {
  lastSyncState = window.lastSyncState || lastSyncState;
  const keys = [];

  CLOUD_SYNC_ENTITY_DEFS.forEach(def => {
    const currentItems = Array.isArray(state[def.stateKey]) ? state[def.stateKey] : [];
    const previousItems = Array.isArray(lastSyncState && lastSyncState[def.stateKey]) ? lastSyncState[def.stateKey] : [];
    const previousMap = new Map(previousItems.filter(item => item && item.id).map(item => [item.id, item]));

    currentItems.forEach(item => {
      if (!item || !item.id) return;
      const previous = previousMap.get(item.id);
      if (cloudSyncEntityNeedsPush(previous, item, def.stateKey)) {
        keys.push(`${def.rowPrefix}${item.id}`);
      }
    });
  });

  return keys;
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

async function cloudSyncRescueLocalOnlyItems(options = {}) {
  if (!cloudSyncActive || !supabaseClient) return false;

  const triggerSave = options.triggerSave !== false;
  const candidateKeysOnly = options.candidateKeysOnly === true;
  const completeCloudSnapshot = options.completeCloudSnapshot === true;

  const rescueMode = candidateKeysOnly ? "push-candidates" : (completeCloudSnapshot ? "full-baseline" : "full");
  cloudSyncLog(`Rescue scan (${rescueMode}${triggerSave ? "" : ", no-save"})...`);
  try {
    const localKeys = candidateKeysOnly
      ? cloudSyncGetRescueCandidateKeys()
      : [
        ...(state.vouchers || []).filter(v => v && v.id).map(v => `v_${v.id}`),
        ...(state.products || []).filter(p => p && p.id).map(p => `p_${p.id}`),
        ...(state.partners || []).filter(pt => pt && pt.id).map(pt => `part_${pt.id}`)
      ];
    if (localKeys.length === 0) return false;

    // Startup has just fetched a complete cloud snapshot. Reuse it instead of
    // issuing hundreds of duplicate ID lookup batches over the same dataset.
    const cloudIds = completeCloudSnapshot
      ? cloudSyncGetCloudKeysFromCompleteSnapshot(window.lastSyncState || lastSyncState)
      : await fetchExistingCloudIdsByKeysFromClient(supabaseClient, localKeys);
    const queriedLocalKeys = new Set(localKeys);
    let changed = false;
    const now = Date.now();
    const rescueItemLogLimit = 5;
    const rescueSampleLimit = 3;
    let rescuedCount = 0;
    let rescueItemLogCount = 0;
    const rescueStats = [];

    function rescueEntity(stateKey, rowPrefix) {
      const entityLabel = stateKey.slice(0, -1);
      const stats = { entityLabel, count: 0, samples: [] };
      rescueStats.push(stats);

      (state[stateKey] || []).forEach(item => {
        if (!item || !item.id) return;
        const cloudKey = `${rowPrefix}${item.id}`;
        // In candidate mode the cloud lookup contains only changed keys. Never
        // interpret an unqueried local row as missing from cloud.
        if (!queriedLocalKeys.has(cloudKey)) return;
        if (cloudIds.has(cloudKey)) return;

        item._updatedAt = Math.max(Number(item._updatedAt) || 0, now);
        rescuedCount += 1;
        stats.count += 1;
        if (stats.samples.length < rescueSampleLimit) stats.samples.push(String(item.id));
        if (rescueItemLogCount < rescueItemLogLimit) {
          cloudSyncLog(`Rescue: local-only ${entityLabel} ${item.id} marked for cloud push.`);
          rescueItemLogCount += 1;
        }
        changed = true;

        lastSyncState = window.lastSyncState || lastSyncState;
        if (lastSyncState && Array.isArray(lastSyncState[stateKey])) {
          lastSyncState[stateKey] = lastSyncState[stateKey].filter(x => !x || x.id !== item.id);
          window.lastSyncState = lastSyncState;
        }
      });
    }

    rescueEntity("vouchers", "v_");
    rescueEntity("products", "p_");
    rescueEntity("partners", "part_");

    if (changed) {
      state._lastModified = now;
      const summary = rescueStats
        .filter(stats => stats.count > 0)
        .map(stats => {
          const omitted = stats.count > stats.samples.length ? ", ..." : "";
          return `${stats.entityLabel}=${stats.count} [${stats.samples.join(", ")}${omitted}]`;
        })
        .join("; ");
      cloudSyncLog(`Rescue summary: marked ${rescuedCount}/${queriedLocalKeys.size} queried local item(s) for cloud push; ${summary}.`);
      if (rescuedCount > rescueItemLogCount) {
        cloudSyncLog(`Rescue: suppressed ${rescuedCount - rescueItemLogCount} additional per-item log(s).`);
      }
      if (triggerSave) {
        const saveFn = typeof saveStateSync === "function"
          ? saveStateSync
          : (typeof window.saveStateSync === "function" ? window.saveStateSync : null);
        if (saveFn) {
          await saveFn();
        }
      }
    } else {
      cloudSyncLog("Rescue scan: no stuck local-only items.");
    }

    return changed;
  } catch (err) {
    console.error("[CloudSync] Rescue failed:", err);
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.rescue", err.message, err);
    return false;
  }
}

async function cloudSyncFetchRowsByKeys(keys) {
  const rows = [];
  const uniqueKeys = Array.from(new Set((keys || [])
    .map(cloudSyncNormalizeDeletedCloudKey)
    .filter(Boolean)));

  for (let i = 0; i < uniqueKeys.length; i += 100) {
    const batch = uniqueKeys.slice(i, i + 100);
    // Schema V3 thu hồi quyền đọc trực tiếp bảng (chỉ cho qua RPC security
    // definer), nên khi chạy chế độ versioned RPC phải dùng rd_rows_by_ids.
    const { data, error } = await cloudSyncReadWithRetry(
      () => cloudUsesVersionedRpc
        ? cloudSyncRpc(supabaseClient, "rd_rows_by_ids", { p_workspace_id: cloudWorkspaceId, p_ids: batch })
        : supabaseClient
            .from(CLOUD_SYNC_TABLE)
            .select("id,data,last_modified")
            .in("id", batch),
      `stale tombstone rows batch ${Math.floor(i / 100) + 1}`,
      { attempts: 4, timeoutMs: 20000 }
    );
    if (error) {
      // RPC chưa được cài trên project Supabase (migration V3 cũ): bỏ qua
      // reconcile thay vì báo lỗi mỗi lần khởi động.
      const code = String(error.code || "");
      const message = String(error.message || "");
      if (code === "PGRST202" || code === "42883" || message.includes("rd_rows_by_ids")) {
        console.warn(
          "[CloudSync] rd_rows_by_ids RPC missing on Supabase; run supabase_rd_rows_by_ids.sql (additive, safe to re-run) to enable stale-tombstone reconcile."
        );
        return [];
      }
      throw error;
    }
    rows.push(...(data || []));
  }
  return rows;
}

// Incremental pulls cannot see an active row whose sync_version is older than
// this station's checkpoint. Query only locally remembered tombstone keys so a
// station that missed the recreation can converge without a costly full pull.
async function cloudSyncReconcileStaleDeletionMarkers() {
  if (
    !cloudSyncActive ||
    !supabaseClient ||
    !cloudUsesVersionedRpc ||
    cloudSyncHasPendingLocalWrite()
  ) return 0;

  const keys = Array.from(new Set(
    (Array.isArray(state.deletedCloudKeys) ? state.deletedCloudKeys : [])
      .map(cloudSyncNormalizeDeletedCloudKey)
      .filter(Boolean)
  ));
  if (keys.length === 0) return 0;

  try {
    const rows = await cloudSyncFetchRowsByKeys(keys);
    const activeRows = rows.filter(row => row && row.id && row.data && !row.data._deleted);
    if (activeRows.length === 0) return 0;

    const watermark = Math.max(getPullCheckpointTs(), Number(cloudSyncVersion) || 0);
    const partialCloud = cloudSyncStateFromRows(activeRows, { watermark }).state;
    const mergeResult = cloudSyncMergeStatesCore(state, partialCloud, {
      cloneWinners: true,
      cloneMetadata: true,
      collectStats: true
    });
    const merged = mergeResult.state;
    const restoredKeys = activeRows.filter(row => {
      const def = cloudSyncGetRowDef(row.id);
      if (!def) return false;
      const entityId = cloudSyncGetEntityIdFromRowId(row.id, def);
      return (merged[def.stateKey] || []).some(item =>
        item && String(item.id) === String(entityId)
      );
    });
    if (restoredKeys.length === 0) return 0;

    state = merged;
    const baseline = cloudSyncMergeCloudSnapshot(
      window.lastSyncState || lastSyncState || cloudSyncDefaultState(),
      partialCloud
    );
    updateLastSyncState(baseline);

    const deltaPersisted = await cloudSyncPersistPullDeltaToCache(
      state,
      mergeResult.stats && mergeResult.stats.changedIdsByEntity
    );
    if (!deltaPersisted) await persistStateCacheAfterCloudPull(state);
    cloudSyncRefreshUiAfterPull();
    cloudSyncLog(
      `Stale tombstone reconcile restored ${restoredKeys.length}/${keys.length} active cloud row(s): ` +
      `${restoredKeys.slice(0, 5).map(row => row.id).join(", ")}${restoredKeys.length > 5 ? ", ..." : ""}.`
    );
    return restoredKeys.length;
  } catch (err) {
    const errDetail = err && (err.message || err.code)
      ? `${err.code || ""} ${err.message || ""} ${err.details || ""}`.trim()
      : (() => { try { return JSON.stringify(err); } catch (_) { return String(err); } })();
    console.warn("[CloudSync] Stale tombstone reconcile failed:", errDetail);
    return 0;
  }
}

async function cloudSyncUpsertRows(rows) {
  for (let i = 0; i < rows.length; i += CLOUD_SYNC_BATCH_SIZE) {
    const batch = rows.slice(i, i + CLOUD_SYNC_BATCH_SIZE);
    const { error } = await cloudSyncReadWithRetry(
      () => supabaseClient.from(CLOUD_SYNC_TABLE).upsert(batch),
      "cloud upsert",
      { timeoutMs: 20000 }
    );
    if (error) throw error;
  }
}

async function cloudSyncDeleteRows(ids) {
  for (let i = 0; i < ids.length; i += CLOUD_SYNC_DELETE_BATCH_SIZE) {
    const batch = ids.slice(i, i + CLOUD_SYNC_DELETE_BATCH_SIZE);
    const { error } = await cloudSyncReadWithRetry(
      () => supabaseClient.from(CLOUD_SYNC_TABLE).delete().in("id", batch),
      "cloud delete",
      { timeoutMs: 20000 }
    );
    if (error) throw error;
  }
}

function cloudSyncBuildPushPayload(pushTs) {
  const { rowsToUpsert, idsToDelete } = computeDelta();
  const entityRows = rowsToUpsert.filter(row => row.id !== CLOUD_SYNC_METADATA_ID);
  const metadataDeltaRow = rowsToUpsert.find(row => row.id === CLOUD_SYNC_METADATA_ID) || null;
  const finalMetadata = metadataDeltaRow ? cloudSyncBuildMetadataForPush(pushTs) : null;
  const tombstoneRows = entityRows.filter(row => row.data && row.data._deleted);
  const finalMetadataRow = finalMetadata
    ? {
        id: CLOUD_SYNC_METADATA_ID,
        data: finalMetadata,
        last_modified: pushTs,
        is_syncing: false,
        updated_at: new Date().toISOString()
      }
    : null;
  const signalRow = cloudSyncMakeSignalRow(pushTs);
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

function cloudSyncVersionConflictDelay(attempt) {
  const exponential = Math.min(1000, CLOUD_SYNC_VERSION_CONFLICT_BASE_DELAY_MS * Math.pow(1.45, attempt));
  const jitter = Math.floor(Math.random() * CLOUD_SYNC_VERSION_CONFLICT_BASE_DELAY_MS * 4);
  return new Promise(resolve => setTimeout(resolve, exponential + jitter));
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

async function cloudSyncPushNow() {
  if (!cloudSyncActive || !supabaseClient) return false;
  if (!isStartupPullCompleted) {
    pushPending = true;
    cloudSyncLog("Deferred push while startup pull is running.");
    return false;
  }
  if (isPulling) {
    pushPending = true;
    cloudSyncLog("Deferred push while a cloud pull is running.");
    return false;
  }
  if (isPushing) {
    pushPending = true;
    return false;
  }

  isPushing = true;
  const syncTask = cloudSyncStartTask("push", "Day thay doi len cloud");
  let syncTaskOk = false;
  if (window.cloudWriteGate) window.cloudWriteGate.setStatus("syncing", "Đang ghi thay đổi lên cloud.");
  pushPending = false;
  updateCloudSyncBadge(false, "Mây: Đang đẩy dữ liệu...", "#f59e0b");

  try {
    await cloudSyncPrePullBeforePush();
    await cloudSyncRescueLocalOnlyItems({ triggerSave: false, candidateKeysOnly: true });

    // computeDelta used to run only after _lastModified was advanced below,
    // which made every manual/no-op sync manufacture a metadata write. Check
    // the real pending delta first so an already-synced station does not bump
    // the cloud version and fan out redundant Realtime + pull traffic.
    const pendingDelta = computeDelta();
    if (pendingDelta.rowsToUpsert.length === 0 && pendingDelta.idsToDelete.length === 0) {
      if (cloudSyncEgressMetrics.enabled) cloudSyncEgressMetrics.skippedNoopPushes += 1;
      cloudSyncLog("Push skipped: no local cloud delta.");
      syncTaskOk = true;
      updateCloudSyncBadge(true, "Mây: Đã kết nối", "#10b981");
      cloudSyncSetWriteReady("Cloud đã đồng bộ; không có thay đổi cần đẩy.");
      pushRetryAttempt = 0;
      return true;
    }

    const metadataBefore = await cloudSyncEnsureMetadataRow({ summaryOnly: true });
    const cloudWatermarkBefore = await cloudSyncGetCloudWatermark(metadataBefore);
    let pushTs = Math.max(Date.now(), Number(state._lastModified) || 0, cloudWatermarkBefore + 1);
    state._lastModified = pushTs;

    let pushPayload = cloudSyncBuildPushPayload(pushTs);
    let committedCloudWatermark = 0;
    let committedTombstoneRows = [];
    if (cloudUsesVersionedRpc) {
      const updatedBy = cloudSyncGetUpdatedByToken();
      // Do not retry a write transaction blindly: the server may have committed
      // even when its response was lost. A timeout leaves the durable pending
      // marker in place so the next reconciliation can decide safely.
      let transactionCommitted = false;
      let conflictAttempt = 0;
      let transactionBatches = cloudSyncBuildTransactionBatches(pushPayload.rowsForPush);
      let batchIndex = 0;
      let committedTransactionCount = 0;
      let committedRowCount = 0;
      // Only a pulled checkpoint (or our own immediately preceding batch) is
      // safe as the optimistic-lock version. cloudSyncVersion may be newer
      // merely because a status probe observed rows not merged locally yet.
      let transactionExpectedVersion = getPullCheckpointTs();
      while (batchIndex < transactionBatches.length) {
        const batch = transactionBatches[batchIndex];
        cloudSyncNoteNewVoucherRows(batch, { sent: true });
        const { data: rpcResult, error: rpcError } = await withTimeout(
          cloudSyncRpc(supabaseClient, "rd_apply_sync_transaction", {
            p_workspace_id: cloudWorkspaceId,
            p_expected_sync_version: transactionExpectedVersion,
            p_rows: batch,
            p_updated_by: updatedBy
          }),
          20000
        );
        if (rpcError) throw rpcError;
        if (rpcResult && rpcResult.ok === true) {
          cloudSyncVersion = Number(rpcResult.sync_version) || cloudSyncVersion;
          transactionExpectedVersion = cloudSyncVersion;
          committedCloudWatermark = cloudSyncVersion;
          committedTransactionCount += 1;
          committedRowCount += batch.length;
          const committedEntities = batch.filter(row => row.id !== CLOUD_SYNC_METADATA_ID && row.id !== CLOUD_SYNC_SIGNAL_ID);
          const committedMetadataRow = batch.find(row => row.id === CLOUD_SYNC_METADATA_ID) || null;
          committedTombstoneRows.push(...committedEntities.filter(row => row.data && row.data._deleted));
          cloudSyncApplyPushToLastSyncState(
            committedEntities,
            pushTs,
            committedMetadataRow ? committedMetadataRow.data : null
          );
          batchIndex += 1;
          conflictAttempt = 0;
          transactionCommitted = batchIndex >= transactionBatches.length;
          continue;
        }
        if (!rpcResult || rpcResult.conflict !== true || conflictAttempt >= CLOUD_SYNC_VERSION_CONFLICT_MAX_RETRIES) {
          throw new Error("Cloud transaction conflict retry limit reached.");
        }

        cloudSyncVersion = Number(rpcResult.sync_version) || cloudSyncVersion;
        cloudSyncLog(`Version conflict at ${cloudSyncVersion}; incremental reconcile and retry ${conflictAttempt + 1}/${CLOUD_SYNC_VERSION_CONFLICT_MAX_RETRIES}.`);
        await pullAndMergeFromCloud({ reason: "version-conflict", force: true, allowDuringPush: true });
        transactionExpectedVersion = getPullCheckpointTs();
        await cloudSyncVersionConflictDelay(conflictAttempt);
        conflictAttempt += 1;
        pushTs = Math.max(pushTs, Date.now(), Number(state._lastModified) || 0);
        state._lastModified = pushTs;
        pushPayload = cloudSyncBuildPushPayload(pushTs);
        transactionBatches = cloudSyncBuildTransactionBatches(pushPayload.rowsForPush);
        batchIndex = 0;
      }
      if (transactionCommitted && cloudSyncEgressMetrics.enabled) {
        cloudSyncEgressMetrics.pushTransactions += committedTransactionCount;
        cloudSyncEgressMetrics.pushRows += committedRowCount;
      }
    } else {
      cloudSyncNoteNewVoucherRows(pushPayload.entityRows, { sent: true });
      if (pushPayload.entityRows.length > 0) await cloudSyncUpsertRows(pushPayload.entityRows);
      if (pushPayload.idsToDelete.length > 0) await cloudSyncDeleteRows(pushPayload.idsToDelete);
      if (pushPayload.finalMetadataRow) await cloudSyncUpsertRows([pushPayload.finalMetadataRow]);
      // Keep the signal last so subscribers only pull after every entity and
      // optional metadata row in this logical transaction is visible.
      await cloudSyncUpsertRows([pushPayload.signalRow]);
      if (cloudSyncEgressMetrics.enabled) {
        cloudSyncEgressMetrics.pushTransactions += 1;
        cloudSyncEgressMetrics.pushRows += pushPayload.rowsForPush.length + pushPayload.idsToDelete.length;
      }
      committedTombstoneRows = pushPayload.tombstoneRows;
    }

    if (committedTombstoneRows.length > 0) {
      // Only clear markers that were actually included in this push. Deletions made
      // while the push was in flight must keep their markers so the next push sends
      // their tombstones — wiping wholesale resurrects those items on every machine.
      const pushedTombstoneKeys = new Set();
      committedTombstoneRows.forEach(row => {
        if (row && row.id) {
          const normalizedKey = cloudSyncNormalizeDeletedCloudKey(row.id);
          pushedTombstoneKeys.add(normalizedKey);
          cloudSyncPendingDeletionKeys.delete(normalizedKey);
        }
      });
      state.deletedIds = (Array.isArray(state.deletedIds) ? state.deletedIds : [])
        .filter(id => !pushedTombstoneKeys.has(cloudSyncNormalizeDeletedCloudKey(id)));
      state.deletedCloudKeys = (Array.isArray(state.deletedCloudKeys) ? state.deletedCloudKeys : [])
        .filter(key => !pushedTombstoneKeys.has(cloudSyncNormalizeDeletedCloudKey(key)));
    }
    const confirmedWatermark = cloudUsesVersionedRpc && committedCloudWatermark > 0
      ? committedCloudWatermark
      : pushTs;
    state._cloudWatermark = confirmedWatermark;
    // [Perf] Cap nhat snapshot dong bo bang cach ap dung dung cac dong vua day,
    // thay vi deep-clone toan bo state (gay dung hinh UI voi du lieu lon).
    if (!cloudUsesVersionedRpc) {
      cloudSyncApplyPushToLastSyncState(pushPayload.entityRows, pushTs, pushPayload.finalMetadata);
    }
    if (lastSyncState) lastSyncState._cloudWatermark = confirmedWatermark;
    cloudSyncPruneNewVoucherLedger();
    if (cloudUsesVersionedRpc && committedCloudWatermark > 0) {
      // A committed expected-version transaction includes every earlier cloud
      // change in this baseline. Acknowledge our own version locally so the
      // origin station does not download an echo of the rows it just pushed.
      persistLastPulledCloudTs(committedCloudWatermark);
      cloudSyncPersistDatasetIdentity();
    }
    // [Perf] Khong ghi lai toan bo SQLite sau khi push: du lieu cuc bo da duoc
    // executeSaveState (js/state.js) luu qua duong delta truoc khi push. Cac thay doi
    // bookkeeping trong luc push (_lastModified, _updatedAt, deletedIds da xoa) se duoc
    // luu o lan save/pull ke tiep va an toan neu mat (tombstone gui lai idempotent).
    cloudSyncLog(`Push completed: ${pushPayload.entityRows.length} entity upsert, ${pushPayload.finalMetadataRow ? 1 : 0} metadata, ${pushPayload.tombstoneRows.length} tombstone, ${pushPayload.idsToDelete.length} physical delete.`);
    syncTaskOk = true;
    updateCloudSyncBadge(true, "Mây: Đã kết nối", "#10b981");
    cloudSyncSetWriteReady("Cloud đã xác nhận thay đổi.");
    pushRetryAttempt = 0;
    return true;
  } catch (err) {
    const errorSummary = cloudSyncErrorSummary(err);
    console.error(`[CloudSync] Push failed: ${errorSummary}`);
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.push", errorSummary);
    updateCloudSyncBadge(false, "Mây: Lỗi đẩy dữ liệu", "#ef4444");
    if (window.cloudWriteGate) window.cloudWriteGate.setStatus("error", "Ghi cloud tạm thời thất bại; phần mềm vẫn hoạt động và sẽ thử lại.");
    if (!pushRetryTimeout) {
      pushRetryAttempt += 1;
      const delayMs = cloudSyncGetBackoffDelayMs(pushRetryAttempt, CLOUD_SYNC_PUSH_RETRY_BASE_MS);
      cloudSyncLog(`Push retry ${pushRetryAttempt} scheduled in ${Math.ceil(delayMs / 1000)}s.`);
      pushRetryTimeout = setTimeout(() => {
        pushRetryTimeout = null;
        if (cloudSyncActive && supabaseClient) pushToCloud();
      }, delayMs);
    }
    return false;
  } finally {
    cloudSyncFinishTask(syncTask, syncTaskOk);
    isPushing = false;
    if (pushPending) {
      pushPending = false;
      if (syncTaskOk) setTimeout(() => pushToCloud(), 300);
    }
  }
}

function pushToCloud(options = {}) {
  const pendingToken = options.pendingToken || null;
  const queued = cloudSyncWriteQueue.then(() => cloudSyncPushNow());
  void queued.then(ok => {
    if (ok) cloudSyncClearPendingLocalWrite(pendingToken);
  });
  cloudSyncWriteQueue = queued.catch(() => false);
  return queued;
}

async function checkCloudMetadataForChanges(reason = "poll") {
  if (!cloudSyncActive || !supabaseClient || isPulling || isPushing) return;
  const now = Date.now();
  if (cloudMetadataCheckInFlight || now < cloudMetadataNextAttemptAt) return;
  if (now - lastCloudMetadataPollAt < CLOUD_SYNC_POLL_MIN_GAP_MS) return;
  lastCloudMetadataPollAt = now;
  cloudMetadataCheckInFlight = true;
  if (cloudSyncEgressMetrics.enabled && String(reason).startsWith("poll")) {
    cloudSyncEgressMetrics.pollChecks += 1;
  }

  try {
    // Lightweight summary only: the full metadata `data` blob is fetched later by the pull itself.
    const metadata = await cloudSyncEnsureMetadataRow({ summaryOnly: true });
    cloudMetadataFailureCount = 0;
    cloudMetadataNextAttemptAt = 0;
    cloudSyncNoteLegacyLock(metadata, reason);

    const cloudWatermark = await cloudSyncGetCloudWatermark(metadata);
    const checkpoint = getPullCheckpointTs();

    if (cloudWatermark > checkpoint) {
      scheduleCloudPull(reason);
      return;
    }

    if (checkpoint > cloudWatermark && now - lastCheckpointRecoveryAt > CLOUD_SYNC_RECOVERY_GAP_MS) {
      lastCheckpointRecoveryAt = now;
      cloudSyncLog(`Checkpoint skew recovery (${reason}): local ${checkpoint}, cloud ${cloudWatermark}.`);
      scheduleCloudPull(`${reason}-checkpoint-recovery`, { forceFull: true });
      return;
    }

    if (
      !cloudUsesVersionedRpc &&
      now - lastLegacyOverlapPullAt >= CLOUD_SYNC_LEGACY_OVERLAP_INTERVAL_MS
    ) {
      lastLegacyOverlapPullAt = now;
      scheduleCloudPull(`${reason}-legacy-overlap`, { legacyOverlap: true });
    }
  } catch (err) {
    cloudMetadataFailureCount += 1;
    const delayMs = cloudSyncGetBackoffDelayMs(
      cloudMetadataFailureCount,
      CLOUD_SYNC_METADATA_FAILURE_BASE_MS
    );
    cloudMetadataNextAttemptAt = Date.now() + delayMs;
    console.warn(`[CloudSync] Metadata check failed: ${cloudSyncErrorSummary(err)}; retry in ${Math.ceil(delayMs / 1000)}s.`);
  } finally {
    cloudMetadataCheckInFlight = false;
  }
}

function stopCloudMetadataPolling() {
  if (cloudMetadataPollTimer) {
    clearInterval(cloudMetadataPollTimer);
    cloudMetadataPollTimer = null;
  }
  if (cloudMetadataInitialPollTimer) {
    clearTimeout(cloudMetadataInitialPollTimer);
    cloudMetadataInitialPollTimer = null;
  }
  activeCloudMetadataPollIntervalMs = 0;
}

function attachCloudFocusCheck() {
  if (cloudFocusCheckAttached) return;
  cloudFocusCheckAttached = true;
  window.addEventListener("focus", () => checkCloudMetadataForChanges("focus"));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkCloudMetadataForChanges("visible");
  });
}

function startCloudMetadataPolling(options = {}) {
  stopCloudMetadataPolling();
  if (!cloudSyncActive || !supabaseClient) return;
  attachCloudFocusCheck();
  const requestedInterval = Number(options.intervalMs) || 0;
  activeCloudMetadataPollIntervalMs = requestedInterval > 0
    ? requestedInterval
    : (realtimeChangeConfirmed
      ? CLOUD_SYNC_CONFIRMED_REALTIME_POLL_INTERVAL_MS
      : CLOUD_SYNC_FALLBACK_POLL_INTERVAL_MS);
  cloudMetadataPollTimer = setInterval(
    () => checkCloudMetadataForChanges("poll"),
    activeCloudMetadataPollIntervalMs
  );
  if (!options.skipInitial) {
    cloudMetadataInitialPollTimer = setTimeout(() => {
      cloudMetadataInitialPollTimer = null;
      void checkCloudMetadataForChanges("poll-initial");
    }, 1000);
  }
}

function stopRealtimeReconnect(resetAttempt = false) {
  if (realtimeReconnectTimer) {
    clearTimeout(realtimeReconnectTimer);
    realtimeReconnectTimer = null;
  }
  if (resetAttempt) realtimeReconnectAttempt = 0;
}

function reconnectRealtimeLater(reason) {
  if (!cloudSyncActive || !supabaseClient || realtimeReconnectTimer) return;
  realtimeReconnectAttempt += 1;
  const delayMs = cloudSyncGetBackoffDelayMs(
    realtimeReconnectAttempt,
    CLOUD_SYNC_REALTIME_RECONNECT_BASE_MS
  );
  cloudSyncLog(`Realtime reconnect ${realtimeReconnectAttempt} scheduled in ${Math.ceil(delayMs / 1000)}s (${reason || "unknown"}).`);
  realtimeReconnectTimer = setTimeout(() => {
    realtimeReconnectTimer = null;
    if (cloudSyncActive && supabaseClient) {
      listenToCloudChanges();
    }
  }, delayMs);
}

function listenToCloudChanges() {
  if (!cloudSyncActive || !supabaseClient) return;
  stopRealtimeReconnect();
  if (realtimeChannel) {
    supabaseClient.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }

  // Supabase Realtime postgres_changes accepts one column filter here; a
  // comma-joined workspace+id expression is parsed as an invalid column and
  // creates a reconnect loop. Filter the compact signal row at the server and
  // enforce workspace isolation in the callback below.
  const realtimeFilter = `id=eq.${CLOUD_SYNC_SIGNAL_ID}`;
  const realtimeSelect = cloudUsesVersionedRpc
    ? ["workspace_id", "id", "sync_version", "updated_by"]
    : ["id", "last_modified"];
  lastRealtimeFilter = realtimeFilter;
  lastRealtimeSelect = realtimeSelect.slice();
  realtimeChannel = supabaseClient
    .channel("rd-accounting-cloud-sync")
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: CLOUD_SYNC_TABLE,
        filter: realtimeFilter,
        select: realtimeSelect
      },
      payload => {
        cloudSyncRecordIncoming("realtime", payload);
        const row = payload.new;
        if (!row) return;
        if (row.workspace_id && String(row.workspace_id) !== String(cloudWorkspaceId)) return;
        if (!realtimeChangeConfirmed) {
          realtimeChangeConfirmed = true;
          startCloudMetadataPolling({ skipInitial: true });
          cloudSyncLog(`Realtime delivery confirmed; cloud watchdog relaxed to ${CLOUD_SYNC_CONFIRMED_REALTIME_POLL_INTERVAL_MS}ms.`);
        }
        if (cloudSyncIsOwnUpdatedByToken(row.updated_by)) return;
        if (row.data && row.data.lastModifiedBy === cloudSyncGetSessionId()) return;
        if (cloudUsesVersionedRpc) cloudSyncVersion = Math.max(cloudSyncVersion, Number(row.sync_version) || 0);
        cloudSyncNoteLegacyLock(row, "realtime");
        scheduleCloudPull("realtime", { legacyOverlap: !cloudUsesVersionedRpc });
      }
    )
      .subscribe(status => {
      if (status === "SUBSCRIBED") {
        realtimeReconnectAttempt = 0;
        // Realtime is healthy; keep focus/visibility and low-frequency summary
        // checks as safety nets for an individually missed event.
        attachCloudFocusCheck();
        // Keep a summary-only watchdog for both deployments. Realtime can lose
        // an individual event while the channel remains subscribed; a 30s
        // confirmed interval heals that gap for only ~110 response bytes/check.
        startCloudMetadataPolling();
        cloudSyncLog(`Realtime subscribed; ${cloudUsesVersionedRpc ? "versioned RPC" : "legacy summary"} watchdog active.`);
        void checkCloudMetadataForChanges("realtime-subscribed");
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        realtimeChangeConfirmed = false;
        updateCloudSyncBadge(false, "Mây: Realtime gián đoạn, đang kiểm tra định kỳ", "#f59e0b");
        startCloudMetadataPolling();
        reconnectRealtimeLater(status);
      }
    });
}

function isCloudSyncActionBusy() {
  return !!manualCloudSyncAction || isPulling || isPushing || !isStartupPullCompleted;
}

function refreshCloudSyncControls() {
  const connected = !!(cloudSyncActive && supabaseClient && isStartupPullCompleted);
  const configBusy = typeof window.isCloudConfigSaveInProgress === "function"
    && window.isCloudConfigSaveInProgress();
  const busy = isCloudSyncActionBusy() || configBusy;
  const forcePullBtn = document.getElementById("btn-force-pull");
  const forcePushBtn = document.getElementById("btn-force-push");
  const manualBtn = document.getElementById("btn-manual-cloud-sync");
  const headerBtn = document.getElementById("btn-cloud-sync-now");
  const saveConfigBtn = document.getElementById("btn-save-cloud-config");

  [forcePullBtn, forcePushBtn].forEach(button => {
    if (!button) return;
    button.style.display = connected ? "inline-flex" : "none";
    button.disabled = busy || !connected;
  });
  [manualBtn, headerBtn].forEach(button => {
    if (!button) return;
    button.disabled = busy || !connected;
    button.setAttribute("aria-disabled", button.disabled ? "true" : "false");
  });
  // Configuration must remain recoverable even when startup/authentication failed.
  if (saveConfigBtn && !configBusy) saveConfigBtn.disabled = false;

  if (typeof window.toggleCloudSyncInputs === "function") {
    window.toggleCloudSyncInputs();
  }
}

function setCloudSyncActionBusy(action) {
  manualCloudSyncAction = action || "";
  const activeButtonId = {
    sync: "btn-manual-cloud-sync",
    pull: "btn-force-pull",
    push: "btn-force-push"
  }[manualCloudSyncAction];
  const busyLabels = {
    sync: "Đang đồng bộ...",
    pull: "Đang tải từ Mây...",
    push: "Đang đẩy lên Mây..."
  };

  if (manualCloudSyncAction) {
    const statusLabels = {
      sync: "Mây: Đang đồng bộ...",
      pull: "Mây: Đang tải dữ liệu...",
      push: "Mây: Đang đẩy dữ liệu..."
    };
    updateCloudSyncBadge(false, statusLabels[manualCloudSyncAction], "#f59e0b");
  }

  ["btn-manual-cloud-sync", "btn-force-pull", "btn-force-push"].forEach(id => {
    const button = document.getElementById(id);
    if (!button) return;
    if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent.trim();
    const isActive = id === activeButtonId;
    button.textContent = isActive ? busyLabels[manualCloudSyncAction] : button.dataset.idleLabel;
    if (isActive) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
  });

  const modal = document.getElementById("modal-cloud-sync");
  if (modal) modal.setAttribute("aria-busy", manualCloudSyncAction ? "true" : "false");
  const enabledInput = document.getElementById("setting-cloud-enabled");
  const configBusy = typeof window.isCloudConfigSaveInProgress === "function"
    && window.isCloudConfigSaveInProgress();
  if (enabledInput) enabledInput.disabled = !!manualCloudSyncAction || configBusy;
  refreshCloudSyncControls();
}

async function confirmCloudSyncAction(message) {
  try {
    return (await showConfirmModal({ title: "Xác nhận đồng bộ", message, confirmText: "Đồng ý", cancelText: "Hủy bỏ", type: "warning" })) === true;
  } catch (err) {
    console.error("[CloudSync] Confirmation failed:", err);
    return false;
  }
}

function canStartManualCloudSync() {
  if (typeof window.isCloudConfigSaveInProgress === "function" && window.isCloudConfigSaveInProgress()) {
    showToast("Vui lòng chờ cấu hình kết nối được lưu xong.", "warning");
    return false;
  }
  if (isCloudSyncActionBusy()) {
    showToast("Một thao tác đồng bộ khác đang chạy. Vui lòng chờ hoàn tất.", "warning");
    return false;
  }
  if (!cloudSyncActive || !supabaseClient) {
    showToast("Ứng dụng chưa kết nối đám mây!", "danger");
    return false;
  }
  if (!isStartupPullCompleted || isPulling || isPushing) {
    showToast("Đám mây đang xử lý một yêu cầu khác. Vui lòng thử lại sau khi hoàn tất.", "warning");
    return false;
  }
  if (isVoucherEntryModalOpen()) {
    showToast("Hãy lưu hoặc đóng phiếu đang nhập trước khi đồng bộ cloud.", "warning");
    return false;
  }
  return true;
}

async function disconnectCloudSync() {
  stopCloudMetadataPolling();
  stopRealtimeReconnect(true);
  stopCloudStartupReconnect(true);
  cloudMetadataCheckInFlight = false;
  cloudMetadataFailureCount = 0;
  cloudMetadataNextAttemptAt = 0;
  realtimeChangeConfirmed = false;
  if (scheduledPullTimer) {
    clearTimeout(scheduledPullTimer);
    scheduledPullTimer = null;
  }
  if (pushRetryTimeout) {
    clearTimeout(pushRetryTimeout);
    pushRetryTimeout = null;
  }
  pushRetryAttempt = 0;
  if (realtimeChannel && supabaseClient) {
    try {
      await Promise.resolve(supabaseClient.removeChannel(realtimeChannel));
    } catch (err) {
      console.warn("[CloudSync] Failed to remove realtime channel:", err);
    }
  }
  realtimeChannel = null;
  supabaseClient = null;
  cloudSyncActive = false;
  cloudWorkspaceId = "00000000-0000-4000-8000-000000000001";
  cloudSyncVersion = 0;
  cloudUsesVersionedRpc = false;
  if (window.cloudWriteGate) window.cloudWriteGate.setStatus("read-only", "Cloud đã ngắt kết nối; thay đổi mới sẽ chờ trong hàng đợi nền.");
  cloudSyncResetCloudBaseline();
  isStartupPullCompleted = true;
  pullPending = false;
  pendingPullOptions = null;
  pushPending = false;
  deferredCloudPull = false;
  setCloudSyncActionBusy("");
  updateCloudSyncBadge(false, "Mây: Tắt", "#64748b");
  hideStartupOverlay();
  return true;
}

async function initCloudSync() {
  if (window.cloudWriteGate) window.cloudWriteGate.setStatus("connecting", "Đang kết nối và xác thực cloud.");
  if (!cloudSyncSettings.enabled) {
    await disconnectCloudSync();
    return false;
  }

  if (!cloudSyncSettings.supabaseUrl || !cloudSyncSettings.supabaseAnonKey) {
    stopCloudStartupReconnect(true);
    cloudSyncActive = false;
    supabaseClient = null;
    isStartupPullCompleted = true;
    refreshCloudSyncControls();
    updateCloudSyncBadge(false, "Mây: Chưa cấu hình", "#ef4444");
    hideStartupOverlay();
    return false;
  }

  if (typeof supabase === "undefined" || !supabase.createClient) {
    stopCloudStartupReconnect(true);
    cloudSyncActive = false;
    supabaseClient = null;
    isStartupPullCompleted = true;
    refreshCloudSyncControls();
    updateCloudSyncBadge(false, "Mây: Không có mạng", "#ef4444");
    hideStartupOverlay();
    return false;
  }

  return startSupabaseClient();
}

async function startSupabaseClient() {
  if (cloudStartupConnectPromise) return cloudStartupConnectPromise;
  cloudStartupConnectPromise = cloudSyncStartSupabaseClientAttempt();
  try {
    return await cloudStartupConnectPromise;
  } finally {
    cloudStartupConnectPromise = null;
  }
}

function stopCloudStartupReconnect(resetAttempt = false) {
  if (cloudStartupReconnectTimer) {
    clearTimeout(cloudStartupReconnectTimer);
    cloudStartupReconnectTimer = null;
  }
  if (resetAttempt) cloudStartupReconnectAttempt = 0;
}

function scheduleCloudStartupReconnect(error) {
  if (
    cloudStartupReconnectTimer ||
    !cloudSyncSettings.enabled ||
    !cloudSyncSettings.supabaseUrl ||
    !cloudSyncSettings.supabaseAnonKey ||
    typeof supabase === "undefined" ||
    !supabase.createClient ||
    !cloudSyncShouldRetryRequestError(error)
  ) return 0;

  cloudStartupReconnectAttempt += 1;
  const delayMs = cloudSyncGetBackoffDelayMs(
    cloudStartupReconnectAttempt,
    CLOUD_SYNC_STARTUP_RECONNECT_BASE_MS
  );
  cloudStartupReconnectTimer = setTimeout(() => {
    cloudStartupReconnectTimer = null;
    if (cloudSyncSettings.enabled) void startSupabaseClient();
  }, delayMs);
  cloudSyncLog(`Startup reconnect ${cloudStartupReconnectAttempt} scheduled in ${Math.ceil(delayMs / 1000)}s.`);
  return delayMs;
}

function getCloudRecoveryState() {
  return {
    startupConnectInFlight: !!cloudStartupConnectPromise,
    startupReconnectScheduled: !!cloudStartupReconnectTimer,
    startupReconnectAttempt: cloudStartupReconnectAttempt,
    pushRetryScheduled: !!pushRetryTimeout,
    pushRetryAttempt,
    realtimeReconnectScheduled: !!realtimeReconnectTimer,
    realtimeReconnectAttempt,
    metadataCheckInFlight: cloudMetadataCheckInFlight,
    metadataFailureCount: cloudMetadataFailureCount,
    metadataNextAttemptAt: cloudMetadataNextAttemptAt
  };
}

async function cloudSyncStartSupabaseClientAttempt() {
  try {
    Object.assign(cloudSyncStartupMetrics, {
      active: true,
      connectStartedAt: Date.now(),
      pullStartedAt: 0,
      completedAt: 0,
      connectMs: 0,
      pullMs: 0,
      mode: "",
      checkpoint: 0,
      snapshotPages: 0,
      snapshotRows: 0,
      deltaPages: 0,
      deltaRows: 0,
      ok: false,
      error: ""
    });
    stopCloudMetadataPolling();
    stopRealtimeReconnect(true);
    cloudMetadataCheckInFlight = false;
    cloudMetadataFailureCount = 0;
    cloudMetadataNextAttemptAt = 0;
    realtimeChangeConfirmed = false;
    lastRealtimeFilter = "";
    lastRealtimeSelect = [];
    if (scheduledPullTimer) {
      clearTimeout(scheduledPullTimer);
      scheduledPullTimer = null;
    }
    if (pushRetryTimeout) {
      clearTimeout(pushRetryTimeout);
      pushRetryTimeout = null;
    }
    pushRetryAttempt = 0;
    pullPending = false;
    pendingPullOptions = null;
    pushPending = false;
    deferredCloudPull = false;
    deferredCloudPullReason = "";
    if (realtimeChannel && supabaseClient) {
      supabaseClient.removeChannel(realtimeChannel);
      realtimeChannel = null;
    }

    cloudSyncActive = false;
    isStartupPullCompleted = false;
    // A snapshot/checkpoint belongs to one specific cloud dataset. Reconnecting
    // (especially after changing the Supabase URL/project) must establish a new
    // complete baseline before computeDelta is allowed to compare local rows.
    cloudSyncResetCloudBaseline();
    refreshCloudSyncControls();
    updateCloudSyncBadge(false, "Mây: Đang kết nối...", "#f59e0b");
    supabaseClient = supabase.createClient(cloudSyncSettings.supabaseUrl, cloudSyncSettings.supabaseAnonKey);
    await cloudSyncAuthenticateAndBootstrap();
    if (cloudSyncGetStoredDatasetIdentity() !== cloudSyncGetDatasetIdentity()) {
      persistLastPulledCloudTs(0);
      cloudSyncResetCloudBaseline();
      cloudSyncLog("Cloud dataset changed or is not yet verified; one full baseline pull is required.");
    } else {
      cloudSyncRestoreBaselineFromConfirmedCache();
    }
    cloudSyncActive = true;

    const startupSucceeded = await pullFromCloudOnStartup();
    if (!startupSucceeded) throw new Error("Không thể tải dữ liệu cloud khi khởi tạo.");
    listenToCloudChanges();
    startCloudMetadataPolling();
    refreshCloudSyncControls();
    cloudSyncSetWriteReady("Cloud đã sẵn sàng.");
    stopCloudStartupReconnect(true);
    return true;
  } catch (err) {
    const errorSummary = cloudSyncErrorSummary(err);
    console.error(`[CloudSync] Init failed: ${errorSummary}`);
    if (typeof addErrorLog === "function") addErrorLog("CloudSync.init", errorSummary);
    cloudSyncActive = false;
    supabaseClient = null;
    isStartupPullCompleted = true;
    stopCloudMetadataPolling();
    stopRealtimeReconnect(true);
    refreshCloudSyncControls();
    const retryDelayMs = scheduleCloudStartupReconnect(err);
    updateCloudSyncBadge(
      false,
      retryDelayMs ? "Mây: Tạm gián đoạn, sẽ tự kết nối lại" : "Mây: Lỗi khởi tạo",
      retryDelayMs ? "#f59e0b" : "#ef4444"
    );
    if (window.cloudWriteGate) {
      window.cloudWriteGate.setStatus(
        retryDelayMs ? "read-only" : "error",
        retryDelayMs
          ? `Cloud tạm gián đoạn; dữ liệu vẫn lưu trên máy và sẽ tự kết nối lại sau khoảng ${Math.ceil(retryDelayMs / 1000)} giây.`
          : `Không thể xác thực hoặc tải dữ liệu cloud: ${errorSummary}`
      );
    }
    cloudSyncStartupMetrics.completedAt = Date.now();
    cloudSyncStartupMetrics.connectMs = cloudSyncStartupMetrics.completedAt - cloudSyncStartupMetrics.connectStartedAt;
    cloudSyncStartupMetrics.ok = false;
    cloudSyncStartupMetrics.error = errorSummary;
    cloudSyncStartupMetrics.active = false;
    hideStartupOverlay();
    return false;
  }
}

async function forcePushToCloud() {
  if (!canStartManualCloudSync()) return false;
  if (!(await confirmCloudSyncAction("Bạn có chắc muốn ĐẨY dữ liệu cục bộ hiện tại lên đám mây? Thao tác này có thể cập nhật dữ liệu đang được các máy khác sử dụng."))) {
    return false;
  }

  setCloudSyncActionBusy("push");
  try {
    state._lastModified = Date.now();
    const success = await pushToCloud();
    if (success) {
      showToast("Đã đẩy dữ liệu lên đám mây thành công.", "success");
      return true;
    }
    showToast("Đẩy dữ liệu lên đám mây thất bại. Hệ thống sẽ tự động thử lại.", "danger");
    return false;
  } catch (err) {
    showToast("Lỗi đẩy dữ liệu lên đám mây: " + err.message, "danger");
    return false;
  } finally {
    setCloudSyncActionBusy("");
  }
}

async function forcePullFromCloud() {
  if (!canStartManualCloudSync()) return false;
  if (!(await confirmCloudSyncAction("Bạn có chắc muốn TẢI TOÀN BỘ dữ liệu từ đám mây và hợp nhất vào máy này? Dữ liệu cục bộ cũ hơn có thể được thay thế."))) {
    return false;
  }

  setCloudSyncActionBusy("pull");
  try {
    const success = await pullAndMergeFromCloud({ reason: "manual-full", forceFull: true, force: true });
    if (success) {
      showToast("Đã tải và hợp nhất dữ liệu từ đám mây.", "success");
      return true;
    }
    showToast("Chưa thể tải dữ liệu từ đám mây lúc này.", "warning");
    return false;
  } catch (err) {
    showToast("Lỗi tải dữ liệu từ đám mây: " + err.message, "danger");
    return false;
  } finally {
    setCloudSyncActionBusy("");
  }
}

async function manualIncrementalSync() {
  if (!canStartManualCloudSync()) return false;

  setCloudSyncActionBusy("sync");
  try {
    // Manual incremental sync must remain incremental when the cloud is already
    // current. Users can still request an explicit full reconcile separately.
    const pullSucceeded = await pullAndMergeFromCloud({ reason: "manual", force: true });
    if (!pullSucceeded) {
      showToast("Chưa thể tải thay đổi từ đám mây lúc này.", "warning");
      return false;
    }

    // A manual sync is explicitly two-way: pull/merge first so we never push
    // over a newer cloud snapshot, then upload any surviving local changes.
    const pushSucceeded = await pushToCloud();
    if (pushSucceeded) {
      showToast("Đồng bộ đám mây thành công.", "success");
      return true;
    }
    showToast("Đã tải dữ liệu nhưng chưa thể đẩy thay đổi cục bộ lên đám mây.", "warning");
    return false;
  } catch (err) {
    showToast("Lỗi đồng bộ đám mây: " + err.message, "danger");
    return false;
  } finally {
    setCloudSyncActionBusy("");
  }
}

function updateCloudSyncBadge(connected, text, color = "#64748b") {
  const badge = document.getElementById("cloud-sync-badge");
  const icon = document.getElementById("cloud-sync-icon");
  const textEl = document.getElementById("cloud-sync-status-text");
  const glyph = document.getElementById("cloud-sync-status-glyph");
  const modalStatus = document.getElementById("cloud-sync-modal-status-text");
  const modalStatusPanel = document.getElementById("cloud-sync-modal-status");

  if (!badge || !icon || !textEl) return;

  const statusText = String(text || "");
  badge.title = statusText;
  badge.setAttribute("aria-label", statusText);

  badge.classList.remove("sync-offline", "sync-active", "sync-syncing", "sync-error");
  icon.style.color = "";

  const lower = statusText.toLowerCase();
  const isSyncing = ["dang", "tai", "day", "quet", "cho", "đang", "tải", "đẩy", "quét", "chờ"]
    .some(token => lower.includes(token));
  const isError = color === "#ef4444" || lower.includes("loi") || lower.includes("lỗi") || lower.includes("error");
  const statusState = isError ? "error" : (isSyncing ? "syncing" : (connected ? "active" : "offline"));
  // Lần đồng bộ thành công gần nhất: hiện giờ trên chip ("Đã đồng bộ 09:42").
  if (statusState === "active") window.lastSuccessfulSyncAt = Date.now();
  const syncedAt = window.lastSuccessfulSyncAt
    ? new Date(window.lastSuccessfulSyncAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
    : "";
  textEl.textContent = statusState === "active"
    ? (syncedAt ? `Đã đồng bộ ${syncedAt}` : "Đã đồng bộ")
    : (statusState === "syncing" ? "Đang đồng bộ" : (statusState === "error" ? "Lỗi đồng bộ" : "Ngoại tuyến"));

  if (modalStatus) modalStatus.textContent = statusText;
  if (modalStatusPanel) modalStatusPanel.dataset.state = statusState;

  if (isError) {
    badge.classList.add("sync-error");
  } else if (isSyncing) {
    badge.classList.add("sync-syncing");
  } else if (connected) {
    badge.classList.add("sync-active");
  } else {
    badge.classList.add("sync-offline");
  }

  if (glyph) {
    glyph.style.display = (connected || isSyncing || isError) ? "block" : "none";
  }

  const refreshIcon = document.getElementById("cloud-sync-refresh-icon");
  if (refreshIcon) {
    if (isSyncing) {
      refreshIcon.classList.add("spinning");
    } else {
      refreshIcon.classList.remove("spinning");
    }
  }
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseVoucherSequenceNumber(voucherId, prefix) {
  const match = String(voucherId || "").match(new RegExp(`^${escapeRegExp(prefix)}(\\d+)$`, "i"));
  return match ? Number(match[1]) || 0 : 0;
}

function formatVoucherSequenceId(prefix, number, padLength = 0) {
  const raw = String(Math.max(0, Number(number) || 0));
  return `${prefix}${padLength > 0 ? raw.padStart(padLength, "0") : raw}`;
}

function getNextStringBoundary(value) {
  const chars = Array.from(String(value || ""));
  if (chars.length === 0) return "";
  const last = chars.pop();
  return `${chars.join("")}${String.fromCodePoint(last.codePointAt(0) + 1)}`;
}

function getMaxVoucherSequenceFromRows(rows, prefix, rowPrefix = "v_") {
  let maxNum = 0;
  const cloudPrefix = `${rowPrefix}${prefix}`;
  const isLockRow = rowPrefix.startsWith("lock_");
  const now = Date.now();
  (rows || []).forEach(row => {
    const id = typeof row === "string" ? row : row && row.id;
    if (!id || !String(id).startsWith(cloudPrefix)) return;
    if (isLockRow && row && Number(row.last_modified) > 0 && now - Number(row.last_modified) > 15 * 60 * 1000) return;
    const rawVoucherId = String(id).slice(rowPrefix.length);
    maxNum = Math.max(maxNum, parseVoucherSequenceNumber(rawVoucherId, prefix));
  });
  return maxNum;
}

function getMaxTombstonedVoucherSequence(prefix) {
  let maxNum = 0;
  const consider = rawId => {
    if (!rawId) return;
    maxNum = Math.max(maxNum, parseVoucherSequenceNumber(String(rawId), prefix));
  };
  (state.deletedIds || []).forEach(consider);
  (state.deletedCloudKeys || []).forEach(key => {
    const normalized = cloudSyncNormalizeDeletedCloudKey(key);
    if (!normalized.startsWith("v_")) return;
    consider(normalized.slice(2));
  });
  return maxNum;
}

function getMaxLocalVoucherSequence(prefix, excludeId = null) {
  let maxNum = 0;
  (state.vouchers || []).forEach(v => {
    if (!v || !v.id || (excludeId && String(v.id).toLowerCase() === String(excludeId).toLowerCase())) return;
    maxNum = Math.max(maxNum, parseVoucherSequenceNumber(v.id, prefix));
  });
  // Bỏ qua ID đã tombstone để không tái sử dụng số vừa xoá (offline / trước
  // khi cloud max sẵn sàng) — tránh merge/tombstone stale xoá đơn mới.
  maxNum = Math.max(maxNum, getMaxTombstonedVoucherSequence(prefix));
  return maxNum;
}

async function fetchCloudMaxVoucherSequence(prefix, options = {}) {
  const client = options.client || supabaseClient;
  const rowPrefix = options.rowPrefix || "v_";
  if (!client || !prefix) return 0;
  const lower = `${rowPrefix}${prefix}`;
  const upper = getNextStringBoundary(lower);
  const pageSize = options.pageSize || 1000;
  let from = 0;
  let maxNum = 0;

  if (cloudUsesVersionedRpc) {
    let afterId = null;
    for (let page = 0; page < 30; page++) {
      const { data, error } = await cloudSyncReadWithRetry(
        () => cloudSyncRpc(client, "rd_ids_by_prefix", {
          p_workspace_id: cloudWorkspaceId,
          p_prefix: lower,
          p_after_id: afterId,
          p_limit: pageSize
        }),
        `voucher id prefix ${lower} page ${page + 1}`,
        { attempts: 6, timeoutMs: 20000 }
      );
      if (error) throw error;
      maxNum = Math.max(maxNum, getMaxVoucherSequenceFromRows(data || [], prefix, rowPrefix));
      if (!data || data.length < pageSize) break;
      afterId = data[data.length - 1].id;
    }
    return maxNum;
  }

  for (let page = 0; page < 30; page++) {
    const { data, error } = await cloudSyncReadWithRetry(
      () => {
        let query = client.from(CLOUD_SYNC_TABLE).select("id, last_modified").gte("id", lower);
        if (upper) query = query.lt("id", upper);
        if (rowPrefix.startsWith("lock_")) {
          query = query.gte("last_modified", Date.now() - 15 * 60 * 1000);
        }
        return query.order("id").range(from, from + pageSize - 1);
      },
      `voucher id prefix ${lower} page ${page + 1}`,
      { attempts: 6, timeoutMs: 20000 }
    );
    if (error) throw error;
    maxNum = Math.max(maxNum, getMaxVoucherSequenceFromRows(data || [], prefix, rowPrefix));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }

  return maxNum;
}

async function fetchCloudMaxVoucherSequenceForPrefixes(prefixes, options = {}) {
  let maxNum = 0;
  for (const prefix of Array.from(new Set((prefixes || []).filter(Boolean)))) {
    maxNum = Math.max(maxNum, await fetchCloudMaxVoucherSequence(prefix, options));
  }
  return maxNum;
}

function isCloudDuplicateKeyError(error) {
  return !!error && (error.code === "23505" || String(error.message || "").toLowerCase().includes("duplicate"));
}

async function tryReserveCloudVoucherId(voucherId, options = {}) {
  const client = options.client || supabaseClient;
  const rowPrefix = options.rowPrefix || "v_";
  if (!client || !voucherId) return true;
  const now = Date.now();
  const lockId = `lock_${rowPrefix}${voucherId}`;
  if (cloudUsesVersionedRpc) {
    const updatedBy = cloudSyncGetUpdatedByToken();
    const { data, error } = await cloudSyncReadWithRetry(
      () => cloudSyncRpc(client, "rd_reserve_voucher_id", {
        p_workspace_id: cloudWorkspaceId,
        p_lock_id: lockId,
        p_data: { voucherId, rowPrefix, reservedBy: cloudSyncGetSessionId(), reservedAt: now },
        p_updated_by: updatedBy
      }),
      `voucher id reservation ${voucherId}`,
      { attempts: 6, timeoutMs: 20000 }
    );
    if (error) throw error;
    cloudSyncVersion = Math.max(cloudSyncVersion, Number(data && data.sync_version) || 0);
    return !!(data && data.reserved);
  }
  const { error } = await cloudSyncReadWithRetry(
    () => client.from(CLOUD_SYNC_TABLE).insert({
      id: lockId,
      data: { voucherId, rowPrefix, reservedBy: cloudSyncGetSessionId(), reservedAt: now },
      last_modified: now,
      is_syncing: false,
      updated_at: new Date().toISOString()
    }),
    `voucher id reservation ${voucherId}`,
    { attempts: 6, timeoutMs: 20000 }
  );
  if (!error) return true;
  if (isCloudDuplicateKeyError(error)) return false;
  throw error;
}

async function getCloudSafeVoucherId(options = {}) {
  const prefix = options.prefix || "";
  if (!prefix) throw new Error("Missing voucher prefix");
  const prefixes = options.prefixes && options.prefixes.length ? options.prefixes : [prefix];
  const editingId = options.editingId || null;
  const rowPrefix = options.rowPrefix || "v_";
  const padLength = options.padLength || 0;
  const fallbackBase = Number(options.fallbackBase) || 0;

  const localMax = Math.max(...prefixes.map(p => getMaxLocalVoucherSequence(p, editingId)), 0);
  const shouldUseCloud = cloudSyncActive && supabaseClient;
  const cloudMax = shouldUseCloud ? await fetchCloudMaxVoucherSequenceForPrefixes(prefixes, { rowPrefix }) : 0;
  const lockMax = shouldUseCloud ? await fetchCloudMaxVoucherSequenceForPrefixes(prefixes, { rowPrefix: `lock_${rowPrefix}` }) : 0;
  let candidateNumber = Math.max(localMax, cloudMax, lockMax, fallbackBase) + 1;
  let candidateId = formatVoucherSequenceId(prefix, candidateNumber, padLength);

  if (!shouldUseCloud || options.reserveCloud === false) return candidateId;

  for (let attempt = 0; attempt < 25; attempt++) {
    if (await tryReserveCloudVoucherId(candidateId, { rowPrefix })) return candidateId;
    candidateNumber += 1;
    candidateId = formatVoucherSequenceId(prefix, candidateNumber, padLength);
  }

  throw new Error(`Cannot reserve voucher id for ${prefix}.`);
}

async function ensureCloudSafeVoucherIdForSave(options = {}) {
  const currentId = options.currentId || "";
  const editingId = options.editingId || null;
  if (editingId && String(currentId).toLowerCase() === String(editingId).toLowerCase()) return currentId;
  const safeId = await getCloudSafeVoucherId(options);
  if (safeId && safeId !== currentId && options.inputEl) options.inputEl.value = safeId;
  return safeId;
}

// id-existence probe for the rescue path. The chunks are independent reads
// unioned into one Set, so they neither order nor depend on each other: a
// first push of ~21k rows used to pay 209 sequential round trips here, which
// cost more latency than the transactions it was preparing. They now run a
// bounded number at a time, and the versioned branch carries more ids per
// chunk than the legacy one can fit in a URL.
async function fetchExistingCloudIdsByKeysFromClient(client, keys) {
  const existing = new Set();
  const uniqueKeys = Array.from(new Set((keys || []).filter(Boolean)));
  const chunkSize = cloudUsesVersionedRpc
    ? CLOUD_SYNC_FIND_IDS_CHUNK_SIZE
    : CLOUD_SYNC_FIND_IDS_LEGACY_CHUNK_SIZE;
  const chunks = [];
  for (let i = 0; i < uniqueKeys.length; i += chunkSize) {
    chunks.push(uniqueKeys.slice(i, i + chunkSize));
  }

  for (let wave = 0; wave < chunks.length; wave += CLOUD_SYNC_FIND_IDS_CONCURRENCY) {
    const inFlight = chunks.slice(wave, wave + CLOUD_SYNC_FIND_IDS_CONCURRENCY).map((batch, offset) =>
      cloudSyncReadWithRetry(
        () => cloudUsesVersionedRpc
          ? cloudSyncRpc(client, "rd_find_ids", { p_workspace_id: cloudWorkspaceId, p_ids: batch })
          : client.from(CLOUD_SYNC_TABLE).select("id").in("id", batch),
        `existing cloud ids batch ${wave + offset + 1}`,
        { attempts: 4, timeoutMs: 20000 }
      )
    );
    const results = await Promise.all(inFlight);
    results.forEach(({ data, error }) => {
      if (error) throw error;
      (data || []).forEach(row => row && row.id && existing.add(row.id));
    });
  }
  return existing;
}

window.initCloudSync = initCloudSync;
window.pushToCloud = pushToCloud;
window.trackDeletedIds = trackDeletedIds;
window.rollbackTrackedDeletedIds = rollbackTrackedDeletedIds;
window.forcePullFromCloud = forcePullFromCloud;
window.forcePushToCloud = forcePushToCloud;
window.manualIncrementalSync = manualIncrementalSync;
window.updateCloudSyncBadge = updateCloudSyncBadge;
window.flushDeferredCloudSync = flushDeferredCloudSync;
window.isVoucherEntryModalOpen = isVoucherEntryModalOpen;
window.getCloudSafeVoucherId = getCloudSafeVoucherId;
window.ensureCloudSafeVoucherIdForSave = ensureCloudSafeVoucherIdForSave;
window.getMaxLocalVoucherSequence = getMaxLocalVoucherSequence;
window.__cloudSyncInternals__ = {
  cloudSyncStateFromRows,
  cloudSyncFetchAllRows,
  cloudSyncFetchRowsSince,
  listenToCloudChanges,
  startCloudMetadataPolling,
  stopCloudMetadataPolling,
  cloudSyncGetUpdatedByToken,
  cloudSyncIsOwnUpdatedByToken,
  setCloudSyncEgressMetricsEnabled,
  resetCloudSyncEgressMetrics,
  getCloudSyncEgressMetrics,
  cloudSyncQuotePostgrestLogicValue,
  CLOUD_SYNC_TRANSACTION_BATCH_SIZE,
  CLOUD_SYNC_PAGE_SIZE,
  CLOUD_SYNC_FULL_MAX_PAGES,
  CLOUD_SYNC_DELTA_MAX_PAGES,
  cloudSyncEntityNeedsPush,
  cloudSyncUserFieldDiff,
  cloudSyncIsUserOwnedField,
  cloudSyncFindEqualStampDivergence,
  mergeStates,
  cloudSyncMergeStatesCore,
  computeDelta,
  getStoredLastPulledCloudTs,
  persistLastPulledCloudTs,
  getPullCheckpointTs,
  getStartupPullCheckpointTs,
  getLegacyStartupCheckpointTs,
  isCloudSyncLockActive,
  checkCloudMetadataForChanges,
  getCloudSafeVoucherId,
  ensureCloudSafeVoucherIdForSave,
  getMaxVoucherSequenceFromRows,
  fetchExistingCloudIdsByKeysFromClient,
  cloudSyncRescueLocalOnlyItems,
  cloudSyncReconcileStaleDeletionMarkers,
  cloudSyncFetchRowsByKeys,
  cloudSyncPruneStaleLocalOnlyItems,
  cloudSyncPrePullBeforePush,
  cloudSyncGetRescueCandidateKeys,
  cloudSyncGetCloudKeysFromCompleteSnapshot,
  scheduleCloudPull,
  cloudSyncGetDeletedIdsByState,
  cloudSyncNormalizeDeletedCloudKey,
  cloudSyncMakeTombstoneRow,
  cloudSyncMakeSignalRow,
  cloudSyncBuildTransactionBatches,
  cloudSyncMetadataDiffers,
  cloudSyncEnsureMetadataRow,
  cloudSyncApplyPushToLastSyncState,
  cloudSyncShouldUseFullPull,
  cloudSyncGetDatasetIdentity,
  cloudSyncRestoreBaselineFromConfirmedCache,
  cloudSyncResetCloudBaseline,
  cloudSyncGetPendingWriteManifest,
  cloudSyncCapturePendingWriteManifest,
  cloudSyncClearPendingLocalWrite,
  cloudSyncShouldRetryRequestError,
  cloudSyncErrorSummary,
  cloudSyncGetBackoffDelayMs,
  scheduleCloudStartupReconnect,
  stopCloudStartupReconnect,
  getCloudRecoveryState,
  queuePendingPull,
  takePendingPullOptions
};
