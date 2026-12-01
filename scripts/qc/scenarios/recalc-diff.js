'use strict';
// Gỡ lỗi: recalculateAccounting chạy lặp có cho cùng kết quả không. Chụp sản phẩm (tồn, giá BQ, đầu kỳ) và bút toán
// từng chứng từ sau lần 1, 2, 3; liệt kê chỗ khác nhau giữa các lần (tối đa 15 mỗi loại).
module.exports = async (qc) => qc.js(`(() => {
  const snap = () => ({
    products: Object.fromEntries((state.products || []).map(p => [p.id, [p.stock, p.avgCost, p.initialStock, p.initialCost, p.actualStock]])),
    vouchers: Object.fromEntries((state.vouchers || []).map(v => [v.id, JSON.stringify([(v.entries || []).map(e => [e.debit, e.credit, Math.round(e.amount)]),
      (v.items || []).map(i => [i.productId, i.qty, i.amount, i.costAmount, i.cogsAmount, i.unitCost, i.vatInCost])])]))
  });
  const diff = (a, b) => {
    const prod = Object.keys(b.products).filter(k => JSON.stringify(a.products[k]) !== JSON.stringify(b.products[k]))
      .slice(0, 15).map(k => ({ id: k, before: a.products[k], after: b.products[k] }));
    const vk = Object.keys(b.vouchers).filter(k => a.vouchers[k] !== b.vouchers[k]);
    const vou = vk.slice(0, 15).map(k => { const v = state.vouchers.find(x => x.id === k); return { id: k, type: v && v.type, date: v && v.date, before: (a.vouchers[k] || '').slice(0, 400), after: b.vouchers[k].slice(0, 400) }; });
    return { productCount: Object.keys(b.products).filter(k => JSON.stringify(a.products[k]) !== JSON.stringify(b.products[k])).length, voucherCount: vk.length, prod, vou };
  };
  const s0 = snap();
  recalculateAccounting(false); const s1 = snap();
  recalculateAccounting(false); const s2 = snap();
  recalculateAccounting(false); const s3 = snap();
  recalculateAccounting(false); const s4 = snap();
  return { summary: { d01: diff(s0, s1), d12: diff(s1, s2), d23: diff(s2, s3), d34: { productCount: diff(s3, s4).productCount, voucherCount: diff(s3, s4).voucherCount } } };
})()`);
