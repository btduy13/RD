'use strict';
// Writes the app state of a real SQLite database as one JSON file, the way src-tauri/src/store.rs read_state
// builds it for the page: the metadata keys first, in a fixed order, then products, partners and vouchers from
// their `data` columns. Rows whose `data` is not JSON are skipped, as readStateFromSQLite skips them.
//
// The recorded inputs under core/rust/*-rs/inputs.jsonl hold small states, so they hide what an export costs on a
// real book. This is how core/rust/tools/big-state-bench.js gets a real one.
//
//   node core/rust/tools/state-from-db.js --db <rd_local.db> --out <state.json>
//
// It opens the database read-only, but SQLite still wants to write a journal next to a file it recovers, so copy
// the database first and point this at the copy.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const dbPath = arg('--db');
const outPath = arg('--out');
if (!dbPath || !outPath) {
  console.error('usage: node core/rust/tools/state-from-db.js --db <rd_local.db> --out <state.json>');
  process.exit(2);
}

// src-tauri/src/store.rs METADATA_KEYS, which follows js/core/state-diff.js STATE_METADATA_KEYS.
const METADATA_KEYS = new Set([
  'companyName', 'address', 'taxCode', 'accountingStandard', 'preparerName', 'chiefAccountantName',
  'directorName', 'allowNegativeStock', 'initialBalances', 'partnerOpeningBalances', 'deletedIds',
  'deletedCloudKeys', '_deletedCloudKeyTs', 'taxSettings', 'payrolls', 'fixedAssets', 'provisions',
  'periodLocks', 'monthCloses', 'userPreferences', 'printSettings', 'voucherTemplates', 'auth',
  'cloudSync', 'schemaVersion', '_lastModified',
]);

const db = new DatabaseSync(dbPath, { readOnly: true });
const state = new Map([
  ['companyName', '""'],
  ['address', '""'],
  ['taxCode', '""'],
  ['accountingStandard', '"TT200"'],
  ['initialBalances', '{}'],
  ['partnerOpeningBalances', '{}'],
  ['deletedIds', '[]'],
  ['deletedCloudKeys', '[]'],
  ['_deletedCloudKeyTs', '{}'],
  ['products', '[]'],
  ['partners', '[]'],
  ['vouchers', '[]'],
]);
for (const row of db.prepare('SELECT key, value FROM metadata').all()) {
  if (row.key !== '_lastModified' && !METADATA_KEYS.has(row.key)) continue;
  if (row.value === null || row.value === undefined) continue;
  const text = String(row.value).trim();
  try { JSON.parse(text); } catch { continue; }
  if (text === 'null') continue;
  state.set(row.key, text);
}

const rows = (table) => {
  const out = [];
  for (const row of db.prepare(`SELECT data FROM ${table}`).all()) {
    if (row.data === null || row.data === undefined) continue;
    try { JSON.parse(row.data); } catch { continue; }
    out.push(row.data);
  }
  return out;
};
const lists = { products: rows('products'), partners: rows('partners'), vouchers: rows('vouchers') };

const parts = [];
for (const [key, raw] of state) {
  parts.push(`${JSON.stringify(key)}:${lists[key] ? `[${lists[key].join(',')}]` : raw}`);
}
const text = `{${parts.join(',')}}`;
fs.writeFileSync(outPath, text);
console.log(`${outPath}: ${(text.length / 1048576).toFixed(1)} MB, ${lists.vouchers.length} vouchers, ${lists.products.length} products, ${lists.partners.length} partners`);
