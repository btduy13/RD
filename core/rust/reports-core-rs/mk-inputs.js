// Builds reports-core-rs/inputs.jsonl: the recorded cases file plus extra made-up lines that
// reach the branches the 19 recorded cases miss. No real customer data.
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const U = { $undefined: true };
const NAN = { $num: "NaN" };

const extra = [];
const add = (fn, ...args) => extra.push({ fn, args });

// ---- getReportAccountCatalogName
for (const a of [
  ["641", "TT133"], ["641", "TT99"], ["9999", "TT99"], ["1111", "TT133"], ["1111", "TT99"],
  ["244", "TT133"], ["1386", "TT133"], ["1386", "TT99"], ["3386", "TT133"], ["344", "TT99"],
  [null, "TT99"], [U, "TT133"], [" 1121 ", "TT99"], ["", "TT99"], [{}, "TT99"], [123, "TT99"],
  [["156"], "TT99"], ["111", {}], ["111", null], ["111", " tt133 "], ["111", "TT200"],
  ["911", "TT133"], ["821", "TT99"], ["6421", "TT99"], ["6421", "TT133"], [NAN, "TT99"],
]) add("getReportAccountCatalogName", ...a);

// ---- getReportBaseAccountCodes
for (const a of [[null], [U], [" tt133 "], ["TT200"], [{}], [0], [["TT133"]], ["TT133"], ["tt133"]])
  add("getReportBaseAccountCodes", ...a);

// ---- reportAccounts
const voucher = (entries) => ({ id: "PT01", date: "2026-03-04", entries });
for (const a of [
  [{}],
  [null],
  [U],
  [{ accountingStandard: "TT133", vouchers: [] }],
  // TT133 hides the 244/344 opening rows and merges them into 1386/3386.
  [{ accountingStandard: "TT133", vouchers: [], initialBalances: {
      "244": { type: "debit", balance: 100, name: "Ky quy thu" },
      "344": { type: "credit", balance: 70 },
      "1386": { type: "debit", balance: 5 } } }],
  [{ accountingStandard: "TT99", vouchers: [], initialBalances: {
      "244": { type: "debit", balance: 100, name: "Ky quy thu" } } }],
  // a name taken straight from the opening balance, including non-string names
  [{ vouchers: [], initialBalances: {
      "642": { name: "Chi phi thu nghiem" }, "0642": { name: 42 }, "  643  ": { name: "" },
      "644": { name: { x: 1 } }, "645": { name: ["a", "b"] }, "ab": 1, "12": 2, "": 3 } }],
  // codes that reach the catalog, the other chart, and the fallback template
  [{ vouchers: [voucher([
      { debit: "9871", credit: "111", amount: 5 },
      { debit: " 156 ", credit: "33311", amount: 1 },
      { debit: "641", credit: "112", amount: 2 }])],
     accountingStandard: "TT133" }],
  [{ vouchers: [voucher([{ debit: 9871, credit: 111, amount: 1 }])] }],
  [{ vouchers: [voucher([{ debit: null, credit: U, amount: 1 }])] }],
  [{ vouchers: [voucher([{ debit: "11", credit: "1a1", amount: 1 }])] }],
  [{ vouchers: [{}] }],
  [{ vouchers: [{ entries: null }] }],
  [{ vouchers: [] , initialBalances: null }],
  [{ initialBalances: "abc", vouchers: [] }],
  [{ initialBalances: 5, vouchers: [] }],
  [{ initialBalances: ["x"], vouchers: [] }],
  // throwing shapes
  [{ vouchers: {} }],
  [{ vouchers: "ab" }],
  [{ vouchers: [null] }],
  [{ vouchers: [voucher({})] }],
  [{ vouchers: [voucher([null])] }],
]) add("reportAccounts", ...a);

