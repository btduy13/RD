'use strict';
// Medians of several perf-deep runs, before against after.
//   node scripts/qc/perf-deep-compare.js <dirA> <dirB>
// Each dir holds one subdirectory per run, each with the harness `report.json` of scenarios/perf-deep.js.
// Report the median of at least 3 runs per side; a single run of this scenario is not a measurement.
const fs = require('fs');
const path = require('path');

const clean = xs => xs.filter(v => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b);
const median = xs => {
  const s = clean(xs);
  return s.length ? Math.round(s[Math.floor(s.length / 2)]) : null;
};
// Print the range next to every median: a gap smaller than the run-to-run spread is not a difference.
const range = xs => {
  const s = clean(xs);
  return s.length ? `${Math.round(s[0])}..${Math.round(s[s.length - 1])}` : '-';
};

const load = dir => fs.readdirSync(dir)
  .map(name => path.join(dir, name, 'report.json'))
  .filter(fs.existsSync)
  .map(file => JSON.parse(fs.readFileSync(file, 'utf8')).result.summary);

// label -> how to pull the number out of one run's summary
const METRICS = [
  ['startup, cold first load (ms)', s => s.startupFirst && s.startupFirst.ms],
  ['  of which: domContentLoaded', s => s.startupFirstNav && s.startupFirstNav.domContentLoaded],
  ['  of which: load event end', s => s.startupFirstNav && s.startupFirstNav.loadEventEnd],
  ['startup, reload warm cache (ms)', s => s.startupReload && s.startupReload.ms],
  ['  phase: readStateFile IPC', s => s.startupPhases && s.startupPhases.readStateFileIpc],
  ['  phase: JSON.parse of state', s => s.startupPhases && s.startupPhases.jsonParseState],
  ['  phase: initializeLastSavedState', s => s.startupPhases && s.startupPhases.initializeLastSavedState],
  ['recalculateAccounting (ms)', s => s.recalc && s.recalc.median],
  ['tab render, 8 tabs dirty, sum (ms)', s => s.tabDirtySum],
  ['  tab: dashboard (dirty)', s => s.tabDirty && s.tabDirty.dashboard && s.tabDirty.dashboard.median],
  ['  tab: reports (dirty)', s => s.tabDirty && s.tabDirty.reports && s.tabDirty.reports.median],
  ['  tab: debts (dirty)', s => s.tabDirty && s.tabDirty.debts && s.tabDirty.debts.median],
  ['  tab: partners (dirty)', s => s.tabDirty && s.tabDirty.partners && s.tabDirty.partners.median],
  ['  tab: sales (dirty)', s => s.tabDirty && s.tabDirty.sales && s.tabDirty.sales.median],
  ['voucher list rebuild (ms)', s => s.listBuild && s.listBuild.ms],
  ['voucher list scroll step (ms)', s => s.scroll && s.scroll.medianStepMs],
  ['report: journal full view (ms)', s => s.report && s.report.median]
];

const [dirA, dirB] = process.argv.slice(2);
if (!dirA || !dirB) { console.error('usage: perf-deep-compare.js <dirA> <dirB>'); process.exit(2); }
const A = load(dirA), B = load(dirB);
console.log(`runs: before=${A.length} after=${B.length}\n`);
console.log('| metric | before (range) | after (range) | change |');
console.log('| --- | ---: | ---: | ---: |');
for (const [label, pick] of METRICS) {
  const av = A.map(pick), bv = B.map(pick);
  const a = median(av), b = median(bv);
  if (a === null && b === null) continue;
  const delta = a && b ? `${b - a >= 0 ? '+' : ''}${b - a} (${Math.round(((b - a) / a) * 100)}%)` : '';
  console.log(`| ${label} | ${a === null ? '-' : a} (${range(av)}) | ${b === null ? '-' : b} (${range(bv)}) | ${delta} |`);
}
