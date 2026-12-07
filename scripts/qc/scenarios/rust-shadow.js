'use strict';
// Tauri only, with RD_CORE_SHADOW=1 (audit-all.js sets it for this scenario): walks every tab twice so the page calls the
// core, waits for the Rust shadow calls to finish, and fails when a Rust port answered differently from the JS core.
// Returns the counts and, per export, the JS and Rust time of the sampled calls (Rust includes parsing its arguments).
// Calls still running after 10 minutes are reported as pending, not failed: they measure speed, not correctness.
const TABS = ['dashboard', 'purchase', 'sales', 'inventory', 'partners', 'debts', 'cash', 'reports', 'tax', 'assets', 'payroll', 'logs', 'excel-hub', 'settings'];

module.exports = async (qc) => {
  const on = await qc.js('!!(window.rustShadow && window.rustShadow.stats().wrapped)');
  if (!on) throw new Error('rust shadow is off: run the Tauri build with RD_CORE_SHADOW=1');
  for (let round = 0; round < 2; round++) {
    for (const tab of TABS) {
      await qc.js(`switchTab(${JSON.stringify(tab)})`);
      await qc.wait(1200);
    }
  }
  let stats;
  for (let i = 0; i < 1200; i++) {
    stats = await qc.js('window.rustShadow.stats()');
    if (stats.same + stats.differ + stats.failed >= stats.sampled) break;
    await qc.wait(500);
  }
  const exports = Object.entries(stats.byExport)
    .map(([name, r]) => ({ name, samples: r.same + r.differ, jsMs: +r.jsMs.toFixed(3), rustMs: +r.rustMs.toFixed(3) }))
    .sort((a, b) => b.jsMs + b.rustMs - (a.jsMs + a.rustMs));
  const result = {
    wrapped: stats.wrapped, notFound: stats.notFound, calls: stats.calls, sampled: stats.sampled, same: stats.same,
    differ: stats.differ, failed: stats.failed, messageOnly: stats.messageOnly, pending: stats.sampled - stats.same - stats.differ - stats.failed,
    exportsSampled: exports.length, exports,
  };
  if (stats.differ || stats.failed || stats.notFound.length) {
    throw new Error(`rust shadow: ${stats.differ} differ, ${stats.failed} failed, ${stats.notFound.length} not found`);
  }
  return result;
};
