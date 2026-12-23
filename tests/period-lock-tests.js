// Khóa sổ (Luật Kế toán Đ26, TT99 Đ13), hàng bán bị trả lại 5212 / TT133 511, cảnh báo trả tiền mặt hóa đơn mua chịu
// từ ngưỡng (NĐ 181/2025 Đ26), thuế suất mặc định dòng hàng. Plain node + vm, như tax-reports-tests.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const FILES = ["data.js", "js/core/chart-of-accounts.js", "js/core/tax-rules.js", "js/core/accounting-engine.js", "js/core/accounting-recalc.js", "js/accounting.js",
  "js/core/reports-core.js", "js/modules/reports.js", "js/core/tax-reports-core.js", "js/modules/tax-reports.js", "js/core/voucher-form-ui.js", "js/modules/cash.js"];
function context(standard, vouchers, extra = {}) {
  const ctx = {
    console,
    state: { accountingStandard: standard, products: [{ id: "P1", name: "Ống PPR", initialStock: 1000, initialCost: 100 }],
      partners: [{ id: "KH1", name: "Khách", type: "customer" }, { id: "NCC1", name: "NCC", type: "supplier" }],
      vouchers, initialBalances: {}, partnerOpeningBalances: {}, ...extra },
    saveState() {}, refreshUI() {}, safeParseFloat: Number,
    formatVND: n => `${Number(n || 0).toLocaleString("vi-VN")}đ`,
    formatDateDisplay: d => String(d).split("-").reverse().join("/"),
    document: { readyState: "complete", addEventListener() {}, getElementById: () => null, querySelectorAll: () => [], querySelector: () => null },
    CustomEvent: class {},
    toasts: []
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  FILES.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ctx, { filename: file }));
  ctx.showToast = (message, type) => ctx.toasts.push({ message, type });
  ctx.recalculateAccounting(false);
  return ctx;
}
const item = (amount, vatRate, qty = 1) => ({ productId: "P1", qty, price: amount / qty, amount, vatRate });
const plain = x => JSON.parse(JSON.stringify(x));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("isVoucherInLockedPeriod: date ≤ lockedThrough; báo giá/đơn đặt hàng và khóa sai định dạng không bị khóa", () => {
  const c = context("TT99", [], { lockedThrough: "2026-06-30" });
  assert.strictEqual(c.isVoucherInLockedPeriod(c.state, { type: "sales", date: "2026-06-30" }), true);
  assert.strictEqual(c.isVoucherInLockedPeriod(c.state, { type: "period_close", date: "2026-06-30" }), true);
  assert.strictEqual(c.isVoucherInLockedPeriod(c.state, { type: "sales", date: "2026-07-01" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod(c.state, { type: "sales_quotation", date: "2026-01-01" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod(c.state, { type: "purchase_order", date: "2026-01-01" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod({ lockedThrough: "" }, { type: "sales", date: "2020-01-01" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod({ lockedThrough: "30/06/2026" }, { type: "sales", date: "2020-01-01" }), false);
});

test("blockLockedPeriodEdit: chặn khi bản mới HOẶC bản cũ (sửa dời ngày ra khỏi kỳ khóa) nằm trong kỳ khóa", () => {
  const c = context("TT99", [], { lockedThrough: "2026-06-30" });
  assert.strictEqual(c.blockLockedPeriodEdit({ type: "receipt", date: "2026-07-05" }, null), false);
  assert.strictEqual(c.toasts.length, 0);
  assert.strictEqual(c.blockLockedPeriodEdit({ type: "receipt", date: "2026-07-05" }, { type: "receipt", date: "2026-06-10" }), true);
  assert.match(c.toasts.pop().message, /khóa đến ngày 30\/06\/2026.*ngày 10\/06\/2026/);
  assert.strictEqual(c.blockLockedPeriodEdit(null, [{ type: "sales", date: "2026-08-01" }, { type: "sales", date: "2026-05-01" }]), true);
});

test("khóa sổ về từ cloud đúng lúc form chờ cấp số: phiếu không được ghi vào sổ", async () => {
  const c = context("TT99", []);
  load(c, "js/modules/provisions.js");
  asUser(c, "accountant");
  const fields = { "gj-date": "2026-06-15", "gj-desc": "Phân bổ", "gj-id": "PKT1" };
  c.document.getElementById = id => (id in fields ? { value: fields[id] } : null);
  c.document.querySelectorAll = () => [{ querySelector: sel => ({ value: { ".gj-debit": "642", ".gj-credit": "242", ".gj-amount": "1.000", ".gj-desc": "" }[sel] }) }];
  Object.assign(c, { beginVoucherSubmit: () => true, setVoucherFormStatus() {}, endVoucherSubmit() {}, finishVoucherSubmit() {}, closeModal() {}, clientSessionId: "s", saveStateAndSyncVoucher: async () => true });
  let asked = 0;
  c.ensureCloudSafeVoucherIdForSave = c.getCloudSafeVoucherId = async () => { asked++; c.state.lockedThrough = "2026-06-30"; return `PKT${asked}`; };
  const open = async fn => { c.state.lockedThrough = ""; await fn(); assert.deepStrictEqual(plain(c.state.vouchers), []); };
  await open(() => c.handleGeneralJournalSubmit({ preventDefault() {} }));
  await open(() => c.upsertTaxVoucher({ type: "general_journal", date: "2026-06-15", amount: 1, entries: [] }, () => false, "PKT"));
  await open(() => c.saveProvisionVoucher({ type: "general_journal", date: "2026-06-15", amount: 1, entries: [] }, null));
  assert.strictEqual(asked, 3, "cả ba đều đi qua bước chờ cấp số");
});

test("deleteVoucher từ chối chứng từ trong kỳ khóa trước khi hỏi xác nhận; recalc vẫn ghi sổ lại kỳ khóa", async () => {
  const vouchers = [{ id: "BH1", type: "sales", date: "2026-03-01", partnerId: "KH1", paymentMethod: "131", taxRate: 8, items: [item(1000, 8)], isManual: true }];
  const c = context("TT99", vouchers, { lockedThrough: "2026-06-30" });
  let asked = false;
  c.showConfirmModal = async () => { asked = true; return true; };
  await c.deleteVoucher("BH1");
  assert.strictEqual(asked, false);
  assert.strictEqual(c.state.vouchers.length, 1);
  assert.strictEqual(c.toasts.pop().type, "danger");
  c.state.vouchers[0].entries = [];
  c.recalculateAccounting(false);
  assert.ok(c.state.vouchers[0].entries.length > 0, "derived entries still recomputed in a locked period");
});

test("phiếu kế toán ngày trong kỳ khóa không được lưu", async () => {
  const c = context("TT99", [], { lockedThrough: "2026-06-30" });
  const fields = { "gj-date": "2026-06-15", "gj-desc": "Phân bổ", "gj-id": "PKT1" };
  c.document.getElementById = id => (id in fields ? { value: fields[id] } : null);
  c.document.querySelectorAll = () => [{ querySelector: sel => ({ value: { ".gj-debit": "642", ".gj-credit": "242", ".gj-amount": "1.000", ".gj-desc": "" }[sel] }) }];
  let began = false;
  c.beginVoucherSubmit = () => { began = true; return true; };
  await c.handleGeneralJournalSubmit({ preventDefault() {} });
  assert.strictEqual(began, false);
  assert.strictEqual(c.state.vouchers.length, 0);
  assert.match(c.toasts.pop().message, /khóa/);
});

const load = (c, file) => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), c, { filename: file });

test("nạp Excel bán hàng: bỏ qua dòng mới thuộc kỳ khóa và dòng ghi đè chứng từ kỳ khóa, báo một lần", async () => {
  const locked = { id: "BH1", type: "sales", date: "2026-03-01", partnerId: "KH1", paymentMethod: "131", taxRate: 8, items: [item(1000, 8)], isManual: true };
  const c = context("TT99", [locked], { lockedThrough: "2026-06-30" });
  load(c, "js/excel-integration.js");
  const row = (date, id) => [date, "", id, "", "", "", "Khách", "Bán hàng", 1000, 0, 0, 1000, "", "", ""];
  const rows = [[], [], row("2026-05-01", "BH2"), row("2026-07-05", "BH3"), row("2026-07-05", "BH1")];
  c.readExcelViaIPC = async () => new Uint8Array();
  c.XLSX = { read: () => ({ SheetNames: ["s"], Sheets: { s: {} } }), utils: { sheet_to_json: () => rows } };
  await c.autoIntegrateSalesExcel();
  assert.deepStrictEqual(c.state.vouchers.map(v => `${v.id}@${v.date}`).sort(), ["BH1@2026-03-01", "BH3@2026-07-05"]);
  assert.deepStrictEqual(c.toasts.map(t => t.message), ["Bỏ qua 2 chứng từ thuộc kỳ đã khóa sổ (đến 30/06/2026)"]);
});

test("dự phòng/xóa nợ: phiếu kế toán ngày trong kỳ khóa không được lưu", async () => {
  const c = context("TT99", [], { lockedThrough: "2026-06-30" });
  load(c, "js/modules/provisions.js");
  let askedId = false;
  c.getCloudSafeVoucherId = async () => { askedId = true; return "PKT1"; };
  await c.saveProvisionVoucher({ type: "general_journal", date: "2026-06-30", provisionYear: 2026, entries: [{ debit: "642", credit: "2293", amount: 1 }] }, null);
  assert.strictEqual(askedId, false);
  assert.strictEqual(c.state.vouchers.length, 0);
  assert.match(c.toasts.pop().message, /khóa đến ngày 30\/06\/2026/);
});

test("hàng bán bị trả lại: TT99 Nợ 5212, TT133 Nợ 511; B02 vẫn trừ vào giảm trừ doanh thu; kết chuyển 5212 → 511", () => {
  const vouchers = () => [
    { id: "BH1", type: "sales", date: "2026-08-10", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [item(100000, 10, 10)], isManual: true },
    { id: "TL1", type: "sales_return", date: "2026-08-20", partnerId: "KH1", paymentMethod: "131", taxRate: 10, items: [item(10000, 10, 1)], isManual: true }
  ];
  const tt99 = context("TT99", vouchers());
  const ret99 = tt99.state.vouchers.find(v => v.id === "TL1");
  assert.deepStrictEqual(plain(ret99.entries.slice(0, 2)).map(e => `${e.debit}/${e.credit}/${e.amount}`), ["5212/131/10000", "3331/131/1000"]);
  const pl = tt99.computeProfitLoss(tt99.state, "2026-01-01", "2026-12-31");
  assert.deepStrictEqual([pl.sales, pl.deductions, pl.netRevenue], [100000, 10000, 90000]);
  const close = plain(tt99.buildPeriodCloseEntries(tt99.state, "2026-01-01", "2026-12-31"));
  assert.ok(close.some(e => e.debit === "511" && e.credit === "5212" && e.amount === 10000), JSON.stringify(close));

  const tt133 = context("TT133", vouchers());
  assert.strictEqual(tt133.state.vouchers.find(v => v.id === "TL1").entries[0].debit, "511");
  const pl133 = tt133.computeProfitLoss(tt133.state, "2026-01-01", "2026-12-31");
  assert.deepStrictEqual([pl133.deductions, pl133.netRevenue], [10000, 90000]);
});

test("getNonDeductibleCashSettlements: hóa đơn mua chịu ≥ 5tr trả bằng tiền mặt (kể cả trả trước); trả ngân hàng / dưới ngưỡng thì không", () => {
  const purchase = (id, date, amount, partnerId = "NCC1") => ({ id, type: "purchase", date, partnerId, paymentMethod: "331", taxRate: 10, items: [item(amount, 10)], isManual: true });
  const pay = (id, date, amount, credit, partnerId = "NCC1") => ({ id, type: "payment", date, partnerId, paymentMethod: credit, amount, isManual: true, entries: [{ debit: "331", credit, amount }] });
  const c = context("TT99", [
    purchase("NK1", "2026-07-01", 5000000),          // 5.500.000 gồm thuế
    pay("PC1", "2026-07-10", 2750000, "1111"),       // trả nửa bằng tiền mặt
    pay("PC2", "2026-07-11", 2750000, "1121"),       // nửa còn lại qua ngân hàng
    purchase("NK2", "2026-07-02", 4000000, "NCC2"),  // 4.400.000 < 5tr
    pay("PC3", "2026-07-12", 4400000, "111", "NCC2"),
    pay("PC4", "2026-08-01", 6600000, "111", "NCC3"), // trả trước tiền mặt
    purchase("NK3", "2026-08-05", 6000000, "NCC3")
  ], { partners: [{ id: "NCC1", type: "supplier" }, { id: "NCC2", type: "supplier" }, { id: "NCC3", type: "supplier" }] });
  const hits = plain(c.getNonDeductibleCashSettlements(c.state));
  assert.deepStrictEqual(hits.map(h => [h.paymentId, h.purchaseId, h.amount, h.vat]), [["PC1", "NK1", 2750000, 250000], ["PC4", "NK3", 6600000, 600000]]);
  assert.match(c.getCashSettlementVatWarning("PC1"), /NK1.*250\.000đ không được khấu trừ/);
  assert.strictEqual(c.getCashSettlementVatWarning("PC2"), "");
});

test("getNonDeductibleCashSettlements: số dư đầu kỳ NCC được tất toán trước hóa đơn mới", () => {
  const c = context("TT99", [
    { id: "NK1", type: "purchase", date: "2026-07-01", partnerId: "NCC1", paymentMethod: "331", taxRate: 10, items: [item(5000000, 10)], isManual: true },
    { id: "PC1", type: "payment", date: "2026-07-10", partnerId: "NCC1", paymentMethod: "111", amount: 3000000, isManual: true, entries: [{ debit: "331", credit: "111", amount: 3000000 }] }
  ], { partnerOpeningBalances: { NCC1: { debit: 0, credit: 1000000 } } });
  assert.deepStrictEqual(plain(c.getNonDeductibleCashSettlements(c.state)).map(h => h.amount), [2000000]);
});

test("số dư đầu kỳ công nợ khi đã khóa sổ: người dùng thường bị chặn, quản trị viên phải xác nhận", async () => {
  const c = context("TT99", [], { lockedThrough: "2026-06-30" });
  Object.assign(c, { matchAdvancedQuery: () => true, ensureRemainingDebt() {}, openModal() {}, closeModal() {}, escapeHtmlAttr: s => s, XLSX: null });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js/core/debts-core.js"), "utf8"), c, { filename: "debts-core.js" });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js/modules/debts.js"), "utf8"), c, { filename: "debts.js" });
  const fields = { "edit-debt-target-id": "KH1", "edit-debt-type": "partner", "edit-debt-partner-debit": "5.000", "edit-debt-partner-credit": "0" };
  c.document.getElementById = id => id in fields ? { value: fields[id] } : null;
  const submit = () => c.handleEditDebtSubmit({ preventDefault() {} });
  let asked = 0;
  c.showConfirmModal = async () => { asked++; return false; };
  c.currentUser = { role: "accountant" };
  await submit();
  assert.strictEqual(c.state.partnerOpeningBalances.KH1, undefined);
  assert.match(c.toasts.pop().message, /chỉ quản trị viên được sửa số dư đầu kỳ/);
  c.currentUser = { role: "admin" };
  await submit();
  assert.strictEqual(asked, 1);
  assert.strictEqual(c.state.partnerOpeningBalances.KH1, undefined, "quản trị viên bấm Hủy: không đổi");
  c.showConfirmModal = async () => true;
  await submit();
  assert.deepStrictEqual(plain(c.state.partnerOpeningBalances.KH1), { debit: 5000, credit: 0 });
  c.state.lockedThrough = "";
  c.currentUser = { role: "accountant" };
  fields["edit-debt-partner-debit"] = "7.000";
  await submit();
  assert.strictEqual(c.state.partnerOpeningBalances.KH1.debit, 7000, "chưa khóa sổ: sửa bình thường");
});

test("thuế suất mặc định: chưa chọn phương pháp giữ 0%; khấu trừ tự động 8% rồi 10%; theo thiết lập; cảnh báo 0% chỉ với DN khấu trừ", () => {
  const c = context("TT99", []);
  const kt = { taxSettings: { vatMethod: "khau_tru" } };
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", {}), "0", "dữ liệu cũ chưa chọn phương pháp: giữ mặc định 0");
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", { taxSettings: { defaultVatRate: "10" } }), "10");
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", kt), "8");
  assert.strictEqual(c.getDefaultVatRate("2027-01-01", kt), "10");
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", { taxSettings: { defaultVatRate: "kct" } }), "KCT");
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", { taxSettings: { vatMethod: "khong_chiu" } }), "KCT");
  assert.strictEqual(c.getDefaultVatRate("2026-11-10", { taxSettings: { vatMethod: "khau_tru", defaultVatRate: "" } }), "8");
  assert.match(c.getZeroVatSaleWarning([item(1, 8), item(1, 0)], kt), /0% chỉ áp dụng cho hàng xuất khẩu/);
  assert.strictEqual(c.getZeroVatSaleWarning([item(1, 0)], {}), "", "chưa chọn phương pháp: không cảnh báo 0%");
  assert.strictEqual(c.getZeroVatSaleWarning([item(1, 8), item(1, "KCT")], kt), "");
  assert.strictEqual(c.getZeroVatSaleWarning([item(1, 0)], { taxSettings: { vatMethod: "truc_tiep" } }), "");
  assert.strictEqual(c.getZeroVatSaleWarning([{ amount: 1 }], kt), "", "legacy line without own rate is not flagged");
});

// ---- Các đường ghi từng lách được khóa sổ ----
const LOCK = { lockedThrough: "2026-06-30" };
// Ô nhập giả: mỗi id một phần tử, gán .value tự do.
function formDocument(c, values = {}) {
  const els = {};
  c.document.getElementById = id => els[id] || (els[id] = {
    value: values[id] ?? "", checked: false, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, querySelector: () => null, querySelectorAll: () => [], reset() {}, focus() {}, appendChild() {}
  });
  c.getComputedStyle = () => ({ display: "block" });
  return els;
}
const asUser = (c, role, answer = true) => {
  c.currentUser = { role };
  c.asked = 0;
  c.showConfirmModal = async () => { c.asked++; return answer; };
};
// Thư viện dùng chung của app, nạp bản thật; giữ showToast giả để đọc thông báo.
function loadShared(c) {
  ["js/core/utils-core.js", "js/utils.js", "js/core/product-identity.js", "js/core/product-case-dedupe.js", "js/core/partner-identity.js", "js/core/partner-merge.js", "js/core/sync-core.js", "js/excel-integration.js"].forEach(f => load(c, f));
  c.showToast = (message, type) => c.toasts.push({ message, type });
  c.initExcelIntegration = () => {};
}
const snap = c => JSON.stringify({ v: c.state.vouchers, p: c.state.partners, pr: c.state.products, o: c.state.partnerOpeningBalances, i: c.state.initialBalances, b: c.state.payrolls });

test("đã khóa sổ: chứng từ không có ngày hoặc ngày sai định dạng coi như thuộc kỳ khóa", () => {
  const c = context("TT99", []);
  const st = { lockedThrough: "2026-06-30" };
  ["", undefined, null, " ", "31/12/2026", "abc"].forEach(date => assert.strictEqual(c.isVoucherInLockedPeriod(st, { type: "receipt", date }), true, String(date)));
  assert.strictEqual(c.isVoucherInLockedPeriod(st, { type: "receipt", date: "2026-07-01T08:00:00Z" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod(st, { type: "sales_quotation", date: "" }), false);
  assert.strictEqual(c.isVoucherInLockedPeriod({ lockedThrough: "" }, { type: "receipt", date: "" }), false);
  c.state.lockedThrough = "2026-06-30";
  assert.strictEqual(c.blockLockedPeriodEdit({ type: "receipt", date: "" }), true);
  assert.match(c.toasts.pop().message, /chưa có ngày hợp lệ/);
});

test("sửa nợ còn lại của đơn thuộc kỳ khóa bị chặn; đơn kỳ mở vẫn sửa được", async () => {
  const sale = (id, date) => ({ id, type: "sales", date, partnerId: "KH1", paymentMethod: "131", taxRate: 0, items: [item(1000, 0)], isManual: true });
  const c = context("TT99", [sale("BH1", "2026-03-01"), sale("BH2", "2026-07-05")], LOCK);
  Object.assign(c, { matchAdvancedQuery: () => true, ensureRemainingDebt() {}, openModal() {}, closeModal() {}, escapeHtmlAttr: s => s, XLSX: null });
  load(c, "js/core/debts-core.js"); load(c, "js/modules/debts.js");
  c.renderDashboardDebts = c.filterDebts = c.refreshOpenPartnerLedgerModal = () => {};
  asUser(c, "accountant");
  const els = formDocument(c, { "edit-debt-target-id": "BH1", "edit-debt-type": "voucher", "edit-debt-voucher-value": "0" });
  await c.handleEditDebtSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.vouchers[0].debtAdjustment, undefined);
  assert.match(c.toasts.pop().message, /khóa đến ngày/);
  els["edit-debt-target-id"].value = "BH2";
  await c.handleEditDebtSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.vouchers[1].remainingDebt, 0);
});

test("cộng lại số dư đầu kỳ 131/331 khi đã khóa sổ: chỉ quản trị viên", async () => {
  const c = context("TT99", [], { ...LOCK, initialBalances: { 131: { name: "131", type: "debit", balance: 5 } }, partnerOpeningBalances: { KH1: { debit: 900, credit: 0 } } });
  Object.assign(c, { escapeHtmlAttr: s => s, XLSX: null, filterDebts() {} });
  load(c, "js/core/debts-core.js"); load(c, "js/modules/debts.js");
  c.filterDebts = () => {};
  asUser(c, "accountant");
  await c.resyncPartnerOpeningTotals();
  assert.strictEqual(c.state.initialBalances["131"].balance, 5);
  assert.match(c.toasts.pop().message, /chỉ quản trị viên/);
  asUser(c, "admin");
  await c.resyncPartnerOpeningTotals();
  assert.strictEqual(c.state.initialBalances["131"].balance, 900);
});

test("bảng lương đã ghi sổ trong kỳ khóa: Lưu và Khóa/Mở khóa không đổi được số liệu", async () => {
  const voucher = { id: "BL-2026-05", type: "payroll", date: "2026-05-31", items: [], entries: [{ debit: "642", credit: "334", amount: 100 }], isManual: true };
  const c = context("TT99", [voucher], { ...LOCK, employees: [], payrolls: [{ id: "2026-05", period: "2026-05", payDate: "2026-05-31", locked: false, voucherId: "BL-2026-05", lines: [{ employeeId: "NV1", gross: 100, allowancesTaxFree: 0 }] }] });
  Object.assign(c, { escapeHtmlText: String, computePayrollLine: (st, l) => ({ ...l }), buildPayrollEntries: p => [{ debit: "642", credit: "334", amount: p.lines[0].gross }], saveStateAndSyncVoucher: async () => true });
  load(c, "js/modules/payroll.js");
  c.renderPayrollTab = () => {};
  vm.runInContext('payrollUi.period = "2026-05"', c);
  asUser(c, "accountant");
  formDocument(c, { "pr-paydate": "2026-05-31", "pr-gross-0": "999", "pr-allow-0": "0" });
  const before = snap(c);
  await c.savePayroll(false);
  assert.strictEqual(snap(c), before, "savePayroll");
  c.togglePayrollLock();
  assert.strictEqual(snap(c), before, "togglePayrollLock");
  // Chuyển ngày trả sang kỳ mở cũng là sửa chứng từ kỳ khóa.
  c.document.getElementById("pr-paydate").value = "2026-07-05";
  await c.savePayroll(true);
  assert.strictEqual(snap(c), before, "đổi ngày trả");
  c.state.lockedThrough = "";
  await c.savePayroll(false);
  assert.strictEqual(c.state.payrolls[0].lines[0].gross, 999);
});

function partnerContext(extra = {}) {
  const sale = (id, date, partnerId) => ({ id, type: "sales", date, partnerId, partnerName: "x", paymentMethod: "131", taxRate: 0, items: [item(1000, 0)], isManual: true });
  const c = context("TT99", [sale("BH1", "2026-03-01", "KL1"), sale("BH2", "2026-07-05", "KL2")], {
    ...LOCK, partners: [{ id: "KL1", name: "Anh Ba", type: "retail" }, { id: "KL2", name: "Anh Tư", type: "retail" }, { id: "KL3", name: "Anh Ba", type: "retail" }, { id: "DN1", name: "Cty", type: "enterprise" }],
    ...extra
  });
  Object.assign(c, { trackDeletedIds() {}, closeModal() {}, initExcelIntegration() {}, touchEntityUpdatedAt(v) { v._updatedAt = Date.now(); }, escapeHtmlAttr: String, escapeHtmlText: String });
  loadShared(c); load(c, "js/modules/partners.js"); load(c, "js/modules/partner-audit.js");
  c.filterPartners = () => {};
  return c;
}
const partnerForm = (c, index, id, type, name) => formDocument(c, { "edit-partner-index": index, "partner-id": id, "partner-edit-type-select": type, "partner-name": name });

test("đổi mã đối tác có chứng từ kỳ khóa: kế toán bị chặn, quản trị viên xác nhận; đối tác chỉ có kỳ mở thì đổi được", async () => {
  const c = partnerContext();
  asUser(c, "accountant");
  partnerForm(c, "KL1", "KL9", "retail", "Anh Ba");
  const before = snap(c);
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(snap(c), before);
  assert.match(c.toasts.pop().message, /chỉ quản trị viên/);
  asUser(c, "admin", false);
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.asked, 1);
  assert.strictEqual(snap(c), before, "quản trị viên bấm Hủy");
  asUser(c, "admin");
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.vouchers[0].partnerId, "KL9");
  asUser(c, "accountant");
  partnerForm(c, "KL2", "KL8", "retail", "Anh Tư");
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.vouchers[1].partnerId, "KL8");
});

