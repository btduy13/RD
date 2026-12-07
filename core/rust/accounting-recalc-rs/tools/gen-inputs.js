// Builds `inputs.jsonl` for accounting-recalc-rs: the two shared input files, then the extra
// cases this port needs to reach the branches they miss. Run with
// `node tools/gen-inputs.js` from the crate folder; it writes `inputs.jsonl`.
//
// Every string here is made up. No customer, tax or phone number of anyone's is in it.
"use strict";
const { readFileSync, writeFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");

const CRATE = join(__dirname, "..");
const SHARED = join(CRATE, "..", "inputs");
const UNDEF = { $undefined: true };
const NAN = { $num: "NaN" };

const lines = [];
for (const name of ["accounting-recalc.js.tests.jsonl", "accounting-recalc.js.cases.jsonl"]) {
  const path = join(SHARED, name);
  if (!existsSync(path)) continue;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim()) lines.push(line.trim());
  }
}
const add = (fn, ...args) => lines.push(JSON.stringify({ fn, args }));

// ---- salesReturnAccount -------------------------------------------------------------------
for (const std of ["TT99", "TT133", "TT200", " tt133 ", "", null, UNDEF, 0, 133, ["TT133"]]) {
  add("salesReturnAccount", std);
}

// ---- isWalkInSupplier ---------------------------------------------------------------------
for (const v of [
  { partnerId: "DT_VANGLAI" },
  { partnerId: "  DT_VANGLAI  " },
  { partnerId: "DT_VANGLAI2" },
  { partnerId: null, partnerName: "Khách VÃNG LAI mua một lần" },
  { partnerId: UNDEF, partnerName: "Nhà cung cấp vãng lai" },
  { partnerId: "NCC9", partnerName: "Vãng Lai" },
  { partnerId: "NCC9", partnerName: "vang lai" },
  { partnerId: "NCC9", partnerName: "VÃNG  LAI" },
  { partnerId: "NCC9", partnerName: 0 },
  { partnerId: "NCC9", partnerName: 12345 },
  { partnerId: 7 },
  {},
]) {
  add("isWalkInSupplier", v);
}
add("isWalkInSupplier", null);

// ---- cashPurchaseDayKey -------------------------------------------------------------------
for (const v of [
  { partnerId: "NCC1", date: "2026-02-01", id: "PN1" },
  { partnerId: "  ", date: "2026-02-01", id: "PN2" },
  { partnerId: "DT_VANGLAI", date: "2026-02-01", id: "PN3" },
  { partnerName: "Khách vãng lai", date: "2026-02-01", id: 44 },
  { partnerId: null, id: UNDEF },
  // No `Date` here on purpose. `record` runs node with TZ=UTC, so `${v.date}` would be recorded
  // as "GMT+0000", while the app runs in Asia/Saigon and the port formats +0700
  // (`core/rust/RULES.md` rule 11, as accounting-engine-rs does). Voucher dates are ISO strings
  // in the app, so no real input takes that path.
]) {
  add("cashPurchaseDayKey", v);
}

// ---- isCashOverVatThreshold ---------------------------------------------------------------
for (const date of ["2024-01-01", "2025-06-30", "2025-07-01", "2026-03-15", "", UNDEF]) {
  for (const amount of [0, 4999999, 5000000, 19999999, 20000000, "6000000", NAN, UNDEF]) {
    add("isCashOverVatThreshold", { paymentMethod: "111", date }, amount);
  }
}
add("isCashOverVatThreshold", { paymentMethod: "112", date: "2026-03-15" }, 90000000);
add("isCashOverVatThreshold", { paymentMethod: " 111 ", date: "2026-03-15" }, 90000000);
add("isCashOverVatThreshold", { paymentMethod: 111, date: "2026-03-15" }, 90000000);
add("isCashOverVatThreshold", { paymentMethod: null, date: "2026-03-15" }, 90000000);
add("isCashOverVatThreshold", {}, 1);

// ---- negativeStockEntry -------------------------------------------------------------------
for (const adjust of [5, -5, 0, 0.5, "7", "-7", NAN, UNDEF, null, true, [3]]) {
  add("negativeStockEntry", adjust);
}

