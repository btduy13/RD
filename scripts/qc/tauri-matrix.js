'use strict';
// Runs the standard QC scenarios at the four standard sizes on Electron and on the Tauri build, one process per run, and
// prints the matrix. Every run is spawned with an argument array (no shell), so paths with spaces are safe, and each run
// writes its own report.json and screenshots under <out>/<shell>/<scenario>/<size>/.
//   node scripts/qc/tauri-matrix.js --db <rd_local.db> --out <dir> [--shell electron|tauri|both] [--exe <rd-accounting.exe>]
//        [--scenarios smoke,list-scroll] [--sizes 1600x900,zoom130] [--reuse [--adopt-producer]]
// <out> holds customer data (screenshots, reports): keep it outside the repo.
//
// The verdict always covers the WHOLE matrix: both shells x every scenario x every size (40 cells). --shell/--scenarios/--sizes
// only choose what to RUN (an unknown name is an error); every other cell is judged from the report already under <out>.
// A cell with no report.json fails, by name, so a typo, a run killed by the 10-minute timer or a half-finished <out> cannot pass.
// --reuse runs nothing and judges what is under <out> again (after changing a pass condition).
//
// A cell passes when: the process exits 0; the report has failure === null and no fatal; the scenario's own result meets its
// pass condition (JUDGES); it was produced by the build that is current now (below); and, where two shells are compared,
// the Tauri numbers agree with Electron's for the same size (CROSS). The process exits 0 only when all 40 cells pass.
//
// Producer: every run records which build made it in <cell>/producer.json (Tauri: the exe's sha256; Electron: electron.exe's
// sha256 plus a hash of the app sources). A cell whose recorded producer is not the current build fails, so a rebuilt exe
// cannot be passed off with the old exe's reports. Cells from before producers were recorded have no record and FAIL
// ("re-run it"); --reuse --adopt-producer stamps the current build onto exactly those cells (never overwriting a record
// that differs) and lists them in matrix.json under adoptedProducer. Use it only when you know those reports came from the
// builds you are about to name.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const qcDir = __dirname;
const root = path.join(qcDir, '..', '..');

const SHELLS = ['electron', 'tauri'];
const SIZES = [
  { name: '1600x900', width: 1600, height: 900 },
  { name: '1300x850', width: 1300, height: 850 },
  { name: '1024x700', width: 1024, height: 700 },
  { name: 'zoom130', width: 1440, height: 900, zoom: 1.3 }
];
const SCENARIOS = ['smoke', 'list-scroll', 'voucher-pane', 'work-tabs', 'verify-books-balanced'];
const EXPECTED = SHELLS.flatMap(shell => SCENARIOS.flatMap(scenario => SIZES.map(size => ({ shell, scenario, size }))));
const cellName = (c) => `${c.shell} ${c.scenario} ${c.size.name || c.size}`;

const scenarioModule = (name) => require(path.join(qcDir, 'scenarios', `${name}.js`));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const show = (v) => (v === null ? 'null' : v === undefined ? 'missing' : String(v));

// The voucher pane is a container query: it shows only when the list's container is wider than 900 CSS px (styles.css, @container vdp).
const PANE_MIN_CONTAINER_PX = 900;
// The container is the viewport (in CSS px, so divided by the body zoom) minus the sidebar and the page padding around the list.
// Measured from the real pane widths: a 1584 px viewport gives a 1266 px container (318 px of chrome); at 1024 px and below the
// sidebar collapses to 72 px (a 1008 px viewport gives about 936 px).
const containerEstimate = (vp) => {
  if (!vp || !isNum(vp.innerWidth)) return NaN;
  const zoom = parseFloat(vp.bodyZoom) || 1;
  return vp.innerWidth / zoom - (vp.innerWidth <= 1024 ? 72 : 318);
};

