// Pure helpers, partner/product identity and state diff run in plain node: no window, no document, no global `state`.
// Expected values are worked out by hand from the rules in each function, not captured from a run.
const assert = require("assert");

const core = require("../js/core/utils-core.js");
// Same load order as index.html: partner-identity and the engine look these up by name when they run.
Object.assign(globalThis, { removeAccents: core.removeAccents, findPartnerForVoucher: core.findPartnerForVoucher });
const identity = require("../js/core/partner-identity.js");
const { mergePartnerRecordsInState } = require("../js/core/partner-merge.js");
const products = require("../js/core/product-identity.js");
const { dedupeProductCatalogOnState } = require("../js/core/product-case-dedupe.js");
const diff = require("../js/core/state-diff.js");
const { createStateVoucherPartnerResolver } = require("../js/core/accounting-engine.js");

const NBSP = " ";

function testRunsWithoutBrowserGlobals() {
  assert.strictEqual(typeof window, "undefined");
  assert.strictEqual(typeof document, "undefined");
  assert.strictEqual(typeof state, "undefined");
}

function testSafeParseFloat() {
  const cases = [
    ["1.234,56", 1234.56],     // Vietnamese: dot thousands, comma decimal
    ["1,234.56", 1234.56],     // international
    ["1,000", 1000],           // one comma + exactly 3 digits = thousands
    ["1,5", 1.5],              // one comma + other digit count = decimal
    ["1,2,3", 123],            // several commas = thousands
    ["1.234.567", 1234567],    // several dots = thousands
    ["-1.234.567", -1234567],
    ["  -12,5 ", -12.5],
    ["12.5", 12.5],
    ["-0,75", -0.75],
    ["", 0], [null, 0], [undefined, 0], ["   ", 0], ["abc", 0],
    [7, 7], [-3.25, -3.25]
  ];
  cases.forEach(([input, expected]) => assert.strictEqual(core.safeParseFloat(input), expected, `safeParseFloat(${JSON.stringify(input)})`));
}

function testMoneyFormatting() {
  assert.strictEqual(core.formatVND(1234567), `1.234.567${NBSP}₫`);
  assert.strictEqual(core.formatVND(-1234567), `-1.234.567${NBSP}₫`);
  assert.strictEqual(core.formatVND(-1234.5), `-1.235${NBSP}₫`, "VND has no decimals; half rounds away from zero");
  assert.strictEqual(core.formatVND(NaN), `0${NBSP}₫`);
  assert.strictEqual(core.formatVND(undefined), `0${NBSP}₫`);
  assert.strictEqual(core.formatVNDNoSymbol(1234567.6), "1.234.568");
  assert.strictEqual(core.formatVNDNoSymbol(-5000), "-5.000");
  assert.strictEqual(core.formatVNDNoSymbol(null), "0");
}

function testNumberToVietnameseWords() {
  const w = core.numberToVietnameseWords;
  assert.strictEqual(w(0), "Không đồng.");
  assert.strictEqual(w(0.4), "Không đồng.", "rounded before reading");
  assert.strictEqual(w(15), "Mười lăm đồng chẵn.");
  assert.strictEqual(w(21), "Hai mươi mốt đồng chẵn.");
  assert.strictEqual(w(25), "Hai mươi lăm đồng chẵn.");
  assert.strictEqual(w(105), "Một trăm linh năm đồng chẵn.");
  assert.strictEqual(w(1000001), "Một triệu không trăm một đồng chẵn.");
  assert.strictEqual(w(1000000000), "Một tỷ đồng chẵn.");
  assert.strictEqual(w(-1500000), "Âm một triệu năm trăm nghìn đồng chẵn.");
}

