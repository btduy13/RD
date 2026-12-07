'use strict';
// Runs a QC scenario inside an app that is ALREADY running with a DevTools port, on its real data and real network:
//   node scripts/qc/attach-scenario.js --port 9341 --scenario scripts/qc/scenarios/live-cloud-parity.js --out <dir>
// Start the app with the port first, e.g. the installed Electron app:
//   & "$env:LOCALAPPDATA\Programs\rd-accounting\Kế toán Rạng Đông.exe" --remote-debugging-port=9341
// or the Tauri app with $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9341'.
// Unlike the harnesses it copies nothing: only read-only scenarios belong here (live-cloud-parity reads the cloud).
const fs = require('fs');
const path = require('path');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const port = Number(arg('port', 9341));
const scenarioPath = path.resolve(arg('scenario', path.join(__dirname, 'scenarios', 'live-cloud-parity.js')));
const outDir = path.resolve(arg('out', path.join(process.cwd(), `qc-attach-${Date.now()}`)));
const wait = ms => new Promise(r => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 600; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(t => t.type === 'page' && !String(t.url).startsWith('devtools://'));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
        return ws;
      }
    } catch (_) { /* app not listening yet */ }
    await wait(200);
  }
  throw new Error(`no page on DevTools port ${port}`);
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const ws = await connect();
  let seq = 0;
  const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); } };
  const send = (method, params) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const js = async code => {
    const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result.result.value;
  };
  const qc = { js, wait, outDir, shell: 'attached' };
  let result, failure = null;
  try { result = await require(scenarioPath)(qc); } catch (e) { failure = String(e && e.stack || e); }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ port, scenario: scenarioPath, result, failure }, null, 2));
  console.log(`[attach] report ${path.join(outDir, 'report.json')}${failure ? ' (failed)' : ''}`);
  ws.close();
  process.exit(failure ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
