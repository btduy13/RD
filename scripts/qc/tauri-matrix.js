'use strict';
// Runs the standard QC scenarios at the four standard sizes on Electron and on the Tauri build, one process per run, and
// prints the matrix. Every run is spawned with an argument array (no shell), so paths with spaces are safe, and each run
// writes its own report.json and screenshots under <out>/<shell>/<scenario>/<size>/.
//   node scripts/qc/tauri-matrix.js --db <rd_local.db> --out <dir> [--shell electron|tauri|both] [--exe <rd-accounting.exe>]
//        [--scenarios smoke,list-scroll] [--sizes 1600x900,zoom130] [--reuse]
// --reuse judges the runs already under <out> again (after changing a pass condition) instead of running them. Without it,
// --scenarios/--sizes limit what runs, and the other cells already under <out> are judged from their reports.
// <out> holds customer data (screenshots, reports): keep it outside the repo.
// A cell passes when the process exits 0, the report has failure === null and no fatal, and the scenario's own result meets
// its pass condition (JUDGES below). Numbers that should agree between the shells are compared at the end.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const qcDir = __dirname;
const root = path.join(qcDir, '..', '..');
const db = arg('db', '');
if (!db) throw new Error('--db is required (the harnesses copy it, they never open it)');
const out = path.resolve(arg('out', path.join(os.tmpdir(), `rd-qc-matrix-${Date.now()}`)));
const shells = arg('shell', 'both') === 'both' ? ['electron', 'tauri'] : [arg('shell')];
const exe = arg('exe', '');

const SIZES = [
  { name: '1600x900', width: 1600, height: 900 },
  { name: '1300x850', width: 1300, height: 850 },
  { name: '1024x700', width: 1024, height: 700 },
  { name: 'zoom130', width: 1440, height: 900, zoom: 1.3 }
];
const SCENARIOS = ['smoke', 'list-scroll', 'voucher-pane', 'work-tabs', 'verify-books-balanced'];
// --scenarios / --sizes choose what to RUN. The table still covers every cell that has a report under <out>, so a partial
// re-run replaces its own cells and leaves the others as they were.
const selected = (scenario, size) => (!arg('scenarios') || arg('scenarios').split(',').includes(scenario)) && (!arg('sizes') || arg('sizes').split(',').includes(size.name));

// Pass conditions, read off what each scenario itself returns. Each returns a list of problems; empty means pass.
const JUDGES = {
  smoke: (r) => [
    ...(r.rows.length === 28 ? [] : [`${r.rows.length} tab checks instead of 28`]),
    ...r.problems.map(p => `${p.theme}/${p.tab}: ${JSON.stringify(p)}`)
  ],
  'list-scroll': (r) => [
    ...(r.ok ? [] : [`last row hidden in ${r.failed.join(', ')}`]),
    ...(Object.values(r.results).some(x => x.ok === true) ? [] : ['no list was scrolled'])
  ],
  'voucher-pane': (r) => {
    const s = r.summary, p = [];
    if (s.errors.length) p.push(`console errors: ${s.errors.join(' | ')}`);
    if (!s.steps.keys.rowMatchesPane) p.push('selected row and pane differ after the arrow keys');
    // A container narrower than 900 CSS px (a 1424 px window at 130% is 1095) hides the pane on purpose, and then the arrow keys have nothing to move.
    const paned = Object.values(s.lists).every(l => l.paneVisible);
    if (!paned && !Object.values(s.lists).every(l => !l.paneVisible)) p.push('the pane is visible in some lists and hidden in others');
    if (paned && s.steps.keys.before === s.steps.keys.afterDown2) p.push('arrow down did not change the voucher');
    if (s.steps.enterUnderConfirm.editOpened) p.push('Enter under the confirm box opened the editor');
    if (s.steps.singleHighlight.length !== 1) p.push(`${s.steps.singleHighlight.length} highlighted rows`);
    // Edit and print open the previewed voucher; copy opens the editor on a NEW voucher number.
    for (const a of ['edit', 'print']) if (!s.steps.actions[a].shown || s.steps.actions[a].value !== s.steps.actions.id) p.push(`${a} button opened the wrong window`);
    if (!s.steps.actions.copy.shown || !s.steps.actions.copy.value || s.steps.actions.copy.value === s.steps.actions.id) p.push('copy button did not open a new voucher');
    if (!/\(1\)/.test(s.steps.hiddenFilter.label) || s.steps.hiddenFilter.valueAfter !== '' || (paned && !s.steps.hiddenFilter.visible)) p.push('hidden-column filter chip did not count or clear');
    if (s.steps.filter.paneAfter !== s.steps.filter.firstRow) p.push('pane did not follow the first filtered row');
    if (!s.steps.emptyFilter.placeholder) p.push('no placeholder for an empty filter');
    if (s.steps.toggleOff.open !== false || s.steps.toggleOff.paneVisible) p.push('pane did not close');
    if (s.steps.toggleOn !== true) p.push('pane did not reopen');
    // overflowX at 130% (zoom130, zoom130PaneOff) is a number the scenario reports without judging it; KEYS shows it for the comparison.
    for (const [k, v] of Object.entries({ narrow: s.steps.narrow, dark: s.steps.dark })) if (v.overflowX > 1) p.push(`overflowX ${v.overflowX}px in ${k}`);
    for (const [k, v] of Object.entries(s.lists)) if (!v.mounted || !v.rows) p.push(`list ${k}: mounted=${v.mounted} rows=${v.rows}`);
    return p;
  },
  'work-tabs': (r) => {
    const p = [];
    for (const [k, v] of Object.entries(r.steps)) {
      if (v.error) p.push(`${k}: ${v.error.split('\n')[0]}`);
      else {
        if (v.overflowX > 1) p.push(`${k}: overflowX ${v.overflowX}px`);
        if (v.cardsOverflowing && v.cardsOverflowing.length) p.push(`${k}: cards overflow ${v.cardsOverflowing.join(', ')}`);
      }
    }
    if (r.errors.length) p.push(`console errors: ${r.errors.join(' | ')}`);
    return p;
  },
  'verify-books-balanced': (r) => {
    const s = r.summary, p = [];
    if (s.trialBalanceError || s.b01Error) p.push(`${s.trialBalanceError || ''} ${s.b01Error || ''}`.trim());
    if (!s.trialBalance || !s.b01) p.push('trial balance or B01 missing');
    return p;
  }
};

