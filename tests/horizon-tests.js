'use strict';

// Dải chân trời + danh sách kỳ (js/modules/horizon.js): phần tính toán thuần.
const assert = require('assert');
const { computeHorizonModel, computePeriodList, layoutHorizonMarkers } = require('../js/modules/horizon.js');

const TAX = [
  { label: 'Tờ khai GTGT tháng 11/2026', dueDate: '2026-12-21' },
  { label: 'Tờ khai 05/KK-TNCN tháng 11/2026', dueDate: '2026-12-21' },
  { label: 'Đóng BHXH tháng 12/2026', dueDate: '2026-12-31' },
  { label: 'Tờ khai GTGT quý 4/2026', dueDate: '2027-02-01' },
  { label: 'Hạn cũ', dueDate: '2026-11-20' }
];

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test('tháng 12/2026: 31 ngày, hôm nay, cuối tuần, hạn trong tháng theo ngày', () => {
  const m = computeHorizonModel({ lockedThrough: '2026-10-31' }, '2026-12-01', TAX);
  assert.strictEqual(m.month, '2026-12');
  assert.strictEqual(m.daysInMonth, 31);
  assert.strictEqual(m.todayDay, 1);
  assert.strictEqual(m.days[0].isToday, true);
  assert.strictEqual(m.days[4].weekend, true, '05/12/2026 là thứ Bảy');
  assert.deepStrictEqual(m.deadlines.map(d => d.day), [21, 21, 31]);
  assert.strictEqual(m.days[20].hasDeadline, true);
  assert.strictEqual(m.monthEnd, '2026-12-31');
  assert.strictEqual(m.monthLocked, false);
  assert.strictEqual(m.nextDeadline.dueDate, '2026-12-21', 'bỏ qua hạn đã qua');
});

test('tháng 2 năm thường có 28 ngày; khóa hết tháng thì monthLocked', () => {
  const m = computeHorizonModel({ lockedThrough: '2027-02-28' }, '2027-02-10', []);
  assert.strictEqual(m.daysInMonth, 28);
  assert.strictEqual(m.monthLocked, true);
  assert.strictEqual(m.nextDeadline, null);
});

test('danh sách kỳ: tháng hiện tại mở, tháng cần khóa kèm tiến độ, tháng đã khóa', () => {
  const rows = computePeriodList({ lockedThrough: '2026-10-31' }, '2026-12-01', 4, '2026-11', { done: 7, total: 9 });
  assert.deepStrictEqual(rows.map(r => [r.month, r.status]),
    [['2026-12', 'open'], ['2026-11', 'closing'], ['2026-10', 'locked'], ['2026-09', 'locked']]);
  assert.deepStrictEqual(rows[1].progress, { done: 7, total: 9 });
  assert.strictEqual(rows[0].label, 'Tháng 12/2026');
});

test('chưa khóa sổ bao giờ: tháng cũ hơn tháng cần khóa là "chưa khóa"', () => {
  const rows = computePeriodList({}, '2026-12-01', 3, '2026-11', null);
  assert.deepStrictEqual(rows.map(r => r.status), ['open', 'closing', 'unlocked']);
  assert.strictEqual(rows[1].progress, undefined);
});

test('tháng cần khóa cũ hơn 4 tháng gần nhất vẫn có trong danh sách kỳ', () => {
  const rows = computePeriodList({ lockedThrough: '2026-06-30' }, '2026-12-01', 4, '2026-07', { done: 3, total: 9 });
  assert.deepStrictEqual(rows.map(r => [r.month, r.status]),
    [['2026-12', 'open'], ['2026-11', 'unlocked'], ['2026-10', 'unlocked'], ['2026-07', 'closing']]);
  assert.deepStrictEqual(rows[3].progress, { done: 3, total: 9 });
});

test('nhãn mốc: hạn 30/07 và 31/07 gộp một nhãn có vạch riêng; nhãn đè nhau lên tầng trên', () => {
  const m = computeHorizonModel({}, '2026-07-10', [
    { label: 'Tạm nộp TNDN quý 2/2026', dueDate: '2026-07-30' },
    { label: 'Tờ khai GTGT quý 2/2026', dueDate: '2026-07-31' },
    { label: 'Tờ khai 05/KK-TNCN quý 2/2026', dueDate: '2026-07-31' },
    { label: 'Tờ khai GTGT tháng 6/2026', dueDate: '2026-07-20' }
  ]);
  const mk = layoutHorizonMarkers(m, 700);
  assert.strictEqual(mk.length, 2);
  assert.strictEqual(mk[1].text, '30–31/07: 3 hạn nộp, khóa sổ');
  assert.strictEqual(mk[1].ticks.length, 2);
  assert.strictEqual(mk[1].side, 'end');
  assert.ok(mk.every(x => x.tier <= 1));
  const narrow = layoutHorizonMarkers(m, 300);
  assert.strictEqual(narrow[1].tier, 1, 'dải hẹp: nhãn cuối tháng lên tầng trên thay vì đè nhãn 20/07');
});

console.log(`horizon tests passed (${n})`);
