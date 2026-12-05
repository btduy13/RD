# Đánh giá: RD đang ở đâu so với đích lõi Rust

Ngày: 2026-12-04. Mã được xem: nhánh `refactor/c1e-sync-core`, commit `285316a` (đỉnh chồng C1a–C1f).
So với: `288b44d`, commit ngay trước C1. Kế hoạch được đối chiếu: `rust/PLAN.md` trên `docs/d4-ui-framework`.

Đích: Tauri 2 làm vỏ, crate Rust thuần `rd-core` giữ `state`, luật kế toán, SQLite và đồng bộ Supabase,
giao diện Leptos sau đó. Báo cáo này chỉ đo và đánh giá. Không sửa code app.

## Cách đo

Mọi con số dưới đây đến từ một lệnh đã chạy, hoặc được ghi rõ là **đoán**.

| Ký hiệu | Lệnh |
|---|---|
| [RA-core] | `rust-anything analyze js/core --json` (5.1.1) |
| [RA-root] | `rust-anything analyze . --whole-app --json` |
| [RA-base] | hai lệnh trên chạy trên bản `git archive 288b44d` |
| [RA-wa] | `rust-anything analyze js/core --whole-app` |
| [O] | `rust-anything obligations js/core` (chỉ đọc) |
| [FD] | `rust-anything app front-door <bản sao>/js/core --library` |
| [ST] | `rust-anything selftest --lang ts` |
| [M] | `python -I rust/review/measure.py <checkout> out.json`, rồi `node rust/review/tables.js` (tree-sitter 0.25) |
| [P] | bản thử trên một bản sao: `node rust/review/proto-exports.js <bản sao>/js/core`, rồi `analyze`, `bridge`, `record` |
| [S] | `python -I rust/review/shape.py <bản sao DB>`: chỉ in tên loại, tên trường và số đếm |
| [R] | `node rust/review/regex-probe.js` |
| [T] | `npm test` trên `285316a`: thoát mã 0 |

[M] không phải công cụ mà PLAN dùng cho bảng "Dữ kiện đo được". Script đó không có trong repo. Vì vậy
mọi so sánh trước/sau dưới đây dùng **cùng một công cụ** cho cả hai commit. Luật phân loại của [M]: một
hàm ngoài cùng là "DOM" nếu chạm `document`, `window` hay API DOM ở bất kỳ chỗ nào; nếu không thì "IO"
nếu dùng `fs`, `require`, `fetch`, `localStorage`, `electronAPI`; nếu không thì "đọc toàn cục" nếu đọc
`state` hay một biến `let`/`var` cấp cao của file JS nào đó; còn lại là "thuần". Phạm vi biến là gần đúng.

## Tóm tắt

1. C1 đã chuyển khoảng 3.700 dòng code sang `js/core` [RA-root]. 240 trong 244 hàm của 17 file nghiệp vụ là hàm thuần [M]. `npm test` xanh [T].
2. rust-anything vẫn chỉ thấy **27 hàm bridge được trong `js/core`, đúng bằng trước C1**. Cả 27 hàm đều thuộc vỏ ứng dụng. Nó không thấy hàm nghiệp vụ nào [RA-root, RA-base].
3. Nguyên nhân là cách export. Dòng `if (typeof module !== "undefined" && module.exports) module.exports = API` không được nhận. Sửa trên bản sao thì con số tăng từ 27 lên 232 [P].
4. Các file trong core gọi nhau qua biến toàn cục: 53 cặp (file, tên), chỉ 2 file dùng `require` [M]. Vì vậy `analyze` thấy 2 wave, trong khi đồ thị thật có 5 wave [M].
5. `record` trên `accounting-recalc.js` ghi 673 case. 287 case ném lỗi, trong đó 225 case là `sumAccountMovements is not defined` [P]. Case kiểu này không mô tả hành vi thật.
6. `js/core` đang trộn ba loại file: 17 file nghiệp vụ (6.942 dòng), 7 file vỏ (762 dòng), 7 file giao diện (2.146 dòng) [M].
7. Đường ghi dữ liệu chưa được tách. Có 90 chỗ sửa `state.vouchers/products/partners`, nằm trong 14 file ngoài core, và 0 chỗ trong core (grep). D2 vì vậy chưa có lõi để gọi.
8. Tỉ lệ code chạm DOM gần như không đổi: 61% trước C1, 60% sau C1 (tính theo số dòng trong hàm) [M]. Phase E vẫn gánh phần này.
9. Dữ liệu thật có 61 chứng từ mà tổng tiền là số lẻ [S]. Vì vậy chuyển tiền sang số nguyên đồng là một bước di trú dữ liệu, không chỉ là refactor.
10. Kết luận: C2 chưa nên bắt đầu. Trước hết cần thêm một bước chuẩn bị (gọi là C1g, xem mục 3) để rust-anything thấy được lõi.

---

