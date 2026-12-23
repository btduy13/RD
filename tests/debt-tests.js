const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const repoRoot = path.resolve(__dirname, "..");

function loadDebtModule() {
  const debtsSource = fs.readFileSync(path.join(repoRoot, "js", "modules", "debts.js"), "utf8");
  const sandbox = {
    console,
    Date,
    JSON,
    Number,
    Math,
    Array,
    Object,
    String,
    Set,
    Map,
    state: { partners: [], vouchers: [], partnerOpeningBalances: {} },
    document: {
      getElementById() { return null; },
      addEventListener() {}
    },
    window: {},
    formatVND: (v) => String(v),
    escapeHtmlAttr: (s) => s,
    matchAdvancedQuery: () => true,
    classifyPartnerCategory: () => "project",
    findRelatedSalesVoucher: () => null,
    openModal() {},
    closeModal() {},
    showToast() {},
    ensureRemainingDebt(v) {
      if (v.remainingDebt === undefined) {
        const totalAmt = v.totalAmount || v.amount || 0;
        v.remainingDebt = (v.paymentMethod === "131" || v.paymentMethod === "331") ? totalAmt : 0;
      }
    },
    XLSX: null
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "chart-of-accounts.js"), "utf8"), sandbox, { filename: "chart-of-accounts.js" });
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "accounting-engine.js"), "utf8"), sandbox, { filename: "accounting-engine.js" });
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "debts-core.js"), "utf8"), sandbox, { filename: "debts-core.js" });
  vm.runInContext(debtsSource, sandbox, { filename: "debts.js" });
  return sandbox;
}

function loadAccountingFifo() {
  const accountingSource = fs.readFileSync(path.join(repoRoot, "js", "accounting.js"), "utf8");
  const sandbox = {
    console,
    Date,
    JSON,
    Number,
    Math,
    Array,
    Object,
    String,
    state: {
      accountingStandard: "TT200",
      products: [],
      partners: [],
      vouchers: [],
      partnerOpeningBalances: {},
      initialBalances: {}
    },
    DEFAULT_DATA: { products: [], initialBalances: {} },
    saveState() {},
    refreshUI() {},
    cacheProductOptions() {},
    updateExcelHubUI() {},
    safeParseFloat: (v) => Number(v) || 0,
    getPartnerForVoucher: () => null,
    window: {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "chart-of-accounts.js"), "utf8"), sandbox, { filename: "chart-of-accounts.js" });
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "accounting-engine.js"), "utf8"), sandbox, { filename: "accounting-engine.js" });
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "accounting-recalc.js"), "utf8"), sandbox, { filename: "accounting-recalc.js" });
  vm.runInContext(accountingSource, sandbox, { filename: "accounting.js" });
  return sandbox;
}

function loadExcelIntegration(initialPartners) {
  const source = fs.readFileSync(path.join(repoRoot, "js", "excel-integration.js"), "utf8");
  const sandbox = {
    console, Date, JSON, Number, Math, Array, Object, String, Set, Map,
    state: { partners: initialPartners || [], products: [], vouchers: [], partnerOpeningBalances: {} },
    document: { getElementById() { return null; }, addEventListener() {}, querySelectorAll() { return []; } },
    window: {},
    XLSX: null,
    showToast() {},
    saveState() {},
    formatVND: v => String(v),
    extractIdFromParentheses: () => null,
    invalidatePartnerCache() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "excel-integration.js" });
  return sandbox;
}

function loadUtils(initialPartners) {
  const source = fs.readFileSync(path.join(repoRoot, "js", "utils.js"), "utf8");
  const sandbox = {
    console, Date, JSON, Number, Math, Array, Object, String, Set, Map, Intl,
    state: { partners: initialPartners || [], products: [], vouchers: [] },
    document: { getElementById() { return null; }, addEventListener() {} },
    window: {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "utils-core.js"), "utf8"), sandbox, { filename: "utils-core.js" });
  vm.runInContext(source, sandbox, { filename: "utils.js" });
  return sandbox;
}

function loadCloudSync() {
  const source = fs.readFileSync(path.join(repoRoot, "js", "cloud-sync.js"), "utf8");
  const store = new Map();
  const sandbox = {
    console, Date, JSON, Number, Math, Array, Object, String, Set, Map, Promise,
    setTimeout, clearTimeout, setInterval, clearInterval,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    document: { getElementById() { return null; }, addEventListener() {} },
    state: { partners: [], vouchers: [], products: [] },
    window: {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "js", "core", "sync-core.js"), "utf8"), sandbox, { filename: "sync-core.js" });
  vm.runInContext(source, sandbox, { filename: "cloud-sync.js" });
  return sandbox;
}

function testBothAccountsPerPartner() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "KH01", name: "Khách A", type: "retail" }];
  ctx.state.partnerOpeningBalances = {};
  ctx.state.vouchers = [
    {
      id: "HD1", type: "sales", date: "2026-01-10", partnerId: "KH01",
      entries: [
        { debit: "131", credit: "511", amount: 1000000 },
        { debit: "131", credit: "3331", amount: 100000 }
      ]
    },
    {
      id: "PC1", type: "payment", date: "2026-01-15", partnerId: "KH01",
      entries: [{ debit: "331", credit: "111", amount: 200000 }]
    }
  ];

  const debts = ctx.calculatePartnerDebts();
  const kh = debts.find(d => d.id === "KH01");
  assert.ok(kh, "partner debt row exists");
  // Task 5 (TT133/TT200): chi tiền cho khách là Nợ 131 — phiếu chi Nợ 331 của khách được đọc
  // là Nợ 131, làm TĂNG phải thu; vẫn giữ bất biến Đầu kỳ + PS Nợ − PS Có = Cuối kỳ.
  assert.equal(kh.debitTrans, 1300000, "PS Nợ = Nợ 131 (doanh thu + thuế) + phiếu chi cho khách");
  assert.equal(kh.creditTrans, 0, "phiếu chi cho khách không phải PS Có");
  assert.equal(kh.closingDebit, 1300000, "payment to customer increases the receivable");
  assert.equal(kh.openingDebit + kh.debitTrans - kh.creditTrans, kh.closingDebit, "T-account invariant holds");
}

function testDebtNoticeUsesSameLedgerAsOverview() {
  const ctx = loadDebtModule();
  const partner = { id: "36/30HOANGVANTHU(CH)", name: "Cty Không Gian Xanh", type: "project" };
  ctx.state.partners = [partner];
  ctx.state.vouchers = [
    {
      id: "BH-TOTAL", type: "sales", date: "2026-07-01", partnerId: partner.id,
      entries: [{ debit: "131", credit: "511", amount: 60002317 }]
    },
    {
      id: "PT-A", type: "receipt", date: "2026-07-02", partnerId: partner.id,
      entries: [{ debit: "111", credit: "131", amount: 45000000 }]
    },
    {
      id: "PC-A", type: "payment", date: "2026-07-03", partnerId: partner.id,
      entries: [{ debit: "331", credit: "111", amount: 30000000 }]
    }
  ];

  const overview = ctx.calculatePartnerDebts("2026-01-01", "2026-07-31")
    .find(row => row.id === partner.id);
  const ledger = ctx.calculatePartnerDebtLedger([partner], "2026-01-01", "2026-07-31", "customer");

  // Task 5: phiếu chi Nợ 331 cho khách đọc là Nợ 131 (tăng phải thu)
  assert.equal(overview.debitTrans, 90002317, "overview customer debit includes Nợ 131 + payment to customer");
  assert.equal(overview.creditTrans, 45000000, "overview customer credit is the Có 131 receipt");
  assert.equal(overview.closingDebit, 45002317, "overview closes on Nợ side");
  assert.equal(ledger.debitSum, overview.debitTrans, "notice ledger debit matches overview");
  assert.equal(ledger.creditSum, overview.creditTrans, "notice ledger credit matches overview");
  assert.equal(ledger.closingVal, overview.closingDebit, "notice signed closing matches overview side and amount");
  assert.ok(ledger.ledgerEntries.some(entry => entry.id === "PC-A" && entry.debit === 30000000),
    "customer notice includes Nợ 331 payment as a debit-side debt movement");
}

