'use strict';
// Checks shared by the JS screen (Electron debugger) and the Dioxus screen (WebView2 over CDP).
// Every input goes through CDP Input.*, so both pages see real trusted events.
// `cdp(method, params)` sends one CDP command; `wait(ms)` sleeps.

const evaluate = async (cdp, expression) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text}`);
  return r.result.value;
};

// Waits for the cash list to change after an input: tbody rows, the "Hiển thị ..." line, or the Dioxus
// data-gen attribute. Times from the input event (or __qcT0 set by the caller) to the frame after the change.
const PROBE = `(() => {
  if (window.__qcProbe) return true;
  window.__qcProbe = true;
  document.addEventListener('input', e => { if (e.target && e.target.id === 'cash-search-input') window.__qcT0 = performance.now(); }, true);
  window.__qcArm = (timeoutMs) => {
    window.__qcPending = new Promise(res => {
      let done = false;
      const finish = v => { if (done) return; done = true; mo.disconnect(); res(v); };
      // layoutMs: change applied plus a forced style/layout (no paint). frameMs: to the next frame, skipped when
      // __qcNoFrame is set (the hidden Electron harness window runs requestAnimationFrame at 1 Hz).
      const mo = new MutationObserver(() => {
        const t0 = window.__qcT0, tMut = performance.now();
        mo.disconnect();
        void document.body.offsetHeight;
        const r = { changeMs: tMut - t0, layoutMs: performance.now() - t0, rowsAtFrame: tb.querySelectorAll('tr').length };
        if (window.__qcNoFrame) return finish(r);
        requestAnimationFrame(() => setTimeout(() => finish({ ...r, frameMs: performance.now() - t0 }), 0));
      });
      const tb = document.getElementById('cash-table-body');
      const info = document.getElementById('cash-pagination-info');
      const bar = document.querySelector('#view-cash .actions-bar');
      mo.observe(tb, { childList: true, subtree: true, characterData: true });
      mo.observe(info, { childList: true, subtree: true, characterData: true });
      if (bar) mo.observe(bar, { attributes: true, attributeFilter: ['data-gen'] });
      setTimeout(() => finish({ timeout: true }), timeoutMs);
    });
    return true;
  };
  return true;
})()`;

const state = cdp => evaluate(cdp, `(() => {
  const i = document.getElementById('cash-search-input');
  return { value: i.value, info: document.getElementById('cash-pagination-info').textContent.trim(),
    rows: document.querySelectorAll('#cash-table-body tr.clickable-row').length,
    active: document.activeElement ? document.activeElement.id : null, selStart: i.selectionStart, selEnd: i.selectionEnd };
})()`);

const key = async (cdp, k, code, vk, modifiers = 0) => {
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
};
const backspace = cdp => key(cdp, 'Backspace', 'Backspace', 8);

// One input that should change the list; returns the timing.
const timed = async (cdp, act, timeoutMs = 3000) => {
  await evaluate(cdp, `window.__qcArm(${timeoutMs})`);
  await act();
  return evaluate(cdp, 'window.__qcPending');
};

const focusSearch = async (cdp, wait) => {
  await evaluate(cdp, `(() => { const i = document.getElementById('cash-search-input'); i.focus(); i.select(); return true; })()`);
  // Clear through a real key so the app state follows.
  const s = await state(cdp);
  if (s.value) { await backspace(cdp); await wait(400); }
};

const stats = xs => {
  const v = xs.filter(x => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const q = p => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { n: v.length, min: +v[0].toFixed(1), median: +q(0.5).toFixed(1), p90: +q(0.9).toFixed(1), max: +v[v.length - 1].toFixed(1) };
};

async function keystrokes(cdp, wait, { query = 'thanh toan', runs = 3 } = {}) {
  const typed = [], deleted = [], timeouts = [];
  for (let r = 0; r < runs; r++) {
    await focusSearch(cdp, wait);
    for (const ch of query) {
      const t = await timed(cdp, () => cdp('Input.insertText', { text: ch }));
      if (t.timeout) timeouts.push(`type ${ch}`); else typed.push(t);
    }
    for (let i = 0; i < query.length; i++) {
      const t = await timed(cdp, () => backspace(cdp));
      if (t.timeout) timeouts.push('backspace'); else deleted.push(t);
    }
  }
  const all = [...typed, ...deleted];
  return { query, layoutMs: stats(all.map(t => t.layoutMs)), frameMs: stats(all.map(t => t.frameMs)),
    typeLayoutMs: stats(typed.map(t => t.layoutMs)), deleteLayoutMs: stats(deleted.map(t => t.layoutMs)), timeouts };
}

// Scroll position probe (from scripts/qc/scenarios/list-scroll.js). Old Chromium (Electron 31) reports rects without
// body zoom, new Chromium (WebView2) with it; CDP mouse events need screen coordinates either way.
const SCROLL_PROBE = `(() => {
  const tb = document.getElementById('cash-table-body');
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
  const z = parseFloat(document.body.style.zoom) || 1;
  const rectsUnzoomed = Math.abs(document.body.getBoundingClientRect().width * z - window.innerWidth) < 4 && z !== 1;
  const s = rectsUnzoomed ? z : 1;
  return { rows: rows.length, x: Math.round((first.left + Math.min(first.width / 2, 200)) * s),
    y: Math.round((Math.max(first.top, visibleTop) + Math.min(80, (visibleBottom - Math.max(first.top, visibleTop)) / 2)) * s),
    lastBottom: Math.round(last.bottom), visibleBottom: Math.round(visibleBottom), rectScale: s };
})()`;

async function wheelToEnd(cdp, wait) {
  await evaluate(cdp, `document.querySelectorAll('.table-responsive, .content-body').forEach(e => { e.scrollTop = 0; }), true`);
  await wait(100);
  const start = await evaluate(cdp, SCROLL_PROBE);
  if (!start.rows) return { skipped: 'no rows' };
  const t0 = Date.now();
  let wheels = 0;
  for (let i = 0; i < 1500; i++) {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: start.x, y: start.y, deltaX: 0, deltaY: 600 });
    wheels++;
    if (i % 5 === 4) {
      await wait(60);
      const now = await evaluate(cdp, SCROLL_PROBE);
      if (now.lastBottom <= now.visibleBottom + 1) break;
    }
  }
  await wait(150);
  const end = await evaluate(cdp, SCROLL_PROBE);
  return { ok: end.lastBottom <= end.visibleBottom + 1, rows: end.rows, wheels, ms: Date.now() - t0, lastRowHiddenPx: Math.max(0, end.lastBottom - end.visibleBottom) };
}

async function ctrlF(cdp, wait) {
  await evaluate(cdp, `(() => { const i = document.getElementById('cash-search-input'); i.value = 'abc'; i.blur(); document.body.focus(); return true; })()`);
  await key(cdp, 'f', 'KeyF', 70, 2);
  await wait(200);
  const s = await state(cdp);
  const ok = s.active === 'cash-search-input' && s.selStart === 0 && s.selEnd === s.value.length;
  // The selected "abc" was set without an input event; delete it with a real key so the list returns to all rows.
  await backspace(cdp);
  await wait(400);
  return { ok, ...s };
}

// Two ways a Vietnamese IME delivers "nguyễn": TSF composition (Windows Telex keyboard) and Unikey-style
// backspace-and-replace. `expectInfo` is the "Hiển thị ..." line the filter must reach for "nguyễn".
async function ime(cdp, wait) {
  const out = {};
  await focusSearch(cdp, wait);
  const steps = ['n', 'ng', 'ngu', 'nguy', 'nguye', 'nguyê', 'nguyên', 'nguyễn'];
  const during = [];
  for (const text of steps) {
    await cdp('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await wait(40);
    during.push((await state(cdp)).value);
  }
  await cdp('Input.insertText', { text: 'nguyễn' });
  await wait(600);
  const s1 = await state(cdp);
  out.composition = { value: s1.value, info: s1.info, ok: s1.value === 'nguyễn', valueDuringComposition: during, compositionIntact: during.every((v, i) => v === steps[i]) };

  await focusSearch(cdp, wait);
  for (const ch of 'nguye') { await cdp('Input.insertText', { text: ch }); await wait(30); }
  await backspace(cdp); await cdp('Input.insertText', { text: 'ê' }); await wait(30);
  await cdp('Input.insertText', { text: 'n' }); await wait(30);
  await backspace(cdp); await backspace(cdp); await cdp('Input.insertText', { text: 'ễn' });
  await wait(600);
  const s2 = await state(cdp);
  out.unikey = { value: s2.value, info: s2.info, ok: s2.value === 'nguyễn' };
  await focusSearch(cdp, wait);
  return out;
}

// Renderer time split (CDP Performance.getMetrics, seconds → ms) across `fn`: where the time of one operation went.
async function split(cdp, fn) {
  await cdp('Performance.enable', {});
  const get = async () => Object.fromEntries((await cdp('Performance.getMetrics', {})).metrics.map(m => [m.name, m.value]));
  const a = await get();
  const result = await fn();
  const b = await get();
  const d = k => +(((b[k] || 0) - (a[k] || 0)) * 1000).toFixed(1);
  return { result, scriptMs: d('ScriptDuration'), styleMs: d('RecalcStyleDuration'), layoutMs: d('LayoutDuration'), taskMs: d('TaskDuration'),
    nodesAfter: b.Nodes, jsHeapMB: +((b.JSHeapUsedSize || 0) / 1048576).toFixed(1) };
}

// Runs one check with a deadline so a stuck CDP call shows up as an error in the report instead of a hang.
async function step(name, fn, ms = 120000) {
  const t0 = Date.now();
  console.log(`[qc] ${name} ...`);
  let timer;
  try {
    const v = await Promise.race([fn(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${ms} ms`)), ms); })]);
    console.log(`[qc] ${name} done in ${Date.now() - t0} ms`);
    return v;
  } catch (e) {
    console.log(`[qc] ${name} FAILED: ${e.message}`);
    return { error: e.message };
  } finally { clearTimeout(timer); }
}

module.exports = { split, step, evaluate, PROBE, state, timed, keystrokes, wheelToEnd, ctrlF, ime, stats, focusSearch, backspace };
