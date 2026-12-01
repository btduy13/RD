'use strict';
// So kết quả release-ab: mỗi kịch bản, bản mới (new) và cũ (old): lỗi kịch bản, lỗi console (bỏ lỗi kiểm tra
// cập nhật do harness chặn mạng), tổng phần tử trong mọi mảng tên problems/failures/issues/errors, số bước passed.
const fs = require('fs');
const path = require('path');
const out = process.argv[2];

function walk(node, acc, key) {
  if (Array.isArray(node)) {
    if (/^(problems|failures|issues|errors|fails)$/i.test(key || '')) acc.bad += node.length, acc.badSamples.push(...node.slice(0, 2).map(x => `${key}: ${JSON.stringify(x).slice(0, 160)}`));
    if (/^passed$/i.test(key || '')) acc.passed += node.length;
    node.forEach(x => walk(x, acc));
  } else if (node && typeof node === 'object') {
    Object.entries(node).forEach(([k, v]) => {
      if (k === 'ok' && v === false) { acc.bad++; acc.badSamples.push(`ok:false in ${JSON.stringify(node).slice(0, 160)}`); }
      walk(v, acc, k);
    });
  }
}

function read(file) {
  if (!fs.existsSync(file)) return { missing: true };
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  const acc = { bad: 0, passed: 0, badSamples: [] };
  walk(r.result, acc);
  const errors = (r.consoleErrors || []).filter(e => !/Check update error/.test(e.message)).map(e => `${e.message.slice(0, 140)} @${e.source}`);
  return { failure: r.failure ? r.failure.slice(0, 200) : null, consoleErrors: errors, ...acc };
}

const rows = fs.readdirSync(out).filter(d => fs.statSync(path.join(out, d)).isDirectory()).sort();
console.log(['scenario', 'new fail', 'old fail', 'new err', 'old err', 'new bad', 'old bad', 'new pass', 'old pass'].join('\t'));
const notes = [];
rows.forEach(name => {
  const n = read(path.join(out, name, 'new', 'report.json'));
  const o = read(path.join(out, name, 'old', 'report.json'));
  console.log([name, n.failure ? 'Y' : '-', o.failure ? 'Y' : '-', (n.consoleErrors || []).length, (o.consoleErrors || []).length,
    n.bad, o.bad, n.passed, o.passed].join('\t'));
  if (n.failure) notes.push(`${name} NEW failure: ${n.failure}`);
  if (o.failure) notes.push(`${name} OLD failure: ${o.failure}`);
  (n.consoleErrors || []).forEach(e => notes.push(`${name} NEW console: ${e}`));
  if (n.bad > (o.bad || 0)) n.badSamples.slice(0, 4).forEach(s => notes.push(`${name} NEW ${s}`));
});
console.log('\n' + notes.join('\n'));
