# Kế hoạch chuyển RD sang full Rust

Trạng thái: bản nháp. Chủ dự án đã chọn hướng full Rust vào 2026-12-03. Còn chờ chốt D2–D5. Chưa
có PR nào được làm.
Công cụ: `rust-anything` 5.1.1, graphify (`graphify-out/`). Số liệu gốc nằm ở [research/](research/).

## Kế hoạch này thay đổi gì

Khi xong, RD là một app Rust duy nhất, gồm ba phần:

- **Vỏ ứng dụng: Tauri 2.** Thay Electron. Lo cửa sổ, in ấn, cập nhật tự động.
- **Lõi: `rd-core`, Rust native.** Giữ `state`, SQLite (rusqlite), toàn bộ quy tắc kế toán và
  đồng bộ Supabase.
- **Giao diện: Leptos (Rust biên dịch ra WASM).** Có thể là Dioxus, tuỳ kết quả S2. Giữ lại
  `styles.css` và cấu trúc HTML hiện tại.

Không còn JS trong app. Node chỉ còn dùng cho công cụ test, nếu cần.

`rust-anything` chứng minh phần lõi khớp với bản JS (các phase C và D). Phần giao diện không có gì
để so tự động, nên được chứng minh bằng kịch bản QC và so ảnh chụp với bản JS (phase E).

## Dữ kiện đo được

- Vỏ Electron: `main.js` 1.460 dòng và `preload.js` 42 dòng, gồm 19 lệnh IPC.
- SQLite có 4 bảng, dữ liệu lưu dạng JSON blob. Toàn bộ nghiệp vụ chạy trên object `state` ở giao
  diện (`js/state.js`).
- Code nằm trong các hàm JS: 35.088 dòng. Phân loại bằng tree-sitter (ước lượng; một hàm chỉ cần
  chạm DOM ở một chỗ là bị tính vào nhóm "chạm DOM"):

  | Loại | Số dòng | Tỉ lệ |
  |---|---:|---:|
  | thuần | 5.575 | 16% |
  | đọc `state` toàn cục | 2.363 | 7% |
  | chạm DOM | 25.301 | 72% |
  | IO | 1.849 | 5% |

- Nghiệp vụ tập trung ở `accounting-engine.js` (608/608 dòng thuần), `cloud-sync.js` (1.394
  dòng thuần), `debts.js` (1.051), `tax-reports.js` (401), `utils.js` (431).
- Kết quả `rust-anything analyze`:
  - Luồng whole-app chỉ hỗ trợ CLI, server và library, và không thấy giao diện.
  - `bridge js/core/` hiện chỉ nhận 27 hàm, tất cả đều là hàm của vỏ ứng dụng.
  - Riêng `js/core` có 38 regex mà crate `regex` không hỗ trợ, 69 chỗ phụ thuộc thứ tự key và 34 chỗ
    phụ thuộc cách JS xử lý số.
- Đồng bộ nhiều máy: `tests/ten-station-stress-e2e.js` chứng tỏ nhiều máy cùng đồng bộ qua một
  Supabase. Vì vậy định dạng dữ liệu đồng bộ là hợp đồng tương thích: bản JS và bản Rust phải đọc
  được dữ liệu của nhau trong suốt thời gian chuyển.

## Hình dạng dữ liệu (chốt trước khi viết code)

- `State` gồm `metadata`, `vouchers`, `products`, `partners` (lưu dạng JSON blob), cùng các tập phụ
  trong `metadata`. Trong Rust, mỗi tập có một struct `serde` riêng. Các trường lạ được giữ lại
  bằng `#[serde(flatten)] extra: Map` để không mất dữ liệu khi đọc rồi ghi lại.
- `Voucher` là một enum theo `type` (`sales`, `purchase`, `cash_*`, `sales_quotation`, ...).
- **Tiền tệ giữ kiểu `f64`, và làm tròn bằng các hàm `js::` của rust-anything cho tới khi lift xong.**
  Chuyển sang số nguyên (đồng) là một bước reshape sau lift. Bước đó có danh sách `known-diffs`
  riêng và cần chủ dự án duyệt.