// ---- reportOpeningBalance
for (const a of [
  [{ accountingStandard: "TT133", initialBalances: {
      "244": { type: "debit", balance: 100, name: "A" }, "1386": { type: "debit", balance: 5 } } }, "1386"],
  [{ accountingStandard: "TT133", initialBalances: {
      "344": { type: "credit", balance: 100 } } }, "3386"],
  [{ accountingStandard: "TT133", initialBalances: {
      "1386": { type: "credit", balance: 30, name: "P" }, "244": { type: "debit", balance: 10, name: "Q" } } }, "1386"],
  [{ accountingStandard: "TT99", initialBalances: { "244": { type: "debit", balance: 100 } } }, "244"],
  [{ initialBalances: null }, "111"],
  [{}, "111"],
  [{ initialBalances: { "111": 5 } }, "111"],
  [{ initialBalances: { "111": { type: "credit", balance: "12.5" } } }, "111"],
  [{ initialBalances: { "111": { type: "debit", balance: NAN } } }, "111"],
  [{ initialBalances: { "null": { type: "debit", balance: 7 } } }, null],
  [{ initialBalances: { "undefined": { type: "debit", balance: 7 } } }, U],
  [null, "111"],
  [U, "111"],
  [{ accountingStandard: "TT133", initialBalances: { "244": 0, "1386": { type: "debit", balance: 9 } } }, "1386"],
]) add("reportOpeningBalance", ...a);

// ---- trialBalanceRows
for (const a of [
  [{ vouchers: [] }],
  [{}],
  [{ vouchers: 0 }],
  [{ vouchers: "" }],
  [{ vouchers: {} }],
  [null],
  [{ vouchers: [], initialBalances: { "642": { name: "Chi phi thu nghiem", type: "credit", balance: -50 } } }],
  [{ accountingStandard: "TT133", initialBalances: { "111": { type: "debit", balance: 200 } },
     vouchers: [voucher([{ debit: "111", credit: "511", amount: 1000.5 }])] }],
  // closing net below zero on a debit account, then on a credit account
  [{ initialBalances: { "111": { type: "debit", balance: 0 } },
     vouchers: [voucher([{ debit: "112", credit: "111", amount: 1000000 }])] }],
  [{ initialBalances: { "331": { type: "credit", balance: 100 } },
     vouchers: [voucher([{ debit: "331", credit: "111", amount: 500 }])] }],
  [{ vouchers: [voucher([{ debit: "111", credit: "112", amount: "x" }])] }],
  [{ vouchers: [voucher([{ debit: "111", credit: "112", amount: NAN }])] }],
  [{ vouchers: [voucher([{ debit: "111", credit: "111", amount: 3 }])] }],
  [{ vouchers: [voucher([{ debit: " 111 ", credit: "9871", amount: 0.1 },
                         { debit: "9871", credit: " 111 ", amount: 0.2 }])] }],
  [{ vouchers: [{ entries: null }] }],
  [{ vouchers: [voucher([{ debit: "111", credit: "112" }])] }],
  [{ accountingStandard: "TT133",
     initialBalances: { "244": { type: "debit", balance: 40 }, "344": { type: "credit", balance: 60 } },
     vouchers: [voucher([{ debit: "1386", credit: "3386", amount: 25 }])] }],
  [{ initialBalances: { "131": { type: "credit", balance: 80 } },
     vouchers: [voucher([{ debit: "131", credit: "511", amount: 200 }])] }],
]) add("trialBalanceRows", ...a);

// ---- prototypes
//
// `.forEach` and `.entries` answer from the prototype the value came with, not from its own keys:
// an Array, Map, Set or typed array inherits `entries`, so `(v.entries || []).forEach` finds a
// function and throws, while `.forEach` called on a Map walks its values. A Date inherits
// neither. These cases pin all of it down.
const MAP = (pairs) => ({ $map: pairs });
const SET = (items) => ({ $set: items });
const BYTES = (items) => ({ $bytes: items });
const DATE = { $date: "2026-01-01T00:00:00.000Z" };
const entry = (code) => ({ debit: code, credit: "111", amount: 1 });
for (const a of [
  // a voucher that inherits `entries`
  [{ vouchers: [[]] }],
  [{ vouchers: [[entry("642")]] }],
  [{ vouchers: [MAP([])] }],
  [{ vouchers: [SET([])] }],
  [{ vouchers: [BYTES([1, 2])] }],
  [{ vouchers: [DATE] }],
  // `.forEach` called on something that is not an array
  [{ vouchers: MAP([["a", { entries: [entry("642")] }]]) }],
  [{ vouchers: SET([{ entries: [entry("643")] }]) }],
  [{ vouchers: BYTES([1, 2]) }],
  [{ vouchers: DATE }],
  // an own `entries` that is not an array
  [{ vouchers: [{ entries: MAP([["a", entry("644")]]) }] }],
  [{ vouchers: [{ entries: SET([entry("645")]) }] }],
  [{ vouchers: [{ entries: BYTES([1, 2]) }] }],
  [{ vouchers: [{ entries: DATE }] }],
  [{ vouchers: [{ entries: "ab" }] }],
  // an entry that inherits `debit`/`credit` from nothing
  [{ vouchers: [{ entries: [[]] }] }],
  [{ vouchers: [{ entries: [DATE] }] }],
  // the trimmed key loses to the canonical one, which JS enumerates first
  [{ vouchers: [], initialBalances: { " 642": { name: "A" }, "642": { name: "B" } } }],
  [{ vouchers: [], initialBalances: { "642": { name: "B" }, " 642": { name: "A" } } }],
]) {
  add("reportAccounts", ...a);
  add("trialBalanceRows", ...a);
}

