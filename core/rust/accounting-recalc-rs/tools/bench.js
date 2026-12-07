// Wall-clock for `recalculateAccountingState`: the JS original against the Rust port through the
// napi bridge. Run `node tools/bench.js [vouchers] [products]` from the crate folder.
//
// The state is made up and generated here; no customer data is in it.
"use strict";
const { join } = require("node:path");
const CORE = join(__dirname, "..", "..", "..");
const js = require(join(CORE, "accounting-recalc.js"));
const rs = require(join(__dirname, "..", "index.cjs"));

const voucherCount = Number(process.argv[2] || 2000);
const productCount = Number(process.argv[3] || 200);

function build() {
  const products = [];
  for (let i = 0; i < productCount; i++) {
    products.push({ id: `SP${i}`, name: `Mặt hàng ${i}`, initialStock: 100, initialCost: 1000 + i });
  }
  const partners = [];
  for (let i = 0; i < 50; i++) {
    partners.push({ id: `KH${i}`, name: `Khách ${i}`, type: i % 3 === 0 ? "supplier" : "customer" });
  }
  const types = ["purchase", "sales", "sales_return", "purchase_return", "receipt", "payment", "inventory_adjust", "general_journal"];
  const vouchers = [];
  for (let i = 0; i < voucherCount; i++) {
    const type = types[i % types.length];
    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String((i % 12) + 1).padStart(2, "0");
    const base = { id: `V${i}`, type, date: `2026-${month}-${day}`, partnerId: `KH${i % 50}`, taxRate: i % 2 ? 10 : 8 };
    if (type === "receipt" || type === "payment") {
      vouchers.push({ ...base, paymentMethod: "111", amount: 1000 + i, description: `Phiếu ${i}` });
    } else if (type === "general_journal") {
      vouchers.push({ ...base, entries: [{ debit: "642", credit: "331", amount: 100 + i, desc: `Bút toán ${i}` }] });
    } else {
      const items = [];
      for (let k = 0; k < 3; k++) {
        const qty = 1 + ((i + k) % 5);
        const price = 1000 + ((i * 7 + k) % 500);
        items.push({ productId: `SP${(i * 3 + k) % productCount}`, qty, price, amount: qty * price });
      }
      vouchers.push({ ...base, paymentMethod: type === "purchase" ? "331" : "131", items });
    }
  }
  return {
    accountingStandard: "TT99",
    companyName: "Công ty TNHH Dữ Liệu Thử",
    products,
    partners,
    partnerOpeningBalances: {},
    initialBalances: { 111: { type: "debit", balance: 1e9 }, 131: { type: "debit", balance: 1e6 } },
    payrolls: [],
    vouchers,
  };
}

const seed = build();
const bytes = Buffer.byteLength(JSON.stringify(seed));
const time = (label, run) => {
  run(structuredClone(seed)); // warm up
  const runs = 5;
  const taken = [];
  for (let i = 0; i < runs; i++) {
    const copy = structuredClone(seed);
    const t0 = process.hrtime.bigint();
    run(copy);
    taken.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  taken.sort((a, b) => a - b);
  console.log(`${label}: median ${taken[2].toFixed(1)} ms  (min ${taken[0].toFixed(1)}, max ${taken[4].toFixed(1)})`);
  return taken[2];
};

console.log(`${voucherCount} vouchers, ${productCount} products, ${(bytes / 1024).toFixed(0)} KiB of JSON`);
const a = time("JS  ", (st) => js.recalculateAccountingState(st));
const b = time("Rust", (st) => rs.recalculateAccountingState(st));
console.log(`Rust / JS = ${(b / a).toFixed(2)}x`);