- Thứ tự key dùng `indexmap`. Regex có lookaround dùng `fancy-regex`.

## Quyết định

- [x] **D1. Đích cuối:** full Rust. Gồm Tauri, `rd-core` và giao diện Rust. Chủ dự án chọn 2026-12-03.
- [ ] **D2. Mức "giống hệt":** đề xuất mọi số tiền, bút toán và báo cáo phải khớp tuyệt đối, không có
  `--float-tolerance`.
- [ ] **D3. Cách chuyển:**
  - Mỗi phase phát hành cho một máy thử trước, rồi mới đến các máy khác.
  - Bản Electron cuối cùng tự cập nhật sang Tauri.
  - Luôn giữ đường quay lại.
- [ ] **D4. Framework giao diện:** S2 đề xuất Leptos (WASM) chạy trong cửa sổ Tauri, chờ chủ dự án duyệt.
  Dioxus desktop không nằm được trong cửa sổ Tauri. Xem `rust/DECISIONS.md`.
- [ ] **D5. Thay đổi trong lúc chuyển:**
  - Đề xuất: vẫn cho sửa lỗi và thêm tính năng nhỏ trong JS.
  - Mỗi lần như vậy phải `rust-anything map`/`app drift`, ghi lại (record) rồi port theo.
  - Tính năng lớn chỉ làm sau khi màn hình đó đã chuyển sang Rust.
- [x] **D6. Theme giao diện:** Bình minh. Chủ dự án chọn 2026-12-03 trong ba hướng ở
  `rust/design/ui-directions.html`. Token và widget ghi ở `rust/design/binh-minh.md`.

## PR theo thứ tự hợp nhất

```
S1 thử Tauri + in ấn ─┐                         C1a–C1f tách lõi JS (bắt đầu ngay, song song A)
S2 thử Leptos/Dioxus ─┼─┐                            └─ C2 rust-anything whole-app (library)
                      │ │                                 └─ C3.x port từng unit theo wave
A1 src-tauri+rusqlite ┘ │                                     └─ C4 lift → crate rd-core
 └─ A2 lớp nền tảng JS  │                                          │
     ├─ A3 file/log/URL │                                          │
     ├─ A4 in ấn        │                                          │
     └─ A5 QC Tauri     │                                          │
         └─ A6 updater, Electron → Tauri ───────────┬──────────────┘
                        │                           └─ D1 rd-core trong Tauri, đọc ở chế độ shadow
                        │                               └─ D2 ghi qua Rust
                        │                                   └─ D3 đồng bộ Supabase bằng Rust
                        │                                       └─ D4 gỡ state JS
                        └──────────── E1 khung giao diện Rust (chờ S2 + D1 + E0)
E0 theme Bình minh cho bản JS (bắt đầu ngay) ─┘
                                       └─ E2…E12 từng màn hình (màn hình ghi dữ liệu chờ D2)
                                           └─ E13 gỡ JS, F1 dọn dẹp
```

- Chạy song song được: nhánh S, nhánh A, nhánh C1–C4 và E0 độc lập nhau, đều tách từ `main`.
- Phải chờ: D chờ cả A6 và C4. E1 chờ S2, D1 và E0. Các màn hình ghi dữ liệu (E5 trở đi) chờ D2.
- Cần chủ dự án duyệt trước khi hợp nhất: A2, A4, A6, D2, D3 và **mọi PR nhóm E**, vì chúng đổi
  tương tác người dùng.
- Thời gian (ước đoán, một người):

  | Phase | Thời gian |
  |---|---|
  | S | 1–2 tuần |
  | A | 3–5 tuần |
  | C1 | 3–4 tuần, song song với A |
  | C2–C4 | 6–10 tuần |
  | D | 4–6 tuần |
  | E | 12–20 tuần |

  Tổng cộng khoảng **7–11 tháng**.

---

## Phase S: bản thử (không hợp nhất, xoá sau khi xong)

### S1. Tauri + in ấn

- [ ] Phụ thuộc: không có. File: `spike/tauri/`.
- [ ] Thay đổi:
  - Tauri 2 nạp `index.html`, các lệnh IPC tạm trả giá trị giả, mở một bản sao file DB.
  - In thẳng ra máy in có tên qua WebView2 `PrintAsync`, xuất PDF qua `PrintToPdfAsync`.
