'use strict';
// Mốc S1: thời gian tới khi danh sách bán hàng hiện, RAM của mọi tiến trình Electron sau khi mở 3 danh sách lớn.
const { app } = require('electron');

module.exports = async (qc) => {
  const listMs = await qc.js(`(async () => {
    const t0 = performance.now();
    switchTab('sales');
    for (let i = 0; i < 400; i++) {
      const rows = document.querySelectorAll('#sales-table-body tr[data-id]');
      if (rows.length && rows[0].offsetParent) break;
      await new Promise(r => setTimeout(r, 10));
    }
    return Math.round(performance.now() - t0);
  })()`);
  for (const tab of ['purchase', 'cash', 'debts']) { await qc.js(`switchTab(${JSON.stringify(tab)})`); await qc.wait(400); }
  await qc.wait(1500);
  const metrics = app.getAppMetrics();
  const workingSetMB = Math.round(metrics.reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024);
  const privateMB = Math.round(metrics.reduce((s, m) => s + (m.memory.privateBytes || 0), 0) / 1024);
  return { startup: qc.startup, salesListMs: listMs, processes: metrics.length, workingSetMB, privateMB };
};
