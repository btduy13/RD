/* ==========================================================================
   DẢI CHÂN TRỜI + DANH SÁCH KỲ (giao diện "Rạng đông")
   Tháng hiện tại là đường chân trời: mặt trời ở hôm nay, hạn thuế và khóa sổ là mốc trên đường.
   Cột trái liệt kê vài kỳ gần nhất với trạng thái khóa sổ. Phần tính toán thuần, có export Node để test.
   ========================================================================== */
(function (root) {
  "use strict";

  const pad2 = n => String(n).padStart(2, "0");
  const ddmm = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const monthName = month => `${Number(month.slice(5, 7))}/${month.slice(0, 4)}`;

  function daysIn(month) {
    const [y, m] = month.split("-").map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  // taxItems: kết quả buildTaxCalendar (tax-calendar.js) — [{ label, dueDate, extendedDue? }].
  function computeHorizonModel(st, todayISO, taxItems) {
    const today = String(todayISO || "").slice(0, 10);
    const month = today.slice(0, 7);
    const n = daysIn(month);
    const [y, m] = month.split("-").map(Number);
    const items = (taxItems || []).filter(i => i && i.dueDate);
    const deadlines = items.filter(i => i.dueDate.slice(0, 7) === month)
      .map(i => ({ day: Number(i.dueDate.slice(8, 10)), dueDate: i.dueDate, label: i.label }))
      .sort((a, b) => a.day - b.day);
    const next = items.filter(i => i.dueDate >= today).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] || null;
    const locked = String((st && st.lockedThrough) || "");
    const monthEnd = `${month}-${pad2(n)}`;
    const days = [];
    for (let d = 1; d <= n; d++) {
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      days.push({ d, weekend: dow === 0 || dow === 6, isToday: d === Number(today.slice(8, 10)),
        hasDeadline: deadlines.some(x => x.day === d), isMonthEnd: d === n });
    }
    return {
      month, label: monthName(month), today, todayDay: Number(today.slice(8, 10)), daysInMonth: n, days, deadlines,
      nextDeadline: next ? { dueDate: next.dueDate, label: next.label } : null,
      monthEnd, monthLocked: !!locked && locked >= monthEnd, lockedThrough: locked
    };
  }

  // Các kỳ gần nhất (mới trước). closeMonth/closeSummary: tháng đang khóa sổ và tiến độ { done, total }.
  function computePeriodList(st, todayISO, count, closeMonth, closeSummary) {
    const current = String(todayISO || "").slice(0, 7);
    const locked = String((st && st.lockedThrough) || "");
    const out = [];
    const [y, m] = current.split("-").map(Number);
    for (let i = 0; i < (count || 4); i++) {
      const d = new Date(Date.UTC(y, m - 1 - i, 1));
      const month = d.toISOString().slice(0, 7);
      const end = `${month}-${pad2(daysIn(month))}`;
      let status = "unlocked";
      if (locked && locked >= end) status = "locked";
      else if (month === current) status = "open";
      else if (month === closeMonth) status = "closing";
      const row = { month, label: `Tháng ${monthName(month)}`, status };
      if (status === "closing" && closeSummary) row.progress = { done: closeSummary.done, total: closeSummary.total };
      out.push(row);
    }
    return out;
  }

  const STATUS_TEXT = { open: "đang mở", locked: "đã khóa", unlocked: "chưa khóa" };

  /* ----------------------------- Trình duyệt ----------------------------- */

  let closeCache = { key: "", at: 0, month: "", steps: [], summary: null };

  // state.js khai báo `let state` (không gắn vào window): đọc qua tên toàn cục.
  function appState() {
    try { if (typeof state !== "undefined" && state) return state; } catch (_) { /* chưa nạp */ }
    return root.state || null;
  }

  function todayLocalISO() {
    if (typeof root.getLocalDateString === "function") return root.getLocalDateString(new Date());
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function taxItemsAround(todayISO) {
    if (typeof root.buildTaxCalendar !== "function") return [];
    const settings = typeof root.getTaxSettings === "function" ? root.getTaxSettings() : {};
    const y = Number(todayISO.slice(0, 4));
    try { return [...root.buildTaxCalendar(y, settings), ...root.buildTaxCalendar(y + 1, settings)]; } catch (_) { return []; }
  }

  // Tiến độ khóa sổ; tính lại khi số chứng từ / ngày khóa đổi, hoặc sau 60 giây (sửa chứng từ không đổi số lượng).
  function getCloseState(force) {
    const st = appState();
    if (!st || typeof root.computeMonthCloseSteps !== "function") return null;
    const today = todayLocalISO();
    const month = root.pickCloseMonth(st, today);
    const key = `${month}|${(st.vouchers || []).length}|${st.lockedThrough || ""}|${(st.products || []).length}`;
    if (!force && closeCache.key === key && Date.now() - closeCache.at < 60000) return closeCache;
    let steps = [];
    try { steps = root.computeMonthCloseSteps(st, month); } catch (e) { console.warn("[horizon] month close", e); }
    closeCache = { key, at: Date.now(), month, steps, summary: root.summarizeMonthClose(steps) };
    return closeCache;
  }

  function esc(s) {
    return typeof root.escapeHtmlText === "function" ? root.escapeHtmlText(String(s)) : String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  function activeTab() {
    const el = document.querySelector(".sidebar-menu .menu-item.active");
    return el ? el.getAttribute("data-tab") : "dashboard";
  }

  function statusLine(model, close, tab) {
    if (tab === "tax" && model.nextDeadline) return `Hạn gần nhất ${ddmm(model.nextDeadline.dueDate)}: ${model.nextDeadline.label}`;
    if (close && close.summary && close.summary.total) {
      const label = monthName(close.month);
      return close.summary.complete ? `Tháng ${label} đã khóa sổ` : `Khóa sổ tháng ${label}: ${close.summary.done}/${close.summary.total} bước`;
    }
    return model.monthLocked ? "Kỳ này đã khóa sổ" : "Kỳ đang mở";
  }

  function renderHorizonBand() {
    const host = document.getElementById("horizon-band");
    if (!host || !appState()) return;
    const today = todayLocalISO();
    const model = computeHorizonModel(appState(), today, taxItemsAround(today));
    const close = getCloseState(false);
    const n = model.daysInMonth;
    const t = (model.todayDay - 0.5) / n; // 0..1 dọc đường chân trời
    const lift = Math.sin(Math.PI * Math.min(Math.max(t, 0.04), 0.96)); // mặt trời lên cao dần đến giữa tháng
    // Gom hạn theo ngày: một nhãn ngắn mỗi ngày, danh sách đầy đủ trong tooltip. Ngày cuối tháng gộp với mốc khóa sổ.
    const byDay = new Map();
    model.deadlines.forEach(x => { if (!byDay.has(x.day)) byDay.set(x.day, []); byDay.get(x.day).push(x); });
    const lockText = model.monthLocked ? "đã khóa sổ" : "khóa sổ";
    if (!byDay.has(n)) byDay.set(n, []);
    const short = t => (t.length > 34 ? `${t.slice(0, 33)}…` : t);
    const markers = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, list]) => {
      const pos = ((day - 0.5) / n) * 100;
      const side = pos > 62 ? "end" : "start";
      const isEnd = day === n;
      const date = ddmm(`${model.month}-${pad2(day)}`);
      const parts = list.length === 1 ? [short(list[0].label)] : list.length > 1 ? [`${list.length} hạn nộp`] : [];
      if (isEnd) parts.push(lockText);
      const title = [...list.map(x => x.label), ...(isEnd ? [`Khóa sổ ${date}`] : [])].join("; ");
      const kind = list.length ? "horizon-marker-due" : "horizon-marker-lock";
      return `<span class="horizon-marker ${kind} horizon-marker-${side}" style="left:${pos.toFixed(2)}%" title="${esc(title)}">${esc(date)}: ${esc(parts.join(", "))}</span>`;
    });
    const days = model.days.map(d => `<span class="horizon-day${d.weekend ? " is-weekend" : ""}${d.isToday ? " is-today" : ""}${d.hasDeadline ? " is-due" : ""}${d.isMonthEnd ? " is-month-end" : ""}">${d.d}</span>`).join("");
    host.innerHTML = `
      <div class="horizon-title">
        <span class="horizon-month"><b>${model.label.split("/")[0]}</b>/${model.label.split("/")[1]}</span>
        <span class="horizon-sub">${model.monthLocked ? "Kỳ đã khóa" : "Kỳ đang mở"}, hôm nay ${ddmm(model.today)}</span>
      </div>
      <div class="horizon-track" style="--horizon-days:${n}">
        <div class="horizon-sky">
          <span class="horizon-sun" style="left:${(t * 100).toFixed(2)}%;bottom:${(4 + lift * 30).toFixed(1)}px" aria-hidden="true"></span>
          ${markers.join("")}
        </div>
        <div class="horizon-days" aria-hidden="true">${days}</div>
      </div>
      <div class="horizon-status">${esc(statusLine(model, close, activeTab()))}</div>`;
    host.setAttribute("aria-label", `Tháng ${model.label}. ${statusLine(model, close, activeTab())}`);
  }

  function renderPeriodList() {
    const host = document.getElementById("period-list");
    if (!host || !appState()) return;
    const close = getCloseState(false);
    const rows = computePeriodList(appState(), todayLocalISO(), 4, close && close.month, close && close.summary);
    host.innerHTML = `<div class="period-list-label">Kỳ kế toán</div>` + rows.map(r => {
      const pct = r.progress && r.progress.total ? Math.round((r.progress.done / r.progress.total) * 100) : 0;
      const status = r.status === "closing" && r.progress ? `khóa sổ ${r.progress.done}/${r.progress.total}` : STATUS_TEXT[r.status] || "";
      return `<button type="button" class="period-item is-${r.status}" onclick="openAccountingPeriod('${r.month}')" title="Xem Tổng quan ${esc(r.label.toLowerCase())}">
        <span class="period-name">${esc(r.label)}</span><span class="period-status">${esc(status)}</span>
        ${r.status === "closing" ? `<span class="period-progress" aria-hidden="true"><i style="width:${pct}%"></i></span>` : ""}
      </button>`;
    }).join("");
  }

  function renderHorizon() {
    try { renderHorizonBand(); renderPeriodList(); } catch (e) { console.warn("[horizon] render", e); }
  }

  // Bấm một kỳ: Tổng quan lọc đúng tháng đó.
  function openAccountingPeriod(month) {
    if (!/^\d{4}-\d{2}$/.test(month || "")) return;
    const from = `${month}-01`;
    const to = `${month}-${pad2(daysIn(month))}`;
    const set = (id, v) => {
      if (typeof root.rdpSetInput === "function") root.rdpSetInput(id, v);
      else { const el = document.getElementById(id); if (el) el.value = v; }
    };
    set("search-dashboard-from", from);
    set("search-dashboard-to", to);
    if (typeof root.switchTab === "function") root.switchTab("dashboard");
    if (typeof root.renderDashboard === "function") root.renderDashboard();
  }

  function invalidateHorizon() { closeCache.key = ""; renderHorizon(); }

  const api = { computeHorizonModel, computePeriodList };
  Object.assign(root, api, { renderHorizon, renderHorizonBand, renderPeriodList, openAccountingPeriod, invalidateHorizon, getMonthCloseState: getCloseState });
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (typeof document !== "undefined") {
    const start = () => { renderHorizon(); setInterval(renderHorizon, 60000); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }
})(typeof window !== "undefined" ? window : globalThis);
