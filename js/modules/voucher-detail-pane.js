/* ==========================================================================
   KHUNG PHIẾU BÊN CẠNH DANH SÁCH (giao diện "Rạng đông", hướng B)
   Khi vùng nội dung đủ rộng, bảng chứng từ thu thành danh sách hai dòng (số + ngày + tiền / đối tượng + hình thức)
   và bên phải là tờ phiếu đang chọn: dòng hàng, bút toán, tổng tiền, các nút In / Nhân bản / Sửa / Xóa.
   DOM của bảng giữ nguyên (ô chọn, lọc cột, phân trang, xuất Excel): chỉ CSS đổi cách xếp. ↑↓ chuyển phiếu, Enter sửa.
   Phần dựng dữ liệu phiếu và gán vai trò cột là hàm thuần, có export Node để test.
   ========================================================================== */
(function (root) {
  "use strict";

  // Danh sách chứng từ dùng khung phiếu: tbody của bảng trong index.html.
  const VDP_LISTS = [
    "purchase-table-body", "purchase-order-table-body", "purchase-return-table-body",
    "sales-table-body", "sales-return-table-body", "quotation-table-body", "cash-table-body"
  ];
  // Vai trò của cột trong danh sách hai dòng, theo tiêu đề cột. Cột không có vai trò bị ẩn (đã có trong phiếu).
  const VDP_ROLES = {
    "Số chứng từ": "id", "Số đơn hàng": "id", "Số báo giá": "id",
    "Ngày lập": "date", "Ngày chứng từ": "date",
    "Nhà cung cấp": "who", "Khách hàng": "who", "Đối tượng": "who",
    "Phương thức": "meth", "Loại chứng từ": "meth",
    "Tổng cộng": "amt", "Tổng thanh toán": "amt", "Tổng cộng thanh toán": "amt", "Số tiền (đ)": "amt"
  };
  const VDP_ROLE_KEYS = ["chk", "id", "date", "who", "meth", "amt"];

  // headers: chữ tiêu đề từng cột (cột đầu trống là ô chọn). Trả về { vai trò: số thứ tự cột 1-based } và các cột ẩn.
  function columnRoles(headers) {
    const roles = {}, hidden = [];
    headers.forEach((h, i) => {
      const text = String(h || "").trim();
      const role = i === 0 && !text ? "chk" : VDP_ROLES[text];
      if (role && !roles[role]) roles[role] = i + 1; else hidden.push(i + 1);
    });
    return { roles, hidden };
  }

  const TYPE_LABELS = {
    purchase: "Hóa đơn mua hàng", purchase_order: "Đơn đặt hàng mua", purchase_return: "Trả lại hàng mua",
    sales: "Hóa đơn bán hàng", sales_return: "Hàng bán bị trả lại", sales_quotation: "Báo giá",
    receipt: "Phiếu thu", payment: "Phiếu chi", general_journal: "Phiếu kế toán",
    inventory_adjust: "Phiếu kiểm kê", fixed_asset_depreciation: "Khấu hao TSCĐ"
  };
  const PAYMENT_LABELS = { "111": "Tiền mặt (111)", "112": "Ngân hàng (112)", "131": "Công nợ (131)", "331": "Công nợ (331)" };
  const EDIT_ACTIONS = {
    purchase: "editPurchaseVoucher", purchase_order: "editPurchaseOrderVoucher", purchase_return: "editPurchaseReturnVoucher",
    sales: "editSalesVoucher", sales_return: "editSalesReturnVoucher", sales_quotation: "editQuotationVoucher",
    receipt: "editReceiptVoucher", payment: "editPaymentVoucher"
  };
  const COPY_ACTIONS = {
    purchase: "copyPurchaseVoucher", purchase_order: "copyPurchaseOrderVoucher",
    sales: "copySalesVoucher", sales_quotation: "copyQuotationVoucher"
  };

  const num = x => Number(x) || 0;
  const dmy = iso => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "");

  // v: chứng từ; ctx: { productOf(productId) → sản phẩm | null (createProductResolver), partnerName, accountName(code) }.
  function buildVoucherDetailModel(v, ctx) {
    const c = ctx || {};
    const productOf = typeof c.productOf === "function" ? c.productOf : () => null;
    const accountName = typeof c.accountName === "function" ? c.accountName : () => "";
    const lines = (Array.isArray(v.items) ? v.items : []).filter(Boolean).map(it => {
      const p = productOf(it.productId);
      const qty = num(it.qty), price = num(it.price), discount = num(it.discount);
      const amount = it.amount != null && it.amount !== "" ? num(it.amount) : Math.round(qty * price * (1 - discount / 100));
      return {
        name: (p && p.name) || it.productName || it.name || String(it.productId || ""),
        code: String(it.productId || ""),
        unit: (p && p.unit) || it.unit || "",
        qty, price, discount, amount,
        inCatalog: !!p
      };
    });
    const subtotal = lines.reduce((s, l) => s + l.amount, 0);
    const tax = num(v.taxAmount);
    const total = v.totalAmount != null ? num(v.totalAmount) : (v.amount != null ? num(v.amount) : subtotal + tax);
    const entries = (Array.isArray(v.entries) ? v.entries : []).filter(Boolean).map(e => ({
      debit: String(e.debit || "").trim(), credit: String(e.credit || "").trim(), amount: num(e.amount),
      debitName: accountName(String(e.debit || "").trim()), creditName: accountName(String(e.credit || "").trim()),
      desc: e.desc || ""
    }));
    const type = String(v.type || "");
    return {
      id: String(v.id || ""), type,
      typeLabel: TYPE_LABELS[type] || "Chứng từ",
      date: dmy(v.date),
      partner: c.partnerName || "",
      description: v.description || "",
      payment: PAYMENT_LABELS[String(v.paymentMethod || "")] || "",
      paymentCode: String(v.paymentMethod || ""),
      taxRate: v.taxRate != null && v.taxRate !== "" ? num(v.taxRate) : null,
      invoiceNo: v.invoiceNo ? String(v.invoiceNo) : "",
      lines, subtotal, tax, total, entries,
      edit: EDIT_ACTIONS[type] || "",
      copy: COPY_ACTIONS[type] || ""
    };
  }

  const api = { buildVoucherDetailModel, columnRoles, VDP_LISTS, VDP_ROLE_KEYS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  /* ---------------- Phần giao diện ---------------- */

  const PREF_KEY = "rd.voucherDetailPane";
  const NO_POSTING_TYPES = new Set(["sales_quotation", "purchase_order"]);   // không ghi sổ: không có bút toán
  const selected = new Map();          // tbody id -> id phiếu đang chọn
  const panes = new Map();             // tbody id -> { split, pane, tbody }

  function appState() {
    try { if (typeof state !== "undefined" && state) return state; } catch (_) { /* chưa nạp */ }
    return root.state || null;
  }
  function paneEnabled() {
    try { return localStorage.getItem(PREF_KEY) !== "off"; } catch (_) { return true; }
  }
  function setPaneEnabled(on) {
    try { localStorage.setItem(PREF_KEY, on ? "on" : "off"); } catch (_) { /* bỏ qua */ }
    panes.forEach(p => p.split.classList.toggle("is-open", on));
    if (on) panes.forEach((_, id) => syncList(id));
    refreshToggleLabels();
  }
  const esc = s => (typeof escapeHtmlText === "function" ? escapeHtmlText(s) : String(s ?? "").replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`));
  const money = n => (typeof formatVNDNoSymbol === "function" ? formatVNDNoSymbol(n) : Math.round(n).toLocaleString("vi-VN"));
  const qtyText = n => Number(n).toLocaleString("vi-VN", { maximumFractionDigits: 3 });

  function productResolver(st) {
    const list = st.products || [];
    if (productResolver.cache && productResolver.cache.list === list && productResolver.cache.len === list.length) return productResolver.cache.productOf;
    const productOf = createProductResolver(list);
    productResolver.cache = { list, len: list.length, productOf };
    return productOf;
  }

  function modelFor(id) {
    const st = appState();
    if (!st) return null;
    const v = (st.vouchers || []).find(x => x && x.id === id);
    if (!v) return null;
    return buildVoucherDetailModel(v, {
      productOf: productResolver(st),
      partnerName: typeof getPartnerNameForVoucher === "function" ? getPartnerNameForVoucher(v) : (v.partnerName || ""),
      accountName: code => (typeof getAccountName === "function" ? getAccountName(code, st.accountingStandard) : "")
    });
  }

  function paymentDotClass(code) {
    if (code === "111" || code === "112") return "is-cash";
    if (code === "131" || code === "331") return "is-credit";
    return "";
  }

  function renderPaneHtml(m) {
    const facts = [
      m.payment ? `<div><dt>Hình thức</dt><dd><span class="vdp-dot ${paymentDotClass(m.paymentCode)}"></span>${esc(m.payment)}</dd></div>` : "",
      m.taxRate != null ? `<div><dt>Thuế GTGT</dt><dd>${esc(m.taxRate)}%</dd></div>` : "",
      m.invoiceNo ? `<div><dt>Số hóa đơn</dt><dd>${esc(m.invoiceNo)}</dd></div>` : "",
      m.description ? `<div class="vdp-fact-wide"><dt>Diễn giải</dt><dd>${esc(m.description)}</dd></div>` : ""
    ].join("");
    const lines = m.lines.length ? `
      <table class="vdp-lines">
        <thead><tr><th>Mặt hàng</th><th>ĐVT</th><th class="num">SL</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th></tr></thead>
        <tbody>${m.lines.map(l => `
          <tr>
            <td><span class="vdp-item">${esc(l.name)}</span>${l.inCatalog ? "" : `<span class="vdp-flag">ngoài danh mục</span>`}</td>
            <td>${esc(l.unit)}</td>
            <td class="num">${qtyText(l.qty)}</td>
            <td class="num">${money(l.price)}${l.discount ? `<small>−${esc(l.discount)}%</small>` : ""}</td>
            <td class="num">${money(l.amount)}</td>
          </tr>`).join("")}
        </tbody>
      </table>` : `<p class="vdp-empty-lines">Chứng từ này không có dòng hàng.</p>`;
    const entries = m.entries.length ? `
      <table class="vdp-entries"><tbody>${m.entries.map(e => `
        <tr>
          <td>Nợ <b>${esc(e.debit)}</b>${e.debitName ? ` <span>${esc(e.debitName)}</span>` : ""}</td>
          <td>Có <b>${esc(e.credit)}</b>${e.creditName ? ` <span>${esc(e.creditName)}</span>` : ""}</td>
          <td class="num">${money(e.amount)}</td>
        </tr>`).join("")}
      </tbody></table>` : `<p class="vdp-empty-lines">Chưa có bút toán.</p>`;
    const totals = m.lines.length ? `
      <div><span>Tiền hàng</span><span class="num">${money(m.subtotal)}</span></div>
      <div><span>Thuế GTGT</span><span class="num">${money(m.tax)}</span></div>` : "";
    return `
      <header class="vdp-head">
        <div class="vdp-title">
          <h2>${esc(m.id)}</h2>
          <p>${esc(m.typeLabel)}${m.date ? `, ngày ${esc(m.date)}` : ""}${m.partner ? `, ${esc(m.partner)}` : ""}</p>
        </div>
        <div class="vdp-actions">
          <button type="button" class="btn btn-secondary" data-vdp-action="print">In phiếu</button>
          ${m.copy ? `<button type="button" class="btn btn-secondary" data-vdp-action="copy">Nhân bản</button>` : ""}
          ${m.edit ? `<button type="button" class="btn btn-primary" data-vdp-action="edit">Sửa</button>` : ""}
          <button type="button" class="btn vdp-delete" data-vdp-action="delete">Xóa</button>
        </div>
      </header>
      ${facts ? `<dl class="vdp-facts">${facts}</dl>` : ""}
      <div class="vdp-body">${lines}</div>
      <footer class="vdp-foot">
        ${m.entries.length || !NO_POSTING_TYPES.has(m.type) ? `<section><h3>Bút toán</h3>${entries}</section>` : `<section></section>`}
        <section class="vdp-totals"><h3>Tổng tiền</h3>${totals}
          <div class="vdp-grand"><span>Tổng cộng</span><span class="num">${money(m.total)}</span></div>
        </section>
      </footer>
      <p class="vdp-keys"><kbd>↑</kbd><kbd>↓</kbd> chuyển phiếu, <kbd>Enter</kbd> sửa, nhấp đúp để xem mẫu in.</p>`;
  }

  function voucherRows(tbody) {
    return Array.from(tbody.querySelectorAll('tr[data-type="voucher"][data-id]'));
  }

  function showVoucher(listId, id) {
    const entry = panes.get(listId);
    if (!entry) return;
    selected.set(listId, id);
    // Chỉ một dòng được tô: bỏ cả "active-row" mà trình xử lý nhấp chung (ui-interactions.js) để lại.
    voucherRows(entry.tbody).forEach(tr => {
      tr.classList.toggle("is-previewed", tr.dataset.id === id);
      if (tr.dataset.id !== id) tr.classList.remove("active-row");
    });
    const m = id ? modelFor(id) : null;
    entry.pane.dataset.voucherId = m ? m.id : "";
    entry.pane.innerHTML = m ? renderPaneHtml(m) : `
      <div class="vdp-placeholder"><p>Chọn một chứng từ trong danh sách để xem phiếu.</p>
      <button type="button" class="btn btn-secondary" data-vdp-action="hide">Ẩn khung phiếu</button></div>`;
  }

  // Sau mỗi lần bảng vẽ lại: giữ phiếu đang chọn nếu còn trong trang, không thì chọn dòng đầu.
  function syncList(listId) {
    const entry = panes.get(listId);
    if (!entry || !entry.split.classList.contains("is-open")) return;
    const rows = voucherRows(entry.tbody);
    const current = selected.get(listId);
    const keep = rows.find(tr => tr.dataset.id === current);
    showVoucher(listId, keep ? current : (rows[0] ? rows[0].dataset.id : ""));
  }

  // Danh sách hai dòng: mỗi dòng chứng từ thành lưới "ô chọn | số  ngày | tiền" / "ô chọn | đối tượng | hình thức".
  // Chỉ áp khi khung phiếu thực sự hiện (vùng chứa đủ rộng); vùng hẹp giữ bảng đủ cột như cũ.
  function twoLineCss(listId, table) {
    const head = table.tHead && table.tHead.rows[0];
    if (!head) return "";
    const { roles, hidden } = columnRoles(Array.from(head.cells).map(th => th.textContent));
    const t = `.vdp-split.is-open table[data-vdp-list="${listId}"]`;
    const rules = [];
    if (hidden.length) rules.push(hidden.map(n => `  ${t} tr > :nth-child(${n})`).join(",\n") + " { display: none !important; }");
    VDP_ROLE_KEYS.forEach(role => {
      if (!roles[role]) return;
      rules.push(`  ${t} tbody tr[data-type] > td:nth-child(${roles[role]}) { grid-area: ${role}; }`);
      rules.push(`  ${t} thead tr > :nth-child(${roles[role]}) { order: ${VDP_ROLE_KEYS.indexOf(role)}; }`);
    });
    if (roles.who) rules.push(`  ${t} thead tr.filter-row > :nth-child(${roles.who}) { flex: 2 1 140px; }`);
    if (roles.amt) rules.push(`  ${t} thead tr.filter-row > :nth-child(${roles.amt}) { flex: 1.4 1 120px; }`);
    if (roles.date) rules.push(`  ${t} tbody tr[data-type] > td:nth-child(${roles.date}) { font-size: 12px; color: var(--text-muted); font-weight: 400; }`);
    if (roles.amt) rules.push(`  ${t} tbody tr[data-type] > td:nth-child(${roles.amt}) { text-align: right; font-weight: 700; }`);
    if (roles.meth) rules.push(`  ${t} tbody tr[data-type] > td:nth-child(${roles.meth}) { justify-self: end; }`);
    return `@container vdp (min-width: 901px) {\n${rules.join("\n")}\n}\n`;
  }

  function mount() {
    let css = "";
    VDP_LISTS.forEach(listId => {
      const tbody = document.getElementById(listId);
      const card = tbody && tbody.closest(".table-card");
      const table = tbody && tbody.closest("table");
      if (!card || !table || card.closest(".vdp-split")) return;
      const split = document.createElement("div");
      split.className = "vdp-split";
      split.classList.toggle("is-open", paneEnabled());
      const grid = document.createElement("div");
      grid.className = "vdp-grid";
      card.parentElement.insertBefore(split, card);
      split.appendChild(grid);
      grid.appendChild(card);
      const pane = document.createElement("aside");
      pane.className = "vdp-pane";
      pane.setAttribute("aria-label", "Phiếu đang chọn");
      pane.setAttribute("aria-live", "polite");
      grid.appendChild(pane);
      table.dataset.vdpList = listId;
      css += twoLineCss(listId, table);
      panes.set(listId, { split, pane, tbody });

      // MutationObserver đã gộp mọi thay đổi của một lần vẽ bảng thành một lần gọi.
      new MutationObserver(() => syncList(listId)).observe(tbody, { childList: true });

      tbody.addEventListener("click", e => {
        if (e.target.closest("input, button, a, select, label")) return;
        const tr = e.target.closest('tr[data-type="voucher"][data-id]');
        if (tr && split.classList.contains("is-open")) showVoucher(listId, tr.dataset.id);
      });
      pane.addEventListener("click", e => {
        const btn = e.target.closest("[data-vdp-action]");
        if (btn) runAction(listId, btn.dataset.vdpAction);
      });
      syncList(listId);
    });
    if (css) {
      const style = document.createElement("style");
      style.id = "vdp-two-line";
      style.textContent = css;
      document.head.appendChild(style);
    }
    addToggleButtons();
  }

  // Thanh tiêu đề mỗi bảng: nút bật/tắt khung phiếu, và nút "Xóa lọc" thay cho nút nằm trong cột Thao tác
  // (cột đó bị ẩn khi khung phiếu mở). Nút đếm cả ô lọc của các cột đang ẩn, để không có lọc nào chạy ngầm.
  function addToggleButtons() {
    panes.forEach(({ split }) => {
      const bar = split.querySelector(".card-header-bar");
      if (!bar || bar.querySelector(".vdp-toggle")) return;
      const tools = document.createElement("div");
      tools.className = "vdp-bar-tools";
      const filterRow = split.querySelector("thead tr.filter-row");
      const clearInTable = filterRow && filterRow.querySelector(".clear-filters-btn");
      if (clearInTable) {
        const clear = document.createElement("button");
        clear.type = "button";
        clear.className = "vdp-clear";
        const refresh = () => {
          const n = Array.from(filterRow.querySelectorAll("input, select")).filter(el => String(el.value || "").trim() !== "").length;
          clear.textContent = n ? `Xóa lọc (${n})` : "Xóa lọc";
          clear.classList.toggle("has-filters", n > 0);
          clear.disabled = n === 0;
        };
        clear.addEventListener("click", () => { clearInTable.click(); refresh(); });
        filterRow.addEventListener("input", refresh);
        filterRow.addEventListener("change", refresh);
        clearInTable.addEventListener("click", () => setTimeout(refresh, 0));
        refresh();
        tools.appendChild(clear);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vdp-toggle";
      btn.addEventListener("click", () => setPaneEnabled(!paneEnabled()));
      tools.appendChild(btn);
      bar.appendChild(tools);
    });
    refreshToggleLabels();
  }
  function refreshToggleLabels() {
    const on = paneEnabled();
    document.querySelectorAll(".vdp-toggle").forEach(b => {
      b.textContent = on ? "Ẩn khung phiếu" : "Xem phiếu bên cạnh";
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function runAction(listId, action) {
    if (action === "hide") { setPaneEnabled(false); return; }
    const id = selected.get(listId);
    const m = id ? modelFor(id) : null;
    if (!m) return;
    const fnName = action === "print" ? "viewVoucher" : action === "delete" ? "deleteVoucher" : action === "edit" ? m.edit : action === "copy" ? m.copy : "";
    const fn = fnName && root[fnName];
    if (typeof fn === "function") fn(m.id);
  }

  // Danh sách đang hiện trên màn hình (tab và tab con đang mở).
  function visibleListId() {
    for (const [id, p] of panes) {
      if (p.split.classList.contains("is-open") && p.split.offsetParent !== null && p.pane.offsetParent !== null) return id;
    }
    return "";
  }
  function anyModalOpen() {
    return Array.from(document.querySelectorAll(".modal-overlay, #login-overlay, #custom-context-menu"))
      .some(m => m.style.display === "flex" || m.style.display === "block");
  }

  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
    const t = e.target;
    if (t && (t.closest("input, textarea, select, button, [contenteditable='true'], #custom-context-menu"))) return;
    if (anyModalOpen()) return;
    const listId = visibleListId();
    if (!listId) return;
    const entry = panes.get(listId);
    const rows = voucherRows(entry.tbody);
    if (!rows.length) return;
    const i = rows.findIndex(tr => tr.dataset.id === selected.get(listId));
    if (e.key === "Enter") {
      if (i >= 0) { e.preventDefault(); runAction(listId, "edit"); }
      return;
    }
    e.preventDefault();
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    showVoucher(listId, next.dataset.id);
    next.scrollIntoView({ block: "nearest" });
  });

  Object.assign(root, { buildVoucherDetailModel, refreshVoucherDetailPanes: () => panes.forEach((_, id) => syncList(id)) });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})(typeof window !== "undefined" ? window : globalThis);
