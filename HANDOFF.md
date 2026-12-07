# Handoff: RD Accounting, hiện trạng ngày 07/12/2026

File này là điểm bắt đầu cho người (hoặc agent) nhận việc tiếp. Mỗi khi trạng thái thay đổi thì viết lại file này, đừng viết nối thêm vào cuối.

## 1. Bản đang chạy

| Bản | Trạng thái | Nội dung chính |
|---|---|---|
| v3.8.6 | đã phát hành | Không xóa mã hàng mà dòng chứng từ còn dùng: merge cloud giữ lại mã, có thẻ sửa an toàn ở tab Kho. |
| v3.8.7 | đã phát hành (06/12) | Nút "Khôi phục mã này" cho từng mã, ô tìm mã, kèm sẵn dữ liệu của 40 mã bị xóa nhầm (`js/data/bundled-product-restore.js`). |
| v3.9.0 | nhánh `release/3.9.0`, PR vào `main` | Gộp tất cả nhánh đang mở (xem mục 3). |

- Chỉ phát hành bản **Electron** (`rd-accounting-setup-<ver>.exe`, kèm `.blockmap` và `.sha256`). Bản Tauri **chưa** phát hành. `js/core/update-offer.js` chỉ chọn bản Tauri khi release có `rd-accounting-tauri-setup-<ver>.exe`.
- Máy chính (admin) đang chạy một bản 3.8.7 build tay từ nhánh audit, cùng số phiên bản với bản 3.8.7 đã phát hành, nên sẽ không được báo cập nhật lên 3.8.7. Từ 3.9.0 trở đi thì tự cập nhật bình thường.

## 2. Sổ thật: mã hàng bị xóa nhầm

- Nguyên nhân: các bản cũ hơn 3.8.6 cho phép xóa mã hàng, hoặc gộp mã khác hoa/thường, trong khi chứng từ vẫn còn dùng mã đó. Dấu xóa (`p_<id>`, `_deleted`) lan qua cloud sang mọi máy. Bản 3.8.6 đã chặn: `cloudSyncFindProductsOnLiveVouchers` trong `js/cloud-sync.js` và `mergeSyncStates` trong `js/core/sync-core.js`.
- **OND25BM** đã khôi phục trên sổ thật ngày 06/12 và đã đồng bộ lên cloud. Hai dấu xóa thừa `p_ONd25BM` / `v_ONd25BM` vô hại.
- **40 mã** có sẵn dữ liệu trong bản 3.8.7+. Nhân viên khôi phục khi cần: tab Kho → thẻ "… mã hàng còn trên chứng từ nhưng không có trong danh mục" → gõ mã → "Khôi phục mã này". Mỗi lần chỉ khôi phục một mã, rồi mã đó đồng bộ lên cloud.
  - Dữ liệu lấy từ bản sao lưu cuối cùng trước lúc xóa. Hầu hết các mã khớp nhau ở 36–84 bản sao lưu.
  - Riêng CUMU114X10 dùng tồn đầu kỳ 4 (suy luận). Lý do: đợt gộp mã 03/07 cộng tồn đầu kỳ của hai mã trùng tên chỉ khác hoa/thường, là 10 và −6. MSD25BM và CHD25BM cũng bị gộp đúng kiểu đó.
  - 12 mã về lại với tồn âm (ví dụ NG40/25BM, MND253/4BM). Bốn mã có tồn đầu kỳ âm sẵn trong bản sao lưu. Kế toán cần xem lại.
  - Có thể gộp sau (chủ quyết): CRT253/4PPR ↔ CRT253/4PPRDEN, CBL1000LD-QC ↔ CBL1000LD, NG40/25BM ↔ NG40/25PPRVN.
- **Chưa xử lý, cần chủ quyết:**
  - AA: bản ghi "aaaa" là dữ liệu thử, nhưng nằm trên dòng bán thật BH45277. Cần chọn mã đúng.
  - NOI60BM, NOI271.8, NOI90BM, TT9060BM (phiếu BH45013): cần tạo mã mới hoặc đổi dòng sang mã có sẵn.
  - "hàng trả lại" (BTL06932) là dòng trống.
  - SP_GENERIC (282 dòng) là mã hệ thống cho dòng nhập Excel không có mã. Cứ để nguyên.