function testDates() {
  assert.strictEqual(core.formatDateDisplay("2026-12-31"), "31/12/2026");
  assert.strictEqual(core.formatDateDisplay("2026-01-01T10:00:00"), "01/01/2026");
  assert.strictEqual(core.formatDateDisplay("1/2/2026"), "01/02/2026");
  assert.strictEqual(core.formatDateDisplay("28-02-2025"), "28/02/2025");
  assert.strictEqual(core.formatDateDisplay(new Date(2024, 1, 29)), "29/02/2024");
  assert.strictEqual(core.formatDateDisplay(new Date("not a date")), "");
  assert.strictEqual(core.formatDateDisplay(""), "");
  assert.strictEqual(core.formatDateDisplay("Q4/2026"), "Q4/2026", "unknown shapes pass through");

  assert.strictEqual(core.getLocalDateString(new Date(2025, 11, 31, 23, 59, 59)), "2025-12-31", "local, not UTC, at year end");
  assert.strictEqual(core.getLocalDateString(new Date(2026, 0, 31, 0, 0, 0)), "2026-01-31");
  assert.strictEqual(core.getLocalDateString(new Date(2024, 1, 29)), "2024-02-29");
  assert.strictEqual(core.getLocalDateString("2026-03-01T00:00:00"), "2026-03-01");
  assert.strictEqual(core.getLocalDateString("garbage"), core.getLocalDateString(new Date()), "invalid input falls back to today");
}

