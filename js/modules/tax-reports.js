/* ==========================================================================
   THUẾ & BÁO CÁO TÀI CHÍNH — tab "Thuế & BCTC" (<div id="tax-reports-root">)
   Hàm tính toán thuần (tham số st = state, không DOM) ở js/core/tax-reports-core.js; file này là phần DOM.
   Căn cứ: reports/Luật thuế kế toán Việt Nam 2026.md; research_notes/Luật thuế kế toán Việt Nam 2026/
   thue_gtgt_hoa_don.md (chỉ tiêu 01/GTGT), che_do_ke_toan_tt99_tt133.md (mã số B01/B02).
   ========================================================================== */

/* ==========================================================================
   GIAO DIỆN (DOM) — renderTaxTab() do ui-framework gọi khi mở tab "tax"
   ========================================================================== */
const TR_CELL = "border:1px solid #000; padding:5px; color:#000;";
const TR_REPORTS = { list: "Bảng kê hóa đơn bán ra, mua vào", vat01: "Tờ khai thuế GTGT 01/GTGT", cit: "Thuế TNDN tạm tính", b01: "Báo cáo tình hình tài chính", b02: "Báo cáo kết quả hoạt động kinh doanh",
  b03: "Báo cáo lưu chuyển tiền tệ", f01: "Bảng cân đối tài khoản (F01-DNN)", b09: "Thuyết minh báo cáo tài chính" };
const TR_STATEMENTS = ["b01", "b02", "b03", "f01", "b09"];

const taxUi = (() => {
  const now = new Date();
  return { kind: "quarter", year: now.getFullYear(), n: Math.floor(now.getMonth() / 3) + 1, report: "vat01" };
})();

