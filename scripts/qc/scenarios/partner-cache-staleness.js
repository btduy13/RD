'use strict';
// Guard for the partner lookup tables that are memoized on (array reference, array length):
// getPartnerForVoucher / getPartnerByExactId in js/utils.js, and createVoucherPartnerResolver
// in js/core/accounting-engine.js.
//
// Those keys cannot see a partner that was edited in place while the array kept its identity and
// its length, so every such writer has to call invalidatePartnerCache() itself. This scenario
// mutates the catalogue the way the app's own writers do and, after each mutation, compares the
// memoized answer with the answer the same code gives once the caches are dropped. They must be
// equal. A "DIFFER" line means a writer of that shape would hand the user stale debt figures.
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

// One fingerprint of everything the memoized tables feed: the resolved partner id of every voucher,
// plus the detailed debt figures that are built on top of those ids.
const FINGERPRINT = `(() => {
  const resolve = createVoucherPartnerResolver(state.partners);
  const ids = (state.vouchers || []).map(v => resolve(v)).join('|');
  let debts = '';
  try {
    debts = JSON.stringify(typeof calculatePartnerDebts === 'function' ? calculatePartnerDebts() : null);
  } catch (e) { debts = 'ERR:' + e.message; }
  const names = (state.vouchers || []).slice(0, 400)
    .map(v => (typeof getPartnerNameForVoucher === 'function' ? getPartnerNameForVoucher(v) : '')).join('|');
  return { ids, debts, names };
})()`;

const CASES = [
  {
    name: 'rename in place, with invalidatePartnerCache',
    mutate: `(() => {
      const p = state.partners[0];
      window.__qcUndo = { p, name: p.name };
      p.name = 'QC ĐỔI TÊN ' + p.name;
      invalidatePartnerCache();
    })()`,
    undo: `(() => { window.__qcUndo.p.name = window.__qcUndo.name; invalidatePartnerCache(); })()`
  },
  {
    name: 'rename in place, no invalidate (the shape a writer must never have)',
    mutate: `(() => {
      const p = state.partners[0];
      window.__qcUndo = { p, name: p.name };
      p.name = 'QC ĐỔI TÊN ' + p.name;
    })()`,
    undo: `(() => { window.__qcUndo.p.name = window.__qcUndo.name; invalidatePartnerCache(); })()`,
    expectStale: true
  },
  {
    name: 'replace one element, same length, with invalidatePartnerCache',
    mutate: `(() => {
      const old = state.partners[1];
      window.__qcUndo = { old };
      state.partners[1] = Object.assign({}, old, { name: 'QC THAY ' + old.name });
      invalidatePartnerCache();
    })()`,
    undo: `(() => { state.partners[1] = window.__qcUndo.old; invalidatePartnerCache(); })()`
  },
  {
    name: 'append a partner (length changes, no invalidate)',
    mutate: `(() => {
      state.partners.push({ id: 'QCTEST001', name: 'QC Đối tác thử', type: 'customer', phone: '', email: '', address: '', taxCode: '', inactive: false });
    })()`,
    undo: `(() => { state.partners = state.partners.filter(p => p.id !== 'QCTEST001'); invalidatePartnerCache(); })()`
  },
  {
    name: 'replace the whole array (reference changes, no invalidate)',
    mutate: `(() => {
      window.__qcUndo = { arr: state.partners };
      state.partners = state.partners.map(p => (p === state.partners[2] ? Object.assign({}, p, { name: 'QC MẢNG MỚI ' + p.name }) : p));
    })()`,
    undo: `(() => { state.partners = window.__qcUndo.arr; invalidatePartnerCache(); })()`
  }
];

module.exports = async (qc) => {
  await qc.js(LOGIN);
  await qc.js(`new Promise(r => setTimeout(r, 300))`);

  const results = [];
  for (const c of CASES) {
    await qc.js(c.mutate);
    const memoized = await qc.js(FINGERPRINT);
    await qc.js(`invalidatePartnerCache()`);
    const fresh = await qc.js(FINGERPRINT);
    await qc.js(c.undo);

    const differs = ['ids', 'debts', 'names'].filter(k => memoized[k] !== fresh[k]);
    results.push({
      case: c.name,
      memoizedMatchesFresh: differs.length === 0,
      differingFields: differs,
      expectStale: !!c.expectStale
    });
  }

  // The control case proves the fingerprint can actually see staleness; every other case must be clean.
  const control = results.find(r => r.expectStale);
  const real = results.filter(r => !r.expectStale);
  return {
    summary: {
      cases: results,
      controlDetectedStaleness: !!control && !control.memoizedMatchesFresh,
      allRealWritersClean: real.every(r => r.memoizedMatchesFresh),
      verdict: (!!control && !control.memoizedMatchesFresh) && real.every(r => r.memoizedMatchesFresh)
        ? 'OK' : 'CHECK'
    }
  };
};
