'use strict';
// Compares two cloud snapshots (JSON arrays of rd_accounting_data rows, e.g. from the read-only snapshot RPC) and
// lists rows added, removed and changed. Rows whose id or data mention --ignore (a regex, e.g. a test run id) are
// counted apart, so a live test can prove it touched only its own rows.
//   node scripts/qc/cloud-diff.js <before.json> <after.json> [--ignore RD-STRESS-123]
const fs = require('fs');
const [beforeFile, afterFile] = process.argv.slice(2);
const i = process.argv.indexOf('--ignore');
const ignore = i > -1 ? new RegExp(process.argv[i + 1]) : null;
const load = f => new Map(JSON.parse(fs.readFileSync(f, 'utf8')).map(r => [r.id, r]));
const before = load(beforeFile), after = load(afterFile);
const own = r => !!ignore && ignore.test(r.id + JSON.stringify(r.data || ''));
const report = { added: [], removed: [], changed: [], ownRows: 0, maxVersion: { before: 0, after: 0 } };
for (const [id, r] of after) {
  report.maxVersion.after = Math.max(report.maxVersion.after, Number(r.sync_version) || 0);
  const b = before.get(id);
  if (b && JSON.stringify(b.data) === JSON.stringify(r.data) && (b.deleted_at || null) === (r.deleted_at || null)) continue;
  if (own(r) || (b && own(b))) { report.ownRows++; continue; }
  (b ? report.changed : report.added).push({ id, version: r.sync_version, by: r.updated_by, deleted: !!(r.deleted_at || (r.data && r.data._deleted)) });
}
for (const [id, r] of before) {
  report.maxVersion.before = Math.max(report.maxVersion.before, Number(r.sync_version) || 0);
  if (!after.has(id) && !own(r)) report.removed.push({ id });
}
console.log(JSON.stringify({ added: report.added.length, removed: report.removed.length, changed: report.changed.length, ownRows: report.ownRows, maxVersion: report.maxVersion }));
for (const kind of ['added', 'removed', 'changed']) report[kind].slice(0, 15).forEach(r => console.log(kind, JSON.stringify(r)));
