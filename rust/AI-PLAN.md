# Kế hoạch đưa AI vào phần mềm kế toán Rạng Đông

Trạng thái: bản nháp để chủ dự án đọc và chốt các câu hỏi ở mục "Quyết định". Chưa có code.
Ngày: 2026-12-04. Kế hoạch này đi cùng `rust/PLAN.md` (chuyển sang Tauri và `rd-core`).

## Mục tiêu

- Kế toán nhập ít hơn, tra cứu nhanh hơn và thấy lỗi sớm hơn.
- Sổ sách vẫn đúng tuyệt đối.
- Dữ liệu khách hàng không ra khỏi máy nếu chủ dự án chưa đồng ý.

## Nguyên tắc

1. **AI không tự ghi sổ.**
   - AI chỉ đọc dữ liệu qua các công cụ có kiểu rõ ràng, hoặc đề xuất một phiếu nháp.
   - Phiếu nháp đi qua đúng các bước kiểm tra đang có: kỳ khoá sổ, danh mục tài khoản, tồn kho âm.
   - Người dùng bấm "Ghi sổ" thì phiếu mới vào sổ.
   - Nhật ký hoạt động ghi phiếu đó do AI đề xuất và ai đã duyệt.
2. **AI không làm tính toán tiền.**
   - Mọi con số trong câu trả lời đều do lõi kế toán tính: công nợ, số dư, doanh thu, tồn kho.
   - Mô hình chỉ chọn công cụ, gọi công cụ và diễn đạt kết quả.
   - Kết quả tool có số tiền thì câu trả lời phải trích nguyên số đó. Kiểm thử (eval) bắt mọi lệch.
3. **Việc gì làm được bằng luật thì không dùng AI.**
   - Hoá đơn điện tử Việt Nam có file XML theo chuẩn của Tổng cục Thuế, nên nhập hoá đơn XML là việc của bộ đọc
     XML, không cần AI.
   - Lịch thuế đã có trong `tax-calendar.js`. Danh sách "Việc cần xử lý" đã có luật kiểm tra.
   - AI chỉ nhận phần luật không làm được:
     - đọc ảnh chụp hoặc PDF scan;
     - khớp tên hàng viết khác nhau;
     - hỏi đáp bằng câu tự nhiên;
     - giải thích nguyên nhân.
4. **App phải chạy đủ khi không có AI.**
   - Không có mạng, không có khoá API hoặc chủ dự án tắt AI: mọi tính năng hiện tại vẫn chạy.
   - Nút AI ẩn đi, không báo lỗi.
5. **Ranh giới rõ ràng.**
   - Khoá API, lệnh gọi mạng và bộ lọc dữ liệu nằm ở phía Rust của Tauri.
   - Giao diện JS hoặc Leptos không cầm khoá API và không gọi thẳng ra ngoài.

## Việc nên làm, xếp theo giá trị và rủi ro

| # | Tính năng | Dùng AI? | Giá trị | Rủi ro | Ghi chú |
|---|---|---|---|---|---|
| 1 | Nhập hoá đơn điện tử từ file XML | Không | Cao | Thấp | Đọc XML, khớp mã số thuế với đối tác, ra phiếu mua nháp |
| 2 | Khớp dòng hàng trên hoá đơn với danh mục sản phẩm | Có, chỉ gợi ý | Cao | Thấp | Gợi ý 3 sản phẩm gần nhất, người dùng chọn. App nhớ lựa chọn cho lần sau |
| 3 | Hỏi đáp số liệu bằng tiếng Việt | Có | Cao | Trung bình | Ví dụ: "Công nợ anh Tâm tới 30/11 là bao nhiêu?" Trả lời bằng số do lõi tính |
| 4 | Giải thích "Việc cần xử lý" và gợi ý cách sửa | Có | Trung bình | Thấp | Luật hiện có tìm ra lỗi, AI viết lời giải thích và đề xuất phiếu sửa nháp |
| 5 | Đọc hoá đơn giấy, ảnh chụp hoặc PDF scan | Có | Trung bình | Trung bình | Ra phiếu nháp, ô nào AI không chắc thì tô vàng |
| 6 | Tóm tắt cuối tháng cho chủ doanh nghiệp | Có, chạy theo lô | Trung bình | Thấp | Chạy ban đêm, dùng Batch API rẻ hơn khoảng một nửa |
| 7 | Gợi ý tài khoản và diễn giải cho phiếu kế toán nhập tay | Có, chỉ gợi ý | Thấp | Trung bình | Chỉ làm khi tính năng 3 đã qua kiểm thử |

Tính năng 1 không dùng AI nhưng đứng đầu bảng. Nó tiết kiệm nhiều công nhập nhất và là nền cho tính năng 2.

## Kiến trúc

