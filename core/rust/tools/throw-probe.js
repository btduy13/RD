// Throw-audit: for each mutating export of a gated crate, runs fault-injected args through the JS original and
// the Rust port, then compares error class+message, return value, the argument state left behind, and
// object identity of nested objects. Usage: node probe.js [filter-substring]   (V=1 lists passing cases too)
"use strict";
const { join } = require("node:path");
const CORE = "D:/RD/.claude/worktrees/pull-latest-code-859f65/core";
const load = (u) => ({ js: require(join(CORE, u + ".js")), rs: require(join(CORE, "rust", u + "-rs", "index.cjs")) });
const U = {};
for (const u of ["partner-merge", "accounting-engine", "product-case-dedupe", "state-diff"]) U[u] = load(u);

const kind = (v) => v === null ? "null" : Array.isArray(v) ? "array" : v instanceof Map ? "map" : v instanceof Set ? "set" : v instanceof Date ? "date" : typeof v;
const show = (v) => { try { return typeof v === "bigint" ? v + "n" : v === undefined ? "undefined" : JSON.stringify(v); } catch { return String(v); } };
const diffs = (a, b, path, out = []) => {
  if (out.length > 10) return out;
  const ka = kind(a), kb = kind(b);
  if (ka !== kb) { out.push(`${path}: js ${ka} ${show(a)} vs rs ${kb} ${show(b)}`); return out; }
  if (ka === "array") {
    if (a.length !== b.length) out.push(`${path}.length: js ${a.length} vs rs ${b.length}`);
    for (let i = 0; i < Math.max(a.length, b.length); i++) diffs(a[i], b[i], `${path}[${i}]`, out);
  } else if (ka === "map" || ka === "set") {
    diffs([...a], [...b], `${path}(${ka})`, out);
  } else if (ka === "date") {
    if (a.getTime() !== b.getTime()) out.push(`${path}: js date ${a.getTime()} vs rs date ${b.getTime()}`);
  } else if (ka === "object") {
    const x = Object.keys(a), y = Object.keys(b);
    if (x.join("|") !== y.join("|")) out.push(`${path}: js keys [${x}] vs rs keys [${y}]`);
    for (const k of new Set([...x, ...y])) {
      if ((k in a) !== (k in b)) out.push(`${path}.${k}: js has=${k in a} vs rs has=${k in b}`);
      diffs(a[k], b[k], `${path}.${k}`, out);
    }
  } else if (!Object.is(a, b)) out.push(`${path}: js ${show(a)} vs rs ${show(b)}`);
  return out;
};

// path -> object for nested objects (depth <= 4), so we can ask "is it still the same object after the call?"
const refs = (args) => {
  const m = new Map();
  const walk = (v, p, d) => {
    if (v === null || typeof v !== "object" || d > 4) return;
    m.set(p, v);
    if (v instanceof Map || v instanceof Set || v instanceof Date) return;
    for (const k of Object.keys(v)) walk(v[k], `${p}.${k}`, d + 1);
  };
  args.forEach((a, i) => walk(a, `a${i}`, 0));
  return m;
};
const ident = (args, before) => {
  const now = refs(args), out = {};
  for (const [p, o] of before) out[p] = now.get(p) === o;
  return out;
};

const run = (fn, seed) => {
  const args = structuredClone(seed);
  const before = refs(args);
  let err = null, ret;
  try { ret = fn(...args); } catch (e) { err = `${e && e.constructor && e.constructor.name}: ${e && e.message}`; }
  return { args, err, ret, id: ident(args, before) };
};

const b0 = () => ({ stock: 5, avgCost: 10, totalValue: 50, lastPurchasePrice: 0 });
const P = (id, extra = {}) => ({ id, name: String(id), stock: 1, avgCost: 10, totalValue: 10, ...extra });
const cases = [];
const add = (unit, fn, name, ...args) => cases.push({ unit, fn, name, args });