test("đổi loại đối tác có số dư đầu kỳ khi đã khóa sổ cần quản trị viên; sửa số điện thoại thì không", async () => {
  const c = partnerContext({ partnerOpeningBalances: { KL3: { debit: 500, credit: 0 } } });
  asUser(c, "accountant");
  partnerForm(c, "KL3", "KL3", "supplier", "Anh Ba");
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.partners.find(p => p.id === "KL3").type, "retail");
  partnerForm(c, "KL3", "KL3", "retail", "Anh Ba");
  c.document.getElementById("partner-phone").value = "0900";
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.partners.find(p => p.id === "KL3").phone, "0900");
});

test("gán khách lẻ vào công trình và gộp đối tác: có số liệu kỳ khóa thì kế toán bị chặn", async () => {
  const c = partnerContext();
  asUser(c, "accountant");
  formDocument(c, { "assign-partner-id": "KL1", "assign-parent-search": "DN1", "assign-new-id": "CT1" });
  const before = snap(c);
  await c.handleAssignToProjectSubmit({ preventDefault() {} });
  assert.strictEqual(snap(c), before, "gán công trình");
  c.computePartnerAuditIssues = () => ({ duplicates: [{ sourceId: "KL1", targetId: "KL3", sourceVouchers: 1, targetVouchers: 0 }] });
  await c.mergeDuplicatePartner("KL1", "KL3");
  assert.strictEqual(snap(c), before, "gộp đối tác");
  asUser(c, "admin");
  await c.handleAssignToProjectSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.vouchers[0].partnerId, "CT1");
});

