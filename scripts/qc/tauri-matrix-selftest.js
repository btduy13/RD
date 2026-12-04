'use strict';
// Self-test of the verdict logic in tauri-matrix.js, on SYNTHETIC reports (no app, no database, no customer data).
//   node scripts/qc/tauri-matrix-selftest.js
// Builds a passing 40-cell matrix in a temp folder, then breaks one thing at a time and checks the matrix says so, by name.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const M = require('./tauri-matrix.js');

const lsKeys = require('./scenarios/list-scroll.js').RESULT_KEYS;
const paneLists = require('./scenarios/voucher-pane.js').LIST_NAMES;
const viewportOf = (size) => (size.zoom ? { innerWidth: size.width - 16, innerHeight: 861, dpr: 1, bodyZoom: String(size.zoom) } : { innerWidth: size.width - 16, innerHeight: size.height - 39, dpr: 1, bodyZoom: '1' });
const producers = { electron: { kind: 'electron', path: 'electron.exe', id: 'electron-build-1' }, tauri: { kind: 'tauri', path: 'rd-accounting.exe', id: 'tauri-build-1' } };

const books = () => ({ vouchers: 10, partners: 5, users: ['admin:admin'], opening: { debit: 1000.5, credit: 900.5, difference: 100 },
  trialBalance: { openDebit: 1000, openCredit: 900, closeDebit: 2000, closeCredit: 1900, keys: ['code'] }, b01: { totalAssets: 500.4, totalSources: 400.4, keys: ['form'] }, debtKpi: { rec: 30, pay: 20 } });
const pane = (visible) => {
  const lists = Object.fromEntries(paneLists.map(n => [n, { mounted: true, rows: 5, paneVisible: visible, paneWidth: visible ? 500 : 0 }]));
  return { summary: { errors: [], lists, steps: {
    keys: { rowMatchesPane: true, before: 'A', afterDown2: 'B', afterUp: 'A' }, enterUnderConfirm: { editOpened: false }, singleHighlight: ['x'],
    actions: { id: 'V1', edit: { shown: true, value: 'V1' }, print: { shown: true, value: 'V1' }, copy: { shown: true, value: 'V2' } },
    hiddenFilter: { label: 'filter (1)', valueAfter: '', visible: true }, filter: { paneAfter: 'r1', firstRow: 'r1' }, emptyFilter: { placeholder: 'none' },
    toggleOff: { open: false, paneVisible: false }, toggleOn: true, narrow: { overflowX: 0 }, dark: { overflowX: 0 }, zoom130: { overflowX: 0 }, zoom130PaneOff: 0 } } };
};
const resultOf = (scenario, size) => ({
  smoke: () => ({ rows: Array.from({ length: 28 }, (_, i) => ({ i })), problems: [] }),
  'list-scroll': () => ({ ok: true, failed: [], results: Object.fromEntries(lsKeys.map(k => [k, { ok: true, rows: 30 }])) }),
  'voucher-pane': () => pane(size.name !== 'zoom130'),
  'work-tabs': () => ({ steps: { a: { overflowX: 0 } }, errors: [] }),
  'verify-books-balanced': () => ({ summary: books() })
}[scenario]());

const build = (out) => {
  for (const { shell, scenario, size } of M.EXPECTED) {
    const dir = path.join(out, shell, scenario, size.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ shell, viewport: viewportOf(size), startup: { startupMs: 1000 }, result: resultOf(scenario, size), failure: null }));
    fs.writeFileSync(path.join(dir, 'producer.json'), JSON.stringify(producers[shell]));
  }
};
const rep = (out, shell, scenario, size) => path.join(out, shell, scenario, size, 'report.json');
const edit = (out, shell, scenario, size, fn) => { const f = rep(out, shell, scenario, size); const j = JSON.parse(fs.readFileSync(f, 'utf8')); fn(j.result); fs.writeFileSync(f, JSON.stringify(j)); };