- Báo cáo đầy đủ và file khôi phục nằm trên máy chính: `%APPDATA%\rd-accounting\backup\missing-products-restore-20261206\`. Bản sao lưu trước lần khôi phục OND25BM: `%APPDATA%\rd-accounting\backup\pre-ond25bm-restore-20261206_213919`.
- Chưa xác nhận được OND25BM có giữ được qua lần đồng bộ của máy nhân viên hay không (đêm 06/12 chưa máy nào đồng bộ). Đọc code thì thấy: một dòng còn sống trên cloud sẽ thắng dấu xóa cũ trên máy khác, trừ khi máy đó đang có lệnh xóa chờ đẩy lên (`js/cloud-sync.js`, quanh `cloudSyncShouldKeepLocalDeletion`).

## 3. Nhánh và PR

v3.9.0 (`release/3.9.0`) gộp các nhánh sau, theo thứ tự:
1. `fix/audit-3.8.6` (PR #32): sửa lỗi audit, thẻ cảnh báo, tăng tốc khởi động và tính lại sổ.
2. `refactor/c1-on-3.8.7` (PR #33): lõi kế toán chạy không cần giao diện (C1a–C1g) trong `js/core`, bản sao CJS trong `core/`.
3. `feat/d1-core-shadow` (PR #34 C2, #35 C3, #36 D1): 17 unit Rust trong `core/rust/*-rs`. Rust chạy shadow dưới Tauri; Electron vẫn chạy hoàn toàn bằng JS.
4. `fix/voucher-id-allocation` (PR #37): cấp số chứng từ không phải quét cả dải số.
5. `docs/ai-plan` (gồm `feat/e0-binh-minh-theme` PR #6, `docs/d4-ui-framework` PR #15, PR #16): giao diện **Bình minh**, mặc định nền tối (mỗi máy tự chuyển một lần), font Be Vietnam Pro đóng gói trong `fonts/`, ADR D4 và kế hoạch AI.

Chuỗi PR C1 cũ (#9–#14, #17, #18) đã nằm trong #33/#36. Sau khi PR 3.9.0 được merge thì đóng các PR này.

Khi gộp, xung đột được xử lý như sau:
- `index.html`: lấy font nội bộ của E0.
- `styles.css`: giữ cả hai khối; lớp Bình minh nằm cuối cùng.
- `rust/DECISIONS.md`: lấy bản của HEAD (có thêm ADR-001…016).
- `package.json`: thêm `test:voucher-id-allocation`.

## 4. Chuyển sang Rust

- Kế hoạch: `rust/PLAN.md` (pha A–F). Bản đồ unit: `rust/MAP.md`. Đánh giá: `rust/REVIEW.md`. Quyết định: `rust/DECISIONS.md`.
- C1 xong (lõi headless). C2 có bản ghi whole-app. C3: 17 unit "gate exact" (MAP.md). Bản replay của app là 23571/23571, nhưng 47/237 export vẫn trả lời bằng JS (`core/rust/app/replay-report.md`). Riêng phần tóm tắt trong MAP.md vẫn ghi số cũ (0/0, 237/237), cần sửa lại.
- D1: `src-tauri/src/core_shadow.rs`. JS là nguồn đúng; Rust chỉ được gọi mẫu và ghi khác biệt vào `userData/core_shadow.jsonl`. Ở bản release phải bật bằng `RD_CORE_SHADOW`.
- Thay đổi ở v3.8.7 (`relinkVoucherProductIds` có thêm tham số tùy chọn `onlyKeys`) làm bản ghi của `core/rust/product-case-dedupe-rs` cũ đi. Phải record lại và gate lại trước khi bật unit đó.
- Còn lại:
  - C4: 47 export vẫn chạy JS.
  - D1: một tuần chạy shadow thật trên máy người dùng.
  - D2–D4: Rust ghi dữ liệu, đồng bộ Supabase, bỏ state JS.
  - E1–E13: giao diện Rust (Leptos) cho từng màn hình.
  - A1–A6: Tauri thay Electron.
  - Ước lượng: 2–4 tháng.
- Chủ cần quyết: D2 (sai số số thực), D3 (cách chuyển), D4 (Leptos), D5 (sửa code trong lúc chuyển). Ngoài ra: có cài `supabase_rd_rows_by_ids.sql` lên Supabase không (RPC `rd_rows_by_ids` hiện chưa có, nên bước đối chiếu theo id không chạy được).

## 5. Cách làm việc

- **Test:** `npm test` (toàn bộ). Sửa file `js/core/*.js` thì chạy `node scripts/core-cjs.js` để sinh lại `core/`, nếu không `test:core-cjs` sẽ báo bản sao cũ.
- **Chạy app thật trên bản sao sổ:** `electron scripts/qc/real-app-harness.js --app . --db <bản sao rd_local.db> --out <thư mục> --scenario <file.js>`. Kịch bản có sẵn trong `scripts/qc/scenarios/` (smoke, voucher-pane, audit-inventory, stock-consistency, work-tabs). Không bao giờ chạy trên sổ thật.
- **Sao sổ an toàn khi app đang chạy:** `node --experimental-sqlite` với `DatabaseSync(path, { readOnly: true })` rồi `VACUUM INTO '<bản sao>'`. `better-sqlite3` build cho Electron nên Node thường không nạp được.
- **Điều khiển app đã cài:** chạy exe với `--remote-debugging-port=9333`, rồi dùng CDP `Runtime.evaluate` / `DOM.setFileInputFiles`.
- **Build và phát hành:**
  1. `npm run build-win` (electron-builder, NSIS).
  2. Tạo `.sha256` theo dạng `<hash>  <file>`.
  3. `gh release create v<ver> --target <merge commit>`, kèm exe, blockmap, sha256.
  4. Kiểm tra lại bằng `require('./js/core/update-offer.js').offerFromRelease(<release json>)`.
- **Ràng buộc:**
  - Mật khẩu khóa ký Tauri do chủ tự gõ.
  - Đẩy bản Tauri lên release thì phải hỏi chủ trước.
  - Sửa sổ thật thì phải có yêu cầu rõ ràng của chủ, và sao lưu trước.
  - Repo là **public**: dữ liệu kèm trong bản cài (như 40 mã ở trên) ai cũng đọc được.

## 6. Việc dọn dẹp

- Worktree cũ: `wt-voucher`, `agent-ae902fad199f75899`, `agent-a5b9344b1cc067042`, cùng các thư mục QC tạm `rd-qc-userdata-*` trong `%TEMP%`.
- Hai việc nhỏ đã ghi nhận nhưng chưa sửa:
  - Nhánh pull "không có thay đổi" không chép `_deletedCloudKeyTs`.
  - `importData` chưa có guard giữ mã hàng chứng từ còn dùng.
- Tài liệu lệch nhau: `rust/PLAN.md` vẫn ghi các bước C/D chưa làm (`[ ]`) dù code đã có; `rust/MAP.md` ghi tỷ lệ fallback cũ.