// The numbers that must exist, be finite, and agree between the shells in verify-books-balanced.
const BOOK_NUMBERS = [
  ['vouchers'], ['partners'], ['opening', 'debit'], ['opening', 'credit'], ['opening', 'difference'],
  ['trialBalance', 'openDebit'], ['trialBalance', 'openCredit'], ['trialBalance', 'closeDebit'], ['trialBalance', 'closeCredit'],
  ['b01', 'totalAssets'], ['b01', 'totalSources'], ['debtKpi', 'rec'], ['debtKpi', 'pay']
];
const dig = (o, keys) => keys.reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), o);

// Pass conditions, read off what each scenario itself returns. Each returns a list of problems; empty means pass.
// ctx.viewport is the viewport the run's report recorded. Checks that need the other shell are in CROSS.
const JUDGES = {
  smoke: (r) => [
    ...(r.rows.length === 28 ? [] : [`${r.rows.length} tab checks instead of 28`]),
    ...r.problems.map(p => `${p.theme}/${p.tab}: ${JSON.stringify(p)}`)
  ],
  // Every list in both pane modes must be judged. 'no rows' is decided in CROSS (it passes only if the other shell has none either).
  'list-scroll': (r) => {
    const p = [], hidden = [], res = r.results || {};
    for (const key of scenarioModule('list-scroll').RESULT_KEYS) {
      const x = res[key];
      if (!x) p.push(`${key}: not judged (missing from results)`);
      else if (x.skipped === 'no rows') continue;
      else if (x.skipped) p.push(`${key}: skipped, ${x.skipped}`);
      else if (x.ok === false) hidden.push(key);
      else if (x.ok !== true) p.push(`${key}: no verdict`);
    }
    return [...(hidden.length ? [`last row hidden in ${hidden.join(', ')}`] : []), ...p];
  },
  'voucher-pane': (r, ctx) => {
    const s = r.summary, p = [];
    if (s.errors.length) p.push(`console errors: ${s.errors.join(' | ')}`);
    const lists = s.lists || {};
    const names = scenarioModule('voucher-pane').LIST_NAMES;
    const absent = names.filter(n => !lists[n]);
    if (absent.length) p.push(`lists not reported: ${absent.join(', ')}`);
    if (!s.steps.keys.rowMatchesPane) p.push('selected row and pane differ after the arrow keys');
    // Hidden panes are expected only where the container is narrower than 900 CSS px (a 1424 px window at 130% leaves about 777).
    const all = Object.values(lists);
    const shown = all.filter(l => l.paneVisible).length;
    const paned = all.length > 0 && shown === all.length;
    if (shown > 0 && shown < all.length) p.push('the pane is visible in some lists and hidden in others');
    if (all.length > 0 && shown === 0) {
      const c = containerEstimate(ctx && ctx.viewport);
      if (!Number.isFinite(c)) p.push('the pane is hidden in every list and the report has no viewport to say whether that is expected');
      else if (c > PANE_MIN_CONTAINER_PX) p.push(`the pane is hidden in every list at a ${ctx.viewport.innerWidth}px viewport (zoom ${parseFloat(ctx.viewport.bodyZoom) || 1}, container about ${Math.round(c)}px); hidden is only expected below ${PANE_MIN_CONTAINER_PX + 1}px`);
    }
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
    for (const [k, v] of Object.entries(lists)) if (!v.mounted || !v.rows) p.push(`list ${k}: mounted=${v.mounted} rows=${v.rows}`);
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
  // The books are legitimately out by the opening difference, so "debit == credit" is not the rule. The rule is that every total exists
  // and is finite here, and (in CROSS) that Tauri's equal Electron's for the same size.
  'verify-books-balanced': (r) => {
    const s = r.summary, p = [];
    if (s.trialBalanceError || s.b01Error) p.push(`${s.trialBalanceError || ''} ${s.b01Error || ''}`.trim());
    if (!s.trialBalance || !s.b01) p.push('trial balance or B01 missing');
    for (const keys of BOOK_NUMBERS) {
      const v = dig(s, keys);
      if (!isNum(v)) p.push(`${keys.join('.')} is ${show(v)}, not a finite number`);
    }
    return p;
  }
};

// Checks between the two shells for the same scenario and size. Each gets its own cell and the other shell's cell (undefined if there is none)
// and returns problems for its own cell.
const CROSS = {
  'list-scroll': (cell, other) => {
    const p = [], mine = (cell.result && cell.result.results) || {}, theirs = (other && other.result && other.result.results) || {};
    for (const key of scenarioModule('list-scroll').RESULT_KEYS) {
      if (!mine[key] || mine[key].skipped !== 'no rows') continue;
      if (!other || !other.result) p.push(`${key}: no rows, and there is no ${other ? other.shell : 'other'} report to confirm that`);
      else if (!theirs[key]) p.push(`${key}: no rows, and ${other.shell} has no verdict for it`);
      else if (theirs[key].skipped !== 'no rows') p.push(`${key}: no rows here but ${other.shell} has ${theirs[key].rows ?? 'a different result'}`);
    }
    return p;
  },
  'verify-books-balanced': (cell, other) => {
    if (cell.shell !== 'tauri') return [];
    const mine = cell.result && cell.result.summary;
    const ref = other && other.result && other.result.summary;
    if (!mine) return [];
    if (!ref || BOOK_NUMBERS.some(keys => !isNum(dig(ref, keys)))) return ['no Electron reference for this size (its books cell is missing or has no finite totals)'];
    const p = [];
    for (const keys of BOOK_NUMBERS) {
      const a = dig(mine, keys), b = dig(ref, keys);
      if (isNum(a) && a !== b) p.push(`${keys.join('.')} ${a} differs from Electron ${b}`);
    }
    if (JSON.stringify(mine.users) !== JSON.stringify(ref.users)) p.push('user accounts differ from Electron');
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

// ---- Producers: which build made a run -------------------------------------------------------------------------------------------

const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fileProducer = (kind, file) => {
  const st = fs.statSync(file);
  const sha256 = sha256File(file);
  return { kind, path: file, mtime: st.mtime.toISOString(), size: st.size, sha256, id: sha256 };
};

// Same lookup as tauri-harness.js resolveExe(); the matrix always passes the result as --exe so the build it records is the build that runs.
function resolveTauriExe(explicit) {
  const e = explicit || process.env.RD_TAURI_EXE || '';
  if (e) return path.resolve(e);
  const fromTargetDir = process.env.CARGO_TARGET_DIR && path.join(process.env.CARGO_TARGET_DIR, 'release', 'rd-accounting.exe');
  if (fromTargetDir && fs.existsSync(fromTargetDir)) return fromTargetDir;
  return path.join(root, 'src-tauri', 'target', 'release', 'rd-accounting.exe');
}
function electronExe() { return require(path.join(root, 'node_modules', 'electron')); }

// The sources the Electron app runs from: the top-level scripts, pages and styles, package.json and js/ (tracked or not yet tracked).
function appSourceHash() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 64 << 20 }).toString('utf8').split('\0')
    .filter(f => f && fs.existsSync(path.join(root, f)) && (/^[^/]+\.(js|html|css)$/.test(f) || f === 'package.json' || (f.startsWith('js/') && !f.includes('graphify-out'))))
    .sort();
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(f).update('\0').update(fs.readFileSync(path.join(root, f))).update('\0');
  return { files: files.length, sha256: h.digest('hex') };
}

