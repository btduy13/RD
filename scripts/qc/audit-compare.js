'use strict';
// So đợt đối chiếu số liệu trước/sau sửa: mọi object có { id, pass } trong report.json (sau) với findings-<mảng>.json (trước).
// Dùng: node scripts/qc/audit-compare.js <thư mục audit> <mảng>...
const fs = require('fs');
const path = require('path');
const dir = process.argv[2];
const slices = process.argv.slice(3);

function collect(node, out) {
  if (Array.isArray(node)) node.forEach(x => collect(x, out));
  else if (node && typeof node === 'object') {
    if (typeof node.id === 'string' && typeof node.pass === 'boolean') {
      const key = node.period ? `${node.id}@${node.period}` : node.id;
      if (!out.has(key)) out.set(key, { pass: node.pass, delta: node.delta, kind: node.kind });
    }
    Object.values(node).forEach(v => collect(v, out));
  }
  return out;
}

slices.forEach(slice => {
  const beforeFile = path.join(dir, 'shared', `findings-${slice}.json`);
  const afterFile = path.join(dir, `after-audit-${slice}`, 'report.json');
  const before = fs.existsSync(beforeFile) ? collect(JSON.parse(fs.readFileSync(beforeFile, 'utf8')), new Map()) : new Map();
  const afterReport = JSON.parse(fs.readFileSync(afterFile, 'utf8'));
  if (afterReport.failure) console.log(`${slice}: SCENARIO FAILURE ${afterReport.failure.slice(0, 200)}`);
  const after = collect(afterReport.result, new Map());
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const fixed = [], broke = [], stillFail = [];
  keys.forEach(k => {
    const b = before.get(k), a = after.get(k);
    if (!a) return;
    if (b && !b.pass && a.pass) fixed.push(k);
    else if ((!b || b.pass) && !a.pass) broke.push(`${k} Δ${a.delta}`);
    else if (!a.pass) stillFail.push(`${k} Δ${a.delta}${b && b.kind ? ` (${b.kind})` : ''}`);
  });
  const pass = [...after.values()].filter(x => x.pass).length;
  console.log(`\n== ${slice}: ${after.size} checks after, ${pass} pass | fixed ${fixed.length} | newly failing ${broke.length} | still failing ${stillFail.length}`);
  if (fixed.length) console.log('  fixed: ' + fixed.join(', '));
  broke.forEach(x => console.log('  NEW FAIL: ' + x));
  stillFail.forEach(x => console.log('  still: ' + x));
});
