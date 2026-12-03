'use strict';
// Copies the app's frontend into spike/tauri/dist, which Tauri embeds. The CSP gains Tauri's IPC origins.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const dist = path.join(__dirname, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
for (const item of ['index.html', 'js', 'data.js', 'fonts', 'styles.css', 'dashboard.css', 'logo.jpg', 'icon.ico', 'xlsx.full.min.js', 'excel']) {
  fs.cpSync(path.join(root, item), path.join(dist, item), { recursive: true });
}
fs.copyFileSync(path.join(__dirname, 'print.html'), path.join(dist, 'print.html'));
const indexPath = path.join(dist, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
// Network is blocked like the Electron QC harness: the DB is a copy and cloud sync must never reach the real server.
const patched = html.replace(/connect-src [^;]*;/, "connect-src 'self' ipc: http://ipc.localhost;");
if (patched === html) throw new Error('CSP connect-src not found in index.html');
fs.writeFileSync(indexPath, patched);
console.log('dist ready');
