'use strict';
// Đo "Hiện toàn bộ" Sổ Nhật ký chung (đường in báo cáo dùng): thời gian dựng + layout, số dòng, kiểm tra tổng không đổi.
const ROUNDS = Number(process.env.QC_ROUNDS || 5);

module.exports = async (qc) => {
  await qc.js(`switchTab('reports')`);
  await qc.wait(800);
  const runs = [];
  for (let i = 0; i < ROUNDS; i++) {
    runs.push(await qc.js(`(() => {
      document.getElementById('select-report-type').value = 'journal';
      resetReportRowLimit(); generateReport();
      const t0 = performance.now();
      showFullReport();
      const area = document.getElementById('printable-report-area');
      void area.offsetHeight;
      const ms = performance.now() - t0;
      const rows = area.querySelectorAll('tbody tr').length;
      const total = (area.querySelector('tbody tr:last-child td:last-child') || {}).textContent || '';
      const firstRow = area.querySelector('tbody tr');
      const td = firstRow && firstRow.children[5];
      const cs = td ? getComputedStyle(td) : null;
      return { ms: Math.round(ms), rows, total, nodes: area.getElementsByTagName('*').length, htmlKB: Math.round(area.innerHTML.length / 1024),
        cell: cs ? { border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor, padding: cs.paddingTop, color: cs.color, align: cs.textAlign, weight: cs.fontWeight } : null };
    })()`));
    await qc.wait(300);
  }
  const ms = runs.map(r => r.ms).sort((a, b) => a - b);
  await qc.shot('journal-full');
  return { summary: { medianMs: ms[Math.floor(ms.length / 2)], range: `${ms[0]}..${ms[ms.length - 1]}`, rows: runs[0].rows, nodes: runs[0].nodes,
    htmlKB: runs[0].htmlKB, total: runs[0].total, cell: runs[0].cell, allTotalsEqual: runs.every(r => r.total === runs[0].total) } };
};
