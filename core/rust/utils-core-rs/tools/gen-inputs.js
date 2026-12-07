// Builds core/rust/utils-core-rs/inputs.jsonl: the recorded tests plus extra cases that reach
// the lines and edge cases the tests miss. All data is made up.
'use strict';
const fs = require('fs');
const path = require('path');

const root = 'D:/RD/.claude/worktrees/pull-latest-code-859f65/core';
const crate = path.join(root, 'rust/utils-core-rs');
const lines = [];
const add = (fn, ...args) => lines.push(JSON.stringify({ fn, args }));

const UNDEF = { $undefined: true };
const NAN = { $num: 'NaN' };
const NEG0 = { $num: '-0' };
const INF = { $num: 'Infinity' };
const NEGINF = { $num: '-Infinity' };

// ---- removeAccents: every decomposable code point, every mark, out-of-order runs ----------
const SBase = 0xAC00, SCount = 11172;
const decomposable = [], marks = [];
const reorders = s => s.normalize('NFD') !== s;
for (let cp = 0; cp <= 0x10FFFF; cp++) {
  if (cp >= 0xD800 && cp <= 0xDFFF) continue;
  if (cp >= SBase && cp < SBase + SCount) continue;
  const x = String.fromCodePoint(cp);
  if (x.normalize('NFD') !== x) { decomposable.push(cp); continue; }
  if (reorders('\u0301' + x) || reorders(x + '\u0334')) marks.push(cp);
}
const chunks = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
for (const part of chunks(decomposable, 120)) add('removeAccents', part.map(c => String.fromCodePoint(c)).join(''));
for (const part of chunks(marks, 120)) add('removeAccents', 'a' + part.map(c => String.fromCodePoint(c)).join(''));
// mark runs that are not already in canonical order, so the stable sort is observable
let seed = 99991;
const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const starters = [0x61, 0x41, 0x111, 0x110, 0x1E00, 0x4E00, 0xAC01, 0xD55C, 0x1F600];
for (let i = 0; i < 150; i++) {
  let s = '';
  for (let j = 0, len = 2 + rnd(6); j < len; j++) {
    s += rnd(3) === 0
      ? String.fromCodePoint(starters[rnd(starters.length)])
      : String.fromCodePoint(marks[rnd(marks.length)]);
  }
  add('removeAccents', s);
}
for (const s of ['한국어 조선말', '가각갂갃간', 'Đặng đình Đ đ', 'ắằẳẵặấầẩẫậ', 'e\u0301\u0327', 'e\u0327\u0301',
  'a\u0334\u0301', 'a\u0301\u0334', '😀 ăn', 'ﬁ ß İ ı', 'Ⅻ ½ ①', '\u1EA1\u0302', '\u00C5 \u212B \u0041\u030A']) {
  add('removeAccents', s);
}
for (const v of [0, '', null, UNDEF, false, NAN, 123, true, {}, [], ['a']]) add('removeAccents', v);

// ---- safeParseFloat -----------------------------------------------------------------------
for (const v of ['1.234,56', '1,234.56', '1,000', '1,00', '1,0000', '1.000', '1.0', '1.2.3', '1.234.567',
  '12abc', '  7  ', 'abc', '-', '+5', '1e3', '1E3', 'Infinity', '-Infinity', 'infinity', '.5', '5.',
  '0x10', '0b11', '- 5', '--5', '1,2,3', '1.2,3', '1,2.3', '12,345,678.9', '12.345.678,9', '1,23',
  '\u00a01\u00a0', '\ufeff2\ufeff', '\u00853', '\t4\n', '１２３', '', ' ', '2e-3', '5e', '.e3', '1,000.00',
  '1.000,00', '-1.234,56', '99999999999999999999', '1,abc', 'NaN', 'null']) add('safeParseFloat', v);
for (const v of [null, UNDEF, 0, NEG0, NAN, INF, NEGINF, true, false, 12.5, -7, [], ['3'], {}, [1, 2]]) add('safeParseFloat', v);

