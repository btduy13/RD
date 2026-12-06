'use strict';
// Proves two audit-all runs returned the same accounting results.
//   node scripts/qc/audit-identical.js <dirA> <dirB>
// Compares each scenario's `result` with timing keys dropped (same rule audit-all.js uses for shell cross-checks),
// and prints the first differing JSON path per scenario so a real change is readable, not just "differs".
const fs = require('fs');
const path = require('path');

const TIMING = /^(t|ms|elapsed|duration|time|startup|took|medianMs|range|generatedAt)$/i;
const strip = value => JSON.parse(JSON.stringify(value, (k, v) => (TIMING.test(k) ? undefined : v)));

const load = dir => {
  const file = path.join(dir, 'summary.json');
  const summary = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(Object.entries(summary).map(([name, row]) => [name, row.electronResult]));
};

function firstDiff(a, b, at) {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return `${at}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = firstDiff(a[key], b[key], `${at}.${key}`);
    if (d) return d;
  }
  return `${at}: shape differs`;
}

const [dirA, dirB] = process.argv.slice(2);
if (!dirA || !dirB) { console.error('usage: audit-identical.js <dirA> <dirB>'); process.exit(2); }
const A = load(dirA), B = load(dirB);
let bad = 0;
for (const name of new Set([...Object.keys(A), ...Object.keys(B)])) {
  const a = A[name] === undefined ? undefined : strip(A[name]);
  const b = B[name] === undefined ? undefined : strip(B[name]);
  const same = JSON.stringify(a) === JSON.stringify(b);
  if (!same) bad++;
  console.log(`${same ? 'same  ' : 'DIFFER'} ${name}${same ? '' : `  ${firstDiff(a, b, name)}`}`);
}
console.log(bad ? `${bad} scenario(s) differ` : 'all scenarios identical');
process.exit(bad ? 1 : 0);