// ---- inventoryAdjustEntry -----------------------------------------------------------------
for (const v of [
  {},
  { adjustCause: "unknown" },
  { adjustCause: "shrinkage" },
  { adjustCause: "", description: "Kiểm kê tháng 3" },
  { description: "Kiểm kê tháng 3", adjustCause: "unknown" },
]) {
  for (const dirIn of [true, false, 1, 0, "", "x", UNDEF, null]) {
    add("inventoryAdjustEntry", v, dirIn, 123456);
  }
}
add("inventoryAdjustEntry", { description: 0 }, true, "999");

// ---- mapCashDepositEntries ----------------------------------------------------------------
const depositEntry = (debit, credit) => ({ debit, credit, amount: 1000, desc: "Ký quỹ" });
for (const std of ["TT99", "TT133"]) {
  for (const type of ["receipt", "payment", "sales", UNDEF]) {
    add("mapCashDepositEntries", {
      type,
      entries: [
        depositEntry("111", "3386"),
        depositEntry("111", "344"),
        depositEntry("1386", "112"),
        depositEntry("244", "112"),
        depositEntry("  344  ", "  3386  "),
        depositEntry(null, undefinedSafe()),
        depositEntry(131, 344),
      ],
    }, std);
  }
}
add("mapCashDepositEntries", { type: "receipt", entries: [] }, "TT99");
add("mapCashDepositEntries", { type: "receipt", entries: [null, 0, "x"] }, "TT99");
add("mapCashDepositEntries", { type: "receipt", entries: 5 }, "TT99");
add("mapCashDepositEntries", { type: "receipt" }, "TT133");
add("mapCashDepositEntries", null, "TT99");
add("mapCashDepositEntries", 0, "TT99");
function undefinedSafe() {
  return UNDEF;
}

// ---- states ---------------------------------------------------------------------------------
const partners = () => [
  { id: "KH1", name: "Khách Một", type: "customer" },
  { id: "KH2", name: "Khách Hai", type: "customer" },
  { id: "NCC1", name: "Nhà Cung Cấp Một", type: "supplier" },
  { id: "NCC2", name: "Nhà Cung Cấp Hai", type: "both" },
  { id: "DT_VANGLAI", name: "Khách vãng lai", type: "customer" },
  { id: "NV1", name: "Nhân Viên Một" },
];
const products = () => [
  { id: "SP1", name: "Mặt hàng một", initialStock: 10, initialCost: 1000 },
  { id: "SP2", name: "Mặt hàng hai", actualStock: 7, avgCost: 500 },
  { id: "SP3", name: "Mặt hàng ba", stock: 4.3333, avgCost: 300, excelRow: Array(21).fill("").concat([]) },
  { id: "SP4", name: "Mặt hàng bốn", initialStock: 0, initialCost: 0 },
  { id: 5, name: "Mặt hàng năm", initialStock: 2, initialCost: 250 },
];
const withExcel = () => {
  const list = products();
  const row = Array(21).fill("");
  row[20] = "1.234,56";
  list[2].excelRow = row;
  return list;
};
const openings = () => ({
  KH1: { debit: 500000, credit: 0 },
  KH2: { debit: 0, credit: 250000 },
  NCC1: { debit: 0, credit: 800000 },
  NCC2: { debit: 100000, credit: 0 },
});
const balances = () => ({
  111: { type: "debit", balance: 50000000 },
  131: { type: "debit", balance: 600000 },
  331: { type: "credit", balance: 800000 },
  244: { type: "debit", balance: 90000 },
  344: { type: "credit", balance: 70000 },
  4211: { type: "credit", balance: 1000000 },
});

const line = (productId, qty, price, extra) => ({
  productId,
  qty,
  price,
  amount: qty * price,
  ...(extra || {}),
});