test("xóa sản phẩm còn tồn đầu kỳ khi đã khóa sổ: kế toán bị chặn (đơn lẻ và hàng loạt)", async () => {
  const c = context("TT99", [], { ...LOCK, products: [{ id: "P1", name: "Ống", initialStock: 10, initialCost: 100 }, { id: "P0", name: "Trống", initialStock: 0, initialCost: 0 }] });
  Object.assign(c, { trackDeletedIds() {}, escapeHtmlAttr: String, escapeHtmlText: String, saveStateAndSyncVoucher: async () => true, setTimeout: fn => fn(), resetBatchSelectionUI() {} });
  loadShared(c); load(c, "js/modules/inventory.js");
  asUser(c, "accountant");
  await c.deleteProduct("P1");
  c.document.querySelectorAll = () => [{ value: "P1", checked: true }];
  await c.batchDeleteProducts();
  assert.deepStrictEqual(plain(c.state.products.map(p => p.id)), ["P1", "P0"]);
  await c.deleteProduct("P0");
  assert.deepStrictEqual(plain(c.state.products.map(p => p.id)), ["P1"], "không có tồn đầu kỳ thì xóa được");
  asUser(c, "admin");
  await c.deleteProduct("P1");
  assert.strictEqual(c.state.products.length, 0);
});