function testMatchedVoucherWithoutEntriesUsesFallback() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "NCC01", name: "NCC A", type: "supplier" }];
  ctx.state.vouchers = [{
    id: "NK1", type: "purchase", date: "2026-01-10", partnerId: "NCC01",
    paymentMethod: "331", entries: [], totalAmount: 634000
  }];

  const row = ctx.calculatePartnerDebts().find(item => item.id === "NCC01");
  const ledger = ctx.calculatePartnerDebtLedger(ctx.state.partners, "", "", "supplier");
  assert.equal(row.closingCredit, 634000, "matched voucher fallback contributes to overview");
  assert.equal(ledger.closingVal, 634000, "matched voucher fallback contributes to notice/export ledger");
}

function testUnmatchedPartnerBucket() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "KH01", name: "Khách A", type: "retail" }];
  ctx.state.vouchers = [
    {
      id: "PT1", type: "receipt", date: "2026-01-05", partnerId: "ORPHAN01",
      entries: [{ debit: "111", credit: "131", amount: 500000 }]
    }
  ];

  const debts = ctx.calculatePartnerDebts();
  const unmatched = debts.find(d => d.id === "__UNMATCHED__");
  assert.ok(unmatched, "unmatched bucket row exists");
  assert.ok(unmatched.closingCredit >= 500000 || unmatched.creditTrans >= 500000, "orphan receipt visible in debt");
}

function testUnmatchedEmptyEntriesFallback() {
  const ctx = loadDebtModule();
  ctx.state.partners = [];
  ctx.state.vouchers = [
    {
      id: "NK1", type: "purchase", date: "2026-01-10", partnerId: "Mua le Dai thanh",
      paymentMethod: "331", entries: [], totalAmount: 634000
    }
  ];

  const debts = ctx.calculatePartnerDebts();
  const unmatched = debts.find(d => d.id === "__UNMATCHED__");
  assert.ok(unmatched, "unmatched bucket with empty entries");
  assert.equal(unmatched.closingCredit, 634000, "synthesized 331 debt from paymentMethod");
  const extracted = ctx.extractLedgerAmountsFromVoucher(ctx.state.vouchers[0], "both");
  assert.equal(extracted.creditAmount, 634000, "ledger extraction uses fallback entries");
}

function testDualRoleBothType() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "DN01", name: "Công ty X", type: "enterprise" }];
  ctx.state.vouchers = [
    {
      id: "HD1", type: "sales", date: "2026-01-01", partnerId: "DN01",
      entries: [{ debit: "131", credit: "511", amount: 300000 }]
    },
    {
      id: "NK1", type: "purchase", date: "2026-01-02", partnerId: "DN01",
      entries: [{ debit: "156", credit: "331", amount: 200000 }]
    }
  ];

  const debts = ctx.calculatePartnerDebts();
  const row = debts.find(d => d.id === "DN01");
  assert.equal(row.type, "both", "dual 131+331 activity marks partner as both");
  assert.ok(row.closingDebit > 0, "receivable side shown");
  assert.ok(row.closingCredit > 0, "payable side shown");
}

function installDebtTestDOM(ctx) {
  const elements = new Map();
  const makeElement = () => {
    const el = { children: [], style: {}, value: "", checked: false,
      classList: { add() {}, remove() {} }, setAttribute() {},
      appendChild(child) { this.children.push(child); } };
    let html = "";
    Object.defineProperty(el, "innerHTML", {
      get() { return html; },
      set(value) { html = value; this.children = []; }
    });
    return el;
  };
  ctx.document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };
  ctx.document.createElement = makeElement;
  ctx.document.querySelectorAll = () => [];
  ctx.formatDateDisplay = value => value;
  ctx.renderEmptyState = (el, columns, message) => { el.innerHTML = message; };
  return elements;
}

function testFallbackDoesNotDeductPaymentsTwice() {
  for (const matched of [true, false]) {
    for (const paid of [400, 1000]) {
      const ctx = loadDebtModule();
      const partner = { id: "KH-FALLBACK", name: "Fallback customer", type: "retail" };
      ctx.state.partners = matched ? [partner] : [];
      ctx.state.vouchers = [
        { id: "BH-FALLBACK", type: "sales", date: "2026-09-01", partnerId: partner.id,
          paymentMethod: "131", totalAmount: 1000, remainingDebt: 1000 - paid, entries: [] },
        { id: "PT-FALLBACK", type: "receipt", date: "2026-09-02", partnerId: partner.id,
          amount: paid, entries: [{ debit: "111", credit: "131", amount: paid }] }
      ];
      const row = ctx.calculatePartnerDebts().find(d => d.id === (matched ? partner.id : "__UNMATCHED__"));
      const label = `${matched ? "matched" : "orphan"}, paid ${paid}`;
      assert.equal(row.debitTrans, 1000, `${label}: original invoice amount is posted`);
      assert.equal(row.creditTrans, paid, `${label}: receipt is deducted once`);
      assert.equal(row.closingDebit, 1000 - paid, `${label}: outstanding balance is correct`);
      assert.equal(row.closingCredit, 0, `${label}: no artificial overpayment`);
      const ledger = ctx.calculatePartnerDebtLedger([partner]);
      assert.equal(ledger.closingVal, 1000 - paid, `${label}: ledger matches invoice less receipt`);
    }
  }
}

function testSupplierSalesVisibleInCustomerDebtTab() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.partners = [
    { id: "SUP-SALE", name: "Supplier with sales", type: "supplier" },
    { id: "SUP-ONLY", name: "Purchase-only supplier", type: "supplier" }
  ];
  ctx.state.vouchers = [
    { id: "BH-SUP", type: "sales", date: "2026-09-01", partnerId: "SUP-SALE",
      entries: [{ debit: "131", credit: "511", amount: 1000 }] },
    { id: "NK-SUP", type: "purchase", date: "2026-09-01", partnerId: "SUP-ONLY",
      entries: [{ debit: "156", credit: "331", amount: 500 }] }
  ];
  const debts = ctx.calculatePartnerDebts();
  const sale = debts.find(d => d.id === "SUP-SALE");
  const purchase = debts.find(d => d.id === "SUP-ONLY");
  assert.equal(sale.has131, true, "131 activity is retained on debt row");
  assert.equal(sale.has331, false, "sale-only supplier has no 331 activity");
  assert.equal(purchase.has331, true, "331 activity is retained on debt row");
  assert.equal(purchase.has131, false, "purchase-only supplier has no 131 activity");
  ctx.renderDebtsTable = () => {};
  ctx.document.getElementById("debt-type-filter").value = "131";
  vm.runInContext("currentDebtsViewTab = 'project'", ctx);
  ctx.filterDebts();
  const ids = Array.from(vm.runInContext("filteredDebtsList.map(d => d.id)", ctx));
  assert.ok(ids.includes("SUP-SALE"), "customer tab and 131 filter include supplier's credit sale");
  assert.ok(!ids.includes("SUP-ONLY"), "purchase-only supplier stays outside customer tab");
}