## 1. Hiện trạng đo được

### 1.1. C1 dịch chuyển được bao nhiêu

Theo rust-anything, đơn vị là dòng code [RA-base → RA-root]:

| Unit | Trước C1 | Sau C1 | Thay đổi |
|---|---:|---:|---:|
| `js/core/` | 4.417 | 8.103 | +3.686 |
| `js/` (không gồm modules, core) | 13.133 | 11.453 | −1.680 |
| `js/modules/` | 22.233 | 20.478 | −1.755 |
| Cả repo | 44.169 | 44.420 | +251 |
| `js/core/`: số file | 24 | 31 | +7 |
| `js/core/`: hàm bridge được | 27 | 27 | 0 |
| `js/core/`: readiness | 0 | 0 | 0 |

Phân loại số dòng nằm trong hàm, cùng công cụ [M]:

| Phạm vi | Commit | Dòng trong hàm | Thuần | Đọc toàn cục | Chạm DOM | IO |
|---|---|---:|---:|---:|---:|---:|
| Toàn bộ `js/**` | trước | 38.092 | 6.973 (18%) | 6.455 (17%) | 23.406 (61%) | 1.258 (3%) |
| Toàn bộ `js/**` | sau | 38.244 | 9.172 (24%) | 4.796 (13%) | 23.018 (60%) | 1.258 (3%) |
| `js/core` | trước | 3.911 | 2.285 (58%) | 151 (4%) | 1.370 (35%) | 105 (3%) |
| `js/core` | sau | 7.644 | 6.026 (79%) | 143 (2%) | 1.370 (18%) | 105 (1%) |

So với PLAN ("Dữ kiện đo được": 35.088 dòng; 16% thuần, 7% đọc `state`, 72% DOM, 5% IO): [M] cho ra
con số khác ngay ở commit trước C1 (38.092 dòng; 18/17/61/3). Hai công cụ dùng luật khác nhau, nên chỉ
nên so trong cùng một công cụ. Theo [M], C1 đã:

- tăng code thuần thêm 2.199 dòng (từ 18% lên 24%),
- giảm code đọc toàn cục 1.659 dòng,
- giảm code chạm DOM chỉ 388 dòng. Toàn bộ 1.370 dòng DOM trong `js/core` có từ trước C1, nằm trong các file giao diện.

Rủi ro mà rust-anything đếm trong `js/core` [RA-base → RA-core]:

| Rủi ro | Trước | Sau | Ghi chú |
|---|---:|---:|---|
| regex mà crate `regex` không hỗ trợ | 38 | 54 | PLAN ghi 38 |
| thứ tự key (ordered-collections) | 69 | 165 | PLAN ghi 69 |
| ngữ nghĩa số JS | 34 | 65 | PLAN ghi 34 |
| Intl, so sánh theo locale | 9 | 31 | |
| parse ngày | 13 | 35 | |
| cắt chuỗi theo offset | 28 | 68 | |
| biến dùng chung cấp module | 3 | 13 | |

Các con số tăng vì code nghiệp vụ đã chuyển vào `js/core`. Rủi ro không mới, chỉ là giờ nằm trong phạm vi đo.

### 1.2. Từng file trong `js/core`

Nhóm do người đánh giá xếp: **miền** là luật nghiệp vụ, **vỏ** là việc của Electron/Tauri (file, in, URL),
**UI** là code giao diện. Số hàm và phân loại theo [M]. Trạng thái, readiness và số export theo [RA-core].

