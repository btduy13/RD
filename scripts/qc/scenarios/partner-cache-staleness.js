'use strict';
// Guard for the partner lookup tables that are memoized on (array reference, array length):
// getPartnerForVoucher / getPartnerByExactId in js/utils.js, and createVoucherPartnerResolver
// in js/core/accounting-engine.js.
//
// Those keys cannot see a partner that was edited in place while the array kept its identity and
// its length, so every such writer has to call invalidatePartnerCache() itself. This scenario
// mutates the catalogue the way the app's own writers do and, after each mutation, compares the
// memoized answer with the answer the same code gives once the caches are dropped. They must be
// equal.
//
// Not everything in those tables can go stale, and the difference decides what is worth testing.
// partnerCacheById and partnerCacheByExactId store references to the objects in state.partners, so
// editing a field in place is visible through the cached reference. What goes stale is the derived
// data: partnerCacheByName, keyed on the lowercased name, and the resolver's duplicate-name count.
// After a rename with no invalidation the old name still resolves and the new name misses, so a
// voucher that names its partner instead of giving an id binds to nobody. That is what "DIFFER" on
// the byName field means.
//
// Read-only against the database: nothing here calls saveState, and every mutation is undone
// before the next case runs.
//   ... --scenario scripts/qc/scenarios/partner-cache-staleness.js

const LOGIN = `(async () => {
  const u = (state.users || []).find(x => x.role === 'admin') || { username: 'admin', name: 'QC', role: 'admin' };
  if (typeof completeLogin === 'function') await completeLogin(u);
  const lo = document.getElementById('login-overlay'); if (lo) lo.style.display = 'none';
  document.querySelectorAll('.toast').forEach(t => t.remove());
})()`;

// What can actually go stale, and what cannot.
//
// partnerCacheById and partnerCacheByExactId hold REFERENCES to the objects in state.partners, so
// editing a field of a partner in place is visible through the cached reference: no staleness is
// possible there, whatever the cache keys say. Two derived things are copies, and those do go stale:
// partnerCacheByName, keyed on the lowercased name, and the resolver's duplicate-name count. After a
// rename with no invalidation the old name still resolves and the new name does not.
//
// So the fingerprint resolves each watched voucher by NAME as well as by id. byName is the part that
// detects a stale rename; ids and debts cover a replaced element, which hands back the wrong object.
const FINGERPRINT = `(() => {
  const resolve = createVoucherPartnerResolver(state.partners);
  const ids = (state.vouchers || []).map(v => resolve(v)).join('|');
  let debts = '';
  try {
    debts = JSON.stringify(typeof calculatePartnerDebts === 'function' ? calculatePartnerDebts() : null);
  } catch (e) { debts = 'ERR:' + e.message; }
  const watched = window.__qcWatchedVouchers || [];
  const names = watched.map(v => (typeof getPartnerNameForVoucher === 'function' ? getPartnerNameForVoucher(v) : '')).join('|');
  // Look the partner up by the name it carries RIGHT NOW, with no id to fall back on.
  const live = state.partners[window.__qcTargetIdx];
  const liveName = live ? String(live.name || '') : '';
  const hit = getPartnerForVoucher({ partnerId: '', partnerName: liveName }, { strict: true });
  const byName = liveName + ' => ' + (hit ? String(hit.id) : 'MISS');
  return { ids, debts, names, byName, watchedCount: watched.length };
})()`;

// Pick a partner that vouchers actually point at, so a rename of it is visible in the fingerprint.
// Without this the control case mutates a partner nothing reads and the whole scenario passes vacuously.
const PICK_TARGET = `(() => {
  const counts = new Map();
  for (const v of (state.vouchers || [])) {
    const pid = v && v.partnerId != null ? String(v.partnerId).trim() : '';
    if (pid) counts.set(pid, (counts.get(pid) || 0) + 1);
  }
  let bestId = null, bestN = 0;
  for (const [pid, n] of counts) if (n > bestN && state.partners.some(p => String(p.id) === pid)) { bestId = pid; bestN = n; }
  const idx = state.partners.findIndex(p => String(p.id) === bestId);
  window.__qcTargetIdx = idx;
  window.__qcWatchedVouchers = (state.vouchers || []).filter(v => v && String(v.partnerId).trim() === bestId);
  return { targetId: bestId, targetIdx: idx, vouchersPointingAtIt: bestN,
    targetName: idx >= 0 ? state.partners[idx].name : null };
})()`;

