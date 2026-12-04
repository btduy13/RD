'use strict';
const { isBenign } = require('../benign-console');
// Đi qua 14 tab ở cả hai theme: tab hiện đúng, không lỗi console mới, không tràn ngang, có dải chân trời. Chụp ảnh từng tab.
const TABS = ['dashboard', 'purchase', 'sales', 'inventory', 'partners', 'debts', 'cash', 'reports', 'tax', 'assets', 'payroll', 'logs', 'excel-hub', 'settings'];

module.exports = async (qc) => {
  await qc.js(`document.head.insertAdjacentHTML('beforeend', '<style id="qc-no-anim">*,*::before,*::after{animation:none!important;transition:none!important}</style>')`);
  const rows = [];
  for (const theme of ['light', 'dark']) {
    await qc.js(`(() => { const light = ${theme === 'light'}; if (document.body.classList.contains('light-theme') !== light) toggleTheme(); })()`);
    for (const tab of TABS) {
      const t = Date.now();
      const info = await qc.js(`(async () => {
        const t0 = performance.now();
        switchTab(${JSON.stringify(tab)});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const ms = Math.round(performance.now() - t0);
        const view = document.getElementById('view-${tab}');
        const band = document.getElementById('horizon-band');
        const menu = document.querySelector('.menu-item.active');
        const doc = document.documentElement;
        const overflowX = doc.scrollWidth - doc.clientWidth;
        const header = document.querySelector('.header');
        return {
          ms,
          active: !!view && view.classList.contains('active-tab'),
          visible: !!view && view.offsetHeight > 0,
          activeMenu: menu ? menu.getAttribute('data-tab') : null,
          title: (document.getElementById('page-display-title') || {}).innerText || '',
          bandRendered: !!band && band.children.length > 0 && band.offsetHeight > 0,
          bandStatus: (document.querySelector('.horizon-status') || {}).innerText || '',
          overflowX,
          headerOverflow: header ? header.scrollWidth - header.clientWidth : null,
          lightTheme: document.body.classList.contains('light-theme')
        };
      })()`);
      await qc.wait(250);
      const errors = qc.errorsSince(t).filter(e => !isBenign(e.message)).map(e => `${e.message} @${e.source}`);
      const file = await qc.shot(`${theme}-${tab}`);
      rows.push({ theme, tab, ...info, errors, shot: file });
    }
  }
  const problems = rows.filter(r => !r.active || !r.visible || r.activeMenu !== r.tab || !r.bandRendered || r.overflowX > 1 || r.errors.length);
  return { rows, problems: problems.map(p => ({ theme: p.theme, tab: p.tab, active: p.active, visible: p.visible, activeMenu: p.activeMenu,
    band: p.bandRendered, overflowX: p.overflowX, errors: p.errors })) };
};
