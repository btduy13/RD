# Bản đồ chuyển lõi sang Rust (whole-app, library)

Đích: crate Rust thuần `rd-core` làm đúng những gì 17 file miền của `js/core` làm, khớp tuyệt đối. Bản JS chỉ giữ
làm tham chiếu. Đây là phase C của `rust/PLAN.md`. File này giữ kế hoạch và việc nhận unit giữa các phiên. Nó trỏ
tới file khác và không chép nội dung của chúng.

Một phiên mới đọc file này trước, rồi `core/rust/HANDOFF.md` nếu có.

## Ở đâu

| Cái gì | Ở đâu |
|---|---|
| Kế hoạch, đánh giá | `rust/PLAN.md` (Phase C), `rust/REVIEW.md` |
| Quyết định (ADR) | `rust/DECISIONS.md`, từ ADR-001 |
| Thuật ngữ | `rust/GLOSSARY.md` |
| Luật port (công cụ đọc) | `core/rust/RULES.md`, xem bằng `rust-anything rules core` |
| Cửa trước (library) | `core/rust/app` |
| Đầu vào cho `record --inputs` | `core/rust/inputs/<unit>.tests.jsonl`, `<unit>.cases.jsonl` |
| Bằng chứng C2 | `rust/research/c2-evidence.md` |
| Kết quả `analyze --whole-app core` (C2) | `rust/research/c2-analyze-whole-app.md`; bản cũ trên toàn repo: `rust/research/analyze-whole-app.md` |
| Bản đồ đo được (C3 trở đi) | `core/rust/PORT_MAP.md`, sinh bằng `rust-anything map core --write` |

Có hai thư mục `rust/` (ADR-014). Gốc whole-app là `core/` (ADR-002), nên mọi lệnh rust-anything nhận `core`.

## ADR

| ADR | Chủ đề | Trạng thái |
|---|---|---|
| ADR-001 | Library, cửa trước là API crate | đề xuất |
| ADR-002 | Gốc là `core/` (Q1) | đề xuất |
| ADR-003 | Export qua `core/`, không shim (Q2, khác đề xuất) | đề xuất |
| ADR-004 | Phạm vi: 17 file miền (Q3) | đề xuất |
| ADR-005 | Khớp tuyệt đối (Q4, PLAN D2) | đề xuất |
| ADR-006 | Locale `vi` (Q5) | đề xuất |
| ADR-007 | Tương thích đồng bộ, băm UTF-16 (Q6) | đề xuất |
| ADR-008 | Tiền `f64` tới hết D3 (Q7) | đề xuất |
| ADR-009 | Chuyển từng máy (Q8, PLAN D3) | đề xuất |
| ADR-010 | Đóng băng file đang port (Q9, PLAN D5) | đề xuất |
| ADR-011 | Đích `scaffold` (Q10) | đề xuất |
| ADR-012 | Dừng sau mỗi wave (Q11) | đề xuất |
| ADR-013 | Thư viện (Q12) | đề xuất |
| ADR-014 | Hai thư mục `rust/` | đề xuất |
| ADR-015 | Case C2 là file `--inputs` | đề xuất |
| ADR-016 | `core/month-close.js` giữ `root` | đề xuất |

## Unit

Wave theo `rust-anything analyze --whole-app core`. Mỗi unit một PR ở C3 (PLAN C3.x). Nhận unit bằng cách ghi
`claimed by <phiên> <ngày>` vào cột Trạng thái trước khi bắt đầu; ghi `done` kèm kết quả gate và replay khi xong.