async function importRows(c, rows, type) {
  c.XLSX = { read: () => ({ SheetNames: ["s"], Sheets: { s: {} } }), utils: { sheet_to_json: () => rows } };
  let done;
  c.FileReader = class { readAsArrayBuffer() { done = this.onload({ target: { result: new ArrayBuffer(8) } }); } };
  c.parseExcelFile({ name: "x.xlsx" }, type);
  await done;
}
const productRow = (id, stock, value) => [id, `Hàng ${id}`, "Vật tư", "", "Cái", 0, "", "1561", "632", "51111", "", stock, value];

test("nạp Excel sản phẩm khi đã khóa sổ: đổi tồn/giá đầu kỳ cần quản trị viên, không nạp dở dang", async () => {
  const make = () => {
    const c = context("TT99", [], LOCK);
    Object.assign(c, { filterInventory() {}, renderInventory() {} });
    loadShared(c);
    return c;
  };
  const head = [["Mã", "Tên", "Tính chất", "Nhóm", "ĐVT", "Tối thiểu", "Kho", "TK", "GV", "DT", "Ngừng", "Tồn", "Giá trị"], ["Mã"]];
  let c = make();
  asUser(c, "accountant");
  const before = snap(c);
  await importRows(c, [...head, productRow("P9", 0, 0), productRow("P1", 7, 7000)], "products");
  assert.strictEqual(snap(c), before);
  assert.match(c.toasts.map(t => t.message).join("\n"), /chỉ quản trị viên/);
  await importRows(c, [...head, productRow("P1", 1000, 100000), productRow("P8", 0, 0)], "products");
  assert.ok(c.state.products.some(p => p.id === "P8"), "không đổi tồn đầu kỳ thì nạp được");
  c = make();
  asUser(c, "admin");
  await importRows(c, [...head, productRow("P1", 7, 7000)], "products");
  assert.strictEqual(c.asked, 1);
  assert.strictEqual(c.state.products[0].initialStock, 7);
});

