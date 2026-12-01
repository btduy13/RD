'use strict';
// Đọc nhanh trạng thái app sau khi khởi động (dùng khi gỡ lỗi harness).
module.exports = async (qc) => qc.js(`(() => {
  const o = document.getElementById('app-loading-overlay');
  const cs = o ? getComputedStyle(o) : null;
  return {
    vouchers: (state.vouchers || []).length, partners: (state.partners || []).length, products: (state.products || []).length,
    users: (state.users || []).map(u => u.role), lockedThrough: state.lockedThrough || '',
    overlay: o ? { display: cs.display, visibility: cs.visibility, opacity: cs.opacity, cls: o.className, hidden: o.hidden, busy: o.getAttribute('aria-busy') } : null,
    horizon: (document.querySelector('.horizon-status') || {}).innerText || '',
    periods: [...document.querySelectorAll('.period-item')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())
  };
})()`);