function testOrphanOpeningBalancesRemainUnverified() {
  const ctx = loadDebtModule();
  ctx.state.partnerOpeningBalances = {
    "OLD-OPENING": { debit: 700, credit: 20 },
    "OLD-SALE": { debit: 300, credit: 0 }
  };
  ctx.state.vouchers = [{ id: "BH-ORPHAN", type: "sales", date: "2026-09-01", partnerId: "OLD-SALE",
    entries: [{ debit: "131", credit: "511", amount: 100 }] }];
  const row = ctx.calculatePartnerDebts().find(d => d.id === "__UNMATCHED__");
  assert.ok(row, "orphan opening records appear in unmatched audit bucket");
  assert.equal(row.orphanOpeningDebit, 1000, "unverified opening debit exposed separately");
  assert.equal(row.orphanOpeningCredit, 20, "unverified opening credit exposed separately");
  assert.ok(Array.isArray(row.orphanOpeningBalances), "individual orphan opening records exposed as an array");
  const openingRecord = row.orphanOpeningBalances.find(record => record.id === "OLD-OPENING");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(openingRecord)), { id: "OLD-OPENING", debit: 700, credit: 20 },
    "opening-only orphan keeps its original amount for reconciliation");
  assert.ok(row.orphanPartnerIds.includes("OLD-OPENING"), "opening-only orphan ID appears in audit bucket");
  assert.equal(row.openingDebit, 0, "unverified opening does not become calculated opening debt");
  assert.equal(row.openingCredit, 0, "unverified opening credit is not posted");
  assert.equal(row.closingDebit, 100, "closing reflects verified voucher movements only");
  assert.equal(row.closingCredit, 0, "unverified opening credit does not affect closing");
  ctx.state.vouchers = [];
  const openingOnly = ctx.calculatePartnerDebts().find(d => d.id === "__UNMATCHED__");
  assert.ok(openingOnly, "audit bucket survives without any orphan vouchers");
  assert.equal(openingOnly.closingDebit, 0, "opening-only audit has no calculated receivable");
}

function testMissingPartnerDebtAppearsInUnmatchedOrders() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.vouchers = [
    { id: "BH-NO-PARTNER", type: "sales", date: "2026-09-01", partnerId: "", totalAmount: 1000,
      paymentMethod: "131", entries: [{ debit: "131", credit: "511", amount: 1000 }] },
    { id: "BH-OLD-PARTNER", type: "sales", date: "2026-09-02", partnerId: "OLD-PARTNER", totalAmount: 2000,
      paymentMethod: "131", entries: [{ debit: "131", credit: "511", amount: 2000 }] },
    { id: "BH-MALFORMED", type: "sales", date: "2026-09-02", totalAmount: 3720,
      entries: [{ credit: "511", amount: 3720 }] }
  ];
  const bucket = ctx.calculatePartnerDebts().find(d => d.id === "__UNMATCHED__");
  assert.ok(bucket.orphanPartnerIds.includes(""), "missing partner is explicitly represented");
  assert.equal(bucket.closingDebit, 3000, "missing-partner debt is not silently dropped");
  ctx.switchPartnerLedgerTab = () => {};
  ctx.viewUnmatchedPartnerLedger();
  const entries = ctx.document.getElementById("partner-ledger-table-body").children.map(row => row.innerHTML).join("");
  assert.ok(entries.includes("BH-NO-PARTNER"), "missing-partner voucher appears in unmatched ledger");
  assert.ok(entries.includes("BH-MALFORMED"), "malformed sale is visible for audit without fabricating debt");
  ctx.renderPartnerLedgerOrders();
  const orders = ctx.document.getElementById("partner-ledger-orders-body").children.map(row => row.innerHTML).join("");
  assert.ok(orders.includes("BH-NO-PARTNER"), "missing-partner sale appears when opening Orders tab");
  assert.ok(orders.includes("BH-OLD-PARTNER"), "orphan sale appears when opening Orders tab");
}

function testOverviewAndDetailedExportKeepUnmatchedDebt() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.partners = [{ id: "KH", name: "Customer", type: "retail" }];
  ctx.state.partnerOpeningBalances = { "OLD-OPENING": { debit: 700, credit: 20 } };
  ctx.state.vouchers = [
    { id: "BH-MATCHED", type: "sales", date: "2026-09-01", partnerId: "KH",
      entries: [{ debit: "131", credit: "511", amount: 100 }] },
    { id: "BH-UNMATCHED", type: "sales", date: "2026-09-01", partnerId: "OLD",
      entries: [{ debit: "131", credit: "511", amount: 50 }] }
  ];
  ctx.renderDebtOverview(ctx.calculatePartnerDebts());
  const kpis = ctx.document.getElementById("debt-overview-kpis").innerHTML;
  assert.match(kpis, /kpi-value font-numeric">150<\/span>/,
    "overview includes unmatched voucher balance, but not unverified opening");
  const audit = ctx.document.getElementById("debt-audit-content").innerHTML;
  assert.ok(audit.includes("700") && audit.includes("chưa cộng vào tổng"),
    "unverified opening is visible separately from recognized totals");

  vm.runInContext(fs.readFileSync(path.join(repoRoot, "xlsx.full.min.js"), "utf8"), ctx);
  const realXLSX = ctx.XLSX;
  let exported;
  const messages = [];
  ctx.XLSX = { ...realXLSX, writeFile: workbook => { exported = workbook; } };
  ctx.getLocalDateString = () => "2026-09-04";
  ctx.dateStrToSerial = value => Date.parse(value) / 86400000 + 25569;
  ctx.showToast = (...args) => messages.push(args);
  ctx.exportDebtsToExcelDetailed();
  assert.ok(exported, `detailed export must complete: ${JSON.stringify(messages)}`);
  const detail = realXLSX.utils.sheet_to_json(exported.Sheets["Chi tiet cong no"], { header: 1 });
  assert.ok(detail.some(row => row.includes("BH-MATCHED")), "matched voucher exported");
  assert.ok(detail.some(row => row.includes("BH-UNMATCHED")), "unmatched voucher exported");
  const openingAudit = realXLSX.utils.sheet_to_json(exported.Sheets["So du chua xac minh"], { header: 1 });
  assert.ok(openingAudit.some(row => row[0] === "OLD-OPENING" && row[1] === 700),
    "unverified opening has a separate audit sheet");
  assert.ok(!messages.some(message => message[1] === "danger"), "export raises no error toast");
}

