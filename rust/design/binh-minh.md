# Theme Bình minh

Chủ dự án chọn ngày 2026-12-03, trong ba hướng ở `ui-directions.html` (mở bằng trình duyệt, hash
`#binh-minh`). Bình minh phát triển từ theme Horizon hiện tại. Người dùng giữ được nhận diện Rạng Đông
và đổi ít thói quen nhất.

## Token

| Token | Sáng | Tối (mặc định) | Dùng cho |
|---|---|---|---|
| `--b` | `#eef3f7` | `#0e182c` | nền trang |
| `--p` | `#ffffff` | `#14213d` | nền thẻ, bảng, khung chi tiết |
| `--c` | `#14213d` | `#0a1324` | thanh bên |
| `--ci` / `--cm` | `#eef3f7` / `#aebbd3` | `#eef3f7` / `#8f9cb3` | chữ thanh bên, chữ phụ thanh bên |
| `--i` / `--m` | `#14213d` / `#56637e` | `#eef3f7` / `#9fadc4` | chữ chính, chữ phụ |
| `--l` / `--l2` | `#e2e9f1` / `#c3cfdd` | `#22314f` / `#3a4d73` | đường kẻ, viền ô nhập |
| `--a` / `--ai` | `#e8541c` / `#ffffff` | `#f07a45` / `#14213d` | màu nhấn (nắng sớm), chữ trên màu nhấn |
| `--a2` | `#f2b11b` | `#f2b11b` | vàng, bên Có trong định khoản |
| `--s` | `#fff1ea` | `#2b2c4a` | dòng đang chọn |
| `--ok` / `--wa` / `--ba` | `#23875a` / `#a26a00` / `#cf3a2d` | `#4cc38a` / `#f2b11b` / `#f58a82` | đã ghi sổ, chưa thu, quá hạn và nút xoá |

- Font Be Vietnam Pro 400/500/600/700. Mọi cột số dùng `font-variant-numeric: tabular-nums`.
- Bo góc: thẻ và bảng 16px, ô nhập 12px, nút, segmented, badge và ô tìm kiếm bo tròn hẳn (999px).
- Dòng bảng cao 50px, hai tầng chữ (tầng dưới là chữ phụ 12.5px). Khoảng 10 dòng một màn.
- Thanh bên 228px, khung chi tiết chứng từ 380px.

## Widget

- **Dải chân trời.** Gradient `#0b1530 → #14213d → #2b3458 → #8e4a45 → #e8541c`, có mặt trời vàng ở góc.
  Chứa tên màn hình, kỳ báo cáo và 3 con số chính. Mỗi màn hình chỉ có một dải, đặt ở đầu. Không dùng
  gradient ở chỗ khác.
- **Nút:** chính (màu nhấn), thường (viền), không viền, nguy hiểm (chữ đỏ), nút xác nhận xoá (nền đỏ).
- **Segmented** để lọc phương thức. Mục đang chọn tô màu nhấn.
- **Badge trạng thái** có chấm tròn: Đã ghi sổ, Chưa thu, Quá hạn, Nháp (chấm rỗng, viền nét đứt).
- **Tab con** dạng viên thuốc. Tab đang mở dùng nền chữ chính.
- **Bảng chứng từ:** thanh công cụ có ô tìm kiếm tròn, dòng hai tầng, dòng chọn tô `--s`, phân trang ở chân.
- **Khung chi tiết:** số tổng lớn 30px trên nền `--b`, danh sách hàng hoá, định khoản có nhãn Nợ (cam) và
  Có (vàng), hàng nút ở cuối.
- **Hộp xác nhận** 400px, có nút Giữ lại (Esc) và Xoá phiếu (Enter).
- **Toast** nền chữ chính, có nút Hoàn tác cho thao tác xoá.
- **Ô nhập, ô chọn, checkbox** dùng viền `--l2`, focus viền 2px màu nhấn.

## Đã áp vào bản JS (E0)

- Font Be Vietnam Pro 300 đến 800 nằm trong `fonts/`, không tải từ Google Fonts nữa.
- Nút chính ở chế độ sáng dùng `#C9440F` thay `#E8541C`. Đo được chữ trắng trên `#E8541C` chỉ đạt
  3.67:1, dưới mức 4.5:1 của WCAG AA. `#C9440F` đạt 4.86:1 và vẫn là màu nắng sớm.
- Chữ phụ trên dòng đang chọn đạt 5.46:1 (sáng) và 5.92:1 (tối).
- Dải chân trời giữ nội dung hiện tại (tháng, lịch hạn thuế, khoá sổ) thay vì 3 con số như bản mẫu. Dải
  đó đang chứa chức năng thật và có test riêng.
- Dòng hai tầng đã có sẵn ở danh sách chứng từ khi mở khung phiếu, nên E0 không đổi chiều cao dòng.