| File | Nhóm | Dòng | Hàm | Thuần / toàn cục / DOM / IO | Trạng thái (readiness) | Export RA thấy |
|---|---|---:|---:|---|---|---:|
| accounting-engine.js | miền | 792 | 37 | 37 / 0 / 0 / 0 | caution (40) | 0 |
| accounting-recalc.js | miền | 638 | 10 | 10 / 0 / 0 / 0 | ready (82) | 0 |
| chart-of-accounts.js | miền | 401 | 9 | 9 / 0 / 0 / 0 | ready (69) | 0 |
| debts-core.js | miền | 1.098 | 35 | 35 / 0 / 0 / 0 | caution (15) | 0 |
| inventory-core.js | miền | 145 | 6 | 6 / 0 / 0 / 0 | ready (89) | 0 |
| month-close.js | miền | 126 | 10 | 10 / 0 / 0 / 0 | ready (72) | 0 |
| partner-identity.js | miền | 117 | 9 | 9 / 0 / 0 / 0 | ready (82) | 0 |
| partner-merge.js | miền | 87 | 2 | 2 / 0 / 0 / 0 | ready (95) | 0 |
| payroll-calc.js | miền | 182 | 13 | 11 / 0 / 0 / 2 | ready (66) | 0 |
| product-case-dedupe.js | miền | 281 | 2 | 2 / 0 / 0 / 0 | ready (63) | 0 |
| product-identity.js | miền | 38 | 4 | 4 / 0 / 0 / 0 | ready (99) | 0 |
| reports-core.js | miền | 184 | 8 | 8 / 0 / 0 / 0 | ready (77) | 0 |
| state-diff.js | miền | 271 | 6 | 6 / 0 / 0 / 0 | ready (79) | 0 |
| sync-core.js | miền | 1.213 | 42 | 42 / 0 / 0 / 0 | caution (41) | 0 |
| tax-reports-core.js | miền | 734 | 27 | 27 / 0 / 0 / 0 | caution (37) | 0 |
| tax-rules.js | miền | 125 | 2 | 2 / 0 / 0 / 0 | ready (81) | 0 |
| utils-core.js | miền | 510 | 22 | 20 / 2 / 0 / 0 | caution (24) | 0 |
| backup-store.js | vỏ | 92 | 5 | 2 / 0 / 0 / 3 | ready (78) | 5 |
| platform-paths.js | vỏ | 40 | 2 | 1 / 0 / 0 / 1 | ready (95) | 2 |
| print-settings.js | vỏ | 140 | 13 | 13 / 0 / 0 / 0 | ready (94) | 0 |
| printer-job.js | vỏ | 168 | 9 | 9 / 0 / 0 / 0 | ready (73) | 7 |
| sqlite-migration-guard.js | vỏ | 38 | 3 | 1 / 0 / 0 / 2 | ready (99) | 3 |
| url-security.js | vỏ | 68 | 7 | 6 / 0 / 0 / 1 | ready (78) | 6 |
| voucher-print-document.js | vỏ | 216 | 6 | 5 / 0 / 0 / 1 | ready (81) | 4 |
| online-write-gate.js | UI | 108 | 11 | 4 / 0 / 7 / 0 | ready (91) | 0 |
| persistence-bridge.js | UI | 33 | 3 | 0 / 0 / 3 / 0 | ready (95) | 0 |
| table-render.js | UI | 64 | 1 | 0 / 0 / 1 / 0 | ready (97) | 0 |
| user-preferences.js | UI | 233 | 11 | 4 / 2 / 5 / 0 | ready (88) | 0 |
| voucher-form-ui.js | UI | 1.090 | 59 | 20 / 3 / 36 / 0 | caution (36) | 0 |
| voucher-template-editor.js | UI | 395 | 30 | 10 / 0 / 20 / 0 | ready (90) | 0 |
| workspace-tabs.js | UI | 223 | 18 | 10 / 0 / 8 / 0 | ready (96) | 0 |

Cộng theo nhóm [M, RA-core]:

| Nhóm | File | Dòng | Dòng code (RA) | Hàm | Hàm thuần | Export RA thấy hôm nay | Export RA thấy sau bản thử [P] |
|---|---:|---:|---:|---:|---:|---:|---:|
| miền | 17 | 6.942 | 5.628 | 244 | 240 | 0 | 205 |
| vỏ | 7 | 762 | 678 | 45 | 37 | 27 | 27 |
| UI | 7 | 2.146 | 1.797 | 133 | 48 | 0 | 0 |

Ghi chú:

- Hai hàm "IO" của `payroll-calc.js` chỉ gọi `require("./tax-rules.js")` (dòng 8, 14). Đó là nạp module, không phải IO thật.
- Hai hàm "đọc toàn cục" của `utils-core.js` là `invalidatePartnerCache` và `findPartnerForVoucher` (dòng 164, 172). Chúng dùng bộ đệm cấp module `partnerCacheById`, `partnerCacheByName`.
- `start_here` của [RA-core] gồm 6 file, đều là file vỏ: `sqlite-migration-guard.js`, `platform-paths.js`, `backup-store.js`, `voucher-print-document.js`, `printer-job.js`, `url-security.js`.
- Unit bị chặn (blocked): 0 trong `js/core`. Ở gốc repo có 2 unit bị chặn là `js/` và `scripts/qc/`, cả hai vì "Uses dynamic code" [RA-root].
- rust-anything không đánh dấu file UI nào là `keep` ("0 UI files") [RA-core]. Trong luồng whole-app, file UI vì vậy bị coi là phần phải port.

### 1.3. Bẫy regex [M, R]

[M] đếm được 105 regex literal và 1 `new RegExp` trong `js/core`. (rust-anything đếm 54 regex có cú pháp lạ.)

| Bẫy | Số chỗ | Vị trí | Ảnh hưởng khi port |
|---|---:|---|---|
| lookaround | 1 | accounting-engine.js:321 (`ck(?!\s*\d+...%)`) | cần `fancy-regex` hoặc viết lại |
| backreference | 0 | | |
| `\b` | 6 | partner-identity.js:12, 13, 14, 90, 91 | chạy trên tên đã bỏ dấu (`removeAccents`, utils-core.js:287) nên gần như chỉ còn ASCII |
| `\w` | 1 | online-write-gate.js:77 (file UI) | JS `\w` chỉ ASCII: `"Đông".match(/\w+/)` cho `"ng"` [R]. Rust `\w` mặc định là Unicode |
| `/i` không có `u` | 16 | 3 chỗ có chữ Việt: accounting-recalc.js:60 (`/vãng lai/i`), debts-core.js:586, debts-core.js:717 | xem dưới |
| `new RegExp` | 1 | voucher-print-document.js:174 | mẫu dựng lúc chạy |

