// Targeted check of the local-time date model on and around every Asia/Saigon offset
// transition, including mid-month ones that a day-1/day-15 grid can miss.
const JS = require("D:/RD/.claude/worktrees/pull-latest-code-859f65/core/debts-core.js");
const RS = require("D:/RD/.claude/worktrees/pull-latest-code-859f65/core/rust/debts-core-rs/index.cjs");

const pad = n => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

// Known Asia/Saigon transitions plus the days on either side of each.
const seeds = [
  [1906, 7, 1], [1911, 5, 1], [1912, 5, 1], [1931, 5, 1],
  [1942, 12, 31], [1945, 3, 14], [1945, 3, 15], [1945, 9, 1], [1945, 9, 2],
  [1947, 4, 1], [1955, 7, 1], [1959, 12, 31], [1960, 12, 31],
  [1975, 6, 12], [1975, 6, 13], [1975, 6, 14],
];
const days = [];
for (const [y, m, d] of seeds) {
  for (let k = -2; k <= 2; k++) {
    const t = new Date(Date.UTC(y, m - 1, d + k));
    days.push([t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]);
  }
}
// Every day of the two months that hold a mid-month transition.
for (const [y, m] of [[1945, 3], [1945, 9], [1975, 6]]) {
  for (let d = 1; d <= 31; d++) days.push([y, m, d]);
}

const calls = [];
for (const [y, m, d] of days) {
  calls.push(["getPreviousIsoDate", [iso(y, m, d)]]);
  calls.push(["getDebtAuditDayNumber", [iso(y, m, d)]]);
  calls.push(["debtDateRangeFor", ["month", `${y}-${pad(m)}`, "", "", ""]]);
  calls.push(["debtDateRangeFor", ["year", "", String(y), "", ""]]);
}

let bad = 0;
for (const [fn, args] of calls) {
  const one = mod => { try { return JSON.stringify(mod[fn](...args)); } catch (e) { return "THROW " + e.message; } };
  const a = one(JS), b = one(RS);
  if (a !== b) { bad++; if (bad <= 10) console.log("MISMATCH", fn, JSON.stringify(args), "\n  js:", a, "\n  rs:", b); }
}
console.log(`${calls.length} calls over ${days.length} transition-adjacent dates, ${bad} mismatches`);
process.exit(bad === 0 ? 0 : 1);
