'use strict';
// Page-side probes shared by the two scenarios (Electron harness for the JS screen, Tauri for the Leptos screen).
// Every `page*` function is self-contained: Electron runs it through executeJavaScript(`(${fn})(arg)`), Tauri
// calls it directly. They read and drive the same DOM ids, so the numbers come from the same measurement code.
// The one switch is `window.__rd` (present only in the Leptos build) for "apply the filter now".
var RDP = (function () {
  const CASES = [
    { name: 'all' },
    { name: 'q:anh', query: 'anh' },
    { name: 'q:anh tam', query: 'anh tam' },
    { name: 'q:tâm (diacritics)', query: 'tâm' },
    { name: 'q:ANH TÂM (upper)', query: 'ANH TÂM' },
    { name: 'q:cty|chi (or)', query: 'cty|chi' },
    { name: 'q:cty, chi (comma)', query: 'cty, chi' },
    { name: 'q:-cty (negation)', query: 'anh -tam' },
    { name: 'q:>10m', query: '>10m' },
    { name: 'q:100k-500k', query: '100k-500k' },
    { name: 'q:=1000000', query: '=1000000' },
    { name: 'q:pt139', query: 'pt139' },
    { name: 'q:no match', query: 'zzzzzz' },
    { name: 'type:receipt', type: 'receipt' },
    { name: 'type:payment', type: 'payment' },
    { name: 'type:needsReview', type: 'needsReview' },
    { name: 'type:general_journal', type: 'general_journal' },
    { name: 'method:111', method: '111' },
    { name: 'method:112', method: '112' },
    { name: 'receipt+112', type: 'receipt', method: '112' },
    { name: 'payment+111', type: 'payment', method: '111' },
    { name: 'dates 2026-01..2026-03', from: '2026-01-01', to: '2026-03-31' },
    { name: 'from 2026-11-01', from: '2026-11-01' },
    { name: 'to 2025-01-31', to: '2025-01-31' },
    { name: 'combo anh+receipt+111+dates', query: 'anh', type: 'receipt', method: '111', from: '2026-01-01', to: '2026-12-31' }
  ];
  // Typed one character at a time; mixes plain letters and diacritics.
  const KEYSTROKES = ['a', 'an', 'anh', 'anh ', 'anh t', 'anh ta', 'anh tam', 'anh tâm', 'cty', 'ct', 'c', 'chị', 'pt1', 'pt13'];

  // --- page side ---------------------------------------------------------------------------------------------
  function pageSetFilters(c) {
    const set = (id, v, ev) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); };
    set('cash-type-filter', c.type || 'all', 'change');
    set('cash-method-filter', c.method || 'all', 'change');
    set('search-cash-from', c.from || '', 'change');
    set('search-cash-to', c.to || '', 'change');
    set('cash-search-input', c.query || '', 'input');
  }

  function pageDblRaf() {
    return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now()))));
  }

  // Runs the filter the way the debounce callback would, then waits for the next frame. Returns ms.
  async function pageApplyNow() {
    const t0 = performance.now();
    if (window.__rd) { await window.__rd.filterNow(); }
    else { clearTimeout(debounceTimers.get(filterCash)); filterCash(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }
    return performance.now() - t0;
  }

  // Frame-clock free: filter, let queued tasks run (setTimeout 0), force style + layout, stop the clock. Paint and
  // compositing are not included. Used for both screens because the hidden Electron window only produces about one
  // frame per second, which would make the frame-based pageApplyNow meaningless there.
  async function pageApplyLayout(perPage) {
    const t0 = performance.now();
    if (window.__rd) { if (perPage) window.__rd.setPerPageNow(perPage); else window.__rd.applyNow(); }
    else { clearTimeout(debounceTimers.get(filterCash)); filterCash(); }
    await new Promise(r => setTimeout(r, 0));
    void document.body.offsetHeight;
    return performance.now() - t0;
  }

  function pageReadState(maxRows) {
    const txt = id => (document.getElementById(id) || {}).innerText || '';
    const rows = [...document.querySelectorAll('#cash-table-body tr')].slice(0, maxRows || 50)
      .map(tr => [...tr.children].map(td => td.innerText.replace(/\s+/g, ' ').trim()));
    const ids = window.__rd ? window.__rd.ids() : filteredCashList.map(v => v.id);
    return {
      info: txt('cash-pagination-info'),
      receiptTotal: txt('cash-filtered-receipt-total'),
      paymentTotal: txt('cash-filtered-payment-total'),
      kpis: ['cash-kpi-cash', 'cash-kpi-bank', 'cash-kpi-receipts', 'cash-kpi-payments'].map(txt),
      domRows: document.querySelectorAll('#cash-table-body tr').length,
      rows, count: ids.length, ids
    };
  }

  // Replicates cash.js filterCash L332 so the JS side can fill to N cash rows the same way the Rust command does.
  function pageFillJs(n) {
    const native = v => { const t = v && v.type; return t === 'receipt' || t === 'payment' || t === 'general_journal' || (typeof t === 'string' && t.startsWith('escrow_')); };
    const touches = v => Array.isArray(v.entries) && v.entries.some(e => e && (/^11[12]/.test(String(e.debit || '').trim()) || /^11[12]/.test(String(e.credit || '').trim())));
    const isCash = v => native(v) || (v.type !== 'sales_quotation' && v.type !== 'purchase_order' && touches(v));
    const real = state.vouchers.filter(isCash);
    let i = 0;
    while (real.length + i < n) {
      const src = real[i % real.length];
      state.vouchers.push(Object.assign({}, src, { id: src.id + '~' + (Math.floor(i / real.length) + 1) }));
      i++;
    }
    return { realCash: real.length, added: i, vouchers: state.vouchers.length };
  }

  // The app's CSP forbids eval, so renderCashTable is swapped from the Node side with a plain script
  // (`var renderCashTable = <source>`); this returns the original's source text (and stashes the original once).
  function pageStashRender() {
    if (!window.__origRender) window.__origRender = renderCashTable;
    return window.__origRender.toString();
  }

  // Filter + sort only, no DOM work: on the JS side renderCashTable is swapped for a no-op, on the Leptos side the
  // wasm export times CashIndex::filter (and the uncached straight port) in a loop. Returns average ms per filter.
  function pageFilterOnly(a, nn) {
    const q = Array.isArray(a) ? a[0] : a, n = Array.isArray(a) ? a[1] : nn;
    if (window.__rd) return window.__rd.filterOnly(q, n);
    const input = document.getElementById('cash-search-input');
    input.value = q;
    filterCash(); // the caller has swapped renderCashTable for a no-op (see electron-cash.js)
    const t0 = performance.now();
    for (let i = 0; i < n; i++) filterCash();
    const ms = (performance.now() - t0) / n;
    const rows = filteredCashList.length;
    return { ms, rows };
  }

  function pageScrollProbe(body) {
    const tb = document.getElementById(body);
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
    // aim the wheel at the first row, or at the top of the scroller when that row sits below the fold (zoomed layouts)
    const aim = Math.max(first.top, visibleTop) > visibleBottom - 40 ? visibleTop : Math.max(first.top, visibleTop);
    // Chromium before 128 reports rects in unzoomed CSS px, later ones in zoomed px; the mouse needs screen px.
    const zs = parseFloat(document.body.style.zoom) || 1;
    const z = zs !== 1 && document.body.getBoundingClientRect().width > innerWidth * 0.98 ? 1 : zs;
    return {
      rows: rows.length,
      x: Math.round((first.left + Math.min(first.width / 2, 200)) * z),
      y: Math.round((aim + Math.min(80, (visibleBottom - aim) / 2)) * z),
      lastBottom: Math.round(last.bottom), visibleBottom: Math.round(visibleBottom)
    };
  }

  function pageLayout() {
    const rect = id => { const e = document.getElementById(id); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
    const doc = document.documentElement;
    const zs = parseFloat(document.body.style.zoom) || 1;
    // multiply a rect by this to get screenshot pixels (see pageScrollProbe)
    const rectScale = zs !== 1 && document.body.getBoundingClientRect().width > innerWidth * 0.98 ? 1 : zs;
    return {
      inner: [innerWidth, innerHeight], dpr: devicePixelRatio, zoom: document.body.style.zoom || '1', rectScale,
      mainContent: rect('main-content'), horizonBand: rect('horizon-band'), table: rect('cash-table-body'),
      overflowX: doc.scrollWidth - doc.clientWidth, theme: document.body.classList.contains('light-theme') ? 'light' : 'dark',
      font: getComputedStyle(document.body).fontFamily.slice(0, 60)
    };
  }

  function pageInstallImeLog() {
    const el = document.getElementById('cash-search-input');
    window.__imeLog = [];
    ['compositionstart', 'compositionupdate', 'compositionend', 'input', 'beforeinput'].forEach(t =>
      el.addEventListener(t, e => window.__imeLog.push({ t: e.type, v: el.value, d: e.data == null ? null : e.data, comp: e.isComposing === true })));
    el.value = ''; el.focus();
    return true;
  }
  function pageReadIme() {
    return { value: document.getElementById('cash-search-input').value, log: window.__imeLog,
      info: document.getElementById('cash-pagination-info').innerText, active: document.activeElement && document.activeElement.id };
  }
  function pageActive() {
    const a = document.activeElement;
    return { id: a && a.id, tag: a && a.tagName, selStart: a && a.selectionStart, selEnd: a && a.selectionEnd, valueLen: a && a.value ? a.value.length : 0 };
  }
  function pageBlur() { document.activeElement && document.activeElement.blur(); const i = document.getElementById('cash-search-input'); i.value = 'abc'; return true; }

  const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
  const round1 = x => Math.round(x * 10) / 10;
  const summarize = a => ({ n: a.length, median: round1(median(a)), p95: round1(pct(a, 0.95)), max: round1(Math.max(...a)), min: round1(Math.min(...a)), all: a.map(round1) });

  const api = { CASES, KEYSTROKES, pageSetFilters, pageDblRaf, pageApplyNow, pageApplyLayout, pageReadState, pageFillJs, pageStashRender, pageFilterOnly, pageScrollProbe, pageLayout, pageInstallImeLog, pageReadIme, pageActive, pageBlur, summarize };
  if (typeof module !== 'undefined') module.exports = api;
  return api;
})();
