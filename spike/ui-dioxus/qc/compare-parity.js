'use strict';
// node spike/ui-dioxus/qc/compare-parity.js <parity-js.json> <parity-rust.json>
// Compares, per filter combo: the full ordered id list, the two totals and the cells of the first page.
const [jsFile, rsFile] = process.argv.slice(2);
const js = require(require('path').resolve(jsFile));
const rs = require(require('path').resolve(rsFile));
let bad = 0;
const kpiOk = JSON.stringify(js._kpi) === JSON.stringify(rs._kpi);
if (!kpiOk) bad++;
console.log(`kpi ${kpiOk ? 'same' : `DIFF js=${js._kpi} rust=${rs._kpi}`}`);
for (const name of Object.keys(js).filter(k => !k.startsWith('_'))) {
  const a = js[name], b = rs[name];
  const problems = [];
  if (!b) { problems.push('missing in rust'); } else {
    if (a.count !== b.count) problems.push(`count js=${a.count} rust=${b.count}`);
    const firstOrder = a.ids.findIndex((id, i) => id !== b.ids[i]);
    if (firstOrder >= 0) problems.push(`order differs at ${firstOrder}: js=${a.ids[firstOrder]} rust=${b.ids[firstOrder]}`);
    if (a.receipts !== b.receipts) problems.push(`receipts js=${a.receipts} rust=${b.receipts}`);
    if (a.payments !== b.payments) problems.push(`payments js=${a.payments} rust=${b.payments}`);
    a.rows.forEach((row, i) => row.forEach((cell, j) => {
      const other = (b.rows[i] || [])[j];
      if (cell !== other && problems.length < 8) problems.push(`row ${i} col ${j + 1}: js=${JSON.stringify(cell)} rust=${JSON.stringify(other)}`);
    }));
  }
  if (problems.length) bad++;
  console.log(`${name.padEnd(14)} ${String(a.count).padStart(5)} rows  js ${a.filterMs.toFixed(1)} ms  rust ${b ? b.filterMs.toFixed(2) : '-'} ms  ${problems.length ? 'DIFF\n    ' + problems.join('\n    ') : 'same'}`);
}
console.log(bad ? `${bad} combo(s) differ` : 'all combos identical');
process.exit(bad ? 1 : 0);