function testGroupedOrdersUseEveryPartnerAndDateRange() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.partners = [
    { id: "GROUP-A", name: "Company A", type: "enterprise" },
    { id: "GROUP-B", name: "Company B", type: "project" }
  ];
  ctx.state.vouchers = [
    { id: "BH-A", type: "sales", date: "2026-09-01", partnerId: "GROUP-A", totalAmount: 100, paymentMethod: "131", entries: [] },
    { id: "BH-B", type: "sales", date: "2026-09-02", partnerId: "GROUP-B", totalAmount: 200, paymentMethod: "131", entries: [] },
    { id: "BH-OLD", type: "sales", date: "2026-08-01", partnerId: "GROUP-B", totalAmount: 50, paymentMethod: "131", entries: [] }
  ];
  ctx.document.getElementById("debt-period-filter").value = "custom";
  ctx.document.getElementById("debt-start-date").value = "2026-09-01";
  ctx.document.getElementById("debt-end-date").value = "2026-09-30";
  ctx.viewLedgerByIds(["GROUP-A", "GROUP-B"], "Group");
  ctx.switchPartnerLedgerTab("orders");
  const html = ctx.document.getElementById("partner-ledger-orders-body").children.map(row => row.innerHTML).join("");
  assert.ok(html.includes("BH-A") && html.includes("BH-B"), "group Orders includes every member ID");
  assert.ok(!html.includes("BH-OLD"), "group Orders respects ledger period");
  assert.equal(ctx.calculatePartnerDebts().find(d => d.id === "GROUP-A").supplierReceivable, 0);
}

function testOrphan331ExportPreservesCreditDirection() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.vouchers = [{ id: "NK-ORPHAN", type: "purchase", partnerId: "OLD-NCC", date: "2026-09-01",
    entries: [{ debit: "156", credit: "331", amount: 100 }] }];
  assert.equal(ctx.calculatePartnerDebts()[0].closingCredit, 100);
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "xlsx.full.min.js"), "utf8"), ctx);
  const xlsx = ctx.XLSX;
  let exported;
  ctx.XLSX = { ...xlsx, writeFile: wb => { exported = wb; } };
  ctx.getLocalDateString = () => "2026-09-04";
  ctx.dateStrToSerial = value => Date.parse(value) / 86400000 + 25569;
  ctx.exportDebtsToExcelDetailed();
  assert.ok(exported);
  const row = xlsx.utils.sheet_to_json(exported.Sheets["Chi tiet cong no"], { header: 1 })
    .find(values => values[1] === "NK-ORPHAN");
  assert.deepStrictEqual(Array.from(row.slice(4, 6)), [0, 100], "orphan purchase keeps credit331 direction in export");
  const total = xlsx.utils.sheet_to_json(exported.Sheets["Chi tiet cong no"], { header: 1 }).find(values => String(values[2]).includes("không bù trừ"));
  assert.deepStrictEqual(Array.from(total.slice(6, 8)), [0, 100], "orphan closing credit retained in export totals");
  ctx.state.vouchers.push({ id: "BH-ORPHAN", type: "sales", partnerId: "OLD-KH", date: "2026-09-01",
    entries: [{ debit: "131", credit: "511", amount: 150 }] });
  const mixed = ctx.calculatePartnerDebts()[0];
  assert.equal(mixed.debitTrans, 150);
  assert.equal(mixed.creditTrans, 100);
  assert.equal(mixed.closingDebit, 150, "unrelated orphan customer receivable is not offset");
  assert.equal(mixed.closingCredit, 100, "unrelated orphan supplier payable is not offset");
}

function testSupplierReceivableKpisDoNotOverlap() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.partners = [{ id: "BOTH", type: "supplier", name: "Both" }, { id: "NCC", type: "supplier", name: "Supplier" }];
  ctx.state.vouchers = [
    { id: "BH", type: "sales", partnerId: "BOTH", entries: [{ debit: "131", credit: "511", amount: 100 }] },
    { id: "PC1", type: "payment", partnerId: "BOTH", entries: [{ debit: "331", credit: "111", amount: 50 }] },
    { id: "PC2", type: "payment", partnerId: "NCC", entries: [{ debit: "331", credit: "111", amount: 20 }] }
  ];
  ctx.renderDebtOverview(ctx.calculatePartnerDebts());
  const html = ctx.document.getElementById("debt-overview-kpis").innerHTML;
  const values = Array.from(html.matchAll(/kpi-value font-numeric">([^<]+)</g), match => Number(match[1]));
  assert.equal(values[0], 100, "main receivable holds only the 131 side of the dual-role partner");
  assert.equal(values[4], 50 + 20, "supplier prepayments (Dư Nợ 331) of both partners, each amount counted once");
}

function testGroupedViewKeepsSuppliersOutOfCustomerGroups() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.state.partners = [
    { id: "KH-A1", name: "Cô Loan (KH68T5R)", type: "retail" },
    { id: "KH-A2", name: "Cô Loan", type: "retail" },
    { id: "NCC-A", name: "Cô Loan", type: "supplier" }
  ];
  ctx.state.vouchers = [
    { id: "BH1", type: "sales", date: "2026-01-01", partnerId: "KH-A1", entries: [{ debit: "131", credit: "511", amount: 500 }] },
    { id: "PT1", type: "receipt", date: "2026-01-02", partnerId: "KH-A2", entries: [{ debit: "111", credit: "131", amount: 200 }] },
    { id: "NK1", type: "purchase", date: "2026-01-03", partnerId: "NCC-A", entries: [{ debit: "156", credit: "331", amount: 300 }] },
    { id: "BH9", type: "sales", date: "2026-01-04", partnerId: "GONE", entries: [{ debit: "131", credit: "511", amount: 9 }] }
  ];
  const groups = ctx.calculatePartnerDebtsGrouped();
  const customer = groups.find(g => g.primaryType === "customer");
  const supplier = groups.find(g => g.primaryType === "supplier");
  assert.deepEqual(Array.from(customer.childIds).sort(), ["KH-A1", "KH-A2"], "split customer codes are grouped together");
  assert.equal(customer.closingDebit, 300, "customer codes net on 131 only");
  assert.equal(customer.closingCredit, 0, "supplier payable is not netted into the customer group");
  assert.deepEqual(Array.from(supplier.childIds), ["NCC-A"]);
  assert.equal(supplier.closingCredit, 300);
  assert.ok(!groups.some(g => g.childIds.includes("__UNMATCHED__")), "unmatched bucket is not a group");

  const opened = [];
  ctx.openModal = id => opened.push(id);
  ctx.switchPartnerLedgerTab = () => {};
  vm.runInContext("filteredDebtsGroupedList = __groups; renderDebtsGroupedTable();", Object.assign(ctx, { __groups: groups }));
  const tbody = ctx.document.getElementById("debts-by-partner-body");
  const rowHtml = tbody.children.map(c => c.innerHTML).join("");
  assert.ok(/viewGroupedPartnerLedgerAt\(\d+\)/.test(rowHtml), "grouped rows open the ledger by row index, not by an inlined name");
  assert.ok(!rowHtml.includes("decodeURIComponent"), "no partner name inlined into onclick");
  const customerIndex = vm.runInContext("debtsGroupedRowsForClick.findIndex(g => g.primaryType === 'customer')", ctx);
  ctx.viewGroupedPartnerLedgerAt(customerIndex);
  assert.deepEqual(ctx.getActiveLedgerPartners().map(p => p.id).sort(), ["KH-A1", "KH-A2"], "export/notice use the codes of the ledger on screen");
}

