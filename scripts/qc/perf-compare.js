'use strict';
// Gộp các lần chạy perf-ab: median và khoảng (min..max) qua các lần chạy của mỗi bên, cho từng chỉ số.
const fs = require('fs');
const path = require('path');
const out = process.argv[2];
const runs = { A: [], B: [] };
fs.readdirSync(out).filter(d => /^[AB]-\d+$/.test(d)).forEach(d => {
  const f = path.join(out, d, 'report.json');
  if (!fs.existsSync(f)) { console.log(`missing ${f}`); return; }
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (r.failure || !r.result || !r.result.summary) { console.log(`failed ${d}: ${(r.failure || '').slice(0, 200)}`); return; }
  runs[d[0]].push(r.result.summary);
});
const med = xs => { const s = xs.filter(x => typeof x === 'number').sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const range = xs => { const s = xs.filter(x => typeof x === 'number').sort((a, b) => a - b); return s.length ? `${s[0]}..${s[s.length - 1]}` : '-'; };
const metrics = {
  'startup ready ms': s => s.startup && s.startup.ms,
  'tab median sum ms': s => s.tabMedianSumMs,
  'heap MB': s => s.env.heapMB,
  'long tasks': s => s.env.longTasks
};
const sample = runs.B[0] || runs.A[0];
if (sample) {
  Object.keys(sample.tabs).forEach(t => { metrics[`tab ${t} ms`] = s => s.tabs[t] && s.tabs[t].median; });
  Object.keys(sample.funcs).forEach(f => { metrics[`fn ${f} ms`] = s => s.funcs[f] && s.funcs[f].median; });
}
console.log(`runs A=${runs.A.length} B=${runs.B.length}`);
console.log(['metric', 'A median', 'A range', 'B median', 'B range', 'B/A'].join('\t'));
Object.entries(metrics).forEach(([name, get]) => {
  const a = runs.A.map(get), b = runs.B.map(get);
  const ma = med(a), mb = med(b);
  const ratio = ma && mb ? (mb / ma).toFixed(2) : '-';
  console.log([name, ma, range(a), mb, range(b), ratio].join('\t'));
});