Phát hiện quan trọng về `/i`: trong JS, `/vãng lai/i.test("VÃNG LAI")` cho `true` [R]. JS không có cờ `u`
vẫn so khớp hoa/thường cho chữ có dấu. File `languages/typescript.md` của rust-anything khuyên viết
`(?i-u)` cho `/i` không có `u`. Theo tài liệu crate `regex`, khi tắt Unicode thì không phân biệt hoa/thường
chỉ áp dụng cho ASCII. Làm theo lời khuyên đó ở 3 chỗ trên sẽ làm hỏng việc nhận "vãng lai" và "ngân hàng"
viết hoa. (Phần Rust chưa chạy thử; đây là suy ra từ tài liệu.) Ba chỗ này cần `(?i)` Unicode, và cần case
thật có chữ hoa có dấu.

### 1.4. Thứ tự key [M]

| Mẫu | Số chỗ trong `js/core` |
|---|---:|
| `Object.keys/values/entries` | 54 |
| `for ... in` | 2 (state-diff.js) |
| `JSON.stringify` | 12 |

Chỗ nặng nhất: `sync-core.js` (12 `Object.*`, 5 `JSON.stringify`), `tax-reports-core.js` (12),
`accounting-engine.js` (11). `cloudSyncStableStringify` (sync-core.js:44) sắp xếp key trước khi so, nên an
toàn. Nhưng `cloudSyncClone` (sync-core.js:40) và mọi chỗ trả object ra ngoài vẫn giữ thứ tự chèn. Port cần
`indexmap` và `shift_remove`, như PLAN đã ghi.

### 1.5. Bẫy số JS [M, R]

| Mẫu | Số chỗ | Ví dụ |
|---|---:|---|
| `Math.round` | 32 | accounting-engine.js:128 (`Math.round(qty * unit)`), utils-core.js:125, 142, inventory-core.js:133, payroll-calc.js:28 |
| làm tròn 2 chữ số `Math.round(x * 100) / 100` | 2 | accounting-engine.js:385, tax-reports-core.js:471 |
| `toFixed` | 10 | tất cả là `Number(x.toFixed(3))` trên số lượng tồn: accounting-engine.js:96, accounting-recalc.js:135, inventory-core.js:127 |
| `Math.floor/ceil/trunc` | 4 | |
| `parseFloat` / `parseInt` | 9 / 6 | |
| `Intl.NumberFormat`, `toLocaleString` | 5 | utils-core.js:411, 418 |
| `localeCompare` | 22 (trong file miền) | 19 chỗ không truyền locale |

Hành vi JS cần giữ [R]: `Math.round(-2.5)` là `-2` (Rust `round` cho `-3`). `(1.005).toFixed(2)` là
`"1.00"`. `(2.5).toFixed(0)` là `"3"`. Số âm có thật trong sổ (trả hàng, ghi giảm), nên bẫy `.5` âm là có thật.

19 lệnh `localeCompare` không truyền locale. Kết quả sắp xếp vì vậy phụ thuộc locale của máy đang chạy.
Bản Rust phải chọn một locale cố định. Cần chủ dự án xác nhận đó là `vi`.

---

## 2. Những gì còn chặn một lõi Rust thuần

### 2.1. rust-anything không thấy export của lõi

- 18 file dùng export có điều kiện: cả 17 file miền và `print-settings.js`. Ví dụ:
  accounting-recalc.js:638, accounting-engine.js:781, sync-core.js:1213, debts-core.js:1098. 6 file vỏ dùng
  `module.exports = { ... }` không điều kiện, và chỉ 6 file đó được thấy. 7 file UI không export gì.
- [O] báo: họ export "partial", tìm được 32, **87 chỗ không liệt kê được**.
  Chỗ đầu tiên là accounting-engine.js:781 với lời nhắn "`module.exports` is used in a way the scan cannot follow".
- Bản thử [P]: trên bản sao, thay điều kiện bằng một dòng `module.exports = { ... }` không điều kiện ở cuối mỗi
  file. Kết quả: số hàm bridge được tăng từ 27 lên 232; số obligation export tăng từ 32 lên 286.
- Không sửa thẳng được như bản thử. Trong trình duyệt, các file này là script thường, `module` không tồn tại,
  nên một dòng `module.exports` không điều kiện sẽ ném lỗi. Cần chọn một cách khác (mục 4, Q2).

### 2.2. Các file core gọi nhau qua biến toàn cục