test("khôi phục mã hàng đã xóa có tồn đầu kỳ khi đã khóa sổ: cần quản trị viên", async () => {
  const c = context("TT99", [], LOCK);
  loadShared(c); load(c, "js/modules/book-fixes.js");
  c.bfMissingProductPlan = () => ({ restore: [{ key: "a", id: "A", record: { id: "A", name: "A", initialStock: 2, initialCost: 50 } }], waiting: [], cased: [] });
  asUser(c, "accountant");
  await c.applyMissingProductRepair([]);
  assert.strictEqual(c.state.products.length, 1);
  assert.match(c.toasts.pop().message, /chỉ quản trị viên/);
});

test("nạp Excel đối tác không đổi được vai trò khách/NCC của đối tác có số liệu kỳ khóa", async () => {
  const c = partnerContext();
  asUser(c, "accountant");
  assert.strictEqual(c.importedPartnerType({ id: "KL1", type: "retail" }, "supplier"), "retail", "có chứng từ kỳ khóa");
  assert.strictEqual(c.importedPartnerType({ id: "KL2", type: "retail" }, "supplier"), "supplier", "chỉ có kỳ mở");
  assert.strictEqual(c.importedPartnerType({ id: "DN1", type: "enterprise" }, "retail"), "enterprise", "giữ loại chi tiết");
});

