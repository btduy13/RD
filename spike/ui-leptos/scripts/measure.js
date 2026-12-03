'use strict';
// Runs every S2 measurement for the Leptos screen and the JS screen and writes <out>/summary.json.
//   node spike/ui-leptos/scripts/measure.js --out <dir> [--only shots,parity,perf,ime,keys,scroll,ram] [--runs 3]
// Needs: the built exe (node spike/ui-leptos/scripts/build-dist.js; cargo build --release -p rd-spike-leptos),
// node_modules/electron in the repo root, python with Pillow and numpy for the screenshot diff.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runLeptos } = require('./run-leptos.js');
const { runElectron } = require('./run-electron.js');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const out = path.resolve(arg('out', path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'rd-spike-out', 'measure')));
const only = new Set(arg('only', 'shots,parity,perf,ime,keys,scroll,ram').split(','));
const RUNS = Number(arg('runs', 3));
fs.mkdirSync(out, { recursive: true });
const summaryFile = path.join(out, 'summary.json');
const summary = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : {};
const save = () => fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const VIEWS = [
  { name: '1600x900', w: 1600, h: 900, zoom: 1 },
  { name: '1300x850', w: 1300, h: 850, zoom: 1 },
  { name: '1024x700', w: 1024, h: 700, zoom: 1 },
  { name: '1600x900-zoom130', w: 1600, h: 900, zoom: 1.3 }
];
const jsDir = (...p) => path.join(out, 'js', ...p);
const lpDir = (...p) => path.join(out, 'leptos', ...p);

