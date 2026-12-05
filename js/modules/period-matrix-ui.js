/* ==========================================================================
   LỊCH KỲ (giao diện) — vẽ lưới việc × kỳ của js/core/period-matrix.js vào
   một hộp .pm-host. Một hàm vẽ dùng chung cho cả 4 tab.
   ========================================================================== */
(function (root) {
  "use strict";

  const esc = s => (typeof root.escapeHtmlText === "function" ? root.escapeHtmlText(s) : String(s == null ? "" : s));
  const attr = s => (typeof root.escapeHtmlAttr === "function" ? root.escapeHtmlAttr(s) : String(s == null ? "" : s));

  const PM_TITLES = {
    reports: "Lịch kỳ sổ sách",
    tax: "Lịch kỳ thuế và báo cáo tài chính",
    assets: "Lịch kỳ tài sản và dự phòng",
    payroll: "Lịch kỳ tiền lương"
  };
  const PM_SUB = "Bấm một dòng hoặc một ô để mở đúng tài liệu của kỳ đó ở dưới. "
    + "Hạn nộp lấy từ lịch hạn nộp thuế; phần mềm chưa lưu trạng thái đã nộp tờ khai.";
  const PM_LEGEND = [["done", "Xong"], ["todo", "Cần làm"], ["warn", "Cần xem"], ["na", "Không phát sinh"], ["future", "Chưa đến kỳ"]];

  function yearRange(model) {
    if (typeof root.periodMatrixYears !== "function") return { min: model.year, max: model.year };
    const today = typeof root.getLocalDateString === "function" ? root.getLocalDateString() : new Date().toISOString().slice(0, 10);
    const range = root.periodMatrixYears(root.state, today);
    // Năm đang xem luôn nằm trong khoảng, kể cả khi người dùng đã bước ra ngoài sổ.
    return { min: Math.min(range.min, model.year), max: Math.max(range.max, model.year) };
  }

  function headHtml(model) {
    const { min, max } = yearRange(model);
    const step = (dir, year, label, disabled) => `<button type="button" class="pm-step" data-pm-step="${dir}" data-pm-year="${year}"
      aria-label="${attr(label)}"${disabled ? " disabled" : ""}>${dir === "prev" ? "‹" : "›"}</button>`;
    return `<header class="pm-head">
      <div><h3 class="pm-title">${esc(PM_TITLES[model.tab] || "Lịch kỳ")}</h3><p class="pm-sub">${esc(PM_SUB)}</p></div>
      <div class="pm-years">${step("prev", model.year - 1, `Năm ${model.year - 1}`, model.year <= min)}<b>${esc(model.year)}</b>${step("next", model.year + 1, `Năm ${model.year + 1}`, model.year >= max)}</div>
    </header>`;
  }

  function gridHtml(model, sel) {
    const cols = Array.from({ length: 12 }, (_, i) => `<th scope="col">${i + 1}</th>`).join("");
    const body = model.rows.map(row => {
      const rowOn = sel.rowKey === row.key;
      const cells = row.cells.map((cell, i) => {
        const on = rowOn && sel.index === i;
        return `<td colspan="${cell.span}"><button type="button" class="pm-cell pm-${cell.status}${on ? " is-sel" : ""}"
          data-pm-row="${attr(row.key)}" data-pm-cell="${i}" aria-pressed="${on ? "true" : "false"}"
          title="${attr(cell.title)}"><span>${esc(cell.label)}</span></button></td>`;
      }).join("");
      return `<tr><th scope="row" class="pm-rowhead"><button type="button" class="pm-row${rowOn ? " is-sel" : ""}"
        data-pm-row="${attr(row.key)}" aria-pressed="${rowOn ? "true" : "false"}">${esc(row.label)}</button></th>${cells}</tr>`;
    }).join("");
    return `<div class="pm-scroll"><table class="pm-grid">
      <thead><tr><td class="pm-corner"></td>${cols}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  const legendHtml = () => `<ul class="pm-legend">${PM_LEGEND
    .map(([key, label]) => `<li><span class="pm-chip pm-${key}"></span>${esc(label)}</li>`).join("")}</ul>`;

  // Nút đang có con trỏ bàn phím biến mất khi vẽ lại; trả tiêu điểm về đúng nút đó.
  function keepFocus(hostEl) {
    const active = typeof document !== "undefined" && document.activeElement;
    if (!active || !hostEl.contains(active) || !active.dataset) return () => {};
    const { pmRow, pmCell, pmStep } = active.dataset;
    return () => {
      const query = pmStep ? `[data-pm-step="${pmStep}"]`
        : pmCell === undefined ? `.pm-row[data-pm-row="${pmRow}"]`
          : `.pm-cell[data-pm-row="${pmRow}"][data-pm-cell="${pmCell}"]`;
      const el = hostEl.querySelector(query);
      if (el && !el.disabled) el.focus();
    };
  }

  function bind(hostEl) {
    if (hostEl.pmBound) return;
    hostEl.pmBound = true;
    hostEl.addEventListener("click", ev => {
      const btn = ev.target && ev.target.closest && ev.target.closest("button[data-pm-row], button[data-pm-year]");
      if (!btn || !hostEl.contains(btn) || typeof hostEl.pmPick !== "function") return;
      if (btn.dataset.pmYear) hostEl.pmPick({ type: "year", year: Number(btn.dataset.pmYear) });
      else hostEl.pmPick({ type: btn.dataset.pmCell === undefined ? "row" : "cell", rowKey: btn.dataset.pmRow, index: Number(btn.dataset.pmCell) });
    });
  }

  // selected: { rowKey, index }. onPick nhận { type: "cell"|"row"|"year", rowKey, index, year }.
  function renderPeriodMatrix(hostEl, model, selected, onPick) {
    if (!hostEl || !model) return;
    const sel = selected || {};
    const restore = keepFocus(hostEl);
    hostEl.pmPick = onPick;
    hostEl.innerHTML = `<section class="pm-card" aria-label="${attr(PM_TITLES[model.tab] || "Lịch kỳ")}">
      ${headHtml(model)}${gridHtml(model, sel)}${legendHtml()}</section><p class="pm-empty" hidden></p>`;
    bind(hostEl);
    restore();
  }

  root.renderPeriodMatrix = renderPeriodMatrix;
  root.PERIOD_MATRIX_TITLES = PM_TITLES;
})(typeof window !== "undefined" ? window : globalThis);
