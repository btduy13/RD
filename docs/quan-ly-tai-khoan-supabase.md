# Quản lý tài khoản trên Supabase

Mọi tài khoản đăng nhập phần mềm nằm trên Supabase. Bạn thêm, sửa, khóa tài khoản trên trang quản trị Supabase, không làm trong phần mềm.

- **Admin (bạn):** đăng nhập bằng email. Mật khẩu nằm trong **Authentication**. Bảng `rd_accounts` có thêm một dòng cùng email.
- **Nhân viên:** đăng nhập bằng tên, không cần email. Tài khoản và mật khẩu nằm trong bảng `rd_accounts`.

Mỗi việc dưới đây có hai cách: bấm trên trang quản trị, hoặc chạy câu SQL trong **SQL Editor**. Chỉ cần làm một cách. Câu SQL có mật khẩu thì chạy xong hãy xóa, đừng lưu lại.

Các câu SQL dùng mã workspace mặc định `00000000-0000-4000-8000-000000000001`. Nếu phần mềm của bạn dùng mã khác, thay mã đó vào.

## Cài đặt lần đầu

### 1. Chạy file SQL v7

Mở **SQL Editor**, dán toàn bộ nội dung file `supabase_online_v7_central_accounts.sql`, bấm **Run**. Chỉ cần chạy một lần; lỡ chạy lại cũng không mất tài khoản.

Làm luôn bước 2, 3 và 4 trước khi cho các máy dùng bản mới. Chưa có tài khoản trong bảng thì không ai đăng nhập được.

### 2. Tắt tự đăng ký

Vào **Authentication → Sign In / Providers**, tắt **Allow new users to sign up**, bấm **Save**. Vẫn để **Email** bật, vì admin đăng nhập bằng email.

Bước này không có câu SQL thay thế.

### 3. Tạo tài khoản admin của bạn

Cần làm đủ cả hai phần.

**Phần A: tạo người dùng.** Vào **Authentication → Users → Add user → Create new user**. Nhập email thật và mật khẩu, chọn **Auto Confirm User**, rồi tạo. Phần này nên làm trên trang quản trị, không làm bằng SQL.

**Phần B: thêm dòng admin.** Vào **Table Editor → rd_accounts → Insert row**, điền:

| Cột | Giá trị |
|---|---|
| `workspace_id` | để mặc định |
| `username` | tên hiển thị trong phần mềm, ví dụ `admin` |
| `name` | họ tên của bạn |
| `role` | `admin` |
| `email` | đúng email ở phần A |

Để trống `new_password`. Mật khẩu admin chỉ nằm trong Authentication; gõ vào đây không có tác dụng.

Câu SQL cho phần B:

```sql
insert into public.rd_accounts (workspace_id, username, name, role, email)
values ('00000000-0000-4000-8000-000000000001', 'admin', 'Họ tên của bạn', 'admin', 'email-cua-ban@example.com');
```

Trong phần mềm, bạn gõ **email** vào ô tên đăng nhập, không gõ `admin`.

### 4. Thêm nhân viên

Xem mục ngay dưới đây.

## Thêm nhân viên

Vào **Table Editor → rd_accounts → Insert row**, điền:

| Cột | Giá trị |
|---|---|
| `workspace_id` | để mặc định |
| `username` | tên đăng nhập, không có ký tự `@` |
| `name` | họ tên |
| `role` | `accountant` |
| `email` | để trống (NULL) |
| `new_password` | gõ mật khẩu, ít nhất 6 ký tự |

Nếu người này không cần mật khẩu: để trống `new_password` và đặt `no_password` là `true`. Khi đó ai biết tên đăng nhập cũng vào được. Nếu điền cả hai thì mật khẩu được dùng.

Các cột còn lại để nguyên. Lưu xong, `new_password` tự trống và mật khẩu được mã hóa sang `password_hash`. Không ai đọc lại được mật khẩu, kể cả bạn. Đừng gõ gì vào `password_hash`.

Nhân viên có mật khẩu:

```sql
insert into public.rd_accounts (workspace_id, username, name, role, new_password)
values ('00000000-0000-4000-8000-000000000001', 'lan', 'Nguyễn Thị Lan', 'accountant', 'mat-khau-moi');
```