- [ ] Sống:
  - App mở lên, các danh sách hiện và cuộn được.
  - Kịch bản `list-scroll` đạt ở zoom 130%.
  - In phiếu ra máy in có tên mà không hiện hộp thoại.
  - PDF khổ A4/A5 giống bản Electron.
- [ ] Hiệu năng: đo bản Electron 3.8.4 trước làm mốc, gồm thời gian mở app tới khi danh sách hiện,
  RAM và kích thước bộ cài. Sau đó đo bản Tauri.
- [ ] **Điều kiện dừng:** nếu WebView2 không in thẳng ra máy in có tên được, cả kế hoạch phải xem lại
  phần in ấn trước khi đi tiếp.

### S2. Leptos hay Dioxus desktop (chốt D4)

- [x] Phụ thuộc: không có. File: `spike/ui-leptos/`, `spike/ui-dioxus/`.
- [x] Thay đổi: dựng màn hình "Thu chi" (danh sách và bộ lọc) bằng cả hai framework, dùng nguyên
  `styles.css` và dữ liệu thật từ bản sao DB.
- [x] Sống: so ảnh chụp với bản JS ở 1600x900, 1300x850, 1024x700 và zoom 130%. Thử cuộn chuột,
  phím tắt và gõ tiếng Việt có dấu (IME) trong ô lọc.
- [x] Hiệu năng: thời gian hiện 5.000 dòng, thời gian lọc khi gõ, RAM. So với bản JS.
- [x] Kết quả: ghi ADR chốt D4 vào `rust/DECISIONS.md`, kèm số liệu. Nhánh `spike/s2-leptos` và
  `spike/s2-dioxus`.

---

## Phase A: Tauri thay Electron (giao diện vẫn là JS)

### A1. `src-tauri/` + rusqlite

- [ ] Phụ thuộc: S1 đạt. File: `src-tauri/**`, `package.json`.
- [ ] Thay đổi: `read-state-file`, `write-state-file`, `write-state-delta`, `get-database-health`.
  Dùng đúng schema và câu SQL trong `main.js:1026-1365`.
- [ ] Unit: test Rust cho từng lệnh, dùng DB fixture.
- [ ] Sống: ghi một delta trong Tauri, mở lại bằng Electron 3.8.4, dữ liệu khớp (và làm ngược lại).
- [ ] Hiệu năng: thời gian `write-state-delta` trên DB thật, so với mốc.

### A2. Lớp nền tảng JS

- [ ] Phụ thuộc: A1. File: `js/core/platform.js` (mới), `js/utils.js`, `index.html`.
- [ ] Thay đổi:
  - `window.electronAPI` có cùng một bề mặt trên Electron và trên Tauri (dùng
    `withGlobalTauri: true`, không cần bundler).
  - `confirm` đồng bộ chuyển thành `await` (4 chỗ gọi).
- [ ] Sống: xoá phiếu rồi bấm Huỷ thì phiếu còn, bấm Đồng ý thì phiếu mất. Làm trên cả hai vỏ.
- [ ] Cần chủ dự án duyệt.

### A3. File, log, URL, phiên bản

- [ ] Phụ thuộc: A2. File: `src-tauri/src/commands/{files,system}.rs`.
- [ ] Thay đổi: `read-excel-file`, `save-excel-and-open`, `save-backup-on-exit`, `open-backup-folder`,
  `write-log`, `get-local-version`, `get-boot-session-id`, `open-external-url`.
  - `url-security.js` và `backup-store.js` được port qua `rust-anything bridge`/`record`/`gate`.
  - Đích cuối là `scaffold`; Tauri dùng thẳng `port.rs`.
- [ ] Sống:
  - Xuất Excel thì mở được trong Excel.
  - Sao lưu thì file xuất hiện trong thư mục backup.
  - Link Supabase và VietQR mở được, link lạ bị chặn.

### A4. In ấn