function testLedgerMatchesListForUndatedAndBadAmounts() {
  const ctx = loadDebtModule();
  const partner = { id: "KH-ND", name: "Khách thiếu ngày", type: "retail" };
  ctx.state.partners = [partner];
  ctx.state.vouchers = [
    { id: "BH-ND", type: "sales", partnerId: "KH-ND", entries: [{ debit: "131", credit: "511", amount: 100 }] },
    { id: "BH-BAD", type: "sales", date: "2026-02-01", partnerId: "KH-ND", entries: [{ debit: "131", credit: "511", amount: "1,000" }] }
  ];
  const row = ctx.calculatePartnerDebts("2026-01-01", "2026-12-31").find(d => d.id === "KH-ND");
  const ledger = ctx.calculatePartnerDebtLedger([partner], "2026-01-01", "2026-12-31", "customer");
  assert.equal(ledger.openingVal, row.openingDebit - row.openingCredit, "undated voucher is not also counted in the opening");
  assert.equal(ledger.closingVal, row.closingDebit - row.closingCredit, "ledger closing equals list closing");
  assert.ok(Number.isFinite(ledger.closingVal), "non-numeric amount does not turn the ledger into NaN");
}

function testDetailedExportResolvesPartnerLikeTheList() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "KH01", name: "Khách 01", type: "retail" }];
  ctx.state.vouchers = [
    { id: "BH-SP", type: "sales", date: "2026-01-02", partnerId: " KH01 ", entries: [{ debit: "131", credit: "511", amount: 250 }] }
  ];
  const row = ctx.calculatePartnerDebts().find(d => d.id === "KH01");
  assert.equal(row.closingDebit, 250, "list resolves the padded partnerId");
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "xlsx.full.min.js"), "utf8"), ctx);
  const realXLSX = ctx.XLSX;
  let exported;
  ctx.XLSX = { ...realXLSX, writeFile: workbook => { exported = workbook; } };
  ctx.getLocalDateString = () => "2026-09-04";
  ctx.dateStrToSerial = value => Date.parse(value) / 86400000 + 25569;
  ctx.exportDebtsToExcelDetailed();
  const rows = realXLSX.utils.sheet_to_json(exported.Sheets["Chi tiet cong no"], { header: 1 });
  assert.ok(rows.some(values => values[1] === "BH-SP"), "detailed export lists the voucher under KH01 like the summary");
}

function testCompanyDetailSheetTotalIsDebtMovement() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "CT01", name: "Công trình 01", type: "project", parentId: "DN01", address: "Số 1" }];
  ctx.state.products = [{ id: "SP1", name: "Ống", unit: "m" }];
  ctx.state.vouchers = [
    { id: "BH1", type: "sales", date: "2026-01-02", partnerId: "CT01", items: [{ productId: "SP1", qty: 10, price: 100, discount: 10 }],
      entries: [{ debit: "131", credit: "511", amount: 900 }, { debit: "131", credit: "3331", amount: 90 }] },
    { id: "PT1", type: "receipt", date: "2026-01-05", partnerId: "CT01", amount: 990, entries: [{ debit: "111", credit: "131", amount: 990 }] },
    { id: "BH2", type: "sales", date: "2026-01-06", partnerId: "CT01", paymentMethod: "111", items: [{ productId: "SP1", qty: 1, price: 50 }],
      entries: [{ debit: "111", credit: "511", amount: 50 }] }
  ];
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "xlsx.full.min.js"), "utf8"), ctx);
  const realXLSX = ctx.XLSX;
  let exported;
  ctx.XLSX = { ...realXLSX, writeFile: workbook => { exported = workbook; } };
  ctx.getLocalDateString = () => "2026-09-04";
  ctx.getVoucherLineGrossAmount = item => (Number(item.qty) || 0) * (Number(item.price) || 0);
  ctx.getVoucherLineNetAmount = item => Math.round(ctx.getVoucherLineGrossAmount(item) * (1 - (Number(item.discount) || 0) / 100));
  ctx.exportCompanyToExcel("Công ty 01", ["CT01"]);
  assert.ok(exported, "company workbook written");
  const detail = exported.SheetNames.map(n => realXLSX.utils.sheet_to_json(exported.Sheets[n], { header: 1 }))
    .find(rows => rows.some(r => String(r[0] || "").startsWith("PHÁT SINH CÔNG NỢ")));
  assert.ok(detail, "detail sheet has the debt-movement total row");
  const itemRow = detail.find(r => r[2] === "BH1" && r[4] === "Ống");
  assert.equal(itemRow[9], 900, "Thành tiền is after the %CK shown next to it");
  const total = detail.find(r => String(r[0] || "").startsWith("PHÁT SINH CÔNG NỢ"));
  assert.equal(total[9], 0, "sale 990 (incl. VAT) − receipt 990; cash sale adds nothing");
}

// Bản live 3.9.1: công ty có 6 mã nhưng file chỉ có 3 sheet, vì công trình không có chứng từ trong kỳ bị bỏ qua.
function loadDebtModuleWithXlsx() {
  const ctx = loadDebtModule();
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "xlsx.full.min.js"), "utf8"), ctx);
  const realXLSX = ctx.XLSX;
  const written = [];
  ctx.XLSX = { ...realXLSX, writeFile: workbook => { written.push(workbook); } };
  ctx.getLocalDateString = () => "2026-09-04";
  ctx.dateStrToSerial = value => Date.parse(value) / 86400000 + 25569;
  ctx.getVoucherLineNetAmount = item => (Number(item.qty) || 0) * (Number(item.price) || 0);
  return { ctx, realXLSX, written };
}

function testCompanyExportHasOneSheetPerListedProject() {
  const { ctx, realXLSX, written } = loadDebtModuleWithXlsx();
  ctx.state.partners = [
    { id: "DN01", name: "Công ty 01", type: "enterprise", address: "Số 9" },
    { id: "CT01", name: "Công trình 01", type: "project", parentId: "DN01", address: "Số 1" },
    { id: "CT02", name: "Công trình 02", type: "project", parentId: "DN01", address: "Số 2" },
    { id: "CT03", name: "Công trình 03", type: "project", parentId: "DN01" }
  ];
  ctx.state.partnerOpeningBalances = { CT02: { debit: 700, credit: 0 } };
  ctx.state.vouchers = [
    { id: "BH1", type: "sales", date: "2026-01-02", partnerId: "CT01", items: [{ productId: "SP1", qty: 1, price: 100 }],
      entries: [{ debit: "131", credit: "511", amount: 100 }] }
  ];
  const group = ctx.buildCompanyGroupedList(ctx.calculatePartnerDebts())[0];
  assert.equal(group.childIds.length, 4, "the screen lists four codes");
  ctx.exportCompanyToExcel(group.displayName, group.childIds);
  const wb = written[0];
  assert.deepEqual([...wb.SheetNames], ["Tổng hợp", "Số 1", "Số 2", "Công trình 03", "Số 9"], "summary plus one sheet for every listed code");
  const empty = realXLSX.utils.sheet_to_json(wb.Sheets["Số 2"], { header: 1 });
  assert.ok(empty.some(r => String(r[0] || "").includes("Không có chứng từ")), "an idle project says so instead of disappearing");
  assert.equal(empty.find(r => String(r[0] || "").startsWith("PHÁT SINH CÔNG NỢ"))[9], 0);
  const summary = realXLSX.utils.sheet_to_json(wb.Sheets["Tổng hợp"], { header: 1 });
  assert.equal(summary.find(r => r[1] === "Công trình 02")[8], 700, "the idle project keeps its balance in the summary");
}

