'use strict';
// Runs the S1 scenario in the built spike and prints the report. RAM is the working set of the spike process and
// every descendant (WebView2), sampled while the app holds after reporting.
//   node spike/tauri/run-scenario.js --out <dir> [--printer "<name>"] [--pdf]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const outDir = path.resolve(arg('out') || fs.mkdtempSync(path.join(os.tmpdir(), 'rd-spike-')));
fs.mkdirSync(outDir, { recursive: true });
const exe = path.join(__dirname, 'src-tauri', 'target', 'release', 'rd-spike-tauri.exe');
const reportPath = path.join(outDir, 'report.json');
fs.rmSync(reportPath, { force: true });
const prefix = `window.__RD_SPIKE_PDF_DIR__ = ${JSON.stringify(process.argv.includes('--pdf') ? outDir : '')};\n`
  + `window.__RD_SPIKE_PRINTER__ = ${JSON.stringify(arg('printer') || '')};\n`;
const scenarioPath = path.join(outDir, 'scenario.js');
fs.writeFileSync(scenarioPath, prefix + fs.readFileSync(path.join(__dirname, 'scenario.js'), 'utf8'));

function treeWorkingSetMB(rootPid) {
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount; $all | ConvertTo-Json -Compress`;
  const list = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  const kids = new Map();
  for (const p of list) { if (!kids.has(p.ParentProcessId)) kids.set(p.ParentProcessId, []); kids.get(p.ParentProcessId).push(p); }
  const seen = []; const stack = list.filter((p) => p.ProcessId === rootPid);
  while (stack.length) { const p = stack.pop(); seen.push(p); stack.push(...(kids.get(p.ProcessId) || [])); }
  return { processes: seen.length, workingSetMB: Math.round(seen.reduce((s, p) => s + Number(p.WorkingSetSize), 0) / 1048576),
    privateMB: Math.round(seen.reduce((s, p) => s + Number(p.PrivatePageCount), 0) / 1048576) };
}

const t0 = Date.now();
const child = spawn(exe, [], { env: { ...process.env, RD_SPIKE_SCENARIO: scenarioPath, RD_SPIKE_REPORT: reportPath, RD_SPIKE_HOLD_MS: '6000' }, stdio: 'ignore' });
let ram = null;
const timer = setInterval(() => {
  if (!ram && fs.existsSync(reportPath)) {
    try { ram = treeWorkingSetMB(child.pid); } catch (e) { ram = { error: String(e) }; }
  }
}, 500);
const kill = setTimeout(() => { child.kill(); }, 10 * 60 * 1000);
child.on('exit', (code) => {
  clearInterval(timer); clearTimeout(kill);
  const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : { fatal: `no report, exit ${code}` };
  report.spawnToReadyMs = report.readyEpoch ? report.readyEpoch - t0 : null;
  report.ram = ram;
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
});
