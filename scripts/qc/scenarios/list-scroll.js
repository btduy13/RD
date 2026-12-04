'use strict';
// Cuộn chuột tới dòng cuối của từng danh sách, khung phiếu bật và tắt. Lăn chuột thật qua CDP (Input.dispatchMouseEvent),
// nên trình duyệt tự chọn phần tử cuộn như khi người dùng lăn chuột. Không ghi dữ liệu.
// Lỗi đã gặp ở v3.8.3: lớp bọc .vdp-split/.vdp-grid làm thẻ bảng cao bằng toàn bộ nội dung, phần dưới bị cắt, không cuộn được.
const LISTS = [
  { name: 'purchase', tab: 'purchase', sub: ['switchPurchaseSubTab', 'invoice'], body: 'purchase-table-body' },
  { name: 'purchase-order', tab: 'purchase', sub: ['switchPurchaseSubTab', 'order'], body: 'purchase-order-table-body' },
  { name: 'purchase-return', tab: 'purchase', sub: ['switchPurchaseSubTab', 'return'], body: 'purchase-return-table-body' },
  { name: 'sales', tab: 'sales', sub: ['switchSalesSubTab', 'invoice'], body: 'sales-table-body' },
  { name: 'sales-return', tab: 'sales', sub: ['switchSalesSubTab', 'return'], body: 'sales-return-table-body' },
  { name: 'quotation', tab: 'sales', sub: ['switchSalesSubTab', 'quotation'], body: 'quotation-table-body' },
  { name: 'cash', tab: 'cash', body: 'cash-table-body' },
  { name: 'inventory', tab: 'inventory', body: 'inventory-table-body' },
  { name: 'partners', tab: 'partners', body: 'partners-table-body' },
  { name: 'debts', tab: 'debts', sub: ['switchDebtsViewTab', 'project'], body: 'debts-table-body' }
];

// Tâm vùng bảng đang hiện và vị trí dòng cuối so với mép dưới vùng nhìn thấy của mọi tổ tiên.
const probe = body => `(() => {
  const tb = document.getElementById(${JSON.stringify(body)});
  if (!tb || !tb.offsetParent) return { missing: true };
  const rows = [...tb.querySelectorAll('tr')].filter(r => r.offsetParent);
  if (!rows.length) return { rows: 0 };
  const last = rows[rows.length - 1].getBoundingClientRect();
  let visibleBottom = window.innerHeight, visibleTop = 0;
  for (let el = tb.parentElement; el; el = el.parentElement) {
    if (getComputedStyle(el).overflowY !== 'visible') {
      const r = el.getBoundingClientRect();
      visibleBottom = Math.min(visibleBottom, r.bottom);
      visibleTop = Math.max(visibleTop, r.top);
    }
  }
  const first = rows[0].getBoundingClientRect();
  // Cỡ chữ dùng zoom trên body; Chromium của Electron 31 trả tọa độ chưa nhân zoom, chuột CDP cần tọa độ màn hình.
  // Từ Chromium 128 (WebView2 của Tauri) tọa độ đã nhân zoom: đo bằng một thẻ rộng 100px thay vì đoán theo vỏ app.
  const bodyZoom = parseFloat(document.body.style.zoom) || 1;
  const ruler = document.createElement('div');
  ruler.style.cssText = 'position:absolute;width:100px;height:1px;visibility:hidden';
  document.body.appendChild(ruler);
  const z = ruler.getBoundingClientRect().width > 100.5 ? 1 : bodyZoom;
  ruler.remove();
  return {
    rows: rows.length,
    x: Math.round((first.left + Math.min(first.width / 2, 200)) * z),
    y: Math.round((Math.max(first.top, visibleTop) + Math.min(80, (visibleBottom - Math.max(first.top, visibleTop)) / 2)) * z),
    lastBottom: Math.round(last.bottom), visibleBottom: Math.round(visibleBottom),
    open: !!tb.closest('.vdp-split.is-open')
  };
})()`;

const MODES = ['pane-on', 'pane-off'];
// Every key the scenario writes into results; the matrix judge fails a run that left one out.
const RESULT_KEYS = MODES.flatMap(mode => LISTS.map(l => `${mode}:${l.name}`));

module.exports = async (qc) => {
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  const dbg = qc.win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const wheel = (x, y) => dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 600 });

  const results = {};
  for (const mode of MODES) {
    for (const l of LISTS) {
      await qc.js(`switchTab(${JSON.stringify(l.tab)})`);
      if (l.sub) await qc.js(`${l.sub[0]}(${JSON.stringify(l.sub[1])})`);
      await qc.wait(300);
      await qc.js(`document.querySelectorAll('.vdp-split').forEach(s => s.classList.toggle('is-open', ${mode === 'pane-on'}))`);
      await qc.js(`document.querySelectorAll('.table-responsive, .content-body').forEach(e => { e.scrollTop = 0; })`);
      await qc.wait(100);
      const start = await qc.js(probe(l.body));
      if (start.missing || !start.rows) { results[`${mode}:${l.name}`] = { skipped: start.missing ? 'not shown' : 'no rows' }; continue; }
      const fitsAlready = start.lastBottom <= start.visibleBottom;
      for (let i = 0; i < 40; i++) {
        await wheel(start.x, start.y);
        if (i % 5 === 4) {
          await qc.wait(60);
          const now = await qc.js(probe(l.body));
          if (now.lastBottom <= now.visibleBottom + 1) break;
        }
      }
      await qc.wait(150);
      const end = await qc.js(probe(l.body));
      results[`${mode}:${l.name}`] = {
        ok: end.lastBottom <= end.visibleBottom + 1, rows: end.rows, open: end.open, fitsAlready,
        lastRowHiddenPx: Math.max(0, end.lastBottom - end.visibleBottom)
      };
    }
  }
  dbg.detach();
  const failed = Object.entries(results).filter(([, r]) => r.ok === false).map(([k]) => k);
  return { ok: failed.length === 0, failed, results };
};
module.exports.RESULT_KEYS = RESULT_KEYS;
