'use strict';
// Deep perf probe on the real dataset: startup, first recalc, tab render (cold/dirty/clean), voucher list scroll
// and report generation. Every timed block is wrapped in a CDP CPU profile, so the report names what limits each
// number instead of guessing. Read-only: no step writes vouchers (recalculateAccounting(false) only touches
// in-memory state, and nothing here calls saveState).
//
// Two startup numbers, because they measure different things:
//   startupFirst / startupFirstNav - the cold first load the harness itself timed. Its userData is new, so the
//     HTTP cache is empty and the render-blocking Google Fonts <link> in <head> is paid in full.
//   startupReload - a reload taken before anything else in this scenario runs, so the heap is as clean as the
//     scenario can make it and the font is already in the HTTP cache. This is the app's own startup work.
//   QC_ROUNDS=3 ... --scenario scripts/qc/scenarios/perf-deep.js
const ROUNDS = Number(process.env.QC_ROUNDS || 3);
const TABS = ['dashboard', 'purchase', 'sales', 'inventory', 'partners', 'debts', 'cash', 'reports'];

const stats = xs => {
  const s = [...xs].map(Number).sort((a, b) => a - b);
  const r = v => Math.round(v * 10) / 10;
  return { n: s.length, median: r(s[Math.floor(s.length / 2)]), min: r(s[0]), max: r(s[s.length - 1]) };
};

// Self time per call frame, merged by function + file:line, microseconds -> ms.
function topSelf(profile, limit) {
  const byId = new Map((profile.nodes || []).map(n => [n.id, n]));
  const self = new Map();
  const samples = profile.samples || [], deltas = profile.timeDeltas || [];
  for (let i = 0; i < samples.length; i++) self.set(samples[i], (self.get(samples[i]) || 0) + (deltas[i] || 0));
  const merged = new Map();
  for (const [id, us] of self) {
    const n = byId.get(id);
    if (!n) continue;
    const cf = n.callFrame || {};
    const key = `${cf.functionName || '(anonymous)'} @ ${(cf.url || '').split('/').pop()}:${(cf.lineNumber || 0) + 1}`;
    merged.set(key, (merged.get(key) || 0) + us);
  }
  return [...merged.entries()].map(([fn, us]) => ({ fn, ms: Math.round(us / 1000) }))
    .filter(r => r.ms > 0).sort((a, b) => b.ms - a.ms).slice(0, limit || 18);
}

// The readiness test the harness uses for the first startup, so both startup numbers mean the same thing.
const READY_POLL = `new Promise(resolve => {
  const tick = () => {
    const ok = typeof state !== 'undefined' && state && Array.isArray(state.vouchers) && typeof completeLogin === 'function'
      && document.readyState === 'complete';
    const overlay = document.getElementById('app-loading-overlay');
    const cs = overlay && getComputedStyle(overlay);
    const loading = !!overlay && !overlay.hidden && !overlay.classList.contains('is-hidden') && cs.display !== 'none' && cs.visibility !== 'hidden';
    if (ok && !loading) resolve({ ms: Math.round(performance.now()), vouchers: state.vouchers.length });
    else if (performance.now() > 60000) resolve({ timeout: true });
    else setTimeout(tick, 25);
  };
  tick();
})`;

const LOGIN = `(async () => {
  const u = (state.users || []).find(x => x.role === 'admin') || { username: 'admin', name: 'QC', role: 'admin' };
  if (typeof completeLogin === 'function') await completeLogin(u);
  const lo = document.getElementById('login-overlay'); if (lo) lo.style.display = 'none';
  document.querySelectorAll('.toast').forEach(t => t.remove());
})()`;

const NO_ANIM = `document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`;

