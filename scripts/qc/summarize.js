'use strict';
// Tóm tắt report.json của harness: khởi động, vấn đề theo tab, lỗi console (gom trùng), thao tác bị chặn.
const fs = require('fs');
const file = process.argv[2];
const r = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log('startup', JSON.stringify(r.startup));
if (r.failure) console.log('FAILURE', r.failure.slice(0, 800));
const res = r.result || {};
if (res.problems) {
  console.log(`problems ${res.problems.length}`);
  res.problems.forEach(p => console.log(' -', JSON.stringify(p).slice(0, 400)));
}
if (res.summary) console.log('summary', JSON.stringify(res.summary, null, 1).slice(0, 4000));
const seen = new Map();
(r.consoleErrors || []).forEach(e => { const k = `${e.message.slice(0, 160)} @${e.source}`; seen.set(k, (seen.get(k) || 0) + 1); });
console.log(`console errors ${r.consoleErrors.length} (${seen.size} unique)`);
[...seen.entries()].slice(0, 30).forEach(([k, n]) => console.log(`  ${n}x ${k}`));
console.log('blocked', JSON.stringify(r.blocked));
