"use strict";
// Does buildBalanceSheet's write of `remainingDebt` survive a later throw?
// trPartnerDebtSides (which writes) runs before trClosingNets; inject a throw after it.
const fs = require("node:fs");
const dir = "D:/RD/.claude/worktrees/pull-latest-code-859f65/core";
const src = fs.readFileSync(dir + "/tax-reports-core.js", "utf8");
const marker = "  const debt = trPartnerDebtSides(st, to);";
if (!src.includes(marker)) throw new Error("marker moved");
const patched = src.replace(marker, marker + '\n  throw new Error("PROBE");');
const tmp = require("node:path").join(require("node:os").tmpdir(), "tax-reports-throw-patched.js");
fs.writeFileSync(tmp, patched.split("require(\"./").join("require(\"" + dir + "/"), "utf8");

const state = () => ({
  accountingStandard: "TT133",
  partners: [{ id: "p1", name: "Khach A", type: "customer" }],
  partnerOpeningBalances: { p1: { debit: 0, credit: 0 } },
  vouchers: [
    { id: "v1", type: "sales", date: "2026-02-01", partnerId: "p1", totalAmount: 1000,
      paymentMethod: "131", entries: [] },
    { id: "v2", type: "purchase", date: "2026-02-05", partnerId: "p1", totalAmount: 700,
      paymentMethod: "331" },
    { id: "v3", type: "sales", date: "2026-02-10", partnerId: "p1", totalAmount: 500,
      paymentMethod: "111", entries: [] }
  ]
});

const probe = require(tmp);
const st = state();
let err = null;
try { probe.buildBalanceSheet(st, "2026-12-31"); } catch (e) { err = e.message; }
console.log("threw:", err);
console.log("remainingDebt after throw:", st.vouchers.map(v => v.remainingDebt));

const real = require(dir + "/tax-reports-core.js");
const st2 = state();
real.buildBalanceSheet(st2, "2026-12-31");
console.log("remainingDebt normal run:", st2.vouchers.map(v => v.remainingDebt));
console.log("other new keys:", st2.vouchers.map(v => Object.keys(v).filter(k => !(k in state().vouchers[0]) && k !== "remainingDebt")));
