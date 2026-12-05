'use strict';
// Quét giao diện từng tab ở cả hai theme và liệt kê lỗi hiển thị mà mắt thường dễ thấy: chữ bị cắt, nút/ô nhập bị che,
// chữ khó đọc (tương phản thấp), chuỗi tiếng Anh, cột số không căn phải, nhãn Nợ/Có không thống nhất.
// Không có điều kiện đạt/trượt: trả về danh sách để người xem quyết định. Chạy:
//   node scripts/qc/tauri-harness.js --db <db copy> --out <dir> --scenario scripts/qc/scenarios/ui-lint.js --width 1024 --height 700
const TABS = ['dashboard', 'purchase', 'sales', 'inventory', 'partners', 'debts', 'cash', 'reports', 'tax', 'assets', 'payroll', 'logs', 'excel-hub', 'settings'];

const MODALS = ['modal-add-sales', 'modal-add-purchase', 'modal-add-purchase-return', 'modal-add-purchase-order', 'modal-add-sales-quotation', 'modal-add-sales-return', 'modal-add-receipt', 'modal-add-payment', 'modal-general-journal', 'modal-add-product', 'modal-add-partner', 'modal-cloud-sync'];

// root: bộ chọn vùng cần quét; extra: các vùng thêm (đầu trang, thanh bên) chỉ quét một lần ở tab đầu.
const PAGE_LINT = `(root, extra) => {
  const view = document.querySelector(root);
  if (!view) return { missing: true };
  const vw = window.innerWidth;
  const out = { clipped: [], controlsCut: [], lowContrast: [], english: [], numAlign: [], nocoLabels: [], empty: [] };
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  const label = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
  const own = (el) => Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\\s+/g, ' ').trim();
  const isModal = view.classList.contains('modal-overlay');
  const roots = [view, ...(extra || []).map(s => document.querySelector(s)).filter(Boolean)];
  const all = roots.flatMap(r => [r, ...r.querySelectorAll('*')]).filter(el => !el.closest('script,style,svg') && (isModal || !el.closest('.modal-overlay')) && vis(el));
  const inHiddenPanel = (el) => { for (let p = el; p && p !== view; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === 'none') return true; } return false; };

  // 1. chữ bị cắt
  for (const el of all) {
    const cs = getComputedStyle(el);
    const clips = cs.textOverflow === 'ellipsis' || cs.overflowX === 'hidden';
    if (!clips) continue;
    if (el.scrollWidth > el.clientWidth + 1 && own(el)) {
      out.clipped.push({ el: label(el), text: own(el).slice(0, 70), client: el.clientWidth, scroll: el.scrollWidth, title: !!el.getAttribute('title') });
    }
  }
  // 2. nút / ô nhập bị che hoặc tràn ngoài khung nhìn
  for (const el of all) {
    if (!/^(BUTTON|INPUT|SELECT|A|LABEL)$/.test(el.tagName) && !el.matches('[role=button],.btn,.tab-btn')) continue;
    if (el.type === 'hidden' || el.type === 'checkbox' || el.type === 'radio') continue;
    const r = el.getBoundingClientRect();
    let reason = null;
    if (r.right > vw + 1 || r.left < -1) reason = 'ngoài khung nhìn ' + Math.round(r.left) + '..' + Math.round(r.right) + '/' + vw;
    else {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const pr = p.getBoundingClientRect();
        if (r.right > pr.right + 2 || r.left < pr.left - 2) {
          const scrollable = /auto|scroll/.test(cs.overflowX);
          if (!scrollable) { reason = 'bị ' + label(p) + ' cắt'; break; }
        }
      }
    }
    if (reason) out.controlsCut.push({ el: label(el), text: (el.innerText || el.value || el.placeholder || '').slice(0, 40), reason });
  }
  // 3. tương phản
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map(s => parseFloat(s)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = (el) => { let acc = { r: 255, g: 255, b: 255 }; const stack = []; for (let p = el; p; p = p.parentElement) { const ps = getComputedStyle(p); const c = parse(ps.backgroundColor); if (ps.backgroundImage !== 'none' && !(c && c.a >= 1)) return null; if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } } const base = document.body.classList.contains('light-theme') ? { r: 255, g: 255, b: 255 } : { r: 15, g: 23, b: 42 }; acc = base; for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; acc = { r: c.r * c.a + acc.r * (1 - c.a), g: c.g * c.a + acc.g * (1 - c.a), b: c.b * c.a + acc.b * (1 - c.a) }; } return acc; };
  const seenContrast = new Set();
  for (const el of all) {
    const t = own(el);
    if (!t || t.length < 2) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el); // null: text over a gradient or image, which this check cannot read
    if (!bg) continue;
    const a = fg.a === undefined ? 1 : fg.a;
    const mix = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
    const l1 = lum(mix), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(cs.fontSize);
    const need = size >= 18 || (size >= 14 && parseInt(cs.fontWeight, 10) >= 700) ? 3 : 4.5;
    if (ratio < need - 0.3) {
      const key = label(el) + '|' + cs.color + '|' + Math.round(ratio * 10);
      if (seenContrast.has(key)) continue; seenContrast.add(key);
      out.lowContrast.push({ el: label(el), text: t.slice(0, 50), ratio: Math.round(ratio * 100) / 100, need, color: cs.color, size });
    }
  }
  // 4. tiếng Anh còn sót
  const EN = /\\b(Loading|Error|Save|Cancel|Delete|Search|Export|Import|Total|Date|Name|Status|Close|None|Yes|No|Add|Edit|Print|Submit|Success|Failed|Warning|Download|Upload|Refresh|Reset|Filter|All|Description|Amount|Balance|Debit|Credit|Customer|Supplier|Invoice|Sync|Settings|Report|Account|Password|Username|Login|Logout|Undefined|NaN|null|undefined)\\b/;
  const seenEn = new Set();
  for (const el of all) {
    const t = own(el);
    if (!t || t.length > 120) continue;
    if (/^[A-Z0-9 .,:/()\\-]{2,}$/.test(t) && !/[A-Z]{4,}/.test(t)) continue;
    const m = t.match(EN);
    if (!m) continue;
    // bỏ qua dòng có dấu tiếng Việt: đó là câu tiếng Việt có từ vay mượn
    if (/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(t)) { if (/\\b(undefined|NaN|null)\\b/.test(t)) out.english.push({ el: label(el), text: t.slice(0, 80), word: m[1] }); continue; }
    if (seenEn.has(t)) continue; seenEn.add(t);
    out.english.push({ el: label(el), text: t.slice(0, 80), word: m[1] });
  }
  // 5. cột số không căn phải
  const NUM = /^[-(]?\\d{1,3}([.,]\\d{3})+([.,]\\d+)?\\)?(\\s*₫|\\s*đ)?$/;
  for (const table of view.querySelectorAll('table')) {
    if (!vis(table) || inHiddenPanel(table)) continue;
    const rows = Array.from(table.tBodies[0] ? table.tBodies[0].rows : table.rows).slice(0, 25);
    const cols = {};
    for (const row of rows) {
      Array.from(row.cells).forEach((cell, i) => {
        const t = (cell.innerText || '').trim();
        if (!NUM.test(t)) return;
        const al = getComputedStyle(cell).textAlign;
        const c = cols[i] || (cols[i] = { n: 0, notRight: 0, sample: t, align: al });
        c.n++; if (!/right|end/.test(al)) c.notRight++;
      });
    }
    for (const [i, c] of Object.entries(cols)) if (c.notRight > 0) out.numAlign.push({ table: label(table), col: Number(i), numeric: c.n, notRight: c.notRight, sample: c.sample, align: c.align, head: table.tHead && table.tHead.rows[0] && table.tHead.rows[0].cells[i] ? table.tHead.rows[0].cells[i].innerText.trim().slice(0, 30) : '' });
  }
  // 6. nhãn Nợ/Có
  const seenNc = new Set();
  for (const el of all) {
    const t = own(el);
    if (!t || t.length > 50) continue;
    if (/(\\((Nợ|Có)\\)|(^|[^\\p{L}])(Nợ|Có)($|[^\\p{L}]))/u.test(t) && !seenNc.has(t)) { seenNc.add(t); out.nocoLabels.push(t); }
  }
  out.nocoLabels = out.nocoLabels.slice(0, 40);
  // 6b. định dạng lạ: ngày ISO, NaN/undefined, số lẻ dài, số tiền kiểu Mỹ (1,234)
  out.format = [];
  const seenFmt = new Set();
  for (const el of all) {
    const t = own(el);
    if (!t || t.length > 200) continue;
    let why = null;
    if (/\\b\\d{4}-\\d{2}-\\d{2}\\b/.test(t)) why = 'ngày ISO';
    else if (/\\bNaN\\b|\\bundefined\\b|\\[object|Invalid Date|\\bnull\\b/.test(t)) why = 'giá trị lỗi';
    else if (/\\d\\.\\d{6,}/.test(t)) why = 'số lẻ dài';
    else if (/(^|\\s)\\d{1,3}(,\\d{3})+(\\s|$)/.test(t) && !/[,.]\\d{2}(\\s|$)/.test(t.replace(/\\d{1,3}(,\\d{3})+/, ''))) why = 'số kiểu 1,234';
    if (why && !seenFmt.has(t)) { seenFmt.add(t); out.format.push({ el: label(el), text: t.slice(0, 80), why }); }
  }
  // 7. ô trống: bảng có cột mà mọi dòng đều trống
  for (const table of view.querySelectorAll('table')) {
    if (!vis(table) || inHiddenPanel(table) || !table.tHead || !table.tBodies[0]) continue;
    const rows = Array.from(table.tBodies[0].rows).filter(r => r.cells.length === table.tHead.rows[0].cells.length);
    if (rows.length < 3) continue;
    Array.from(table.tHead.rows[0].cells).forEach((th, i) => {
      if (rows.every(r => !(r.cells[i].innerText || '').trim() || (r.cells[i].innerText || '').trim() === '-')) out.empty.push({ table: label(table), col: i, head: th.innerText.trim().slice(0, 30), rows: rows.length });
    });
  }
  out.overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  // bảng phải cuộn ngang: số px bị khuất (chỉ để xem, không phải lỗi)
  out.hscroll = Array.from(view.querySelectorAll('.table-responsive')).filter(vis).map(w => ({ el: label(w), hidden: w.scrollWidth - w.clientWidth, id: (w.querySelector('table') || {}).id || '' })).filter(x => x.hidden > 1);
  if (isModal) {
    const box = view.querySelector('.modal-content-container') || view.firstElementChild;
    const r = box.getBoundingClientRect();
    const foot = Array.from(view.querySelectorAll('button[type=submit], .modal-footer button')).filter(vis).map(b => { const br = b.getBoundingClientRect(); return { text: (b.innerText || '').trim().slice(0, 30), top: Math.round(br.top), bottom: Math.round(br.bottom), right: Math.round(br.right) }; });
    out.modalBox = { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), vw, vh: window.innerHeight, scrollH: box.scrollHeight, clientH: box.clientHeight };
    out.modalFooterOffscreen = foot.filter(b => b.bottom > window.innerHeight || b.top < 0 || b.right > vw);
  }
  return out;
}`;

