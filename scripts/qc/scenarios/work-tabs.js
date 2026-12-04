'use strict';
// Tab "Tài sản & dự phòng" và "Tiền lương" sau khi làm lại giao diện: chụp trạng thái thật (rỗng) rồi tạo tài sản,
// trích khấu hao, thêm nhân viên, lập bảng lương trên BẢN SAO CSDL để chụp trạng thái có dữ liệu. Kiểm tra tràn ngang,
// lỗi console, theme tối, cửa sổ 1024px.
// The only console errors this scenario ignores: the app runs offline here, so its update check and its web font and CDN script fail,
// and the Tauri build's CSP refuses the update check's fetches. Anything else (a ReferenceError in an update function, say) counts.
const UPDATE_HOSTS = /(?:api\.github\.com|raw\.githubusercontent\.com|cdn\.jsdelivr\.net)/.source;
const BENIGN = [
  /^Check update error: Error: Không thể kết nối máy chủ cập nhật/,
  /^Failed to load resource: net::ERR_NAME_NOT_RESOLVED \(https:\/\/(?:fonts\.googleapis\.com|cdn\.jsdelivr\.net)\//,
  new RegExp(`^Connecting to 'https://${UPDATE_HOSTS}/[^']*' violates the following Content Security Policy directive`),
  new RegExp(`^Fetch API cannot load https://${UPDATE_HOSTS}/\\S* Refused to connect because it violates the document's Content Security Policy`)
];

module.exports = async (qc) => {
  const t0 = Date.now();
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  await qc.js(`(() => { if (!document.body.classList.contains('light-theme')) toggleTheme(); try { localStorage.removeItem('rd.assetsView'); } catch (_) {} })()`);
  const shot0 = qc.shot; qc.shot = async (n) => { await qc.js("document.querySelectorAll('.toast').forEach(t => t.remove())"); return shot0(n); };
  const settle = () => qc.js(`new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 300))`);
  const scrollTo = async (sel, block = 'start') => { await qc.js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) el.scrollIntoView({ block: ${JSON.stringify(block)} }); })()`); await settle(); };
  const info = () => qc.js(`(() => {
    const view = document.querySelector('.tab-view.active') || document.querySelector('.tab-view:not([hidden])');
    const over = [...document.querySelectorAll('.wk-card')].filter(c => c.offsetParent && c.scrollWidth > c.clientWidth + 1).map(c => (c.querySelector('.wk-title') || {}).textContent);
    return { overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, cardsOverflowing: over,
      cards: [...document.querySelectorAll('.wk-card')].filter(c => c.offsetParent).map(c => (c.querySelector('.wk-title') || {}).textContent) };
  })()`);
  const out = { steps: {} };
  const step = async (name, fn) => { try { out.steps[name] = { ...(await fn() || {}), ...(await info()) }; } catch (e) { out.steps[name] = { error: String(e && e.stack || e) }; } };

  // ---- Tài sản: trạng thái thật ----
  await qc.js(`switchTab('assets')`); await settle();
  await step('assets-real', async () => {
    const r = await qc.js(`({ view: getAssetsView(), faHidden: document.getElementById('fixed-assets-root').hidden, prHidden: document.getElementById('provisions-root').hidden,
      counts: [...document.querySelectorAll('[data-assets-view] .wk-count')].map(c => c.textContent), picks: document.querySelectorAll('.wk-pick').length })`);
    r.shot = await qc.shot('01-assets-real'); return r;
  });
  await step('assets-picked', async () => {
    await qc.js(`(() => { const boxes = [...document.querySelectorAll('.wk-pick input')]; boxes.slice(0, 3).forEach(b => { b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true })); }); })()`);
    await settle();
    const r = await qc.js(`({ text: document.querySelector('.wk-pick-text').textContent, btn: document.querySelector('#fa-pick-bar button').textContent, disabled: document.querySelector('#fa-pick-bar button').disabled })`);
    r.shot = await qc.shot('02-assets-picked'); return r;
  });
  await step('assets-form', async () => {
    await qc.js(`createFixedAssetFromPicked()`); await settle();
    await scrollTo('.wk-form');
    const r = await qc.js(`({ name: document.getElementById('fa-name').value, cost: document.getElementById('fa-cost').value, months: document.getElementById('fa-months').value })`);
    r.shot = await qc.shot('03-assets-form'); return r;
  });
  await step('assets-saved', async () => {
    await qc.js(`(async () => { document.getElementById('fa-name').value = 'Xe tải (3 đợt)'; document.getElementById('fa-start').value = '2025-07';
      await saveFixedAsset({ preventDefault() {} });
      editFixedAsset(''); document.getElementById('fa-name').value = 'Máy in văn phòng'; document.getElementById('fa-kind').value = 'ccdc';
      document.getElementById('fa-asset-acc').value = '242'; document.getElementById('fa-cost').value = '12500000'; document.getElementById('fa-start').value = '2025-03';
      document.getElementById('fa-months').value = '48'; document.getElementById('fa-disposed').value = '2026-06-30';
      await saveFixedAsset({ preventDefault() {} });
      fixedAssetsUi.runMonth = '2026-11'; renderFixedAssetsTab();
      await postFixedAssetDepreciation('2026-11', true); })()`);
    await settle();
    await qc.js(`document.querySelectorAll('.toast').forEach(t => t.remove())`);
    await scrollTo('#fa-reg-title');
    const r = await qc.js(`({ assets: state.fixedAssets.length, rows: document.querySelectorAll('#fixed-assets-root tbody tr').length, warn: document.querySelectorAll('.wk-warn-list li').length,
      dep: state.vouchers.filter(faIsDepVoucher).length, months: document.querySelectorAll('.wk-month').length })`);
    r.shot = await qc.shot('04-assets-register'); await scrollTo('#fa-dep-title'); r.shot2 = await qc.shot('05-assets-dep'); return r;
  });

  // ---- Dự phòng ----
  await step('prov-top', async () => {
    await qc.js(`setAssetsView('provisions')`); await settle(); await qc.js(`window.scrollTo(0,0); document.querySelector('.main-content') && (document.querySelector('.main-content').scrollTop = 0)`);
    await scrollTo('#view-assets .sub-tabs-bar');
    const r = await qc.js(`({ rows: document.querySelectorAll('#prov-list tbody tr').length, count: document.getElementById('prov-filter-count').textContent, rungs: [...document.querySelectorAll('.wk-rung')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()),
      more: (document.querySelector('.wk-more span') || {}).textContent, height: document.getElementById('view-assets').scrollHeight })`);
    r.shot = await qc.shot('06-prov-top'); await scrollTo('.wk-ladder'); r.shot2 = await qc.shot('07-prov-list'); return r;
  });
  await step('prov-filter', async () => {
    await qc.js(`(() => { const s = document.querySelector('.wk-search'); s.focus(); s.value = 'bán lẻ'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await settle();
    const r1 = await qc.js(`({ rows: document.querySelectorAll('#prov-list tbody tr').length, count: document.getElementById('prov-filter-count').textContent, focusKept: document.activeElement === document.querySelector('.wk-search') })`);
    await qc.js(`(() => { const s = document.querySelector('.wk-search'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-prov-band="30"]').click(); })()`);
    await settle();
    const r2 = await qc.js(`({ rows: document.querySelectorAll('#prov-list tbody tr').length, count: document.getElementById('prov-filter-count').textContent, pressed: document.querySelector('[data-prov-band="30"]').getAttribute('aria-pressed') })`);
    await qc.js(`document.querySelector('[data-prov-band="30"]').click()`);
    await qc.js(`(async () => { const c = document.querySelector('#prov-list tbody input[type=checkbox]'); c.checked = true; await toggleProvisionEvidence(JSON.parse(c.getAttribute('onchange').match(/toggleProvisionEvidence\\((".*?")/)[1]), true); })()`);
    await settle();
    const r3 = await qc.js(`({ deductible: document.querySelectorAll('#provisions-root .wk-fig dd')[1].textContent, note: document.querySelectorAll('#provisions-root .wk-fig dd')[2].textContent })`);
    await qc.js(`setProvisionFilter('limit', 100)`); await settle();
    const r4 = await qc.js(`({ rows: document.querySelectorAll('#prov-list tbody tr').length })`);
    await scrollTo('#prov-wo-title'); const shot = await qc.shot('08-prov-writeoff');
    return { search: r1, band: r2, evidence: r3, more: r4, shot };
  });

  await step('prov-tick-keeps-scroll', async () => {
    await scrollTo('#prov-list tbody tr:nth-child(40)', 'center');
    return qc.js(`(async () => {
      const sc = (() => { let el = document.querySelector('#prov-list'); while (el && el !== document.body) { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el; el = el.parentElement; } return document.scrollingElement; })();
      const row = document.querySelector('#prov-list tbody tr:nth-child(40)');
      const before = sc.scrollTop, topBefore = Math.round(row.getBoundingClientRect().top);
      const c = row.querySelector('input[type=checkbox]');
      await toggleProvisionEvidence(JSON.parse(c.getAttribute('onchange').match(/toggleProvisionEvidence\\((".*?")/)[1]), true);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const row2 = document.querySelector('#prov-list tbody tr:nth-child(40)');
      return { before, after: sc.scrollTop, topBefore, topAfter: row2 ? Math.round(row2.getBoundingClientRect().top) : null, checked: !!(row2 && row2.querySelector('input:checked')) };
    })()`);
  });
  await step('dash-action', async () => {
    await qc.js(`setAssetsView('assets'); switchTab('dashboard')`); await settle();
    await qc.js(`runDashboardAction('assets:provisions')`); await settle();
    const a = await qc.js(`({ view: getAssetsView(), prHidden: document.getElementById('provisions-root').hidden })`);
    await qc.js(`runDashboardAction('assets:assets')`); await settle();
    const b = await qc.js(`({ view: getAssetsView(), faHidden: document.getElementById('fixed-assets-root').hidden })`);
    await qc.js(`setAssetsView('provisions')`);
    return { a, b };
  });

  // ---- Tiền lương ----
  await qc.js(`switchTab('payroll')`); await settle();
  await step('payroll-real', async () => {
    await scrollTo('#payroll-accrual-root');
    const r = await qc.js(`({ months: document.querySelectorAll('.wk-matrix tbody tr:not(.wk-group-row)').length, warn: document.querySelectorAll('.wk-cell-item.is-warn').length,
      items: document.querySelectorAll('.wk-cell-item').length, figs: [...document.querySelectorAll('#payroll-accrual-root .wk-fig dd:not(.wk-fig-note)')].map(d => d.textContent) })`);
    r.shot = await qc.shot('09-payroll-accrual'); await scrollTo('.wk-matrix tbody tr:nth-child(12)'); r.shot2 = await qc.shot('10-payroll-matrix');
    await scrollTo('#pr-sheet-title'); r.shot3 = await qc.shot('11-payroll-empty'); return r;
  });
  await step('payroll-filled', async () => {
    await qc.js(`(async () => {
      const add = async (id, name, gross, ins, dep) => { editPayrollEmployee(''); document.getElementById('pe-id').value = id; document.getElementById('pe-name').value = name;
        document.getElementById('pe-insSalary').value = ins; document.getElementById('pe-baseSalary').value = gross; document.getElementById('pe-dependants').value = dep;
        await savePayrollEmployee({ preventDefault() {} }); };
      await add('NV001', 'Nguyễn Văn An', 18000000, 6000000, 1);
      await add('NV002', 'Trần Thị Bình', 12500000, 5500000, 0);
      editPayrollEmployee('');
    })()`);
    await settle(); await scrollTo('.wk-form'); const formShot = await qc.shot('12-payroll-emp-form');
    await qc.js(`editPayrollEmployee(null); payrollUi.period = '2026-11'; renderPayrollTab(); createPayroll();`); await settle();
    await qc.js(`document.querySelectorAll('.toast').forEach(t => t.remove())`);
    await scrollTo('#pr-sheet-title');
    const r = await qc.js(`({ lines: document.querySelectorAll('.wk-sheet tbody tr').length, figs: [...document.querySelectorAll('#payroll-root .wk-fig dd:not(.wk-fig-note)')].map(d => d.textContent) })`);
    r.formShot = formShot; r.shot = await qc.shot('13-payroll-sheet'); await scrollTo('#pr-emp-title'); r.shot2 = await qc.shot('14-payroll-emps-tax'); return r;
  });

  // ---- Theme tối, 1024px ----
  await step('dark', async () => {
    await qc.js(`toggleTheme()`); await settle(); await scrollTo('#payroll-accrual-root');
    const a = await qc.shot('15-dark-payroll');
    await qc.js(`switchTab('assets')`); await settle(); await scrollTo('#view-assets .sub-tabs-bar'); const b = await qc.shot('16-dark-prov');
    await qc.js(`setAssetsView('assets')`); await settle(); await scrollTo('#fa-reg-title'); const c = await qc.shot('17-dark-assets');
    await qc.js(`toggleTheme()`); await settle(); return { shots: [a, b, c] };
  });
  await step('narrow', async () => {
    qc.win.setContentSize(1024, 800); await qc.wait(400); await settle(); await scrollTo('#fa-reg-title');
    const a = await qc.shot('18-narrow-assets');
    await qc.js(`switchTab('payroll')`); await settle(); await scrollTo('#payroll-accrual-root'); const b = await qc.shot('19-narrow-payroll');
    await qc.js(`switchTab('assets'); setAssetsView('provisions')`); await settle(); await scrollTo('.wk-ladder'); const c = await qc.shot('20-narrow-prov');
    return { shots: [a, b, c] };
  });
  await step('zoom130', async () => {
    qc.win.setContentSize(1440, 900); await qc.wait(300);
    await qc.js(`document.body.style.zoom = '1.3'`); await settle();
    const r = await qc.shot('21-zoom-prov');
    await qc.js(`document.body.style.zoom = ''`); return { shot: r };
  });
  out.errors = qc.errorsSince(t0).filter(e => !BENIGN.some(re => re.test(e.message))).map(e => `${e.message} @ ${e.source}`);
  return out;
};
