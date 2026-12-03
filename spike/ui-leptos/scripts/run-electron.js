'use strict';
// Runs the JS cash screen in the repo's Electron QC harness (it copies the DB, blocks the network, hides the window).
//   node spike/ui-leptos/scripts/run-electron.js --mode perf --out <dir> [--w 1600 --h 900] [--opts '{"zoom":1.3}'] [--ram]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { treeMemory } = require('./run-leptos.js');

const repo = path.resolve(__dirname, '..', '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dbPath = process.env.RD_SPIKE_DB || path.join(process.env.APPDATA || '', 'rd-accounting', 'data', 'rd_local.db');

async function runElectron({ mode, out, w = 1600, h = 900, opts = {}, ram = false, timeoutMs = 300000 }) {
  fs.mkdirSync(out, { recursive: true });
  const flag = path.join(out, 'idle.flag');
  fs.rmSync(flag, { force: true });
  fs.rmSync(path.join(out, 'report.json'), { force: true }); // never read a report left by an earlier run
  const args = ['./node_modules/electron/cli.js', 'scripts/qc/real-app-harness.js', '--db', dbPath, '--out', out,
    '--scenario', path.join(__dirname, 'electron-cash.js'), '--width', String(w), '--height', String(h)];
  const env = { ...process.env, RD_CASH_MODE: mode, RD_CASH_OPTS: JSON.stringify(opts) };
  const t0 = Date.now();
  const child = spawn(process.execPath, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const exited = new Promise(r => child.on('exit', r));
  const samples = [];
  if (ram) {
    while (!fs.existsSync(flag)) {
      if (Date.now() - t0 > timeoutMs) { child.kill(); throw new Error('timeout waiting for idle flag'); }
      await sleep(100);
    }
    for (const wait of [1500, 1500, 1500]) { await sleep(wait); samples.push(treeMemory(child.pid, true)); }
  }
  await Promise.race([exited, new Promise(r => setTimeout(r, timeoutMs).unref())]);
  const reportFile = path.join(out, 'report.json');
  if (!fs.existsSync(reportFile)) throw new Error('no report.json; log tail:\n' + log.slice(-2000));
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  return { report, result: report.result, ramSamples: samples, blocked: report.blocked, startup: report.startup, log };
}

module.exports = { runElectron };

if (require.main === module) {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
  runElectron({ mode: arg('mode', 'parity'), out: path.resolve(arg('out', path.join(os.tmpdir(), 'rd-electron-cash'))), w: Number(arg('w', 1600)), h: Number(arg('h', 900)),
    opts: JSON.parse(arg('opts', '{}')), ram: process.argv.includes('--ram') })
    .then(r => console.log(JSON.stringify({ failure: r.report.failure, blocked: r.blocked, ram: r.ramSamples, startup: r.startup }, null, 1)))
    .catch(e => { console.error(e); process.exit(1); });
}