module.exports = async (qc) => {
  const dbg = qc.win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  await dbg.sendCommand('Profiler.enable');
  await dbg.sendCommand('Profiler.setSamplingInterval', { interval: 200 });
  const profiled = async (fn) => {
    await dbg.sendCommand('Profiler.start');
    const value = await fn();
    const { profile } = await dbg.sendCommand('Profiler.stop');
    return { value, top: topSelf(profile) };
  };

  // --- The cold first document, read before anything here reloads it. ---
  const firstNav = await qc.js(`(() => {
    const n = performance.getEntriesByType('navigation')[0] || {};
    const mark = performance.getEntriesByName('rd-app-interactive')[0];
    return { appInteractive: mark ? Math.round(mark.startTime) : null,
      domInteractive: Math.round(n.domInteractive || 0), domContentLoaded: Math.round(n.domContentLoadedEventEnd || 0),
      loadEventEnd: Math.round(n.loadEventEnd || 0), timeOrigin: Math.round(performance.timeOrigin),
      resources: performance.getEntriesByType('resource')
        .map(r => ({ n: (r.name || '').split('/').pop().slice(0, 40), start: Math.round(r.startTime), ms: Math.round(r.duration) }))
        .sort((a, b) => b.ms - a.ms).slice(0, 6) };
  })()`);

  // --- Startup, profiled, first thing in the scenario so nothing below has dirtied the heap. ---
  const reload = await profiled(async () => {
    const t0 = Date.now();
    const loaded = new Promise(resolve => qc.win.webContents.once('did-finish-load', resolve));
    qc.win.webContents.reload();
    await loaded;
    const ready = await qc.js(READY_POLL);
    return { ...ready, wallMs: Date.now() - t0 };
  });
  const reloadNav = await qc.js(`(() => {
    const n = performance.getEntriesByType('navigation')[0] || {};
    const mark = performance.getEntriesByName('rd-app-interactive')[0];
    return { appInteractive: mark ? Math.round(mark.startTime) : null,
      domInteractive: Math.round(n.domInteractive || 0), domContentLoaded: Math.round(n.domContentLoadedEventEnd || 0),
      loadEventEnd: Math.round(n.loadEventEnd || 0) };
  })()`);

  // --- Where those milliseconds go. Measured on the reloaded page, right after it reported ready. ---
  const phases = await qc.js(`(async () => {
    const out = {};
    const time = async (name, fn) => { const t0 = performance.now(); await fn(); out[name] = Math.round(performance.now() - t0); };
    let raw = null;
    await time('readStateFileIpc', async () => { raw = await window.electronAPI.readStateFile(); });
    out.stateBytes = raw && typeof raw.data === 'string' ? raw.data.length : 0;
    await time('jsonParseState', () => { if (raw && typeof raw.data === 'string') JSON.parse(raw.data); });
    await time('initializeLastSavedState', () => { if (typeof initializeLastSavedState === 'function') initializeLastSavedState(state); });
    await time('initExcelIntegration', () => { if (typeof initExcelIntegration === 'function') initExcelIntegration(); });
    await time('initializeMissingExcelRows', () => { if (typeof initializeMissingExcelRows === 'function') initializeMissingExcelRows(); });
    await time('migrateAndCleanExistingExcelRows', () => { if (typeof migrateAndCleanExistingExcelRows === 'function') migrateAndCleanExistingExcelRows(); });
    await time('recalculateAccounting', () => recalculateAccounting(false));
    return out;
  })()`);

  await qc.js(LOGIN);
  await qc.wait(800);
  await qc.js(NO_ANIM);

  // --- Pure compute cost of a recalc, plus the render tail it schedules. ---
  const recalcOne = () => qc.js(`(() => { const t0 = performance.now(); recalculateAccounting(false); return performance.now() - t0; })()`);
  const recalcProfile = await profiled(recalcOne);
  const recalcMs = [recalcProfile.value];
  for (let i = 1; i < ROUNDS; i++) { await qc.wait(200); recalcMs.push(await recalcOne()); }

  // --- Tab render. Cold = first paint of a tab this session, dirty = after markAllTabsDirty, clean = repeat. ---
  const sample = expr => qc.js(`(async () => {
    const t0 = performance.now();
    ${expr};
    void document.body.offsetHeight;
    await new Promise(r => setTimeout(r, 0));
    void document.body.offsetHeight;
    return performance.now() - t0;
  })()`);
  const cold = {};
  for (const tab of TABS) { cold[tab] = await sample(`switchTab(${JSON.stringify(tab)})`); await qc.wait(120); }

  const clean = Object.fromEntries(TABS.map(t => [t, []]));
  const dirty = Object.fromEntries(TABS.map(t => [t, []]));
  for (let r = 0; r < ROUNDS; r++) {
    for (const tab of TABS) { clean[tab].push(await sample(`switchTab(${JSON.stringify(tab)})`)); await qc.wait(80); }
    for (const tab of TABS) {
      await qc.js(`switchTab('purchase'); if (typeof markAllTabsDirty === 'function') markAllTabsDirty();`);
      await qc.wait(80);
      dirty[tab].push(await sample(`switchTab(${JSON.stringify(tab)})`));
      await qc.wait(80);
    }
  }
  const dirtyOnce = async tab => {
    await qc.js(`switchTab('purchase'); if (typeof markAllTabsDirty === 'function') markAllTabsDirty();`);
    await qc.wait(60);
    return sample(`switchTab(${JSON.stringify(tab)})`);
  };
  const dirtyProfile = await profiled(async () => ({
    dashboard: await dirtyOnce('dashboard'), reports: await dirtyOnce('reports'), debts: await dirtyOnce('debts')
  }));

  // --- Voucher list scroll. Hidden window, so measure script+layout per wheel step, not frames. ---
  await qc.js(`switchTab('sales'); switchSalesSubTab('invoice')`);
  await qc.wait(400);
  const scroll = await qc.js(`(() => {
    const tb = document.getElementById('sales-table-body');
    if (!tb) return { missing: true };
    let box = tb.parentElement;
    while (box && getComputedStyle(box).overflowY === 'visible') box = box.parentElement;
    if (!box) return { noScroller: true };
    box.scrollTop = 0; void box.offsetHeight;
    const steps = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      box.scrollTop += 400;
      void box.scrollHeight; void tb.getBoundingClientRect().height;
      steps.push(performance.now() - t0);
    }
    const s = steps.slice().sort((a, b) => a - b);
    return { domRows: tb.querySelectorAll('tr').length, scrollHeight: Math.round(box.scrollHeight),
      medianStepMs: Math.round(s[Math.floor(s.length / 2)] * 100) / 100, maxStepMs: Math.round(s[s.length - 1] * 100) / 100 };
  })()`);
  const listBuild = await profiled(() => qc.js(`(() => {
    const t0 = performance.now();
    renderSalesTable();
    void document.body.offsetHeight;
    return { ms: Math.round((performance.now() - t0) * 10) / 10, rows: (document.getElementById('sales-table-body') || { children: [] }).children.length };
  })()`));

  // --- Report generation: the journal print path, the biggest table the app builds. ---
  await qc.js(`switchTab('reports')`);
  await qc.wait(600);
  const reportOne = () => qc.js(`(() => {
    document.getElementById('select-report-type').value = 'journal';
    resetReportRowLimit(); generateReport();
    const t0 = performance.now();
    showFullReport();
    const area = document.getElementById('printable-report-area');
    void area.offsetHeight;
    return { ms: performance.now() - t0, rows: area.querySelectorAll('tbody tr').length, nodes: area.getElementsByTagName('*').length };
  })()`);
  const reportProfile = await profiled(reportOne);
  const reportMs = [reportProfile.value.ms];
  for (let i = 1; i < ROUNDS; i++) { await qc.wait(300); reportMs.push((await reportOne()).ms); }

  return {
    summary: {
      startupFirst: qc.startup,
      startupFirstNav: firstNav,
      // Timeline of the cold first load, from the app's own console lines, relative to navigation start.
      startupLog: (qc.consoleLines || []).slice(0, 4)
        .map(l => `${String(l.t - firstNav.timeOrigin).padStart(6)}ms ${String(l.message || '').slice(0, 70)}`),
      startupReload: reload.value,
      startupReloadNav: reloadNav,
      startupTop: reload.top,
      startupPhases: phases,
      recalc: stats(recalcMs),
      recalcTop: recalcProfile.top,
      tabCold: Object.fromEntries(Object.entries(cold).map(([k, v]) => [k, Math.round(v)])),
      tabClean: Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, stats(v)])),
      tabDirty: Object.fromEntries(Object.entries(dirty).map(([k, v]) => [k, stats(v)])),
      tabDirtySum: Math.round(Object.values(dirty).reduce((s, v) => s + stats(v).median, 0)),
      tabDirtyTop: dirtyProfile.top,
      tabDirtySample: dirtyProfile.value,
      scroll,
      listBuild: listBuild.value,
      listBuildTop: listBuild.top,
      report: stats(reportMs),
      reportRows: reportProfile.value.rows,
      reportNodes: reportProfile.value.nodes,
      reportTop: reportProfile.top
    }
  };
};
