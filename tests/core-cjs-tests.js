// core/ is the CommonJS mirror of js/core that rust-anything reads. It must match js/core, and each file must
// load in plain node with every export defined, reaching the other core files through require only.
const assert = require('assert');
const path = require('path');
const { DOMAIN_FILES, staleFiles } = require('../scripts/core-cjs.js');

const repoRoot = path.join(__dirname, '..');

const stale = staleFiles(repoRoot);
assert.deepStrictEqual(stale, [], `core/ is stale, run node scripts/core-cjs.js: ${stale.join(', ')}`);

DOMAIN_FILES.forEach(file => {
  const api = require(path.join(repoRoot, 'core', file));
  const names = Object.keys(api);
  assert.ok(names.length > 0, `${file} exports nothing`);
  names.forEach(name => assert.notStrictEqual(api[name], undefined, `${file} exports ${name} as undefined`));
});

// A function that calls into other core files runs: computeAccountBalance uses sumAccountMovements and
// getOpeningBalanceForAccount from accounting-engine, which the browser finds as globals and core/ through require.
const { computeAccountBalance } = require(path.join(repoRoot, 'core', 'accounting-recalc.js'));
const st = {
  accountingStandard: 'TT133',
  initialBalances: { 111: { type: 'debit', balance: 200 } },
  vouchers: [{ date: '2026-01-05', entries: [{ debit: '111', credit: '511', amount: 500 }] }]
};
assert.strictEqual(computeAccountBalance(st, '111', '2026-12-31'), 700);

// month-close.js reads browser hooks through its IIFE's `root` inside function bodies; core/ must keep that binding.
const closeState = { vouchers: [], lockedThrough: '2026-01-31' };
const coreClose = require(path.join(repoRoot, 'core', 'month-close.js'));
const jsClose = require(path.join(repoRoot, 'js', 'core', 'month-close.js'));
assert.deepStrictEqual(coreClose.computeMonthCloseSteps(closeState, '2026-02'), jsClose.computeMonthCloseSteps(closeState, '2026-02'));
assert.strictEqual(coreClose.computeMonthCloseSteps(closeState, '2026-02').length, 9);

console.log('core-cjs tests passed');
