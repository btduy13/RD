// Runs inside the Leptos screen (Tauri WebView2). run-leptos.js prepends probe-lib.js and `window.__RD_OPTS__`.
// Modes: shots, parity, perf, ime, keys, scroll, ram. The result goes to the Rust `spike_report` command.
(async () => {
  const O = window.__RD_OPTS__ || {};
  const inv = (c, a) => window.__TAURI__.core.invoke(c, a);
  const cdp = async (method, params) => JSON.parse(await inv('cdp', { method, params: JSON.stringify(params || {}) }) || '{}');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (fn, ms = 60000) => { const t = performance.now(); while (performance.now() - t < ms) { if (fn()) return true; await sleep(25); } throw new Error('timeout: ' + fn); };
  const out = { mode: O.mode, errors: [] };
  window.addEventListener('error', e => out.errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', e => out.errors.push('rejection: ' + String(e.reason)));

  const zoomTo = z => { document.body.style.zoom = z; document.body.style.height = (100 / z) + 'vh'; document.body.style.width = (100 / z) + 'vw'; };
  const viewport = (w, h) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const reset = async () => { RDP.pageSetFilters({}); await RDP.pageApplyNow(); await sleep(200); };

  try {
    await waitFor(() => window.__rd && window.__rd.ready || window.__rd_error);
    if (window.__rd_error) throw new Error('load failed: ' + window.__rd_error);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    out.ua = navigator.userAgent;
    document.head.insertAdjacentHTML('beforeend', '<style>#toast-container{display:none!important}</style>');
    out.firstLoad = window.__rd_first_load;
    out.firstLoadBackend = await inv('last_load_timings');

    if (O.mode === 'shots') {
      out.shots = [];
      for (const c of O.configs) {
        await viewport(c.w, c.h);
        zoomTo(c.zoom || 1);
        await sleep(700);
        const r = await cdp('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await inv('save_png', { path: O.outDir + '\\leptos-' + c.name + '.png', data: r.data });
        out.shots.push({ name: c.name, layout: RDP.pageLayout(), state: RDP.pageReadState(3) });
      }
    }

    if (O.mode === 'parity') {
      out.cases = [];
      for (const c of RDP.CASES) {
        RDP.pageSetFilters(c);
        await RDP.pageApplyNow();
        await sleep(250);
        out.cases.push({ name: c.name, ...RDP.pageReadState(50) });
      }
      await reset();
    }

    if (O.mode === 'perf') {
      // Layout metric (same page function as the JS screen) and, only here, the frame metric: this window has a real 60 Hz clock.
      const rep = async n => { const a = []; for (let i = 0; i < n; i++) a.push(await RDP.pageApplyLayout()); return a; };
      const repFrame = async n => { const a = []; for (let i = 0; i < n; i++) a.push(await RDP.pageApplyNow()); return a; };
      out.real = { cashRows: window.__rd.info().filtered, vouchers: out.firstLoad.vouchers };
      out.real.applyPage1 = RDP.summarize(await rep(7));
      out.real.applyPage1Frame = RDP.summarize(await repFrame(7));
      // 5,000 cash rows: data reload end to end (IPC + parse + index + first paint of page 1).
      out.fill = [];
      for (let i = 0; i < 3; i++) {
        const s = await window.__rd.reload(5000);
        out.fill.push({ ...s, backend: await inv('last_load_timings') });
      }
      await reset();
      out.applyPage1_5000 = RDP.summarize(await rep(9));
      out.applyPage1_5000Frame = RDP.summarize(await repFrame(9));
      // all 5,000 rows in one page
      const all = [];
      for (let i = 0; i < 3; i++) {
        await RDP.pageApplyLayout(50);
        await sleep(300);
        all.push({ total_ms: await RDP.pageApplyLayout(5000) });
        await sleep(300);
        out.showAll5000Frame = (out.showAll5000Frame || []);
        await window.__rd.setPerPage(50);
        await sleep(300);
        out.showAll5000Frame.push((await window.__rd.setPerPage(5000)).total_ms);
        await sleep(300);
      }
      out.showAll5000 = { runs: all, domRows: window.__rd.info().dom_rows };
      await window.__rd.setPerPage(50);
      await sleep(300);
      // keystrokes with 5,000 cash rows
      const ks = [], ksFrame = [];
      const input = document.getElementById('cash-search-input');
      for (const k of RDP.KEYSTROKES) {
        input.value = k;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        ks.push({ q: k, ms: await RDP.pageApplyLayout() });
        await sleep(60);
      }
      for (const k of RDP.KEYSTROKES) {
        input.value = k;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        ksFrame.push(await RDP.pageApplyNow());
        await sleep(60);
      }
      out.keystrokesFrame = RDP.summarize(ksFrame);
      out.keystrokes = { rows: 5000, ...RDP.summarize(ks.map(x => x.ms)), perKey: ks.map(x => [x.q, Math.round(x.ms * 10) / 10]) };
      // what the filter alone costs (no DOM), to split the keystroke number into filter and render
      out.filterOnly = {};
      for (const q of ['anh tam', 'tâm', '>10m', 'zzzzzz']) out.filterOnly[q] = RDP.pageFilterOnly(q, 20);
      await reset();
    }

    if (O.mode === 'ime') {
      const ok = RDP.pageInstallImeLog();
      const comp = async (text) => cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      const steps = [];
      // Telex "tâm": t, a, a -> â, m
      for (const t of ['t', 'ta', 'tâ', 'tâm']) { steps.push({ t, r: await comp(t) }); await sleep(30); }
      steps.push({ commit: await cdp('Input.insertText', { text: 'tâm' }) });
      await sleep(400);
      out.telex = { installed: ok, steps, ...RDP.pageReadIme() };
      // committed diacritics, typed as text: accents must match without accents and the reverse.
      RDP.pageInstallImeLog();
      document.getElementById('cash-search-input').value = '';
      await cdp('Input.insertText', { text: 'ANH TÂM' });
      await sleep(400);
      out.upper = RDP.pageReadIme();
      out.upperState = RDP.pageReadState(0);
      document.getElementById('cash-search-input').value = '';
      document.getElementById('cash-search-input').dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
      // composition left open while the debounce fires: the field must not be rewritten under the IME
      RDP.pageInstallImeLog();
      await comp('anh t');
      await sleep(400);
      const mid = RDP.pageReadIme();
      await comp('anh tâ');
      await sleep(400);
      out.open = { mid, after: RDP.pageReadIme() };
      await cdp('Input.insertText', { text: 'anh tâm' });
      await sleep(400);
      out.openCommitted = RDP.pageReadIme();
      await reset();
    }

    if (O.mode === 'keys') {
      const keyEv = (type, extra) => cdp('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, ...extra });
      RDP.pageBlur();
      out.before = RDP.pageActive();
      await keyEv('rawKeyDown'); await keyEv('keyUp');
      await sleep(200);
      out.afterCtrlF = RDP.pageActive();
      // second Ctrl+F while the field has focus must be ignored (the JS app returns early)
      document.getElementById('cash-search-input').setSelectionRange(1, 1);
      await keyEv('rawKeyDown'); await keyEv('keyUp');
      await sleep(200);
      out.afterSecond = RDP.pageActive();
      document.getElementById('cash-search-input').value = '';
    }

    if (O.mode === 'scroll') {
      out.scroll = [];
      for (const c of O.configs) {
        await viewport(c.w, c.h);
        zoomTo(c.zoom || 1);
        await window.__rd.reload(c.fill || 0);
        await window.__rd.setPerPage(c.perPage || 50);
        await sleep(500);
        document.querySelectorAll('.table-responsive, .content-body').forEach(e => { e.scrollTop = 0; });
        await sleep(100);
        const start = RDP.pageScrollProbe('cash-table-body');
        let wheels = 0;
        for (let i = 0; i < 400; i++) {
          await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: start.x, y: start.y, deltaX: 0, deltaY: (c.perPage || 50) > 50 ? 4000 : 600 });
          wheels++;
          if (i % 5 === 4) { await sleep(40); const n = RDP.pageScrollProbe('cash-table-body'); if (n.lastBottom <= n.visibleBottom + 1) break; }
        }
        await sleep(200);
        const end = RDP.pageScrollProbe('cash-table-body');
        out.scroll.push({ name: c.name, start, end, rows: end.rows, wheels, ok: end.lastBottom <= end.visibleBottom + 1, lastRowHiddenPx: Math.max(0, end.lastBottom - end.visibleBottom) });
      }
    }

    if (O.mode === 'ram') {
      if (O.fill) await window.__rd.reload(O.fill);
      if (O.allRows) await window.__rd.setPerPage(O.fill || 5000);
      await sleep(1500);
      out.ram = window.__rd.info();
    }
  } catch (e) {
    out.failure = String((e && e.stack) || e);
  }
  await inv('spike_report', { report: JSON.stringify(out) });
})();