// One record per shell, or { error } when the build cannot be identified (its cells then fail instead of being trusted).
function currentProducers(tauriExeArg) {
  const attempt = (fn) => { try { return fn(); } catch (e) { return { error: String(e.message || e).split('\n')[0] }; } };
  return {
    electron: attempt(() => { const exe = electronExe(); const app = appSourceHash(); const p = fileProducer('electron', exe); return { ...p, app, id: `${p.sha256}+${app.sha256}` }; }),
    tauri: attempt(() => fileProducer('tauri', resolveTauriExe(tauriExeArg)))
  };
}
const brief = (p) => (p && p.id ? `${p.kind} ${p.path ? path.basename(p.path) : ''} ${p.mtime || ''} ${p.id.slice(0, 12)}`.replace(/\s+/g, ' ').trim() : 'none');

// ---- One cell --------------------------------------------------------------------------------------------------------------------

const cellDir = (out, shell, scenario, size) => path.join(out, shell, scenario, size.name);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };

// Reads a cell's report.json and applies the pass conditions. Also used by --reuse to re-judge finished runs without running them.
// `notes` are problems found around the run (timeout, producer).
function judgeRun(shell, scenario, size, dir, code, wallMs, notes = []) {
  let report = null;
  const problems = [...notes];
  try { report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')); } catch (_) { problems.push('no report.json'); }
  if (code !== 0) problems.push(`exit code ${code}`);
  if (report && report.fatal) problems.push(`fatal: ${String(report.fatal).split('\n')[0]}`);
  if (report && report.failure) problems.push(`scenario threw: ${String(report.failure).split('\n')[0]}`);
  if (report && !report.fatal && !report.failure) {
    try { problems.push(...JUDGES[scenario](report.result, { viewport: report.viewport })); } catch (e) { problems.push(`judge: ${e.message}`); }
  }
  if (report && report.leftoverProcesses) problems.push(`WebView2 processes left over: ${report.leftoverProcesses.join(',')}`);
  return { shell, scenario, size: size.name, pass: false, problems, exit: code, wallMs,
    startupMs: report && report.startup && report.startup.startupMs, viewport: report && report.viewport,
    key: report && report.result && !report.failure ? (() => { try { return KEYS[scenario](report.result); } catch (_) { return ''; } })() : '',
    dir, result: report && report.result };
}

// Compares a cell's recorded producer with the current build. Returns the problems and the record to keep.
function producerCheck(dir, current, { stamp, adopt }) {
  const file = path.join(dir, 'producer.json');
  const rec = readJson(file);
  if (!current || current.error) return { problems: [`cannot identify the current build (${current ? current.error : 'none'})`], record: rec };
  if (stamp) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(current, null, 2)); return { problems: [], record: current }; }
  if (!rec || !rec.id) {
    if (!adopt) return { problems: ['no producer record (reports from before builds were recorded): re-run this cell, or --reuse --adopt-producer to stamp the current build on it'], record: null };
    fs.writeFileSync(file, JSON.stringify(current, null, 2));
    return { problems: [], record: current, adopted: true };
  }
  if (rec.id !== current.id) return { problems: [`produced by a different build than the current one (recorded ${brief(rec)}, current ${brief(current)})`], record: rec };
  return { problems: [], record: rec };
}