// ---- escapeHtmlText / escapeHtmlAttr ------------------------------------------------------
for (const v of ['&<>"\'', '&amp;', 'a\\b\'c"d<e>f&g', '', null, UNDEF, 0, NEG0, false, true, 12.5,
  '😀<b>', '\u00a0&', ['a', 'b'], [1], {}, NAN, INF]) {
  add('escapeHtmlText', v);
  add('escapeHtmlAttr', v);
}

// ---- normalizePartnerCode -----------------------------------------------------------------
for (const v of [' mùi ', '\ufeff a \ufeff', '\u0085x\u0085', '\u2028y\u2029', 'ß', 'ﬁ', 'ı', 'i̇',
  'straße', 'đông', '001hoquyly(mùi)', '  ', '', null, UNDEF, 0, false, 12, '😀kh', 'ǳ', '\u01C5']) {
  add('normalizePartnerCode', v);
}

// ---- extractIdFromParentheses ---------------------------------------------------------------
for (const v of ['(a(b))', ')', '()', '  (x)  ', 'a)', '((x)', '(()', 'abc', '(  spaced  )', '(😀)',
  'Chị Hoa (37NGUYENBINH(CH))', 'x ((a)(b))', '', 0, false, null, UNDEF, true, 12, ['(q)'], '(\u00a0)']) {
  add('extractIdFromParentheses', v);
}

// ---- voucher line amounts -------------------------------------------------------------------
const items = [
  { qty: 3, price: 1000.4, discount: 10 }, { qty: 2, price: 500 }, { qty: '3', price: '1000' },
  { qty: 1, price: 100, discount: 150 }, { qty: 0, price: 100, discount: 150 }, { qty: 1, price: 100, discount: -5 },
  { qty: 1, price: 100, discount: 0 }, { qty: 2, price: 1.5, amount: 7 }, { qty: 2, price: 1.5, amount: '' },
  { qty: 2, price: 1.5, amount: null }, { qty: 2, price: 1.5, amount: 'abc' }, { qty: 2, price: 1.5, amount: '9' },
  { qty: 2.5, price: 1 }, { qty: -2.5, price: 1 }, { qty: 1, price: 0.5 }, { qty: 1, price: -0.5 },
  { qty: 'x', price: 3 }, { qty: NAN, price: 3 }, { qty: INF, price: 0 }, { qty: 1e18, price: 10 },
  {}, null, UNDEF, 0, 'str', [], { qty: true, price: true }, { qty: 1, price: 100, discount: 101, amount: UNDEF },
];
for (const it of items) {
  add('getVoucherLineGrossAmount', it);
  add('getVoucherLineDiscountPercent', it);
  add('getVoucherLineDiscountAmount', it);
  add('getVoucherLineNetAmount', it);
}

// ---- buildPartnerLookup ----------------------------------------------------------------------
const partnerSets = [
  [{ id: 'KH1', name: 'Anh Minh' }, { id: 'kh1', name: 'Anh Minh Hai' }, { id: 'KH2', name: 'ANH MINH' }],
  [{ id: 1, name: 'So Mot' }, { id: '1', name: 'Chuoi Mot' }, { id: true, name: 'Dung' }],
  [{}, { name: 'Khong Ma' }, { id: '', name: '' }, { id: '  ', name: '  ' }],
  [{ id: 'A', name: 'Tên A' }, { id: 'A', name: 'Tên A 2' }],
  [{ id: 'P1', name: 'Công trình A', type: 'project', parentId: 'E1' }, { id: 'E1', name: 'Công ty Alpha' }],
  [], 'not-array', null, UNDEF, 0, {},
];
for (const p of partnerSets) add('buildPartnerLookup', p);
add('buildPartnerLookup', [null]);
add('buildPartnerLookup', [UNDEF, { id: 'Z', name: 'Z' }]);