// Every voucher type, both standards, before and after the 2026 switch.
function vouchers(year) {
  const d = (day) => `${year}-${day}`;
  return [
    {
      id: "PN1", type: "purchase", date: d("03-01"), partnerId: "NCC1", invoiceNo: "A001",
      paymentMethod: "331", taxRate: 10, isImported: true,
      items: [line("SP1", 5, 1200), line("SP2", 3, 600, { vatRate: 8 })],
    },
    {
      id: "PN2", type: "purchase", date: d("03-01"), partnerId: "NCC1", invoiceNo: "A002",
      paymentMethod: "111", taxRate: 10,
      items: [line("SP1", 2, 2000000)],
    },
    {
      id: "PN3", type: "purchase", date: d("03-02"), partnerName: "Khách vãng lai",
      paymentMethod: "111", taxRate: 10, invoiceNo: "A003",
      items: [line("SP2", 1, 9000000)],
    },
    {
      id: "PN4", type: "purchase", date: d("03-03"), partnerId: "NCC2", taxRate: 0,
      items: [line("SP3", 4, 300)],
    },
    {
      id: "HD1", type: "sales", date: d("03-04"), partnerId: "KH1", paymentMethod: "131",
      taxRate: 10, isImported: true,
      items: [line("SP1", 4, 2500), line("SP4", 1, 100)],
    },
    {
      id: "HD2", type: "sales", date: d("03-05"), partnerId: "KH2", taxRate: 8,
      items: [line("SP2", 9, 900)],
    },
    {
      id: "HD3", type: "sales", date: d("03-06"), partnerId: "KH1", paymentMethod: "111",
      taxRate: 0, items: [line("SP9", 1, 50)],
    },
    {
      id: "TL1", type: "sales_return", date: d("03-07"), partnerId: "KH1", taxRate: 10,
      paymentMethod: "131", items: [line("SP1", 1, 2500)],
    },
    {
      id: "TL2", type: "sales_return", date: d("03-08"), partnerId: "KH2", taxRate: 0,
      paymentMethod: "111", items: [line("SP2", 2, 900)],
    },
    {
      id: "TM1", type: "purchase_return", date: d("03-09"), partnerId: "NCC1", taxRate: 10,
      originalInvoiceNo: "A002", items: [line("SP1", 1, 2000000)],
    },
    {
      id: "TM2", type: "purchase_return", date: d("03-10"), partnerId: "NCC1", taxRate: 10,
      originalInvoiceNo: "NOPE", items: [line("SP1", 1, 500)],
    },
    {
      id: "TM3", type: "purchase_return", date: d("03-11"), partnerId: "NCC2", taxRate: 10,
      paymentMethod: "111", items: [line("SP8", 1, 8000000)],
    },
    { id: "PT1", type: "receipt", date: d("03-12"), partnerId: "KH1", paymentMethod: "111", amount: 3000, description: "Thu tiền hàng" },
    {
      id: "PT2", type: "receipt", date: d("03-13"), partnerId: "KH2", amount: 1000,
      description: "Nhận ký quỹ", entries: [{ debit: "111", credit: "3386", amount: 1000, desc: "Nhận ký quỹ" }],
    },
    { id: "PC1", type: "payment", date: d("03-14"), partnerId: "NCC1", paymentMethod: "112", amount: 2000, description: "Trả nhà cung cấp" },
    {
      id: "PC2", type: "payment", date: d("03-15"), partnerId: "KH1", amount: 500,
      description: "Chi lại cho khách", entries: [{ debit: "331", credit: "111", amount: 500, desc: "Chi lại" }],
    },
    {
      id: "PC3", type: "payment", date: d("03-15"), partnerId: "NCC2", amount: 400,
      description: "Chi ký quỹ", entries: [{ debit: "244", credit: "111", amount: 400, desc: "Chi ký quỹ" }],
    },
    { id: "KQ1", type: "escrow_pay", date: d("03-16"), paymentMethod: "111", amount: 10000, description: "Ký quỹ mang đi" },
    { id: "KQ2", type: "escrow_receive", date: d("03-16"), paymentMethod: "112", amount: 11000, description: "Nhận ký quỹ" },
    { id: "KQ3", type: "escrow_refund_pay", date: d("03-17"), paymentMethod: "111", amount: 10000, description: "Thu hồi ký quỹ" },
    { id: "KQ4", type: "escrow_refund_receive", date: d("03-17"), paymentMethod: "112", amount: 11000, description: "Hoàn ký quỹ" },
    {
      id: "DC1", type: "inventory_adjust", date: d("03-18"), adjustCause: "unknown",
      items: [line("SP1", 1, 0, { adjustDir: "out" })],
    },
    {
      id: "DC2", type: "inventory_adjust", date: d("03-19"),
      items: [line("SP2", 2, 0, { adjustDir: "in" })],
    },
    {
      id: "DC3", type: "inventory_adjust", date: d("03-20"), description: "Kiểm kê quý",
      entries: [{ debit: "156", credit: "711", amount: 1, desc: "Cũ" }],
      items: [line("SP3", 1, 0, { adjustDir: "in" })],
    },
    {
      id: "DC4", type: "inventory_adjust", date: d("03-21"),
      entries: [
        { debit: "156", credit: "711", amount: 1, desc: "Cũ 1" },
        { debit: "156", credit: "3381", amount: 2, desc: "Cũ 2" },
      ],
      items: [line("SP3", 1, 0, { adjustDir: "in" })],
    },
    { id: "DC5", type: "inventory_adjust", date: d("03-22"), items: [] },
    {
      id: "TH1", type: "general_journal", date: d("03-23"),
      entries: [
        { debit: "642", credit: "331", amount: 100, desc: "Chi phí" },
        { debit: "9999", credit: "", amount: 50, desc: "Sai tài khoản" },
        { debit: "131", credit: "4212", amount: 10, desc: "Hợp lệ" },
        { credit: "632", amount: 5, desc: "Thiếu vế nợ" },
      ],
    },
    {
      id: "TH2", type: "general_journal", date: d("03-24"), citProvision: true,
      entries: [
        { debit: "821", credit: "3334", amount: 300, desc: "Tạm tính TNDN" },
        { debit: "82111", credit: "3334", amount: 200, desc: "Tạm tính TNDN" },
      ],
    },
    { id: "TH3", type: "general_journal", date: d("03-25"), entries: 7 },
    { id: "BL1", type: "payroll", date: d("03-26"), payrollId: "BL-A" },
    { id: "BL2", type: "payroll", date: d("03-27"), payrollId: "KHONG-CO" },
    { id: "BL3", type: "payroll", date: d("03-28") },
    { id: "DH1", type: "purchase_order", date: d("03-29"), items: [line("SP1", 3, 100)] },
    { id: "BG1", type: "sales_quotation", date: d("03-29"), taxRate: 10, items: [line("SP1", 3, 100)] },
    { id: "DH2", type: "purchase_order", date: d("03-29") },
    { id: "KC1", type: "period_close", date: `${year}-12-31`, periodFrom: `${year}-01-01`, periodTo: `${year}-12-31` },
    { id: "ZZ1", type: "unknown_kind", date: d("03-30"), amount: 5 },
  ];
}