- [ ] Phụ thuộc: A2, S1. File: `src-tauri/src/commands/print.rs`.
- [ ] Thay đổi: `get-printers`, `print-window`, `print-html`, `print-html-to-pdf`, `print-to-pdf`.
  `printer-job.js` và `print-settings.js` được port qua rust-anything.
- [ ] Sống: in phiếu thu, phiếu xuất và hoá đơn ở khổ A4 và A5. So PDF với bản Electron từng trang
  (khác biệt dưới 1% điểm ảnh).
- [ ] Cần chủ dự án duyệt.

### A5. QC harness trên Tauri

- [ ] Phụ thuộc: A3, A4. File: `scripts/qc/tauri-harness.js` (dùng `tauri-driver`).
- [ ] Sống: các kịch bản `smoke`, `list-scroll`, `voucher-pane`, `work-tabs`, `verify-books-balanced`
  đạt ở cả 4 kích thước.

### A6. Cập nhật tự động + chuyển từ Electron sang Tauri

- [ ] Phụ thuộc: A5. File: `src-tauri/tauri.conf.json`, `.github/workflows/*`, `js/modules/inventory.js`.
- [ ] Thay đổi:
  - Dùng `tauri-plugin-updater` có ký số.
  - Bản Electron 3.9.x tải bộ cài Tauri về và chạy.
  - Lần mở đầu tiên, bản Tauri chép DB từ thư mục `userData` của Electron.
- [ ] Sống: máy thử đi từ 3.8.4 lên 3.9.x rồi lên Tauri, dữ liệu còn nguyên. Sau đó quay về Electron,
  dữ liệu vẫn còn.
- [ ] Cần chủ dự án duyệt (không đảo ngược được với máy khách). Gỡ Electron sau 2 tuần chạy ổn.

---

## Phase C: tách lõi JS, rồi chuyển sang Rust bằng rust-anything

Mỗi PR nhóm C1 **chỉ refactor JS, không đổi hành vi**.

Cách kiểm chứng chung cho C1: chạy `audit-books`, `audit-inventory`, `audit-partners`,
`verify-books-balanced` trên bản sao DB thật trước và sau mỗi PR. Hai lần chạy phải cho ra cùng
một kết quả JSON. Thêm vào đó, `npm test` phải xanh.

### C1a–C1f. Tách lõi headless vào `core/`

- [ ] Phụ thuộc: không có (bắt đầu ngay).
- [ ] Thay đổi: chuyển các hàm thuần và các hàm đọc `state` sang `core/<miền>.js`.
  - Mỗi hàm **nhận `state` làm tham số**, không dùng biến toàn cục.
  - Mỗi hàm được export theo tên, không chạm DOM.
  - Giao diện gọi qua lớp mỏng còn lại trong `js/`.
- [ ] Chia PR theo miền:

  | PR | Miền |
  |---|---|
  | C1a | `accounting-engine.js` + `accounting.js` (bút toán, khoá sổ, VAT) |
  | C1b | tồn kho, giá vốn, FIFO |
  | C1c | công nợ (`debts.js`, phần tính toán) |
  | C1d | báo cáo thuế, bảng cân đối, lưu chuyển tiền tệ (`tax-reports.js`), lương (`payroll-calc.js`) |
  | C1e | gộp dữ liệu đồng bộ (`cloud-sync.js`, phần thuần: dedupe, merge, diff, deletion markers) |
  | C1f | nhận diện và dedupe đối tác, hàng hoá, `state-diff`, tiện ích (`utils.js`, phần thuần) |

- [ ] Kết quả nhìn thấy: `rust-anything analyze` liệt kê `core/` là unit có export, và mức sẵn sàng
  lớn hơn 0.

### C2. Bắt đầu luồng whole-app (library)

- [ ] Phụ thuộc: C1a–C1f.
- [ ] Thay đổi:
  - Chạy `analyze --whole-app` trên `core/`.
  - Hỏi chủ dự án các câu theo `whole-app.md` mục 1, rồi ghi `rust/DECISIONS.md`, `MAP.md`,
    `GLOSSARY.md`, `RULES.md`. GLOSSARY ghi các thuật ngữ như phiếu, bút toán, TK 131/331, kỳ khoá
    sổ.
  - Chạy `app front-door --library`.
  - Chạy `obligations --evidence` và bổ sung case cho những gì còn thiếu.
