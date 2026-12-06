'use strict';
// Runs a QC scenario in the Tauri build, like real-app-harness.js does in Electron, so the same scenario files run on both:
// the DB is a COPY of --db, the frontend is built with --offline (connect-src limited to Tauri IPC, so cloud sync cannot
// reach the server), and the scenario gets the same qc.js / qc.shot / qc.wait / qc.win / qc.startup. The page is driven
// through WebView2's DevTools port (CDP), which gives everything the scenarios use; tauri-driver (WebDriver) is not needed.
//   node scripts/qc/tauri-harness.js --db <rd_local.db> --out <dir> --scenario <file.js> [--width 1440] [--height 900]
//        [--zoom 1.3] [--exe <rd-accounting.exe>] [--build] [--save-dir <dir>]
// --width/--height are the WINDOW size like Electron's BrowserWindow: the page viewport is that minus the Windows frame
//   (FRAME below), so a 1024x700 run sees the same 1008x661 viewport in both shells. The real window stays maximized and the
//   viewport is emulated (Emulation.setDeviceMetricsOverride), which is also how qc.win.setContentSize works.
// --zoom is the app's own font scale (applyFontSizeScale), 1.3 = 130%.
// --exe, or RD_TAURI_EXE, or <CARGO_TARGET_DIR>/release, or src-tauri/target/release: the build to run.
// --build runs `cargo tauri build --no-bundle` with the offline frontend first.
// --save-dir makes the PDF save dialog answer <dir>/<default file name> (RD_QC_SAVE_DIR), like real-app-harness.js.
// Isolation per run: a fresh DevTools port, a fresh WebView2 user-data folder (so localStorage such as the theme or font
// scale never leaks from one run to the next or into an installed copy) and, at the end, the whole process tree is killed and
// awaited. A second run started while the previous run's WebView2 processes were still alive used to fail at startup.
// WebView2 resolves no host names, so a page whose own CSP allows a remote image (the voucher's VietQR code) cannot
// reach the network either; Electron's harness cancels those requests the same way.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const outDir = path.resolve(arg('out', path.join(os.tmpdir(), `rd-tauri-qc-${Date.now()}`)));
const scenarioPath = path.resolve(arg('scenario', path.join(__dirname, 'scenarios', 'smoke.js')));
const width = Number(arg('width', 1440));
const height = Number(arg('height', 900));
const zoom = Number(arg('zoom', 1));
// Window frame of a decorated window at 100% DPI (what Electron's BrowserWindow loses to the title bar and borders on Windows 11).
const FRAME = { w: 16, h: 39 };
const saveDir = arg('save-dir', '');
if (saveDir) fs.mkdirSync(saveDir, { recursive: true });
const wait = (ms) => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(outDir, { recursive: true });

function resolveExe() {
  const explicit = arg('exe', process.env.RD_TAURI_EXE || '');
  if (explicit) return path.resolve(explicit);
  const fromTargetDir = process.env.CARGO_TARGET_DIR && path.join(process.env.CARGO_TARGET_DIR, 'release', 'rd-accounting.exe');
  if (fromTargetDir && fs.existsSync(fromTargetDir)) return fromTargetDir;
  return path.join(root, 'src-tauri', 'target', 'release', 'rd-accounting.exe');
}