// A cell that was not run now: its report, exit code and time come from <out>, its producer from <cell>/producer.json.
function loadCell(ctx, shell, scenario, size) {
  const dir = cellDir(ctx.out, shell, scenario, size);
  const before = (ctx.previous || []).find(r => r.shell === shell && r.scenario === scenario && r.size === size.name) || {};
  const pc = producerCheck(dir, ctx.producers[shell], { adopt: ctx.adopt });
  const cell = judgeRun(shell, scenario, size, dir, before.exit ?? 1, before.wallMs ?? 0, pc.problems);
  cell.producer = pc.record;
  if (pc.adopted) cell.adoptedProducer = true;
  return cell;
}

function runOne(ctx, shell, scenario, size) {
  const { out, db, producers } = ctx;
  const dir = cellDir(out, shell, scenario, size);
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, 'report.json'), { force: true }); // a run that dies before writing one must not be judged from the last run's
  fs.rmSync(path.join(dir, 'producer.json'), { force: true });
  const pc = producerCheck(dir, producers[shell], { stamp: true });
  const common = ['--db', db, '--out', dir, '--scenario', path.join(qcDir, 'scenarios', `${scenario}.js`), '--width', String(size.width), '--height', String(size.height), ...(size.zoom ? ['--zoom', String(size.zoom)] : [])];
  const t0 = Date.now();
  if (pc.problems.length) return Promise.resolve(Object.assign(judgeRun(shell, scenario, size, dir, 1, 0, pc.problems), { producer: null }));
  const [cmd, args] = shell === 'electron'
    ? [electronExe(), [path.join(qcDir, 'real-app-harness.js'), '--app', root, ...common]]
    : [process.execPath, [path.join(qcDir, 'tauri-harness.js'), '--exe', producers.tauri.path, ...common]];
  // Each run gets its own TEMP. The Electron harness cannot delete its copy of the database while it is still running, so the copy used
  // to be left in %TEMP% after every run; here it is removed once the process has exited.
  const runTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-qc-run-'));
  return new Promise((resolve) => {
    const log = fs.openSync(path.join(dir, 'log.txt'), 'w');
    const child = spawn(cmd, args, { stdio: ['ignore', log, log], windowsHide: shell === 'electron', env: { ...process.env, TEMP: runTemp, TMP: runTemp } });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) { /* gone */ } }, 600000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      fs.closeSync(log);
      try { fs.rmSync(runTemp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (_) { /* still locked: left for the OS temp cleanup */ }
      const cell = judgeRun(shell, scenario, size, dir, code, Date.now() - t0, timedOut ? ['killed after the 10 minute limit'] : []);
      cell.producer = pc.record;
      resolve(cell);
    });
  });
}