```
Giao diện (JS bây giờ, Leptos sau E1)
  │  invoke("ai_ask", { question }) / invoke("ai_extract_invoice", { file })
  ▼
src-tauri: crate rd-ai
  ├─ khoá API: Windows Credential Manager (crate keyring), không lưu trong DB, không đồng bộ
  ├─ bộ lọc dữ liệu: bỏ số điện thoại, địa chỉ, mã số thuế; tuỳ chọn đổi tên đối tác thành KH_001…
  ├─ vòng lặp tool: POST https://api.anthropic.com/v1/messages (HTTP thường bằng reqwest)
  ├─ nhật ký AI: bảng ai_log trong SQLite (thời gian, công cụ đã gọi, số token, chi phí; không lưu dữ liệu thô)
  └─ công cụ ──► lõi kế toán
                   bây giờ: lõi JS headless (js/core, C1) chạy trong webview
                   sau D1: rd-core (Rust)
```

- **Giao tiếp mô hình.** Anthropic chưa có SDK Rust chính thức, nên `rd-ai` gọi thẳng HTTP tới Messages API. Mô
  hình mặc định là `claude-opus-5-5`.
  - Hỏi đáp: effort `low` hoặc `medium`. Đọc hoá đơn: effort `high`.
  - Chủ dự án có thể chọn `claude-sonnet-5-5` hoặc `claude-haiku-5-5` cho một tính năng sau khi AI1 đo được chất
    lượng và chi phí. Đó là quyết định của chủ dự án.
- **Công cụ.**
  - Mỗi công cụ là một hàm của lõi, có schema với `strict: true`:
    - `cong_no_doi_tac(doi_tac, den_ngay)`
    - `so_du_tai_khoan(ma_tk, den_ngay)`
    - `tim_chung_tu(bo_loc)`
    - `doanh_thu(tu_ngay, den_ngay, nhom_theo)`
    - `ton_kho(san_pham, den_ngay)`
    - `lap_phieu_nhap(nhap)` (chỉ ghi vào bảng nháp)
  - Model này không cho ép gọi tool (forced `tool_choice` trả lỗi 400), nên dùng `tool_choice: auto` và nêu rõ tên
    công cụ trong prompt hệ thống.
- **Tên và schema công cụ giữ cố định.** Khi `rd-core` thay lõi JS ở phase D, chỉ phần chạy bên dưới đổi. Nhờ vậy AI
  không phải chờ phase C/D xong mới bắt đầu.
- **Prompt hệ thống và danh sách công cụ không đổi giữa các lần gọi**, để dùng prompt caching. Phần này gồm:
  - bảng thuật ngữ: phiếu thu, phiếu chi, bút toán, TK 131/331, kỳ khoá sổ;
  - danh mục tài khoản TT99/TT200.
- **Đọc hoá đơn.** Ảnh và PDF gửi dạng khối `document` hoặc `image`. Kết quả trả về theo `output_config.format`
  (structured output), nên luôn ra JSON đúng schema phiếu mua.
- **Từ chối và lỗi.**
  - Luôn kiểm tra `stop_reason` trước khi đọc nội dung, kể cả trường hợp `refusal`. Bật `fallbacks: "default"`.
  - Lỗi mạng hoặc 429: báo "AI đang bận, thử lại sau". Không ảnh hưởng thao tác kế toán.
- **Nhiều máy.**
  - Phiếu nháp nằm ở máy tạo ra nó cho tới khi được ghi sổ. Sau đó phiếu đồng bộ như mọi phiếu khác.
  - Không đồng bộ khoá API và `ai_log`.

## Dữ liệu và pháp lý

- Mặc định, không có dữ liệu nào ra khỏi máy. Khi bật AI, chủ dự án chọn một trong ba mức:
  1. **Chỉ số liệu:** chỉ gửi số tiền, ngày và mã tài khoản. Đối tác bị đổi thành mã, ví dụ KH_001.
  2. **Có tên đối tác:** câu trả lời tự nhiên hơn.
  3. **Có ảnh hoá đơn:** cần cho tính năng 5.
- Trước khi gửi dữ liệu cá nhân ra nước ngoài, phải kiểm tra với luật sư:
  - Nghị định 13/2023/NĐ-CP về bảo vệ dữ liệu cá nhân, và luật bảo vệ dữ liệu cá nhân có hiệu lực từ 2026. Việc
    chuyển dữ liệu ra nước ngoài có thể phải lập hồ sơ đánh giá tác động.
  - Tên đối tác là cá nhân và số điện thoại là dữ liệu cá nhân.
  - Ngày hiệu lực và nghĩa vụ cụ thể chưa được kiểm chứng ở đây.
- Thời gian lưu dữ liệu phía nhà cung cấp:
  - Xem điều khoản của tài khoản API, và xin zero data retention nếu cần.
  - Các model Fable không chạy dưới zero data retention, nên chỉ dùng họ Opus, Sonnet hoặc Haiku.
  - Có thể giới hạn vùng xử lý bằng tham số `inference_geo`.
- Phương án chạy trên máy:
  - Một mô hình nhỏ chạy cục bộ qua llama.cpp hoặc mistral.rs.
  - AI1 đo phương án này như một nhánh so sánh.
  - Dự đoán: mô hình 7–14B gọi tool tiếng Việt kém hơn rõ rệt. Đây là phỏng đoán, cần số liệu.

