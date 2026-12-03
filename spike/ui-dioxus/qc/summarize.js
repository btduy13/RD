'use strict';
// node spike/ui-dioxus/qc/summarize.js <out dir of run-all --perf-only N>
// One line per metric: per-run medians for JS and Dioxus, so the run-to-run spread is visible.
const fs = require('fs');
const path = require('path');
const dir = path.resolve(process.argv[2]);
const runs = fs.readdirSync(dir).filter(d => d.startsWith('perf-')).sort().map(d => ({
  js: JSON.parse(fs.readFileSync(path.join(dir, d, 'js', 'js-1600x900.json'), 'utf8')),
  dx: JSON.parse(fs.readFileSync(path.join(dir, d, 'dioxus', 'dioxus-1600x900.json'), 'utf8'))
}));
const r = x => (typeof x === 'number' ? Math.round(x) : '-');
const row = (name, f, g) => console.log(`${name.padEnd(34)} JS ${runs.map(x => r(f(x.js))).join(' / ').padEnd(24)} Dioxus ${runs.map(x => r(g(x.dx))).join(' / ')}`);
const med = s => s && s.median;
row('startup to first rows, ms', j => j.startup.ms + j.switchTab.ms, d => d.spawnToFirstRowsMs);
row('keystroke to layout, median ms', j => med(j.keystrokes.result.layoutMs), d => med(d.keystrokes.result.layoutMs));
row('keystroke to layout, p90 ms', j => j.keystrokes.result.layoutMs.p90, d => d.keystrokes.result.layoutMs.p90);
row('keystroke to next frame, median ms', () => null, d => med(d.keystrokes.result.frameMs));
row('JS filterCash()+layout, median ms', j => med(j.filterDirect), () => null);
row('5,000 rows to layout, median ms', j => med(j.rows5000.layoutMs), d => med(d.rows5000.layoutMs));
row('5,000 rows to next frame, median ms', () => null, d => med(d.rows5000.frameMs));
const avg = (xs, k) => xs.reduce((s, x) => s + x[k], 0) / xs.length;
row('5,000 rows renderer script ms', j => avg(j.rows5000.runs, 'scriptMs'), d => avg(d.rows5000.runs, 'scriptMs'));
row('5,000 rows style ms', j => avg(j.rows5000.runs, 'styleMs'), d => avg(d.rows5000.runs, 'styleMs'));
row('5,000 rows layout ms', j => avg(j.rows5000.runs, 'layoutMs'), d => avg(d.rows5000.runs, 'layoutMs'));
row('5,000 rows: change applied, ms', j => j.rows5000.runs.reduce((s, x) => s + x.result.syncMs, 0) / 3, d => avg(d.rows5000.runs.map(x => x.result), 'changeMs'));
row('RAM, 50 rows shown, MB', j => j.ramCash50.totalMB, d => d.ramCash50.totalMB);
row('RAM, 5,000 rows shown, MB', j => j.ramRows5000.totalMB, d => d.ramRows5000.totalMB);
row('RAM, back to 50 rows, MB', j => j.ramAfter.totalMB, d => d.ramAfter.totalMB);
row('wheel to last row (50), ms', j => j.wheel50.ok && j.wheel50.ms, d => d.wheel50.ok && d.wheel50.ms);
row('wheel to last row (5,000), ms', () => null, d => d.wheel5000.ok && d.wheel5000.ms);
console.log('checks', JSON.stringify(runs.map(x => ({
  js: { ctrlF: x.js.ctrlF.ok, imeComposition: x.js.ime.composition.ok && x.js.ime.composition.compositionIntact, imeUnikey: x.js.ime.unikey.ok, wheel50: x.js.wheel50.ok, keyTimeouts: x.js.keystrokes.result.timeouts.length },
  dx: { ctrlF: x.dx.ctrlF.ok, imeComposition: x.dx.ime.composition.ok && x.dx.ime.composition.compositionIntact, imeUnikey: x.dx.ime.unikey.ok, wheel50: x.dx.wheel50.ok, wheel5000: x.dx.wheel5000.ok, keyTimeouts: x.dx.keystrokes.result.timeouts.length, origins: x.dx.resourceOrigins }
}))));
