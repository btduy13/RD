'use strict';
// Chuyển báo giá thành đơn bán hàng khi đăng nhập vai trò Kế toán, sau khi hộp xác nhận dùng chung
// đã hiện một nhãn nút thuộc quyền quản trị ("Khôi phục" của hộp khôi phục phiếu nháp).
// Hộp "Chuyển báo giá thành Đơn bán hàng" phải còn nút "Chuyển đổi ngay" thấy được và bấm được;
// bấm xong báo giá biến mất và có đơn bán mới. Chạy trên BẢN SAO CSDL.
module.exports = async (qc) => {
  const t0 = Date.now();
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  const role = await qc.js(`(async () => {
    const u = (state.users || []).find(x => x.role === 'accountant');
    if (!u) return 'none';
    await completeLogin(u);
    return u.role + ' body=' + document.body.className;
  })()`);
  const okState = () => qc.js(`(() => {
    const ok = document.getElementById('custom-confirm-btn-ok');
    const r = ok.getBoundingClientRect();
    const hit = r.width ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    return { text: ok.textContent, role: ok.getAttribute('data-role-required'), display: getComputedStyle(ok).display,
      width: Math.round(r.width), clickable: !!hit && (hit === ok || ok.contains(hit)) };
  })()`);

  // Hộp khôi phục phiếu nháp (js/modules/autosave.js), đúng tham số, rồi bấm "Bỏ qua".
  qc.js(`window.__qcDraft = showConfirmModal({ title: "Khôi phục phiếu nháp", message: "Phần mềm phát hiện một phiếu nháp chưa lưu từ phiên làm việc trước. Bạn có muốn khôi phục lại không?", confirmText: "Khôi phục", cancelText: "Bỏ qua", type: "info" })`);
  await qc.wait(300);
  const draftDialog = await okState();
  await qc.js(`document.getElementById('custom-confirm-btn-cancel').click()`);
  await qc.wait(200);

  await qc.js(`(async () => { switchTab('sales'); switchSalesSubTab('quotation'); await new Promise(r => setTimeout(r, 500)); })()`);
  const quote = await qc.js(`(() => { const q = state.vouchers.filter(v => v.type === 'sales_quotation').sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]; return q ? q.id : ''; })()`);
  const salesBefore = await qc.js(`state.vouchers.filter(v => v.type === 'sales').map(v => v.id)`);
  qc.js(`window.__qcConv = convertQuotationToOrder(${JSON.stringify(quote)})`);
  await qc.wait(600);
  const convertDialog = await okState();
  const shot = await qc.shot('quote-convert-dialog');
  if (convertDialog.clickable) await qc.js(`document.getElementById('custom-confirm-btn-ok').click()`);
  else await qc.js(`document.getElementById('custom-confirm-btn-cancel').click()`);
  await qc.wait(4000);
  const after = await qc.js(`(() => {
    const before = new Set(${JSON.stringify(salesBefore)});
    const order = state.vouchers.find(v => v.type === 'sales' && !before.has(v.id));
    return { quoteLeft: state.vouchers.some(v => v.id === ${JSON.stringify(quote)} && v.type === 'sales_quotation'),
      newOrder: order ? order.id : '', newOrderLines: order ? (order.items || []).length : 0 };
  })()`);
  const errors = qc.errorsSince(t0).filter(e => !/Failed to fetch|net::|ERR_|blocked/i.test(e.message)).map(e => `${e.message} @ ${e.source}`);
  const pass = role.startsWith('accountant') && draftDialog.clickable && convertDialog.clickable && !after.quoteLeft && !!after.newOrder;
  return { pass, role, quote, draftDialog, convertDialog, after, shot, errors };
};