- [ ] Kiểm chứng: `app replay` đạt 100% trên bản gốc. `rust-anything selftest` đạt.

### C3.x. Port từng unit (mỗi unit một PR, theo wave)

- [ ] Phụ thuộc: C2 và các unit ở wave trước.
- [ ] Thay đổi: `bridge --kind napi --end-state scaffold`, rồi `record --from-tests -- npm test`.
  - Thêm `--inputs` lấy từ dữ liệu thật đã ẩn danh: chứng từ có tiếng Việt có dấu, số lẻ, ngày đầu
    và cuối kỳ.
  - Ghi đồng hồ cố định bằng `--pin-clock`.
  - Sau đó chạy `build`, `diff`, `gate`, `app wire`.
- [ ] Unit: `diff` đạt N/N. `gate` đạt mà không có cờ nới lỏng nào. `app replay` đạt 100%, fallback
  rate giảm.
- [ ] Hiệu năng: `rust-anything bench` cho từng unit, chỉ để tham khảo; chi phí bridge sẽ mất ở phase D.

### C4. Lift thành crate `rd-core`

- [ ] Phụ thuộc: mọi C3.x đã xong.
- [ ] Thay đổi: `app lift`. `core/` được lift thành một crate Rust thuần. Các case quan trọng được
  chuyển thành test Rust.
- [ ] Kiểm chứng: fallback rate bằng 0, mọi crate qua `gate`, `obligations --check` không còn mục nào.
  Báo cáo liệt kê những mục đã waive hoặc attest; đó là quyết định của chủ dự án.

---

## Phase D: đưa `state` vào Rust

### D1. `rd-core` trong Tauri, đường đọc chạy ở chế độ shadow

- [ ] Phụ thuộc: A6, C4. File: `src-tauri/src/core.rs`, `js/core/platform.js`.
- [ ] Thay đổi:
  - Khi mở app, Tauri nạp `State` từ SQLite vào `rd-core`.
  - Thêm các lệnh đọc: danh sách, số dư, báo cáo, công nợ.
  - Giao diện JS vẫn tự tính, nhưng gọi thêm lệnh Rust và ghi lại mọi chỗ kết quả khác nhau.
- [ ] Sống: chạy một tuần trên máy thử với dữ liệu thật, không có mismatch nào.
- [ ] Hiệu năng: thời gian mở app và thời gian ra báo cáo, so với bản JS.

### D2. Ghi qua Rust

- [ ] Phụ thuộc: D1.
- [ ] Thay đổi: lưu, sửa, xoá chứng từ và ghi bút toán chạy trong `rd-core`. `rd-core` tự ghi SQLite.
  `state` trong JS chỉ còn là bản sao chép từ Rust.
- [ ] Sống: kịch bản nhập liệu một tháng (mua, bán, thu chi, khoá sổ) cho ra sổ sách khớp với bản JS
  từng dòng.
- [ ] Cần chủ dự án duyệt.

### D3. Đồng bộ Supabase bằng Rust

- [ ] Phụ thuộc: D2. File: `rd-core/src/sync/*` (dùng `reqwest` gọi REST và các RPC `rd_cloud_status`,
  `rd_sync_snapshot`).
- [ ] Thay đổi: đồng bộ chạy trong Rust, **giữ nguyên định dạng dữ liệu và schema máy chủ**.
- [ ] Sống: chạy `ten-station-stress-e2e` với các máy trộn lẫn bản JS và bản Rust, không mất dòng nào,
  không trùng dòng nào.
- [ ] Cần chủ dự án duyệt.

### D4. Gỡ `state` JS

- [ ] Phụ thuộc: D3.
- [ ] Thay đổi: xoá `js/state.js`, `persistence-bridge.js` và phần JS của cloud-sync. Giao diện JS chỉ
  còn gọi lệnh.
- [ ] Kiểm chứng: A5 xanh, `npm test` xanh (các test tính toán đã chuyển sang Rust).

---

## Phase E: giao diện Rust, từng màn hình