// Excel coi "Số 1 Lê Lợi" và "SỐ 1 LÊ LỢI" là cùng một tên sheet và báo file hỏng.
function testCompanySheetNamesAreUniqueForExcel() {
  const { ctx, written } = loadDebtModuleWithXlsx();
  const long = "Số 125 đường Nguyễn Thị Minh Khai nối dài";
  const addresses = ["Số 1 Lê Lợi", "SỐ 1 LÊ LỢI", "số 1 lê lợi", "TỔNG HỢP", "'Hẻm 2'", long, long.toUpperCase()];
  ctx.state.partners = addresses.map((address, i) => ({ id: `CT${i}`, name: `Công trình ${i}`, type: "project", address }));
  ctx.exportCompanyToExcel("Công ty 01", ctx.state.partners.map(p => p.id));
  const names = [...written[0].SheetNames];
  assert.equal(names.length, addresses.length + 1);
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, names.length, `no names that differ only by case: ${names.join(" | ")}`);
  names.forEach(n => assert.ok(n.length > 0 && n.length <= 31 && !/^'|'$/.test(n), `valid Excel sheet name: ${n}`));
}

// Sổ thật có khoảng 9.500 đối tác và 10.000 chứng từ: quét lại mọi chứng từ cho từng đối tác làm app đứng khoảng 17 giây.
function testDetailedExportReadsEachVoucherOnce() {
  const { ctx, written } = loadDebtModuleWithXlsx();
  ctx.state.partners = Array.from({ length: 50 }, (_, i) => ({ id: `KH${i}`, name: `Khách ${i}`, type: "retail" }));
  ctx.state.vouchers = Array.from({ length: 40 }, (_, i) => (
    { id: `BH${i}`, type: "sales", date: "2026-01-02", partnerId: `KH${i}`, entries: [{ debit: "131", credit: "511", amount: 10 }] }));
  const createResolver = ctx.createVoucherPartnerResolver;
  let calls = 0;
  ctx.createVoucherPartnerResolver = partners => {
    const resolve = createResolver(partners);
    return v => { calls += 1; return resolve(v); };
  };
  ctx.exportDebtsToExcelDetailed();
  assert.equal(written.length, 1);
  assert.ok(calls <= 40, `each voucher is assigned once, not once per partner (${calls} lookups)`);
}

function testDualRoleLedgerShowsBothSidesLikeTheList() {
  const ctx = loadDebtModule();
  const partner = { id: "BOTH1", name: "Hai chiều", type: "supplier" };
  const split = [{ id: "KH-S1", name: "Khách", type: "retail" }, { id: "KH-S2", name: "Khách", type: "retail" }];
  ctx.state.partners = [partner, ...split];
  ctx.state.vouchers = [
    { id: "BH1", type: "sales", date: "2026-01-02", partnerId: "BOTH1", entries: [{ debit: "131", credit: "511", amount: 100 }] },
    { id: "NK1", type: "purchase", date: "2026-01-03", partnerId: "BOTH1", entries: [{ debit: "156", credit: "331", amount: 300 }] },
    { id: "BH2", type: "sales", date: "2026-01-02", partnerId: "KH-S1", entries: [{ debit: "131", credit: "511", amount: 400 }] },
    { id: "PT2", type: "receipt", date: "2026-01-04", partnerId: "KH-S2", entries: [{ debit: "111", credit: "131", amount: 400 }] }
  ];
  const row = ctx.calculatePartnerDebts().find(d => d.id === "BOTH1");
  assert.equal(row.closingDebit, 100);
  assert.equal(row.closingCredit, 300);
  const ledger = ctx.calculatePartnerDebtLedger([partner], "", "", "supplier");
  assert.deepEqual({ ...ledger.closingBothSides }, { debit: 100, credit: 300 }, "ledger keeps both sides like the list row");
  assert.equal(ctx.formatLedgerClosingText(ledger), "100 (Nợ 131) / 300 (Có 331)");
  const splitLedger = ctx.calculatePartnerDebtLedger(split, "", "", "customer");
  assert.equal(splitLedger.closingBothSides, null, "split customer codes still net to one balance");
  assert.equal(ctx.formatLedgerClosingText(splitLedger), "0");
}

function testCompanyTabGroupsAndFilters() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.matchAdvancedQuery = (text, query) => !query || text.toLowerCase().includes(String(query).toLowerCase());
  ctx.state.partners = [
    { id: "DN1", name: "Công ty Một", type: "enterprise" },
    { id: "CT-A", name: "Nhà A", type: "project", parentId: "DN1" },
    { id: "CT-B", name: "Nhà B", type: "project", parentId: "DN1" },
    { id: "CT-X", name: "Công trình lẻ X", type: "project", parentId: "" },
    { id: "CT-Y", name: "Công trình lẻ Y", type: "project", parentId: "DN-GONE" }
  ];
  const sale = (id, pid, amt) => ({ id, type: "sales", date: "2026-01-02", partnerId: pid, entries: [{ debit: "131", credit: "511", amount: amt }] });
  ctx.state.vouchers = [
    sale("BH-A", "CT-A", 100),
    { id: "PT-B", type: "receipt", date: "2026-01-03", partnerId: "CT-B", entries: [{ debit: "111", credit: "131", amount: 30 }] },
    { id: "NK-A", type: "purchase", date: "2026-01-04", partnerId: "CT-A", entries: [{ debit: "156", credit: "331", amount: 40 }] },
    sale("BH-X", "CT-X", 10), sale("BH-Y", "CT-Y", 20)
  ];
  const rows = ctx.calculatePartnerDebts();
  const groups = ctx.buildCompanyGroupedList(rows.filter(d => ["project", "enterprise"].includes(d.declaredType || d.type)));
  const dn1 = groups.find(g => g.key === "DN1");
  assert.equal(dn1.closingDebit, 70, "projects net on 131: 100 − 30");
  assert.equal(dn1.closingCredit, 40, "the 331 payable stays on its own side");
  assert.ok(groups.find(g => g.key === "unassigned:CT-X") && groups.find(g => g.key === "unassigned:CT-Y"),
    "parentless and dead-parent projects are separate debtors, not one 'chưa xác định' sum");

  ctx.document.getElementById("debt-search-input").value = "Công ty Một";
  ctx.renderDebtsCompanyGroupedTable = () => {}; // table rendering is not under test here
  vm.runInContext("currentDebtsViewTab = 'company'; filterDebts();", ctx);
  const shown = vm.runInContext("filteredCompanyGroupedList", ctx);
  assert.equal(shown.length, 1);
  assert.deepEqual(Array.from(shown[0].childIds).sort(), ["CT-A", "CT-B", "DN1"], "searching the company keeps all its projects");

  assert.equal(ctx.pickLedgerAddressee([ctx.state.partners[1]], ctx.state.partners[0]).id, "CT-A", "single code on screen is the addressee");
  assert.equal(ctx.pickLedgerAddressee(ctx.state.partners.slice(0, 3), ctx.state.partners[1]).id, "DN1", "company ledger is addressed to the enterprise");
}

function testResolverMatchesCodesIgnoringCase() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "001HOQUYLY(MÙI)", name: "Khách", type: "retail" }];
  ctx.state.vouchers = [{ id: "BH1", type: "sales", date: "2026-01-02", partnerId: "001HOQUYLY(Mùi)", entries: [{ debit: "131", credit: "511", amount: 70 }] }];
  const row = ctx.calculatePartnerDebts().find(d => d.id === "001HOQUYLY(MÙI)");
  assert.equal(row.closingDebit, 70, "a voucher still carrying the old mixed-case code belongs to the upper-case partner");
}

