'use strict';
/*
 * Chạy app thật (main.js + preload.js + index.html) trong cửa sổ ẩn để kiểm thử và đo hiệu năng.
 * Không hiện cửa sổ, không lấy focus, không dùng chuột/bàn phím hệ điều hành: mọi thao tác đi qua executeJavaScript.
 *
 * An toàn dữ liệu:
 *  - userData là thư mục tạm; CSDL được CHÉP từ --db (không bao giờ mở file gốc).
 *  - Chặn mọi request mạng trừ Google Fonts, nên đồng bộ cloud không thể đẩy dữ liệu thử lên máy chủ thật.
 *  - Không in ra máy in, không mở file/URL bằng ứng dụng ngoài, không tải bản cập nhật.
 *
 * Dùng:
 *   electron scripts/qc/real-app-harness.js --app <thư mục app> --db <rd_local.db> --out <thư mục kết quả>
 *            --scenario <file.js> [--width 1440] [--height 900] [--zoom 1.3] [--keep] [--save-dir <thư mục>]
 * --save-dir: hộp thoại Lưu trả về <thư mục>/<tên file mặc định> thay vì Hủy (để kịch bản xuất PDF).
 * Kịch bản là module CommonJS: module.exports = async (qc) => { ... return kếtQuả; }
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const electron = require('electron');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const appDir = path.resolve(arg('app', path.join(__dirname, '..', '..')));
const dbSource = arg('db', '');
const outDir = path.resolve(arg('out', path.join(os.tmpdir(), `rd-qc-${Date.now()}`)));
const scenarioPath = path.resolve(arg('scenario', path.join(__dirname, 'scenarios', 'smoke.js')));
const width = Number(arg('width', 1440));
const height = Number(arg('height', 900));
const zoom = Number(arg('zoom', 1)); // cỡ chữ của app (applyFontSizeScale), 1.3 = 130%
const keepUserData = process.argv.includes('--keep');
const online = process.argv.includes('--online');
const saveDir = arg('save-dir', '');
if (saveDir) fs.mkdirSync(saveDir, { recursive: true });

fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-qc-userdata-'));
fs.mkdirSync(path.join(userData, 'data'), { recursive: true });
if (dbSource) {
  ['', '-wal', '-shm'].forEach(suffix => {
    const src = dbSource + suffix;
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(userData, 'data', 'rd_local.db' + suffix));
  });
}

const { app, BrowserWindow, session, ipcMain, shell, dialog } = electron;
app.setPath('userData', userData);
const downloads = path.join(userData, 'Downloads');
fs.mkdirSync(downloads, { recursive: true });
app.setPath('downloads', downloads);
app.disableHardwareAcceleration();

// Cửa sổ luôn ẩn: show/focus thành no-op để app không bao giờ chiếm màn hình hay focus của người dùng.
// Chỉ cửa sổ đầu tiên (cửa sổ chính) lấy --width/--height; cửa sổ in ẩn giữ kích thước main.js đặt.
let mainWindowSized = false;
class HiddenWindow extends BrowserWindow {
  constructor(opts = {}) {
    const size = mainWindowSized ? {} : { width, height };
    mainWindowSized = true;
    super({ ...opts, ...size, show: false, paintWhenInitiallyHidden: true, skipTaskbar: true,
      webPreferences: { ...(opts.webPreferences || {}), backgroundThrottling: false } });
  }
  show() {}
  showInactive() {}
  focus() {}
  maximize() {}
  moveTop() {}
  flashFrame() {}
}

const blocked = { externalOpens: [], prints: [], dialogs: [] };
app.requestSingleInstanceLock = () => true;
shell.openExternal = async url => { blocked.externalOpens.push(String(url)); };
shell.openPath = async p => { blocked.externalOpens.push(String(p)); return ''; };
shell.showItemInFolder = p => { blocked.externalOpens.push(String(p)); };
dialog.showMessageBoxSync = (...a) => { blocked.dialogs.push(String((a[a.length - 1] || {}).message || '')); return 0; };
dialog.showMessageBox = async (...a) => { blocked.dialogs.push(String((a[a.length - 1] || {}).message || '')); return { response: 0 }; };
dialog.showSaveDialog = async (...a) => {
  const opts = a[a.length - 1] || {};
  if (!saveDir || !opts.defaultPath) return { canceled: true };
  return { canceled: false, filePath: path.join(saveDir, path.basename(opts.defaultPath)) };
};
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });

const electronProxy = new Proxy(electron, { get: (t, k) => (k === 'BrowserWindow' ? HiddenWindow : t[k]) });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronProxy;
  return originalLoad.apply(this, arguments);
};

const consoleLines = [];
const wait = ms => new Promise(r => setTimeout(r, ms));

let createdWindow = null;
app.on('browser-window-created', (_e, w) => { if (!createdWindow) createdWindow = w; });

async function main() {
  // main.js đăng ký IPC và tạo cửa sổ khi app sẵn sàng.
  require(path.join(appDir, 'main.js'));
  await app.whenReady();
  // --online leaves the network open so a scenario can sync the DB copy with the real cloud (live-cloud-parity).
  if (!online) session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) =>
    cb({ cancel: !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(d.url) }));
  // Excel export, the backup folder and links keep their real handlers: shell.openPath/openExternal above only record.
  ['print-window', 'print-html', 'download-and-install-update'].forEach(ch => {
    try { ipcMain.removeHandler(ch); } catch (_) { /* chưa đăng ký */ }
    ipcMain.handle(ch, async (_e, ...a) => { blocked.prints.push(ch); return { success: true, stubbed: true, argc: a.length }; });
  });

  let win = null;
  for (let i = 0; i < 2400 && !win; i++) { win = createdWindow || BrowserWindow.getAllWindows()[0] || null; if (!win) await wait(50); }
  if (!win) throw new Error('main.js không tạo cửa sổ');
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    consoleLines.push({ t: Date.now(), level, message: String(message).slice(0, 500), source: `${path.basename(sourceId || '')}:${line}` });
  });
  win.webContents.on('render-process-gone', (_e, d) => consoleLines.push({ t: Date.now(), level: 4, message: `render-process-gone ${d.reason}`, source: 'main' }));
  const t0 = Date.now();
  if (win.webContents.isLoading()) await new Promise(r => win.webContents.once('did-finish-load', r));

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    await wait(150);
    win.webContents.invalidate();
    await wait(250);
    await win.webContents.capturePage();
    const img = await win.webContents.capturePage();
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    return file;
  };
  const errorsSince = (t) => consoleLines.filter(l => l.t >= t && l.level >= 3);

  // Chờ state nạp xong từ SQLite rồi đăng nhập bằng tài khoản quản trị (không cần mật khẩu: gọi thẳng completeLogin).
  const ready = await js(`new Promise(resolve => {
    const t0 = performance.now();
    const tick = () => {
      const ok = typeof state !== 'undefined' && state && Array.isArray(state.vouchers) && typeof completeLogin === 'function'
        && document.readyState === 'complete';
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
  const qc = { win, js, shot, wait, outDir, appDir, shell: 'electron', userData, downloads, opened: () => blocked.externalOpens,
    errorsSince, consoleLines, blocked, startup: { ...ready, startupMs }, viewport };
  let result, failure = null;
  try {
    result = await require(scenarioPath)(qc);
  } catch (e) {
    failure = String(e && e.stack || e);
  }
  const report = { shell: 'electron', appDir, scenario: scenarioPath, width, height, zoom, viewport, userData: keepUserData ? userData : undefined, startup: qc.startup, result, failure, blocked,
    consoleErrors: consoleLines.filter(l => l.level >= 3) };
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`[qc] report ${path.join(outDir, 'report.json')}${failure ? ' (scenario failed)' : ''}`);
  if (!keepUserData) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* Windows giữ khóa file */ } }
  app.exit(failure ? 1 : 0);
}

main().catch(e => { console.error('[qc] harness error', e); app.exit(2); });