Các màn hình chuyển lần lượt và chạy chung một cửa sổ. Vì vậy theme Bình minh (D6) được áp vào bản JS
trước, ở E0. Sau đó bản Rust của từng màn hình chỉ cần giống bản JS đã đổi theme.

- [ ] **E0. Áp theme Bình minh vào bản JS.** Không phụ thuộc phase nào, làm được ngay.
  - Thay token Horizon trong `styles.css` bằng token ở `rust/design/binh-minh.md`.
  - Đóng gói font Be Vietnam Pro vào app, bỏ phần tải từ Google Fonts trong `index.html`.
  - Thêm dải chân trời, dòng bảng hai tầng, nút và badge bo tròn. Chế độ tối là mặc định.
  - Kiểm chứng: các kịch bản QC hiện có đều đạt. Chủ dự án duyệt ảnh chụp ở 1600x900 và 1024x700.

Kiểm chứng chung cho mỗi PR nhóm E (theo playbook Visual parity):

- So ảnh chụp với bản JS đã áp Bình minh ở 1600x900, 1300x850, 1024x700 và zoom 130%.
- Các kịch bản QC của màn hình đó phải đạt.
- Phím tắt, gõ tiếng Việt có dấu và cuộn chuột hoạt động.

Mọi PR nhóm E cần chủ dự án duyệt. Bản JS của màn hình chỉ bị xoá khi bản Rust đã chạy ổn trên máy
thử.

- [ ] **E1. Khung giao diện.** Phụ thuộc S2, D1.
  - App Leptos (hoặc Dioxus) chạy chung cửa sổ với JS và dùng chung `styles.css`.
  - Thanh tab (`workspace-tabs`) mở được cả màn hình JS lẫn màn hình Rust.
  - Có hệ thống modal, toast và bảng dữ liệu dùng chung (thay `ui-framework.js`).
- [ ] **Thứ tự chuyển màn hình:**

  | PR | Màn hình | Ghi chú |
  |---|---|---|
  | E2 | Dashboard | chỉ đọc |
  | E3 | Đối tác | |
  | E4 | Hàng hoá, tồn kho | |
  | E5 | Thu chi | chờ D2 |
  | E6 | Mua hàng (hoá đơn, đơn mua, trả hàng) | |
  | E7 | Bán hàng (hoá đơn, trả hàng, báo giá, mẫu) | |
  | E8 | Công nợ | |
  | E9 | Báo cáo, báo cáo thuế | |
  | E10 | Lương, tài sản cố định, dự phòng, lịch thuế | |
  | E11 | Cài đặt, đăng nhập và phân quyền | |
  | E12 | Form chứng từ và tài liệu in | |

  Ở E12, `voucher-print-document.js` trả về chuỗi HTML, nên port được qua rust-anything với case
  thật.
- [ ] **E13. Gỡ JS.** Xoá `js/`, các thẻ `<script>` và Node khỏi quá trình chạy app. QC harness chạy
  thẳng trên app Rust.

## F1. Dọn dẹp sau khi chuyển

Đề xuất thêm một lượt reshape `rd-core`, làm từng thay đổi một và `cargo test` phải xanh sau mỗi lần:

- Gộp những unit chỉ tồn tại vì cách bố trí cũ.
- Đổi tiền tệ sang số nguyên. Việc này phải có `known-diffs` và chủ dự án duyệt.
- Thay regex bằng parser có kiểu dữ liệu rõ ràng.

## Chưa chứng minh được

- WebView2 có in thẳng ra máy in có tên mà không hiện hộp thoại hay không (S1).
- Leptos hay Dioxus giữ được giao diện, IME tiếng Việt và hiệu năng với danh sách dài hay không (S2).
- Lõi JS có tách được mà không đổi hành vi hay không. Các hàm "chạm DOM" thường vừa tính vừa vẽ,
  nên số 23% lõi thuần là cận dưới (C1).
- Chi phí nạp toàn bộ `State` vào Rust khi mở app với DB lớn nhất hiện có (D1).
- Tương thích đồng bộ khi các máy chạy trộn lẫn bản JS và bản Rust (D3).
- Ước tính thời gian là ước đoán. Sau S1, S2 và C1a sẽ có số liệu để ước tính lại.
