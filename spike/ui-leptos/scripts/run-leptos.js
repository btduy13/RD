'use strict';
// Runs the Leptos exe with a scenario and returns its report plus, when asked, the working set of the process tree.
//   node spike/ui-leptos/scripts/run-leptos.js --mode perf --out <dir> [--w 1600 --h 900] [--opts '{"fill":5000}'] [--ram]
// The exe copies the real DB to a temp file first and never opens the original. It has no network code, and the page's
// CSP only allows Tauri's IPC origins.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const spikeDir = path.resolve(__dirname, '..');
const targetDir = process.env.CARGO_TARGET_DIR || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'rd-spike-target', 'ui-leptos');
const exe = path.join(targetDir, 'release', 'rd-spike-leptos.exe');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Sum of WorkingSetSize / PrivatePageCount over the process and all its descendants (the same walk as the S1 spike).
function treeMemory(rootPid, excludeRoot = false) {
  const ps = `$all = Get-CimInstance Win32_Process; $ids = @(${rootPid}); $i = 0;
    while ($i -lt $ids.Count) { $p = $ids[$i]; $all | Where-Object { $_.ParentProcessId -eq $p } | ForEach-Object { $ids += $_.ProcessId }; $i++ }
    ${excludeRoot ? `$ids = @($ids | Where-Object { $_ -ne ${rootPid} });` : ''}
    $sel = $all | Where-Object { $ids -contains $_.ProcessId };
    $ws = ($sel | Measure-Object WorkingSetSize -Sum).Sum; $pr = ($sel | Measure-Object PrivatePageCount -Sum).Sum;
    "$ws $pr $($sel.Count)"`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  const [ws, pr, n] = String(r.stdout).trim().split(' ').map(Number);
  return { workingSetMB: Math.round(ws / 1048576), privateMB: Math.round(pr / 1048576), processes: n };
}

async function runLeptos({ mode, out, w = 1600, h = 900, opts = {}, ram = false, holdMs = 7000, timeoutMs = 300000 }) {
  fs.mkdirSync(out, { recursive: true });
  const lib = fs.readFileSync(path.join(__dirname, 'probe-lib.js'), 'utf8');
  const scenario = fs.readFileSync(path.join(__dirname, 'tauri-scenario.js'), 'utf8');
  const tag = `${mode}${opts.tag ? '-' + opts.tag : ''}`;
  const scenarioFile = path.join(out, `scenario-${tag}.js`);
  fs.writeFileSync(scenarioFile, `${lib}\nwindow.__RD_OPTS__ = ${JSON.stringify({ ...opts, mode, outDir: out })};\n${scenario}`);
  const reportFile = path.join(out, `leptos-${tag}.json`);
  fs.rmSync(reportFile, { force: true });
  const env = { ...process.env, RD_SPIKE_SCENARIO: scenarioFile, RD_SPIKE_REPORT: reportFile, RD_SPIKE_HOLD_MS: String(ram ? holdMs : 0), RD_SPIKE_W: String(w), RD_SPIKE_H: String(h) };
  const t0 = Date.now();
  const child = spawn(exe, [], { env, stdio: 'ignore', cwd: os.tmpdir() });
  const exited = new Promise(r => child.on('exit', r));
  let samples = [];
  while (!fs.existsSync(reportFile)) {
    if (Date.now() - t0 > timeoutMs) { child.kill(); throw new Error(`timeout waiting for ${reportFile}`); }
    await sleep(100);
  }
  const reportedAt = Date.now();
  if (ram) {
    for (const wait of [1500, 1500, 1500]) { await sleep(wait); samples.push(treeMemory(child.pid)); }
  }
  await Promise.race([exited, new Promise(r => setTimeout(r, 15000).unref())]);
  if (child.exitCode === null) child.kill();
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  return { report, ramSamples: samples, spawnToReportMs: reportedAt - t0 };
}

module.exports = { runLeptos, treeMemory, exe };

if (require.main === module) {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
  runLeptos({ mode: arg('mode', 'parity'), out: path.resolve(arg('out', path.join(spikeDir, 'out'))), w: Number(arg('w', 1600)), h: Number(arg('h', 900)),
    opts: JSON.parse(arg('opts', '{}')), ram: process.argv.includes('--ram') })
    .then(r => console.log(JSON.stringify({ ram: r.ramSamples, spawnToReportMs: r.spawnToReportMs, failure: r.report.failure, errors: r.report.errors }, null, 1)))
    .catch(e => { console.error(e); process.exit(1); });
}