- [M] tìm thấy 53 cặp (file, tên): một file core dùng một tên được định nghĩa ở file core khác. Chỉ payroll-calc.js:8, 14 và
  product-identity.js:7 dùng `require`. Các file còn lại dựa vào thứ tự thẻ `<script>` trong `index.html`.
  Test cũng phải làm giống vậy: `Object.assign(globalThis, require(...))` ở tests/accounting-recalc-core-tests.js:5.
- Hệ quả 1: rust-anything không thấy phụ thuộc. Nó xếp 29 file ở wave 0 và 2 file ở wave 1. Đồ thị thật [M] có 5 wave:

  | Wave | File |
  |---|---|
  | 0 | chart-of-accounts, tax-rules, utils-core, state-diff, sync-core, product-case-dedupe, month-close, 7 file vỏ, 5 file UI |
  | 1 | accounting-engine, inventory-core, partner-identity, partner-merge, payroll-calc, table-render, user-preferences |
  | 2 | accounting-recalc, reports-core |
  | 3 | debts-core, voucher-form-ui |
  | 4 | tax-reports-core |

- Hệ quả 2: `record` chạy từng file riêng trong Node. Với `accounting-recalc.js` [P]: 673 case, 287 ném lỗi;
  225 case `computeAccountBalance` ném `sumAccountMovements is not defined`, 12 case `salesReturnAccount` ném
  `isTT99Family is not defined`, 11 case `recalculateAccountingState` ném `lastPurchasePrices is not defined`.
  Độ phủ: 125 trên 591 dòng (21%).

### 2.3. Chỗ lõi còn với ra ngoài

| Vị trí | Với tới | Mức |
|---|---|---|
| accounting-engine.js:72 | `getPartnerForVoucher` ở `js/utils.js`, tức `state.partners` toàn cục (có `typeof` bảo vệ) | file miền, cần sửa |
| utils-core.js:164, 172 | bộ đệm cấp module `partnerCacheById`, `partnerCacheByName`, `cachedPartnersRef` | file miền; `bridge` sẽ giữ hàm này lại trong JS |
| 13 file có khối `if (typeof window !== "undefined")`, ví dụ accounting-engine.js:754, sync-core.js:1191 | gán `window.X = X` lúc nạp | vô hại trong Node; là cầu nối cho UI |
| voucher-form-ui.js:508, 518, 811 | đọc `state` toàn cục | file UI |
| voucher-form-ui.js:859, 1007 | `findExistingPartner` (excel-integration.js), `showToast` (utils.js) | file UI |
| user-preferences.js:47, 129, 148–221 | `localStorage`, `document`, 7 hàm của `js/modules/debts.js`, `ui-framework.js`, `ui-interactions.js`, `utils.js` | file UI |

Sáu file trong `js/core` không nạp được trong Node vì chạm `window` hay `document` ngay khi nạp:
online-write-gate, persistence-bridge, table-render, user-preferences, voucher-form-ui, workspace-tabs [P].

### 2.4. Giả định về hình dạng `state`

Từ bản sao DB ngày 2026-12-03 [S] và từ code:

| Điểm | Đo được | So với PLAN |
|---|---|---|
| Số chứng từ | 7.848 | |
| Loại `type` có trong dữ liệu | 9: sales, receipt, payment, purchase, sales_return, purchase_order, purchase_return, escrow_pay, escrow_receive | |
| Loại `type` có trong code | ít nhất 15: thêm general_journal, sales_quotation, period_close, inventory_adjust, escrow_refund_pay, escrow_refund_receive (grep) | PLAN ghi `cash_*`. Code và dữ liệu đều không có loại `cash_*`; thu chi là `receipt`/`payment`/`escrow_*` |
| Trường cấp cao của chứng từ | 22 tên khác nhau; 12 đến 21 tên mỗi loại; 2 tên chỉ có ở một loại | enum theo `type` làm được, nhưng mỗi biến thể cần `#[serde(flatten)] extra` |
| Khoá `metadata` | 12, gồm `deletedCloudKeys`, `deletedIds`, `cashEntries`, `escrowItems`, `salesTemplatesData` | |
| Tập đồng bộ trong code | sync-core.js:21 còn có `employees`, `payrolls`, `fixedAssets`; bản sao DB này không có | phải giữ trường lạ, đúng như PLAN |
| Hàm sửa tại chỗ | `recalculateAccountingState(st)` sửa `st` và trả `undefined` (tests/accounting-recalc-core-tests.js:32) | |
| Kiểu sau khi bridge | `pub fn recalculate_accounting_state(st: serde_json::Value) -> Result<serde_json::Value, String>` [P] | PLAN muốn struct `serde` và enum. rust-anything sinh `serde_json::Value`. Struct có kiểu là một bước reshape riêng, hoặc phải thêm JSDoc/`.d.ts` trước khi bridge |

### 2.5. Đường ghi và đồng bộ chưa nằm trong lõi