// Key numbers per scenario, for the comparison table.
const KEYS = {
  smoke: (r) => `${r.rows.length} tab checks, ${r.problems.length} problems`,
  'list-scroll': (r) => { const v = Object.values(r.results); return `${v.filter(x => x.ok).length}/${v.length} lists reach last row, rows ${v.map(x => x.rows ?? '-').join('/')}`; },
  'voucher-pane': (r) => `${Object.keys(r.summary.lists).length} lists, pane ${Object.values(r.summary.lists).map(l => l.paneWidth).join('/')}, ${r.summary.steps.keys.afterUp}, zoom130 overflowX ${r.summary.steps.zoom130.overflowX}/${r.summary.steps.zoom130PaneOff}`,
  'work-tabs': (r) => `${Object.keys(r.steps).length} steps, ${Object.values(r.steps).filter(s => s.error).length} errors`,
  'verify-books-balanced': (r) => `TB ${r.summary.trialBalance.closeDebit}/${r.summary.trialBalance.closeCredit}, B01 ${r.summary.b01.totalAssets}/${r.summary.b01.totalSources}, opening diff ${Math.round(r.summary.opening.difference)}, debt ${Math.round(r.summary.debtKpi.rec)}/${Math.round(r.summary.debtKpi.pay)}`
};

function electronExe() { return require(path.join(root, 'node_modules', 'electron')); }

function runOne(shell, scenario, size) {
  const dir = path.join(out, shell, scenario, size.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'report.json'), { force: true }); // a run that dies before writing one must not be judged from the last run's
  const common = ['--db', db, '--out', dir, '--scenario', path.join(qcDir, 'scenarios', `${scenario}.js`), '--width', String(size.width), '--height', String(size.height), ...(size.zoom ? ['--zoom', String(size.zoom)] : [])];
  const [cmd, args] = shell === 'electron'
    ? [electronExe(), [path.join(qcDir, 'real-app-harness.js'), '--app', root, ...common]]
    : [process.execPath, [path.join(qcDir, 'tauri-harness.js'), ...(exe ? ['--exe', exe] : []), ...common]];
  const t0 = Date.now();
  // Each run gets its own TEMP. The Electron harness cannot delete its copy of the database while it is still running, so the copy used
  // to be left in %TEMP% after every run; here it is removed once the process has exited.
  const runTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-qc-run-'));
  return new Promise((resolve) => {
    const log = fs.openSync(path.join(dir, 'log.txt'), 'w');
    const child = spawn(cmd, args, { stdio: ['ignore', log, log], windowsHide: shell === 'electron', env: { ...process.env, TEMP: runTemp, TMP: runTemp } });
    const timer = setTimeout(() => { try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* gone */ } }, 600000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      fs.closeSync(log);
      try { fs.rmSync(runTemp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (_) { /* still locked: left for the OS temp cleanup */ }
      resolve(judgeRun(shell, scenario, size, dir, code, Date.now() - t0));
    });
  });
}