// ---- the sort stress set
//
// `reportAccounts` sorts its rows with `localeCompare`, which is ICU collation, while the port
// compares code units. The two agree only because every key of `byCode` is `[0-9]{3,}`. These
// cases drive many random account-code sets through that sort, plus codes that must NOT reach it
// (letters, punctuation, padding, non-ASCII digits), so the recording holds the evidence.
// Seeded, so the file is the same on every run.
let seed = 20261206;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const digits = (len) => Array.from({ length: len }, () => "0123456789"[Math.floor(rnd() * 10)]).join("");
// Strings that look like codes but must fall out of, or survive, the `/^\d{3,}$/` guard.
const PAD = ["", " ", " ", "﻿", "\t", " ", "   "];
const ODD = ["a1b", "AB", "ab", "B12", "12", "", "1 1", "١٢٣", "12.3", "-123", "12e3", "1_23",
  "١٢٣٤", "١", "Ⅻ", "１２３", "123\n", "\n123", "+123", "0x11", "null", "undefined", "NaN"];
const codeLike = () => {
  const r = rnd();
  if (r < 0.62) return pick(PAD) + digits(3 + Math.floor(rnd() * 6)) + pick(PAD);
  if (r < 0.8) return digits(3) ;
  return pick(ODD);
};
const amount = () => pick([0, 1, -1, 0.1, 1000.5, 1e6, 1e21, -0.000001, 1 / 3, "12.5", "x", null, NAN, true, 12345678901234, -1e-9]);
for (let i = 0; i < 160; i++) {
  const std = pick(["TT99", "TT133", "TT200", "", null, U, "tt133", " TT133 "]);
  const initialBalances = {};
  for (let k = 0, n = Math.floor(rnd() * 7); k < n; k++) {
    initialBalances[codeLike()] = pick([
      { type: pick(["debit", "credit", "both", U]), balance: amount() },
      { type: "debit", balance: amount(), name: pick(["Tên thử", "", 7, null, U, "Tài khoản X"]) },
      0, null, "x", 5, true,
    ]);
  }
  const vouchers = [];
  for (let v = 0, nv = Math.floor(rnd() * 4); v < nv; v++) {
    const entries = [];
    for (let e = 0, ne = Math.floor(rnd() * 5); e < ne; e++) {
      entries.push({ debit: codeLike(), credit: codeLike(), amount: amount() });
    }
    vouchers.push({ id: "CT" + i + "-" + v, date: "2026-0" + (1 + (v % 9)) + "-15", entries });
  }
  const st = { accountingStandard: std, initialBalances, vouchers };
  add("reportAccounts", st);
  add("trialBalanceRows", st);
  add("reportOpeningBalance", st, codeLike());
}

// The three kept exports are not recorded, so their recorded cases are dropped.
const KEPT = new Set(["reportVouchersChronological", "journalReportRows", "ledgerReportRows"]);
const base = fs
  .readFileSync(path.join(root, "inputs/reports-core.js.cases.jsonl"), "utf8")
  .trim()
  .split("\n")
  .filter((line) => !KEPT.has(JSON.parse(line).fn))
  .join("\n");
const out = base + "\n" + extra.map((c) => JSON.stringify(c)).join("\n") + "\n";
fs.writeFileSync(path.join(root, "reports-core-rs/inputs.jsonl"), out);
console.log("lines:", out.trim().split("\n").length, "(base", base.split("\n").length, "+ extra", extra.length + ")");