function testDebtListsSortByBalance() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  ctx.matchAdvancedQuery = () => true;
  ctx.state.partners = [
    { id: "A", name: "Nhỏ", type: "retail" }, { id: "B", name: "Lớn", type: "retail" }, { id: "C", name: "Trả thừa", type: "retail" }, { id: "Z", name: "Rỗng", type: "retail" }
  ];
  const sale = (id, pid, amt) => ({ id, type: "sales", date: "2026-01-02", partnerId: pid, entries: [{ debit: "131", credit: "511", amount: amt }] });
  ctx.state.vouchers = [sale("1", "A", 10), sale("2", "B", 500),
    { id: "3", type: "receipt", date: "2026-01-02", partnerId: "C", entries: [{ debit: "111", credit: "131", amount: 80 }] }];
  ctx.document.getElementById("debt-active-only-filter").checked = true;
  ctx.renderDebtsTable = () => {};
  vm.runInContext("currentDebtsViewTab = 'project'; filterDebts();", ctx);
  assert.deepEqual(vm.runInContext("filteredDebtsList.map(d => d.id)", ctx), ["B", "C", "A"], "largest balance first, zero balances hidden");
}

function testLedgerRunningBalanceColumn() {
  const ctx = loadDebtModule();
  installDebtTestDOM(ctx);
  const tbody = ctx.document.getElementById("ledger-test");
  const row = () => { const tr = ctx.document.createElement("tr"); for (let i = 0; i < 6; i++) tr.appendChild(ctx.document.createElement("td")); return tr; };
  tbody.appendChild(row()); tbody.appendChild(row());
  ctx.appendLedgerBalanceColumn(tbody, [{ debit: 100, credit: 0 }, { debit: 0, credit: 250 }], 50, "customer");
  assert.equal(tbody.children[0].children[6].textContent, "150");
  assert.equal(tbody.children[1].children[6].textContent, "100 (Có)", "running balance crosses to the credit side");
  assert.ok(tbody.children[2].innerHTML.includes("Cộng phát sinh"), "totals row appended");
  assert.ok(tbody.children[2].innerHTML.includes(">100<") && tbody.children[2].innerHTML.includes(">250<"));
  const sup = ctx.document.getElementById("ledger-test-2");
  sup.appendChild(row());
  ctx.appendLedgerBalanceColumn(sup, [{ debit: 0, credit: 300 }], 0, "supplier");
  assert.equal(sup.children[0].children[6].textContent, "300", "supplier ledger runs on the credit side without a side label");
}

function testFifoReceiptAllocatesSales() {
  const ctx = loadAccountingFifo();
  ctx.state.vouchers = [
    {
      id: "HD1", type: "sales", date: "2026-01-01", partnerId: "KH01", paymentMethod: "131",
      items: [{ productId: "P1", qty: 1, price: 1000000, amount: 1000000 }],
      taxRate: 0, isImported: false
    },
    {
      id: "PT1", type: "receipt", date: "2026-01-10", partnerId: "KH01", amount: 400000,
      paymentMethod: "111", isImported: false, entries: []
    }
  ];
  ctx.recalculateAccounting(false);
  const sale = ctx.state.vouchers.find(v => v.id === "HD1");
  assert.equal(sale.remainingDebt, 600000, "receipt reduces sales remainingDebt via FIFO");

  // Thu nốt phần còn lại → remainingDebt phải về 0
  ctx.state.vouchers.push({
    id: "PT2", type: "receipt", date: "2026-01-20", partnerId: "KH01", amount: 600000,
    paymentMethod: "111", isImported: false, entries: []
  });
  ctx.recalculateAccounting(false);
  assert.equal(sale.remainingDebt, 0, "full settlement zeroes remainingDebt");
}

function testResolvePartnerCreatesAndRegisters() {
  const ctx = loadExcelIntegration([{ id: "KH_LONG", name: "Anh Long Quận 7", type: "retail" }]);

  // Free-text mới → tạo và ĐĂNG KÝ vào state.partners (Bug B)
  const created = ctx.resolvePartner("Anh Bảy Xây Dựng");
  assert.ok(created && created.id, "free-text partner is created");
  assert.ok(ctx.state.partners.some(p => p.id === created.id), "created partner registered in state.partners");
  assert.equal(created.type, "retail", "default auto-create type is retail");

  // Gọi lại cùng tên → trả về đúng đối tác cũ, không tạo trùng
  const again = ctx.resolvePartner("Anh Bảy Xây Dựng");
  assert.equal(again.id, created.id, "second resolve returns same partner, no duplicate");

  // Ngữ cảnh NCC truyền type supplier
  const supplier = ctx.resolvePartner("NCC Xi Măng Hà Tiên", "supplier");
  assert.equal(supplier.type, "supplier", "supplier context creates supplier-typed partner");

  // Bug E: KHÔNG fuzzy substring — "Long" không được gán vào "Anh Long Quận 7"
  const notFuzzy = ctx.resolvePartner("Long");
  assert.notEqual(notFuzzy.id, "KH_LONG", "substring input must not fuzzy-match existing partner");
}

function testRetailPeriodImportDoesNotForceCash() {
  const ctx = loadExcelIntegration([]);
  assert.equal(
    ctx.inferImportedPaymentMethod("sales", "Bán hàng", "Bán Lẻ T06/2026"),
    "131",
    "period retail partner name must not force a credit sale to cash"
  );
  assert.equal(
    ctx.inferImportedPaymentMethod("sales", "Thu TIỀN MẶT", "Bán Lẻ T06/2026"),
    "111",
    "explicit cash description remains cash"
  );
  assert.equal(ctx.inferImportedPaymentMethod("purchase", "Nhập hàng", "Bán Lẻ T06/2026"), "331");
  assert.equal(ctx.inferImportedPaymentMethod("receipt", "Thu nợ", "Bán Lẻ T06/2026"), "111");
}

function testGetPartnerForVoucherStrict() {
  const ctx = loadUtils([{ id: "P1", name: "Nhà máy ABCD Việt Nam", type: "supplier" }]);
  const voucher = { partnerId: "KH mới (ABCD)", partnerName: "" };

  // Chế độ mặc định (hiển thị/tra cứu): fuzzy substring vẫn tìm ra P1
  const fuzzy = ctx.getPartnerForVoucher(voucher);
  assert.ok(fuzzy && fuzzy.id === "P1", "display lookup keeps fuzzy fallback");

  // Chế độ strict (dùng khi GHI đè partnerId): không chấp nhận fuzzy match
  const strict = ctx.getPartnerForVoucher(voucher, { strict: true });
  assert.equal(strict, null, "strict mode rejects fuzzy substring match (Bug E)");

  // Strict vẫn chấp nhận khớp chính xác theo ID
  const exact = ctx.getPartnerForVoucher({ partnerId: "P1" }, { strict: true });
  assert.ok(exact && exact.id === "P1", "strict mode accepts exact ID match");
}