module.exports = async (qc) => {
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  const results = {};
  for (const theme of ['light', 'dark']) {
    await qc.js(`(() => { const light = ${theme === 'light'}; if (document.body.classList.contains('light-theme') !== light) toggleTheme(); })()`);
    for (const tab of TABS) {
      await qc.js(`(async () => { switchTab(${JSON.stringify(tab)}); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
      await qc.wait(400);
      const extra = tab === 'dashboard' ? ['.header', '.sidebar', '#horizon-band'] : [];
      results[`${theme}/${tab}`] = await qc.js(`(${PAGE_LINT})(${JSON.stringify('#view-' + tab)}, ${JSON.stringify(extra)})`);
    }
    // Các tab con (Hóa đơn / Đơn đặt hàng / Trả lại..., Tổng quan / Khách cá nhân... của Công nợ).
    for (const tab of TABS) {
      await qc.js(`switchTab(${JSON.stringify(tab)})`);
      await qc.wait(250);
      const ids = await qc.js(`Array.from(document.querySelectorAll('#view-${tab} .sub-tab-btn, #view-${tab} [id^="debts-tab-btn-"]')).map(b => b.id).filter(Boolean)`);
      for (const bid of ids.slice(1)) {
        await qc.js(`document.getElementById(${JSON.stringify(bid)}).click()`);
        await qc.wait(500);
        results[`${theme}/${tab}#${bid}`] = await qc.js(`(${PAGE_LINT})(${JSON.stringify('#view-' + tab)}, [])`);
        if (theme === 'light') await qc.shot(`sub-${tab}-${bid}`);
      }
      if (ids.length > 1) await qc.js(`document.getElementById(${JSON.stringify(ids[0])}).click()`);
    }
    // Tab báo cáo và thuế có nhiều loại báo cáo sau một ô chọn: quét từng loại.
    for (const [tab, sel] of [['reports', '#select-report-type'], ['tax', '#tax-reports-root select']]) {
      await qc.js(`switchTab(${JSON.stringify(tab)})`);
      await qc.wait(300);
      const values = await qc.js(`Array.from(document.querySelector(${JSON.stringify(sel)}).options).map(o => o.value)`);
      for (const value of values.slice(1)) {
        await qc.js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await qc.wait(500);
        results[`${theme}/${tab}:${value}`] = await qc.js(`(${PAGE_LINT})(${JSON.stringify('#view-' + tab)}, [])`);
        if (theme === 'light') await qc.shot(`variant-${tab}-${value}`);
      }
    }
    for (const id of MODALS) {
      await qc.js(`(() => { switchTab('dashboard'); openModal(${JSON.stringify(id)}); })()`);
      await qc.wait(500);
      results[`${theme}/${id}`] = await qc.js(`(${PAGE_LINT})(${JSON.stringify('#' + id)}, [])`);
      if (theme === 'light') await qc.shot(`modal-${id}`);
      await qc.js(`closeModal(${JSON.stringify(id)})`);
    }
  }
  const counts = {};
  for (const [k, v] of Object.entries(results)) counts[k] = Object.fromEntries(Object.entries(v).map(([n, a]) => [n, Array.isArray(a) ? a.length : a]));
  return { counts, results };
};
