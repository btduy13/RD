# Quyết định kiến trúc

Mỗi mục ghi một quyết định trong `rust/PLAN.md` mục "Quyết định", lý do và số liệu đi kèm.

## D4. Framework giao diện: Leptos (WASM) chạy trong cửa sổ Tauri

- Trạng thái: đề xuất từ kết quả S2, chờ chủ dự án duyệt PR.
- Ngày: 2026-12-03.
- Bản thử:
  - Leptos: nhánh `spike/s2-leptos`, kết quả ở `spike/ui-leptos/RESULTS.md`.
  - Dioxus: nhánh `spike/s2-dioxus`, kết quả ở `spike/ui-dioxus/RESULTS.md`.
  - Cả hai bản thử dựng cùng màn hình "Quỹ tiền Thu & Chi" trên bản sao DB thật (3.595 chứng từ thu chi) và dùng
    nguyên `styles.css`. Mạng bị chặn.

### Quyết định

Giao diện Rust viết bằng Leptos, biên dịch ra WASM và chạy trong WebView2 của cửa sổ Tauri ở S1/A1. Không dùng
Dioxus desktop.

### Lý do

1. **Chạy cùng các màn hình JS trong lúc chuyển.** Đây là lý do quyết định.
   - Kế hoạch chuyển từng màn hình (E1 trở đi): màn hình Rust và màn hình JS phải nằm chung một cửa sổ Tauri.
   - Leptos là một gói tĩnh. Tauri nạp nó như nạp `index.html`, nên màn hình Rust và màn hình JS cùng một cửa
     sổ, cùng lệnh IPC và cùng cách in qua WebView2.
   - Dioxus desktop tự giữ vòng lặp sự kiện và cửa sổ (tao + wry). Nó không nằm được trong cửa sổ Tauri.
   - Muốn dùng Dioxus thì có hai đường, và đường nào cũng thua:
     - Bỏ Tauri, lấy Dioxus làm vỏ: mất phần lệnh, in ấn, đóng gói và tự cập nhật đã làm ở S1, A1 và A2.
     - Dùng Dioxus bản web (WASM): kiến trúc thành giống hệt Leptos, mất luôn ưu điểm duy nhất là state nằm ở
       phía Rust.
2. **Giữ được giao diện.**
   - Leptos dùng lại nguyên DOM và `styles.css`.
   - Ảnh chụp lệch trung bình 7–12 trên 255 mỗi điểm ảnh ở 1600x900, 1300x850, 1024x700 và zoom 130%. Phần lệch
     chủ yếu do phần vỏ tĩnh, khử răng cưa chữ và ô chọn ngày.
3. **Đúng dữ liệu.**
   - Leptos khớp 25/25 tổ hợp lọc: mã chứng từ, thứ tự, tổng tiền, dòng thông tin và các ô trang đầu.
   - Dioxus khớp 21/21.
   - Bốn ô KPI khớp tới từng đồng ở cả hai.
4. **Nhanh hơn JS ở thao tác người dùng thấy.** Cả hai framework nhanh hơn rõ, xem bảng dưới. Phần lớn chênh lệch đến
   từ việc tính sẵn tên đối tượng và chuỗi tìm kiếm bỏ dấu lúc nạp, không phải từ framework. JS cũng làm được việc này.
5. **Một crate luật nghiệp vụ dùng cho cả hai phía.** `cash-core` trong bản thử Leptos là Rust thuần, có 14 test và
   chạy được cả trong WASM lẫn native. Đây cũng là hình dạng mà `rd-core` (C2–C4) cần.

### Số liệu

Đo trên máy chủ dự án, cùng bản sao DB. JS là màn hình 3.8.4 chạy trong harness Electron, đóng ô chi tiết chứng
từ. Mỗi ô ghi trung vị của 3 lần chạy.

| Chỉ số | JS (Electron) | Leptos (Tauri) | Dioxus desktop |
|---|---|---|---|
| Mỗi phím gõ trong ô lọc, 5.000 dòng | 166 ms | 40 ms | — |
| Mỗi phím gõ trong ô lọc, dữ liệu thật | 309–378 ms | — | 20–26 ms |
| Chỉ phần lọc, không tính DOM | 156–213 ms | 1,9 ms (cache) / 26 ms | 0,2–4 ms |
| Lọc xong tới khi bố cục xong, 5.000 dòng | 138 ms | 45 ms | — |
| Đưa cả 5.000 dòng lên DOM | 5,7–8,0 s | 4,3 s | 2,5–3,3 s |
| RAM, trang 50 dòng | 547–677 MB (cả app) | 429 MB (một màn hình) | 414–421 MB (một màn hình) |
| RAM, 5.000 dòng trên DOM | 1.302–1.403 MB | 1.474 MB | 1.595–1.632 MB |

Hai bản thử đo theo hai định nghĩa khác nhau. Các ô "—" là chỉ số mà bản thử đó không đo.

- Cột JS ghi khoảng của cả hai lần đo. Tác tử Leptos đo phím gõ khi danh sách có 5.000 dòng. Tác tử Dioxus đo với
  dữ liệu thật, gồm cả độ trễ debounce 150 ms của JS.
- Số RAM của JS tính cả app với mọi module. Số của Leptos và Dioxus chỉ tính một màn hình. Vì vậy mức chênh ở
  trang 50 dòng cao hơn phần tiết kiệm thật của framework.
- Ở 5.000 dòng, chi phí bố cục của Chromium chiếm phần lớn ở cả ba bên. Vì vậy phải giữ phân trang, hoặc thêm danh
  sách ảo, dù chọn framework nào.

### Cái giá phải trả

- **Vòng sửa code chậm hơn JS.**
  - Lần build WASM đầu mất 3–4 phút, các lần sau mất 22–61 giây.
  - Phiên bản CLI `wasm-bindgen` phải trùng phiên bản crate. E1 phải khoá phiên bản này.
- **CSP phải có `'wasm-unsafe-eval'`.** Lệnh `invoke` của Tauri cần một khai báo extern viết tay. Có thể thay bằng
  crate `tauri-sys` sau.
- **Ô tìm kiếm phải để uncontrolled**, không gán lại giá trị trong lúc IME đang soạn. Nếu không, gõ tiếng Việt có
  dấu sẽ hỏng.
- **Leptos 0.8 chưa có danh sách ảo chính chủ.** Nếu cần hiện quá vài trăm dòng, E1 phải tự viết hoặc chọn một
  crate.
- **Rủi ro lớn nhất là phần vỏ chạy lúc chạy.** Các module JS hiện tự điền phần đầu trang và bọc thẻ danh sách lúc
  chạy. Khi trộn JS với Leptos, phải chia rõ vùng DOM nào thuộc bên nào. E1 phải chốt ranh giới này trước khi chuyển
  màn hình đầu tiên.

### Chưa kiểm

- **Bộ gõ thật** (Unikey, EVKey, Telex của Windows). Hai bản thử chỉ bơm sự kiện composition qua CDP. Phải thử bằng
  tay trước khi coi màn hình đầu tiên của E1 là xong.
- **Cuộn bằng trackpad hoặc màn hình cảm ứng thật.**
- **Bản cài và tự cập nhật.**
- **Xuất Excel, in và sửa chứng từ.** Bản thử có vẽ các nút nhưng chưa nối chức năng.
