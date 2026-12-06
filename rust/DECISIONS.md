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

---

# ADR của luồng whole-app (C2)

Các ADR dưới đây theo mẫu của rust-anything (`whole-app.md` mục 1). Số ADR không bao giờ đánh lại; đổi quyết
định thì thêm ADR mới thay cho ADR cũ.

- ADR-001 là quyết định duy nhất `rust-anything analyze --whole-app core` tự đưa ra (công cụ gọi nó là "D1",
  không phải D1 của PLAN).
- ADR-002 đến ADR-013 là Q1–Q12 của `rust/REVIEW.md` mục 4, theo câu trả lời đề xuất, trừ ADR-003 (ghi rõ chỗ khác). Chủ dự án chưa trả lời.
- ADR-014 đến ADR-016 là quyết định C2 phải chọn để chạy được luồng.

Mọi ADR ở đây có trạng thái **đề xuất, chờ chủ dự án duyệt**. Không ADR nào làm việc khó đảo ngược: chưa có unit
nào được bridge, chưa có crate unit nào, chưa đổi file nào của app.

## ADR-001: Lõi là một library, cửa trước là API công khai của crate Rust

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Context: `analyze --whole-app core` cho "shape: library", một entry point `rd-core-js` (`.`), không có
dependency. 17 unit, 237 export công khai.
Decision: port mọi export theo dạng library. API công khai của crate Rust là cửa trước.
Consequences: không có `app record` (không có process để chạy lại). Bằng chứng là case `record` của từng unit.

## ADR-002 (Q1): Thư mục gốc của whole-app là `core/`

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Context: rust-anything đặt `rust/` trong thư mục gốc được chọn. `core/` là bản CommonJS sinh từ `js/core` bằng
`node scripts/core-cjs.js`, có `package.json` riêng, chỉ chứa 17 file miền.
Decision: chạy mọi lệnh rust-anything với gốc là `core/`.
Consequences: phần của công cụ nằm ở `core/rust/` (xem ADR-014). Không sửa tay file `.js` trong `core/`: sửa
`js/core` rồi sinh lại.

## ADR-003 (Q2): Export qua bản sao `core/`, không qua shim trong `index.html`

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06). Khác câu trả lời đề xuất của Q2, nên chủ dự án phải chọn.
Context:
- Đề xuất của Q2 trong `rust/REVIEW.md`: thêm một shim `module` trong `index.html` trước các script core, rồi mỗi file
  trong `js/core` có đúng một dòng `module.exports = { ... }` không điều kiện.
- C1g làm cách khác: `node scripts/core-cjs.js` sinh `core/`, mỗi file có `require` cho tên dùng từ file khác và một
  `module.exports` ở cuối. `js/core` và `index.html` không đổi.
Decision: giữ cách của C1g, không thêm shim. Lý do: app không đổi gì, còn công cụ thấy đủ 237 export và 5 wave.
Consequences:
- `core-cjs-tests.js` và `node scripts/core-cjs.js --check` canh `core/` khớp `js/core`.
- Generator là một chỗ có thể sai: ADR-016 là một lỗi như vậy.
- Nếu chủ dự án chọn shim, `core/` bỏ đi và gốc whole-app chuyển về `js/core` (ADR-002 đổi theo).

## ADR-004 (Q3): Phạm vi port

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: chỉ 17 file miền trong `core/`. File UI ở lại JS tới phase E. File vỏ đi theo A3/A4.
Consequences: lift library cần mọi export có bản Rust. 9 export `bridge` giữ ở JS (xem `rust/MAP.md`) phải có
hướng xử lý trước C4.

## ADR-005 (Q4, PLAN D2): Mức "giống hệt"

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: khớp tuyệt đối. Không `--float-tolerance`, không `--ignore-key-order`. Lỗi so theo loại; hàm có thông
báo hiện lên giao diện thêm `--messages`.
Consequences: thứ tự key đi vào JSON đồng bộ và chuỗi băm, nên port dùng `indexmap`.

## ADR-006 (Q5): Locale cho so sánh chuỗi

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: cố định `vi`. Có case tên tiếng Việt có dấu.
Consequences: các `localeCompare` không truyền locale được ghi theo locale mặc định của node lúc `record`. Phải
kiểm locale đó là `vi`, hoặc ghi lại với locale cố định, trước unit đầu tiên có `localeCompare`.

## ADR-007 (Q6): Tương thích

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: giữ nguyên schema SQLite, định dạng row đồng bộ (tiền tố `v_`, `p_`, `part_`, `cash_`, `escrow_`,
`emp_`, `fa_`, `pay_`), row `metadata`, `sync_signal`, tombstone, và chuỗi băm UTF-16 của `cloudSyncHashContent`.
Consequences: máy JS và máy Rust chạy chung được suốt D3.

