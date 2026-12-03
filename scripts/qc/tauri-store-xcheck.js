'use strict';
// A1 cross-check between the Rust store (src-tauri/src/store.rs) and Electron's main.js on a copy of a real DB:
// Rust writes a delta and Electron reads it, Electron writes a delta and Rust reads it, both read the same final DB
// to equal states, and write-state-delta is timed on each side.
//   node scripts/qc/tauri-store-xcheck.js --db data/rd_local.db --out <dir> [--tool <store_tool.exe>]
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const out = path.resolve(arg('out', ''));
const tool = path.resolve(arg('tool', path.join(root, 'src-tauri', 'target', 'release', 'examples', 'store_tool.exe')));
fs.mkdirSync(out, { recursive: true });

const copyDb = (to) => ['', '-wal', '-shm'].forEach(s => {
  if (fs.existsSync(arg('db') + s)) fs.copyFileSync(arg('db') + s, to + s);
});
const rust = (...args) => execFileSync(tool, args, { encoding: 'utf8', maxBuffer: 1 << 30 });
const write = (name, value) => { const p = path.join(out, name); fs.writeFileSync(p, value); return p; };
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const find = (state, list, id) => state.data[list].find(x => x.id === id);

const rustVoucher = { id: 'XCHECK-RUST-1', type: 'receipt', date: '2026-12-03', amount: 1234567.89,
  items: [{ name: 'Ống nhựa PPR Φ20', qty: 3, price: 0.1 + 0.2, discount: -0 }], note: 'Thử chéo, Rust ghi',
  _updatedAt: 1764750000123, _sessionId: 'rust-xcheck' };
const rustProduct = { id: 'XCHECK-SP', name: 'Van góc', unit: 'cái', stock: 2.5, avgCost: 0, _updatedAt: 0 };
const electronVoucher = { id: 'XCHECK-ELECTRON-1', type: 'payment', date: '2026-12-04', amount: 1e21, ratio: 1 / 3,
  note: 'Thử chéo, Electron ghi 😀', _updatedAt: 1764750000999 };

const db = path.join(out, 'x.db');
copyDb(db);
rust('delta', db, write('rust-delta.json', JSON.stringify({
  metadata: { companyName: JSON.stringify('Công ty thử chéo') },
  vouchers: { upsert: [rustVoucher] }, products: { upsert: [rustProduct] }, partners: { deleteIds: ['XCHECK-NONE'] }
})));
const rustFirstText = rust('read', db);
const rustFirst = JSON.parse(rustFirstText);
assert(rustFirstText.includes(JSON.stringify(rustVoucher)), 'Rust stores the record text JSON.stringify writes');

// Two deltas the app sends: saving one voucher (with the action log at its real size), and a stock recalculation
// that rewrites every product.
const benches = {
  oneVoucher: JSON.stringify({ metadata: { actionLogs: JSON.stringify(rustFirst.data.actionLogs || []) },
    vouchers: { upsert: [{ ...rustVoucher, id: 'XCHECK-BENCH' }] } }),
  allProducts: JSON.stringify({ products: { upsert: rustFirst.data.products } })
};
const benchPaths = Object.fromEntries(Object.entries(benches).map(([k, v]) => [k, write(`bench-${k}.json`, v)]));

execFileSync(process.execPath, [path.join(root, 'node_modules', 'electron', 'cli.js'), path.join(__dirname, 'real-app-harness.js'),
  '--db', db, '--out', path.join(out, 'electron'), '--scenario', path.join(__dirname, 'scenarios', 'tauri-store-xcheck.js'), '--keep'], {
  stdio: 'inherit',
  env: { ...process.env, RD_XCHECK_ELECTRON_DELTA: write('electron-delta.json', JSON.stringify({
    metadata: { taxCode: JSON.stringify('XCHECK-0301') }, vouchers: { upsert: [electronVoucher] } })), RD_XCHECK_BENCH: JSON.stringify(benchPaths) }
});
const report = JSON.parse(fs.readFileSync(path.join(out, 'electron', 'report.json'), 'utf8'));
if (report.failure) throw new Error(report.failure);
const electronFirst = JSON.parse(fs.readFileSync(path.join(out, 'electron', 'electron-first.json'), 'utf8'));
const electronLast = JSON.parse(fs.readFileSync(path.join(out, 'electron', 'electron-last.json'), 'utf8'));
const keptDb = path.join(report.userData, 'data', 'rd_local.db');
const rustLastText = rust('read', keptDb);
const rustLast = JSON.parse(rustLastText);

const checks = {};
const check = (name, fn) => { try { fn(); checks[name] = 'pass'; } catch (e) { checks[name] = `FAIL ${e.message.split('\n')[0]}`; } };
// -0 is written as 0 by JSON.stringify, so the expected record is the round trip.
check('electron reads the Rust voucher', () => assert.deepStrictEqual(find(electronFirst, 'vouchers', rustVoucher.id), JSON.parse(JSON.stringify(rustVoucher))));
check('electron reads the Rust product', () => assert.deepStrictEqual(find(electronFirst, 'products', rustProduct.id), rustProduct));
check('electron reads the Rust metadata', () => assert.strictEqual(electronFirst.data.companyName, 'Công ty thử chéo'));
check('electron write succeeded', () => assert.deepStrictEqual(report.result.wrote, { ok: true }));
check('rust reads the Electron voucher', () => assert.deepStrictEqual(find(rustLast, 'vouchers', electronVoucher.id), electronVoucher));
check('rust reads Electron record text unchanged', () => assert(rustLastText.includes(JSON.stringify(electronVoucher))));
check('rust reads the Electron metadata', () => assert.strictEqual(rustLast.data.taxCode, 'XCHECK-0301'));
check('both read the final DB to the same state', () => assert.deepStrictEqual(rustLast, electronLast));
check('same key order', () => assert.deepStrictEqual(Object.keys(rustLast.data), Object.keys(electronLast.data)));

const benchDb = path.join(out, 'bench.db');
copyDb(benchDb);
const summary = {
  checks,
  counts: { vouchers: rustLast.data.vouchers.length, products: rustLast.data.products.length, partners: rustLast.data.partners.length },
  writeStateDelta: Object.fromEntries(Object.keys(benches).map(k => {
    const rustTimes = JSON.parse(rust('bench', benchDb, benchPaths[k], '20'));
    const electronTimes = report.result.times[k];
    return [k, { bytes: Buffer.byteLength(benches[k]), rustStoreMedianMs: median(rustTimes), electronIpcMedianMs: median(electronTimes), rustTimes, electronTimes }];
  }))
};
write('xcheck.json', JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
try { fs.rmSync(report.userData, { recursive: true, force: true }); } catch (_) { /* Windows may hold the file */ }
if (Object.values(checks).some(v => v !== 'pass')) process.exit(1);