// Judges every cell under `out` as --reuse does and returns { exitCode, summary, problemsOf(cell name) }.
const judge = (out, prod = producers) => {
  const ctx = { out, producers: prod, previous: M.EXPECTED.map(e => ({ shell: e.shell, scenario: e.scenario, size: e.size.name, exit: 0, wallMs: 1 })), adopt: false };
  const runs = M.EXPECTED.map(e => M.loadCell(ctx, e.shell, e.scenario, e.size));
  const r = M.finalize(runs, out);
  return { ...r, failing: runs.filter(c => !c.pass).map(c => `${c.shell} ${c.scenario} ${c.size}: ${c.problems.join(' ; ')}`) };
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-matrix-selftest-'));
let n = 0;
const fresh = (name) => { const d = path.join(tmp, name); build(d); return d; };
const expectFail = (name, d, ...fragments) => {
  const r = judge(d);
  assert.strictEqual(r.exitCode, 1, `${name}: expected a failing exit`);
  for (const f of fragments) assert.ok(r.failing.some(l => l.includes(f)), `${name}: no failure mentioning "${f}" in ${r.failing.join(' | ')}`);
  pass(`${name}: ${r.failing.find(l => l.includes(fragments[0])).slice(0, 200)}`);
};
const pass = (msg) => { n++; console.log(`ok  ${msg}`); };
function negatives() {
  const base = judge(fresh('base'));
  assert.strictEqual(base.exitCode, 0, `synthetic matrix should pass: ${base.failing.join(' | ')}`);
  assert.strictEqual(base.summary.total, 40);
  pass('synthetic matrix passes (40/40)');

  // 1 missing cells, typos, producer
  let d = fresh('missing'); fs.rmSync(rep(d, 'tauri', 'work-tabs', '1300x850'));
  expectFail('missing report.json', d, 'tauri work-tabs 1300x850: no report.json');
  assert.deepStrictEqual(judge(d).summary.missing, ['tauri work-tabs 1300x850']);
  d = fresh('empty-shell'); fs.rmSync(path.join(d, 'electron'), { recursive: true });
  expectFail('a whole shell missing', d, 'electron smoke 1600x900: ');
  assert.strictEqual(judge(d).summary.missing.length, 20);
  for (const [flag, value] of [['--sizes', '1600x90'], ['--scenarios', 'smok'], ['--shell', 'tuari'], ['--sizes', '']]) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'tauri-matrix.js'), '--db', 'unused.db', '--out', path.join(tmp, 'typo'), flag, value], { encoding: 'utf8' });
    assert.notStrictEqual(r.status, 0, `${flag} "${value}" must not exit 0`);
    assert.ok(/unknown|needs a value/.test(r.stderr), r.stderr);
    pass(`${flag} "${value}": ${r.stderr.trim()}`);
  }
  d = fresh('producer');
  const rebuilt = judge(d, { ...producers, tauri: { ...producers.tauri, id: 'tauri-build-2' } });
  assert.strictEqual(rebuilt.exitCode, 1);
  assert.ok(rebuilt.failing.some(l => l.startsWith('tauri smoke 1600x900: produced by a different build')), rebuilt.failing.join(' | '));
  pass(`a rebuilt exe fails its old cells: ${rebuilt.failing[0].slice(0, 90)}`);
  fs.rmSync(path.join(d, 'tauri', 'smoke', '1600x900', 'producer.json'));
  assert.ok(judge(d).failing.some(l => l.startsWith('tauri smoke 1600x900: no producer record')));
  pass('a cell with no producer record fails');

  // 2 list-scroll
  d = fresh('ls-not-shown'); edit(d, 'tauri', 'list-scroll', '1300x850', r => { r.results['pane-on:sales'] = { skipped: 'not shown' }; });
  expectFail('list not shown', d, 'tauri list-scroll 1300x850: pane-on:sales: skipped, not shown');
  d = fresh('ls-no-rows'); edit(d, 'tauri', 'list-scroll', '1024x700', r => { r.results['pane-off:cash'] = { skipped: 'no rows' }; });
  expectFail('no rows on one shell only', d, 'pane-off:cash: no rows here but electron has 30');
  d = fresh('ls-no-rows-both');
  for (const sh of ['electron', 'tauri']) edit(d, sh, 'list-scroll', '1024x700', r => { r.results['pane-off:cash'] = { skipped: 'no rows' }; });
  assert.strictEqual(judge(d).exitCode, 0); pass('no rows on both shells passes');
  d = fresh('ls-missing-key'); edit(d, 'electron', 'list-scroll', 'zoom130', r => { delete r.results['pane-on:quotation']; });
  expectFail('list left out of results', d, 'pane-on:quotation: not judged');
  // 3 books
  d = fresh('books-null'); edit(d, 'tauri', 'verify-books-balanced', '1600x900', r => { r.summary.trialBalance.closeDebit = null; });
  expectFail('null total', d, 'trialBalance.closeDebit is null');
  d = fresh('books-differ'); edit(d, 'tauri', 'verify-books-balanced', '1300x850', r => { r.summary.b01.totalAssets += 1; });
  expectFail('Tauri differs from Electron', d, 'tauri verify-books-balanced 1300x850: b01.totalAssets 501.4 differs from Electron 500.4');
  d = fresh('books-noref'); fs.rmSync(rep(d, 'electron', 'verify-books-balanced', 'zoom130'));
  expectFail('no Electron reference', d, 'tauri verify-books-balanced zoom130: no Electron reference');
  d = fresh('books-out-of-balance'); // an opening difference is legitimate: equal on both shells passes
  for (const sh of ['electron', 'tauri']) edit(d, sh, 'verify-books-balanced', '1600x900', r => { r.summary.trialBalance.closeCredit = 1; });
  assert.strictEqual(judge(d).exitCode, 0); pass('books out of balance but equal on both shells passes');
  // 4 pane
  d = fresh('pane-hidden'); edit(d, 'tauri', 'voucher-pane', '1600x900', r => { for (const l of Object.values(r.summary.lists)) { l.paneVisible = false; l.paneWidth = 0; } });
  expectFail('pane hidden at 1600x900', d, 'tauri voucher-pane 1600x900: the pane is hidden in every list at a 1584px viewport');
  d = fresh('pane-visible-130'); // visible where hidden is allowed is not a failure
  for (const sh of ['electron', 'tauri']) edit(d, sh, 'voucher-pane', 'zoom130', r => { for (const l of Object.values(r.summary.lists)) { l.paneVisible = true; l.paneWidth = 400; } });
  assert.strictEqual(judge(d).exitCode, 0); pass('pane shown at zoom130 passes');
  d = fresh('pane-no-viewport'); { const f = rep(d, 'tauri', 'voucher-pane', 'zoom130'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.viewport; fs.writeFileSync(f, JSON.stringify(j)); }
  expectFail('hidden pane and no viewport recorded', d, 'tauri voucher-pane zoom130: the pane is hidden in every list and the report has no viewport');
}
try { negatives(); console.log(`all ${n} checks passed`); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
