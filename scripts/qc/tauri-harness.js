'use strict';
// Runs a QC scenario in the Tauri build, like real-app-harness.js does in Electron: the DB is a COPY of --db, the
// frontend is built with --offline (connect-src limited to Tauri IPC, so cloud sync cannot reach the server), and the
// scenario gets the same qc.js / qc.wait / qc.startup. The page is driven through WebView2's DevTools port.
//   node scripts/qc/tauri-harness.js --db <rd_local.db> --out <dir> --scenario <file.js> [--build] [--save-dir <dir>]
// --build runs `cargo tauri build --no-bundle` with the offline frontend first.
// --save-dir makes the PDF save dialog answer <dir>/<default file name> (RD_QC_SAVE_DIR), like real-app-harness.js.
// WebView2 resolves no host names, so a page whose own CSP allows a remote image (the voucher's VietQR code) cannot
// reach the network either; Electron's harness cancels those requests the same way.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const outDir = path.resolve(arg('out', path.join(os.tmpdir(), `rd-tauri-qc-${Date.now()}`)));
const scenarioPath = path.resolve(arg('scenario', path.join(__dirname, 'scenarios', 'smoke.js')));
const exe = path.join(root, 'src-tauri', 'target', 'release', 'rd-accounting.exe');
const port = Number(arg('port', 9333));
const saveDir = arg('save-dir', '');
if (saveDir) fs.mkdirSync(saveDir, { recursive: true });
const wait = (ms) => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(outDir, { recursive: true });

if (process.argv.includes('--build')) {
  const cargo = process.env.CARGO || path.join(os.homedir(), '.cargo', 'bin', 'cargo');
  execFileSync(cargo, ['tauri', 'build', '--no-bundle', '--config', JSON.stringify({ build: { beforeBuildCommand: 'node scripts/tauri-dist.js --offline' } })],
    { cwd: path.join(root, 'src-tauri'), stdio: 'inherit' });
}
const dbSource = arg('db', '');
if (!dbSource) throw new Error('--db is required: the release build would otherwise open the real database');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-tauri-qc-db-'));
const db = path.join(work, 'rd_local.db');
// userData (backups, sync log) and Downloads (Excel exports) live in the temp folder too; RD_OPEN_LOG records what the
// app would open instead of starting Excel, Explorer or a browser.
const userData = path.join(work, 'userData');
const downloads = path.join(userData, 'Downloads');
const openLog = path.join(work, 'opened.txt');
[userData, downloads].forEach(dir => fs.mkdirSync(dir, { recursive: true }));
['', '-wal', '-shm'].forEach(s => { if (fs.existsSync(dbSource + s)) fs.copyFileSync(dbSource + s, db + s); });

async function connect() {
  for (let i = 0; i < 600; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(t => t.type === 'page' && /tauri\.localhost/.test(t.url));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
        return ws;
      }
    } catch (_) { /* WebView2 not listening yet */ }
    await wait(100);
  }
  throw new Error('WebView2 DevTools port did not open');
}

(async () => {
  const t0 = Date.now();
  const child = spawn(exe, [], { stdio: 'ignore', env: { ...process.env, RD_DB_PATH: db, RD_DATA_DIR: userData, RD_DOWNLOADS_DIR: downloads, RD_OPEN_LOG: openLog,
    ...(saveDir ? { RD_QC_SAVE_DIR: path.resolve(saveDir) } : {}),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost"` } });
  let report;
  try {
    const ws = await connect();
    let id = 0;
    const pending = new Map();
    const consoleLines = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      if (msg.method === 'Runtime.exceptionThrown') consoleLines.push({ t: Date.now(), level: 3, message: msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text });
      if (msg.method === 'Runtime.consoleAPICalled') consoleLines.push({ t: Date.now(), level: msg.params.type === 'error' ? 3 : 1,
        message: msg.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 500) });
    };
    const send = (method, params = {}) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
    await send('Runtime.enable');
    const js = async (code) => {
      const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
      return r.result.result.value;
    };
    const ready = await js(`new Promise(resolve => {
      const t0 = performance.now();
      const tick = () => {
        const ok = typeof state !== 'undefined' && state && Array.isArray(state.vouchers) && typeof completeLogin === 'function' && document.readyState === 'complete';
        const overlay = document.getElementById('app-loading-overlay');
        const cs = overlay && getComputedStyle(overlay);
        const loading = !!overlay && !overlay.hidden && !overlay.classList.contains('is-hidden') && cs.display !== 'none' && cs.visibility !== 'hidden';
        if (ok && !loading) resolve({ ms: Math.round(performance.now()), vouchers: state.vouchers.length, partners: (state.partners || []).length, products: (state.products || []).length });
        else if (performance.now() - t0 > 60000) resolve({ timeout: true });
        else setTimeout(tick, 50);
      };
      tick();
    })`);
    const startupMs = Date.now() - t0;
    await js(`(async () => {
      const u = (state.users || []).find(x => x.role === 'admin') || { username: 'admin', name: 'QC', role: 'admin' };
      if (typeof completeLogin === 'function') await completeLogin(u);
      const lo = document.getElementById('login-overlay'); if (lo) lo.style.display = 'none';
      document.querySelectorAll('.toast').forEach(t => t.remove());
    })()`);
    await wait(800);
    const opened = () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').split(/\r?\n/).filter(Boolean) : []);
    const qc = { js, wait, outDir, shell: 'tauri', userData, downloads, opened, consoleLines, errorsSince: (t) => consoleLines.filter(l => l.t >= t && l.level >= 3), startup: { ...ready, startupMs } };
    let result, failure = null;
    try { result = await require(scenarioPath)(qc); } catch (e) { failure = String(e && e.stack || e); }
    report = { shell: 'tauri', scenario: scenarioPath, startup: qc.startup, result, failure, errors: consoleLines.filter(l => l.level >= 3).slice(0, 50) };
    ws.close();
  } catch (e) {
    report = { shell: 'tauri', fatal: String(e && e.stack || e) };
  } finally {
    child.kill();
  }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`[tauri-qc] report ${path.join(outDir, 'report.json')}${report.failure || report.fatal ? ' (failed)' : ''}`);
  await wait(500);
  try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) { /* WebView2 may still hold the file */ }
  process.exit(report.failure || report.fatal ? 1 : 0);
})();
