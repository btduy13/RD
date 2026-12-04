'use strict';
const { isBenign } = require('../benign-console');
// Khung phiếu bên cạnh danh sách: mỗi danh sách chứng từ có phiếu đang chọn, ↑↓ đổi phiếu, lọc mất phiếu đang chọn thì
// chọn dòng đầu, tắt/bật khung, cửa sổ hẹp ẩn khung, cỡ chữ 130%, theme tối. Chụp ảnh từng bước. Không ghi dữ liệu.
const LISTS = [
  { name: 'purchase', tab: 'purchase', sub: ['switchPurchaseSubTab', 'invoice'], body: 'purchase-table-body', search: 'search-purchase' },
  { name: 'purchase-order', tab: 'purchase', sub: ['switchPurchaseSubTab', 'order'], body: 'purchase-order-table-body' },
  { name: 'purchase-return', tab: 'purchase', sub: ['switchPurchaseSubTab', 'return'], body: 'purchase-return-table-body' },
  { name: 'sales', tab: 'sales', sub: ['switchSalesSubTab', 'invoice'], body: 'sales-table-body' },
  { name: 'sales-return', tab: 'sales', sub: ['switchSalesSubTab', 'return'], body: 'sales-return-table-body' },
  { name: 'quotation', tab: 'sales', sub: ['switchSalesSubTab', 'quotation'], body: 'quotation-table-body' },
  { name: 'cash', tab: 'cash', body: 'cash-table-body' }
];

const paneInfo = body => `(() => {
  const tb = document.getElementById(${JSON.stringify(body)});
  const split = tb && tb.closest('.vdp-split');
  const pane = split && split.querySelector('.vdp-pane');
  const rows = tb ? [...tb.querySelectorAll('tr[data-type="voucher"][data-id]')] : [];
  const sel = rows.find(r => r.classList.contains('is-previewed'));
  const hiddenTh = split ? [...split.querySelectorAll('thead tr:first-child th')].filter(th => getComputedStyle(th).display === 'none').map(th => th.textContent.trim()) : [];
  const card = split && split.querySelector('.table-card');
  return {
    mounted: !!split, open: !!split && split.classList.contains('is-open'),
    paneVisible: !!pane && pane.offsetParent !== null, paneWidth: pane ? Math.round(pane.getBoundingClientRect().width) : 0,
    tableWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
    paneId: pane ? pane.dataset.voucherId || '' : '', title: pane ? (pane.querySelector('.vdp-title h2') || {}).textContent || '' : '',
    lines: pane ? pane.querySelectorAll('.vdp-lines tbody tr').length : 0, entries: pane ? pane.querySelectorAll('.vdp-entries tr').length : 0,
    rows: rows.length, firstRow: rows[0] ? rows[0].dataset.id : '', selectedRow: sel ? sel.dataset.id : '', hiddenTh,
    rowDisplay: rows[0] ? getComputedStyle(rows[0]).display : '', rowHeight: rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : 0,
    checkAllVisible: !!split && [...split.querySelectorAll('thead input[type=checkbox]')].some(c => c.offsetParent !== null),
    visibleFilters: split ? [...split.querySelectorAll('thead tr.filter-row > th')].filter(th => getComputedStyle(th).display !== 'none' && th.querySelector('input,select')).length : 0,
    tableScrollX: card ? (card.querySelector('.table-responsive') || card).scrollWidth - (card.querySelector('.table-responsive') || card).clientWidth : 0,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth
  };
})()`;