| Wave | Unit | Dòng | Export | Giữ ở JS | Mức sẵn sàng | Trạng thái |
|---|---|---|---|---|---|---|
| 0 | tax-rules.js | 97 | 1 | 0 | 77 ready | done 2026-12-06: gate exact 123/123, 1 Rust / 0 JS |
| 0 | chart-of-accounts.js | 379 | 5 | 0 | 63 ready | done 2026-12-06: gate exact 324/324, 5 Rust / 0 JS |
| 0 | product-case-dedupe.js | 268 | 8 | 1 | 58 ready | done 2026-12-06: gate exact 775/775, 7 Rust / 1 JS |
| 0 | state-diff.js | 225 | 6 | 0 | 78 ready | done 2026-12-06: gate exact 494/494, 4 Rust / 2 JS |
| 0 | month-close.js | 104 | 9 | 0 | 74 ready | done 2026-12-06: gate exact 671/671, 7 Rust / 2 JS |
| 0 | utils-core.js | 382 | 22 | 2 | 20 caution | done 2026-12-06: gate exact 1805/1805, 19 Rust / 3 JS |
| 0 | sync-core.js | 1070 | 47 | 0 | 33 caution | done 2026-12-06: gate exact 4121/4121, 34 Rust / 13 JS |
| 1 | product-identity.js | 27 | 4 | 0 | 99 ready | done 2026-12-06: gate exact 226/226, 4 Rust / 0 JS |
| 1 | partner-identity.js | 91 | 8 | 0 | 81 ready | done 2026-12-06: gate exact 910/910, 8 Rust / 0 JS |
| 1 | partner-merge.js | 68 | 2 | 0 | 95 ready | done 2026-12-06: gate exact 536/536, 2 Rust / 0 JS |
| 1 | payroll-calc.js | 153 | 11 | 0 | 64 ready | done 2026-12-06: gate exact 1853/1853, 11 Rust / 0 JS |
| 1 | accounting-engine.js | 681 | 37 | 3 | 28 caution | done 2026-12-06: gate exact 3094/3094, 27 Rust / 10 JS |
| 2 | inventory-core.js | 118 | 6 | 1 | 89 ready | done 2026-12-06: gate exact 402/402, 4 Rust / 2 JS |
| 2 | reports-core.js | 143 | 8 | 0 | 76 ready | done 2026-12-06: gate exact 841/841, 5 Rust / 3 JS |
| 2 | accounting-recalc.js | 513 | 10 | 1 | 79 ready | done 2026-12-06: gate exact 931/931, 9 Rust / 1 JS |
| 3 | debts-core.js | 909 | 35 | 1 | 13 caution | done 2026-12-06: gate exact 2980/2980, 25 Rust / 10 JS |
| 4 | tax-reports-core.js | 682 | 18 | 0 | 35 caution | done 2026-12-06: gate exact 3485/3485, 18 Rust / 0 JS |

Thứ tự trong bảng là thứ tự đề xuất cho C3 (đoán, chưa đo): trong mỗi wave, unit nhỏ và đã phủ cao đi trước để
dựng quy trình; `utils-core.js` và `sync-core.js` cuối wave 0 vì nhiều bẫy nhất (regex, ngày, `Intl`, 52 chỗ thứ tự
key). Số dòng, export và mức sẵn sàng là của `analyze`. "Giữ ở JS" là số export `bridge` không bridge được (xem
dưới).

`scripts/core-cjs.js` xếp `product-identity.js` vào wave 0, `analyze` xếp vào wave 1. Lý do: file này lấy
`product-case-dedupe.js` qua biến `ProductCaseDedupe`, không qua tên hàm. Theo `analyze` là an toàn hơn.

## Trạng thái đo được (C2, 2026-12-06)

- `rust-anything app front-door core --library`: dựng `core/rust/app` (crate `rd-core-js`, không dependency), build
  được offline. "0/0 cases passed", "Fallback rate: 100.0% (237/237)".
- `rust-anything app replay core`: "0/0 cases passed", thoát 0. Với library, replay chỉ chạy case của unit đã
  `app wire`. Chưa unit nào được wire, nên 0/0 là rỗng, không phải 100%.
- Bằng chứng thật là `record` từng unit: `rust/research/c2-evidence.md`. Tổng 23.085 case, 6.389 case ném lỗi, phủ
  5.948/6.747 dòng của chính các unit (88,2%).

## Câu hỏi mở (chủ dự án chốt trước C3)

1. **ADR-001 đến ADR-016.** Tất cả đang ở trạng thái đề xuất.
2. **napi hay wasm.** Crate do `bridge --kind napi` tạo cần `napi = "3"`, `napi-derive = "3"` và (build)
   `napi-build = "2"`. Cache cargo của máy không có crate `napi*` nào; phụ thuộc bắc cầu của chúng chưa đo. `selftest`
   cũng dừng ở `napi`, và phần Python của nó cần `pyo3`. Tải về là việc chủ dự án quyết. `wasm-bindgen` 0.2.130 đã
   có trong cache, target `wasm32-unknown-unknown` đã cài. PLAN C3 viết `--kind napi`; `analyze` đề xuất wasm.