- 90 chỗ sửa `state.vouchers`, `state.products`, `state.partners` (push, splice, gán lại), trong 14 file:
  excel-integration.js (27), sales.js (13), purchase.js (9), cash.js (8), partners.js (8), inventory.js (7), và
  8 file khác. Trong `js/core`: 0 chỗ (grep).
- `js/cloud-sync.js` còn 3.399 dòng. Theo [M], số dòng trong hàm: 418 thuần, 407 đọc toàn cục, 1.401 chạm DOM, 742 IO.
  C1e chỉ chuyển phần thuần (merge, dedupe, delta, tombstone).
- Định dạng băm nội dung: `cloudSyncHashContent` (sync-core.js:912–921) băm theo đơn vị UTF-16 (`charCodeAt`) và in
  kết quả hệ cơ số 36. Kết quả được lưu trong sổ ghi chờ (`entry.sent`, sync-core.js:967; cloud-sync.js:1301).
  Bản Rust phải cho ra đúng chuỗi băm này, nếu không thì máy JS và máy Rust sẽ hiểu nhầm trạng thái của nhau.

### 2.6. Nhánh

Chồng C1 tách từ `288b44d`, chưa nằm trên `main` (`b6e9062`, có A1 và A2). `git merge-tree --write-tree HEAD origin/main`
không báo xung đột.

---

## 3. Kiểm tra từng bước của lộ trình

| Bước | PLAN giả định | Đo được | Kết luận |
|---|---|---|---|
| C1, "kết quả nhìn thấy" | `analyze` liệt kê `core/` là unit có export, readiness > 0 | [RA-root]: `js/core/` readiness 0, 27 hàm bridge được, giống hệt trước C1 | **Chưa đạt.** Code đã thuần, nhưng công cụ chưa thấy |
| C2: `analyze --whole-app` trên core | chạy được, cho danh sách quyết định | [RA-wa] chạy được. "Shape: library", "Every dependency: None", chỉ một quyết định (D1). 29 file wave 0, 2 file wave 1 | Làm được. Thứ tự wave sai vì 2.2 |
| C2: `app front-door --library` | dựng được cửa trước | [FD] trên bản sao đã sửa export: dựng `js/core/rust/app`, API công khai 238 export, "Fallback rate: 100.0% (238/238)" | Làm được sau C1g. Lưu ý: crate nằm **trong** `js/core/rust/`, không phải `rust/` của repo |
| C2: "`app replay` đạt 100% trên bản gốc" | thước đo có ý nghĩa | [FD]: "0/0 cases passed" | **Tiền đề sai.** Với library, replay rỗng. Bằng chứng thật là `record`/`diff` của từng unit |
| C2: `obligations --evidence` | liệt kê đủ export | [O] trên đỉnh C1: 32 export thấy được, 87 chỗ không liệt kê được | Chưa làm được trước C1g |
| C2: `selftest` đạt | | [ST]: "15 caught, 1 not caught (known gaps), 0 NOT CAUGHT", "Selftest passed". Lỗ đã biết: "port prints extra output" không bị bắt | Đạt. `js/core` không có `console.log` hay `console.info` (grep), nên lỗ này ít ảnh hưởng |
| C3: `bridge --end-state scaffold` | bridge được từng unit | hôm nay: 0 hàm miền bridge được. Sau sửa export [P]: `accounting-recalc.js` bridge được 9 hàm; `allocateVatInCost` bị giữ lại vì "returns nothing" | Làm được sau C1g |
| C3: `record --from-tests -- npm test` | test có sẵn tạo đủ case | [P] với test của accounting-recalc: chỉ bắt được 3 lời gọi, trong khi test gọi `recalculateAccountingState` 7 lần và `computeAccountBalance` 3 lần. `isWalkInSupplier`, `cashPurchaseDayKey` "not a function declaration". Độ phủ 21% | **Tiền đề sai** cho tới khi file core `require` nhau và hàm `const f = () =>` thành `function` |
| C3: thứ tự theo wave | wave của `analyze` đúng | 2 wave theo công cụ, 5 wave theo đồ thị thật | **Tiền đề sai** cho tới khi có `require` |
| C4: `app lift` | lift `core/` thành crate thuần | lift library cần mọi export công khai có bản Rust. Nếu file UI và vỏ còn trong `js/core`, fallback không bao giờ về 0 | Làm được nếu chỉ còn file miền trong thư mục được lift |
| C4: crate `rd-core` có kiểu | struct và enum (mục "Hình dạng dữ liệu") | crate lift ra nhận và trả `serde_json::Value` [P] | **Khác PLAN.** Struct có kiểu là reshape sau lift |
| D1: nạp `State` vào `rd-core`, đọc ở chế độ shadow | | A1 giữ dữ liệu dạng `RawValue` (`src-tauri/src/store.rs`, dòng 8, 241 trên `main`); dựng `Value` từ đó là dễ. `rust-anything app shadow` chỉ dành cho server (theo `--help`) | Làm được, nhưng phần so sánh shadow phải tự viết trong JS, không có công cụ |
| D2: ghi qua Rust | lõi ghi đã có | 90 chỗ ghi nằm ngoài core, 0 trong core | **Thiếu một bước:** tách đường ghi khỏi code DOM, như C1 đã làm cho đường đọc |
| D3: đồng bộ Supabase bằng Rust | giữ nguyên định dạng | phần mạng của `cloud-sync.js` (742 dòng IO, 1.401 dòng chạm DOM) nằm ngoài phạm vi `record` của rust-anything | Làm được, nhưng port tay; băm UTF-16 và cách in số JS phải khớp (5.2) |
| D4: gỡ `state` JS | | phụ thuộc D2, D3 | |