module.exports = async (qc) => {
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  await qc.js(`(() => { if (!document.body.classList.contains('light-theme')) toggleTheme(); try { localStorage.removeItem('rd.voucherDetailPane'); } catch (_) {} })()`);
  const t0 = Date.now();
  const out = { lists: {}, steps: {} };
  const open = async (l) => {
    await qc.js(`(async () => { switchTab(${JSON.stringify(l.tab)}); ${l.sub ? `${l.sub[0]}(${JSON.stringify(l.sub[1])});` : ''}
      await new Promise(r => setTimeout(r, 400)); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
  };
  const key = k => qc.js(`(async () => { document.activeElement && document.activeElement.blur && document.activeElement.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }));
    await new Promise(r => requestAnimationFrame(r)); })()`);

  for (const l of LISTS) {
    await open(l);
    const info = await qc.js(paneInfo(l.body));
    info.shot = await qc.shot(`light-${l.name}`);
    out.lists[l.name] = info;
  }

  // ↑↓ trên Mua hàng
  const p = LISTS[0];
  await open(p);
  const before = await qc.js(paneInfo(p.body));
  await key('ArrowDown'); await key('ArrowDown');
  const afterDown = await qc.js(paneInfo(p.body));
  await key('ArrowUp');
  const afterUp = await qc.js(paneInfo(p.body));
  out.steps.keys = { before: before.paneId, afterDown2: afterDown.paneId, afterUp: afterUp.paneId, rowMatchesPane: afterUp.selectedRow === afterUp.paneId };
  out.steps.keysShot = await qc.shot('light-purchase-after-keys');

  // Nhấp một dòng rồi ↓: chỉ một dòng được tô
  await qc.js(`(async () => { const tr = document.querySelectorAll('#purchase-table-body tr[data-type="voucher"]')[3];
    tr.querySelector('td:nth-child(3)').click(); await new Promise(r => requestAnimationFrame(r)); })()`);
  await key('ArrowDown');
  out.steps.singleHighlight = await qc.js(`[...document.querySelectorAll('#purchase-table-body tr')].filter(tr => tr.classList.contains('active-row') || tr.classList.contains('is-previewed')).map(tr => tr.dataset.id)`);

  // Nút trong phiếu mở đúng cửa sổ cho đúng phiếu (CSDL tạm, đóng lại không lưu)
  const pid = await qc.js(`document.querySelector('#view-purchase .vdp-pane').dataset.voucherId`);
  const act = async (a, modal, check) => qc.js(`(async () => {
    document.querySelector('#view-purchase .vdp-pane [data-vdp-action="${a}"]').click();
    await new Promise(r => setTimeout(r, 300));
    const m = document.getElementById('${modal}'); const shown = !!m && m.style.display === 'flex';
    const v = ${check};
    if (typeof closeModal === 'function') closeModal('${modal}');
    await new Promise(r => setTimeout(r, 200));
    return { shown, value: v };
  })()`);
  out.steps.actions = {
    id: pid,
    edit: await act('edit', 'modal-add-purchase', `(document.getElementById('pur-id') || {}).value`),
    print: await act('print', 'modal-view-voucher', `window.currentViewingVoucherId`),
    copy: await act('copy', 'modal-add-purchase', `(document.getElementById('pur-id') || {}).value`)
  };
  if (typeof (await qc.js(`typeof resetEditingPurchaseIds`)) === 'string') await qc.js(`typeof resetEditingPurchaseIds === 'function' && resetEditingPurchaseIds()`);

  // Enter khi hộp xác nhận đang mở: không mở cửa sổ sửa
  out.steps.enterUnderConfirm = await qc.js(`(async () => {
    const c = document.getElementById('modal-custom-confirm'); c.style.display = 'flex';
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 300));
    const opened = document.getElementById('modal-add-purchase').style.display === 'flex';
    c.style.display = 'none'; if (opened) closeModal('modal-add-purchase');
    return { editOpened: opened };
  })()`);

  // ↓ tới dòng cuối: khung phiếu vẫn nằm trong màn hình (sticky)
  for (let i = 0; i < 32; i++) await key('ArrowDown');
  out.steps.lastRow = await qc.js(`(() => { const p = document.querySelector('#view-purchase .vdp-pane').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#purchase-table-body tr[data-type="voucher"]')];
    return { paneTop: Math.round(p.top), paneBottom: Math.round(p.bottom), viewport: innerHeight, selected: document.querySelector('#view-purchase .vdp-pane').dataset.voucherId, lastRow: rows[rows.length - 1].dataset.id }; })()`);
  out.steps.lastRowShot = await qc.shot('light-purchase-last-row');
  await qc.js(`(document.querySelector('.content-body') || document.scrollingElement).scrollTop = 0`);

  // Lọc ở cột đang ẩn (Diễn giải): nút "Xóa lọc" trên thanh tiêu đề đếm được và xóa được
  out.steps.hiddenFilter = await qc.js(`(async () => {
    const f = document.getElementById('filter-purchase-desc'); f.value = 'zzz-khong-co';
    f.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 500));
    const btn = document.querySelector('#view-purchase .vdp-clear');
    const label = btn.textContent, visible = btn.offsetParent !== null;
    btn.click(); await new Promise(r => setTimeout(r, 500));
    return { label, visible, after: btn.textContent, valueAfter: f.value, rowsAfter: document.querySelectorAll('#purchase-table-body tr[data-type="voucher"]').length };
  })()`);

  // Lọc làm mất phiếu đang chọn -> chọn dòng đầu của kết quả
  const selBefore = afterUp.paneId;
  await qc.js(`(async () => { const s = document.getElementById('search-purchase'); s.value = 'Tri Cương'; filterPurchaseTable(); await new Promise(r => setTimeout(r, 200)); })()`);
  const filtered = await qc.js(paneInfo(p.body));
  out.steps.filter = { selBefore, paneAfter: filtered.paneId, firstRow: filtered.firstRow, rows: filtered.rows };
  await qc.js(`(async () => { const s = document.getElementById('search-purchase'); s.value = 'khong-co-phieu-nao-zz'; filterPurchaseTable(); await new Promise(r => setTimeout(r, 200)); })()`);
  const empty = await qc.js(paneInfo(p.body));
  out.steps.emptyFilter = { paneId: empty.paneId, rows: empty.rows, placeholder: await qc.js(`!!document.querySelector('#view-purchase .vdp-placeholder')`) };
  out.steps.emptyShot = await qc.shot('light-purchase-empty-filter');
  await qc.js(`(async () => { const s = document.getElementById('search-purchase'); s.value = ''; filterPurchaseTable(); await new Promise(r => setTimeout(r, 200)); })()`);

  // Tắt / bật khung
  await qc.js(`document.querySelector('#view-purchase .vdp-toggle').click()`);
  const off = await qc.js(paneInfo(p.body));
  out.steps.toggleOff = { open: off.open, paneVisible: off.paneVisible, hiddenTh: off.hiddenTh, label: await qc.js(`document.querySelector('#view-purchase .vdp-toggle').textContent`) };
  out.steps.offShot = await qc.shot('light-purchase-pane-off');
  await qc.js(`document.querySelector('#view-purchase .vdp-toggle').click()`);
  out.steps.toggleOn = (await qc.js(paneInfo(p.body))).open;

  // Cỡ chữ 130%
  await qc.js(`document.body.style.zoom = '1.3'`);
  await qc.wait(300);
  out.steps.zoom130 = await qc.js(paneInfo(p.body));
  out.steps.zoomShot = await qc.shot('light-purchase-zoom130');
  await qc.js(`document.querySelector('#view-purchase .vdp-toggle').click()`);
  await qc.wait(200);
  out.steps.zoom130PaneOff = (await qc.js(paneInfo(p.body))).overflowX;
  await qc.js(`document.querySelector('#view-purchase .vdp-toggle').click()`);
  await qc.js(`document.body.style.zoom = ''`);

  // Vùng chứa hẹp hơn 900px (cửa sổ tối thiểu 1024px; zoom cỡ chữ không đổi bề rộng bố cục): ép bề rộng vùng chứa
  await qc.js(`document.querySelector('#view-purchase .vdp-split').style.width = '820px'`);
  await qc.wait(300);
  out.steps.narrow = await qc.js(paneInfo(p.body));
  out.steps.narrowEntriesCell = await qc.js(`(() => { const td = document.querySelector('#purchase-table-body tr[data-type="voucher"] td:nth-child(8)');
    return td ? { display: getComputedStyle(td).display, whiteSpace: getComputedStyle(td).whiteSpace } : null; })()`);
  out.steps.narrowShot = await qc.shot('light-purchase-narrow-container');
  await qc.js(`document.querySelector('#view-purchase .vdp-split').style.width = ''`);
  await qc.wait(300);

  // Theme tối
  await qc.js(`toggleTheme()`);
  await open(p);
  out.steps.dark = await qc.js(paneInfo(p.body));
  out.steps.darkShot = await qc.shot('dark-purchase');
  await open(LISTS[4]);
  out.steps.darkCashShot = await qc.shot('dark-cash');
  await qc.js(`toggleTheme()`);

  out.errors = qc.errorsSince(t0).filter(e => !isBenign(e.message)).map(e => `${e.message} @${e.source}`);
  return { summary: out };
};
// The list names the scenario reports under summary.lists; the matrix judge fails a run that left one out.
module.exports.LIST_NAMES = LISTS.map(l => l.name);