const payrolls = () => [
  {
    id: "BL-A",
    month: "2026-03",
    lines: [
      { employeeId: "NV1", dept: "sales", gross: 20000000, pit: 500000, ins: { employer: { bhxh: 3400000, bhyt: 600000, bhtn: 200000, kpcd: 400000 }, employee: { bhxh: 1600000, bhyt: 300000, bhtn: 200000 } } },
      { employeeId: "NV2", dept: "admin", gross: 15000000, pit: 0, ins: { employer: { bhxh: 2550000, bhyt: 450000, bhtn: 150000, kpcd: 300000 } } },
      { employeeId: "NV3", gross: 0, pit: 0 },
    ],
  },
];

function state(std, year, extra) {
  return {
    accountingStandard: std,
    companyName: "Công ty TNHH Dữ Liệu Thử",
    products: withExcel(),
    partners: partners(),
    partnerOpeningBalances: openings(),
    initialBalances: balances(),
    payrolls: payrolls(),
    vouchers: vouchers(year),
    ...(extra || {}),
  };
}

for (const std of ["TT99", "TT133", "TT200", ""]) {
  for (const year of ["2025", "2026"]) {
    add("recalculateAccountingState", state(std, year));
  }
}

// debtAdjustment, a voucher with no entries, and a product the catalogue does not hold.
{
  const st = state("TT99", "2026");
  st.vouchers[4].debtAdjustment = 1500;
  st.vouchers[7].debtAdjustment = -200;
  st.vouchers.push({ id: "HD9", type: "sales", date: "2026-04-01", partnerId: "KH1", entries: [] });
  st.vouchers.push({ id: "HD8", type: "sales", date: "2026-04-01", partnerId: "KH1", items: [], taxRate: 0 });
  st.vouchers.push({ id: "PT9", type: "receipt", date: "2026-04-02", partnerName: "Khách Một", paymentMethod: "111", amount: 400000, description: "Trả trước" });
  st.vouchers.push({ id: "PC9", type: "payment", date: "2026-04-03", partnerId: "KH1", amount: 100000, description: "Hoàn tiền khách", entries: [{ debit: "131", credit: "111", amount: 100000, desc: "Hoàn" }] });
  add("recalculateAccountingState", st);
}