// ---- The whole matrix ------------------------------------------------------------------------------------------------------------

const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };

// Applies the checks that need two cells, sets each cell's verdict, and builds the summary. `runs` must hold every one of EXPECTED.
function finalize(runs, out) {
  const find = (shell, scenario, size) => runs.find(x => x.shell === shell && x.scenario === scenario && x.size === size.name);
  for (const c of runs) {
    const other = find(c.shell === 'electron' ? 'tauri' : 'electron', c.scenario, SIZES.find(s => s.name === c.size));
    if (CROSS[c.scenario]) c.problems.push(...CROSS[c.scenario](c, other));
    c.pass = c.problems.length === 0;
  }
  const summary = { out, passed: runs.filter(r => r.pass).length, total: EXPECTED.length, missing: [], viewportMismatch: [], differences: [], adoptedProducer: [],
    startupMedianMs: Object.fromEntries(SHELLS.map(sh => [sh, median(runs.filter(r => r.shell === sh).map(r => r.startupMs))])) };
  for (const e of EXPECTED) {
    const r = find(e.shell, e.scenario, e.size);
    if (!r) summary.missing.push(cellName(e));
    else if (r.problems.includes('no report.json')) summary.missing.push(cellName(r));
  }
  // The same size must give the same viewport on both shells.
  for (const scenario of SCENARIOS) for (const size of SIZES) {
    const [a, b] = SHELLS.map(sh => find(sh, scenario, size));
    if (a && b && a.viewport && b.viewport && JSON.stringify(a.viewport) !== JSON.stringify(b.viewport)) summary.viewportMismatch.push({ scenario, size: size.name, a: a.viewport, b: b.viewport });
  }
  summary.differences = runs.filter(r => r.scenario === 'verify-books-balanced' && r.problems.some(p => /differs from Electron|user accounts differ|no Electron reference/.test(p))).map(r => `${r.shell} ${r.size}`);
  summary.adoptedProducer = runs.filter(r => r.adoptedProducer).map(cellName);
  // Key numbers that differ between the shells for the same cell (informational).
  summary.keyDiffs = SCENARIOS.flatMap(scenario => SIZES.map(size => {
    const [a, b] = SHELLS.map(sh => find(sh, scenario, size));
    return a && b && a.key !== b.key ? { scenario, size: size.name, electron: a.key, tauri: b.key } : null;
  }).filter(Boolean));
  const lines = ['| scenario | size | ' + SHELLS.join(' | ') + ' |', '|---|---|' + SHELLS.map(() => '---|').join('')];
  for (const scenario of SCENARIOS) for (const size of SIZES) {
    lines.push(`| ${scenario} | ${size.name} | ` + SHELLS.map(sh => { const r = find(sh, scenario, size); return r ? `${r.pass ? 'pass' : 'FAIL'} ${r.key}` : 'FAIL missing'; }).join(' | ') + ' |');
  }
  const ok = runs.length === EXPECTED.length && summary.passed === EXPECTED.length && !summary.viewportMismatch.length && !summary.differences.length;
  return { summary, lines, exitCode: ok ? 0 : 1 };
}