C1g đề xuất, trước C2. Mỗi việc chỉ refactor, không đổi hành vi, kiểm bằng `npm test` và các audit như C1:

1. Đổi export sang dạng rust-anything đọc được (mục 4, Q2).
2. Cho file core `require` lẫn nhau, theo mẫu đã có ở payroll-calc.js:8. Đổi `const f = () =>` thành `function f()` ở các hàm được export.
3. Chuyển 7 file UI ra khỏi `js/core`. Đặt 7 file vỏ vào thư mục riêng, vì A3 và A4 port chúng.
4. Gỡ accounting-engine.js:72 và bộ đệm utils-core.js:164: truyền danh sách đối tác hay bộ đệm vào làm tham số.
5. Kiểm lại: `analyze` phải thấy khoảng 205 hàm miền và 5 wave; `record` trên `accounting-recalc.js` không còn `is not defined`.

Tách đường ghi (cho D2) là một chồng PR riêng, có thể làm song song với C3.

---

## 4. Quyết định cần chủ dự án chốt trước C2

Câu hỏi được đánh số. Câu trả lời đề xuất được viết để "đồng ý" là chấp nhận đề xuất.

| # | Câu hỏi | Đề xuất | Lý do |
|---|---|---|---|
| Q1 | Thư mục gốc cho luồng whole-app (library) là gì? | Một thư mục chỉ chứa 17 file miền, có `package.json` riêng (ví dụ `core/` ở gốc repo, như PLAN C1 viết) | rust-anything đặt `rust/app` trong thư mục gốc được chọn. Chạy trên `js/core` sẽ sinh `js/core/rust/`. Chạy trên gốc repo thì gặp `js/` bị chặn |
| Q2 | Export theo cách nào? | Thêm một shim `module` trong `index.html` trước các script core, rồi mỗi file có đúng một dòng `module.exports = { ... }` không điều kiện. Thử trước trên bản thử | Bản thử cho 27 → 232. Phải kiểm `product-case-dedupe.js:7`: file này đổi hành vi khi thấy `module` |
| Q3 | Phạm vi port: file UI và file vỏ thì sao? | UI ở lại JS tới phase E. File vỏ đi theo A3/A4, không theo C | Lift library cần mọi export có bản Rust |
| Q4 (PLAN D2) | Mức "giống hệt" | Khớp tuyệt đối; không `--float-tolerance`; không `--ignore-key-order`; lỗi so theo loại, thêm `--messages` cho hàm có thông báo hiện lên giao diện | Thứ tự key đi vào JSON đồng bộ và chuỗi băm |
| Q5 | Locale cho so sánh chuỗi | Cố định `vi`, có case tên tiếng Việt thật | 19 `localeCompare` không truyền locale |
| Q6 | Tương thích | Giữ nguyên schema SQLite, định dạng row đồng bộ (tiền tố `v_`, `p_`, `part_`, `cash_`, `escrow_`, `emp_`, `fa_`, `pay_`), row `metadata`, `sync_signal`, tombstone, và chuỗi băm UTF-16 | Các máy JS và Rust phải chạy chung trong suốt D3 |
| Q7 | Tiền tệ | `f64` và các hàm `js::` tới hết D3, như PLAN. Số nguyên đồng chỉ làm sau khi mọi máy đã chạy Rust, kèm quyết định xử lý 61 chứng từ có tổng lẻ | Đổi kiểu sớm sẽ đổi dữ liệu đồng bộ của máy JS |
| Q8 (PLAN D3) | Cách chuyển | Đồng ý PLAN: một máy thử trước, luôn có đường quay lại. Thêm: không máy nào được đổi định dạng đồng bộ khi còn máy JS | |
| Q9 (PLAN D5) | Sửa code trong lúc chuyển | Đồng ý PLAN. Thêm: đóng băng một file miền trong lúc unit của nó đang ở C3; mọi sửa khác phải chạy `rust-anything map` rồi `record` lại | Tránh bản ghi cũ |
| Q10 | Đích cuối từng unit | `scaffold`, như PLAN | Lift xoá phần bridge |
| Q11 | Điểm dừng chờ duyệt | Sau mỗi wave (5 wave sau C1g) | whole-app.md mặc định là sau mỗi wave |
| Q12 | Thư viện | `rusqlite` (đã dùng ở A1), `indexmap`, `reqwest` cho D3; `fancy-regex` chỉ khi không viết lại được accounting-engine.js:321; `icu_collator` cho `localeCompare` | rust-anything chỉ liệt kê `electron` (fit unknown) và `better-sqlite3` → `rusqlite` (fit good) [RA-root] |

