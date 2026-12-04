'use strict';
// Electron -> Tauri localStorage carry-over: main.js exports the carried keys to browser-storage.json, the Tauri shell
// imports that file once before the app's scripts run (js/core/browser-storage-carry.js).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const carry = require('../js/core/browser-storage-carry');

const carrySource = fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'browser-storage-carry.js'), 'utf8');

function createStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    dump() { return Object.fromEntries(map); }
  };
}

const electronPrefs = JSON.stringify({ theme: 'dark', designVersion: 'c1', fontScale: 1.2, printPaperSize: 'A4',
  printPrinterDeviceName: 'Canon LBP2900', printCopies: 2, debtActiveOnlyDefaulted: true });

function electronStorage() {
  return createStorage({
    rd_user_prefs: electronPrefs,
    theme: 'dark',
    rd_font_scale: '1.2',
    rd_accounting_auth_session: JSON.stringify({ username: 'admin', bootSessionId: '29012345', savedAt: 1 }),
    rd_accounting_cloud_settings: JSON.stringify({ enabled: false }),
    rd_accounting_last_pulled_cloud_ts: '1764800000000',
    rd_accounting_cloud_push_pending: 'token-1',
    rd_migrations_279_done: 'true',
    rd_draft_form_receipt: JSON.stringify({ fields: { amount: '100' } }),
    rd_accounting_error_logs: '[]',
    rd_accounting_online_cache: '{"vouchers":[]}'
  });
}

// The expression main.js runs inside the Electron page, evaluated against that page's localStorage.
function exportFromElectron(storage) {
  const keys = vm.runInNewContext(carry.pickCarriedExpression('localStorage'), { localStorage: storage });
  return carry.buildSnapshot(keys, Date.UTC(2026, 11, 4));
}

// The snapshot crosses shells as a file; read it back the way the Tauri shell does.
function throughFile(snapshot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-carry-'));
  const file = path.join(dir, carry.SNAPSHOT_FILE);
  fs.writeFileSync(file, JSON.stringify(snapshot));
  const text = fs.readFileSync(file, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return JSON.parse(text);
}

// What src-tauri/src/commands/browser_storage.rs gives the page; Tauri wraps it in a function.
function runTauriInitScript(storage, snapshot) {
  const script = `${carrySource}\ntry { window.RdBrowserStorageCarry.importSnapshot(window.localStorage, ${JSON.stringify(snapshot)}); } `
    + "catch (e) { console.error('[BrowserStorage] import failed', e); }";
  const window = { localStorage: storage };
  vm.runInNewContext(`(function () { ${script} })();`, { window, console });
}

function loadUserPrefs(storage) {
  const sandbox = { window: {}, console, JSON, localStorage: storage };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'user-preferences.js'), 'utf8'), sandbox);
  return sandbox.getUserPrefs();
}

function testExportKeepsOnlyCarriedKeys() {
  const snapshot = exportFromElectron(electronStorage());
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.exportedAt, '2026-12-04T00:00:00.000Z');
  assert.deepEqual(Object.keys(snapshot.keys).sort(), [
    'rd_accounting_auth_session', 'rd_accounting_cloud_push_pending', 'rd_accounting_cloud_settings',
    'rd_accounting_last_pulled_cloud_ts', 'rd_draft_form_receipt', 'rd_font_scale', 'rd_migrations_279_done',
    'rd_user_prefs', 'theme'
  ]);
  console.log('export keeps only carried keys passed');
}

function testTauriSeesElectronPreferences() {
  const tauri = createStorage();
  runTauriInitScript(tauri, throughFile(exportFromElectron(electronStorage())));
  const prefs = loadUserPrefs(tauri);
  assert.equal(prefs.theme, 'dark');
  assert.equal(prefs.printPaperSize, 'A4');
  assert.equal(prefs.printPrinterDeviceName, 'Canon LBP2900');
  assert.equal(prefs.printCopies, 2);
  assert.equal(tauri.getItem('rd_accounting_cloud_push_pending'), 'token-1');
  assert.equal(tauri.getItem('rd_accounting_online_cache'), null);
  assert.equal(tauri.getItem(carry.MARKER_KEY), '2026-12-04T00:00:00.000Z');
  console.log('tauri sees electron preferences passed');
}

function testImportTwiceChangesNothing() {
  const snapshot = throughFile(exportFromElectron(electronStorage()));
  const tauri = createStorage();
  carry.importSnapshot(tauri, snapshot);
  const afterFirst = tauri.dump();
  assert.deepEqual(carry.importSnapshot(tauri, snapshot), []);
  assert.deepEqual(tauri.dump(), afterFirst);

  // Electron refreshed the file after Tauri's import: still nothing changes.
  const later = { ...snapshot, exportedAt: '2026-12-05T00:00:00.000Z', keys: { ...snapshot.keys, theme: 'light' } };
  assert.deepEqual(carry.importSnapshot(tauri, later), []);
  assert.deepEqual(tauri.dump(), afterFirst);
  console.log('import twice changes nothing passed');
}

function testNewerTauriValueIsKept() {
  const tauriPrefs = JSON.stringify({ theme: 'light', designVersion: 'c1', printPaperSize: 'A5' });
  const tauri = createStorage({ rd_user_prefs: tauriPrefs });
  const imported = carry.importSnapshot(tauri, exportFromElectron(electronStorage()));
  assert.ok(!imported.includes('rd_user_prefs'));
  assert.equal(tauri.getItem('rd_user_prefs'), tauriPrefs);
  assert.equal(tauri.getItem('rd_accounting_last_pulled_cloud_ts'), '1764800000000');
  console.log('newer tauri value is kept passed');
}

function testRejectsWhatItCannotTrust() {
  const tauri = createStorage();
  assert.deepEqual(carry.importSnapshot(tauri, { version: 2, keys: { theme: 'dark' } }), []);
  assert.deepEqual(carry.importSnapshot(tauri, null), []);
  assert.equal(tauri.getItem(carry.MARKER_KEY), null, 'an unreadable snapshot must leave a later one importable');

  const imported = carry.importSnapshot(tauri, { version: 1, exportedAt: 'x', keys: {
    theme: 'dark', rd_accounting_online_cache: '{"vouchers":[]}', rd_font_scale: 1.5, unknown_key: 'v'
  } });
  assert.deepEqual(imported, ['theme']);
  assert.deepEqual(tauri.dump(), { theme: 'dark', [carry.MARKER_KEY]: 'x' });
  console.log('rejects what it cannot trust passed');
}

testExportKeepsOnlyCarriedKeys();
testTauriSeesElectronPreferences();
testImportTwiceChangesNothing();
testNewerTauriValueIsKept();
testRejectsWhatItCannotTrust();
console.log('browser storage carry tests passed');
