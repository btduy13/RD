// S1 spike scenario, injected after index.html loads. Mirrors scripts/qc/scenarios/list-scroll.js (real mouse wheel
// through CDP) at zoom 1 and 1.3, then prints a real voucher and exports it as PDF. Reports to Rust, which exits.
(async () => {
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 60000) => {
    const t = performance.now();
    while (performance.now() - t < ms) {
      try { const v = fn(); if (v) return v; } catch (e) { /* not ready */ }
      await sleep(25);
    }
    throw new Error("timeout waiting for " + fn);
  };
  const out = { errors: [] };
  window.addEventListener("error", (e) => out.errors.push(String(e.message)));
  try {
    await waitFor(() => typeof state !== "undefined" && state && Array.isArray(state.vouchers) && state.vouchers.length > 0
      && typeof completeLogin === "function" && document.readyState === "complete");
    out.readyMs = Math.round(performance.now());
    out.readyEpoch = Date.now();
    out.counts = { vouchers: state.vouchers.length, partners: state.partners.length, products: state.products.length };
    const admin = (state.users || []).find((x) => x.role === "admin") || { username: "admin", name: "QC", role: "admin" };
    await completeLogin(admin);
    const lo = document.getElementById("login-overlay"); if (lo) lo.style.display = "none";
    document.head.insertAdjacentHTML("beforeend", "<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>");

    const t1 = performance.now();
    switchTab("sales");
    await waitFor(() => { const r = document.querySelector("#sales-table-body tr[data-id]"); return r && r.offsetParent; });
    out.salesListMs = Math.round(performance.now() - t1);

    const LISTS = [
      ["purchase", "purchase", ["switchPurchaseSubTab", "invoice"], "purchase-table-body"],
      ["purchase-order", "purchase", ["switchPurchaseSubTab", "order"], "purchase-order-table-body"],
      ["purchase-return", "purchase", ["switchPurchaseSubTab", "return"], "purchase-return-table-body"],
      ["sales", "sales", ["switchSalesSubTab", "invoice"], "sales-table-body"],
      ["sales-return", "sales", ["switchSalesSubTab", "return"], "sales-return-table-body"],
      ["quotation", "sales", ["switchSalesSubTab", "quotation"], "quotation-table-body"],
      ["cash", "cash", null, "cash-table-body"],
      ["inventory", "inventory", null, "inventory-table-body"],
      ["partners", "partners", null, "partners-table-body"],
      ["debts", "debts", ["switchDebtsViewTab", "project"], "debts-table-body"]
    ];
    const probe = (body) => {
      const tb = document.getElementById(body);
      if (!tb || !tb.offsetParent) return { missing: true };
      const rows = [...tb.querySelectorAll("tr")].filter((r) => r.offsetParent);
      if (!rows.length) return { rows: 0 };
      const last = rows[rows.length - 1].getBoundingClientRect();
      let visibleBottom = window.innerHeight, visibleTop = 0;
      for (let el = tb.parentElement; el; el = el.parentElement) {
        if (getComputedStyle(el).overflowY !== "visible") {
          const r = el.getBoundingClientRect();
          visibleBottom = Math.min(visibleBottom, r.bottom);
          visibleTop = Math.max(visibleTop, r.top);
        }
      }
      const first = rows[0].getBoundingClientRect();
      const x = first.left + Math.min(first.width / 2, 200);
      const y = Math.max(first.top, visibleTop) + Math.min(80, (visibleBottom - Math.max(first.top, visibleTop)) / 2);
      // Newer Chromium reports zoomed coordinates already; older ones do not. Pick the point that lands in the list.
      const z = parseFloat(document.body.style.zoom) || 1;
      const pt = [[x, y], [x * z, y * z]].find(([px, py]) => tb.contains(document.elementFromPoint(px, py))) || [x * z, y * z];
      const hitEl = document.elementFromPoint(pt[0], pt[1]);
      const hit = hitEl ? (hitEl.id || hitEl.className || hitEl.tagName).toString().slice(0, 60) : null;
      return { hit, rows: rows.length, x: Math.round(pt[0]), y: Math.round(pt[1]), lastBottom: Math.round(last.bottom), visibleBottom: Math.round(visibleBottom) };
    };
    const wheel = (x, y) => inv("cdp", { method: "Input.dispatchMouseEvent", params: JSON.stringify({ type: "mouseWheel", x, y, deltaX: 0, deltaY: 600 }) });

    out.scroll = {};
    for (const zoom of [1, 1.3]) {
      applyFontSizeScale(zoom); // the app also resizes body to 100/zoom vh; zoom alone is not what users get
      for (const mode of ["pane-on", "pane-off"]) {
        for (const [name, tab, sub, body] of LISTS) {
          switchTab(tab);
          if (sub) window[sub[0]](sub[1]);
          await sleep(250);
          document.querySelectorAll(".vdp-split").forEach((s) => s.classList.toggle("is-open", mode === "pane-on"));
          document.querySelectorAll(".table-responsive, .content-body").forEach((e) => { e.scrollTop = 0; });
          await sleep(80);
          const start = probe(body);
          const key = `z${zoom}:${mode}:${name}`;
          if (start.missing || !start.rows) { out.scroll[key] = { skipped: start.missing ? "not shown" : "no rows" }; continue; }
          for (let i = 0; i < 40; i++) {
            await wheel(start.x, start.y);
            if (i % 5 === 4) { await sleep(60); const now = probe(body); if (now.lastBottom <= now.visibleBottom + 1) break; }
          }
          await sleep(150);
          const end = probe(body);
          out.scroll[key] = { ok: end.lastBottom <= end.visibleBottom + 1, rows: end.rows, hiddenPx: Math.max(0, end.lastBottom - end.visibleBottom), hit: start.hit, at: [start.x, start.y] };
        }
      }
    }
    applyFontSizeScale(1);
    out.scrollFailed = Object.entries(out.scroll).filter(([, r]) => r.ok === false).map(([k]) => k);

    const v = state.vouchers.find((x) => x.type === "sales" || x.type === "invoice") || state.vouchers[0];
    viewVoucher(v.id);
    await sleep(300);
    const html = wrapVoucherHtmlForPrint(document.getElementById("voucher-print-area").innerHTML.trim());
    out.voucher = { id: v.id, htmlChars: html.length };
    const pdfDir = window.__RD_SPIKE_PDF_DIR__;
    if (pdfDir) {
      for (const paper of ["A4", "A5"]) {
        const t = performance.now();
        out["pdf" + paper] = { ok: await window.electronAPI.printHtmlToPDF(html, `${pdfDir}\\voucher-${paper}.pdf`, 1, paper), ms: Math.round(performance.now() - t) };
      }
    }
    const printer = window.__RD_SPIKE_PRINTER__;
    if (printer) {
      const t = performance.now();
      out.print = await window.electronAPI.printHtml(html, 1, "A5", { directPrint: true, deviceName: printer, copies: 1 });
      out.print.ms = Math.round(performance.now() - t);
    }
  } catch (e) {
    out.fatal = String((e && e.stack) || e);
  }
  await inv("spike_report", { report: JSON.stringify(out) });
})();