## Các bước (mỗi bước một PR, có kiểm chứng)

### AI0. Bộ kiểm thử trước, code sau

- Thu 60–100 câu hỏi thật của kế toán, kèm đáp án do lõi kế toán tính trên bản sao DB.
- Đáp án số phải khớp tuyệt đối.
- Thu 30 hoá đơn: 15 file XML, 15 ảnh hoặc PDF scan. Các trường được kiểm bằng tay.
- Bộ kiểm thử nằm ngoài repo vì chứa dữ liệu khách hàng. Repo chỉ giữ script chạy và bản đã ẩn danh.
- Kiểm chứng: script chạy được trên lõi JS và cho 100% đúng khi thay AI bằng lệnh gọi công cụ viết sẵn.

### AI1. Nhập hoá đơn XML (không AI), rồi khớp dòng hàng

- Phụ thuộc: A3 (lệnh đọc file trong Tauri). Không cần AI0 cho phần XML.
- Bộ đọc XML viết bằng Rust trong `src-tauri`, tạo phiếu mua nháp.
- Khớp dòng hàng:
  - Trước tiên dùng luật: mã hàng, tên đã bỏ dấu, các lựa chọn đã nhớ.
  - Phần còn lại mới gửi AI để gợi ý. Mặc định chỉ gửi tên hàng, không gửi tên đối tác.
- Kiểm chứng:
  - 15/15 hoá đơn XML ra phiếu nháp đúng từng dòng, từng đồng.
  - Đo tỉ lệ dòng tự khớp được, tỉ lệ AI gợi ý đúng ở vị trí số 1, chi phí mỗi hoá đơn.

### AI2. Hỏi đáp chỉ đọc

- Phụ thuộc: AI0, A3. Cần chủ dự án duyệt mức dữ liệu được gửi đi.
- Gồm `rd-ai`, khoá API trong Credential Manager, bộ lọc dữ liệu, 5 công cụ đọc và khung chat trong app.
- Kiểm chứng:
  - Bộ câu hỏi AI0 đạt từ 95% trở lên. Số tiền trong câu trả lời khớp 100% với số của công cụ.
  - Gặp câu hỏi ngoài phạm vi, AI nói không trả lời được thay vì đoán.
  - Đo chi phí và thời gian trả lời trung vị, so với nhánh mô hình chạy trên máy.

### AI3. Giải thích "Việc cần xử lý" và đề xuất phiếu sửa nháp

- Phụ thuộc: AI2.
- Phiếu nháp đi qua đúng các bước kiểm tra của lõi trước khi người dùng thấy nút "Ghi sổ".
- Kiểm chứng: với các mục trong danh sách hiện có trên bản sao DB, phiếu đề xuất ghi sổ được và làm mục đó biến mất.
  Không mục nào khác đổi.

### AI4. Đọc hoá đơn ảnh hoặc PDF scan

- Phụ thuộc: AI1. Cần chủ dự án duyệt việc gửi ảnh hoá đơn ra ngoài.
- Kiểm chứng: 15 hoá đơn scan, đo tỉ lệ trường đúng. Mọi trường sai đều phải là ô được tô vàng, không có trường sai
  nào nằm im mà không cảnh báo.

### AI5. Tóm tắt cuối tháng chạy theo lô

- Phụ thuộc: AI2. Dùng Batch API.
- Kiểm chứng: mọi số trong bản tóm tắt khớp báo cáo của app.

## Quyết định chủ dự án cần chốt

- [ ] **AI-D1. Nơi chạy mô hình.** Đề xuất: dùng cloud cho AI2–AI5. AI1 đo thêm nhánh chạy trên máy trước khi chốt.
- [ ] **AI-D2. Mức dữ liệu được gửi đi.** Đề xuất: mặc định "chỉ số liệu", từng máy tự bật mức cao hơn.
- [ ] **AI-D3. Khoá API và chi phí.** Đề xuất: một khoá API của công ty, đặt giới hạn chi tiêu theo tháng ở phía
  nhà cung cấp, và hiện chi phí trong app.
- [ ] **AI-D4. Thứ tự làm.** Đề xuất: AI1 (XML), rồi AI2, AI3, AI4, AI5.
- [ ] **AI-D5. Kiểm tra pháp lý** về chuyển dữ liệu cá nhân ra nước ngoài trước khi bật AI2 với mức dữ liệu có tên.

## Liên hệ với kế hoạch Rust

- AI không chặn và không bị chặn bởi phase C/D. Công cụ gọi lõi JS bây giờ và gọi `rd-core` sau D1.
- Khung chat và màn hình nhập hoá đơn là màn hình mới. Nên viết thẳng bằng Leptos khi E1 xong, thay vì viết bằng JS
  rồi viết lại.
- Bản tạm trước E1: một ô chat JS đơn giản gọi `invoke("ai_ask")`.
