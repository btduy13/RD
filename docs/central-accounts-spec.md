# Tài khoản tập trung trên Supabase (v7)

Quyết định của chủ phần mềm (2026-12-28):

- Tài khoản nằm trên Supabase, không nằm trong app. Chủ phần mềm quản lý bằng Supabase dashboard.
- Chỉ có **một admin: chủ phần mềm**. Admin có email thật và mật khẩu trong Supabase Authentication.
- Các tài khoản còn lại (nhân viên) do admin tạo trên dashboard, trong bảng `rd_accounts`.
  Không cần email. Admin quyết định từng người có mật khẩu hay không. Tài khoản không mật khẩu không được là admin.
- Trong app không còn: thêm/sửa/xóa user, đổi mật khẩu, bắt đổi mật khẩu lần đầu, admin/admin mặc định,
  nút "Dùng tài khoản máy này cho mọi máy" (account vault).
- Mất mạng: đăng nhập bằng bản băm mật khẩu máy đã nhớ từ lần đăng nhập có mạng gần nhất.
- Máy mới: dán mã kết nối (RDKN1...) ngay ở màn hình đăng nhập, rồi đăng nhập bằng tài khoản trên Supabase.

## Hợp đồng máy chủ (file `supabase_online_v7_central_accounts.sql`)

Bảng `public.rd_accounts`: `workspace_id uuid`, `username text`, `name text`, `role text` ('admin' | 'accountant'),
`email text null` (chỉ admin), `password_hash text null`, `new_password text null`, `no_password boolean`,
`disabled boolean`, `failed_count int`, `locked_until timestamptz`, `updated_at timestamptz`.
Khóa: (workspace_id, lower(username)). RLS bật, anon/authenticated không đọc ghi trực tiếp.
Trigger: gõ mật khẩu thường vào `new_password` thì trigger băm (pgcrypto `crypt`, bf) sang `password_hash` rồi xóa `new_password`.

RPC, đều trả `jsonb` `{ "username", "name", "role", "no_password" }`:

- `rd_account_login(p_workspace_id uuid, p_username text, p_password text default null, p_workspace_secret text default null)`
  cho anon. Chỉ tài khoản không có email. Lỗi: `RD_ACCOUNT_INVALID` (sai tên, sai mật khẩu, bị khóa tay: cùng một thông báo),
  `RD_ACCOUNT_LOCKED` (sai quá nhiều lần, tạm khóa).
- `rd_account_session(p_workspace_id uuid, p_workspace_secret text default null)` cho authenticated.
  Tìm dòng admin có `lower(email) = lower(auth.email())`, chưa bị khóa. Không có thì `RD_ACCOUNT_INVALID`.

Cả hai phải chạy được dù máy chủ đã cài v6 (mã bảo mật workspace) hay chưa.

## Hợp đồng máy trạm

- Tên đăng nhập có `@`: đăng nhập Supabase Authentication bằng một client riêng (không lưu phiên), gọi `rd_account_session`, rồi đăng xuất client đó.
- Tên không có `@`: gọi `rd_account_login` qua anon.
- Thành công: ghi/ghi đè bản nhớ trong `state.users` (`central: true`, `passwordHash` PBKDF2 của mật khẩu vừa gõ, hoặc `noPassword: true`).
- `RD_ACCOUNT_INVALID`: xóa bản nhớ của tên đó trên máy.
- Lỗi mạng: kiểm tra với bản nhớ `central`.
- Máy chủ chưa có RPC v7 (PGRST202/42883): chạy như bản cũ (tài khoản riêng từng máy), không đổi gì.
  Khi một máy đã thấy v7 một lần thì ghi nhớ và ở chế độ tập trung luôn.
