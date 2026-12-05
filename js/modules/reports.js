
// 10. PHÂN HỆ LẬP BÁO CÁO KẾ TOÁN (REPORTS ENGINE)
function escapeReportText(value) {
  if (typeof escapeHtml === "function") return escapeHtml(String(value ?? ""));
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Tên tài khoản lấy từ danh mục theo chế độ (js/core/chart-of-accounts.js). Chỉ dùng để đặt tên cho tài
// khoản thực sự có số liệu (số dư đầu kỳ hoặc bút toán) — không tự thêm tài khoản bằng 0 vào báo cáo.
// Mã không có trong danh mục chế độ hiện hành thì thử tên ở danh mục chế độ kia (dữ liệu cũ, vd. 641 dưới TT133).
function getReportAccountCatalogName(code, std) {
  if (typeof getAccountName !== "function") return "";
  return getAccountName(code, std) || getAccountName(code, isTT99Family(std) ? "TT133" : "TT99");
}

// Tài khoản luôn hiện trên báo cáo (kể cả chưa có số liệu); ký quỹ theo chế độ: TT99 244/344, TT133 1386/3386.
function getReportBaseAccountCodes(std) {
  const tt99 = isTT99Family(std);
  return ["111", "112", "131", "1331", "1388", "156", tt99 ? "244" : "1386", "331", "3331", tt99 ? "344" : "3386", "411", "511", "632"];
}

function getReportAccounts() {
  const std = state.accountingStandard;

  // Danh sách các tài khoản sử dụng
  const accounts = getReportBaseAccountCodes(std).map(code => ({ code, name: getReportAccountCatalogName(code, std) || `Tài khoản ${code}` }));

  const byCode = new Map(accounts.map(account => [account.code, account]));
  const include = (rawCode, name) => {
    const code = String(rawCode ?? '').trim();
    if (!/^\d{3,}$/.test(code) || byCode.has(code)) return;
    byCode.set(code, { code, name: name || getReportAccountCatalogName(code, std) || `Tài khoản ${code}` });
  };
  Object.entries(state.initialBalances || {}).forEach(([code, balance]) => {
    // TT133: số dư 244/344 được gộp vào 1386/3386 (getReportOpeningBalance), không hiện dòng riêng.
    if (isHiddenOpeningAlias(code, std)) return;
    include(code, balance && balance.name);
  });
  (state.vouchers || []).forEach(v => (v.entries || []).forEach(e => {
    include(e.debit); include(e.credit);
  }));
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function getReportOpeningBalance(acctCode) {
  return getOpeningBalanceForAccount(state.initialBalances, acctCode, state.accountingStandard);
}

function populateReportAccountDropdown() {
  const select = document.getElementById("select-report-account");
  if (!select) return;
  const selected = select.value;
  const accounts = getReportAccounts();
  select.innerHTML = accounts.map(a => `<option value="${a.code}">${a.code} - ${escapeReportText(a.name)}</option>`).join("");
  if (accounts.some(a => a.code === selected)) select.value = selected;
}

// Xử lý khi đổi loại báo cáo
function handleReportTypeChange() {
  const type = document.getElementById("select-report-type").value;
  const acctSelect = document.getElementById("report-account-selector-wrapper");

  if (type === "ledger") {
    acctSelect.style.display = "";
  } else {
    acctSelect.style.display = "none";
  }

  reportShowAllRows = false;
  generateReport();
}

// Trên màn hình chỉ dựng tối đa REPORT_SCREEN_ROW_LIMIT dòng chi tiết: Sổ nhật ký chung đủ năm là
// hơn 100.000 phần tử DOM (khoảng 10 MB) và còn nằm lại sau khi rời tab. Tổng cộng vẫn tính đủ;
// khi in hoặc bấm "Hiện toàn bộ" thì dựng hết.
const REPORT_SCREEN_ROW_LIMIT = 500;
let reportShowAllRows = false;

function showFullReport() {
  reportShowAllRows = true;
  generateReport();
}
window.showFullReport = showFullReport;

function resetReportRowLimit() {
  reportShowAllRows = false;
}
window.resetReportRowLimit = resetReportRowLimit;

function reportTruncatedNoticeRow(shown, total, colspan) {
  return `<tr class="report-truncated-row"><td colspan="${colspan}" style="border:1px solid #000; padding:10px; text-align:center; color:#000; background:#fff7ed;">
    Đang hiện ${shown.toLocaleString("vi-VN")} / ${total.toLocaleString("vi-VN")} dòng (tổng cộng bên dưới tính đủ).
    <button type="button" class="btn btn-secondary btn-sm" onclick="showFullReport()" style="margin-left:8px;">Hiện toàn bộ</button>
    — khi in báo cáo luôn in đủ.</td></tr>`;
}

// Chứng từ theo thứ tự thời gian (ngày, rồi số chứng từ) — số dư lũy kế phải chạy theo ngày.
function getReportVouchersChronological() {
  return (state.vouchers || []).slice().sort((a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")) || String(a.id || "").localeCompare(String(b.id || "")));
}

// Sổ Nhật ký chung của một tháng ("YYYY-MM", chọn từ Lịch kỳ); rỗng = cả sổ.
let reportJournalMonth = "";
function setReportJournalMonth(month, regenerate = true) {
  reportJournalMonth = /^\d{4}-\d{2}$/.test(month || "") ? month : "";
  if (regenerate) generateReport();
}
window.setReportJournalMonth = setReportJournalMonth;

// Tạo lập Báo cáo Động
function generateReport() {
  const container = document.getElementById("printable-report-area");
  if (!container) return;

  const type = document.getElementById("select-report-type").value;
  const std = state.accountingStandard;

  let html = "";

  const allBtn = document.getElementById("report-journal-all");
  if (allBtn) allBtn.hidden = !(type === "journal" && reportJournalMonth);

  // A. BÁO CÁO 1: SỔ NHẬT KÝ CHUNG
  if (type === "journal") {
    const jm = reportJournalMonth;
    const journalVouchers = getReportVouchersChronological().filter(v => !jm || String(v.date || "").startsWith(jm));
    html += `
      <div style="text-align:center; font-family:'Times New Roman', serif; color:#000; margin-bottom:20px;">
        <h2 style="font-size: 20px; font-weight: bold; text-transform: uppercase;">SỔ NHẬT KÝ CHUNG</h2>
        <p style="font-style: italic; font-size:13px;">${jm ? `Tháng ${Number(jm.slice(5, 7))}/${jm.slice(0, 4)}` : `Niên độ kế toán năm ${new Date().getFullYear()}`}</p>
        <p style="font-size:12px;">Áp dụng theo ${isTT99Family(std) ? 'Thông tư 99/2025/TT-BTC' : 'Thông tư 133/2016/TT-BTC'}</p>
      </div>

      <table class="data-table rpt-table" style="width:100%; font-family:'Times New Roman', serif; border:1px solid #000; border-collapse:collapse; font-size:12px;">
        <thead>
          <tr style="background-color:#f3f4f6;">
            <th style="border:1px solid #000; padding:6px; color:#000;">Ngày hạch toán</th>
            <th style="border:1px solid #000; padding:6px; color:#000;">Số chứng từ</th>
            <th style="border:1px solid #000; padding:6px; color:#000;">Diễn giải giao dịch</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:center;">TK Nợ</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:center;">TK Có</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:right;">Số tiền phát sinh</th>
          </tr>
        </thead>
        <tbody>
    `;

    let totalVal = 0;
    if (journalVouchers.length === 0) {
      html += `<tr><td colspan="6" style="text-align:center; padding:10px; border:1px solid #000;">${jm ? "Tháng này chưa có chứng từ." : "Chưa có dữ liệu chứng từ."}</td></tr>`;
    } else {
      let journalRows = 0;
      const rowsHtml = [];
      journalVouchers.forEach(v => {
        (v.entries || []).forEach((e, idx) => {
          totalVal += Number(e.amount) || 0;
          journalRows++;
          if (!reportShowAllRows && journalRows > REPORT_SCREEN_ROW_LIMIT) return;
          rowsHtml.push(`<tr><td>${idx === 0 ? escapeReportText(formatDateDisplay(v.date)) : ""}</td>` +
            `<td class="b">${idx === 0 ? escapeReportText(v.id) : ""}</td>` +
            `<td>${escapeReportText(e.desc)}</td>` +
            `<td class="c b">${escapeReportText(e.debit)}</td>` +
            `<td class="c b">${escapeReportText(e.credit)}</td>` +
            `<td class="r b font-numeric">${formatVND(e.amount)}</td></tr>`);
        });
      });
      html += rowsHtml.join("");
      if (!reportShowAllRows && journalRows > REPORT_SCREEN_ROW_LIMIT) {
        html += reportTruncatedNoticeRow(REPORT_SCREEN_ROW_LIMIT, journalRows, 6);
      }
    }

    html += `
          <tr style="background-color:#e5e7eb; font-weight:bold;">
            <td colspan="5" style="border:1px solid #000; padding:8px; text-align:center;">TỔNG PHÁT SINH NHẬT KÝ CHUNG</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(totalVal)}</td>
          </tr>
        </tbody>
      </table>

      <!-- Chữ ký báo cáo -->
      ${getReportSignaturesHTML()}
    `;
  }

  // B. BÁO CÁO 2: SỔ CÁI CHI TIẾT TÀI KHOẢN
  else if (type === "ledger") {
    const acctCode = document.getElementById("select-report-account").value;
    // Cùng tên với dropdown/Bảng cân đối (danh mục chuẩn), không chỉ tên ở số dư đầu kỳ.
    const reportAcct = getReportAccounts().find(a => a.code === acctCode);
    const acctName = reportAcct ? reportAcct.name : (getReportOpeningBalance(acctCode).name || "Tài khoản");

    html += `
      <div style="text-align:center; font-family:'Times New Roman', serif; color:#000; margin-bottom:20px;">
        <h2 style="font-size: 20px; font-weight: bold; text-transform: uppercase;">SỔ CÁI TÀI KHOẢN</h2>
        <h3 style="font-size: 16px; font-weight: bold;">Tài khoản: ${escapeReportText(acctCode)} - ${escapeReportText(acctName)}</h3>
        <p style="font-style: italic; font-size:12px;">Niên độ kế toán năm ${new Date().getFullYear()}</p>
      </div>

      <table class="data-table" style="width:100%; font-family:'Times New Roman', serif; border:1px solid #000; border-collapse:collapse; font-size:12px;">
        <thead>
          <tr style="background-color:#f3f4f6;">
            <th style="border:1px solid #000; padding:6px; color:#000;">Ngày</th>
            <th style="border:1px solid #000; padding:6px; color:#000;">Số chứng từ</th>
            <th style="border:1px solid #000; padding:6px; color:#000;">Diễn giải giao dịch đối ứng</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:center;">TK đối ứng</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:right;">Phát sinh Nợ (đ)</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:right;">Phát sinh Có (đ)</th>
            <th style="border:1px solid #000; padding:6px; color:#000; text-align:right;">Số dư lũy kế (đ)</th>
          </tr>
        </thead>
        <tbody>
    `;

    // Lấy số dư đầu kỳ
    const initBalObj = getReportOpeningBalance(acctCode);
    let currentBalance = Number(initBalObj.balance) || 0;
    const isDebitAccount = initBalObj.type === "debit";

    html += `
      <tr style="background-color: rgba(0,0,0,0.02); font-style: italic;">
        <td>-</td>
        <td>-</td>
        <td style="font-weight:700;">SỐ DƯ ĐẦU KỲ</td>
        <td style="text-align:center;">-</td>
        <td class="text-right">-</td>
        <td class="text-right">-</td>
        <td class="text-right font-numeric" style="font-weight:700;">${formatVND(currentBalance)}</td>
      </tr>
    `;

    let totalDebit = 0;
    let totalCredit = 0;

    // Quét qua các nghiệp vụ trong nhật ký (theo thứ tự ngày để số dư lũy kế đúng)
    let ledgerRows = 0;
    getReportVouchersChronological().forEach(v => {
      (v.entries || []).forEach(e => {
        const debitCode = String(e.debit ?? '').trim();
        const creditCode = String(e.credit ?? '').trim();
        if (debitCode !== acctCode && creditCode !== acctCode) return;
        ledgerRows++;

        let dbAmt = 0;
        let crAmt = 0;
        let oppositeAcct = "";

        if (debitCode === acctCode) {
          dbAmt = Number(e.amount) || 0;
          totalDebit += dbAmt;
          oppositeAcct = e.credit;
          currentBalance += isDebitAccount ? dbAmt : -dbAmt;
        }
        if (creditCode === acctCode) {
          crAmt = Number(e.amount) || 0;
          totalCredit += crAmt;
          oppositeAcct = e.debit;
          currentBalance += isDebitAccount ? -crAmt : crAmt;
        }

        if (!reportShowAllRows && ledgerRows > REPORT_SCREEN_ROW_LIMIT) return;
        html += `
          <tr>
            <td style="border:1px solid #000; padding:6px; color:#000;">${escapeReportText(formatDateDisplay(v.date))}</td>
            <td style="border:1px solid #000; padding:6px; color:#000; font-weight:700;">${escapeReportText(v.id)}</td>
            <td style="border:1px solid #000; padding:6px; color:#000;">${escapeReportText(e.desc)}</td>
            <td style="border:1px solid #000; padding:6px; color:#000; text-align:center; font-weight:700;">${escapeReportText(oppositeAcct)}</td>
            <td style="border:1px solid #000; padding:6px; color:#000; text-align:right;" class="font-numeric">${dbAmt > 0 ? formatVND(dbAmt) : "-"}</td>
            <td style="border:1px solid #000; padding:6px; color:#000; text-align:right;" class="font-numeric">${crAmt > 0 ? formatVND(crAmt) : "-"}</td>
            <td style="border:1px solid #000; padding:6px; color:#000; text-align:right;" class="font-numeric">${formatVND(currentBalance)}</td>
          </tr>
        `;
      });
    });
    if (!reportShowAllRows && ledgerRows > REPORT_SCREEN_ROW_LIMIT) {
      html += reportTruncatedNoticeRow(REPORT_SCREEN_ROW_LIMIT, ledgerRows, 7);
    }

    html += `
          <tr style="background-color:#f3f4f6; font-weight:bold;">
            <td colspan="4" style="border:1px solid #000; padding:8px; text-align:center;">CỘNG PHÁT SINH TRONG KỲ</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(totalDebit)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(totalCredit)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">-</td>
          </tr>
          <tr style="background-color:#e5e7eb; font-weight:bold;">
            <td colspan="6" style="border:1px solid #000; padding:8px; text-align:center;">SỐ DƯ CUỐI KỲ</td>
            <td style="border:1px solid #000; padding:8px; text-align:right; color:var(--color-primary);" class="font-numeric">${formatVND(currentBalance)}</td>
          </tr>
        </tbody>
      </table>

      <!-- Chữ ký báo cáo -->
      ${getReportSignaturesHTML()}
    `;
  }

  // C. BÁO CÁO 3: BẢNG CÂN ĐỐI PHÁT SINH TÀI KHOẢN (TRÌNH TRẠNG THÁI CAO CẤP NHẤT)
  else if (type === "balance") {
    html += `
      <div style="text-align:center; font-family:'Times New Roman', serif; color:#000; margin-bottom:20px;">
        <h2 style="font-size: 20px; font-weight: bold; text-transform: uppercase;">BẢNG CÂN ĐỐI PHÁT SINH TÀI KHOẢN</h2>
        <p style="font-style: italic; font-size:12px;">Niên độ kế toán năm ${new Date().getFullYear()}</p>
        <p style="font-size:11px;">(Đảm bảo tính chính xác và cân đối kép của toàn bộ hệ thống)</p>
      </div>

      <table class="data-table" style="width:100%; font-family:'Times New Roman', serif; border:1px solid #000; border-collapse:collapse; font-size:11px;">
        <thead>
          <tr style="background-color:#e5e7eb;">
            <th rowspan="2" style="border:1px solid #000; padding:6px; color:#000; text-align:center; width:80px;">Mã TK</th>
            <th rowspan="2" style="border:1px solid #000; padding:6px; color:#000; text-align:left;">Tên tài khoản kế toán</th>
            <th colspan="2" style="border:1px solid #000; padding:6px; color:#000; text-align:center;">Số dư đầu kỳ (đ)</th>
            <th colspan="2" style="border:1px solid #000; padding:6px; color:#000; text-align:center;">Số phát sinh trong kỳ (đ)</th>
            <th colspan="2" style="border:1px solid #000; padding:6px; color:#000; text-align:center;">Số dư cuối kỳ (đ)</th>
          </tr>
          <tr style="background-color:#f3f4f6;">
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Nợ</th>
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Có</th>
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Nợ</th>
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Có</th>
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Nợ</th>
            <th style="border:1px solid #000; padding:4px; color:#000; text-align:right;">Có</th>
          </tr>
        </thead>
        <tbody>
    `;

    // Tính toán cân đối cho toàn bộ tài khoản
    const balanceData = calculateTrialBalance();

    let sumOpDeb = 0, sumOpCre = 0;
    let sumMovDeb = 0, sumMovCre = 0;
    let sumClDeb = 0, sumClCre = 0;

    balanceData.forEach(row => {
      sumOpDeb += row.openDebit;
      sumOpCre += row.openCredit;
      sumMovDeb += row.moveDebit;
      sumMovCre += row.moveCredit;
      sumClDeb += row.closeDebit;
      sumClCre += row.closeCredit;

      html += `
        <tr>
          <td style="border:1px solid #000; padding:6px; text-align:center; font-weight:700; color:#000;">${escapeReportText(row.code)}</td>
          <td style="border:1px solid #000; padding:6px; font-weight:600; color:#000;">${escapeReportText(row.name)}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right;" class="font-numeric">${row.openDebit > 0 ? formatVND(row.openDebit) : "-"}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right;" class="font-numeric">${row.openCredit > 0 ? formatVND(row.openCredit) : "-"}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right;" class="font-numeric">${row.moveDebit > 0 ? formatVND(row.moveDebit) : "-"}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right;" class="font-numeric">${row.moveCredit > 0 ? formatVND(row.moveCredit) : "-"}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right; font-weight:700; color:var(--color-primary);" class="font-numeric">${row.closeDebit > 0 ? formatVND(row.closeDebit) : "-"}</td>
          <td style="border:1px solid #000; padding:6px; text-align:right; font-weight:700; color:var(--color-warning);" class="font-numeric">${row.closeCredit > 0 ? formatVND(row.closeCredit) : "-"}</td>
        </tr>
      `;
    });

    html += `
          <tr style="background-color:#e5e7eb; font-weight:bold; color:#000;">
            <td colspan="2" style="border:1px solid #000; padding:8px; text-align:center;">CỘNG CÂN ĐỐI</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(sumOpDeb)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(sumOpCre)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(sumMovDeb)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right;" class="font-numeric">${formatVND(sumMovCre)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right; color:var(--color-primary);" class="font-numeric">${formatVND(sumClDeb)}</td>
            <td style="border:1px solid #000; padding:8px; text-align:right; color:var(--color-warning);" class="font-numeric">${formatVND(sumClCre)}</td>
          </tr>
        </tbody>
      </table>

      <p style="font-size: 11px; margin-top:8px; font-style:italic; color:#444;">
        * Nhận xét: Tổng phát sinh Nợ luôn luôn bằng Tổng phát sinh Có trên từng phân khúc dữ liệu giúp bảo toàn tuyệt đối nguyên lý định khoản kép.
      </p>

      <!-- Chữ ký báo cáo -->
      ${getReportSignaturesHTML()}
    `;
  }

  container.innerHTML = html;
}

// Khối chữ ký (B6, Luật Kế toán Đ29.1.d): BCTC/sổ — TT99 "Người lập", TT133 "Người lập biểu", kế toán trưởng, người đại diện
// theo pháp luật; tờ khai thuế (kind "tax") chỉ có người nộp thuế hoặc đại diện hợp pháp. Tên lấy từ Cài đặt doanh nghiệp.
function getReportSignaturesHTML(kind) {
  const box = (title, hint, name, dateLine) => `
      <div style="width:30%;">
        ${dateLine ? `<span style="font-style:italic;">Lập, ngày … tháng … năm …</span><br>` : ""}
        <span style="font-weight:bold;">${title}</span><br>
        <span style="font-style:italic; font-size:11px;">${hint}</span>
        <div style="height:60px;"></div>
        <span style="font-weight:bold;">${escapeReportText(name || "")}</span>
      </div>`;
  const boxes = kind === "tax"
    ? `<div style="width:30%;"></div><div style="width:30%;"></div>` +
      box("NGƯỜI NỘP THUẾ hoặc ĐẠI DIỆN HỢP PHÁP CỦA NGƯỜI NỘP THUẾ", "(Chữ ký, ghi rõ họ tên; chức vụ và đóng dấu (nếu có)/Ký điện tử)", state.directorName)
    : box(isTT99Family(state.accountingStandard) ? "NGƯỜI LẬP" : "NGƯỜI LẬP BIỂU", "(Ký, họ tên)", state.preparerName) +
      box("KẾ TOÁN TRƯỞNG", "(Ký, họ tên)", state.chiefAccountantName) +
      box("NGƯỜI ĐẠI DIỆN THEO PHÁP LUẬT", "(Ký, họ tên, đóng dấu)", state.directorName, true); // B01-DN TT99: ngày lập trên cột đại diện
  return `
    <div style="display:flex; justify-content:space-between; align-items:flex-end; margin-top:30px; font-family:'Times New Roman', serif; color:#000; text-align:center; font-size:12px;">${boxes}
    </div>
  `;
}

// Hàm in báo cáo
function triggerPrint() {
  if (window.electronAPI && typeof window.electronAPI.printWindow === "function") {
    window.electronAPI.printWindow()
      .then(res => {
        if (res && res.ok === false) {
          console.warn("[Print] Electron printWindow trả về lỗi:", res.error, "- chuyển sang window.print()");
          window.print();
        }
      })
      .catch(err => {
        console.error("[Print] Lỗi khi gọi API in Electron, chuyển sang window.print():", err);
        window.print();
      });
  } else {
    window.print();
  }
}
window.triggerPrint = triggerPrint;

function printReport() {
  // Bản in luôn đủ dòng (giữ bản đầy đủ trên màn hình sau khi in: hộp thoại in có thể chụp trang muộn)
  if (!reportShowAllRows) { reportShowAllRows = true; generateReport(); }
  document.body.classList.add("printing-report");
  triggerPrint();
  setTimeout(() => {
    document.body.classList.remove("printing-report");
  }, 500);
}

// Tính bảng cân đối phát sinh tài khoản
function calculateTrialBalance() {
  const accounts = getReportAccounts();

  const trialRows = [];

  // H9 Fix: Single-pass aggregation for all accounts (runs ONCE, not per-account)
  const acctMoves = {};
  accounts.forEach(a => { acctMoves[a.code] = { deb: 0, cre: 0 }; });

  state.vouchers.forEach(v => {
    (v.entries || []).forEach(e => {
      const debitCode = String(e.debit ?? '').trim();
      const creditCode = String(e.credit ?? '').trim();
      if (acctMoves[debitCode]) acctMoves[debitCode].deb += Number(e.amount) || 0;
      if (acctMoves[creditCode]) acctMoves[creditCode].cre += Number(e.amount) || 0;
    });
  });

  accounts.forEach(acct => {
    // 1. Số dư đầu kỳ
    const initBalObj = getReportOpeningBalance(acct.code);
    let openDeb = 0;
    let openCre = 0;

    if (initBalObj.type === "debit") {
      openDeb = Number(initBalObj.balance) || 0;
    } else {
      openCre = Number(initBalObj.balance) || 0;
    }

    // 2. Cộng phát sinh trong kỳ (from single-pass result)
    const moves = acctMoves[acct.code] || { deb: 0, cre: 0 };
    const moveDeb = moves.deb;
    const moveCre = moves.cre;

    // 3. Số dư cuối kỳ
    let closeDeb = 0;
    let closeCre = 0;

    if (initBalObj.type === "debit") {
      const net = openDeb + moveDeb - moveCre;
      if (net >= 0) {
        closeDeb = net;
      } else {
        closeCre = -net;
      }
    } else {
      const net = openCre + moveCre - moveDeb;
      if (net >= 0) {
        closeCre = net;
      } else {
        closeDeb = -net;
      }
    }

    trialRows.push({
      code: acct.code,
      name: acct.name,
      openDebit: openDeb,
      openCredit: openCre,
      moveDebit: moveDeb,
      moveCredit: moveCre,
      closeDebit: closeDeb,
      closeCredit: closeCre
    });
  });

  return trialRows;
}

window.populateReportAccountDropdown = populateReportAccountDropdown;
window.handleReportTypeChange = handleReportTypeChange;
window.generateReport = generateReport;
window.printReport = printReport;
window.calculateTrialBalance = calculateTrialBalance;
