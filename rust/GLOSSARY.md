# Thuật ngữ của lõi kế toán

Mỗi dòng: thuật ngữ kế toán, nghĩa trong RD, tên trong code JS (`core/`), và tên dự kiến trong Rust. Thuật ngữ lấy
từ code và chú thích trong `js/core`, không đoán. Cột Rust là đề xuất: crate lift ra ở C4 vẫn nhận và trả
`serde_json::Value` (`rust/REVIEW.md` mục 3). Struct có kiểu là bước reshape sau lift (PLAN, "Hình dạng dữ liệu").

Mỗi unit mới thêm thuật ngữ của nó vào đây trước khi port, để mọi unit gọi một thứ bằng một tên.

## Sổ và dữ liệu

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Sổ, dữ liệu kế toán | Toàn bộ dữ liệu một công ty: chứng từ, hàng, đối tác, các tập phụ và metadata | `state` / `st` (tham số đầu của các hàm lõi) | `State` |
| Metadata | Các trường cấp sổ: tên công ty, chế độ kế toán, số dư đầu kỳ, dấu xoá | `STATE_METADATA_KEYS` (state-diff.js) | các trường của `State` |
| Chế độ kế toán | TT99/2025 (thay TT200) hoặc TT133/2016. Giá trị cũ `"TT200"` được đọc như TT99 | `accountingStandard`, `normalizeAccountingStandard`, `isTT99Family` | `enum AccountingStandard { Tt99, Tt133 }` |
| Danh mục tài khoản | Hai danh mục riêng vì có mã trùng khác nghĩa (3385/3386, 1386/244, 3386/344, 2281, 641/642) | `getChartOfAccounts`, `isValidAccount`, `getAccountName` | `chart_of_accounts` |
| Tính chất tài khoản | D = dư Nợ, C = dư Có, B = lưỡng tính | `ACCOUNT_NATURE` | `enum AccountNature` |
| Tập phụ | Quỹ, ký quỹ, nhân viên, TSCĐ, bảng lương: mỗi tập một tiền tố row đồng bộ | `cashEntries`, `escrowItems`, `employees`, `fixedAssets`, `payrolls` | các trường `Vec` của `State` |

## Chứng từ (phiếu)

Mỗi chứng từ có `type`. Đây là các giá trị code rẽ nhánh theo (`core/*.js`) và nhãn giao diện
(`js/modules/voucher-detail-pane.js`). Không có type `cash_*`; quỹ là tập phụ `cashEntries`.

| `type` | Tên trên giao diện | Ghi chú |
|---|---|---|
| `sales` | Hóa đơn bán hàng | Ghi Nợ 131 (bán chịu) hoặc 111/112 theo `paymentMethod` |
| `sales_return` | Hàng bán bị trả lại | TK giảm trừ theo chế độ: `salesReturnAccount` |
| `sales_quotation` | Báo giá | Không ghi sổ (`UNPOSTED_VOUCHER_TYPES`) |
| `purchase` | Hóa đơn mua hàng | Nhập kho 156, thuế đầu vào 1331, Có 331 hoặc 111 |
| `purchase_return` | Trả lại hàng mua | |
| `purchase_order` | Đơn đặt hàng mua | Không ghi sổ (`UNPOSTED_VOUCHER_TYPES`) |
| `receipt` | Phiếu thu | |
| `payment` | Phiếu chi | |
| `general_journal` | Phiếu kế toán | Khấu hao (`depMonth`), dự phòng (`provisionYear`) |
| `inventory_adjust` | Phiếu kiểm kê | Dòng hàng có `adjustDir` `in`/`out` |
| `period_close` | Kết chuyển cuối kỳ | Đứng sau mọi chứng từ cùng ngày (`accountingTypeRank`) |
| `payroll` | Chứng từ lương | Bút toán từ `buildPayrollEntries` |
| `escrow_receive`, `escrow_pay`, `escrow_refund_receive`, `escrow_refund_pay` | Ký quỹ, hoàn ký quỹ | |