// Ngày trên form đổi trong lúc chờ cấp số chứng từ: bản sắp lưu phải được kiểm lại.
["sales:handleSalesSubmit", "sales:handleSalesReturnSubmit", "purchase:handlePurchaseSubmit", "purchase:handlePurchaseReturnSubmit"].forEach(spec => {
  const [file, fn] = spec.split(":");
  test(`${fn}: kiểm lại khóa sổ trên chứng từ đã dựng, ngay trước khi ghi`, () => {
    const src = fs.readFileSync(path.join(__dirname, "..", `js/modules/${file}.js`), "utf8");
    const body = src.slice(src.indexOf(`function ${fn}(`)).split(/\n\}\r?\n/)[0];
    const built = body.indexOf("const newVoucher = {"), check = body.indexOf("blockLockedPeriodEdit?.(newVoucher", built);
    const write = Math.min(...["state.vouchers[idx] = newVoucher", "state.vouchers.push(newVoucher)"].map(x => body.indexOf(x, built)).filter(i => i > 0));
    assert.ok(built > 0 && check > built && check < write);
    assert.ok(!/await /.test(body.slice(check, write)), "không có await giữa kiểm tra và ghi");
  });
});

test("đồng bộ: quyết định khóa sổ mới hơn luôn thắng, kể cả khi máy trạm cũ ghi metadata sau", () => {
  const core = require("../js/core/sync-core.js");
  const at = h => ({ by: "admin", at: `2026-07-01T0${h}:00:00.000Z` });
  const st = (lockedThrough, info, ts) => ({ vouchers: [], partners: [], products: [], lockedThrough, lockedThroughInfo: info, _lastModified: ts });
  const merge = (a, b, base = null) => core.cloudSyncMergeMetadata(a, b, base);
  const stale = st("", at(1), 900), fresh = st("2026-06-30", at(5), 100);
  assert.strictEqual(merge(stale, fresh).lockedThrough, "2026-06-30");
  assert.strictEqual(merge(fresh, stale).lockedThrough, "2026-06-30");
  assert.strictEqual(merge(fresh, stale).lockedThroughInfo.at, at(5).at);
  assert.strictEqual(merge(st("2026-06-30", at(5), 900), st("", at(8), 100)).lockedThrough, "", "mở khóa mới hơn cũng thắng");
  assert.strictEqual(merge(st(undefined, undefined, 900), fresh).lockedThrough, "2026-06-30", "máy chưa từng có khóa");
});