3. **9 export `bridge` giữ ở JS.** Lift library cần mọi export có bản Rust, nên mỗi export cần một hướng: đổi chữ ký
   (nhận dữ liệu thay vì hàm) bằng một bước refactor JS như C1, hoặc port tay ngoài `record`.
   - Nhận hàm làm tham số: `accounting-engine.js` `lineProductId`, `sumAccountMovements`; `debts-core.js`
     `cashVoucherFixRows`; `inventory-core.js` `getInventoryVoucherProductMovement`; `product-case-dedupe.js`
     `relinkVoucherProductIds`.
   - Không trả gì: `accounting-engine.js` `invalidateVoucherPartnerResolverCache`; `accounting-recalc.js`
     `allocateVatInCost`.
   - Kiểm `instanceof`: `utils-core.js` `getLocalDateString`, `formatDateDisplay`.
4. **5 export JSON không chở được tham số.** `bridge` có bridge chúng, nhưng mọi case đều ném lỗi, vì tham số là Map,
   Set hay hàm: `state-diff.js` `buildStateDelta`, `applyDeltaToSnapshot` (bản chụp dạng Map); `sync-core.js`
   `cloudSyncKeepsLocalDeletion`, `pendingDeletionKeysForDelta`, `computeSyncDelta` (Set trong `pending`, hàm trong
   `ctx`). Case của chúng chỉ ghi lỗi do tham số sai, nên không chứng minh gì về kết quả. Hướng xử lý giống mục 3.
5. **Hook UI trong `month-close.js`.** `computeMonthCloseSteps` và `depreciationStatus` gọi `root.faDepEntries`,
   `root.computeDashboardHealth`, `root.computePayrollAccrualSuggestions` của module UI. Trong `core/` các hook vắng
   nên case chỉ có nhánh "na"; trong app chúng có mặt. Đề xuất: truyền kết quả của hook vào làm tham số (refactor
   JS như C1) trước khi port unit này.
6. **Tên có thể là thật.** Mọi chuỗi trong `core/rust/inputs/*.tests.jsonl` đều có sẵn trong `tests/` hoặc `js/`,
   hoặc suy ra từ chúng (viết thường, ghép chuỗi): đã kiểm 542 chuỗi khác nhau. Không có mã số thuế hay số điện thoại
   nào khác rỗng. Chuỗi giống tên khách thật: nhóm "Green Home / Không Gian Xanh" viết cứng ở
   `js/core/partner-identity.js:8`, cùng các biến thể "Không Gian Xanh (KH7974T02/2026)", "Green Home (KHT02/2023R)"
   lấy từ test. Code cần chúng để chạy nhánh này. Chủ dự án xác nhận đây không phải dữ liệu khách, hoặc đổi tên trong
   code và test trước C3.
7. **`tests/tax-reports-core-tests.js` thử một nhánh chỉ có khi nạp lẻ.** Test này nạp `js/core` thiếu
   `debts-core.js`, nên `buildBalanceSheet` đi nhánh theo TK (`partnerBased: false`). Trong app và trong `core/`,
   nhánh đó không bao giờ chạy (`core/rust/RULES.md` luật 1). `node scripts/core-inputs.js` báo test này fail khi
   thay `js/core` bằng `core/`.

8. **18 hằng số được export** (ví dụ `TAX_RULES`, `CLOUD_SYNC_DELETE_DEFS`, `PARTNER_IDENTITY_RULES`). Chúng nằm
   ngoài 237 export hàm mà `analyze` và `front-door` đếm, và `record` không ghi được chúng. File khác trong lõi đọc
   chúng, nên bản Rust phải có chúng, và C3 phải tự kiểm giá trị.

## Ngoài phạm vi

- File UI và vỏ trong `js/core` (ADR-004).
- Đường ghi `state` và phần mạng của đồng bộ (`rust/REVIEW.md` 2.5; PLAN D2, D3).
- Đổi tiền sang số nguyên đồng (ADR-008).

## Chạy lại

```sh
node scripts/core-cjs.js --check          # core/ khớp js/core
node scripts/core-inputs.js               # core/rust/inputs/*.tests.jsonl từ bộ test (khoảng 20 giây)
node scripts/core-cases.js                # core/rust/inputs/*.cases.jsonl
node scripts/core-evidence.js             # rust/research/c2-evidence.md (vài phút, không build, không tải)
rust-anything analyze core --whole-app
rust-anything app front-door core --library
rust-anything app replay core
```

`core-inputs.js` và `core-cases.js` có `--check`. Thiếu `node_modules` thì đặt `NODE_PATH` trỏ tới một
`node_modules` có sẵn.
