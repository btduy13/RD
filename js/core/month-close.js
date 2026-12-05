/* ==========================================================================
   KHÓA SỔ THÁNG — danh sách 9 bước, suy ra trạng thái từ dữ liệu sẵn có (chỉ đọc).
   Không tự lập chứng từ, không tự khóa sổ: mỗi bước "todo" chỉ trỏ tới công cụ đã có.
   ========================================================================== */
(function (root) {
  "use strict";

  const MONTH_RE = /^\d{4}-\d{2}$/;

  function monthBounds(month) {
    const [y, m] = month.split("-").map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { start: `${month}-01`, end, year: y, monthNo: m };
  }

  function addMonths(month, delta) {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return d.toISOString().slice(0, 7);
  }

  function monthLabel(month) {
    const [y, m] = month.split("-");
    return `${Number(m)}/${y}`;
  }

  // Tháng cần khóa sổ: tháng đã kết thúc sớm nhất còn sau ngày khóa sổ; không có thì tháng trước tháng hiện tại.
  function pickCloseMonth(st, todayISO) {
    const current = String(todayISO || "").slice(0, 7);
    if (!MONTH_RE.test(current)) return "";
    const previous = addMonths(current, -1);
    const locked = String((st && st.lockedThrough) || "");
    if (!locked) return previous;
    let month = addMonths(locked.slice(0, 7), monthBounds(locked.slice(0, 7)).end === locked ? 1 : 0);
    if (month > previous) month = previous;
    return month;
  }

  function isLockedThrough(st, month) {
    const locked = String((st && st.lockedThrough) || "");
    return !!locked && locked >= monthBounds(month).end;
  }

  function step(key, label, status, detail, action) {
    return { key, label, status, detail: detail || "", action: action || "" };
  }

  // Khấu hao TSCĐ/CCDC của một tháng: có phiếu KH-YYYY-MM → "done"; còn tài sản cần trích → "todo"; không phát sinh → "na".
  // Dùng chung cho bước khóa sổ và dòng "Khấu hao / phân bổ" của Lịch kỳ (period-matrix.js).
  function depreciationStatus(st, month) {
    if (!st || !MONTH_RE.test(month || "")) return "na";
    const posted = (st.vouchers || []).some(v => v && (v.id === `KH-${month}` || (v.type === "general_journal" && v.depMonth === month)));
    if (posted) return "done";
    if (!Array.isArray(st.fixedAssets) || !st.fixedAssets.length || typeof root.faDepEntries !== "function") return "na";
    try { return root.faDepEntries(month).length > 0 ? "todo" : "na"; } catch (_) { return "na"; }
  }

  // Dự phòng nợ khó đòi của một năm: có phiếu provisionYear → "done", chưa có → "todo".
  // Người gọi quyết định khi nào mới xét (khóa sổ chỉ xét tháng 12; Lịch kỳ chỉ xét năm đã kết thúc).
  function provisionStatus(st, year) {
    const y = Number(year);
    return (st && st.vouchers || []).some(v => v && v.type === "general_journal" && v.provisionYear === y) ? "done" : "todo";
  }

  // Trả về 9 bước { key, label, status: "done" | "todo" | "na", detail, action }.
  // action: mã của runDashboardAction (dashboard.js) hoặc mã tab cho switchTab.
  function computeMonthCloseSteps(st, month) {
    if (!st || !MONTH_RE.test(month || "")) return [];
    const { start, end, year, monthNo } = monthBounds(month);
    const health = typeof root.computeDashboardHealth === "function" ? (root.computeDashboardHealth(st, end, start) || []) : [];
    const byKey = {};
    health.forEach(item => { if (item && item.key) byKey[item.key] = item; });
    const fromHealth = (keys, okDetail) => {
      const hits = keys.map(k => byKey[k]).filter(Boolean);
      if (!hits.length) return { status: "done", detail: okDetail, action: "" };
      return { status: "todo", detail: hits.map(h => h.title).join("; "), action: hits[0].action || "" };
    };
    const steps = [];

    const opening = fromHealth(["opening-unbalanced"], "Dư Nợ bằng dư Có");
    steps.push(step("opening", "Số dư đầu kỳ cân", opening.status, opening.detail, opening.action));

    const cash = fromHealth(["cash-negative"], `TK 111, 112 không âm tại ${end.split("-").reverse().join("/")}`);
    steps.push(step("cash", "Quỹ tiền không âm cuối tháng", cash.status, cash.detail, cash.action));

    const cashVouchers = fromHealth(["cash-account-fix", "bank-channel-fix", "retail-double-cash"], "Không còn phiếu cần sửa (kiểm tra trên toàn bộ sổ)");
    steps.push(step("cash-vouchers", "Phiếu thu/chi đúng tài khoản", cashVouchers.status, cashVouchers.detail, cashVouchers.action));

    const stock = fromHealth(["negative-stock"], "Không có sản phẩm âm kho (tồn hiện tại)");
    steps.push(step("stock", "Tồn kho không âm", stock.status, stock.detail, stock.action));

    const adjust = fromHealth(["inventory-adjust-cause"], "Phiếu kiểm kê đều đã rõ nguyên nhân");
    steps.push(step("inventory-adjust", "Phiếu kiểm kê rõ nguyên nhân", adjust.status, adjust.detail, adjust.action));

    // Lương/BHXH: mọi khoản đã chi đến hết tháng cần khóa mà chưa trích chi phí (kể cả tháng trước còn sót).
    if (typeof root.computePayrollAccrualSuggestions === "function") {
      const rows = (root.computePayrollAccrualSuggestions() || []).filter(r => r && String(r.date || r.paymentDate || "") && String(r.date || r.paymentDate).slice(0, 10) <= end);
      steps.push(rows.length
        ? step("payroll", "Trích lương và BHXH", "todo", `${rows.length} khoản đã chi đến ${end.split("-").reverse().join("/")} chưa trích chi phí`, "payroll-accrual")
        : step("payroll", "Trích lương và BHXH", "done", "Các khoản đã chi đều đã trích chi phí", ""));
    } else {
      steps.push(step("payroll", "Trích lương và BHXH", "na", "Chưa nạp phân hệ tiền lương", ""));
    }

    // Khấu hao TSCĐ/CCDC: có phiếu KH-YYYY-MM, hoặc tháng không phát sinh khấu hao.
    const dep = depreciationStatus(st, month);
    steps.push(dep === "done"
      ? step("depreciation", "Trích khấu hao TSCĐ, phân bổ CCDC", "done", `Đã có phiếu KH-${month}`, "")
      : dep === "todo"
        ? step("depreciation", "Trích khấu hao TSCĐ, phân bổ CCDC", "todo", `Chưa lập phiếu khấu hao tháng ${monthLabel(month)}`, "assets:assets")
        : step("depreciation", "Trích khấu hao TSCĐ, phân bổ CCDC", "na", "Tháng này không phát sinh khấu hao", ""));

    // Dự phòng nợ khó đòi: lập theo năm, chỉ xét ở tháng 12.
    if (monthNo !== 12) {
      steps.push(step("provision", "Dự phòng nợ phải thu khó đòi", "na", "Chỉ lập vào cuối năm", ""));
    } else {
      steps.push(provisionStatus(st, year) === "done"
        ? step("provision", "Dự phòng nợ phải thu khó đòi", "done", `Đã có phiếu dự phòng năm ${year}`, "")
        : step("provision", "Dự phòng nợ phải thu khó đòi", "todo", `Chưa lập dự phòng năm ${year}`, "assets:provisions"));
    }

    steps.push(isLockedThrough(st, month)
      ? step("lock", "Khóa sổ", "done", `Đã khóa đến ${String(st.lockedThrough).split("-").reverse().join("/")}`, "")
      : step("lock", "Khóa sổ", "todo", `Khóa sổ đến ${end.split("-").reverse().join("/")} (chỉ quản trị viên)`, "period-lock"));

    return steps;
  }

  function summarizeMonthClose(steps) {
    const list = steps || [];
    const done = list.filter(s => s.status !== "todo").length;
    return { done, total: list.length, complete: list.length > 0 && done === list.length };
  }

  const api = { pickCloseMonth, computeMonthCloseSteps, summarizeMonthClose, monthBounds, addMonths, monthLabel, isLockedThrough,
    depreciationStatus, provisionStatus };
  Object.keys(api).forEach(k => { root[k] = api[k]; });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
