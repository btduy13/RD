# Port rules

Behavior the port must keep exactly, learned from corrections. Every agent prompt rust-anything writes includes these rules. Edit them by hand, or add one with `rust-anything rules --add`.

- Port theo hành vi của core/ (mọi file lõi đều nạp, như trong app): phép thử typeof X === "function" với tên của một file lõi khác luôn đúng, nên port nhánh đúng. Ví dụ: tax-reports-core.js trPartnerDebtSides luôn lấy phải thu, phải trả theo công nợ chi tiết, nên buildBalanceSheet trả partnerBased: true. (Đã kiểm: index.html nạp đủ 17 file lõi, và không file nào ngoài js/core định nghĩa lại các tên được thử.)
- Tiền giữ f64 và làm tròn bằng các hàm js:: của rust-anything; so khớp tuyệt đối, không --float-tolerance, không --ignore-key-order; object có thứ tự key dùng indexmap (ADR-005, ADR-008, đề xuất).
- cloudSyncHashContent (sync-core.js) băm theo đơn vị UTF-16: độ dài và từng mã là charCodeAt, tức encode_utf16 trong Rust, không phải byte hay char; Math.imul và >>> 0 là phép nhân u32 tràn vòng (wrapping_mul); kết quả in cơ số 36 (ADR-007, đề xuất).
- Mọi accountingStandard khác "TT133" sau trim và viết hoa, kể cả "TT200", rỗng hay null, đọc như TT99 (chart-of-accounts.js normalizeAccountingStandard).
- Hàm nằm trong object options (ví dụ dedupeProductCatalogOnState options.touchUpdatedAt, app gọi ở js/utils.js:410 với touchEntityUpdatedAt) không qua được cầu JSON. Bản Rust chỉ có nhánh không callback. Trước khi app gọi bản Rust, đổi callback thành dữ liệu (ví dụ cờ touch + thời điểm) hoặc giữ export đó ở JS; quyết định thuộc chủ dự án.
- Export trả về Map (ví dụ utils-core buildPartnerLookup byExactId) không qua được wire nhị phân: utils-core-rs/src/wire.rs có một sửa tay (unwirable → wire::MISMATCH) để lượt gọi đó đi qua JSON. `rust-anything refresh` viết lại wire.rs và xoá sửa đó; sau mỗi refresh phải thêm lại rồi chạy diff.
- Date của app đọc theo giờ Asia/Saigon có lịch sử (+8 năm 1970, +9 năm 1945, ...), không phải +7 cố định. Chỉ dùng +7 cố định khi kết quả không đổi với ngày trước 1975 (tax-rules: mọi mốc quy tắc từ 2024 trở đi).
