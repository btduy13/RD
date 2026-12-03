'use strict';
// JS reference for S2, run inside scripts/qc/real-app-harness.js (DB copy, network blocked):
//   node ./node_modules/electron/cli.js scripts/qc/real-app-harness.js --db "%APPDATA%\rd-accounting\data\rd_local.db" \
//     --out <dir> --scenario spike/ui-dioxus/qc/js-scenario.js --width 1600 --height 900
// Env: QC_ZOOM=1.3 (applyFontSizeScale), QC_PERF=1 (keystrokes, 5,000 rows, wheel, Ctrl+F, IME, RAM),
//      QC_PARITY=<parity-combos.json> (filter results for compare-parity.js).
// Writes into --out: shot-<w>x<h>[@zoom].png, shell.json (the rendered app chrome, for the Dioxus page), js-*.json.
const fs = require('fs');
const path = require('path');
const C = require('./checks');
const { treeWorkingSet } = require('./ram');

const argv = k => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : null; };

module.exports = async (qc) => {
  const W = Number(argv('width') || 1600), H = Number(argv('height') || 900);
  const zoom = Number(process.env.QC_ZOOM || 1);
  // The harness window stays hidden (showing it from here did not work: isVisible() stays false), and Chromium then
  // runs requestAnimationFrame at 1 Hz. JS timings therefore stop at a forced layout, not at the next frame.
  qc.win.setContentSize(W, H);
  const dbg = qc.win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const cdp = (m, p) => dbg.sendCommand(m, p || {});
  const wait = qc.wait;
  const out = { size: `${W}x${H}`, zoom, startup: qc.startup };

  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  out.switchTab = await qc.js(`(async () => {
    const t0 = performance.now();
    switchTab('cash');
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    return { ms: performance.now() - t0, rows: document.querySelectorAll('#cash-table-body tr.clickable-row').length,
      info: document.getElementById('cash-pagination-info').textContent.trim() };
  })()`);
  if (zoom !== 1) await qc.js(`applyFontSizeScale(${zoom})`);
  await wait(600);

  fs.writeFileSync(path.join(qc.outDir, 'shell.json'), JSON.stringify(await qc.js(`({
    bodyClass: document.body.className,
    sidebar: document.getElementById('main-sidebar').outerHTML,
    header: document.querySelector('header.header').outerHTML,
    horizon: document.getElementById('horizon-band').outerHTML
  })`)));

  const tag = `${W}x${H}${zoom !== 1 ? `@${zoom}` : ''}`;
  // The shipped screen opens the voucher pane (js/modules/voucher-detail-pane.js) beside a two-line list.
  // The spike ports the list and filter bar only, so the comparison shot is taken with the pane closed.
  const paneShot = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(qc.outDir, `shot-${tag}-pane-open.png`), Buffer.from(paneShot.data, 'base64'));
  await qc.js(`(() => {
    const t = document.querySelector('#view-cash .vdp-toggle');
    if (t && t.getAttribute('aria-pressed') === 'true') t.click();
    document.querySelectorAll('.toast').forEach(e => e.remove());
  })()`);
  await wait(300);
  fs.writeFileSync(path.join(qc.outDir, 'view-cash.html'), await qc.js(`(() => {
    const v = document.getElementById('view-cash').cloneNode(true);
    const tb = v.querySelector('#cash-table-body');
    [...tb.children].slice(2).forEach(r => r.remove());
    return v.outerHTML;
  })()`));
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(qc.outDir, `shot-${tag}.png`), Buffer.from(shot.data, 'base64'));
  out.viewport = await qc.js(`({ inner: [innerWidth, innerHeight], dpr: devicePixelRatio })`);

  if (process.env.QC_PARITY) {
    const combos = JSON.parse(fs.readFileSync(process.env.QC_PARITY, 'utf8'));
    const parity = await qc.js(`(() => {
      const combos = ${JSON.stringify(combos)};
      const set = (id, v) => { document.getElementById(id).value = v; };
      const res = {};
      for (const c of combos) {
        set('cash-search-input', c.q || ''); set('cash-type-filter', c.type || 'all'); set('cash-method-filter', c.method || 'all');
        set('search-cash-from', c.from || ''); set('search-cash-to', c.to || '');
        const t0 = performance.now();
        filterCash();
        const filterMs = performance.now() - t0;
        const rows = [...document.querySelectorAll('#cash-table-body tr.clickable-row')].map(tr => [...tr.children].slice(1, 9).map(td => td.textContent.trim()));
        res[c.name] = { count: filteredCashList.length, ids: filteredCashList.map(v => String(v.id || '')),
          receipts: document.getElementById('cash-filtered-receipt-total').textContent.trim(),
          payments: document.getElementById('cash-filtered-payment-total').textContent.trim(),
          info: document.getElementById('cash-pagination-info').textContent.trim(), rows, filterMs };
      }
      set('cash-search-input', ''); set('cash-type-filter', 'all'); set('cash-method-filter', 'all'); set('search-cash-from', ''); set('search-cash-to', '');
      filterCash();
      res._kpi = ['cash-kpi-cash', 'cash-kpi-bank', 'cash-kpi-receipts', 'cash-kpi-payments'].map(id => document.getElementById(id).textContent.trim());
      return res;
    })()`);
    fs.writeFileSync(path.join(qc.outDir, 'parity-js.json'), JSON.stringify(parity, null, 1));
    out.parity = 'parity-js.json';
  }

  if (process.env.QC_PERF) {
    await C.evaluate(cdp, C.PROBE);
    await C.evaluate(cdp, 'window.__qcNoFrame = true');
    out.ramCash50 = treeWorkingSet(process.pid);
    out.ctrlF = await C.step('ctrlF', () => C.ctrlF(cdp, wait));
    out.ime = await C.step('ime', () => C.ime(cdp, wait));
    out.wheel50 = await C.step('wheel50', () => C.wheelToEnd(cdp, wait));
    // As shipped: oninput="debounceCall(filterCash)" waits 150 ms before filtering.
    out.keystrokes = await C.step('keystrokes', () => C.split(cdp, () => C.keystrokes(cdp, wait)));
    // The work behind one keystroke without the debounce: filterCash() for each prefix, to the next frame.
    out.filterDirect = C.stats(await C.step('filterDirect', () => qc.js(`(async () => {
      const q = 'thanh toan', ms = [], input = document.getElementById('cash-search-input');
      for (let r = 0; r < 3; r++) for (let i = 1; i <= q.length; i++) {
        input.value = q.slice(0, i);
        const t0 = performance.now();
        filterCash();
        void document.body.offsetHeight;
        ms.push(performance.now() - t0);
      }
      input.value = ''; filterCash();
      return ms;
    })()`)));
    // 5,000 rows through the real renderCashTable: the list holds 3,595 cash vouchers, so it is repeated to 5,000.
    const big = [];
    for (let r = 0; r < 3; r++) {
      await qc.js(`filterCash()`);
      await wait(300);
      big.push(await C.split(cdp, () => qc.js(`(async () => {
        const base = filteredCashList;
        const list = Array.from({ length: 5000 }, (_, i) => base[i % base.length]);
        list.slice = function () { return Array.prototype.slice.call(this, 0, 5000); };
        filteredCashList = list;
        const t0 = performance.now();
        renderCashTable();
        const scriptMs = performance.now() - t0;
        void document.body.offsetHeight;
        return { syncMs: scriptMs, layoutMs: performance.now() - t0, rows: document.querySelectorAll('#cash-table-body tr.clickable-row').length };
      })()`)));
    }
    out.rows5000 = { runs: big, layoutMs: C.stats(big.map(b => b.result.layoutMs)) };
    // Not run: each wheel step waits for a frame, and the hidden window draws one per second (700 steps ≈ 12 min).
    out.wheel5000 = { skipped: 'hidden harness window draws 1 frame/s' };
    out.ramRows5000 = treeWorkingSet(process.pid);
    await qc.js('filterCash()');
    await wait(500);
    out.ramAfter = treeWorkingSet(process.pid);
  }
  dbg.detach();
  fs.writeFileSync(path.join(qc.outDir, `js-${tag}.json`), JSON.stringify(out, null, 1));
  return out;
};