## ADR-008 (Q7): Tiền tệ

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: `f64` và các hàm `js::` tới hết D3. Số nguyên đồng chỉ làm sau khi mọi máy chạy Rust.
Consequences: đổi kiểu là một bước reshape riêng, có `known-diffs` riêng và cần chủ dự án duyệt.

## ADR-009 (Q8, PLAN D3): Cách chuyển

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: một máy thử trước, luôn có đường quay lại. Không máy nào đổi định dạng đồng bộ khi còn máy JS.

## ADR-010 (Q9, PLAN D5): Sửa code trong lúc chuyển

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: đóng băng một file miền trong lúc unit của nó ở C3. Mọi sửa khác chạy `rust-anything map core`, rồi
`record` lại.

## ADR-011 (Q10): Đích cuối từng unit

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: `--end-state scaffold`. Lift xoá phần bridge.

## ADR-012 (Q11): Điểm dừng chờ duyệt

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: dừng sau mỗi wave. `analyze --whole-app core` cho 5 wave (0–4).

## ADR-013 (Q12): Thư viện

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Decision: `rusqlite` (đã dùng ở A1), `indexmap`, `reqwest` cho D3. `fancy-regex` chỉ khi không viết lại được
regex có lookaround. `icu_collator` cho `localeCompare`.
Consequences: `analyze --whole-app core` không liệt kê dependency nào cho `core/`. Các crate trên chỉ vào khi
unit cần.

## ADR-014: Hai thư mục `rust/`

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Context: rust-anything đọc và ghi `<gốc>/rust/`, tức `core/rust/` (ADR-002). Kế hoạch và quyết định của dự án đã
nằm ở `rust/` của repo.
Decision:
- `rust/` của repo giữ tài liệu cho người: `PLAN.md`, `REVIEW.md`, `DECISIONS.md`, `MAP.md`, `GLOSSARY.md`,
  `research/`.
- `core/rust/` giữ phần công cụ đọc: `RULES.md`, `app/` (cửa trước), `inputs/`, rồi các crate unit, `audit.jsonl`
  và `PORT_MAP.md` ở C3.
Consequences: `rust-anything rules core` đọc `core/rust/RULES.md`. `node scripts/core-cjs.js` chỉ đụng file `.js`
ở gốc `core/`, nên không xoá `core/rust/`.

## ADR-015: Case của C2 là file `--inputs`, không phải crate

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Context: `record` cần một crate do `bridge` tạo. Bridge bây giờ sẽ chốt kiểu bridge và đích cuối trước khi chủ dự
án duyệt ADR-011 và chọn napi hay wasm (xem `rust/MAP.md`).
Decision: C2 chỉ commit đầu vào cho `record --inputs`, trong `core/rust/inputs/`:
- `<unit>.tests.jsonl`: các lời gọi bộ test thật làm vào hàm của `core/`, sinh bằng `node scripts/core-inputs.js`.
- `<unit>.cases.jsonl`: case viết thêm cho phần test không chạm tới, sinh bằng `node scripts/core-cases.js`. Dữ
  liệu bịa, theo hình dạng sổ thật.
`node scripts/core-evidence.js` bridge và record mọi unit trong một bản sao tạm của `core/`, rồi ghi
`rust/research/c2-evidence.md`.
Consequences: C3 bridge từng unit, rồi `record --pin-clock --inputs` với hai file trên. Phải bỏ dòng của export mà
`bridge` giữ ở JS, vì `record` từ chối chúng.

## ADR-016: `core/month-close.js` giữ biến `root` của IIFE

Status: đề xuất, chờ chủ dự án duyệt (2026-12-06)
Context: `js/core/month-close.js` bọc trong `(function (root) { ... })(window hoặc globalThis)` và đọc
`root.faDepEntries`, `root.computeDashboardHealth`, `root.computePayrollAccrualSuggestions` trong thân hàm.
Generator cũ bỏ lớp bọc nhưng không khai báo `root`, nên `computeMonthCloseSteps` trên `core/` luôn ném
`ReferenceError: root is not defined` với tháng hợp lệ, còn `js/core` trả 9 bước.
Decision: `scripts/core-cjs.js` sinh `const root = <đối số của IIFE>;` khi thân hàm còn dùng tham số đó.
`tests/core-cjs-tests.js` so `computeMonthCloseSteps` của `core/` với `js/core`.
Consequences: trong node, `root` là `globalThis`, không có ba hook trên, nên `core/` đi nhánh "na". Trong app, ba
hook là hàm của module UI. Hướng xử lý cho C3 nằm ở `rust/MAP.md`, mục câu hỏi mở.
