// Write-before-throw probe: core/rust/RULES.md requires every change an export makes to its
// arguments before it throws to survive the throw. Compares the JS original with the built Rust
// .node on scenarios that are NOT in cases.jsonl.
const JS = require("D:/RD/.claude/worktrees/pull-latest-code-859f65/core/debts-core.js");
const RS = require("D:/RD/.claude/worktrees/pull-latest-code-859f65/core/rust/debts-core-rs/index.cjs");

const run = (mod, fn, makeArgs) => {
  const args = makeArgs();
  let err = null;
  try { mod[fn](...args); } catch (e) { err = e.constructor.name + ": " + e.message; }
  return { err, args };
};

const C = () => ({ debit131: 0, credit131: 0, debit331: 0, credit331: 0, paymentDebit331: 0 });
const scenarios = [
  // counters gain debit131 before e.credit.startsWith throws
  ["accumulateDebtEntryLines", () => [{ debit: "131", credit: {}, amount: 11 }, C(), "sales"]],
  // credit131 and credit331 land, then e.debit.startsWith throws on the 331 test
  ["accumulateDebtEntryLines", () => [{ debit: { a: 1 }, credit: "1331", amount: 6 }, C(), "payment"]],
  // debit331 and paymentDebit331 land on a counters object that was missing them
  ["accumulateDebtEntryLines", () => [{ debit: "3310", credit: [], amount: 4 }, { debit331: 1 }, "payment"]],
  // remainingDebt lands on v, then st.accountingStandard throws
  ["voucherDebtEntries", () => [null, { type: "sales_return", totalAmount: 77, paymentMethod: "331" }]],
  ["voucherDebtEntries", () => [undefined, { type: "sales_return", amount: 12 }]],
  ["voucherLedgerAmounts", () => [null, { type: "sales_return", totalAmount: 5, paymentMethod: "131" }, "customer"]],
  // voucher 0 is written, voucher 1 throws
  ["priorDebtCountersFor", () => [{
    partners: [{ id: "A" }],
    vouchers: [
      { id: "V0", type: "sales", date: "2026-01-01", partnerId: "A", paymentMethod: "131", totalAmount: 10 },
      { id: "V1", type: "purchase", date: "2026-01-02", partnerId: "A", entries: [{ debit: {}, amount: 1 }] }
    ]
  }, "A", "customer", "2026-09-09"]],
  // first pass: V0 written, V1 throws inside accumulate
  ["partnerDebtBalances", () => [{
    partners: [{ id: "A" }], partnerOpeningBalances: {},
    vouchers: [
      { id: "V0", type: "payment", date: "2026-01-01", partnerId: "A", amount: 10 },
      { id: "V1", type: "sales", date: "2026-01-02", partnerId: "A", paymentMethod: "131", totalAmount: 4 },
      { id: "V2", type: "sales", date: "2026-01-03", partnerId: "A", entries: [{ debit: "131", credit: {}, amount: 2 }] }
    ]
  }, "", ""]],
  // orphan pass: matched vouchers already written, an orphan throws
  ["partnerDebtBalances", () => [{
    partners: [{ id: "A" }], partnerOpeningBalances: {},
    vouchers: [
      { id: "V0", type: "sales", date: "2026-01-01", partnerId: "A", paymentMethod: "131", totalAmount: 10 },
      { id: "V1", type: "purchase", date: "2026-01-02", partnerId: "GHOST", paymentMethod: "331", totalAmount: 20 },
      { id: "V2", type: "receipt", date: "2026-01-03", partnerId: "GHOST2", entries: [{ debit: "131", credit: [1], amount: 3 }] }
    ]
  }, "2026-01-02", ""]],
  // a success path that still writes
  ["partnerDebtBalances", () => [{
    partners: [{ id: "A" }], partnerOpeningBalances: {},
    vouchers: [{ id: "V0", type: "sales", date: "2026-01-01", partnerId: "A", paymentMethod: "131", totalAmount: 10 }]
  }, "", ""]]
];

let bad = 0;
for (const [fn, makeArgs] of scenarios) {
  const a = run(JS, fn, makeArgs);
  const b = run(RS, fn, makeArgs);
  const sameErr = a.err === b.err;
  const sameArgs = JSON.stringify(a.args) === JSON.stringify(b.args);
  if (!sameErr || !sameArgs) {
    bad++;
    console.log("MISMATCH", fn);
    if (!sameErr) console.log("  js err:", a.err, "\n  rs err:", b.err);
    if (!sameArgs) console.log("  js args:", JSON.stringify(a.args), "\n  rs args:", JSON.stringify(b.args));
  } else {
    console.log("ok  ", fn, "| err:", a.err, "| args_after:", JSON.stringify(a.args).slice(0, 140));
  }
}
console.log(bad === 0 ? "ALL " + scenarios.length + " WRITE-BEFORE-THROW SCENARIOS MATCH" : bad + " MISMATCHES");
process.exit(bad === 0 ? 0 : 1);
