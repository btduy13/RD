'use strict';
// Needs --online. Waits until this station has finished its startup sync, then reads the whole cloud dataset again with
// the app's own reader (cloudSyncFetchAllRows + cloudSyncStateFromRows) and compares it with the local state:
// every voucher, product and partner the cloud holds must be here and nothing extra may be here (fails otherwise).
// Field differences and equal-stamp user-field divergence are reported. Run it on a copy of a real station's DB
// (incremental pull) and on an emptied copy (full pull, a new machine).
const KINDS = ['vouchers', 'products', 'partners'];

module.exports = async (qc) => {
  const t0 = Date.now();
  const quiet = `typeof isStartupPullCompleted !== 'undefined' && isStartupPullCompleted && !isPulling && !isPushing && !pushPending && !pullPending
    && !localStorage.getItem('rd_accounting_cloud_push_pending') && cloudWriteGate.getStatus().status === 'ready'`;
  let settled = false;
  for (let i = 0; i < 1200 && !settled; i++) {
    settled = await qc.js(`Boolean(${quiet})`).catch(() => false);
    if (!settled) await qc.wait(500);
  }
  if (!settled) throw new Error(`station did not finish its startup sync in 10 min: ${await qc.js(`JSON.stringify(cloudWriteGate.getStatus())`).catch(e => e.message)}`);
  const syncedMs = Date.now() - t0;

  const result = await qc.js(`(async () => {
    const t = performance.now();
    const rows = await cloudSyncFetchAllRows();
    const fetchMs = Math.round(performance.now() - t);
    const cloud = cloudSyncStateFromRows(rows).state;
    const kinds = {};
    for (const key of ${JSON.stringify(KINDS)}) {
      const local = new Map((state[key] || []).map(x => [String(x.id), x]));
      const remote = new Map((cloud[key] || []).map(x => [String(x.id), x]));
      const missing = [...remote.keys()].filter(id => !local.has(id));
      const extra = [...local.keys()].filter(id => !remote.has(id));
      const differ = [...remote.keys()].filter(id => local.has(id) && !cloudSyncEntityContentEqual(remote.get(id), local.get(id)));
      // Which top-level fields differ, counted over all differing entities, with one example id per field.
      const fields = {};
      for (const id of differ) {
        const a = JSON.parse(JSON.stringify(remote.get(id))), b = JSON.parse(JSON.stringify(local.get(id)));
        for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) {
          if (f.charAt(0) === '_' || cloudSyncStableStringify(a[f]) === cloudSyncStableStringify(b[f])) continue;
          const short = v => { const s = cloudSyncStableStringify(v); return s === undefined ? 'undefined' : s.slice(0, 160); };
          const row = fields[f] = fields[f] || { count: 0, example: id, cloud: short(a[f]), local: short(b[f]), sub: {},
            stamps: { cloud: a._updatedAt ?? null, local: b._updatedAt ?? null, cloudBy: a.lastModifiedBy ?? null, localBy: b.lastModifiedBy ?? null } };
          row.count++;
          // For line arrays (items, entries): which line fields differ.
          if (Array.isArray(a[f]) && Array.isArray(b[f])) {
            a[f].forEach((line, i) => {
              const other = b[f][i] || {};
              Object.keys({ ...(line || {}), ...other }).forEach(sf => {
                if (cloudSyncStableStringify((line || {})[sf]) !== cloudSyncStableStringify(other[sf])) row.sub[sf] = (row.sub[sf] || 0) + 1;
              });
            });
          }
        }
      }
      kinds[key] = { cloud: remote.size, local: local.size, missing: missing.length, extra: extra.length, differ: differ.length, fields,
        sample: { missing: missing.slice(0, 10), extra: extra.slice(0, 10), differ: differ.slice(0, 10) } };
    }
    // Same-stamp disagreements: the content differs but neither side's _updatedAt is newer, so no station will ever push it.
    for (const key of ${JSON.stringify(KINDS)}) {
      const local = new Map((state[key] || []).map(x => [String(x.id), x]));
      let same = 0, localNewer = 0, cloudNewer = 0;
      for (const r of (cloud[key] || [])) {
        const l = local.get(String(r.id));
        if (!l || cloudSyncEntityContentEqual(r, l)) continue;
        const a = Number(r._updatedAt) || 0, b = Number(l._updatedAt) || 0;
        if (a === b) same++; else if (b > a) localNewer++; else cloudNewer++;
      }
      kinds[key].stampOrder = { same, localNewer, cloudNewer };
    }
    // User-owned fields that differ at an equal stamp: data that lives on one machine only (derived fields excluded).
    const divergence = typeof cloudSyncFindEqualStampDivergence === 'function'
      ? cloudSyncFindEqualStampDivergence(cloud, state, { sampleLimit: 10 }) : null;
    return { rows: rows.length, fetchMs, kinds, divergence, startup: typeof cloudSyncStartupMetrics !== 'undefined' ? cloudSyncStartupMetrics : null };
  })()`, 600000);

  // A missing or extra entity is lost data and fails the run. Content differences are reported, not failed: derived
  // fields legitimately differ per machine, and equal-stamp user-field divergence is listed in result.divergence for
  // a person to resolve.
  const bad = KINDS.filter(k => result.kinds[k].missing || result.kinds[k].extra);
  const out = { syncedMs, ...result };
  if (bad.length) {
    const err = new Error(`entities missing or extra in ${bad.join(', ')} (rows ${result.rows}): ${JSON.stringify(bad.map(k => [k, result.kinds[k]]))}`);
    err.result = out;
    throw err;
  }
  return out;
};