if (process.argv.includes('--build')) {
  const cargo = process.env.CARGO || path.join(os.homedir(), '.cargo', 'bin', 'cargo');
  execFileSync(cargo, ['tauri', 'build', '--no-bundle', '--config', JSON.stringify({ build: { beforeBuildCommand: 'node scripts/tauri-dist.js --offline' } })],
    { cwd: path.join(root, 'src-tauri'), stdio: 'inherit' });
}
const exe = resolveExe();
const dbSource = arg('db', '');
if (!dbSource) throw new Error('--db is required: the release build would otherwise open the real database');
if (!fs.existsSync(exe)) throw new Error(`Tauri build not found: ${exe} (pass --exe or --build)`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-tauri-qc-db-'));
const db = path.join(work, 'rd_local.db');
// userData (backups, sync log) and Downloads (Excel exports) live in the temp folder too; RD_OPEN_LOG records what the
// app would open instead of starting Excel, Explorer or a browser.
const userData = path.join(work, 'userData');
const downloads = path.join(userData, 'Downloads');
const webviewData = path.join(work, 'webview2');
const openLog = path.join(work, 'opened.txt');
[userData, downloads, webviewData].forEach(dir => fs.mkdirSync(dir, { recursive: true }));
['', '-wal', '-shm'].forEach(s => { if (fs.existsSync(dbSource + s)) fs.copyFileSync(dbSource + s, db + s); });
// Electron's localStorage export lives beside the DB; the build imports it into the fresh WebView2 profile.
const snapshot = path.join(path.dirname(dbSource), 'browser-storage.json');
if (fs.existsSync(snapshot)) fs.copyFileSync(snapshot, path.join(work, 'browser-storage.json'));

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// Ids of the processes (WebView2 browser, renderers, GPU, utility) that were started with this run's user-data folder.
function survivors() {
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:QC_MARKER) } | ForEach-Object { $_.ProcessId }) -join ' '"],
      { env: { ...process.env, QC_MARKER: webviewData }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\s+/).filter(Boolean).map(Number);
  } catch (_) { return []; }
}

// Kill the app and every WebView2 process of this run, then wait until none is left (up to 20 s). Returns the leftovers.
async function stopTree(child, exited) {
  const kill = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* already gone */ } };
  kill(child.pid);
  await Promise.race([exited, wait(5000)]);
  const deadline = Date.now() + 20000;
  let left = survivors();
  while (left.length && Date.now() < deadline) {
    left.forEach(kill);
    await wait(300);
    left = survivors();
  }
  return left;
}

