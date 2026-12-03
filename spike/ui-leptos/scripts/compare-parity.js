'use strict';
// Compares the filter results of the JS screen and the Leptos screen case by case:
// same ids in the same order, same totals text, same first-page cell texts.
//   node spike/ui-leptos/scripts/compare-parity.js <js report.json> <leptos-parity.json>
const fs = require('fs');

const js = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).result;
const lp = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const norm = s => String(s).replace(/ /g, ' ');
const rows = [];
let bad = 0;
for (const a of js.cases) {
  const b = lp.cases.find(c => c.name === a.name);
  const sameIds = !!b && a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]);
  const firstDiff = b && !sameIds ? a.ids.findIndex((id, i) => id !== b.ids[i]) : -1;
  const sameTotals = !!b && norm(a.receiptTotal) === norm(b.receiptTotal) && norm(a.paymentTotal) === norm(b.paymentTotal);
  const sameInfo = !!b && a.info === b.info;
  const sameRows = !!b && JSON.stringify(a.rows.map(r => r.map(norm))) === JSON.stringify(b.rows.map(r => r.map(norm)));
  const ok = sameIds && sameTotals && sameInfo && sameRows;
  if (!ok) bad++;
  rows.push({ name: a.name, jsCount: a.count, leptosCount: b && b.count, ids: sameIds, totals: sameTotals, info: sameInfo, pageRows: sameRows, firstDiff });
}
console.table(rows);
const k = (r) => r.kpis.map(norm).join(' | ');
console.log('KPI js    :', k(js.cases[0]));
console.log('KPI leptos:', k(lp.cases[0]));
console.log(bad === 0 ? `PARITY OK: ${rows.length} cases identical` : `PARITY FAIL: ${bad} of ${rows.length} cases differ`);
process.exit(bad === 0 ? 0 : 1);
