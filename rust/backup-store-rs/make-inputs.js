'use strict';
// Writes inputs.jsonl: arguments that reach the branches of js/core/backup-store.js without writing a
// backup (a written backup's name holds random bytes, so the Rust tests in port.rs cover that path).
const fs = require('fs');
const path = require('path');

const U = { $undefined: true };
const texts = ['[]', 'null', '1', '"s"', '{}', ' {"vouchers":[]}\n', '{"x":"12345"}', '{"a":"ệ"}', '{broken', '', '{"a":1,"a":2}',
  '{"s":"\\ud800"}', '{"n":1e400}', '{"a":[1,2,{"b":null}]}', '{"a":1}x', '﻿{}'];
const limits = [U, 5, 9, 10, 11, 100, 0, -1, null, '5', ' 12 ', 'abc', '', true, false, [], [7], ['8'], [1, 2], {}, 1.5];

const lines = [];
for (const text of texts) for (const max of limits) lines.push({ fn: 'validateSerializedState', args: [text, max] });
for (const max of limits) lines.push({ fn: 'validateSerializedState', args: [7, max] });
const options = [U, {}, null, 'x', 3, [], { maxBytes: 5 }, { maxBytes: null }, { now: null }, { now: 5 }, { now: U }, { maxBytes: 100, now: 'x' }];
for (const opt of options) {
  for (const text of ['[]', '{broken', '{"x":"12345"}', 7]) lines.push({ fn: 'writeJsonBackup', args: [U, text, opt] });
  lines.push({ fn: 'readLatestValidJsonBackup', args: ['no-such-backup-folder', opt] });
}
for (const dir of [7, null, {}, [], '', 'a\u0000b']) lines.push({ fn: 'writeJsonBackup', args: [dir, '{}'] });
for (const dir of [U, 7, null, '', 'no-such-backup-folder', 'a\u0000b']) {
  lines.push({ fn: 'listJsonBackupsNewestFirst', args: [dir] });
  lines.push({ fn: 'readLatestValidJsonBackup', args: [dir] });
}
for (const now of [U, null, 0, 'x', {}]) lines.push({ fn: 'makeBackupTimestamp', args: [now] });
fs.writeFileSync(path.join(__dirname, 'inputs.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
console.log(`${lines.length} inputs`);