async function connect(port, hasExited) {
  for (let i = 0; i < 600; i++) {
    if (hasExited()) throw new Error('the app exited before the DevTools port opened');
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

const levelOf = { verbose: 0, debug: 0, log: 1, info: 1, warning: 2, warn: 2, error: 3, assert: 3 };
const where = (url, line) => `${path.basename(String(url || '').split('?')[0])}:${line ?? 0}`;

(async () => {
  const t0 = Date.now();
  const port = await freePort();
  const child = spawn(exe, [], { stdio: 'ignore', env: { ...process.env, RD_DB_PATH: db, RD_DATA_DIR: userData, RD_DOWNLOADS_DIR: downloads, RD_OPEN_LOG: openLog,
    ...(saveDir ? { RD_QC_SAVE_DIR: path.resolve(saveDir) } : {}),
    WEBVIEW2_USER_DATA_FOLDER: webviewData,
    // --online resolves host names, so a scenario can sync the DB copy with the real cloud (live-cloud-parity).
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}${process.argv.includes('--online') ? '' : ' --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost"'}` } });
  let exitedFlag = false;
  const exited = new Promise(r => child.once('exit', () => { exitedFlag = true; r(); }));
  let report;
  let leftovers = [];
  try {
    const ws = await connect(port, () => exitedFlag);
    let id = 0;
    const pending = new Map();
    const consoleLines = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      const p = msg.params;
      if (msg.method === 'Runtime.exceptionThrown') consoleLines.push({ t: Date.now(), level: 3, message: String(p.exceptionDetails.exception?.description || p.exceptionDetails.text).slice(0, 500),
        source: where(p.exceptionDetails.url, p.exceptionDetails.lineNumber) });
      if (msg.method === 'Runtime.consoleAPICalled') consoleLines.push({ t: Date.now(), level: levelOf[p.type] ?? 1,
        message: p.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 500), source: where(p.stackTrace?.callFrames?.[0]?.url, p.stackTrace?.callFrames?.[0]?.lineNumber) });
      // What Electron reports as console-message level 2/3 without a console call: failed loads, CSP violations, deprecations.
      if (msg.method === 'Log.entryAdded') consoleLines.push({ t: Date.now(), level: levelOf[p.entry.level] ?? 1,
        message: `${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ''}`.slice(0, 500), source: where(p.entry.url, p.entry.lineNumber) });
    };
    // A CDP error reply rejects instead of leaving the caller to read a missing result.
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    await send('Runtime.enable');
    await send('Log.enable');
    const setViewport = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: Math.round(w), height: Math.round(h), deviceScaleFactor: 0, mobile: false });
    await setViewport(width - FRAME.w, height - FRAME.h);
    const js = async (code) => {
      const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    // The first page can still be navigating when the DevTools port opens ("Execution context was destroyed"): evaluate again.
    const jsOnceLoaded = async (code) => {
      for (let i = 0; ; i++) {
        try { return await js(code); } catch (e) {
          if (i >= 50 || !/context was destroyed|Cannot find context|Inspected target navigated/i.test(String(e && e.message))) throw e;
          await wait(100);
        }
      }
    };
    const ready = await jsOnceLoaded(`new Promise(resolve => {
      const t0 = performance.now();
      const tick = () => {
        const ok = typeof state !== 'undefined' && state && Array.isArray(state.vouchers) && typeof completeLogin === 'function' && document.readyState === 'complete';
        const overlay = document.getElementById('app-loading-overlay');
        const cs = overlay && getComputedStyle(overlay);
        const loading = !!overlay && !overlay.hidden && !overlay.classList.contains('is-hidden') && cs.display !== 'none' && cs.visibility !== 'hidden';
        if (ok && !loading) resolve({ ms: Math.round(performance.now()), waitedMs: Math.round(performance.now() - t0), vouchers: state.vouchers.length, partners: (state.partners || []).length, products: (state.products || []).length });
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
    if (zoom !== 1) await js(`typeof applyFontSizeScale === 'function' ? applyFontSizeScale(${zoom}) : (document.body.style.zoom = ${zoom})`);
    await wait(800);
    const viewport = await js(`({ innerWidth, innerHeight, dpr: devicePixelRatio, bodyZoom: document.body.style.zoom })`);

    // Same capture rhythm as Electron's shot(): let the frame settle, then take the second capture.
    const shot = async (name) => {
      await wait(400);
      await send('Page.captureScreenshot', { format: 'png' });
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(outDir, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    };
    // The two Electron-only calls the scenarios make: webContents.debugger and win.setContentSize.
    let attached = false;
    const win = {
      webContents: { debugger: { isAttached: () => attached, attach: () => { attached = true; }, detach: () => { attached = false; }, sendCommand: (method, params) => send(method, params) } },
      // Electron's is synchronous and the scenarios follow it with qc.wait; CDP keeps the order of commands on one socket.
      setContentSize: (w, h) => { setViewport(w, h).catch(() => {}); }
    };
    const opened = () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').split(/\r?\n/).filter(Boolean) : []);
    const blocked = { get externalOpens() { return opened(); }, prints: [], dialogs: [] };
    const qc = { win, js, shot, wait, outDir, appDir: root, shell: 'tauri', userData, downloads, opened, blocked,
      consoleLines, errorsSince: (t) => consoleLines.filter(l => l.t >= t && l.level >= 3), startup: { ...ready, startupMs }, viewport };
    let result, failure = null;
    try { result = await require(scenarioPath)(qc); } catch (e) { failure = String(e && e.stack || e); }
    report = { shell: 'tauri', exe, scenario: scenarioPath, width, height, zoom, viewport, startup: qc.startup, result, failure, blocked,
      consoleErrors: consoleLines.filter(l => l.level >= 3) };
    ws.close();
  } catch (e) {
    report = { shell: 'tauri', fatal: String(e && e.stack || e) };
  } finally {
    leftovers = await stopTree(child, exited);
  }
  if (leftovers.length) report.leftoverProcesses = leftovers;
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`[tauri-qc] report ${path.join(outDir, 'report.json')}${report.failure || report.fatal ? ' (failed)' : ''}`);
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (_) { /* WebView2 may still hold the file */ }
  process.exit(report.fatal ? 2 : report.failure ? 1 : 0);
})();