---

## 5. Rủi ro và ước tính

### 5.1. Tiền: `f64` hay số nguyên đồng

- Dữ liệu thật [S]: 5.539 giá trị `totalAmount` là số nguyên, 61 là số lẻ. Với `entries[].amount`: 12.708 nguyên, 61 lẻ.
  Với `items[].amount`: 52.085 nguyên, 70 lẻ. 211 số lượng hàng là số lẻ (hợp lệ).
- Chuyển sang số nguyên đồng vì vậy là quyết định về dữ liệu: 61 chứng từ sẽ đổi giá trị.
- Trong lúc còn `f64`: 32 chỗ `Math.round` phải dùng `js::math_round`, không dùng `f64::round`.

### 5.2. Tương thích đồng bộ trong lúc chuyển

- Chuỗi băm (sync-core.js:912) lặp trên đơn vị UTF-16. Rust phải lặp `encode_utf16()`, không lặp `chars()` hay byte.
- Nội dung đem băm là JSON. Theo tài liệu `serde_json`, một `f64` có giá trị nguyên được in là `1000.0`, còn JS in `1000`.
  Nếu bản Rust tính lại một số tiền rồi ghi ra, chuỗi băm sẽ khác, và mọi máy sẽ thấy chứng từ "đã sửa". (Suy ra từ tài liệu, chưa chạy.)
  Cần một hàm ghi số theo kiểu JS trước D2.
- Thứ tự key: `cloudSyncStableStringify` sắp xếp key, nhưng dữ liệu ghi xuống SQLite và Supabase thì không.

### 5.3. Phần DOM chỉ phase E mới gỡ

- 23.018 dòng trong hàm chạm DOM (60%), so với 23.406 trước C1 [M]. PLAN đo 72% bằng công cụ khác.
- C1 không nhằm giảm phần này, và đúng là nó không giảm. Mọi ước tính cho E giữ nguyên.

### 5.4. Ước tính

Mốc đo được duy nhất: 7 commit C1 được tạo trong khoảng 80 phút ngày 2026-12-03 (17:07 tới 18:26, `git log`),
56 file đổi. Thời gian duyệt của chủ dự án không đo được. Mọi khoảng dưới đây là **đoán**, tính cho một người có tác tử hỗ trợ.

| Phase | PLAN | Đánh giá này | Cơ sở |
|---|---|---|---|
| C1g (mới) | | 1–2 tuần (đoán) | 18 file đổi export, đồ thị `require` (53 cặp file, tên), chuyển 14 file, 2 chỗ với ra ngoài |
| C2 | (C2–C4: 6–10 tuần) | 0,5–1 tuần (đoán) | lệnh đã chạy được trên bản thử |
| C3 | | 6–10 tuần (đoán) | 17 unit, 5.628 dòng code, khoảng 205 hàm; 5 unit caution: sync-core, accounting-engine, tax-reports-core, utils-core, debts-core |
| C4 | | 1 tuần (đoán) | lift library, chuyển case thành test Rust |
| Tách đường ghi (mới, cho D2) | | 2–4 tuần (đoán), song song C3 | 90 chỗ ghi trong 14 file |
| D | 4–6 tuần | 8–12 tuần (đoán) | port tay phần mạng của `cloud-sync.js`, khớp chuỗi băm, chạy thử nhiều máy |
| E | 12–20 tuần | 12–20 tuần (đoán) | phần DOM không đổi sau C1 |

Tổng chuỗi C → E vào khoảng 30–48 tuần, tức 7–11 tháng (đoán). Con số tổng gần như PLAN. Phân bổ thì khác:
C cần thêm một bước chuẩn bị, và D lớn hơn PLAN nghĩ.

---

## Phụ lục: chạy lại

- Đo: `python -I rust/review/measure.py . /tmp/m.json` rồi `node rust/review/tables.js <m-trước.json> <m-sau.json>`.
- Bản thử export: `git archive HEAD` ra một thư mục tạm, `node rust/review/proto-exports.js <thư mục>/js/core`, rồi
  `rust-anything analyze <thư mục>/js/core --json`.
- Hình dạng dữ liệu: chỉ chạy `rust/review/shape.py` trên **bản sao** DB. Script chỉ in tên loại, tên trường và số đếm.
- Regex và số JS: `node rust/review/regex-probe.js`.
