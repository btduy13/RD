// Số liệu báo cáo kế toán (sổ nhật ký chung, sổ cái, bảng cân đối phát sinh) tính trên đối tượng trạng thái truyền vào (st):
// không đọc biến toàn cục `state`, không chạm DOM. Nạp trước js/modules/reports.js. Hàm tra theo tên lúc gọi (không cần nạp trước):
// isTT99Family, getAccountName (chart-of-accounts.js; thiếu getAccountName thì tên rỗng), isHiddenOpeningAlias, getOpeningBalanceForAccount
// (accounting-engine.js). reports.js giữ các tên cũ làm lớp bọc truyền `state` vào.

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

function reportAccounts(st) {
  const std = st.accountingStandard;

  // Danh sách các tài khoản sử dụng
  const accounts = getReportBaseAccountCodes(std).map(code => ({ code, name: getReportAccountCatalogName(code, std) || `Tài khoản ${code}` }));

  const byCode = new Map(accounts.map(account => [account.code, account]));
  const include = (rawCode, name) => {
    const code = String(rawCode ?? '').trim();
    if (!/^\d{3,}$/.test(code) || byCode.has(code)) return;
    byCode.set(code, { code, name: name || getReportAccountCatalogName(code, std) || `Tài khoản ${code}` });
  };
  Object.entries(st.initialBalances || {}).forEach(([code, balance]) => {
    // TT133: số dư 244/344 được gộp vào 1386/3386 (getReportOpeningBalance), không hiện dòng riêng.
    if (isHiddenOpeningAlias(code, std)) return;
    include(code, balance && balance.name);
  });
  (st.vouchers || []).forEach(v => (v.entries || []).forEach(e => {
    include(e.debit); include(e.credit);
  }));
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function reportOpeningBalance(st, acctCode) {
  return getOpeningBalanceForAccount(st.initialBalances, acctCode, st.accountingStandard);
}

// Chứng từ theo thứ tự thời gian (ngày, rồi số chứng từ) — số dư lũy kế phải chạy theo ngày.
function reportVouchersChronological(st) {
  return (st.vouchers || []).slice().sort((a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")) || String(a.id || "").localeCompare(String(b.id || "")));
}

// Sổ nhật ký chung: mọi dòng định khoản theo thứ tự thời gian (idx = thứ tự dòng trong chứng từ) và tổng phát sinh.
// month "YYYY-MM" (chọn từ Lịch kỳ) giới hạn sổ trong một tháng; rỗng = cả sổ.
function journalReportRows(st, month = "") {
  let totalVal = 0;
  const rows = [];
  const vouchers = reportVouchersChronological(st).filter(v => !month || String(v.date || "").startsWith(month));
  vouchers.forEach(v => {
    (v.entries || []).forEach((e, idx) => {
      totalVal += Number(e.amount) || 0;
      rows.push({ v, e, idx });
    });
  });
  return { rows, total: totalVal, voucherCount: vouchers.length };
}

// Sổ cái một tài khoản: số dư đầu kỳ, từng dòng phát sinh với TK đối ứng và số dư lũy kế, tổng phát sinh, số dư cuối kỳ.
function ledgerReportRows(st, acctCode) {
  // Lấy số dư đầu kỳ
  const initBalObj = reportOpeningBalance(st, acctCode);
  const opening = Number(initBalObj.balance) || 0;
  let currentBalance = opening;
  const isDebitAccount = initBalObj.type === "debit";

  let totalDebit = 0;
  let totalCredit = 0;

  const rows = [];

  // Quét qua các nghiệp vụ trong nhật ký (theo thứ tự ngày để số dư lũy kế đúng)
  reportVouchersChronological(st).forEach(v => {
    (v.entries || []).forEach(e => {
      const debitCode = String(e.debit ?? '').trim();
      const creditCode = String(e.credit ?? '').trim();
      if (debitCode !== acctCode && creditCode !== acctCode) return;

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

      rows.push({ v, e, dbAmt, crAmt, oppositeAcct, balance: currentBalance });
    });
  });
  return { opening, rows, totalDebit, totalCredit, closing: currentBalance };
}

// Tính bảng cân đối phát sinh tài khoản
function trialBalanceRows(st) {
  const accounts = reportAccounts(st);

  const trialRows = [];

  // H9 Fix: Single-pass aggregation for all accounts (runs ONCE, not per-account)
  const acctMoves = {};
  accounts.forEach(a => { acctMoves[a.code] = { deb: 0, cre: 0 }; });

  st.vouchers.forEach(v => {
    (v.entries || []).forEach(e => {
      const debitCode = String(e.debit ?? '').trim();
      const creditCode = String(e.credit ?? '').trim();
      if (acctMoves[debitCode]) acctMoves[debitCode].deb += Number(e.amount) || 0;
      if (acctMoves[creditCode]) acctMoves[creditCode].cre += Number(e.amount) || 0;
    });
  });

  accounts.forEach(acct => {
    // 1. Số dư đầu kỳ
    const initBalObj = reportOpeningBalance(st, acct.code);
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

const REPORTS_CORE_API = {
  getReportAccountCatalogName, getReportBaseAccountCodes, reportAccounts, reportOpeningBalance, reportVouchersChronological,
  journalReportRows, ledgerReportRows, trialBalanceRows
};
if (typeof module !== "undefined" && module.exports) module.exports = REPORTS_CORE_API;
