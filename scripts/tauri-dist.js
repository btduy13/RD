'use strict';
// Copies the frontend into dist-tauri/, which Tauri embeds, and lets the page reach Tauri's IPC origins.
// --offline replaces connect-src instead, so a QC run on a DB copy can never reach the cloud.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist-tauri');
const offline = process.argv.includes('--offline');
const items = ['index.html', 'js', 'data.js', 'fonts', 'styles.css', 'dashboard.css', 'logo.jpg', 'icon.ico', 'xlsx.full.min.js', 'excel'];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
for (const item of items) {
  const from = path.join(root, item);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(dist, item), { recursive: true });
}
const indexPath = path.join(dist, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const patched = html.replace(/connect-src ([^;]*);/, (_, sources) =>
  offline ? "connect-src 'self' ipc: http://ipc.localhost;" : `connect-src ${sources} ipc: http://ipc.localhost;`);
if (patched === html) throw new Error('CSP connect-src not found in index.html');
fs.writeFileSync(indexPath, patched);
console.log(`dist-tauri ready${offline ? ' (offline)' : ''}`);