function trTable(head, body, size = 12) {
  return `<table class="data-table" style="width:100%; font-family:'Times New Roman', serif; border:1px solid #000; border-collapse:collapse; font-size:${size}px;">
    <thead><tr style="background-color:#f3f4f6;">${head.map(h => `<th style="${TR_CELL}">${escapeReportText(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`;
}
const trRow = (cells, bold) => `<tr${bold ? ' style="font-weight:bold;"' : ""}>${cells.map(c => `<td style="${TR_CELL}${c.num ? " text-align:right;" : ""}">${c.num ? trMoney(c.v) : escapeReportText(c.v)}</td>`).join("")}</tr>`;
const trNotes = list => (list || []).map(n => `<p style="font-style:italic; font-size:11px; color:#444;">${escapeReportText(n)}</p>`).join("");
const trWarn = list => (list || []).map(w => `<p style="color:#b91c1c; font-size:12px;">⚠ ${escapeReportText(w)}</p>`).join("");

function trHeader(st, title, sub) {
  return `<div style="font-family:'Times New Roman', serif; color:#000; font-size:12px;">${escapeReportText(st.companyName || "")}${st.taxCode ? ` — MST: ${escapeReportText(st.taxCode)}` : ""}</div>
    <div style="text-align:center; font-family:'Times New Roman', serif; color:#000; margin:12px 0 16px;">
      <h2 style="font-size:18px; font-weight:bold; text-transform:uppercase;">${escapeReportText(title)}</h2>
      <p style="font-style:italic; font-size:13px;">${escapeReportText(sub)}</p></div>`;
}

function renderVatListHTML(st, p) {
  const list = buildVatInvoiceList(st, p.from, p.to);
  const side = (key, title) => {
    const groups = list[key].groups;
    let body = "";
    Object.keys(groups).sort().forEach(rate => {
      body += trRow([{ v: `Nhóm thuế suất: ${/^\d+$/.test(rate) ? rate + "%" : rate}` }], true).replace("<td ", '<td colspan="9" ');
      groups[rate].rows.forEach(r => {
        body += trRow([{ v: r.id }, { v: [r.invoiceForm, r.invoiceSymbol].filter(Boolean).join(" ") }, { v: r.invoiceNo }, { v: r.invoiceDate || r.date },
          { v: r.partnerName }, { v: r.taxCode }, { v: r.base, num: true }, { v: r.tax, num: true }, { v: r.nonDeductible ? "Không được khấu trừ (tiền mặt ≥ ngưỡng)" : "" }]);
      });
      body += trRow([{ v: "" }, { v: "" }, { v: "" }, { v: "" }, { v: "Cộng nhóm" }, { v: "" }, { v: groups[rate].base, num: true }, { v: groups[rate].tax, num: true }, { v: "" }], true);
    });
    if (!body) body = `<tr><td colspan="9" style="${TR_CELL} text-align:center;">Không có hóa đơn trong kỳ.</td></tr>`;
    else body += trRow([{ v: "" }, { v: "" }, { v: "" }, { v: "" }, { v: "TỔNG CỘNG" }, { v: "" }, { v: list[key].base, num: true }, { v: list[key].tax, num: true }, { v: "" }], true);
    return `<h3 style="font-size:15px; margin:14px 0 6px;">${escapeReportText(title)}</h3>` +
      trTable(["Chứng từ", "Mẫu số, ký hiệu", "Số HĐ", "Ngày HĐ", "Người mua/bán", "MST", "Doanh số chưa thuế", "Thuế GTGT", "Ghi chú"], body, 11);
  };
  return trHeader(st, "Bảng kê hóa đơn hàng hóa, dịch vụ bán ra và mua vào", `Kỳ: ${p.label} (${trDmy(p.from)} – ${trDmy(p.to)})`) +
    side("sales", "1. Hàng hóa, dịch vụ bán ra") + side("purchase", "2. Hàng hóa, dịch vụ mua vào");
}

function trVatInputsKey(p) { return `${p.kind}-${p.year}-${p.n}`; }

function renderVat01HTML(st, p, inputs) {
  const res = computeVat01(st, p.from, p.to, inputs);
  const v = res.values, tt89 = res.version === "TT89";
  const editable = k => `<input type="number" class="form-control" style="width:160px; text-align:right;" value="${trRound(v[k])}" aria-label="Chỉ tiêu [${k}]" onchange="setTaxInput('${k}', this.value)">`;
  const line = (code, name, k2) => `<tr><td style="${TR_CELL}">${escapeReportText(name)}</td><td style="${TR_CELL} text-align:center;">[${code}]</td><td style="${TR_CELL} text-align:right;">${["22", "32b", "34a", "37", "38", "39a", "40b", "42"].includes(code) ? editable(code) : trMoney(v[code])}</td>${k2 ? `<td style="${TR_CELL} text-align:center;">[${k2}]</td><td style="${TR_CELL} text-align:right;">${trMoney(v[k2])}</td>` : `<td style="${TR_CELL}"></td><td style="${TR_CELL}"></td>`}</tr>`;
  const body = [
    `<tr><td style="${TR_CELL}">Không phát sinh hoạt động mua, bán trong kỳ</td><td style="${TR_CELL} text-align:center;">[21]</td><td style="${TR_CELL} text-align:right;">${v["21"] ? "☒" : "☐"}</td><td style="${TR_CELL}"></td><td style="${TR_CELL}"></td></tr>`,
    line("22", "Thuế GTGT còn được khấu trừ kỳ trước chuyển sang"),
    line("23", "Giá trị và thuế GTGT của hàng hóa, dịch vụ mua vào", "24"),
    line("23a", "Trong đó: hàng hóa, dịch vụ nhập khẩu", "24a"),
    line("25", "Thuế GTGT của hàng hóa, dịch vụ mua vào được khấu trừ kỳ này"),
    line("26", "Hàng hóa, dịch vụ bán ra không chịu thuế GTGT"),
    line("27", tt89 ? "Hàng hóa, dịch vụ bán ra chịu thuế GTGT ([27]=[29]+[30]+[32]+[32a]−[32b]; [28]=[31]+[33])" : "Hàng hóa, dịch vụ bán ra chịu thuế GTGT ([27]=[29]+[30]+[32]+[32a]; [28]=[31]+[33])", "28"),
    line("29", "a) Thuế suất 0%"),
    line("30", "b) Thuế suất 5%", "31"),
    line("32", "c) Thuế suất 10% (gồm doanh số 8% theo NĐ 174)", "33"),
    line("32a", "d) Hàng hóa, dịch vụ bán ra không phải kê khai, tính nộp thuế GTGT"),
    ...(tt89 ? [line("32b", "đ) Doanh thu không tính vào giá tính thuế GTGT")] : []),
    ...(tt89 ? [line("34a", "Doanh thu ngoài phạm vi điều chỉnh của Luật Thuế GTGT")] : []),
    line("34", tt89 ? "Tổng doanh thu và thuế GTGT ([34]=[26]+[27]+[34a]; [35]=[28])" : "Tổng doanh thu và thuế GTGT ([34]=[26]+[27]; [35]=[28])", "35"),
    line("36", "Thuế GTGT phát sinh trong kỳ ([36]=[35]−[25])"),
    line("37", "Điều chỉnh giảm thuế GTGT còn được khấu trừ của các kỳ trước"),
    line("38", "Điều chỉnh tăng thuế GTGT còn được khấu trừ của các kỳ trước"),
    line("39a", "Thuế GTGT nhận bàn giao được khấu trừ"),
    line("40a", "Thuế GTGT phải nộp của hoạt động SXKD ([40a]=[36]−[22]+[37]−[38]−[39a] ≥ 0)"),
    line("40b", "Thuế GTGT mua vào của dự án đầu tư được bù trừ"),
    line("40", "Thuế GTGT còn phải nộp trong kỳ ([40]=[40a]−[40b])"),
    line("41", "Thuế GTGT chưa khấu trừ hết kỳ này (≤ 0)"),
    line("42", "Thuế GTGT đề nghị hoàn"),
    line("43", "Thuế GTGT còn được khấu trừ chuyển kỳ sau ([43]=[41]−[42])")
  ].join("");
  const app = buildVatReductionAppendix(st, p.from, p.to);
  const appBody = app.rows.map((r, i) => trRow([{ v: i + 1 }, { v: r.name }, { v: r.base, num: true }, { v: r.baseRate + "%" }, { v: r.rate + "%" }, { v: r.reduction, num: true }])).join("")
    + trRow([{ v: "" }, { v: "Tổng cộng" }, { v: app.base, num: true }, { v: "" }, { v: "" }, { v: app.reduction, num: true }], true);
  return trHeader(st, "Tờ khai thuế giá trị gia tăng (Mẫu 01/GTGT)",
    `Kỳ tính thuế: ${p.label} — Mẫu theo ${tt89 ? "Thông tư 89/2026/TT-BTC" : "Thông tư 80/2021/TT-BTC"} — Đơn vị tiền: đồng Việt Nam`) +
    trWarn(res.warnings) + trTable(["Chỉ tiêu", "Mã", "Giá trị HHDV", "Mã", "Thuế GTGT"], body) +
    `<h3 style="font-size:15px; margin:18px 0 6px;">Phụ lục giảm thuế GTGT (Mẫu số 01, Phụ lục III Nghị định 174/2025/NĐ-CP)</h3>` + trWarn(app.warnings) +
    (app.rows.length ? trTable(["STT", "Tên hàng hóa, dịch vụ", "Giá trị HHDV chưa có thuế GTGT", "Thuế suất theo quy định", "Thuế suất sau giảm", "Thuế GTGT được giảm"], appBody)
      : `<p style="font-size:12px;">Không có doanh số thuế suất 8% trong kỳ.</p>`);
}

function renderCitHTML(st, p) {
  const q = p.kind === "quarter" ? p.n : p.kind === "month" ? Math.ceil(p.n / 3) : 4;
  const est = computeCitEstimate(st, p.year, q);
  const body = est.quarters.map(r => trRow([{ v: `Quý ${r.q}` }, { v: r.revenue, num: true }, { v: r.profit, num: true }, { v: r.gross, num: true },
    { v: r.reduction, num: true }, { v: r.taxYtd, num: true }, { v: r.amount, num: true }, { v: r.booked, num: true }], r.q === q)).join("");
  const red = est.reductionRule;
  const override = est.prevRevenueOverride ? trRound(est.prevRevenue) : "";
  return trHeader(st, "Thuế thu nhập doanh nghiệp tạm tính", `Năm ${est.year} — đang chọn quý ${q}`) + trWarn(est.warnings) +
    `<label style="font-size:13px;">Doanh thu năm ${est.year - 1} nhập tay (bỏ trống = lấy từ sổ):
      <input type="number" min="0" class="form-control" style="display:inline-block; width:180px; text-align:right;" value="${override}" aria-label="Doanh thu năm ${est.year - 1}" onchange="setCitPrevRevenue(this.value)"></label>` +
    `<div style="font-family:'Times New Roman', serif; font-size:13px; color:#000; line-height:1.6;">
      Doanh thu năm ${est.year - 1} để xét thuế suất (${est.prevRevenueOverride ? "nhập tay" : "(511 − 521) + 515 + 711"}): <b>${trMoney(est.prevRevenue)}</b> → thuế suất <b>${est.rate}%</b>
      <i>(${escapeReportText(est.rateRule ? est.rateRule.ref : "không có quy tắc — dùng 20%")})</i><br>
      Giảm thuế: ${red ? `${red.value.percent}% nếu doanh thu năm ${est.year} ≤ ${trMoney(red.value.maxRevenue)} <i>(${escapeReportText(red.ref)})</i>` : "không áp dụng cho năm này"}<br>
      Thu nhập tính thuế tạm tính = lợi nhuận kế toán trước thuế lũy kế (chưa điều chỉnh chi phí không được trừ, chưa chuyển lỗ).</div>` +
    trTable(["Lũy kế đến", "Doanh thu", "Lợi nhuận trước thuế", "Thuế theo thuế suất", "Số được giảm", "Thuế lũy kế", "Phải tạm nộp quý", "Đã ghi sổ (3334)"], body) +
    `<p style="font-family:'Times New Roman', serif; font-size:13px; margin-top:10px;">Kiểm tra 80% (NĐ 252/2026 Điều 24): ước thuế cả năm <b>${trMoney(est.annual)}</b>,
      tổng đã trích tạm tính (TK 3334) 4 quý <b>${trMoney(est.provisionalTotal)}</b>, mức tối thiểu 80% <b>${trMoney(est.required80)}</b> —
      ${est.meets80 ? "<b style=\"color:#15803d\">Đạt</b>" : `<b style="color:#b91c1c">Thiếu ${trMoney(est.shortfall)}</b> (tiền chậm nộp tính từ ngày sau hạn tạm nộp quý 4)`}</p>`;
}

function renderStatementHTML(st, rep, title, sub) {
  const body = rep.rows.map(r => trRow([{ v: r.name }, { v: r.code }, { v: r.value, num: true }], !!r.formula || ["10", "20", "30", "40", "50", "60"].includes(r.code))).join("")
    + (rep.unmapped || []).map(u => trRow([{ v: `TK chưa phân loại — TK ${u.code} (${u.net > 0 ? "dư Nợ" : "dư Có"}, chưa cộng vào tổng)` }, { v: "" }, { v: Math.abs(u.net), num: true }])).join("");
  const ok = (good, text) => `<p style="font-size:12px; color:${good ? "#15803d" : "#b91c1c"};">${text}</p>`;
  const check = rep.form.startsWith("B01") ? ok(rep.balanced, rep.balanced ? "Tổng tài sản bằng tổng nguồn vốn." : `Lệch: tổng tài sản ${trMoney(rep.totalAssets)} ≠ tổng nguồn vốn ${trMoney(rep.totalSources)}`)
    : rep.form.startsWith("B03") ? ok(rep.reconciled, `Kiểm tra: tiền đầu kỳ ${trMoney(rep.opening)} + lưu chuyển thuần ${trMoney(rep.netFlow)} = ${trMoney(rep.opening + rep.netFlow)}; số dư 111+112+113 cuối kỳ trên sổ cái ${trMoney(rep.closing)} — ${rep.reconciled ? "khớp" : "LỆCH"}.`) : "";
  return trHeader(st, title, sub) + trWarn(rep.warnings) + check + trTable(["Chỉ tiêu", "Mã số", "Số cuối kỳ / kỳ này"], body) + trNotes(rep.notes);
}

function renderAccountBalanceHTML(st, p) {
  const t = buildAccountBalanceTable(st, p.from, p.to);
  const keys = ["openDebit", "openCredit", "debit", "credit", "closeDebit", "closeCredit"];
  const body = t.rows.map(r => trRow([{ v: r.code }, { v: r.name }, ...keys.map(k => ({ v: r[k], num: true }))])).join("")
    + trRow([{ v: "" }, { v: "Tổng cộng" }, ...keys.map(k => ({ v: t.total[k], num: true }))], true);
  const th = (h, span = "") => `<th${span} style="${TR_CELL}">${h}</th>`;
  const table = `<table class="data-table" style="width:100%; font-family:'Times New Roman', serif; border:1px solid #000; border-collapse:collapse; font-size:11px;"><thead>
    <tr style="background-color:#f3f4f6;">${th("Số hiệu TK", ' rowspan="2"')}${th("Tên tài khoản", ' rowspan="2"')}${th("Số dư đầu kỳ", ' colspan="2"')}${th("Số phát sinh trong kỳ", ' colspan="2"')}${th("Số dư cuối kỳ", ' colspan="2"')}</tr>
    <tr style="background-color:#f3f4f6;">${["Nợ", "Có", "Nợ", "Có", "Nợ", "Có"].map(h => th(h)).join("")}</tr></thead><tbody>${body}</tbody></table>`;
  const f01 = t.form === "F01-DNN";
  return trHeader(st, f01 ? "Bảng cân đối tài khoản" : "Bảng cân đối số phát sinh",
    `Mẫu ${f01 ? "F01-DNN (Thông tư 133/2016/TT-BTC)" : "S06-DN (Thông tư 99/2025/TT-BTC, tham khảo)"} — ${p.label}`) +
    `<p style="font-size:12px; color:${t.balanced ? "#15803d" : "#b91c1c"};">${t.balanced ? "Tổng Nợ bằng tổng Có ở cả ba cặp cột." : "Tổng Nợ khác tổng Có — kiểm tra bút toán."}</p>` + table;
}

function renderFinancialNotesHTML(st, p) {
  const n = buildFinancialNotes(st, p.from, p.to);
  const list = items => `<ul style="font-family:'Times New Roman', serif; font-size:13px; color:#000;">${items.map(x => `<li>${escapeReportText(x)}</li>`).join("")}</ul>`;
  const h3 = t => `<h3 style="font-size:15px; margin:14px 0 6px;">${escapeReportText(t)}</h3>`;
  return trHeader(st, "Bản thuyết minh báo cáo tài chính", `Mẫu ${n.form === "B09-DN" ? "B09-DN (Thông tư 99/2025/TT-BTC)" : "B09-DNN (Thông tư 133/2016/TT-BTC)"} — ${p.label}`) +
    h3("I. Đặc điểm hoạt động của doanh nghiệp") + list(n.info) + h3("II. Chế độ và chính sách kế toán áp dụng") + list(n.policies) +
    h3("III. Thông tin bổ sung cho các khoản mục trên Báo cáo tình hình tài chính") +
    n.tables.map((t, i) => `<p style="font-weight:bold; font-size:13px; margin:10px 0 4px;">${i + 1}. ${escapeReportText(t.title)}</p>` +
      trTable(["Chỉ tiêu", "Đầu kỳ", "Cuối kỳ"], t.rows.map(r => trRow([{ v: r.name }, { v: r.open, num: true }, { v: r.close, num: true }], r.total)).join(""))).join("");
}

function renderTaxReportHTML(st, ui) {
  const p = taxReportPeriod(ui.kind, ui.year, ui.n);
  const tt99 = isTT99Family(st && st.accountingStandard);
  let html;
  if (ui.report === "list") html = renderVatListHTML(st, p);
  else if (ui.report === "cit") html = renderCitHTML(st, p);
  else if (ui.report === "b01") html = renderStatementHTML(st, buildBalanceSheet(st, p.to), "Báo cáo tình hình tài chính",
    `Mẫu ${tt99 ? "B01-DN (Thông tư 99/2025/TT-BTC)" : "B01a-DNN (Thông tư 133/2016/TT-BTC)"} — tại ngày ${trDmy(p.to)}`);
  else if (ui.report === "b02") html = renderStatementHTML(st, buildIncomeStatement(st, p.from, p.to), "Báo cáo kết quả hoạt động kinh doanh",
    `Mẫu ${tt99 ? "B02-DN (Thông tư 99/2025/TT-BTC)" : "B02-DNN (Thông tư 133/2016/TT-BTC)"} — ${p.label}`);
  else if (ui.report === "b03") html = renderStatementHTML(st, buildCashFlowStatement(st, p.from, p.to), "Báo cáo lưu chuyển tiền tệ",
    `Mẫu ${tt99 ? "B03-DN (Thông tư 99/2025/TT-BTC)" : "B03-DNN (Thông tư 133/2016/TT-BTC)"} — Phương pháp gián tiếp — ${p.label}`);
  else if (ui.report === "f01") html = renderAccountBalanceHTML(st, p);
  else if (ui.report === "b09") html = renderFinancialNotesHTML(st, p);
  else {
    // [22] gợi ý tính lại mỗi lần lập (số liệu kỳ trước có thể đã đổi); chỉ tiêu nhập tay lưu ở taxSettings.vatInputs.
    const saved = (((st && st.taxSettings) || {}).vatInputs || {})[trVatInputsKey(p)] || {};
    html = renderVat01HTML(st, p, { 22: suggestVatCarryForward(st, p), ...saved });
  }
  return html + getReportSignaturesHTML(TR_STATEMENTS.includes(ui.report) ? "statement" : "tax");
}

function renderTaxTab() {
  const root = typeof document !== "undefined" && document.getElementById("tax-reports-root");
  if (!root || typeof state === "undefined") return;
  const ui = taxUi;
  const nOptions = ui.kind === "year" ? [] : Array.from({ length: ui.kind === "quarter" ? 4 : 12 }, (_, i) => i + 1);
  const opt = (value, label, selected) => `<option value="${escapeReportText(value)}"${String(value) === String(selected) ? " selected" : ""}>${escapeReportText(label)}</option>`;
  let body;
  try { body = renderTaxReportHTML(state, ui); } catch (err) {
    console.error("[Tax] Lỗi lập báo cáo:", err);
    body = `<p style="color:#b91c1c;">Không lập được báo cáo: ${escapeReportText(err && err.message)}</p>`;
  }
  root.innerHTML = `
    <div class="report-selector-bar" style="flex-wrap:wrap; gap:10px;">
      <div class="form-group"><label class="form-label" for="tax-report-type">Báo cáo</label>
        <select id="tax-report-type" class="form-control" onchange="setTaxUi('report', this.value)">${Object.entries(TR_REPORTS).map(([k, l]) => opt(k, l, ui.report)).join("")}</select></div>
      <div class="form-group"><label class="form-label" for="tax-period-kind">Kỳ</label>
        <select id="tax-period-kind" class="form-control" onchange="setTaxUi('kind', this.value)">${opt("month", "Tháng", ui.kind)}${opt("quarter", "Quý", ui.kind)}${opt("year", "Năm", ui.kind)}</select></div>
      ${nOptions.length ? `<div class="form-group"><label class="form-label" for="tax-period-n">${ui.kind === "quarter" ? "Quý" : "Tháng"}</label>
        <select id="tax-period-n" class="form-control" onchange="setTaxUi('n', this.value)">${nOptions.map(n => opt(n, n, ui.n)).join("")}</select></div>` : ""}
      <div class="form-group"><label class="form-label" for="tax-period-year">Năm</label>
        <input id="tax-period-year" type="number" class="form-control" style="width:100px;" value="${trRound(ui.year)}" onchange="setTaxUi('year', this.value)"></div>
      ${ui.report === "vat01" ? `<div class="form-group"><label class="form-label" for="tax-vat01-form">Mẫu 01/GTGT</label>
        <select id="tax-vat01-form" class="form-control" onchange="setVat01Form(this.value)">${opt("TT80", "TT 80/2021 (HTKK hiện hành)", ((state.taxSettings || {}).vat01Form) || "TT80")}${opt("TT89", "TT 89/2026", ((state.taxSettings || {}).vat01Form) || "TT80")}</select></div>` : ""}
      ${ui.report === "cit" ? `<button type="button" class="btn btn-primary" onclick="createCitProvisionVoucher()">Ghi bút toán tạm tính quý</button>` : ""}
      <button type="button" class="btn btn-secondary" onclick="runPeriodClose()">Kết chuyển cuối kỳ</button>
      <button type="button" class="btn btn-secondary" onclick="printTaxReport()" style="margin-left:auto;">In báo cáo</button>
    </div>
    <div id="tax-report-body" style="background:#fff; color:#000; padding:16px;">${body}</div>`;
}

function setTaxUi(key, value) {
  taxUi[key] = key === "report" || key === "kind" ? value : Number(value) || taxUi[key];
  if (key === "kind") taxUi.n = Math.min(taxUi.n, value === "quarter" ? 4 : 12) || 1;
  renderTaxTab();
}

// Lưu qua setTaxSetting (lịch thuế): cùng kiểm quyền, saveState và đồng bộ taxSettings.
function setTaxInput(code, value) {
  const key = trVatInputsKey(taxReportPeriod(taxUi.kind, taxUi.year, taxUi.n));
  const all = { ...((state.taxSettings || {}).vatInputs || {}) };
  all[key] = { ...(all[key] || {}), [code]: Number(value) || 0 };
  setTaxSetting("vatInputs", all);
  renderTaxTab();
}

function setVat01Form(value) {
  setTaxSetting("vat01Form", value === "TT89" ? "TT89" : "TT80");
  renderTaxTab();
}

function setCitPrevRevenue(value) {
  const all = { ...((state.taxSettings || {}).prevYearRevenue || {}) };
  if (String(value).trim() === "") delete all[taxUi.year]; else all[taxUi.year] = Math.max(Number(value) || 0, 0);
  setTaxSetting("prevYearRevenue", all);
  renderTaxTab();
}

function printTaxReport() {
  const calendar = document.getElementById("tax-calendar-root");
  const prev = calendar ? calendar.style.display : "";
  if (calendar) calendar.style.display = "none";
  document.body.classList.add("printing-report");
  if (typeof triggerPrint === "function") triggerPrint(); else window.print();
  setTimeout(() => {
    document.body.classList.remove("printing-report");
    if (calendar) calendar.style.display = prev;
  }, 500);
}

// Thêm/thay chứng từ (giữ số chứng từ cũ khi thay), ghi sổ lại, lưu & đồng bộ; lỗi thì hoàn tác.
async function upsertTaxVoucher(voucher, matches, prefix) {
  if (window.assertCanWriteRole?.() === false) return;
  const idx = state.vouchers.findIndex(v => v && matches(v));
  const old = idx >= 0 ? state.vouchers[idx] : null;
  if (typeof blockLockedPeriodEdit === "function" && blockLockedPeriodEdit(voucher, old)) return;
  let id = old && old.id;
  if (!id) {
    const local = typeof getMaxLocalVoucherSequence === "function" ? getMaxLocalVoucherSequence(prefix)
      : state.vouchers.reduce((m, v) => Math.max(m, Number((String((v && v.id) || "").match(new RegExp(`^${prefix}(\\d+)$`)) || [])[1]) || 0), 0);
    id = `${prefix}${local + 1}`;
    if (typeof ensureCloudSafeVoucherIdForSave === "function") id = await ensureCloudSafeVoucherIdForSave({ currentId: id, prefix, fallbackBase: 0 });
    if (typeof blockLockedPeriodEdit === "function" && blockLockedPeriodEdit(voucher, old)) return; // khóa sổ về trong lúc chờ cấp số
  }
  const next = { ...(old || {}), ...voucher, id, isManual: true, _updatedAt: Date.now() };
  if (typeof clientSessionId !== "undefined") next._sessionId = clientSessionId;
  if (old) state.vouchers[idx] = next; else state.vouchers.push(next);
  try {
    recalculateAccounting(false);
    const synced = typeof saveStateAndSyncVoucher === "function" ? await saveStateAndSyncVoucher() : (saveState(), true);
    if (typeof showToast === "function") showToast(synced ? `Đã lưu chứng từ ${id}.` : `Đã lưu chứng từ ${id} trên máy này, đang chờ đồng bộ.`, synced ? "success" : "warning");
  } catch (err) {
    const at = state.vouchers.indexOf(next);
    if (at >= 0) { if (old) state.vouchers[at] = old; else state.vouchers.splice(at, 1); }
    recalculateAccounting(false);
    console.error("[Tax] Lưu chứng từ thất bại:", err);
    if (typeof showToast === "function") showToast("Không thể lưu chứng từ. Vui lòng thử lại.", "danger");
  }
  if (typeof refreshUI === "function") refreshUI(); else renderTaxTab();
}

async function createCitProvisionVoucher() {
  const p = taxReportPeriod(taxUi.kind, taxUi.year, taxUi.n);
  const q = p.kind === "quarter" ? p.n : p.kind === "month" ? Math.ceil(p.n / 3) : 4;
  const v = buildCitProvisionVoucher(state, p.year, q);
  if (!v.amount) { if (typeof showToast === "function") showToast(`Quý ${q}/${p.year} không có số thuế TNDN phải tạm nộp thêm.`, "warning"); return; }
  const tag = v.citProvision;
  const exists = state.vouchers.some(x => x && x.type === "general_journal" && x.citProvision === tag);
  if (!(await showConfirmModal({
    title: "Tạm tính thuế TNDN",
    message: `${exists ? "Thay" : "Tạo"} phiếu kế toán ngày ${v.date}: Nợ ${v.entries[0].debit} / Có 3334 số tiền ${trMoney(v.amount)} (tạm tính thuế TNDN quý ${q}/${p.year})?`,
    confirmText: exists ? "Thay phiếu" : "Tạo phiếu",
    cancelText: "Hủy bỏ",
    type: "warning"
  }))) return;
  await upsertTaxVoucher(v, x => x.type === "general_journal" && x.citProvision === tag, "PKT");
}

async function runPeriodClose() {
  const p = taxReportPeriod(taxUi.kind, taxUi.year, taxUi.n);
  // Không kết chuyển khi còn tồn kho âm (giá vốn xuất âm chưa đúng) — B2.
  const negative = negativeStockProductsAt(state, p.to);
  if (negative.length) {
    const names = negative.map(id => (state.products.find(x => String(x.id) === id) || {}).name || id).join(", ");
    if (typeof showToast === "function") showToast(`Không thể kết chuyển ${p.label}: còn tồn kho âm tại ${trDmy(p.to)} (${names}). Bổ sung phiếu nhập hoặc sửa số lượng xuất trước.`, "danger");
    return false;
  }
  const exists = state.vouchers.some(v => v && v.type === "period_close" && trDate(v) === p.to);
  if (!(await showConfirmModal({
    title: "Kết chuyển cuối kỳ",
    message: `${exists ? "Lập lại" : "Lập"} chứng từ kết chuyển cuối kỳ ${p.label} (${trDmy(p.from)} – ${trDmy(p.to)})? Bút toán do hệ thống sinh theo số liệu hiện tại.`,
    confirmText: exists ? "Lập lại" : "Lập chứng từ",
    cancelText: "Hủy bỏ",
    type: "warning"
  }))) return;
  await upsertTaxVoucher(buildPeriodCloseVoucher(p.from, p.to), v => v.type === "period_close" && trDate(v) === p.to, "KC");
}

const TAX_REPORTS_API = {
  renderTaxReportHTML, renderTaxTab, setTaxUi, setTaxInput, setVat01Form, setCitPrevRevenue, printTaxReport, createCitProvisionVoucher, runPeriodClose
};
if (typeof window !== "undefined") Object.assign(window, TAX_REPORTS_API);
if (typeof module !== "undefined" && module.exports) module.exports = TAX_REPORTS_API;
