'use strict';
// Đo hiệu năng trên app thật: chuyển tab (14 tab × N vòng, thứ tự xoay vòng), vẽ Tổng quan, các hàm tính nặng, bộ nhớ.
// Mỗi mẫu = performance.now() quanh lời gọi đồng bộ + ép layout (không gồm vẽ: cửa sổ ẩn bóp requestAnimationFrame). Đếm long task (>50ms) trong lúc đo.
const TABS = ['dashboard', 'purchase', 'sales', 'inventory', 'partners', 'debts', 'cash', 'reports', 'tax', 'assets', 'payroll', 'logs', 'excel-hub', 'settings'];
const ROUNDS = Number(process.env.QC_ROUNDS || 5);

const stats = xs => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, median: s[Math.floor(s.length / 2)], min: s[0], max: s[s.length - 1] };
};

module.exports = async (qc) => {
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>');
    window.__qcLong = 0; try { new PerformanceObserver(l => { window.__qcLong += l.getEntries().length; }).observe({ entryTypes: ['longtask'] }); } catch (e) {}`);
  const sample = (expr) => qc.js(`(async () => {
    const t0 = performance.now();
    ${expr};
    void document.body.offsetHeight; // ép style + layout; cửa sổ ẩn bóp rAF (~1,9 s) nên không chờ khung hình
    await new Promise(r => setTimeout(r, 0)); // gồm cả tác vụ hẹn giờ ngay sau lời gọi (render lười)
    void document.body.offsetHeight;
    return performance.now() - t0;
  })()`);

  // Làm nóng một vòng (nạp lười từng tab), không tính.
  for (const tab of TABS) { await sample(`switchTab(${JSON.stringify(tab)})`); await qc.wait(100); }

  const tabTimes = Object.fromEntries(TABS.map(t => [t, []]));
  for (let r = 0; r < ROUNDS; r++) {
    const order = r % 2 ? [...TABS].reverse() : TABS;
    for (const tab of order) {
      tabTimes[tab].push(await sample(`switchTab(${JSON.stringify(tab)})`));
      await qc.wait(120);
    }
  }
  await sample(`switchTab('dashboard')`);
  const fn = {};
  const probes = {
    renderDashboard: `renderDashboard()`,
    computeDashboardHealth: `computeDashboardHealth(state, (typeof getLocalDateString === 'function' ? getLocalDateString() : ''), '')`,
    computeMonthCloseSteps: `typeof computeMonthCloseSteps === 'function' && computeMonthCloseSteps(state, pickCloseMonth(state, getLocalDateString()))`,
    renderHorizon: `typeof invalidateHorizon === 'function' && invalidateHorizon()`,
    toggleThemeTwice: `toggleTheme(); toggleTheme()`
  };
  for (const [name, expr] of Object.entries(probes)) {
    fn[name] = [];
    for (let r = 0; r < ROUNDS; r++) { fn[name].push(await sample(expr)); await qc.wait(120); }
  }
  const env = await qc.js(`({ longTasks: window.__qcLong, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    vouchers: state.vouchers.length, partners: (state.partners || []).length, products: (state.products || []).length,
    hasHorizon: typeof renderHorizon === 'function' })`);
  const round = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.fromEntries(Object.entries(stats(v)).map(([a, b]) => [a, Math.round(b * 10) / 10]))]));
  const tabs = round(tabTimes);
  const funcs = round(fn);
  const tabMedianSum = Math.round(Object.values(tabs).reduce((s, t) => s + t.median, 0));
  return { summary: { startup: qc.startup, env, tabMedianSumMs: tabMedianSum, tabs, funcs } };
};
