'use strict';
// Runs the read-only QC scenarios on Electron and on a Tauri build, each on its own COPY of --db, then lists per scenario
// the failures, the console errors that are not blocked network, and whether both shells returned the same result.
//   node scripts/qc/audit-all.js --db <rd_local.db> --out <dir> [--exe <rd-accounting.exe>] [--only a,b] [--shell electron|tauri]
// Save dialogs answer <out>/<shell>/<scenario>/saved (tauri-print writes PDFs there instead of waiting on a dialog).
// Electron runs through real-app-harness.js with the electron binary from node_modules, Tauri through tauri-harness.js.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const db = path.resolve(arg('db', path.join(root, 'data', 'rd_local.db')));
const out = path.resolve(arg('out', path.join(root, 'qc-audit')));
const exe = arg('exe', '');
const only = arg('only', '');
const shellArg = arg('shell', '');

// Scenarios that only read (or write to the copy and report); the ones that seed users or plugs are left out.
const SCENARIOS = ['smoke', 'ui-lint', 'work-tabs', 'list-scroll', 'voucher-pane', 'report-journal', 'audit-books',
  'audit-cash-vat', 'audit-inventory', 'audit-partners', 'stock-consistency', 'verify-books-balanced', 'recalc-diff',
  'data-audit', 'debt-opening-breakdown', 'platform-confirm', 'tauri-print'];
const TAURI_ONLY = ['tauri-files', 'rust-shadow'];
// rust-shadow needs the Rust core running beside the JS core; the other scenarios run without it.
const ENV = { 'rust-shadow': { RD_CORE_SHADOW: '1' } };
const BLOCKED = /ERR_NAME_NOT_RESOLVED|ERR_BLOCKED_BY_CLIENT|Failed to fetch|net::ERR_FAILED|Check update error|Thất bại khi lấy package\.json/;

const electronBin = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const shells = {
  electron: (scenario, dir) => [electronBin, [path.join(root, 'scripts', 'qc', 'real-app-harness.js'), '--app', root, '--db', db,
    '--out', dir, '--scenario', scenario, '--save-dir', path.join(dir, 'saved')]],
  tauri: (scenario, dir) => [process.execPath, [path.join(root, 'scripts', 'qc', 'tauri-harness.js'), '--db', db, '--out', dir,
    '--scenario', scenario, '--save-dir', path.join(dir, 'saved'), ...(exe ? ['--exe', exe] : [])]]
};

const stable = (value) => JSON.stringify(value, (key, v) => (/^(t|ms|elapsed|duration|time|startup|took)$/i.test(key) ? undefined : v));

function run(shell, name) {
  const scenario = path.join(root, 'scripts', 'qc', 'scenarios', `${name}.js`);
  const dir = path.join(out, shell, name);
  fs.mkdirSync(dir, { recursive: true });
  const [cmd, args] = shells[shell](scenario, dir);
  const proc = spawnSync(cmd, args, { cwd: root, env: { ...process.env, ...ENV[name] }, encoding: 'utf8', timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  const reportPath = path.join(dir, 'report.json');
  if (!fs.existsSync(reportPath)) return { exit: proc.status, failure: `no report: ${(proc.stderr || proc.stdout || '').slice(-400)}` };
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const errors = (report.consoleErrors || []).map(e => e.message).filter(m => !BLOCKED.test(m));
  return { exit: proc.status, failure: report.failure || null, errors, result: report.result };
}

const names = only ? only.split(',') : SCENARIOS;
const summary = {};
for (const name of [...names, ...(only ? [] : TAURI_ONLY)]) {
  const row = summary[name] = {};
  for (const shell of Object.keys(shells)) {
    if (shellArg && shell !== shellArg) continue;
    if (shell === 'electron' && TAURI_ONLY.includes(name)) continue;
    const r = run(shell, name);
    row[shell] = { exit: r.exit, failure: r.failure, errors: r.errors };
    row[`${shell}Result`] = r.result;
    console.log(`${name} [${shell}] exit=${r.exit} failure=${r.failure ? 'yes' : 'no'} errors=${(r.errors || []).length}`);
  }
  if (row.electronResult !== undefined && row.tauriResult !== undefined) row.sameResult = stable(row.electronResult) === stable(row.tauriResult);
}
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`summary ${path.join(out, 'summary.json')}`);