// Every case mutates the one partner PICK_TARGET chose, so every case is visible to the fingerprint.
const CASES = [
  {
    name: 'rename in place, with invalidatePartnerCache',
    mutate: `(() => {
      const p = state.partners[window.__qcTargetIdx];
      window.__qcUndo = { p, name: p.name };
      p.name = 'QC ĐỔI TÊN ' + p.name;
      invalidatePartnerCache();
    })()`,
    undo: `(() => { window.__qcUndo.p.name = window.__qcUndo.name; invalidatePartnerCache(); })()`
  },
  {
    name: 'rename in place, no invalidate (the shape a writer must never have)',
    mutate: `(() => {
      const p = state.partners[window.__qcTargetIdx];
      window.__qcUndo = { p, name: p.name };
      p.name = 'QC ĐỔI TÊN ' + p.name;
    })()`,
    undo: `(() => { window.__qcUndo.p.name = window.__qcUndo.name; invalidatePartnerCache(); })()`,
    expectStale: true
  },
  {
    name: 'replace one element, same length, with invalidatePartnerCache',
    mutate: `(() => {
      const i = window.__qcTargetIdx, old = state.partners[i];
      window.__qcUndo = { i, old };
      state.partners[i] = Object.assign({}, old, { name: 'QC THAY ' + old.name });
      invalidatePartnerCache();
    })()`,
    undo: `(() => { state.partners[window.__qcUndo.i] = window.__qcUndo.old; invalidatePartnerCache(); })()`
  },
  {
    name: 'append a partner (length changes, no invalidate)',
    mutate: `(() => {
      const p = state.partners[window.__qcTargetIdx];
      window.__qcUndo = { p, name: p.name };
      p.name = 'QC THÊM ' + p.name;
      state.partners.push({ id: 'QCTEST001', name: 'QC Đối tác thử', type: 'customer', phone: '', email: '', address: '', taxCode: '', inactive: false });
    })()`,
    undo: `(() => {
      window.__qcUndo.p.name = window.__qcUndo.name;
      state.partners = state.partners.filter(p => p.id !== 'QCTEST001');
      invalidatePartnerCache();
    })()`
  },
  {
    name: 'replace the whole array (reference changes, no invalidate)',
    mutate: `(() => {
      const i = window.__qcTargetIdx;
      window.__qcUndo = { arr: state.partners };
      state.partners = state.partners.map((p, n) => (n === i ? Object.assign({}, p, { name: 'QC MẢNG MỚI ' + p.name }) : p));
    })()`,
    undo: `(() => { state.partners = window.__qcUndo.arr; invalidatePartnerCache(); })()`
  }
];

module.exports = async (qc) => {
  await qc.js(LOGIN);
  await qc.js(`new Promise(r => setTimeout(r, 300))`);
  const target = await qc.js(PICK_TARGET);

  const results = [];
  for (const c of CASES) {
    // One evaluation per case, start to finish. Split across several, the live app gets to run in
    // between: a render or an autosave calls invalidatePartnerCache() for its own reasons, the caches
    // are rebuilt behind the scenario's back, and every case reports clean however broken it is.
    const r = await qc.js(`(() => {
      // Warm the tables BEFORE mutating, with the catalogue as it stands. invalidatePartnerCache()
      // only nulls them, so a case that invalidates and then mutates gets tables built AFTER the
      // mutation and can never be stale. The staleness being tested is a warm table left behind.
      getPartnerForVoucher({ partnerId: '', partnerName: state.partners[window.__qcTargetIdx].name }, { strict: true });
      createVoucherPartnerResolver(state.partners);
      ${c.mutate};
      const memoized = ${FINGERPRINT};
      invalidatePartnerCache();
      const fresh = ${FINGERPRINT};
      ${c.undo};
      const differs = ['ids', 'debts', 'names', 'byName'].filter(k => memoized[k] !== fresh[k]);
      return { differs, memoizedByName: memoized.byName, freshByName: fresh.byName,
        watchedCount: memoized.watchedCount };
    })()`);
    results.push({
      case: c.name,
      memoizedMatchesFresh: r.differs.length === 0,
      differingFields: r.differs,
      memoizedByName: r.memoizedByName,
      freshByName: r.freshByName,
      expectStale: !!c.expectStale
    });
  }

  // The control case proves the fingerprint can actually see staleness; every other case must be clean.
  const control = results.find(r => r.expectStale);
  const real = results.filter(r => !r.expectStale);
  return {
    summary: {
      target,
      cases: results,
      controlDetectedStaleness: !!control && !control.memoizedMatchesFresh,
      allRealWritersClean: real.every(r => r.memoizedMatchesFresh),
      verdict: (!!control && !control.memoizedMatchesFresh) && real.every(r => r.memoizedMatchesFresh)
        ? 'OK' : 'CHECK'
    }
  };
};