Rust (dự kiến): `enum Voucher` theo `type`, trường lạ giữ trong `#[serde(flatten)] extra`.

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Bút toán | Một dòng Nợ/Có/số tiền của chứng từ | `entries: [{ debit, credit, amount, desc }]` | `Entry` |
| Dòng hàng | Một dòng hàng hoá trên chứng từ | `items: [{ productId, qty, price, amount, vatRate, cogsUnit }]` | `Item` |
| Hình thức thanh toán | TK đối ứng của hóa đơn: 111, 112, 131, 331 | `paymentMethod` | `String` (mã TK) |
| Ghi sổ lại | Dựng lại mọi bút toán, giá vốn, tồn kho và công nợ còn lại từ chứng từ. Đổi `st` tại chỗ, trả `undefined` | `recalculateAccountingState(st)` | `recalculate_accounting_state(&mut State)` |
| Thứ tự ghi sổ | Thứ tự xác định để định giá kho, giá vốn, tất toán công nợ FIFO | `compareVouchersForAccounting`, `accountingTypeRank` | |

## Tài khoản hay gặp

| TK | Nghĩa trong RD |
|---|---|
| 111 / 112 | Tiền mặt / tiền gửi ngân hàng |
| 131 | Phải thu khách hàng (công nợ khách) |
| 331 | Phải trả người bán (công nợ nhà cung cấp) |
| 156 | Hàng hoá trong kho |
| 632 | Giá vốn hàng bán |
| 511 | Doanh thu bán hàng |
| 1331 / 3331, 33311 | Thuế GTGT đầu vào được khấu trừ / thuế GTGT phải nộp |
| 642 | Chi phí quản lý doanh nghiệp |
| 911 | Xác định kết quả kinh doanh (đích kết chuyển) |
| 4211 / 4212 | Lợi nhuận chưa phân phối năm trước / năm nay |
| 244 / 344 (TT99), 1386 / 3386 (TT133) | Ký quỹ đã chi / ký quỹ đã nhận. TT133 không có 244/344: số dư đầu kỳ ở đó đọc gộp vào 1386/3386 |
| 2141, 2293 | Hao mòn TSCĐ, dự phòng phải thu khó đòi |

## Kỳ, đầu kỳ, khoá sổ

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Số dư đầu kỳ (TK) | Số dư đầu của từng tài khoản | `initialBalances: { [mã]: { type: "debit"/"credit", balance } }`, `getOpeningBalanceForAccount` | |
| Công nợ đầu kỳ (đối tác) | Số dư đầu theo từng đối tác | `partnerOpeningBalances`, `computePartnerOpeningTotals` | |
| Tồn đầu kỳ (hàng) | Số lượng và giá vốn đầu của một mã hàng | `initialStock`, `initialCost`, `stockOpening` | |
| Kỳ khoá sổ | Chứng từ ngày ≤ ngày khoá không được thêm, sửa, xoá (Luật Kế toán Đ26, TT99 Đ13) | `lockedThrough` (YYYY-MM-DD), `isVoucherInLockedPeriod`, `isLockedThrough` | |
| Khoá sổ tháng | 9 bước kiểm trước khi khoá, trạng thái `done`/`todo`/`na` | `computeMonthCloseSteps`, `summarizeMonthClose`, `pickCloseMonth` | |
| Kết chuyển cuối kỳ | Bút toán chuyển doanh thu, chi phí sang 911 rồi sang 4212; khấu trừ thuế GTGT | `buildPeriodCloseEntries`, `createCloseLedger` | |
| Phát sinh | Tổng Nợ/Có của một TK trong khoảng ngày | `getAccountTurnover`, `sumAccountMovements` | |
| Số dư TK đến ngày | | `computeAccountBalance(st, code, toDate)` | |

## Kho và giá vốn

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Giá vốn bình quân gia quyền liên hoàn | Đơn giá kho tính lại sau mỗi lần nhập; xuất kho lấy đơn giá hiện tại | `applyStockItem`, `item.cogsUnit` | |
| Tồn âm | Xuất quá số tồn. Lần nhập bù đặt lại đơn giá; chênh lệch là giá vốn đã xuất âm | `findNegativeStockProducts`, `negativeStockProductsAt`, `negativeStockEntry` | |
| Thẻ kho | Nhập, xuất, tồn của một mã hàng theo ngày | `buildStockLedger` | |
| Mã hàng | So không phân biệt hoa thường; gộp mã trùng khác hoa/thường | `normalizeProductId`, `productIdKey`, `dedupeProductCatalogOnState` | |

