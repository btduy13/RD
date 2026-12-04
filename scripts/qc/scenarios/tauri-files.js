'use strict';
// A3 check, for both harnesses (real-app-harness.js and tauri-harness.js): Excel export, backup, log, Excel
// template, URL decisions and the version/boot calls, through window.electronAPI. Both harnesses point userData and
// Downloads at temp folders and record opens instead of launching apps. `answers` has the paths replaced by
// <userData>/<downloads> so the Electron and Tauri reports compare as they are.
// The report holds no state content: only sizes, counts and file names.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SUPABASE = 'https://abcdefgh.supabase.co/auth/v1/verify?type=recovery';
const VIETQR = 'https://img.vietqr.io/image/970436-0123456789-compact2.png?amount=150000&addInfo=PT0001';
const FOREIGN = 'file:///C:/Windows/System32/calc.exe';
const FOREIGN_HOST = 'https://example.com/';
const TEMPLATES = ['Ban_hang.xlsx', 'P-MAU DAU BON 34.xlsx'];
const root = path.join(__dirname, '..', '..', '..');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);

module.exports = async (qc) => {
  const { userData, downloads } = qc;
  if (![userData, downloads].every(dir => /te?mp/i.test(dir || ''))) {
    throw new Error(`refusing to run: userData ${userData} is not a temp folder`);
  }
  const hide = (value) => JSON.parse(JSON.stringify(value)
    .split(JSON.stringify(userData).slice(1, -1)).join('<userData>')
    .split(JSON.stringify(downloads).slice(1, -1)).join('<downloads>')
    .replace(/RD_Backup_\d{8}_\d{6}_\d{3}_[0-9a-f]{8}\.json/g, 'RD_Backup_<time>_<random>.json'));

  const page = await qc.js(`(async () => {
    const api = window.electronAPI;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Mã', 'Số lượng'], ['QC1', 1]]), 'Trang 1');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['QC2', 2]]), 'Trang 2');
    const base64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    const out = {};
    out.exportExcel = await api.saveExcelAndOpen('QC xuất: báo cáo?.xlsx', base64);
    out.exportExe = await api.saveExcelAndOpen('run.exe', base64);
    out.exportEmpty = await api.saveExcelAndOpen('x.xlsx', '');
    out.backup = await api.saveBackupOnExit(JSON.stringify(state));
    out.backupBad = await api.saveBackupOnExit('[1,2]');
    out.backupFolder = await api.openBackupFolder();
    out.log = await api.writeLog('[QC] tauri-files một dòng log');
    out.templates = {};
    for (const name of ${JSON.stringify(TEMPLATES)}) {
      const r = await api.readExcelFile(name);
      out.templates[name] = r.ok ? { ok: true, encoding: r.encoding, bytes: atob(r.data).length, data: r.data } : r;
    }
    out.templateMissing = await api.readExcelFile('khong-co.xlsx');
    out.templateTraversal = await api.readExcelFile('../package.json.xlsx');
    out.urls = {
      supabase: await api.openExternalUrl(${JSON.stringify(SUPABASE)}),
      vietqr: await api.openExternalUrl(${JSON.stringify(VIETQR)}),
      foreign: await api.openExternalUrl(${JSON.stringify(FOREIGN)}),
      foreignHost: await api.openExternalUrl(${JSON.stringify(FOREIGN_HOST)})
    };
    out.version = await api.getLocalVersion();
    out.bootSessionId = await api.getBootSessionId();
    return out;
  })()`);

  const exportPath = page.exportExcel && page.exportExcel.filePath;
  const exported = exportPath && fs.existsSync(exportPath) ? fs.readFileSync(exportPath) : null;
  const backupPath = page.backup && page.backup.path;
  const backupText = backupPath && fs.existsSync(backupPath) ? fs.readFileSync(backupPath, 'utf8') : '';
  let backupParses = false;
  try { backupParses = !!JSON.parse(backupText) && typeof JSON.parse(backupText) === 'object'; } catch (_) { /* reported */ }
  const logPath = path.join(userData, 'sync_debug.log');
  const logLines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n') : [];
  const templates = Object.fromEntries(TEMPLATES.map((name) => {
    const r = page.templates[name];
    const onDisk = [path.join(root, 'excel', name), path.join(root, 'excel', 'phieu mau', name)].find(f => fs.existsSync(f));
    if (!r.ok) return [name, r];
    return [name, { ok: true, encoding: r.encoding, bytes: r.bytes, sameAsFile: sha(Buffer.from(r.data, 'base64')) === sha(fs.readFileSync(onDisk)) }];
  }));

  const checks = {
    exportExists: !!exported,
    exportZipHeader: !!exported && exported.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
    // Read back by the page's own SheetJS, from the bytes on disk.
    exportSheets: exported ? await qc.js(`XLSX.read(${JSON.stringify(exported.toString('base64'))}, { type: 'base64' }).SheetNames`) : [],
    exportInDownloads: !!exportPath && path.dirname(exportPath) === downloads,
    backupInTempFolder: !!backupPath && path.dirname(backupPath) === path.join(userData, 'backup'),
    backupParses,
    backupBytes: backupText.length,
    backupFilesInFolder: fs.readdirSync(path.join(userData, 'backup')).filter(f => f.startsWith('RD_Backup_')).length,
    logLastLine: (logLines[logLines.length - 1] || '').replace(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] /, '[<ISO time>] '),
    opened: qc.opened().map(o => hide(o))
  };
  const answers = hide({ ...page, templates, checks, backup: { ...page.backup } });
  return { shell: qc.shell, answers };
};