// Negative stock, then a purchase that fills it: the reset posts a cost adjustment.
{
  const st = state("TT99", "2026");
  st.vouchers = [
    { id: "X1", type: "sales", date: "2026-05-01", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP4", 6, 900)] },
    { id: "X2", type: "purchase", date: "2026-05-02", partnerId: "NCC1", paymentMethod: "331", taxRate: 10, items: [line("SP4", 10, 700)] },
    { id: "X3", type: "sales", date: "2026-05-03", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP4", 14, 900)] },
    { id: "X4", type: "inventory_adjust", date: "2026-05-04", items: [line("SP4", 3, 0, { adjustDir: "in" })] },
  ];
  add("recalculateAccountingState", st);
}

// Opening balances only, no vouchers; and a state with neither partners nor payrolls.
add("recalculateAccountingState", { accountingStandard: "TT99", products: products(), vouchers: [], partners: partners(), partnerOpeningBalances: openings(), initialBalances: balances() });
add("recalculateAccountingState", { accountingStandard: "TT133", products: [], vouchers: [] });
add("recalculateAccountingState", { products: [], vouchers: [], partners: null, partnerOpeningBalances: null, initialBalances: null });

// Dirty shapes: string amounts, missing fields, odd ids.
add("recalculateAccountingState", {
  accountingStandard: "TT99",
  products: [
    { id: "SP1", initialStock: "5", initialCost: "10" },
    { id: " sp2 ", actualStock: "8" },
    { id: null },
    { id: "SP3", stock: 1.00049, avgCost: 3 },
  ],
  vouchers: [
    { id: "V1", type: "purchase", date: "2026-06-01", partnerId: "NCC1", items: [{ productId: "SP1", qty: "2", price: 10, amount: "20" }], taxRate: "10" },
    { id: "V2", type: "sales", date: "2026-06-02", partnerId: "KH1", items: [{ productId: "sp2", qty: 1, amount: null }], taxRate: 10 },
    { id: "V3", type: "sales", date: "2026-06-02", partnerId: "KH1", items: [0, null] },
    { id: "V4", type: "purchase", date: "2026-06-03", items: [] },
  ],
  partners: partners(),
  partnerOpeningBalances: {},
  initialBalances: {},
});

// isImported back-fill, and the opening-stock plug (no initialStock, no initialCost).
add("recalculateAccountingState", {
  accountingStandard: "TT99",
  products: [{ id: "SP1", actualStock: 12 }, { id: "SP2" }],
  vouchers: [
    { id: "V1", type: "purchase", date: "2026-07-01", partnerId: "NCC1", taxRate: 10, items: [line("SP1", 4, 100)] },
    { id: "V2", type: "sales", date: "2026-07-02", partnerId: "KH1", taxRate: 10, items: [line("SP1", 1, 300)] },
    { id: "V3", type: "sales_return", date: "2026-07-03", partnerId: "KH1", taxRate: 10, items: [line("SP1", 1, 300)] },
    { id: "V4", type: "purchase_return", date: "2026-07-04", partnerId: "NCC1", taxRate: 10, items: [line("SP1", 1, 100)] },
  ],
  partners: partners(),
  partnerOpeningBalances: openings(),
  initialBalances: balances(),
});

// A null inside `entries` throws in BƯỚC C2, where the sums have no guard for it.
add("recalculateAccountingState", {
  accountingStandard: "TT99",
  products: [],
  vouchers: [{ id: "V1", type: "general_journal", date: "2026-08-01", entries: [null] }],
  partners: partners(),
  partnerOpeningBalances: {},
  initialBalances: {},
});

// Throws: no products, no vouchers, nothing at all.
add("recalculateAccountingState", { products: 5 });
add("recalculateAccountingState", { products: [] });
add("recalculateAccountingState", { products: [], vouchers: 9 });
add("recalculateAccountingState", {});
add("recalculateAccountingState", null);
add("recalculateAccountingState", 7);
add("recalculateAccountingState", { products: [null], vouchers: [] });
add("recalculateAccountingState", { products: [], vouchers: [null] });

// A throw part way through leaves behind everything the original wrote before it, so these states
// pin what `st` holds once the error is raised, not only the error itself. Each one has a sound
// voucher first, so there is a change to lose, and a broken one after it.
{
  const sound = () => ({
    id: "HDX1", type: "sales", date: "2026-03-01", partnerId: "KH1", paymentMethod: "131",
    taxRate: 10, items: [line("SP1", 1, 1000)],
  });
  const around = (broken, extra) => ({
    accountingStandard: "TT99",
    products: products(),
    partners: partners(),
    partnerOpeningBalances: {},
    initialBalances: balances(),
    payrolls: [],
    vouchers: [sound(), broken],
    ...(extra || {}),
  });
  // BƯỚC C2: `remainingDebt` is on the sound sale before `forEach` fails on the broken one.
  add("recalculateAccountingState", around({ id: "HDX2", type: "loại lạ", date: "2026-03-02", entries: { length: 2 } }));
  add("recalculateAccountingState", around({ id: "HDX3", type: "loại lạ", date: "2026-03-02", partnerId: "KH1", entries: { length: 1 } }));
  // `isManual` keeps BƯỚC A off the voucher, so the throw lands inside BƯỚC C, after a field was set.
  add("recalculateAccountingState", around({ id: "HDX4", type: "purchase_order", date: "2026-03-02", isManual: true, items: { length: 1 } }));
  add("recalculateAccountingState", around({ id: "HDX5", type: "sales_quotation", date: "2026-03-02", isManual: true, taxRate: 10, items: { length: 1 } }));
  add("recalculateAccountingState", around({ id: "HDX6", type: "purchase", date: "2026-03-02", isManual: true, partnerId: "NCC1", paymentMethod: "   ", taxRate: 10, items: { length: 1 } }));
  add("recalculateAccountingState", around({ id: "HDX7", type: "sales", date: "2026-03-02", isManual: true, partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: { length: 1 } }));
  // The debtAdjustment pass runs after C2 has written, and a null voucher stops it.
  add("recalculateAccountingState", around({ id: "HDX8", type: "loại lạ", date: "2026-03-02", entries: [] }, { vouchers: [sound(), { id: "HDX8", type: "sales", date: "2026-03-02", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP1", 1, 500)], debtAdjustment: 250 }, null] }));
  // A product that is not an object, after one the migration already filled in.
  add("recalculateAccountingState", around({ id: "HDX9", type: "sales", date: "2026-03-02", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP1", 1, 700)] }, { products: [{ id: "SP1", initialStock: 10, initialCost: 1000 }, null] }));
  // A partner that is not an object, reached in the opening pass of BƯỚC C2.
  add("recalculateAccountingState", around({ id: "HDXA", type: "sales", date: "2026-03-02", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP1", 1, 800)] }, { partners: [{ id: "KH1", type: "customer" }, null] }));
}

// The posting order compares `String(v.date)` and `String(v.id)`, so values that order one way as
// text and another as numbers pin which one the sort uses. 5 against 10 is the plain case.
{
  const odd = (vouchers) => ({
    accountingStandard: "TT99",
    products: [{ id: "SP1", initialStock: 50, initialCost: 100 }],
    partners: partners(),
    partnerOpeningBalances: {}, initialBalances: {}, payrolls: [], vouchers,
  });
  const one = (id, date, type) => ({
    id, date, type, partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [line("SP1", 1, 100)],
  });
  add("recalculateAccountingState", odd([one(5, "2026-01-01", "sales"), one(10, "2026-01-01", "sales"), one(9, "2026-01-01", "sales")]));
  add("recalculateAccountingState", odd([one("A", 5, "sales"), one("B", 10, "sales"), one("C", 9, "sales")]));
  add("recalculateAccountingState", odd([one("10", "2026-01-01", "sales"), one(5, "2026-01-01", "sales"), one(true, "2026-01-01", "sales"), one(null, "2026-01-01", "sales"), one(UNDEF, "2026-01-01", "sales")]));
  add("recalculateAccountingState", odd([one("A", 0, "sales"), one("B", "", "sales"), one("C", null, "sales"), one("D", UNDEF, "sales"), one("E", false, "sales")]));
  add("recalculateAccountingState", odd([one([2], "2026-01-01", "sales"), one([10], "2026-01-01", "sales"), one({}, "2026-01-01", "sales")]));
  add("recalculateAccountingState", odd([one(NAN, "2026-01-01", "sales"), one(0, "2026-01-01", "sales"), one("0", "2026-01-01", "sales")]));
  // Same date and id: the type rank alone decides, across every rank the comparator knows.
  add("recalculateAccountingState", odd([one("X", "2026-01-01", "payment"), one("X", "2026-01-01", "sales"), one("X", "2026-01-01", "purchase"), one("X", "2026-01-01", "receipt"), one("X", "2026-01-01", "loại lạ")]));
}

// A broken line after a sound one: the original has already written `cogsUnit` and `cogsAmount`
// onto the sound line when it throws on the broken one, so these pin the lines too, not only the
// voucher. `isManual` keeps BƯỚC A off, so the throw lands in BƯỚC C.
{
  const one = (type) => ({
    accountingStandard: "TT99",
    products: [{ id: "SP1", initialStock: 50, initialCost: 100 }, { id: "SP2", initialStock: 50, initialCost: 200 }],
    partners: partners(),
    partnerOpeningBalances: {}, initialBalances: {}, payrolls: [],
    vouchers: [{
      id: "HDL1", type, date: "2026-03-01", isManual: true,
      partnerId: type === "purchase" || type === "purchase_return" ? "NCC1" : "KH1",
      paymentMethod: type === "purchase" ? "331" : "131",
      taxRate: 10, items: [line("SP1", 2, 150), null],
    }],
  });
  for (const type of ["sales", "sales_return", "purchase", "purchase_return", "inventory_adjust", "purchase_order", "sales_quotation"]) {
    add("recalculateAccountingState", one(type));
  }
}

// `mapCashDepositEntries` writes `v.entries` as well, so a broken entry pins what it leaves there.
for (const std of ["TT99", "TT133", "TT200", ""]) {
  for (const broken of [null, 5, { debit: "244", credit: "111", amount: {} }]) {
    add("mapCashDepositEntries", { id: "PKQ", type: "payment", date: "2026-05-05", entries: [depositEntry("244", "111"), broken] }, std);
  }
}

// ---- computeAccountBalance ------------------------------------------------------------------
{
  const st = state("TT99", "2026");
  const st133 = state("TT133", "2026");
  for (const code of ["111", "131", "331", "156", "511", "632", "1331", "244", "1386", "344", "3386", "4211", "9999", "", 111]) {
    add("computeAccountBalance", st, code);
    add("computeAccountBalance", st133, code, "2026-12-31");
  }
  add("computeAccountBalance", st, "111", "");
  add("computeAccountBalance", st, "111", "2026-03-10");
  add("computeAccountBalance", st, "111", UNDEF);
  add("computeAccountBalance", { initialBalances: { 131: { type: "credit", balance: 10 } } }, "131");
  add("computeAccountBalance", { initialBalances: null, vouchers: null }, "131");
  add("computeAccountBalance", null, "131");
}

writeFileSync(join(CRATE, "inputs.jsonl"), lines.join("\n") + "\n");
console.log(`${lines.length} input lines`);