## Đối tác và công nợ

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Đối tác | Khách, nhà cung cấp, công trình, khách lẻ | `partners`, `type`: `customer`, `supplier`, `enterprise`, `project`, `retail` | `Partner` |
| Khách lẻ | Đối tác gom bán lẻ không tên | `isWalkInBucketPartner`, `isWalkInSupplier` | |
| Nhóm đối tác | Gộp các tên cùng một đơn vị (bỏ hậu tố, bỏ dấu) | `getPartnerGroupKey`, `PARTNER_IDENTITY_RULES` | |
| Công nợ | Số dư phải thu/phải trả theo đối tác trong khoảng ngày | `partnerDebtBalances`, `partnerDebtBalancesGrouped`, `partnerDebtLedger` | |
| Công nợ còn lại của hóa đơn | Phần chưa thanh toán, tất toán FIFO theo đối tác | `remainingDebt`, `ensureRemainingDebt` | |
| Phía công nợ | Phải thu, khách trả thừa, phải trả, nhà cung cấp nợ lại | `getDebtKpiParts`: `receivable`, `overpaid`, `payable`, `supplierReceivable` | |
| Đối chiếu 131 | So sổ cái 131 với tổng công nợ chi tiết | `debt131Reconciliation` | |
| Chưa khớp đối tác | Chứng từ có `partnerId` không tìm thấy | `UNMATCHED_PARTNER_ID`, `isUnmatchedDebt` | |
| Gộp đối tác | Chuyển chứng từ và số dư đầu của đối tác nguồn sang đích | `mergePartnerRecordsInState`, `mergePartnerOpeningBalance` | |

## Thuế, báo cáo, lương

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Thuế GTGT theo dòng | Thuế suất của dòng (0, 5, 8, 10, `KCT`, `KKKNT`) ưu tiên hơn thuế suất chứng từ | `computeVatBreakdown`, `vatBreakdown`, `vatRateKey` | |
| Ngưỡng tiền mặt | Hóa đơn mua từ ngưỡng (gồm thuế) trả tiền mặt: thuế đầu vào không được khấu trừ | `getTaxRule("vat.cashThreshold", date)`, `isCashOverVatThreshold`, `getNonDeductibleCashSettlements` | |
| Quy tắc thuế theo ngày | Tham số thuế có hiệu lực theo ngày | `TAX_RULES`, `getTaxRule(key, date)` | |
| Tờ khai 01/GTGT | | `computeVat01` | |
| Bảng cân đối kế toán (B01-DN / B01a-DNN) | Phải thu, phải trả lấy theo công nợ chi tiết khi có | `buildBalanceSheet` | |
| Báo cáo kết quả kinh doanh, lưu chuyển tiền tệ | | `buildIncomeStatement`, `buildCashFlowStatement` | |
| Bảng cân đối số phát sinh (CĐPS), sổ nhật ký, sổ cái | | `trialBalanceRows`, `journalReportRows`, `ledgerReportRows` | |
| Bảng lương, BHXH, thuế TNCN | | `computePayslip`, `computeInsurance`, `computePit`, `computePayrollLine` | |
| Đọc số thành chữ | | `numberToVietnameseWords` | |

## Đồng bộ

| Thuật ngữ | Nghĩa trong RD | JS | Rust (dự kiến) |
|---|---|---|---|
| Row đồng bộ | Một thực thể trên cloud, id có tiền tố theo loại: `v_`, `p_`, `part_`, `cash_`, `escrow_`, `emp_`, `fa_`, `pay_` | `CLOUD_SYNC_DELETE_DEFS`, `cloudSyncPrefixForEntity` | |
| Dấu xoá (tombstone) | Id đã xoá, để máy khác không kéo lại | `deletedIds` (chứng từ, kiểu cũ), `deletedCloudKeys` (có tiền tố) | |
| Delta | Phần thay đổi so với lần lưu hoặc lần đẩy trước | `buildStateDelta`, `computeSyncDelta` | |
| Băm nội dung | Băm UTF-16 `charCodeAt`, in cơ số 36. Rust phải khớp từng ký tự | `cloudSyncHashContent` | |