// Reads a run's report.json and applies the pass conditions. Also used by --reuse to re-judge finished runs without running them.
function judgeRun(shell, scenario, size, dir, code, wallMs) {
  let report = null;
  const problems = [];
  try { report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')); } catch (_) { problems.push('no report.json'); }
  if (code !== 0) problems.push(`exit code ${code}`);
  if (report && report.fatal) problems.push(`fatal: ${String(report.fatal).split('\n')[0]}`);
  if (report && report.failure) problems.push(`scenario threw: ${String(report.failure).split('\n')[0]}`);
  if (report && !report.fatal && !report.failure) {
    try { problems.push(...JUDGES[scenario](report.result)); } catch (e) { problems.push(`judge: ${e.message}`); }
  }
  if (report && report.leftoverProcesses) problems.push(`WebView2 processes left over: ${report.leftoverProcesses.join(',')}`);
  return { shell, scenario, size: size.name, pass: problems.length === 0, problems, exit: code, wallMs,
    startupMs: report && report.startup && report.startup.startupMs, viewport: report && report.viewport,
    key: report && report.result && !report.failure ? (() => { try { return KEYS[scenario](report.result); } catch (_) { return ''; } })() : '',
    dir, result: report && report.result };
}

// --reuse: judge the runs already under <out> (exit codes and times come from its matrix.json) instead of running them again.
const reuse = process.argv.includes('--reuse');
const previous = (() => { try { return JSON.parse(fs.readFileSync(path.join(out, 'matrix.json'), 'utf8')).runs; } catch (_) { return []; } })();
function loadOne(shell, scenario, size) {
  const before = previous.find(r => r.shell === shell && r.scenario === scenario && r.size === size.name) || {};
  return judgeRun(shell, scenario, size, path.join(out, shell, scenario, size.name), before.exit ?? 1, before.wallMs ?? 0);
}

const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const runs = [];
  for (const shell of shells) for (const scenario of SCENARIOS) for (const size of SIZES) {
    const run = !reuse && selected(scenario, size);
    if (!run && !fs.existsSync(path.join(out, shell, scenario, size.name, 'report.json'))) continue;
    const r = run ? await runOne(shell, scenario, size) : loadOne(shell, scenario, size);
    runs.push(r);
    console.log(`${r.pass ? 'PASS' : 'FAIL'} ${shell} ${scenario} ${size.name} ${Math.round(r.wallMs / 1000)}s startup ${r.startupMs}ms${r.pass ? '' : ' :: ' + r.problems.join(' ; ')}`);
  }
  const lines = ['| scenario | size | ' + shells.join(' | ') + ' |', '|---|---|' + shells.map(() => '---|').join('')];
  for (const scenario of SCENARIOS) for (const size of SIZES) {
    lines.push(`| ${scenario} | ${size.name} | ` + shells.map(sh => { const r = runs.find(x => x.shell === sh && x.scenario === scenario && x.size === size.name); return r ? `${r.pass ? 'pass' : 'FAIL'} ${r.key}` : ''; }).join(' | ') + ' |');
  }
  const summary = { out, passed: runs.filter(r => r.pass).length, total: runs.length, viewportMismatch: [], differences: [],
    startupMedianMs: Object.fromEntries(shells.map(sh => [sh, median(runs.filter(r => r.shell === sh).map(r => r.startupMs))])) };
  // The same size must give the same viewport, and verify-books-balanced the same numbers, on every shell and size.
  if (shells.length === 2) {
    for (const scenario of SCENARIOS) for (const size of SIZES) {
      const [a, b] = shells.map(sh => runs.find(x => x.shell === sh && x.scenario === scenario && x.size === size.name));
      if (a && b && a.viewport && b.viewport && JSON.stringify(a.viewport) !== JSON.stringify(b.viewport)) summary.viewportMismatch.push({ scenario, size: size.name, a: a.viewport, b: b.viewport });
    }
    const books = runs.filter(r => r.scenario === 'verify-books-balanced' && r.result);
    const first = books[0] && JSON.stringify(books[0].result);
    summary.differences = books.filter(r => JSON.stringify(r.result) !== first).map(r => `${r.shell} ${r.size}`);
    // Key numbers that differ between the shells for the same cell (informational; verify-books-balanced must have none).
    summary.keyDiffs = SCENARIOS.flatMap(scenario => SIZES.map(size => {
      const [a, b] = shells.map(sh => runs.find(x => x.shell === sh && x.scenario === scenario && x.size === size.name));
      return a && b && a.key !== b.key ? { scenario, size: size.name, [shells[0]]: a.key, [shells[1]]: b.key } : null;
    }).filter(Boolean));
  }
  fs.writeFileSync(path.join(out, 'matrix.json'), JSON.stringify({ summary, runs: runs.map(({ result, ...r }) => r) }, null, 2));
  fs.writeFileSync(path.join(out, 'matrix.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.passed === summary.total && !summary.viewportMismatch.length && !summary.differences.length ? 0 : 1);
})();