(async () => {
  if (only.has('shots')) {
    summary.shots = {};
    const lpConfigs = [];
    for (const v of VIEWS) {
      log('shots js', v.name);
      const off = await runElectron({ mode: 'shots', out: jsDir('shots', v.name + '-off'), w: v.w, h: v.h, opts: { name: 'js-' + v.name + '-off', pane: 'off', zoom: v.zoom } });
      const on = await runElectron({ mode: 'shots', out: jsDir('shots', v.name + '-on'), w: v.w, h: v.h, opts: { name: 'js-' + v.name + '-on', zoom: v.zoom } });
      const L = off.result.layout;
      lpConfigs.push({ name: v.name, w: L.inner[0], h: L.inner[1], zoom: v.zoom });
      summary.shots[v.name] = { jsOff: L, jsOn: on.result.layout, ua: off.result.ua };
    }
    log('shots leptos');
    const lp = await runLeptos({ mode: 'shots', out: lpDir('shots'), w: 1600, h: 900, opts: { configs: lpConfigs } });
    if (lp.report.failure) throw new Error(lp.report.failure);
    lp.report.shots.forEach(s => { summary.shots[s.name].leptos = s.layout; });
    summary.leptosErrors = lp.report.errors;
    for (const v of VIEWS) {
      const py = spawnSync('python', ['-X', 'utf8', '-I', path.join(__dirname, 'diff-shots.py'),
        jsDir('shots', v.name + '-off', 'js-' + v.name + '-off.png'), lpDir('shots', 'leptos-' + v.name + '.png'),
        JSON.stringify(summary.shots[v.name].jsOff), JSON.stringify(summary.shots[v.name].leptos), path.join(out, 'diff-' + v.name + '.png'),
        jsDir('shots', v.name + '-on', 'js-' + v.name + '-on.png')], { encoding: 'utf8' });
      if (py.status !== 0) throw new Error('diff failed: ' + py.stderr);
      summary.shots[v.name].diff = JSON.parse(py.stdout);
      log('diff', v.name, JSON.stringify(summary.shots[v.name].diff));
    }
    save();
  }

  if (only.has('parity')) {
    log('parity');
    const js = await runElectron({ mode: 'parity', out: jsDir('parity'), w: 1600, h: 900, opts: { pane: 'off' } });
    const lp = await runLeptos({ mode: 'parity', out: lpDir('parity'), w: 1584, h: 861 });
    const r = spawnSync(process.execPath, [path.join(__dirname, 'compare-parity.js'), path.join(jsDir('parity'), 'report.json'), path.join(lpDir('parity'), 'leptos-parity.json')], { encoding: 'utf8' });
    summary.parity = { ok: r.status === 0, output: r.stdout.split('\n').slice(-5).join('\n') };
    fs.writeFileSync(path.join(out, 'parity.txt'), r.stdout);
    if (lp.report.failure || js.report.failure) summary.parity.failure = lp.report.failure || js.report.failure;
    save();
  }

  if (only.has('perf')) {
    summary.perf = { jsOff: [], jsOn: [], leptos: [] };
    for (let i = 0; i < RUNS; i++) {
      log('perf run', i + 1);
      const off = await runElectron({ mode: 'perf', out: jsDir('perf-off-' + i), w: 1600, h: 900, opts: { pane: 'off' } });
      summary.perf.jsOff.push({ ...off.result, startup: off.startup });
      const on = await runElectron({ mode: 'perf', out: jsDir('perf-on-' + i), w: 1600, h: 900, opts: {} });
      summary.perf.jsOn.push({ ...on.result, startup: on.startup });
      const lp = await runLeptos({ mode: 'perf', out: lpDir('perf-' + i), w: 1584, h: 861 });
      if (lp.report.failure) throw new Error(lp.report.failure);
      summary.perf.leptos.push({ ...lp.report, spawnToReportMs: lp.spawnToReportMs });
      save();
    }
  }

  if (only.has('ime')) {
    log('ime');
    const js = await runElectron({ mode: 'ime', out: jsDir('ime'), w: 1600, h: 900, opts: { pane: 'off' } });
    const lp = await runLeptos({ mode: 'ime', out: lpDir('ime'), w: 1584, h: 861 });
    summary.ime = { js: js.result, leptos: lp.report };
    save();
  }

  if (only.has('keys')) {
    log('keys');
    const js = await runElectron({ mode: 'keys', out: jsDir('keys'), w: 1600, h: 900, opts: { pane: 'off' } });
    const lp = await runLeptos({ mode: 'keys', out: lpDir('keys'), w: 1584, h: 861 });
    summary.keys = { js: js.result, leptos: lp.report };
    save();
  }

  if (only.has('scroll')) {
    summary.scroll = { js: {}, jsPaneOn: {}, leptos: null };
    const lpCfg = [];
    for (const v of VIEWS) {
      // 5,000-row scrolling takes minutes per case on the hidden Electron window, so it runs at two sizes only.
      for (const big of (v.name === '1600x900' || v.name === '1024x700') ? [false, true] : [false]) {
        const name = v.name + (big ? '-5000rows' : '-50rows');
        log('scroll js', name);
        const L = (summary.shots && summary.shots[v.name] && summary.shots[v.name].jsOff) || null;
        const opts = { name, pane: 'off', zoom: v.zoom, fill: big ? 5000 : 0, perPage: big ? 5000 : 50 };
        const r = await runElectron({ mode: 'scroll', out: jsDir('scroll', name), w: v.w, h: v.h, opts });
        summary.scroll.js[name] = r.result.scroll[0];
        lpCfg.push({ name, w: r.result.layout.inner[0], h: r.result.layout.inner[1], zoom: v.zoom, fill: big ? 5000 : 0, perPage: big ? 5000 : 50 });
      }
    }
    const on = await runElectron({ mode: 'scroll', out: jsDir('scroll', 'pane-on'), w: 1600, h: 900, opts: { name: '1600x900-50rows-pane-on' } });
    summary.scroll.jsPaneOn = on.result.scroll[0];
    log('scroll leptos');
    const lp = await runLeptos({ mode: 'scroll', out: lpDir('scroll'), w: 1600, h: 900, opts: { configs: lpCfg } });
    if (lp.report.failure) throw new Error(lp.report.failure);
    summary.scroll.leptos = lp.report.scroll;
    save();
  }

  if (only.has('ram')) {
    summary.ram = { jsOff: {}, leptos: {} };
    const modes = [['real', {}], ['fill5000', { fill: 5000 }], ['all5000', { fill: 5000, allRows: true }]];
    for (const [name, o] of modes) {
      summary.ram.jsOff[name] = []; summary.ram.leptos[name] = [];
      for (let i = 0; i < RUNS; i++) {
        log('ram', name, i + 1);
        const js = await runElectron({ mode: 'ram', out: jsDir('ram-' + name + '-' + i), w: 1600, h: 900, opts: { pane: 'off', ...o }, ram: true });
        summary.ram.jsOff[name].push({ samples: js.ramSamples, page: js.result.ram });
        const lp = await runLeptos({ mode: 'ram', out: lpDir('ram-' + name + '-' + i), w: 1584, h: 861, opts: { ...o, tag: name + i }, ram: true });
        summary.ram.leptos[name].push({ samples: lp.ramSamples, page: lp.report.ram, failure: lp.report.failure });
        save();
      }
    }
  }
  log('done', summaryFile);
})().catch(e => { console.error(e); process.exit(1); });