// ---- Command line ----------------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const die = (msg) => { throw Object.assign(new Error(msg), { usage: true }); };
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) die(`--${name} needs a value`);
    return v;
  };
  const names = (flag, known) => {
    const v = arg(flag);
    if (v === undefined) return known;
    const list = v.split(',');
    const bad = list.filter(n => !known.includes(n));
    if (bad.length) die(`unknown ${flag === 'sizes' ? 'size' : flag === 'scenarios' ? 'scenario' : 'shell'} ${bad.map(b => JSON.stringify(b)).join(', ')} in --${flag} (known: ${known.join(', ')})`);
    return list;
  };
  const shellArg = arg('shell') || 'both';
  if (shellArg !== 'both' && !SHELLS.includes(shellArg)) die(`unknown shell ${JSON.stringify(shellArg)} in --shell (known: ${SHELLS.join(', ')}, both)`);
  const sizes = names('sizes', SIZES.map(s => s.name));
  const scenarios = names('scenarios', SCENARIOS);
  const db = arg('db') || '';
  if (!db) die('--db is required (the harnesses copy it, they never open it)');
  const reuse = argv.includes('--reuse');
  const adopt = argv.includes('--adopt-producer');
  if (adopt && !reuse) die('--adopt-producer only works with --reuse (it stamps reports that already exist)');
  return { db, out: path.resolve(arg('out') || path.join(os.tmpdir(), `rd-qc-matrix-${Date.now()}`)), runShells: shellArg === 'both' ? SHELLS : [shellArg],
    scenarios, sizes, exe: arg('exe') || '', reuse, adopt };
}

async function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); } catch (e) { if (!e.usage) throw e; console.error(`tauri-matrix: ${e.message}`); process.exit(2); }
  fs.mkdirSync(a.out, { recursive: true });
  const producers = currentProducers(a.exe);
  for (const sh of SHELLS) console.log(`current ${sh} build: ${producers[sh].error ? 'UNKNOWN (' + producers[sh].error + ')' : brief(producers[sh])}`);
  const previous = (readJson(path.join(a.out, 'matrix.json')) || {}).runs || [];
  const ctx = { out: a.out, db: a.db, producers, previous, adopt: a.adopt };
  const runs = [];
  for (const e of EXPECTED) {
    const run = !a.reuse && a.runShells.includes(e.shell) && a.scenarios.includes(e.scenario) && a.sizes.includes(e.size.name);
    const r = run ? await runOne(ctx, e.shell, e.scenario, e.size) : loadCell(ctx, e.shell, e.scenario, e.size);
    runs.push(r);
    console.log(`${run ? 'ran ' : 'read'} ${cellName(e)} ${Math.round(r.wallMs / 1000)}s startup ${r.startupMs}ms`);
  }
  const { summary, lines, exitCode } = finalize(runs, a.out);
  for (const r of runs) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${cellName(r)}${r.pass ? '' : ' :: ' + r.problems.join(' ; ')}`);
  fs.writeFileSync(path.join(a.out, 'matrix.json'), JSON.stringify({ summary, runs: runs.map(({ result, ...r }) => r) }, null, 2));
  fs.writeFileSync(path.join(a.out, 'matrix.md'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(exitCode);
}

if (require.main === module) main();
module.exports = { SHELLS, SIZES, SCENARIOS, EXPECTED, parseArgs, loadCell, finalize, judgeRun };