// ---- findPartnerForVoucher / partnerNameForVoucher --------------------------------------------
const st = {
  partners: [
    { id: 'KH01', name: 'Công ty An Phát', type: 'enterprise' },
    { id: 'CT01', name: 'Công trình Hồ Tây', type: 'project', parentId: 'KH01' },
    { id: 'BINH1', name: 'Bình', type: 'retail' },
    { id: 'ABCDEF', name: 'Cửa hàng Minh', type: 'retail' },
    { id: 'P9', name: 'Dự án mồ côi', type: 'project', parentId: 'NOPE' },
  ],
};
// A real `lookup`: what buildPartnerLookup returns, with byExactId as the $map marker.
const UtilsCore = require(path.join(root, 'utils-core.js'));
const asLookup = (partners) => {
  const t = UtilsCore.buildPartnerLookup(partners);
  return { byId: t.byId, byName: t.byName, byExactId: { $map: [...t.byExactId] } };
};
const lookup = asLookup(st.partners);

const vouchers = [
  { partnerId: 'KH01' }, { partnerId: 'kh01' }, { partnerId: 'Ghi chú (ABCDEF)' },
  { partnerName: 'công ty an phát' }, { partnerName: 'Ghi chú (abcdef)' }, { partnerId: 'cửa hàng minh' },
  { partnerId: 'x', partnerName: 'Note (abcd)' }, { partnerId: 'x', partnerName: 'Note (abc)' },
  { partnerId: 'CT01' }, { partnerId: 'P9' }, { partnerId: 'zzz', partnerName: 'zzz' },
  { partnerId: '(ABCDEF)' }, { partnerId: 'Note () (minh)' }, { partnerId: 1, partnerName: 2 },
  { partnerId: '  KH01  ' }, {}, null, UNDEF,
];
for (const v of vouchers) {
  add('findPartnerForVoucher', st, v);
  add('findPartnerForVoucher', st, v, { strict: true });
  add('findPartnerForVoucher', st, v, {}, lookup);
  add('findPartnerForVoucher', st, v, { strict: true }, lookup);
  add('partnerNameForVoucher', st, v);
  add('partnerNameForVoucher', st, v, lookup);
}
// With a lookup supplied, st.partners is read only inside the fallback loop.
add('findPartnerForVoucher', null, { partnerId: 'x (zzzz)' }, {}, lookup);
add('findPartnerForVoucher', null, { partnerId: 'x (ab)' }, {}, lookup);
add('findPartnerForVoucher', null, { partnerId: 'KH01' }, {}, lookup);
add('findPartnerForVoucher', UNDEF, { partnerId: 'x (zzzz)' }, {}, lookup);
add('partnerNameForVoucher', null, { partnerId: 'CT01' }, lookup);
add('findPartnerForVoucher', st, { partnerId: 'x (zzzz)' }, {}, asLookup([]));
add('findPartnerForVoucher', st, { partnerId: 'KH01' }, {}, { byId: {}, byName: {} });
add('partnerNameForVoucher', st, { partnerId: 'CT01' }, { byId: {}, byName: {} });
add('findPartnerForVoucher', {}, { partnerId: 'x' });
add('findPartnerForVoucher', { partners: null }, { partnerId: 'x' });
add('findPartnerForVoucher', st, { partnerId: 'KH01' }, {}, UNDEF);
add('partnerNameForVoucher', { partners: [] }, { partnerName: 'Ai đó' });
add('partnerNameForVoucher', st, { partnerId: 'CT01' });

// ---- matchStr -----------------------------------------------------------------------------
for (const [t, q] of [['An Trưng', 'an tr'], ['Đông Á', 'dong a'], ['Bắc', 'nam'], ['abc', ''], ['', 'x'],
  ['Cửa hàng', ' CỬA '], ['x', null], [null, 'x'], ['abc', UNDEF], ['abc', 0], [0, 'a'], ['abc', 'ABC']]) {
  add('matchStr', t, q);
}

// ---- ensureRemainingDebt --------------------------------------------------------------------
for (const v of [{ paymentMethod: '131', totalAmount: 500 }, { paymentMethod: '331', amount: 300 },
  { paymentMethod: '111', totalAmount: 900 }, { paymentMethod: '131', totalAmount: 900, remainingDebt: 7 },
  { paymentMethod: '131', remainingDebt: UNDEF, totalAmount: 0, amount: 42 }, { paymentMethod: '131' },
  { paymentMethod: 131, totalAmount: 5 }, { totalAmount: 5 }, { paymentMethod: '331', totalAmount: null, amount: '77' },
  {}, []]) {
  add('ensureRemainingDebt', v);
}

