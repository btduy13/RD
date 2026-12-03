'use strict';
// Scenario for scripts/qc/real-app-harness.js: the same probes as tauri-scenario.js, run on the JS cash screen.
// Mode and options come from env RD_CASH_MODE / RD_CASH_OPTS (JSON). Nothing is written to the database copy.
const fs = require('fs');
const path = require('path');
const RDP = require('./probe-lib.js');

module.exports = async (qc) => {
  const mode = process.env.RD_CASH_MODE || 'parity';
  const O = JSON.parse(process.env.RD_CASH_OPTS || '{}');
  const run = (fn, arg) => qc.js(`(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`);
  const dbg = qc.win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const cdp = (m, p) => dbg.sendCommand(m, p || {});
  const out = { mode };

  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}#toast-container{display:none!important}</style>')`);
  await qc.js(`switchTab('cash')`);
  out.ua = await qc.js('navigator.userAgent');
  await qc.wait(900);
  // The JS screen mounts a voucher detail pane around the list (js/modules/voucher-detail-pane.js) that the Leptos
  // spike does not port. `pane: "off"` closes it the way scenarios/list-scroll.js does, giving the like-for-like list.
  // The pane is mounted lazily (voucher-detail-pane.js), so wait for its toggle and use the app's own switch; removing the
  // class once raced the mount at 1600x900 and left the pane open in the "off" run.
  const paneOpen = () => qc.js(`document.querySelectorAll('.vdp-split.is-open').length`);
  if (O.pane === 'off') {
    for (let i = 0; i < 40; i++) {
      const st = await qc.js(`({ toggle: !!document.querySelector('.vdp-toggle'), open: document.querySelectorAll('.vdp-split.is-open').length })`);
      if (st.toggle && st.open === 0) break;
      if (st.toggle) await qc.js(`document.querySelector('.vdp-toggle').click()`);
      await qc.wait(300);
    }
    await qc.wait(300);
    out.paneOpenAfterOff = await paneOpen();
    if (out.paneOpenAfterOff !== 0) throw new Error('voucher pane is still open');
  }
  if (O.zoom && O.zoom !== 1) { await qc.js(`applyFontSizeScale(${O.zoom})`); await qc.wait(500); }
  // The page CSP has no unsafe-eval: renderCashTable is replaced by a plain script built on this side.
  const setRender = src => qc.js('var renderCashTable = ' + src);
  const restoreRender = async () => setRender(await run(RDP.pageStashRender));
  const patchRenderAll = async n => setRender((await run(RDP.pageStashRender)).replace(/itemsPerPage/g, String(n)));
  const reset = async () => { await run(RDP.pageSetFilters, {}); await run(RDP.pageApplyNow); await qc.wait(250); };
  const rep = async n => { const a = []; for (let i = 0; i < n; i++) a.push(await run(RDP.pageApplyLayout)); return a; };

  if (mode === 'shots') {
    out.layout = await run(RDP.pageLayout);
    out.state = await run(RDP.pageReadState, 3);
    out.shot = await qc.shot(O.name || 'js');
  }

  if (mode === 'parity') {
    out.cases = [];
    for (const c of RDP.CASES) {
      await run(RDP.pageSetFilters, c);
      await run(RDP.pageApplyNow);
      await qc.wait(250);
      out.cases.push({ name: c.name, ...(await run(RDP.pageReadState, 50)) });
    }
    await reset();
  }

  if (mode === 'perf') {
    out.real = { cashRows: (await run(RDP.pageReadState, 0)).count };
    out.real.applyPage1 = RDP.summarize(await rep(7));
    out.fill = await run(RDP.pageFillJs, 5000);
    await reset();
    out.applyPage1_5000 = RDP.summarize(await rep(9));
    const all = [];
    for (let i = 0; i < 3; i++) {
      await restoreRender(); await run(RDP.pageApplyNow); await qc.wait(300);
      await patchRenderAll(5000);
      all.push({ total_ms: await run(RDP.pageApplyLayout) });
      await qc.wait(300);
    }
    out.showAll5000 = { runs: all, domRows: (await run(RDP.pageReadState, 0)).domRows };
    await restoreRender(); await run(RDP.pageApplyNow); await qc.wait(300);
    const ks = [];
    for (const k of RDP.KEYSTROKES) {
      await qc.js(`(() => { const i = document.getElementById('cash-search-input'); i.value = ${JSON.stringify(k)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      ks.push({ q: k, ms: await run(RDP.pageApplyLayout) });
      await qc.wait(60);
    }
    out.keystrokes = { rows: 5000, ...RDP.summarize(ks.map(x => x.ms)), perKey: ks.map(x => [x.q, Math.round(x.ms * 10) / 10]) };
    out.filterOnly = {};
    await run(RDP.pageStashRender);
    for (const q of ['anh tam', 'tâm', '>10m', 'zzzzzz']) {
      await setRender('function () {}');
      out.filterOnly[q] = await run(RDP.pageFilterOnly, [q, 20]);
      await restoreRender();
    }
    await restoreRender();
    await reset();
  }

  if (mode === 'ime') {
    const comp = text => cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    const ok = await run(RDP.pageInstallImeLog);
    const steps = [];
    for (const t of ['t', 'ta', 'tâ', 'tâm']) { steps.push({ t, r: await comp(t) }); await qc.wait(30); }
    steps.push({ commit: await cdp('Input.insertText', { text: 'tâm' }) });
    await qc.wait(400);
    out.telex = { installed: ok, steps, ...(await run(RDP.pageReadIme)) };
    await run(RDP.pageInstallImeLog);
    await qc.js(`document.getElementById('cash-search-input').value = ''`);
    await cdp('Input.insertText', { text: 'ANH TÂM' });
    await qc.wait(400);
    out.upper = await run(RDP.pageReadIme);
    out.upperState = await run(RDP.pageReadState, 0);
    await qc.js(`(() => { const i = document.getElementById('cash-search-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await qc.wait(300);
    await run(RDP.pageInstallImeLog);
    await comp('anh t');
    await qc.wait(400);
    const mid = await run(RDP.pageReadIme);
    await comp('anh tâ');
    await qc.wait(400);
    out.open = { mid, after: await run(RDP.pageReadIme) };
    await cdp('Input.insertText', { text: 'anh tâm' });
    await qc.wait(400);
    out.openCommitted = await run(RDP.pageReadIme);
    await reset();
  }

  if (mode === 'keys') {
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    const keyEv = (type) => cdp('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70 });
    await run(RDP.pageBlur);
    out.before = await run(RDP.pageActive);
    await keyEv('rawKeyDown'); await keyEv('keyUp');
    await qc.wait(200);
    out.afterCtrlF = await run(RDP.pageActive);
    await qc.js(`document.getElementById('cash-search-input').setSelectionRange(1, 1)`);
    await keyEv('rawKeyDown'); await keyEv('keyUp');
    await qc.wait(200);
    out.afterSecond = await run(RDP.pageActive);
    await qc.js(`document.getElementById('cash-search-input').value = ''`);
  }

  if (mode === 'scroll') {
    out.scroll = [];
    const c = O;
    if (c.fill) { await run(RDP.pageFillJs, c.fill); await reset(); }
    if (c.perPage && c.perPage > 50) { await patchRenderAll(c.perPage); await run(RDP.pageApplyNow); }
    await qc.wait(500);
    await qc.js(`document.querySelectorAll('.table-responsive, .content-body').forEach(e => { e.scrollTop = 0; })`);
    await qc.wait(100);
    const start = await run(RDP.pageScrollProbe, 'cash-table-body');
    let wheels = 0;
    for (let i = 0; i < 400; i++) {
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: start.x, y: start.y, deltaX: 0, deltaY: c.perPage > 50 ? 4000 : 600 });
      wheels++;
      if (i % 5 === 4) { await qc.wait(40); const n = await run(RDP.pageScrollProbe, 'cash-table-body'); if (n.lastBottom <= n.visibleBottom + 1) break; }
    }
    await qc.wait(200);
    const end = await run(RDP.pageScrollProbe, 'cash-table-body');
    out.scroll.push({ name: O.name, rows: end.rows, wheels, ok: end.lastBottom <= end.visibleBottom + 1, lastRowHiddenPx: Math.max(0, end.lastBottom - end.visibleBottom) });
    out.layout = await run(RDP.pageLayout);
  }

  if (mode === 'ram') {
    if (O.fill) { await run(RDP.pageFillJs, O.fill); await reset(); }
    if (O.allRows) { await patchRenderAll(O.fill || 5000); await run(RDP.pageApplyNow); }
    await qc.wait(1500);
    out.ram = await run(RDP.pageReadState, 0).then(s => ({ filtered: s.count, domRows: s.domRows }));
    // The runner samples memory while the page idles; it starts when this file appears.
    fs.writeFileSync(path.join(qc.outDir, 'idle.flag'), String(Date.now()));
    await qc.wait(O.holdMs || 7000);
  }

  if (O.pane === 'off') { out.paneOpenEnd = await paneOpen(); if (out.paneOpenEnd !== 0) throw new Error('voucher pane re-opened during the run'); }
  dbg.detach();
  return out;
};