const lockedSale = (id, productId, partnerId = "KH1") => ({ id, type: "sales", date: "2026-03-01", partnerId, paymentMethod: "131", taxRate: 0, items: [{ ...item(5000, 0, 2), productId }], isManual: true });
const costOf = (c, id) => c.state.vouchers.find(v => v.id === id).entries.filter(e => String(e.debit).startsWith("632")).reduce((n, e) => n + e.amount, 0);

test("nạp Excel sản phẩm không đổi được giá vốn kỳ khóa qua giá mua cuối; mã mới đã có trên chứng từ kỳ khóa cần quản trị viên", async () => {
  const c = context("TT99", [lockedSale("BH1", "P5"), lockedSale("BH2", "P6")], { ...LOCK, products: [{ id: "P5", name: "Co", initialStock: 0, initialCost: 0, lastPurchasePrice: 500 }] });
  Object.assign(c, { filterInventory() {}, renderInventory() {} });
  loadShared(c);
  asUser(c, "accountant");
  assert.strictEqual(costOf(c, "BH1"), 1000);
  const head = [["Mã", "Tên"], ["Mã"]];
  await importRows(c, [...head, productRow("P5", 0, 0)], "products");
  assert.strictEqual(c.state.products[0].name, "Hàng P5", "dòng vẫn được nạp");
  assert.strictEqual(costOf(c, "BH1"), 1000);
  await importRows(c, [...head, productRow("P6", 0, 0)], "products");
  assert.strictEqual(c.state.products.length, 1);
});

