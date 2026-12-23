# Khóa dữ liệu trên Supabase

Ai có API key đều gọi được các hàm đồng bộ, và API key nằm trong repo công khai cùng các bộ cài cũ. Mã bảo mật workspace là thứ chặn họ. Máy chủ chỉ kiểm tra mã sau khi bạn làm đủ các bước dưới đây.

## Bật mã bảo mật

Bản 3.9.1 đã có ô mã bảo mật, nên không cần chờ bản mới.

1. Sao lưu cơ sở dữ liệu trong Supabase. Kiểm tra mọi máy đang chạy bản 3.9.1 trở lên.
2. Trong SQL Editor, chạy `supabase_online_v5_sync_reliability_migration.sql`, rồi `supabase_online_v6_security_migration.sql`. Các máy vẫn đồng bộ bình thường vì chưa có mã.
   - Không chạy lại V3, V4 hoặc V5 sau V6. Làm vậy tạo lại các hàm không kiểm tra mã.
3. Tạo một mã ngẫu nhiên từ 24 ký tự trở lên và nhập vào **mọi máy** (Đồng bộ đám mây → Mã bảo mật workspace). Từ bản mới, dùng nút **Tạo mã bảo mật**, sau đó **Chép mã kết nối** và dán vào từng máy.
   - Nhập mã trước khi chạy V6 thì máy đó báo lỗi kết nối.
4. Khi mọi máy đã có mã và đồng bộ được, bật kiểm tra bằng SQL. Bản mới có nút **Chép SQL bật mã bảo mật**. Với bản 3.9.1, thay `<mã>` trong câu này và không lưu nó lại:

   ```sql
   insert into public.rd_workspace_secrets(workspace_id, secret_hash)
   values ('00000000-0000-4000-8000-000000000001', encode(extensions.digest('<mã>', 'sha256'), 'hex'))
   on conflict (workspace_id) do update set secret_hash = excluded.secret_hash;
   ```

Từ lúc này, máy không có mã đúng bị từ chối, kể cả người cầm API key.

**Quay lui:** câu này tắt kiểm tra, các máy chạy lại ngay:

```sql
delete from public.rd_workspace_secrets where workspace_id = '00000000-0000-4000-8000-000000000001';
```

## Đổi mã bảo mật và API key sau khi mọi máy lên bản mới

Làm bước này một lần, trước khi dùng chung mật khẩu. Bản 3.9.1 lưu mã ở dạng đọc được, và dấu vết cũ còn trên ổ đĩa sau khi nâng cấp. API key cũ còn trong lịch sử git. Cả hai phải thay thì mới hết tác dụng.

Các máy ngừng đồng bộ trong lúc đổi, nên chọn giờ nghỉ. Dữ liệu nhập lúc đó vẫn lưu trên máy và lên cloud sau.

1. Kiểm tra mọi máy đã lên bản mới và đã đồng bộ xong.
2. Tạo publishable key mới trong Supabase (Project Settings → API Keys). Chưa tắt key cũ.
3. Ở máy quản trị: nhập key mới, bấm **Tạo mã bảo mật**, rồi **Lưu & kết nối**. Máy báo chưa kết nối được vì máy chủ còn giữ mã cũ.
4. Bấm **Chép SQL bật mã bảo mật** và chạy câu đó trên Supabase. Máy quản trị kết nối lại được.
5. Thử trước với một máy khác: bấm **Chép mã kết nối** ở máy quản trị, dán vào máy đó, lập một phiếu ở mỗi máy và xem máy kia có tự nhận không. Chưa ai kiểm tra thư viện hiện tại với publishable key, nên đừng bỏ qua bước này.
6. Dán mã kết nối vào các máy còn lại. Khi mọi máy đồng bộ được, tắt key `anon` cũ.

## Dùng chung mật khẩu

Làm sau khi mọi máy có cùng mã bảo mật mới.

1. Chọn máy có danh sách tài khoản đúng nhất, đăng nhập quản trị viên.
2. Vào Cài đặt → Quản lý Người dùng → **Dùng tài khoản máy này cho mọi máy**.
3. Máy khác nhận ở lần đồng bộ kế tiếp và yêu cầu đăng nhập lại bằng mật khẩu của máy chuẩn. Tài khoản chỉ có ở máy khác bị bỏ; nhật ký của máy đó ghi lại tên.

Mỗi lần đổi mã bảo mật về sau: đưa mã mới vào **mọi máy** trước, rồi làm lại bước 2. Từ lúc đổi mã đến lúc làm lại bước 2, các máy báo mã không mở được danh sách tài khoản; bỏ qua thông báo đó. Máy còn mã cũ mà sửa tài khoản sẽ ghi đè danh sách mới.

## Kiểm tra lại SQL

Chạy toàn bộ chuỗi SQL trên một Postgres tạm, không chạm máy chủ thật:

```powershell
npm i --prefix $env:TEMP\rd-pg @electric-sql/pglite
node scripts/qc/sql-security-check.js $env:TEMP\rd-pg
```