function testOpeningBalanceTimestampMerge() {
  const ctx = loadCloudSync();
  const merge = ctx.cloudSyncMergeMetadata;
  assert.equal(typeof merge, "function", "cloudSyncMergeMetadata should exist");

  const localState = {
    _lastModified: 1000, // local snapshot cũ hơn cloud ở mức document
    partnerOpeningBalances: {
      P_LOCAL_NEWER: { debit: 500, credit: 0 },
      P_CLOUD_NEWER: { debit: 1, credit: 0 },
      P_LEGACY: { debit: 77, credit: 0 }
    },
    partnerOpeningBalanceTs: { P_LOCAL_NEWER: 5000, P_CLOUD_NEWER: 1000 }
  };
  const cloudState = {
    _lastModified: 2000,
    partnerOpeningBalances: {
      P_LOCAL_NEWER: { debit: 100, credit: 0 },
      P_CLOUD_NEWER: { debit: 2, credit: 0 },
      P_LEGACY: { debit: 88, credit: 0 },
      P_CLOUD_ONLY: { debit: 9, credit: 0 }
    },
    partnerOpeningBalanceTs: { P_LOCAL_NEWER: 3000, P_CLOUD_NEWER: 4000 }
  };

  const merged = merge(localState, cloudState);
  const ob = merged.partnerOpeningBalances;
  // Sửa local mới hơn per-key phải thắng dù cloud _lastModified doc-level mới hơn (Gap 2)
  assert.equal(ob.P_LOCAL_NEWER.debit, 500, "newer local per-key edit survives stale cloud pull");
  assert.equal(ob.P_CLOUD_NEWER.debit, 2, "newer cloud per-key edit wins");
  // Migration: key cũ chưa có timestamp (định dạng cũ) vẫn được giữ, không mất
  assert.ok(ob.P_LEGACY, "legacy un-timestamped key survives merge");
  assert.ok(ob.P_CLOUD_ONLY && ob.P_CLOUD_ONLY.debit === 9, "cloud-only key is kept");
  // Sidecar timestamps được giữ lại cho lần merge sau
  assert.equal(merged.partnerOpeningBalanceTs.P_LOCAL_NEWER, 5000, "winning local ts preserved");
  assert.equal(merged.partnerOpeningBalanceTs.P_CLOUD_NEWER, 4000, "winning cloud ts preserved");
  const deletion = { partnerOpeningBalances:{}, partnerOpeningBalanceTs:{OLD:9000} };
  const carried = merge(deletion, {partnerOpeningBalances:{}, partnerOpeningBalanceTs:{}});
  const oldStation = {partnerOpeningBalances:{OLD:{debit:500,credit:0}}, partnerOpeningBalanceTs:{OLD:1000}};
  assert.equal(carried.partnerOpeningBalanceTs.OLD, 9000, 'opening deletion version survives an empty intermediate snapshot');
  assert.equal(merge(carried, oldStation).partnerOpeningBalances.OLD, undefined, 'stale station cannot resurrect a merged opening');
}

function testDebtAdjustmentPreserved() {
  const ctx = loadAccountingFifo();
  ctx.state.vouchers = [
    {
      id: "HD1", type: "sales", date: "2026-01-01", partnerId: "KH01", paymentMethod: "131",
      items: [{ productId: "P1", qty: 1, price: 1000000, amount: 1000000 }],
      taxRate: 0, isImported: false, debtAdjustment: -200000
    }
  ];
  ctx.recalculateAccounting(false);
  const sale = ctx.state.vouchers.find(v => v.id === "HD1");
  assert.equal(sale.remainingDebt, 800000, "manual debtAdjustment delta applied after FIFO");
}

function testTT133PurchaseReturnVat() {
  const ctx = loadAccountingFifo();
  ctx.state.accountingStandard = "TT133";
  ctx.state.vouchers = [
    {
      id: "NK1", type: "purchase", date: "2026-01-01", partnerId: "NCC01", paymentMethod: "331",
      items: [{ productId: "P1", qty: 1, price: 1000000, amount: 1000000 }],
      taxRate: 10, isImported: false
    },
    {
      id: "XT1", type: "purchase_return", date: "2026-01-05", partnerId: "NCC01", paymentMethod: "331",
      items: [{ productId: "P1", qty: 1, price: 1000000, amount: 1000000 }],
      taxRate: 10, isImported: false
    }
  ];
  ctx.recalculateAccounting(false);
  const ret = ctx.state.vouchers.find(v => v.id === "XT1");
  const vatEntry = ret.entries.find(e => e.amount === 100000 && e.debit && e.debit.startsWith("331"));
  assert.ok(vatEntry, "TT133 purchase return debits 331 for VAT portion");

  // Trả toàn bộ hàng → TK 331 phải về 0 (tổng Nợ 331 = tổng Có 331)
  let debit331 = 0, credit331 = 0;
  ctx.state.vouchers.forEach(v => (v.entries || []).forEach(e => {
    if (e.debit && String(e.debit).startsWith("331")) debit331 += e.amount;
    if (e.credit && String(e.credit).startsWith("331")) credit331 += e.amount;
  }));
  assert.equal(debit331, credit331, "full purchase return nets 331 to zero under TT133");
}

function testSupplierOverpaymentShowsAsReceivable() {
  const ctx = loadDebtModule();
  ctx.state.partners = [{ id: "NCC01", name: "NCC Sơn", type: "supplier" }];
  ctx.state.vouchers = [
    {
      id: "NK1", type: "purchase", date: "2026-01-01", partnerId: "NCC01",
      entries: [{ debit: "156", credit: "331", amount: 500000 }]
    },
    {
      id: "PC1", type: "payment", date: "2026-01-05", partnerId: "NCC01",
      entries: [{ debit: "331", credit: "111", amount: 700000 }]
    }
  ];
  const debts = ctx.calculatePartnerDebts();
  const ncc = debts.find(d => d.id === "NCC01");
  assert.equal(ncc.closingCredit, 0, "no payable left after overpayment");
  assert.equal(ncc.closingDebit, 200000, "supplier overpayment surfaces as receivable (closingDebit)");
}

async function runAll() {
  testBothAccountsPerPartner();
  testDebtNoticeUsesSameLedgerAsOverview();
  testMatchedVoucherWithoutEntriesUsesFallback();
  testUnmatchedPartnerBucket();
  testUnmatchedEmptyEntriesFallback();
  testDualRoleBothType();
  testFallbackDoesNotDeductPaymentsTwice();
  testSupplierSalesVisibleInCustomerDebtTab();
  testOrphanOpeningBalancesRemainUnverified();
  testMissingPartnerDebtAppearsInUnmatchedOrders();
  testOverviewAndDetailedExportKeepUnmatchedDebt();
  testGroupedOrdersUseEveryPartnerAndDateRange();
  testOrphan331ExportPreservesCreditDirection();
  testSupplierReceivableKpisDoNotOverlap();
  testGroupedViewKeepsSuppliersOutOfCustomerGroups();
  testLedgerMatchesListForUndatedAndBadAmounts();
  testDetailedExportResolvesPartnerLikeTheList();
  testCompanyDetailSheetTotalIsDebtMovement();
  testCompanyExportHasOneSheetPerListedProject();
  testCompanySheetNamesAreUniqueForExcel();
  testDetailedExportReadsEachVoucherOnce();
  testDualRoleLedgerShowsBothSidesLikeTheList();
  testCompanyTabGroupsAndFilters();
  testResolverMatchesCodesIgnoringCase();
  testDebtListsSortByBalance();
  testLedgerRunningBalanceColumn();
  testSupplierOverpaymentShowsAsReceivable();
  testFifoReceiptAllocatesSales();
  testDebtAdjustmentPreserved();
  testTT133PurchaseReturnVat();
  testRetailPeriodImportDoesNotForceCash();
  testResolvePartnerCreatesAndRegisters();
  testGetPartnerForVoucherStrict();
  testOpeningBalanceTimestampMerge();
  console.log("debt-tests.js: all tests passed");
}

runAll().catch(err => {
  console.error("debt-tests.js FAILED:", err);
  process.exit(1);
});
