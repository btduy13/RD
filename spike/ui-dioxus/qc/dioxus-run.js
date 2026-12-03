'use strict';
// Starts the Dioxus spike with WebView2 remote debugging on, drives it over CDP with the same checks as the JS run.
//   node spike/ui-dioxus/qc/dioxus-run.js --exe <rd-spike-dioxus.exe> --out <dir> --width 1600 --height 900
//        [--zoom 1.3] [--perf] [--shell <js run>/shell.json] [--port 9333]
// Writes shot-<w>x<h>[@zoom].png and dioxus-<tag>.json into --out.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const C = require('./checks');
const { treeWorkingSet } = require('./ram');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = k => process.argv.includes(`--${k}`);
const wait = ms => new Promise(r => setTimeout(r, ms));

async function connect(port, deadline) {
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find(t => t.type === 'page' && t.url.startsWith('http://dioxus.index.html'));
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('CDP endpoint never came up');
    await wait(50);
  }
}

function cdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(`${msg.error.message}`)) : res(msg.result);
      }
    };
    ws.onerror = reject;
    ws.onopen = () => resolve({
      send: (method, params = {}) => new Promise((res, rej) => { pending.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); }),
      close: () => ws.close()
    });
  });
}

(async () => {
  const exe = path.resolve(arg('exe'));
  const outDir = path.resolve(arg('out'));
  const W = Number(arg('width', 1600)), H = Number(arg('height', 900)), zoom = Number(arg('zoom', 1));
  const port = arg('port', '9333');
  fs.mkdirSync(outDir, { recursive: true });
  const webviewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-spike-dioxus-wv-'));
  const env = { ...process.env, RD_SPIKE_CDP_PORT: port, RD_SPIKE_WIDTH: String(W), RD_SPIKE_HEIGHT: String(H), RD_SPIKE_WEBVIEW_DIR: webviewDir };
  if (zoom !== 1) env.RD_SPIKE_ZOOM = String(zoom);
  if (arg('shell')) env.RD_SPIKE_SHELL = path.resolve(arg('shell'));

  const spawnedAt = Date.now();
  const child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => { stdout += d; });
  const out = { size: `${W}x${H}`, zoom };
  try {
    const client = await cdpClient(await connect(port, Date.now() + 30000));
    const cdp = client.send;
    // Rows on screen: the page records the frame after the first #cash-table-body row (src/shell.rs).
    for (let i = 0; i < 600; i++) {
      const at = await C.evaluate(cdp, 'window.__firstRowsAt || 0');
      if (at) { out.spawnToFirstRowsMs = Math.round(at - spawnedAt); break; }
      await wait(50);
    }
    if (!out.spawnToFirstRowsMs) {
      const html = await C.evaluate(cdp, 'document.documentElement.outerHTML');
      fs.writeFileSync(path.join(outDir, 'debug-page.html'), html);
      throw new Error(`no cash rows after 30 s; page saved to debug-page.html; app output:\n${stdout}`);
    }
    out.load = (stdout.split('\n').find(l => l.includes('"spike":"startup"')) || '').trim();
    out.loadParsed = out.load ? JSON.parse(out.load) : null;
    await C.evaluate(cdp, `document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>'), true`);
    await wait(600);
    out.viewport = await C.evaluate(cdp, '({ inner: [innerWidth, innerHeight], dpr: devicePixelRatio, ua: navigator.userAgent })');
    out.first = await C.state(cdp);
    const tag = `${W}x${H}${zoom !== 1 ? `@${zoom}` : ''}`;
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, `shot-${tag}.png`), Buffer.from(shot.data, 'base64'));

    if (flag('perf')) {
      await C.evaluate(cdp, C.PROBE);
      out.ramCash50 = treeWorkingSet(child.pid);
      out.ctrlF = await C.step('ctrlF', () => C.ctrlF(cdp, wait));
      out.ime = await C.step('ime', () => C.ime(cdp, wait));
      out.wheel50 = await C.step('wheel50', () => C.wheelToEnd(cdp, wait));
      out.keystrokes = await C.step('keystrokes', () => C.split(cdp, () => C.keystrokes(cdp, wait)));
      const setSize = n => C.timed(cdp, () => C.evaluate(cdp, `(() => {
        const s = document.getElementById('spike-page-size'); s.value = '${n}';
        window.__qcT0 = performance.now(); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`), 20000);
      const big = [];
      for (let r = 0; r < 3; r++) {
        await setSize(50);
        await wait(300);
        const t = await C.split(cdp, () => setSize(5000));
        t.result.rows = (await C.state(cdp)).rows;
        big.push(t);
      }
      out.rows5000 = { runs: big, layoutMs: C.stats(big.map(b => b.result.layoutMs)), frameMs: C.stats(big.map(b => b.result.frameMs)),
        changeMs: C.stats(big.map(b => b.result.changeMs)) };
      out.wheel5000 = await C.step('wheel5000', () => C.wheelToEnd(cdp, wait), 300000);
      out.ramRows5000 = treeWorkingSet(child.pid);
      await setSize(50);
      await wait(500);
      out.ramAfter = treeWorkingSet(child.pid);
    }
    // Every URL the page loaded since start: shows nothing left the machine.
    out.resourceOrigins = await C.evaluate(cdp, `[...new Set(performance.getEntriesByType('resource').map(e => new URL(e.name).origin))]`);
    client.close();
    fs.writeFileSync(path.join(outDir, `dioxus-${tag}.json`), JSON.stringify(out, null, 1));
    console.log(JSON.stringify(out, null, 1));
  } finally {
    try { execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* already gone */ }
    await wait(800);
    fs.rmSync(webviewDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
})().catch(e => { console.error(e); process.exit(1); });
