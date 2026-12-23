'use strict';
// Xuất Excel trên app thật với BẢN SAO CSDL:
//  1. Tab Công ty: file của mỗi công ty có một sheet cho từng mã mà màn hình liệt kê.
//  2. Xuất lại khi file cũ đang bị Excel khóa ghi: bản mới vẫn được lưu, với tên khác, và người dùng được báo.
//  3. "Xuất chi tiết công nợ" toàn sổ xong trong vài giây.
// Báo cáo chỉ có số lượng, không có tên hay mã đối tác.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

module.exports = async (qc) => {
  const t0 = Date.now();
  const files = () => fs.readdirSync(qc.downloads).filter(f => f.endsWith('.xlsx'));
  const waitForFile = async (known, ms) => {
    for (let i = 0; i < ms / 100; i++) {
      const fresh = files().find(f => !known.includes(f));
      if (fresh) { await qc.wait(200); return fresh; }
      await qc.wait(100);
    }
    return '';
  };
  // Công ty 4–12 mã có nhiều mã không phát sinh nhất: đúng tình huống bị thiếu sheet.
  const target = await qc.js(`(async () => {
    switchTab('debts'); switchDebtsViewTab('company');
    await new Promise(r => setTimeout(r, 500));
    const idle = g => g.children.filter(c => !c.debitTrans && !c.creditTrans).length;
    const best = filteredCompanyGroupedList.filter(g => g.childIds.length >= 4 && g.childIds.length <= 12).sort((a, b) => idle(b) - idle(a))[0];
    debtsCompanyPage = Math.floor(filteredCompanyGroupedList.indexOf(best) / 30) + 1;
    renderDebtsCompanyGroupedTable();
    return { idx: filteredCompanyGroupedList.indexOf(best), listed: best.childIds.length, idle: idle(best) };
  })()`);
  const click = () => qc.js(`document.querySelector('.company-export-excel[data-idx="${target.idx}"]').click()`);

  await click();
  const first = await waitForFile([], 10000);
  const projectSheets = first ? await qc.js(`XLSX.read(${JSON.stringify(fs.readFileSync(path.join(qc.downloads, first)).toString('base64'))}, { type: 'base64' }).SheetNames.length - 1`) : -1;

  // Giữ file như Excel: người khác chỉ được đọc.
  const lock = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open($env:QC_LOCK,'Open','ReadWrite','Read'); 'locked'; Start-Sleep 30`], { env: { ...process.env, QC_LOCK: path.join(qc.downloads, first) } });
  await new Promise(resolve => { lock.stdout.once('data', resolve); setTimeout(resolve, 10000); });
  const known = files();
  await click();
  const second = await waitForFile(known, 5000);
  const toasts = await qc.js(`[...document.querySelectorAll('.toast')].map(t => t.innerText)`);
  lock.kill();

  const before = files();
  const started = Date.now();
  await qc.js(`exportDebtsToExcelDetailed()`);
  const detailedMs = Date.now() - started;
  const detailed = !!(await waitForFile(before, 10000));

  const lockedReexport = { saved: !!second, renamed: / \(2\)\.xlsx$/.test(second), told: toasts.some(t => t.includes('(2).xlsx')) };
  const errors = qc.errorsSince(t0).filter(e => !/Failed to fetch|net::|ERR_|blocked/i.test(e.message)).map(e => `${e.message} @ ${e.source}`);
  const pass = target.idle > 0 && projectSheets === target.listed && lockedReexport.saved && lockedReexport.renamed && lockedReexport.told && detailed && detailedMs < 8000;
  return { pass, listed: target.listed, idle: target.idle, projectSheets, lockedReexport, detailed, detailedMs, errors };
};