// ---- matchAdvancedQuery ---------------------------------------------------------------------
const mq = [
  ['KH01\tCông ty An Phát', 'an phat'], ['KH01\tCông ty An Phát', 'kh01'], ['KH01\tCông ty An Phát', 'an -phat'],
  ['KH01\tCông ty An Phát', 'kh01, xyz'], ['KH01\tCông ty An Phát', 'kh01|xyz'], ['Công ty An Phát', 'an phat'],
  ['Công ty An Phát', 'phat an'], ['abc', '-abc'], ['abc', '-'], ['abc', '  '], ['a\tb\tc', 'c'],
  ['a\tb\tc', 'a b'], ['', 'x'], ['x', ''], [null, 'x'], ['x', null], ['abc', UNDEF],
];
for (const [t, q] of mq) add('matchAdvancedQuery', t, q);
for (const [t, q, n] of [
  ['x', '>100k', 200000], ['x', '>100k', 50000], ['x', '>=100', 100], ['x', '<5m', 400], ['x', '<=5', 5],
  ['x', '=500', 500], ['x', '==500', 500], ['x', '100k-500k', 200000], ['x', '100k-500k', 600000],
  ['x', '1.5k-2k', 1600], ['x', '>1.2.3', 5], ['x', '>100K', 200000], ['x', '>100m', 2e8],
  ['x', '1m-2m', 1500000], ['x', '1M-2M', 2500000], ['x', '1-2m', 1500000], ['x', '1m-2', 1.5],
  ['x', '1k-2m', 1500000], ['x', '1-2', 1.5], ['x', '2m-1m', 1500000],
  ['x', '>100k', null], ['x', 'abc', 5], ['x\ty', '>5', 10], ['x', '>5', NAN], ['x', '>5', '7'],
]) add('matchAdvancedQuery', t, q, n);

// ---- formatVND / formatVNDNoSymbol -----------------------------------------------------------
const money = [0, NEG0, 1, -1, 1234567, -1234567, 1234.5, -1234.5, -2.5, 2.5, 0.5, -0.5, 0.4, -0.4,
  999.5, 1234567.6, 1e21, -1e21, 1e-7, 0.49999999999999994, 1152921504606846976, NAN, INF, NEGINF,
  null, UNDEF, true, false, [], {}, '12', '-12', '9007199254740993', '1e30', '0.5', '-0.5', 'abc', '',
  '  42  ', '1,5', ['7'], 1e9, -1e9, 123456789.987];
for (const v of money) { add('formatVND', v); add('formatVNDNoSymbol', v); }

// ---- numberToVietnameseWords -------------------------------------------------------------------
const words = [0, NEG0, 1, 2, 5, 9, 10, 11, 15, 19, 20, 21, 25, 30, 95, 100, 101, 105, 110, 111, 115,
  119, 120, 121, 125, 200, 999, 1000, 1001, 1010, 1100, 1105, 10000, 100000, 123456, 1000000, 1000001,
  1000000000, 1000000000000, 1000000000000000, 1000000000000000000, 1e21, 1e22, 123456789,
  -1, -1000, -123456, 0.4, 0.5, 1.5, -0.5, -1.5, 2.5, '500', '0', null, true, false, NAN, [], ['7'], {},
  1005, 1000005, 100000000000000000000, 4000000000000000000000];
for (const v of words) add('numberToVietnameseWords', v);

// `record` refuses a case for an export that stays in JS, so drop those test lines.
const KEPT = /"fn":"(naturalCompare|getLocalDateString|formatDateDisplay)"/;
const tests = fs.readFileSync(path.join(root, 'rust/inputs/utils-core.js.tests.jsonl'), 'utf8')
  .trim().split('\n').filter(line => !KEPT.test(line));
const all = tests.concat(lines);
fs.writeFileSync(path.join(crate, 'inputs.jsonl'), all.join('\n') + '\n');
console.log('from tests', tests.length, 'extra', lines.length, 'total', all.length);
