'use strict';
// Runs every S2 measurement for the Dioxus half, from the repo root:
//   node spike/ui-dioxus/qc/run-all.js --exe <rd-spike-dioxus.exe> --out <dir> [--electron <path to electron/cli.js>]
// For each size: the JS screen in the Electron QC harness (DB copy, network blocked), then the Dioxus screen with the
// JS run's chrome, then a pixel diff. The first size also runs the perf checks on both and the parity dump.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const exe = path.resolve(arg('exe'));
const out = path.resolve(arg('out'));
const electron = path.resolve(arg('electron', 'node_modules/electron/cli.js'));
const db = path.join(process.env.APPDATA, 'rd-accounting', 'data', 'rd_local.db');
const here = __dirname;
const SIZES = [[1600, 900, 1], [1300, 850, 1], [1024, 700, 1], [1600, 900, 1.3]];

const run = (cmd, args, env = {}) => {
  console.log(`> ${path.basename(cmd)} ${args.map(a => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`);
  return execFileSync(cmd, args, { env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 << 20 });
};

// --perf-only N: N alternating JS/Dioxus perf runs at 1600x900 (fresh process each), no screenshots or diffs.
const perfOnly = Number(arg('perf-only', 0));
if (perfOnly) {
  for (let k = 1; k <= perfOnly; k++) {
    const dir = path.join(out, `perf-${k}`);
    run('node', [electron, 'scripts/qc/real-app-harness.js', '--db', db, '--out', path.join(dir, 'js'),
      '--scenario', path.join(here, 'js-scenario.js'), '--width', '1600', '--height', '900'], { QC_ZOOM: '1', QC_PERF: '1', QC_PARITY: '' });
    run('node', [path.join(here, 'dioxus-run.js'), '--exe', exe, '--out', path.join(dir, 'dioxus'), '--width', '1600', '--height', '900', '--perf']);
  }
  process.exit(0);
}

const summary = [];
SIZES.forEach(([w, h, zoom], i) => {
  const tag = `${w}x${h}${zoom !== 1 ? `@${zoom}` : ''}`;
  const dir = path.join(out, tag);
  const perf = i === 0;
  run('node', [electron, 'scripts/qc/real-app-harness.js', '--db', db, '--out', path.join(dir, 'js'),
    '--scenario', path.join(here, 'js-scenario.js'), '--width', String(w), '--height', String(h)],
  { QC_ZOOM: String(zoom), QC_PERF: perf ? '1' : '', QC_PARITY: perf ? path.join(here, 'parity-combos.json') : '' });
  run('node', [path.join(here, 'dioxus-run.js'), '--exe', exe, '--out', path.join(dir, 'dioxus'), '--width', String(w), '--height', String(h),
    '--zoom', String(zoom), '--shell', path.join(dir, 'js', 'shell.json'), ...(perf ? ['--perf'] : [])]);
  const diff = JSON.parse(run('node', [electron, path.join(here, 'diff-shots.js'), path.join(dir, 'js', `shot-${tag}.png`),
    path.join(dir, 'dioxus', `shot-${tag}.png`), path.join(dir, `diff-${tag}.png`)]).trim().split('\n').pop());
  summary.push({ tag, diff });
});
if (fs.existsSync(path.join(out, '1600x900', 'js', 'parity-js.json'))) {
  run(exe, ['--parity', path.join(here, 'parity-combos.json'), path.join(out, 'parity-rust.json')]);
  try {
    console.log(run('node', [path.join(here, 'compare-parity.js'), path.join(out, '1600x900', 'js', 'parity-js.json'), path.join(out, 'parity-rust.json')]));
  } catch (e) { console.log(e.stdout); }
}
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