test("khôi phục mã không có tồn đầu kỳ nhưng nằm trên chứng từ kỳ khóa: cần quản trị viên", async () => {
  const make = () => {
    const c = context("TT99", [lockedSale("BH1", "A")], LOCK);
    loadShared(c); load(c, "js/modules/book-fixes.js");
    c.saveStateAndSyncVoucher = async () => true;
    c.bfMissingProductPlan = () => ({ restore: [{ key: c.ProductCaseDedupe.productIdKey("A"), id: "A", ids: ["A"], record: { id: "A", name: "A", initialStock: 0, initialCost: 0, lastPurchasePrice: 500 } }], waiting: [], cased: [] });
    return c;
  };
  let c = make();
  asUser(c, "accountant");
  await c.applyMissingProductRepair([]);
  assert.strictEqual(c.state.products.length, 1);
  c = make();
  asUser(c, "admin");
  // Máy khác khôi phục cùng mã trong lúc hộp thoại đang mở: không tạo bản ghi thứ hai.
  c.showConfirmModal = async () => { if (!c.state.products.some(p => p.id === "A")) c.state.products.push({ id: "A", name: "từ cloud", initialStock: 0, initialCost: 0 }); return true; };
  await c.applyMissingProductRepair([]);
  assert.strictEqual(c.state.products.filter(p => p.id === "A").length, 1);
});

test("đổi mã đối tác: chứng từ kỳ khóa ghi mã khác hoa/thường vẫn được tính", async () => {
  const c = partnerContext();
  c.state.vouchers[0].partnerId = "kl1";
  asUser(c, "accountant");
  partnerForm(c, "KL1", "KL9", "retail", "Anh Ba");
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.ok(c.state.partners.some(p => p.id === "KL1"));
});

test("đổi loại trong cùng vai trò khách không cần quản trị viên và không cộng lại 131/331", async () => {
  const c = partnerContext({ initialBalances: { 131: { name: "131", type: "debit", balance: 5 } }, partnerOpeningBalances: { KL3: { debit: 500, credit: 0 } } });
  asUser(c, "accountant");
  partnerForm(c, "KL3", "KL3", "enterprise", "Anh Ba");
  await c.handlePartnerSubmit({ preventDefault() {} });
  assert.strictEqual(c.state.partners.find(p => p.id === "KL3").type, "enterprise");
  assert.strictEqual(c.state.initialBalances["131"].balance, 5);
});

test("nạp Excel đối tác: giữ vai trò khi có số liệu kỳ khóa; chuẩn hóa mã chữ hoa mang theo chứng từ và số dư", async () => {
  const c = partnerContext({ partnerOpeningBalances: { abc: { debit: 900, credit: 0 } } });
  c.state.partners.push({ id: "abc", name: "Cũ", type: "retail" });
  c.state.vouchers[1].partnerId = "abc";
  asUser(c, "accountant");
  const row = (id, name, group) => { const r = [id, name, "", "", "", "", ""]; return r.map(x => x === "" ? group : x); };
  await importRows(c, [[], [], row("KL1", "Anh Ba", "NCC"), row("ABC", "Mới", "NCC")], "partners");
  assert.strictEqual(c.state.partners.find(p => p.id === "KL1").type, "retail");
  assert.match(c.toasts.map(t => t.message).join("\n"), /giữ nguyên vai trò/);
  assert.strictEqual(c.state.partners.find(p => p.id === "ABC").name, "Mới");
  assert.strictEqual((c.state.partnerOpeningBalances.ABC || {}).debit, 900);
  assert.strictEqual(c.state.vouchers[1].partnerId, "ABC");
});

test("đồng bộ: khóa sổ trên máy mới hơn trên cloud thì phải đẩy lại", () => {
  const { cloudSyncLockNeedsPush } = require("../js/core/sync-core.js");
  const st = (lockedThrough, at) => ({ lockedThrough, lockedThroughInfo: at && { at } });
  const old = "2026-07-01T01:00:00.000Z", now = "2026-07-01T05:00:00.000Z";
  assert.strictEqual(cloudSyncLockNeedsPush(st("2026-06-30", now), st("", old)), true);
  assert.strictEqual(cloudSyncLockNeedsPush(st("2026-06-30", now), st("", null)), true);
  assert.strictEqual(cloudSyncLockNeedsPush(st("2026-06-30", now), st("2026-06-30", now)), false);
  assert.strictEqual(cloudSyncLockNeedsPush({}, {}), false);
  const src = fs.readFileSync(path.join(__dirname, "..", "js/cloud-sync.js"), "utf8");
  assert.match(src, /if \(cloudSyncLockNeedsPush\(merged, cloudSnapshot\)\) \{\s*pushPending = true;/);
});

test("khóa/mở khóa sổ luôn có mốc mới hơn lần trước, kể cả khi đồng hồ máy chạy chậm", async () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const c = context("TT99", [], { ...LOCK, lockedThroughInfo: { by: "x", at: future } });
  c.addEventListener = () => {};
  load(c, "js/modules/settings.js");
  c.renderTaxLockSettings = () => {};
  asUser(c, "admin");
  await c.savePeriodLock(true);
  assert.strictEqual(c.state.lockedThrough, "");
  assert.ok(Date.parse(c.state.lockedThroughInfo.at) > Date.parse(future));
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL ${name}\n${err.stack}`);
    }
  }
  console.log(failed ? `${failed} period lock test(s) failed` : `period lock tests passed (${tests.length})`);
  process.exitCode = failed ? 1 : 0;
})();