function testText() {
  assert.strictEqual(core.removeAccents("Đặng Văn Ước"), "Dang Van Uoc");
  assert.strictEqual(core.removeAccents("Công ty Cổ phần Rạng Đông"), "Cong ty Co phan Rang Dong");
  assert.strictEqual(core.removeAccents(null), "");
  assert.strictEqual(core.matchStr("An Trưng", "an tr"), true);
  assert.strictEqual(core.matchStr("Đông Á", "dong a"), true);
  assert.strictEqual(core.matchStr("Bắc", "nam"), false);
  assert.strictEqual(core.matchStr("", "x"), false);
  assert.strictEqual(core.matchStr("abc", ""), true);

  assert.strictEqual(core.matchAdvancedQuery("Bóng đèn LED", "den led"), true, "phrase in order");
  assert.strictEqual(core.matchAdvancedQuery("Bóng đèn LED", "led den"), false, "single field keeps word order");
  assert.strictEqual(core.matchAdvancedQuery("Bóng đèn", "-bong"), false);
  assert.strictEqual(core.matchAdvancedQuery("Bóng đèn", "ống|đèn"), true);
  assert.strictEqual(core.matchAdvancedQuery("KH01\tCông ty An Trung", "an tr"), true);
  assert.strictEqual(core.matchAdvancedQuery("x", ">100k", 150000), true);
  assert.strictEqual(core.matchAdvancedQuery("x", "<=1m", 1000001), false);
  assert.strictEqual(core.matchAdvancedQuery("x", "100k-200k", 250000), false);
  assert.strictEqual(core.matchAdvancedQuery("x", "100k-200k", 200000), true);

  assert.strictEqual(core.escapeHtmlText(`<a href="x">Tom & 'Jerry'</a>`), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#039;Jerry&#039;&lt;/a&gt;");
  assert.strictEqual(core.escapeHtmlText(null), "");
  assert.strictEqual(core.escapeHtmlAttr(`O'Brien "x" \\`), `O\\'Brien &quot;x&quot; \\\\`);
  assert.strictEqual(core.escapeHtmlAttr(0), "0");
  assert.strictEqual(core.escapeHtmlAttr(null), "");

  assert.strictEqual(core.normalizePartnerCode(" mùi "), "MÙI");
  assert.strictEqual(core.normalizePartnerCode(null), "");
  assert.strictEqual(core.extractIdFromParentheses("Chị Hoa (37NGUYENBINH(CH))"), "37NGUYENBINH(CH)");
  assert.strictEqual(core.extractIdFromParentheses("(X)"), "X");
  assert.strictEqual(core.extractIdFromParentheses("A (B) c"), "");
  assert.strictEqual(core.extractIdFromParentheses(""), "");

  const sorted = ["KH10", "KH2", "kh1", null].sort(core.naturalCompare);
  assert.deepStrictEqual(sorted, [null, "kh1", "KH2", "KH10"]);
  assert.strictEqual(core.naturalCompare("a", "A"), 0, "base sensitivity ignores case");
}

function testVoucherLineAmounts() {
  const discounted = { qty: 3, price: 1000.4, discount: 10 };
  assert.strictEqual(core.getVoucherLineGrossAmount(discounted), 3001);           // round(3001.2)
  assert.strictEqual(core.getVoucherLineDiscountPercent(discounted), 10);
  assert.strictEqual(core.getVoucherLineDiscountAmount(discounted), 300.1);
  assert.strictEqual(core.getVoucherLineNetAmount(discounted), 2701);             // round(2700.9)

  const amountDiscount = { qty: 2, price: 500, discount: 150 };                    // > 100 is an amount: 15 %
  assert.strictEqual(core.getVoucherLineDiscountPercent(amountDiscount), 15);
  assert.strictEqual(core.getVoucherLineNetAmount(amountDiscount), 850);

  assert.strictEqual(core.getVoucherLineNetAmount({ qty: 1, price: 999, amount: "1234" }), 1234, "booked amount wins");
  assert.strictEqual(core.getVoucherLineNetAmount({ qty: -2, price: 100 }), -200, "returns are negative");
  assert.strictEqual(core.getVoucherLineGrossAmount(null), 0);
}

function testEnsureRemainingDebt() {
  const credit = { paymentMethod: "131", totalAmount: 500 };
  core.ensureRemainingDebt(credit);
  assert.strictEqual(credit.remainingDebt, 500);
  const supplier = { paymentMethod: "331", amount: 300 };
  core.ensureRemainingDebt(supplier);
  assert.strictEqual(supplier.remainingDebt, 300);
  const cash = { paymentMethod: "111", totalAmount: 900 };
  core.ensureRemainingDebt(cash);
  assert.strictEqual(cash.remainingDebt, 0);
  const kept = { paymentMethod: "131", totalAmount: 900, remainingDebt: 7 };
  core.ensureRemainingDebt(kept);
  assert.strictEqual(kept.remainingDebt, 7);
}

function partnerState() {
  return {
    partners: [
      { id: "KH01", name: "Công ty An Phát", type: "enterprise" },
      { id: "CT01", name: "Công trình Hồ Tây", type: "project", parentId: "KH01" },
      { id: "BINH1", name: "Bình", type: "retail" },
      { id: "BINH2", name: "Bình", type: "retail" },
      { id: "ABCDEF", name: "Cửa hàng Minh", type: "retail" }
    ]
  };
}

function testFindPartnerForVoucher() {
  const st = partnerState();
  const find = (v, o) => core.findPartnerForVoucher(st, v, o);
  assert.strictEqual(find({ partnerId: "KH01" }).id, "KH01");
  assert.strictEqual(find({ partnerId: " kh01 " }).id, "KH01", "trimmed, upper-cased code");
  assert.strictEqual(find({ partnerId: "Công trình Hồ Tây (CT01)" }).id, "CT01", "code in trailing parentheses");
  assert.strictEqual(find({ partnerName: "công ty an phát" }).id, "KH01", "name, case-insensitive");
  assert.strictEqual(find({ partnerId: "x", partnerName: "Ghi chú (bcde)" }).id, "ABCDEF", "fuzzy: inner text >= 4 chars inside an id");
  assert.strictEqual(find({ partnerId: "x", partnerName: "Ghi chú (bcde)" }, { strict: true }), null, "strict skips the fuzzy step");
  assert.strictEqual(find(null), null);

  assert.strictEqual(core.partnerNameForVoucher(st, { partnerId: "CT01" }), "Công trình Hồ Tây (Công ty An Phát)");
  assert.strictEqual(core.partnerNameForVoucher(st, { partnerId: "KH01" }), "Công ty An Phát");
  assert.strictEqual(core.partnerNameForVoucher(st, { partnerId: "ZZ", partnerName: "Anh Tư" }), "Anh Tư");
  assert.strictEqual(core.partnerNameForVoucher(st, { partnerId: "ZZ" }), "Khách hàng vãng lai");

  // Without a lookup table the search follows whichever state is passed: two states never see each other's partners.
  const other = { partners: [{ id: "KH01", name: "Khác" }] };
  assert.strictEqual(core.findPartnerForVoucher(other, { partnerId: "KH01" }).name, "Khác");
  assert.strictEqual(find({ partnerId: "KH01" }).name, "Công ty An Phát");
  const lookup = core.buildPartnerLookup(st.partners);
  st.partners.push({ id: "NEW1", name: "Mới" });
  assert.strictEqual(find({ partnerId: "NEW1" }).name, "Mới", "a grown list is searched in full");

  // A caller-held table answers from the partners it was built on, until the caller rebuilds it.
  assert.strictEqual(core.findPartnerForVoucher(st, { partnerId: "kh01" }, {}, lookup).id, "KH01");
  assert.strictEqual(core.findPartnerForVoucher(st, { partnerId: "NEW1" }, { strict: true }, lookup), null);
  assert.strictEqual(core.partnerNameForVoucher(st, { partnerId: "CT01" }, lookup), "Công trình Hồ Tây (Công ty An Phát)");
}

function testStateVoucherPartnerResolver() {
  const st = partnerState();
  const resolve = createStateVoucherPartnerResolver(st);
  assert.strictEqual(resolve({ partnerId: "KH01" }), "KH01");
  assert.strictEqual(resolve({ partnerId: " kh01" }), "KH01");
  assert.strictEqual(resolve({ partnerId: "công ty an phát" }), "KH01", "strict name lookup on st.partners");
  assert.strictEqual(resolve({ partnerId: "bình" }), "bình", "a name shared by two partners is not guessed");
  assert.strictEqual(resolve({ partnerId: "Ghi chú (bcde)" }), "Ghi chú (bcde)", "no fuzzy rebinding");
  assert.strictEqual(resolve({}), "");
  assert.strictEqual(resolve(null), "");
}

function testPartnerIdentity() {
  assert.strictEqual(identity.getPartnerGroupKey("Công ty TNHH ABC (KH12)"), "abc");
  assert.strictEqual(identity.getPartnerGroupKey("Cty CP Xây Dựng Đông Á"), "xay dung dong a");
  // getPartnerIdentityDisplayName(name, null) falls back to the name itself, so the suffix strip below it never runs.
  assert.strictEqual(identity.getPartnerGroupDisplayName("Công ty TNHH ABC (KH12)"), "Công ty TNHH ABC (KH12)");
  assert.strictEqual(identity.getPartnerGroupKey("Green Home (KHT02/2023R)"), "green-home-khong-gian-xanh");
  assert.strictEqual(identity.getPartnerGroupDisplayName("Cty Không Gian Xanh (KH1/2026)"), "Green Home / Không Gian Xanh");
  const partners = [
    { id: "GH1", name: "Green Home", type: "enterprise" },
    { id: "KGX1", name: "Không Gian Xanh (KH7974T02/2026)", type: "project" }
  ];
  assert.strictEqual(identity.findPartnerByIdentity("Không gian xanh", partners).id, "GH1", "enterprise wins without a code");
  assert.strictEqual(identity.findPartnerByIdentity("Không Gian Xanh (KH9999)", partners), null, "a new coded project is not the enterprise");
  assert.strictEqual(identity.findPartnerByIdentity("Nhà Xanh", partners), null);
}

function testMergePartnerRecordsInState() {
  const st = {
    partners: [
      { id: "A", name: "Công ty A", type: "enterprise" },
      { id: "A2", name: "Cty A", type: "enterprise" },
      { id: "P", name: "Công trình P", type: "project", parentId: "A2" },
      { id: "S", name: "NCC S", type: "supplier" }
    ],
    vouchers: [
      { id: "BH1", partnerId: " A2 ", partnerName: "Cty A" },
      { id: "BH2", partnerId: "P", partnerName: "Công trình P" }
    ],
    partnerOpeningBalances: { A: { debit: "100", credit: 0 }, A2: { debit: 50, credit: 0 } },
    partnerOpeningBalanceTs: {}
  };
  assert.strictEqual(mergePartnerRecordsInState(st, "A2", "S").ok, false, "131 opening cannot move to a supplier");
  assert.strictEqual(mergePartnerRecordsInState(st, "A2", "A2").ok, false);
  const result = mergePartnerRecordsInState(st, "A2", "A");
  assert.deepStrictEqual([result.ok, result.voucherCount, result.message], [true, 1, "Đã gộp A2 → A (1 chứng từ)."]);
  assert.strictEqual(st.vouchers[0].partnerId, "A");
  assert.strictEqual(st.vouchers[0].partnerName, "Công ty A");
  assert.strictEqual(typeof st.vouchers[0]._updatedAt, "number");
  assert.deepStrictEqual(st.partnerOpeningBalances, { A: { debit: 150, credit: 0 } });
  assert.strictEqual(st.partnerOpeningBalanceTs.A, st.partnerOpeningBalanceTs.A2, "deletion version kept for the source");
  assert.deepStrictEqual(st.partners.map(p => p.id), ["A", "P", "S"]);
  assert.strictEqual(st.partners[1].parentId, "A");
}

function testProductIdentity() {
  assert.strictEqual(products.normalizeProductId(" sp01 "), "SP01");
  assert.strictEqual(products.productIdKey(" SP01 "), "sp01");
  const list = [{ id: "SP01", name: "Ống" }, { id: "b-3", name: "Tẻ" }];
  assert.strictEqual(products.findProductIndexById("B-3", list), 1);
  assert.strictEqual(products.findProductById("sp01", list).name, "Ống");
  assert.strictEqual(products.findProductById("sp01"), null, "no list, no global fallback");

  const st = {
    products: [{ id: "sp01", name: "Ống", stock: 2 }, { id: "SP01", name: "Ống", stock: 3 }],
    vouchers: [{ id: "BH1", items: [{ productId: "sp01", qty: 1 }] }],
    deletedIds: []
  };
  const result = dedupeProductCatalogOnState(st);
  assert.strictEqual(result.removedCount, 1);
  assert.deepStrictEqual(st.products.map(p => [p.id, p.stock]), [["SP01", 5]]);
  assert.strictEqual(st.vouchers[0].items[0].productId, "SP01");
}

function testStateDiff() {
  const snapshot = { vouchers: new Map(), products: new Map(), partners: new Map() };
  const st = { companyName: "Rạng Đông", vouchers: [{ id: "BH1", totalAmount: 100, _updatedAt: 1 }], products: [], partners: [] };
  const first = diff.buildStateDelta(st, snapshot);
  assert.strictEqual(first.hasChanges, true);
  assert.deepStrictEqual(first.addedVouchers, ["BH1"]);
  assert.strictEqual(first.delta.metadata.companyName, JSON.stringify("Rạng Đông"));
  diff.applyDeltaToSnapshot(snapshot, first.delta);
  assert.strictEqual(diff.buildStateDelta(st, snapshot).hasChanges, false, "applied delta leaves nothing to save");
  st.vouchers[0].totalAmount = 120;                                        // recalculation: same _updatedAt
  assert.deepStrictEqual(diff.buildStateDelta(st, snapshot).updatedVouchers, ["BH1"]);
  st.vouchers = [];
  assert.deepStrictEqual(diff.buildStateDelta(st, snapshot).delta.vouchers.deleteIds, ["BH1"]);
}

const tests = [
  testRunsWithoutBrowserGlobals, testSafeParseFloat, testMoneyFormatting, testNumberToVietnameseWords, testDates, testText,
  testVoucherLineAmounts, testEnsureRemainingDebt, testFindPartnerForVoucher, testStateVoucherPartnerResolver,
  testPartnerIdentity, testMergePartnerRecordsInState, testProductIdentity, testStateDiff
];
tests.forEach(t => { t(); console.log(`ok - ${t.name}`); });
console.log(`utils core tests passed (${tests.length})`);
