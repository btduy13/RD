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

  // `state`, `taxUi`, `payrollUi`, `provisionUi` khai bằng let/const ở đầu script nên nằm ở
  // phạm vi toàn cục từ vựng, không phải thuộc tính của window: phải gọi bằng tên trần.
  const pmBooks = () => (typeof state === "undefined" ? null : state);
  const pmToday = () => (typeof getLocalDateString === "function" ? getLocalDateString() : new Date().toISOString().slice(0, 10));

  function yearRange(model) {
    if (typeof root.periodMatrixYears !== "function" || !pmBooks()) return { min: model.year, max: model.year };
    const today = pmToday();
    const range = root.periodMatrixYears(pmBooks(), today);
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

  /* ------------------------- Gắn lưới vào từng tab ------------------------- */

  // Lựa chọn giữ trong bộ nhớ phiên làm việc, mỗi tab một dòng và một kỳ.
  const PM_UI = {};
  let pmBusy = false; // đang mở tài liệu: bỏ qua yêu cầu vẽ lại do chính nó gây ra
  let pmHooked = false;

  const pmHost = tab => (typeof document === "undefined" ? null : document.getElementById(`pm-${tab}`));
  const pmSection = tab => (typeof document === "undefined" ? null : document.getElementById(`view-${tab}`));

  function pmUi(tab) {
    if (!PM_UI[tab]) PM_UI[tab] = { year: Number(pmToday().slice(0, 4)), rowKey: "", index: 0 };
    return PM_UI[tab];
  }

  // Kỳ mở sẵn của một dòng: kỳ còn việc đầu tiên; không có việc thì kỳ chứa hôm nay, năm đã
  // qua thì kỳ cuối. Không bao giờ rơi về tháng 1, vì kỳ này cũng là kỳ các nút ghi sổ sẽ dùng.
  function pmPickIndex(row) {
    const todo = row.cells.findIndex(c => c.status === "todo");
    if (todo >= 0) return todo;
    const today = pmToday();
    const now = row.cells.findIndex(c => c.from <= today && today <= c.to);
    if (now >= 0) return now;
    return today > row.cells[row.cells.length - 1].to ? row.cells.length - 1 : 0;
  }

  // Mở ở dòng đầu tiên còn việc cần làm. Tab Thuế mở ở tờ khai GTGT: kết chuyển là việc cộng dồn,
  // sổ chưa kết chuyển lần nào sẽ đỏ mọi quý và che mất việc chính của tab là kê khai.
  const PM_DEFAULT_ROW = { tax: "vat" };
  function pmDefault(model) {
    const row = model.rows.find(r => r.key === PM_DEFAULT_ROW[model.tab])
      || model.rows.find(r => r.cells.some(c => c.status === "todo")) || model.rows[0];
    return row ? { rowKey: row.key, index: pmPickIndex(row) } : null;
  }

  function pmSettle(tab, model) {
    const ui = pmUi(tab);
    const row = model.rows.find(r => r.key === ui.rowKey);
    if (!row) Object.assign(ui, pmDefault(model) || { rowKey: "", index: 0 });
    else if (!(ui.index >= 0 && ui.index < row.cells.length)) ui.index = pmPickIndex(row); // grain đổi theo cài đặt thuế
    return model.rows.find(r => r.key === ui.rowKey) || null;
  }

  // Chỉ hiện tài liệu của dòng đang chọn (CSS đọc data-pm-show), rồi đưa tài liệu về đúng kỳ.
  function pmApply(tab, model, row) {
    const section = pmSection(tab);
    if (!section || !row) return;
    section.setAttribute("data-pm-show", row.key);
    const cell = row.cells[pmUi(tab).index] || row.cells[0];
    const open = PM_OPEN[tab];
    if (!open || !cell) return;
    pmBusy = true;
    try { open(row, cell, model); } catch (err) { console.error("[LịchKỳ] Không mở được tài liệu:", err); } finally { pmBusy = false; }
  }

  // Dòng đang chọn có thể không vẽ ra gì (sổ cân, tháng không có việc): nói rõ thay vì để trống.
  // Tab chỉ vẽ một tài liệu sẵn (Thuế) không gắn data-pm, luôn có nội dung nên không cần lời nhắn.
  function pmNote(tab, row, cell) {
    const host = pmHost(tab), section = pmSection(tab);
    const note = host && host.querySelector(".pm-empty");
    if (!note || !section || !row) return;
    if (!section.querySelector("[data-pm]")) { note.hidden = true; return; }
    const shown = [].slice.call(section.querySelectorAll(`[data-pm~="${row.key}"]`))
      .some(el => el.children.length > 0 || el.textContent.trim() !== "");
    note.textContent = cell ? cell.title : "";
    note.hidden = shown || !cell;
  }

  function pmDraw(tab, model, row) {
    const ui = pmUi(tab);
    renderPeriodMatrix(pmHost(tab), model, ui, pick => pmOnPick(tab, pick));
    pmNote(tab, row, row && row.cells[ui.index]);
  }

  // Vẽ lại lưới theo số liệu mới, giữ nguyên lựa chọn và không mở lại tài liệu.
  function pmRefresh(tab) {
    const host = pmHost(tab), ui = PM_UI[tab];
    if (pmBusy || !host || !ui || !ui.rowKey || !host.firstChild) return;
    const model = root.buildPeriodMatrix(tab, pmBooks(), ui.year, pmToday());
    pmDraw(tab, model, pmSettle(tab, model));
  }

  // Mở tài liệu của lựa chọn hiện tại rồi vẽ lại lưới. ui.index === -1: để pmSettle chọn kỳ.
  function pmOpenSelected(tab) {
    const ui = pmUi(tab);
    const model = root.buildPeriodMatrix(tab, pmBooks(), ui.year, pmToday());
    const row = pmSettle(tab, model);
    pmApply(tab, model, row);
    pmDraw(tab, model, row);
  }

  function pmOnPick(tab, pick) {
    const ui = pmUi(tab);
    if (pick.type === "year") ui.year = pick.year;
    else if (pick.type === "cell") { ui.rowKey = pick.rowKey; ui.index = pick.index; }
    else { ui.rowKey = pick.rowKey; ui.index = -1; } // bấm cả dòng: về kỳ mở sẵn của dòng
    pmOpenSelected(tab);
  }

  // Vào thẳng một tài liệu từ nơi khác: hàng đợi Tổng quan, bước khóa sổ, tab con tài sản,
  // ô chọn loại báo cáo. Không có lối này thì CSS vẫn ẩn đúng thẻ người dùng vừa mở.
  function selectPeriodMatrixRow(tab, rowKey) {
    const ui = PM_UI[tab];
    if (pmBusy || !rowKey || !pmHost(tab) || !pmBooks()) return;
    if (!ui || !ui.ready) { pmUi(tab).rowKey = rowKey; pmUi(tab).index = -1; return; } // lần mở đầu sẽ dùng dòng này
    if (ui.rowKey !== rowKey) { ui.rowKey = rowKey; ui.index = -1; }
    pmOpenSelected(tab);
  }

  function renderPeriodMatrixTab(tab) {
    const host = pmHost(tab);
    if (!host || typeof root.buildPeriodMatrix !== "function" || !pmBooks()) return;
    const ui = pmUi(tab);
    const model = root.buildPeriodMatrix(tab, pmBooks(), ui.year, pmToday());
    const row = pmSettle(tab, model);
    // Chỉ mở tài liệu ở lần đầu vào tab. Các lượt vẽ sau (ghi sổ, refreshUI) không được đè lên
    // loại báo cáo hay kỳ mà người dùng vừa chọn trên thanh công cụ của phân hệ.
    if (!ui.ready) { ui.ready = true; pmApply(tab, model, row); }
    else if (row && pmSection(tab)) pmSection(tab).setAttribute("data-pm-show", row.key);
    pmDraw(tab, model, row);
  }

  /* --------------- Mở đúng tài liệu của kỳ đã chọn, theo từng tab --------------- */

  const pmMonth = cell => String(cell.from).slice(0, 7);
  const pmQuarter = cell => Math.ceil(Number(String(cell.from).slice(5, 7)) / 3);

  const PM_OPEN = {
    reports(row, cell) {
      if (row.key === "opening") {
        if (typeof root.renderOpeningBalancePlugBanner === "function") root.renderOpeningBalancePlugBanner();
        return;
      }
      const select = typeof document !== "undefined" && document.getElementById("select-report-type");
      // Sổ NKC lọc đúng tháng của ô; Sổ Cái và Bảng cân đối phát sinh chưa lọc theo kỳ.
      if (row.key === "journal" && typeof root.setReportJournalMonth === "function") root.setReportJournalMonth(pmMonth(cell), false);
      if (!select || select.value === row.key) {
        if (row.key === "journal" && typeof root.generateReport === "function") root.generateReport();
        return;
      }
      select.value = row.key;
      if (typeof root.handleReportTypeChange === "function") root.handleReportTypeChange();
    },

    // "Kết chuyển cuối kỳ" không phải một báo cáo: mở Kết quả kinh doanh của kỳ đó, vì nút
    // Kết chuyển trên thanh công cụ ghi sổ đúng kỳ đang chọn.
    tax(row, cell, model) {
      if (typeof taxUi === "undefined" || typeof root.renderTaxTab !== "function") return;
      const report = { close: "b02", vat: "vat01", cit: "cit", bctc: "b01" }[row.key];
      const before = `${taxUi.report}|${taxUi.kind}|${taxUi.n}|${taxUi.year}`;
      if (report) taxUi.report = report;
      taxUi.kind = row.grain;
      taxUi.n = row.grain === "year" ? 1 : row.grain === "quarter" ? pmQuarter(cell) : Number(pmMonth(cell).slice(5, 7));
      taxUi.year = model.year;
      // Lập lại một báo cáo tài chính không rẻ: chỉ vẽ khi thực sự đổi kỳ hoặc đổi báo cáo.
      if (`${taxUi.report}|${taxUi.kind}|${taxUi.n}|${taxUi.year}` !== before) root.renderTaxTab();
    },

    assets(row, cell, model) {
      if (typeof root.setAssetsView === "function") root.setAssetsView(row.key === "prov" ? "provisions" : "assets");
      if (row.key === "prov") {
        // Dự phòng lập tại ngày cuối năm; năm chưa hết thì để nguyên ngày phân hệ đang dùng,
        // vì ngày này là ngày của phiếu kế toán sẽ lập.
        const date = `${model.year}-12-31`;
        if (typeof provisionUi === "undefined" || date > pmToday() || provisionUi.date === date) return;
        provisionUi.date = date;
        if (typeof root.renderProvisionsTab === "function") root.renderProvisionsTab();
        return;
      }
      // "Chứng từ chờ vào sổ" liệt kê mọi năm nên không có kỳ để đặt. Chỉ dòng khấu hao đổi
      // tháng, vì tháng này cũng là tháng nút "Trích khấu hao" sẽ ghi sổ.
      if (row.key !== "dep" || !root.fixedAssetsUi) return;
      const month = pmMonth(cell);
      if (root.fixedAssetsUi.runMonth === month) return;
      root.fixedAssetsUi.runMonth = month;
      if (typeof root.renderFixedAssetsTab === "function") root.renderFixedAssetsTab();
    },

    payroll(row, cell, model) {
      if (typeof payrollUi === "undefined" || typeof root.renderPayrollTab !== "function") return;
      if (row.key === "sheet") {
        if (payrollUi.period === pmMonth(cell)) return;
        payrollUi.period = pmMonth(cell);
      } else if (row.key === "pit") {
        const quarter = `${model.year}-Q${pmQuarter(cell)}`;
        if (payrollUi.quarter === quarter) return;
        payrollUi.quarter = quarter;
      } else if (row.key === "pitYear") {
        if (payrollUi.year === String(model.year)) return;
        payrollUi.year = String(model.year);
      } else return; // "Chi lương chưa trích" đã là ma trận tháng, không có kỳ để đặt
      root.renderPayrollTab();
    }
  };

  // Các phân hệ vẽ lại ngay sau khi ghi sổ, không đi qua renderTabIfNeeded; bám vào đó
  // để ô trong lưới không còn nói số cũ.
  const PM_REFRESH_HOOKS = {
    renderPayrollTab: "payroll", renderPayrollAccrualBlock: "payroll",
    renderFixedAssetsTab: "assets", renderProvisionsTab: "assets",
    renderOpeningBalancePlugBanner: "reports"
  };

  // Lối vào thẳng một tài liệu, không đi qua lưới: hàng đợi Tổng quan (runDashboardAction),
  // bước khóa sổ, thanh tab con tài sản, ô chọn loại báo cáo. row() trả [tab, dòng]; dòng null
  // nghĩa là giữ nguyên lựa chọn. Hai hàm open* biết trước dòng nên chọn TRƯỚC khi chúng chạy,
  // để switchTab vẽ đúng thẻ và bfScrollTo cuộn tới một thẻ đang hiện.
  const PM_SELECT_HOOKS = {
    openOpeningBalancePlug: { before: true, row: () => ["reports", "opening"] },
    openPayrollAccrualFixes: { before: true, row: () => ["payroll", "accrual"] },
    handleReportTypeChange: {
      row() {
        const select = typeof document !== "undefined" && document.getElementById("select-report-type");
        const key = select && select.value;
        return ["reports", ["journal", "ledger", "balance"].indexOf(key) >= 0 ? key : null];
      }
    },
    setAssetsView: {
      row() {
        const view = typeof root.getAssetsView === "function" ? root.getAssetsView() : "assets";
        if (view === "provisions") return ["assets", "prov"];
        const ui = PM_UI.assets;
        return ["assets", !ui || !ui.rowKey || ui.rowKey === "prov" ? "dep" : null];
      }
    }
  };

  function pmWrap(name, side) {
    const original = root[name];
    if (typeof original !== "function" || original.pmWrapped) return;
    const run = fn => { try { fn(); } catch (err) { console.error("[LịchKỳ] Không cập nhật được lưới:", err); } };
    const wrapped = function () {
      if (side.before) run(side.before);
      const out = original.apply(this, arguments);
      if (side.after) run(side.after);
      return out;
    };
    wrapped.pmWrapped = true;
    root[name] = wrapped;
  }

  // Bọc ngay khi nạp xong: hàng đợi Tổng quan gọi window[tên]() và người dùng mở app ở
  // tab Tổng quan, nên chờ đến lần vẽ lưới đầu tiên là muộn mất một lần bấm.
  function pmInstallHooks() {
    if (pmHooked) return;
    pmHooked = true;
    Object.keys(PM_REFRESH_HOOKS).forEach(name => pmWrap(name, { after: () => pmRefresh(PM_REFRESH_HOOKS[name]) }));
    Object.keys(PM_SELECT_HOOKS).forEach(name => {
      const hook = PM_SELECT_HOOKS[name];
      const select = () => {
        if (pmBusy) return; // chính lưới vừa gọi hàm này
        const [tab, rowKey] = hook.row() || [];
        if (tab && rowKey) selectPeriodMatrixRow(tab, rowKey);
      };
      pmWrap(name, hook.before ? { before: select } : { after: select });
    });
  }

  root.renderPeriodMatrix = renderPeriodMatrix;
  root.renderPeriodMatrixTab = renderPeriodMatrixTab;
  root.selectPeriodMatrixRow = selectPeriodMatrixRow;
  root.PERIOD_MATRIX_TITLES = PM_TITLES;
  // Mọi phân hệ được bọc đều nạp trước file này (xem thứ tự thẻ script trong index.html).
  pmInstallHooks();
})(typeof window !== "undefined" ? window : globalThis);