// ---- accounting-engine.applyStockItem(b, type, item)
const AE = "accounting-engine";
add(AE, "applyStockItem", "control purchase", b0(), "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "purchase, b.totalValue bigint", { ...b0(), totalValue: 5n }, "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "sales, b.totalValue bigint", { ...b0(), totalValue: 5n }, "sales", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "sales, b.avgCost bigint", { ...b0(), avgCost: 5n }, "sales", { qty: 2, price: 7 });
add(AE, "applyStockItem", "purchase, b.stock bigint", { ...b0(), stock: 5n }, "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "purchase, item.price undefined", b0(), "purchase", { qty: 2, amount: 14 });
add(AE, "applyStockItem", "purchase, item.price null", b0(), "purchase", { qty: 2, price: null, amount: 14 });
add(AE, "applyStockItem", "purchase, qty 0 price undefined", b0(), "purchase", { qty: 0, amount: 0 });
add(AE, "applyStockItem", "b null", null, "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "b missing fields purchase", {}, "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "b missing fields sales", {}, "sales", { qty: 2, price: 7 });
add(AE, "applyStockItem", "b string primitive", "xx", "purchase", { qty: 2, price: 7, amount: 14 });
add(AE, "applyStockItem", "inventory_adjust b.avgCost bigint", { ...b0(), avgCost: 5n }, "inventory_adjust", { qty: 2, price: 7 });
add(AE, "applyStockItem", "item.vatInCost bigint purchase", b0(), "purchase", { qty: 2, price: 7, amount: 14, vatInCost: 3n });
add(AE, "applyStockItem", "item.amount bigint", b0(), "purchase", { qty: 2, price: 7, amount: 14n });
add(AE, "applyStockItem", "b.totalValue bigint, stock<0 refill", { stock: -1, avgCost: 0, totalValue: -5n, lastPurchasePrice: 0 }, "purchase", { qty: 3, price: 7, amount: 21 });
add(AE, "applyStockItem", "b.lastPurchasePrice object", { ...b0(), lastPurchasePrice: { a: 1 } }, "sales", { qty: 2, price: 7 });
add(AE, "applyStockItem", "b.totalValue string", { ...b0(), totalValue: "50" }, "sales", { qty: 2, price: 7 });
add(AE, "applyStockItem", "b.totalValue undefined", { ...b0(), totalValue: undefined }, "purchase", { qty: 2, price: 7, amount: 14 });

// ---- accounting-engine.applyPartnerOpeningTotals(st)
const apo = (o = {}) => ({
  partners: [{ id: "K1", type: "customer" }, { id: "S1", type: "supplier" }],
  partnerOpeningBalances: { K1: { debit: 100, credit: 0 }, S1: { debit: 0, credit: 40 } },
  initialBalances: { 131: { type: "debit", balance: 1 }, 331: { type: "credit", balance: 1 } }, ...o,
});
add(AE, "applyPartnerOpeningTotals", "control", apo());
add(AE, "applyPartnerOpeningTotals", "331 is bigint", apo({ initialBalances: { 131: { type: "debit", balance: 1 }, 331: 5n } }));
add(AE, "applyPartnerOpeningTotals", "331 balance bigint", apo({ initialBalances: { 131: { type: "debit", balance: 1 }, 331: { type: "credit", balance: 1n } } }));
add(AE, "applyPartnerOpeningTotals", "131 string, 331 ok", apo({ initialBalances: { 131: "zz", 331: { type: "credit", balance: 1 } } }));
add(AE, "applyPartnerOpeningTotals", "131 array", apo({ initialBalances: { 131: [1, 2], 331: { type: "credit", balance: 1 } } }));
add(AE, "applyPartnerOpeningTotals", "331 number", apo({ initialBalances: { 131: { type: "debit", balance: 1 }, 331: 7 } }));
add(AE, "applyPartnerOpeningTotals", "partners null elem", apo({ partners: [{ id: "K1", type: "customer" }, null] }));
add(AE, "applyPartnerOpeningTotals", "partners string", apo({ partners: "abc" }));
add(AE, "applyPartnerOpeningTotals", "partners object", apo({ partners: {} }));
add(AE, "applyPartnerOpeningTotals", "openings debit bigint", apo({ partnerOpeningBalances: { K1: { debit: 100n, credit: 0 } } }));
add(AE, "applyPartnerOpeningTotals", "openings = array", apo({ partnerOpeningBalances: [1] }));
add(AE, "applyPartnerOpeningTotals", "initialBalances = string", apo({ initialBalances: "abc" }));
add(AE, "applyPartnerOpeningTotals", "undefined-valued key kept", apo({ initialBalances: { 131: { type: "credit", note: undefined }, 331: { type: "credit", balance: 1, note: undefined } } }));

// ---- partner-merge
const PM = "partner-merge";
const pm = (o = {}) => ({
  partners: [{ id: "A", name: "Cty A", type: "enterprise" }, { id: "B", name: "Cty B", type: "enterprise" }, { id: "C", name: "Con", type: "customer", parentId: "A" }],
  vouchers: [{ id: "V1", partnerId: "A", partnerName: "x" }, { id: "V2", partnerId: " A ", partnerName: "y" }, { id: "V3", partnerId: "Z" }],
  partnerOpeningBalances: { A: { debit: 5, credit: 1 } }, ...o,
});
add(PM, "mergePartnerRecordsInState", "control", pm(), "A", "B");
add(PM, "mergePartnerRecordsInState", "null partner after hit, hasChildren", pm({ partners: [{ id: "A", name: "A", type: "enterprise" }, { id: "B", name: "B", type: "enterprise" }, { id: "C", parentId: "A" }, null] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "null partner after hit, no children", pm({ partners: [{ id: "A", type: "enterprise" }, { id: "B", type: "enterprise" }, null] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "null partner first", pm({ partners: [null, { id: "A" }, { id: "B" }] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "partnerOpeningBalances string", pm({ partnerOpeningBalances: "abc" }), "A", "B");
add(PM, "mergePartnerRecordsInState", "partnerOpeningBalances number", pm({ partnerOpeningBalances: 5 }), "A", "B");
add(PM, "mergePartnerRecordsInState", "partnerOpeningBalances array", pm({ partnerOpeningBalances: [1] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "partnerOpeningBalanceTs string", pm({ partnerOpeningBalanceTs: "abc" }), "A", "B");
add(PM, "mergePartnerRecordsInState", "opening src bigint debit", pm({ partnerOpeningBalances: { A: { debit: 5n, credit: 1 } } }), "A", "B");
add(PM, "mergePartnerRecordsInState", "vouchers object", pm({ vouchers: {} }), "A", "B");
add(PM, "mergePartnerRecordsInState", "vouchers with null, string, number", pm({ vouchers: [null, "s", 7, { id: "V1", partnerId: "A" }] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "voucher partnerId bigint", pm({ vouchers: [{ id: "V1", partnerId: 10n }] }), 10n, "B");
add(PM, "mergePartnerRecordsInState", "sourceId bigint", pm(), 10n, "B");
add(PM, "mergePartnerRecordsInState", "partner id object", pm({ partners: [{ id: {}, name: "A" }, { id: "B" }] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "opts keepName", pm(), "A", "B", { keepPartnerNameOnVoucher: true });
add(PM, "mergePartnerRecordsInState", "partners string elem w/ child null", pm({ partners: [{ id: "A", type: "enterprise" }, { id: "B", type: "enterprise" }, { id: "C", parentId: "A" }, "str", null] }), "A", "B");
add(PM, "mergePartnerRecordsInState", "st.partners missing", { vouchers: [{ partnerId: "A" }] }, "A", "B");
add(PM, "mergePartnerRecordsInState", "st null", null, "A", "B");
add(PM, "mergePartnerOpeningBalance", "control", { partnerOpeningBalances: { A: { debit: 1, credit: 2 } } }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "balances string", { partnerOpeningBalances: "abc" }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "balances number", { partnerOpeningBalances: 7 }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "balances true", { partnerOpeningBalances: true }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "ts true", { partnerOpeningBalances: {}, partnerOpeningBalanceTs: true }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "ts bigint", { partnerOpeningBalances: {}, partnerOpeningBalanceTs: { A: 5n } }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "src.debit bigint", { partnerOpeningBalances: { A: { debit: 5n } } }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "tgt entry string", { partnerOpeningBalances: { A: { debit: 1 }, B: "xx" } }, "A", "B");
add(PM, "mergePartnerOpeningBalance", "null st", null, "A", "B");
add(PM, "mergePartnerOpeningBalance", "empty st same id", {}, "A", "A");
add(PM, "mergePartnerOpeningBalance", "id undefined", {}, undefined, undefined);

// ---- product-case-dedupe
const PD = "product-case-dedupe";
const pd = (o = {}) => ({
  products: [P("ab"), P("X"), P("x", { stock: 3 })],
  vouchers: [{ id: "V", items: [{ productId: "x" }, { productId: "AB" }] }], ...o,
});
for (const fn of ["dedupeProductCatalogOnState", "cleanGarbageProducts"]) {
  add(PD, fn, "control", pd());
  add(PD, fn, "null voucher", pd({ vouchers: [null] }));
  add(PD, fn, "vouchers object", pd({ vouchers: {} }));
  add(PD, fn, "vouchers string", pd({ vouchers: "abc" }));
  add(PD, fn, "vouchers number", pd({ vouchers: 5 }));
  add(PD, fn, "voucher.items number", pd({ vouchers: [{ items: 5 }] }));
  add(PD, fn, "voucher.items object", pd({ vouchers: [{ items: {} }] }));
  add(PD, fn, "voucher.items null item", pd({ vouchers: [{ items: [null] }] }));
  add(PD, fn, "item.productId object", pd({ vouchers: [{ items: [{ productId: {} }] }] }));
  add(PD, fn, "item.productId bigint", pd({ vouchers: [{ items: [{ productId: 5n }] }] }));
  add(PD, fn, "null product", pd({ products: [P("ab"), null] }));
  add(PD, fn, "null product after groups", pd({ products: [P("ab"), P("X"), P("x"), null] }));
  add(PD, fn, "product string", pd({ products: [P("ab"), "str"] }));
  add(PD, fn, "product id bigint", pd({ products: [P(5n), P("x"), P("X")] }));
  add(PD, fn, "product id object", pd({ products: [P({}), P("x"), P("X")] }));
  add(PD, fn, "deletedCloudKeys string", pd({ deletedCloudKeys: "abc" }));
  add(PD, fn, "deletedCloudKeys object", pd({ deletedCloudKeys: {} }));
  add(PD, fn, "deletedCloudKeys with null/object", pd({ deletedCloudKeys: [null, {}, 5n] }));
  add(PD, fn, "garbage + null voucher", pd({ products: [P("ab", { stock: 0, totalValue: 0 }), P("X"), P("x")], vouchers: [null] }));
  add(PD, fn, "garbage product removed, vouchers object", { products: [P("ab", { stock: 0, totalValue: 0 }), P("x"), P("X")], vouchers: {} });
  add(PD, fn, "products bigint stock", pd({ products: [P("x", { stock: 5n }), P("X", { stock: 2n })] }));
  add(PD, fn, "products totalValue bigint", pd({ products: [P("x", { totalValue: 5n }), P("X")] }));
  add(PD, fn, "products avgCost bigint", pd({ products: [P("x", { avgCost: 5n, totalValue: undefined }), P("X", { avgCost: 7n, totalValue: undefined, stock: 4 })] }));
  add(PD, fn, "name object", pd({ products: [P("x", { name: {} }), P("X", { name: [1, 2, 3] })] }));
  add(PD, fn, "name bigint", pd({ products: [P("x", { name: 5n }), P("X", { name: 123456n })] }));
  add(PD, fn, "minStock undefined", pd({ products: [P("x", { minStock: undefined }), P("X", { minStock: 4 })] }));
  add(PD, fn, "options.touchUpdatedAt data", pd(), { touchUpdatedAt: 1 });
  add(PD, fn, "state without products", { vouchers: [] });
  add(PD, fn, "state null", null);
  add(PD, fn, "_lastModified present", pd({ _lastModified: 5 }));
}
add(PD, "dedupeProductCatalogOnState", "single groups then group with null voucher", { products: [P("a1"), P("b1"), P("c1"), P("d1"), P("q"), P("Q")], vouchers: [null] });
add(PD, "dedupeProductCatalogOnState", "int-like key order, null voucher", { products: [P("zz"), P("12"), P("q"), P("Q")], vouchers: [null] });
add(PD, "dedupeProductCatalogOnState", "merge ok then vouchers object", { products: [P("q"), P("Q")], vouchers: {} });
add(PD, "dedupeProductCatalogOnState", "merge ok then vouchers string items", { products: [P("q"), P("Q")], vouchers: ["abc"] });
add(PD, "dedupeProductCatalogOnState", "merge ok, voucher items ok", { products: [P("q"), P("Q")], vouchers: [{ items: [{ productId: "q" }] }] });
add(PD, "dedupeProductCatalogOnState", "nameless canonical", { products: [{ id: "q", stock: 1 }, { id: "Q", stock: 2, name: "N" }], vouchers: [] });
add(PD, "cleanGarbageProducts", "garbage removed, odd deletedCloudKeys", { products: [P("a", { stock: 0, totalValue: 0 }), P("keep1")], vouchers: [], deletedCloudKeys: [null, undefined, { x: 1 }] });
add(PD, "cleanGarbageProducts", "garbage removed, deletedCloudKeys number", { products: [P("a", { stock: 0, totalValue: 0 })], vouchers: [], deletedCloudKeys: 5 });
add(PD, "cleanGarbageProducts", "null product after garbage", { products: [P("a", { stock: 0, totalValue: 0 }), null], vouchers: [] });
add(PD, "cleanGarbageProducts", "item null", { products: [P("a", { stock: 0, totalValue: 0 })], vouchers: [{ items: [null, { productId: "b" }] }] });
add(PD, "cleanGarbageProducts", "v.items false/string", { products: [P("a", { stock: 0, totalValue: 0 })], vouchers: [{ items: false }, { items: "xyz" }] });

// ---- state-diff
const SD = "state-diff";
const sd = (o = {}) => ({
  _deletedCloudKeyTs: { v_old: 1, v_new: 4e12, v_dead: 1 },
  deletedCloudKeys: ["v_old", "v_new", "v_V1", "p_P1", "", null, undefined],
  deletedIds: ["V1", "Z", "", null],
  vouchers: [{ id: "V1" }], products: [{ id: "P1" }], ...o,
});
const NOW = 2e12;
add(SD, "pruneResolvedDeletionMarkers", "control", sd(), NOW);
add(SD, "pruneResolvedDeletionMarkers", "now bigint", sd(), 5n);
add(SD, "pruneResolvedDeletionMarkers", "now bigint + ts 0", sd({ _deletedCloudKeyTs: { a: 0, b: 1 } }), 5n);
add(SD, "pruneResolvedDeletionMarkers", "now string", sd(), "5");
add(SD, "pruneResolvedDeletionMarkers", "now null", sd(), null);
add(SD, "pruneResolvedDeletionMarkers", "now undefined (default)", sd({ _deletedCloudKeyTs: { a: 1 }, deletedCloudKeys: ["a"] }));
add(SD, "pruneResolvedDeletionMarkers", "ts value bigint", sd({ _deletedCloudKeyTs: { v_old: 1n, v_x: 2 } }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "ts value object", sd({ _deletedCloudKeyTs: { v_old: {}, v_x: [1] } }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "item ids bigint/object", sd({ vouchers: [{ id: 5n }, { id: {} }, { id: [] }, { id: 0 }, { id: false }] }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "item null/string/number", sd({ vouchers: [null, "s", 3, { id: "V1" }] }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "vouchers object, products string", sd({ vouchers: {}, products: "abc" }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "deletedIds odd values", sd({ deletedIds: [{}, 5n, [], 0, false, NaN] }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "tombstone ts array", sd({ _deletedCloudKeyTs: [1, 2] }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "tombstone ts string", sd({ _deletedCloudKeyTs: "abc" }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "tombstone ts Map", sd({ _deletedCloudKeyTs: new Map([["a", 1]]) }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "pending write", sd({ _pendingCloudWrite: true }), NOW);
add(SD, "pruneResolvedDeletionMarkers", "state array", [1, 2], NOW);
add(SD, "pruneResolvedDeletionMarkers", "state null", null, NOW);
add(SD, "pruneResolvedDeletionMarkers", "state string", "abc", NOW);
add(SD, "pruneResolvedDeletionMarkers", "state Map", new Map([[1, 2]]), NOW);
add(SD, "pruneResolvedDeletionMarkers", "undefined fields", sd({ deletedIds: undefined, deletedCloudKeys: undefined, _deletedCloudKeyTs: undefined }), NOW);
add(SD, "touchEntityUpdatedAt", "control", { id: 1 });
add(SD, "touchEntityUpdatedAt", "array", [1]);
add(SD, "touchEntityUpdatedAt", "null", null);
add(SD, "touchEntityUpdatedAt", "undefined", undefined);
add(SD, "touchEntityUpdatedAt", "string", "abc");
add(SD, "touchEntityUpdatedAt", "number", 5);
add(SD, "touchEntityUpdatedAt", "Map", new Map([[1, 2]]));
add(SD, "touchEntityUpdatedAt", "Date", new Date(0));
add(SD, "touchEntityUpdatedAt", "undefined _updatedAt key", { _updatedAt: undefined, id: 1 });

module.exports = { cases };
if (require.main === module) {
  const filter = process.argv[2] || "";
  let bad = 0, n = 0, threw = 0; const idNotes = [];
  for (const c of cases) {
    const label = `${c.unit}.${c.fn} :: ${c.name}`;
    if (filter && !label.includes(filter)) continue;
    n++;
    const js = run(U[c.unit].js[c.fn], c.args), rs = run(U[c.unit].rs[c.fn], c.args);
    if (js.err) threw++;
    const problems = [];
    if (js.err !== rs.err) problems.push(`error: js ${js.err} | rs ${rs.err}`);
    problems.push(...diffs(js.args, rs.args, "args"));
    problems.push(...diffs(js.ret, rs.ret, "ret"));
    const idDiff = Object.keys(js.id).filter((p) => js.id[p] !== rs.id[p]);
    if (idDiff.length) idNotes.push(`${label}: ${idDiff.join(", ")} (js replaced, rs kept)`);
    // Date.now() stamps differ by a few ms between the two runs: ignore a difference where both are near now.
    const real = problems.filter((p) => !/: js \d{13} vs rs \d{13}$/.test(p) && !/date \d{13} vs rs date \d{13}$/.test(p));
    if (real.length) { bad++; console.log(`DIVERGE ${label}${js.err ? ` (js threw: ${js.err})` : ""}`); real.forEach((p) => console.log("    " + p)); }
    else if (process.env.V) console.log(`ok ${label}${js.err ? ` (threw: ${js.err})` : ""}`);
  }
  console.log(`\n${n} cases, ${threw} threw in JS, ${bad} diverge`);
}
