'use strict';
// Electron -> Tauri switch keeps the browser-side state (js/core/browser-storage-carry.js). Two runs on one data folder:
//   electron scripts/qc/real-app-harness.js --keep --scenario scripts/qc/scenarios/carry-storage.js --out <dir>
//     sets the dark theme, a font scale and printer settings through the app, then closes the window like a user, which
//     writes <userData>/data/browser-storage.json. Prints the data folder.
//   node scripts/qc/tauri-harness.js --db <userData>/data/rd_local.db --scenario scripts/qc/scenarios/carry-storage.js ...
//     starts on an empty WebView2 profile and checks the same values are there.
const fs = require('fs');
const path = require('path');

const PRINTER = { printPaperSize: 'A4', printCopies: 3, printPrinterDeviceName: 'QC Carry Printer', printDestination: 'pdf' };
const FONT_SCALE = 1.15;

const read = (qc) => qc.js(`({
  prefs: getUserPrefs(),
  dark: !document.body.classList.contains('light-theme'),
  marker: localStorage.getItem('rd_browser_storage_imported'),
  storage: Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]))
})`);

module.exports = async (qc) => {
  if (qc.shell === 'electron') {
    await qc.js(`(() => {
      if (document.body.classList.contains('light-theme')) toggleTheme();
      applyFontSizeScale(${FONT_SCALE});
      saveUserPrefs(${JSON.stringify(PRINTER)});
    })()`);
    const before = await read(qc);
    const snapshotFile = path.join(qc.userData, 'data', 'browser-storage.json');
    const startupExport = fs.statSync(snapshotFile).mtimeMs;
    console.log(`[carry] data folder ${path.dirname(snapshotFile)}`);
    // A user closing the window: main.js saves, writes the snapshot, then quits the app (and this harness with it).
    qc.win.close();
    for (let i = 0; i < 200 && fs.statSync(snapshotFile).mtimeMs === startupExport; i++) await qc.wait(100);
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    fs.writeFileSync(path.join(qc.outDir, 'electron-before-close.json'), JSON.stringify({ before, snapshot }, null, 2));
    return { snapshotKeys: Object.keys(snapshot.keys) };
  }

  const after = await read(qc);
  const p = after.prefs;
  const failures = [];
  if (!after.marker) failures.push('import marker missing');
  if (!after.dark) failures.push('theme is not dark');
  if (p.fontScale !== FONT_SCALE) failures.push(`fontScale ${p.fontScale}`);
  for (const [k, v] of Object.entries(PRINTER)) if (p[k] !== v) failures.push(`${k} ${JSON.stringify(p[k])}`);
  if (failures.length) throw new Error(`carried values missing: ${failures.join(', ')}`);
  return { marker: after.marker, theme: p.theme, fontScale: p.fontScale, printer: Object.fromEntries(Object.keys(PRINTER).map(k => [k, p[k]])),
    keys: Object.keys(after.storage).sort() };
};
