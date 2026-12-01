'use strict';
// Thêm tài khoản quản trị viên (QC_USERNAME, QC_DISPLAY_NAME) vào CSDL mà harness đang mở, không đặt mật khẩu.
// Lần khởi động sau, migrateAuthUsers gán mật khẩu tạm = tên đăng nhập và bắt đổi ở lần đăng nhập đầu,
// nên mật khẩu thật do chính người dùng đặt. Ghi qua đường lưu chuẩn của app (saveStateSync).
const username = process.env.QC_USERNAME || 'duy';
const displayName = process.env.QC_DISPLAY_NAME || 'Duy';

module.exports = async (qc) => qc.js(`(async () => {
  const before = (state.users || []).map(u => ({ username: u.username, role: u.role }));
  const exists = (state.users || []).some(u => String(u.username || '').toLowerCase() === ${JSON.stringify(username)}.toLowerCase());
  if (!exists) {
    state.users = state.users || [];
    state.users.push({ username: ${JSON.stringify(username)}, name: ${JSON.stringify(displayName)}, role: 'admin' });
    if (typeof logUserAction === 'function') logUserAction('Thêm tài khoản', 'Đã tạo tài khoản quản trị: ' + ${JSON.stringify(username)} + ' (' + ${JSON.stringify(displayName)} + '), mật khẩu tạm = tên đăng nhập, bắt buộc đổi khi đăng nhập');
  }
  // Áp đúng quy tắc khởi động: tài khoản chưa có mật khẩu -> mật khẩu tạm = tên đăng nhập, bắt đổi.
  if (typeof migrateAuthUsers === 'function') migrateAuthUsers();
  await saveStateSync();
  await new Promise(r => setTimeout(r, 1500));
  const after = (state.users || []).map(u => ({ username: u.username, name: u.name, role: u.role, mustChangePassword: !!u.mustChangePassword, hasPassword: !!(u.password || u.passwordHash) }));
  return { summary: { existed: exists, before, after, vouchers: state.vouchers.length, partners: (state.partners || []).length } };
})()`);