Nhân viên không mật khẩu:

```sql
insert into public.rd_accounts (workspace_id, username, name, role, no_password)
values ('00000000-0000-4000-8000-000000000001', 'lan', 'Nguyễn Thị Lan', 'accountant', true);
```

## Đặt lại mật khẩu cho nhân viên

Mở dòng của người đó trong `rd_accounts`, gõ mật khẩu mới vào `new_password`, bấm **Save**. Nếu tài khoản đang bị tạm khóa vì gõ sai nhiều lần thì cũng được mở luôn.

```sql
update public.rd_accounts
set new_password = 'mat-khau-moi'
where workspace_id = '00000000-0000-4000-8000-000000000001' and lower(username) = lower('lan');
```

Muốn bỏ mật khẩu của người đó: đặt `no_password` là `true`.

```sql
update public.rd_accounts
set no_password = true
where workspace_id = '00000000-0000-4000-8000-000000000001' and lower(username) = lower('lan');
```

## Khóa một người

Mở dòng của người đó, đặt `disabled` là `true`, bấm **Save**. Muốn mở lại thì đặt về `false`.

```sql
update public.rd_accounts
set disabled = true
where workspace_id = '00000000-0000-4000-8000-000000000001' and lower(username) = lower('lan');
```

## Khi nào thay đổi có tác dụng

Mật khẩu mới và việc khóa tài khoản có tác dụng trên một máy ở **lần đăng nhập kế tiếp khi máy đó có mạng**. Khi mất mạng, máy vẫn nhận mật khẩu đã dùng ở lần đăng nhập có mạng gần nhất. Vì vậy, khi cần chặn ngay một người, hãy khóa tài khoản rồi thử đăng nhập tên đó một lần trên máy họ hay dùng, lúc máy có mạng.

## Đổi mật khẩu admin của chính bạn

Trang quản trị không có chỗ gõ mật khẩu mới cho người dùng đã có. Cách chắc chắn nhất là xóa rồi tạo lại:

1. Vào **Authentication → Users**, chọn email của bạn, xóa người dùng đó.
2. Bấm **Add user → Create new user**, nhập **đúng email cũ** và mật khẩu mới, chọn **Auto Confirm User**.

Không cần sửa `rd_accounts`, vì phần mềm nhận ra bạn theo email.

Trang quản trị cũng có nút **Send password recovery** để gửi email đặt lại mật khẩu. Đường dẫn trong email mở trang web đã khai báo ở **Authentication → URL Configuration**. Chỉ dùng nút này nếu bạn đã có trang web cho phép nhập mật khẩu mới; phần mềm này không có trang đó.

Câu SQL thay cho việc xóa và tạo lại (sửa thẳng bảng nội bộ của Supabase, nên chỉ dùng khi cách trên không được):

```sql
update auth.users
set encrypted_password = extensions.crypt('mat-khau-moi', extensions.gen_salt('bf'))
where lower(email) = lower('email-cua-ban@example.com');
```

## Khi có trục trặc

| Hiện tượng | Cách xử lý |
|---|---|
| Đăng nhập sai 5 lần liên tiếp, tài khoản bị tạm khóa | Chờ 5 phút, hoặc đặt lại mật khẩu, hoặc xóa trống `locked_until` (NULL) |
| Lưu báo `RD_ACCOUNT_PASSWORD_TOO_SHORT` | Mật khẩu cần ít nhất 6 ký tự |
| Lưu báo `rd_accounts_email_admin_only` | Admin phải có email; nhân viên phải để trống email |
| Lưu báo `rd_accounts_staff_username_no_at` | Tên đăng nhập của nhân viên không được có `@` |
| Lưu báo `rd_accounts_password_hash_is_bcrypt` | Bạn gõ mật khẩu nhầm cột; gõ vào `new_password` |
| Lưu báo `rd_accounts_username_key` hoặc `rd_accounts_pkey` | Tên này đã có, kể cả khi chỉ khác chữ hoa chữ thường |
| Admin gõ đúng mật khẩu mà vẫn bị từ chối | Email trong `rd_accounts` phải giống email trong Authentication, `role` là `admin`, `disabled` là `false` |
