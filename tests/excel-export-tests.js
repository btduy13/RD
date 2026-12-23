// File Excel xuất ra phải có đúng các chứng từ mà bảng trên màn hình đang liệt kê, với cùng bộ lọc.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const repoRoot = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(repoRoot, file), "utf8");

function loadVoucherModules() {
  const elements = {};
  const element = id => elements[id] || (elements[id] = {
    id, value: "", innerText: "", innerHTML: "", style: {}, dataset: {}, checked: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }
  });
  const toasts = [];
  const files = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, Buffer,
    state: { partners: [], vouchers: [], products: [], companyName: "Công ty Thử" },
    document: { getElementById: element, createElement: () => element(`new-${Math.random()}`), addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } },
    showToast: (message, type) => toasts.push({ message, type }),
    renderPagination() {}, renderEmptyState() {}, updateBatchSalesUI() {},
    renderTableIncremental(tbody, rows) { tbody.listed = rows.map(row => row.id); },
    escapeHtmlText: value => String(value == null ? "" : value)
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const run = file => vm.runInContext(read(file), sandbox, { filename: file });
  run("xlsx.full.min.js");
  run("js/core/utils-core.js");
  run("js/core/chart-of-accounts.js");
  run("js/core/accounting-engine.js");
  const excel = read("js/excel-integration.js");
  ["dateToExcelSerial", "dateStrToSerial"].forEach(name => vm.runInContext(excel.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`))[0], sandbox));
  vm.runInContext(`
    function getPartnerNameForVoucher(v) { return partnerNameForVoucher(state, v); }
    function getPartnerForVoucher(v, options) { return v ? findPartnerForVoucher(state, v, options || {}) : null; }
  `, sandbox);
  run("js/modules/purchase.js");
  run("js/modules/sales.js");
  sandbox.XLSX.writeFile = workbook => files.push(workbook);
  return { ctx: sandbox, element, toasts, files };
}

const EXPORTS = [
  { name: "sales detailed", type: "sales", search: "search-sales", column: "filter-sales-id", change: "onSalesFilterChange", render: "renderSalesTable", body: "sales-table-body", run: ctx => ctx.exportSalesToExcel(true) },
  { name: "sales summary", type: "sales", search: "search-sales", column: "filter-sales-id", change: "onSalesFilterChange", render: "renderSalesTable", body: "sales-table-body", run: ctx => ctx.exportSalesToExcel(false) },
  { name: "sales returns", type: "sales_return", search: "search-sales-return", column: "filter-sales-return-id", change: "onSalesReturnFilterChange", render: "renderSalesReturnTable", body: "sales-return-table-body", run: ctx => ctx.exportSalesReturnsToExcel() },
  { name: "quotations", type: "sales_quotation", search: "search-quotation", column: "filter-quotation-id", change: "onQuotationFilterChange", render: "renderQuotationTable", body: "quotation-table-body", run: ctx => ctx.exportQuotationsToExcel() },
  { name: "purchases detailed", type: "purchase", search: "search-purchase", column: "filter-purchase-id", change: "onPurchaseFilterChange", render: "renderPurchaseTable", body: "purchase-table-body", run: ctx => ctx.exportPurchasesToExcel(true) },
  { name: "purchases summary", type: "purchase", search: "search-purchase", column: "filter-purchase-id", change: "onPurchaseFilterChange", render: "renderPurchaseTable", body: "purchase-table-body", run: ctx => ctx.exportPurchasesToExcel(false) },
  { name: "purchase orders", type: "purchase_order", search: "search-purchase-order", column: "filter-purchase-order-id", change: "onPurchaseOrderFilterChange", render: "renderPurchaseOrderTable", body: "purchase-order-table-body", run: ctx => ctx.exportPurchaseOrdersToExcel() },
  { name: "purchase returns", type: "purchase_return", search: "search-purchase-return", column: "filter-purchase-return-id", change: "onPurchaseReturnFilterChange", render: "renderPurchaseReturnTable", body: "purchase-return-table-body", run: ctx => ctx.exportPurchaseReturnsToExcel() }
];

const PARTNERS = [
  { id: "CTYA", name: "Công ty An Bình", type: "enterprise" },
  { id: "DA1", name: "Dự án Sông Hồng", type: "project", parentId: "CTYA" },
  { id: "DA2", name: "Dự án Cầu Giấy", type: "project", parentId: "CTYA" },
  { id: "KHB", name: "Khách B mới", type: "retail" }
];
const line = (extra = {}) => ({ productId: "sp1", qty: 2, price: 500000, discount: 5, ...extra });
const voucher = (type, id, partnerId, partnerName, totalAmount, items = [line()]) => ({
  id, type, partnerId, partnerName, totalAmount, taxAmount: 0, date: "2026-03-15", description: "Hàng", paymentMethod: "131", items, entries: []
});

function rowsOf(ctx, workbook) {
  return ctx.XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: "" });
}

function listedIds(element, body, ids) {
  const tbody = element(body);
  if (tbody.listed) return [...tbody.listed].sort();
  return ids.filter(id => tbody.innerHTML.includes(`"${id}"`)).sort();
}

function testEveryExportListsTheRowsOnScreen() {
  const ids = ["CT-01", "CT-02", "CT-03", "CT-04"];
  const cases = [
    { label: "no filter", query: "", expected: ids },
    { label: "parent company name finds its projects", query: "an binh", expected: ["CT-01", "CT-02", "CT-03"] },
    { label: "current catalogue name", query: "khach b moi", expected: ["CT-04"] },
    { label: "amount", query: ">1m", expected: ["CT-04"] },
    { label: "either code", query: "CT-01, CT-02", expected: ["CT-01", "CT-02"] },
    { label: "column filter", column: "CT-03", expected: ["CT-03"] }
  ];
  EXPORTS.forEach(target => cases.forEach(item => {
    const { ctx, element, toasts, files } = loadVoucherModules();
    ctx.state.partners = PARTNERS;
    ctx.state.products = [{ id: "SP1", name: "Đèn LED", unit: "Bộ" }];
    ctx.state.vouchers = [
      voucher(target.type, "CT-01", "CTYA", "Công ty An Bình", 950000),
      voucher(target.type, "CT-02", "DA1", "Dự án Sông Hồng", 950000),
      voucher(target.type, "CT-03", "DA2", "Dự án Cầu Giấy", 950000),
      voucher(target.type, "CT-04", "KHB", "Khách B cũ", 1900000)
    ];
    const where = `${target.name}, ${item.label}`;
    element(target.search).value = item.query || "";
    if (item.column) { element(target.column).value = item.column; ctx[target.change](); }
    ctx[target.render]();
    assert.deepEqual(listedIds(element, target.body, ids), item.expected, `screen: ${where}`);
    target.run(ctx);
    assert.equal(files.length, 1, `${where}: ${JSON.stringify(toasts)}`);
    const cells = new Set(rowsOf(ctx, files[0]).flat().map(String));
    assert.deepEqual(ids.filter(id => cells.has(id)), item.expected, `file: ${where}`);
  }));
}

function testExportShowsCatalogueNames() {
  EXPORTS.forEach(target => {
    const { ctx, files } = loadVoucherModules();
    ctx.state.partners = PARTNERS;
    ctx.state.products = [{ id: "SP1", name: "Đèn LED", unit: "Bộ" }];
    ctx.state.vouchers = [voucher(target.type, "CT-02", "DA1", "Tên cũ", 950000)];
    target.run(ctx);
    const cells = rowsOf(ctx, files[0]).flat().map(String);
    assert.ok(!cells.includes("Tên cũ"), `${target.name}: the old name snapshot is not written`);
    if (!target.name.includes("summary")) assert.ok(cells.includes("Đèn LED"), `${target.name}: product code matches without case`);
  });
}

function testQuotationWithoutLinesIsKept() {
  const { ctx, toasts, files } = loadVoucherModules();
  ctx.state.partners = PARTNERS;
  ctx.state.vouchers = [voucher("sales_quotation", "BG-1", "KHB", "", 1000000), voucher("sales_quotation", "BG-2", "KHB", "", 300000, []), voucher("sales_quotation", "BG-3", "KHB", "", 200000, undefined)];
  delete ctx.state.vouchers[2].items;
  ctx.exportQuotationsToExcel();
  assert.equal(files.length, 1, JSON.stringify(toasts));
  const rows = rowsOf(ctx, files[0]);
  ["BG-1", "BG-2", "BG-3"].forEach(id => assert.ok(rows.some(r => r[1] === id), `${id} is in the file`));
  assert.equal(rows.find(r => r[0] === "TỔNG CỘNG")[9], 1500000);
}

function testDiscountTotalsMatchTheRows() {
  [["sales detailed", 15], ["sales returns", 15], ["purchase orders", 18]].forEach(([name, column]) => {
    const target = EXPORTS.find(item => item.name === name);
    const { ctx, files } = loadVoucherModules();
    ctx.state.partners = PARTNERS;
    // 5% và một dòng cũ ghi chiết khấu bằng số tiền: cả hai đều là 50.000.
    ctx.state.vouchers = [voucher(target.type, "CT-01", "KHB", "", 950000, [line(), line({ discount: 50000 })])];
    target.run(ctx);
    const rows = rowsOf(ctx, files[0]);
    assert.deepEqual(rows.filter(r => r[2] === "CT-01").map(r => r[column]), [50000, 50000], `${name}: rows`);
    assert.equal(rows.find(r => r[0] === "TỔNG CỘNG")[column], 100000, `${name}: total`);
  });
}

const sourceBetween = (file, start, end) => { const source = read(file); return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))); };

// File cũ còn mở trong Excel thì Windows khóa ghi: bản mới phải được lưu với tên khác, không im lặng giữ file cũ.
function testSavingWhileTheOldFileIsOpen() {
  const { safeExcelFileName, saveExcelFile } = require("../js/core/excel-file-save");
  const saved = {};
  const locked = new Set(["So.xlsx", "So (2).xlsx"]);
  const write = (filePath, data) => {
    const name = path.basename(filePath);
    if (locked.has(name)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    saved[name] = data;
  };
  const result = saveExcelFile("dir", "So.xlsx", "new", write);
  assert.deepEqual([result.fileName, result.renamed, saved["So (3).xlsx"]], ["So (3).xlsx", true, "new"]);
  assert.equal(saveExcelFile("dir", "Khac.xlsx", "x", write).renamed, false);
  assert.throws(() => saveExcelFile("dir", "a.xlsx", "x", () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); }), /full/, "other errors are reported, not retried");
  let attempts = 0;
  assert.throws(() => saveExcelFile("dir", "a.xlsx", "x", () => { attempts++; throw Object.assign(new Error("denied"), { code: "EPERM" }); }), /denied/);
  assert.equal(attempts, 50, "a folder that refuses every write ends with an error");
  assert.equal(safeExcelFileName("BH/12_2026.xlsx"), "BH_12_2026.xlsx", "a slash in a code does not cut the name");
  assert.equal(path.dirname(path.join("dir", safeExcelFileName("..\\..\\x.xlsx"))), "dir", "never leaves the target folder");
}

async function testSaveProblemsReachTheUser() {
  const source = sourceBetween("js/utils.js", 'if (typeof XLSX !== "undefined"', "// Hộp thoại xác nhận UI hiện đại");
  const cases = [
    { result: { ok: true }, toast: null, downloads: 0 },
    { result: { ok: true, renamed: true, fileName: "So (2).xlsx" }, toast: /So \(2\)\.xlsx/, downloads: 0 },
    { result: { ok: true, filePath: "C:/So.xlsx", openError: "no app" }, toast: /không mở được/, downloads: 0 },
    { result: { ok: false, error: "disk full" }, toast: /disk full/, downloads: 1 }
  ];
  for (const item of cases) {
    const toasts = [];
    let downloads = 0;
    const ctx = { console: { warn() {} }, showToast: message => toasts.push(message), XLSX: { writeFile() { downloads++; }, write: () => "" }, electronAPI: { saveExcelAndOpen: async () => item.result } };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(source, ctx);
    ctx.XLSX.writeFile({}, "So.xlsx");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(downloads, item.downloads);
    if (item.toast) assert.match(toasts.join(), item.toast); else assert.deepEqual(toasts, []);
  }
}

function testVoucherExport() {
  const { ctx, toasts, files } = loadVoucherModules();
  ctx.formatDateDisplay = ctx.formatDateDisplay || (value => String(value));
  vm.runInContext(sourceBetween("js/ui-framework.js", "function buildAndSaveVoucherExcel(", "window.hideVoucherPrintDropdown"), ctx);
  ctx.state.partners = [{ id: "KHB", name: "Khách B", type: "retail", phone: "0900" }];
  ctx.state.vouchers = [
    voucher("sales", "BH01/2026", "KHB", "", 950000),
    voucher("sales", "BH-2026-0000000000-ABCDEFGH", "KHB", "", 950000),
    { id: "PKT1", type: "general_journal", date: "2026-03-01", description: "Kết chuyển", amount: 900, entries: [{ debit: "642", credit: "111", amount: 400 }, { debit: "642", credit: "112", amount: 500 }] }
  ];
  ctx.state.vouchers.forEach(v => ctx.exportVoucherToExcel(v.id));
  assert.equal(files.length, 3, JSON.stringify(toasts));
  files.forEach(wb => assert.ok(wb.SheetNames[0].length <= 31));

  const sheet = files[0].Sheets[files[0].SheetNames[0]];
  sheet["!merges"].forEach(m => {
    for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) {
      if (r === m.s.r && c === m.s.c) continue;
      const cell = sheet[ctx.XLSX.utils.encode_cell({ r, c })];
      assert.ok(!cell || cell.v === "", `merge hides "${cell && cell.v}"`);
    }
  });

  const journal = rowsOf(ctx, files[2]);
  assert.deepEqual(journal.filter(r => r[2] === "642").map(r => [r[3], r[5]]), [["111", 400], ["112", 500]], "a journal voucher shows its entries");
  assert.equal(journal.find(r => r[1] === "Tổng cộng tiền:")[5], 900);
}

function testCashExportWithoutOpeningTheCashTab() {
  const { ctx, element } = loadVoucherModules();
  const exported = [];
  ctx.itemsPerPage = 30;
  vm.runInContext(read("js/modules/cash.js"), ctx);
  ctx.exportExcelWithTemplate = (template, name, list, mapper) => exported.push(list.map(v => { const row = []; v.excelRow = []; mapper(v, row); return row; }));
  ctx.state.partners = PARTNERS;
  ctx.state.vouchers = [
    { id: "PT1", type: "receipt", date: "2026-03-01", partnerId: "DA1", partnerName: "Tên cũ", amount: 100, paymentMethod: "111", entries: [{ debit: "111", credit: "131", amount: 100 }] },
    { id: "PC1", type: "payment", date: "2026-03-02", partnerId: "KHB", partnerName: "", amount: 50, paymentMethod: "111", entries: [{ debit: "331", credit: "111", amount: 50 }] }
  ];
  element("cash-type-filter").value = "all";
  element("cash-method-filter").value = "all";
  ctx.exportCashToExcel();
  assert.deepEqual(exported[0].map(r => [r[2], r[5]]), [["PC1", "Khách B mới"], ["PT1", "Dự án Sông Hồng (Công ty An Bình)"]]);
  element("cash-search-input").value = "PT1";
  ctx.exportCashToExcel();
  ctx.exportCashToExcel({ allCash: true });
  assert.deepEqual(exported.slice(1).map(rows => rows.length), [1, 2], "the tab export follows the filter; the system export takes everything");
}

(async () => {
  testEveryExportListsTheRowsOnScreen();
  testExportShowsCatalogueNames();
  testQuotationWithoutLinesIsKept();
  testDiscountTotalsMatchTheRows();
  testSavingWhileTheOldFileIsOpen();
  await testSaveProblemsReachTheUser();
  testVoucherExport();
  testCashExportWithoutOpeningTheCashTab();
  console.log("excel-export-tests.js: all tests passed");
})().catch(err => {
  console.error("excel-export-tests.js FAILED:", err);
  process.exit(1);
});
