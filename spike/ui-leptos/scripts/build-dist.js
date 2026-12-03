'use strict';
// Builds spike/ui-leptos/dist: the wasm bundle, the repo's CSS and fonts unchanged, and an index.html made from the
// repo's index.html with only the app shell (sidebar, header) kept and `#view-cash` left empty for Leptos to fill.
// The shell stays static HTML here: the JS app fills parts of it at runtime (company chip, period list, horizon band),
// which this spike does not port. Run:  node spike/ui-leptos/scripts/build-dist.js [--skip-cargo]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const spikeDir = path.resolve(__dirname, '..');
const repo = path.resolve(spikeDir, '..', '..');
const dist = path.join(spikeDir, 'dist');
const cargo = path.join(os.homedir(), '.cargo', 'bin', 'cargo.exe');
const bindgen = path.join(os.homedir(), '.cargo', 'bin', 'wasm-bindgen.exe');
const targetDir = process.env.CARGO_TARGET_DIR || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'rd-spike-target', 'ui-leptos');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: targetDir }, ...opts });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.join(' ')} failed (${r.status})`);
}

if (!process.argv.includes('--skip-cargo')) {
  run(cargo, ['build', '--profile', 'wasm-release', '-p', 'cash-ui', '--target', 'wasm32-unknown-unknown'], { cwd: spikeDir });
}
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'pkg'), { recursive: true });
const wasm = path.join(targetDir, 'wasm32-unknown-unknown', 'wasm-release', 'cash-ui.wasm');
run(bindgen, ['--target', 'web', '--no-typescript', '--remove-name-section', '--remove-producers-section', '--out-dir', path.join(dist, 'pkg'), '--out-name', 'cash_ui', wasm]);

for (const f of ['styles.css', 'dashboard.css', 'logo.jpg', 'icon.ico']) fs.copyFileSync(path.join(repo, f), path.join(dist, f));
fs.cpSync(path.join(repo, 'fonts'), path.join(dist, 'fonts'), { recursive: true });

let html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const cut = html.indexOf('<section id="view-dashboard"');
if (cut < 0) throw new Error('index.html changed: view-dashboard not found');
let head = html.slice(0, cut);
const must = (cond, what) => { if (!cond) throw new Error(`index.html changed: ${what}`); };

// No network: Tauri's IPC origins only (same rule as the S1 spike).
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'self'";
const cspBefore = head;
head = head.replace(/(<meta http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/, `$1${csp}$2`);
must(head !== cspBefore, 'CSP meta');

const overlay = /<div id="app-loading-overlay"[\s\S]*?<\/p>\s*<\/div>\s*<\/div>/;
must(overlay.test(head), 'loading overlay');
head = head.replace(overlay, '');
must(head.includes('<body>'), '<body>');
head = head.replace('<body>', '<body class="role-admin">');
must(head.includes('class="menu-item active" data-tab="dashboard"'), 'dashboard menu item');
head = head.replace('class="menu-item active" data-tab="dashboard"', 'class="menu-item" data-tab="dashboard"');
must(head.includes('class="menu-item" data-tab="cash"'), 'cash menu item');
head = head.replace('class="menu-item" data-tab="cash"', 'class="menu-item active" data-tab="cash"');
must(head.includes('class="header-title">Tổng quan</h1>'), 'header title');
head = head.replace('class="header-title">Tổng quan</h1>', 'class="header-title">Quỹ tiền Thu &amp; Chi</h1>');
must(head.includes('<span class="breadcrumb-item active">Tổng quan</span>'), 'breadcrumb');
head = head.replace('<span class="breadcrumb-item active">Tổng quan</span>', '<span class="breadcrumb-item active">Quỹ tiền</span>');
// The JS app fills #horizon-band (js/modules/horizon.js); `.horizon-band:empty` hides it. A placeholder child keeps
// the band's gradient and height so the content area starts at the same y as the JS screen. The band's content is not ported.
const band = 'aria-label="Kỳ kế toán tháng này"></div>';
must(head.includes(band), 'horizon band');
head = head.replace(band, 'aria-label="Kỳ kế toán tháng này"><span aria-hidden="true"></span></div>');

const tail = `<section id="view-cash" class="tab-view active-tab"></section>
      </div>
    </main>
  </div>
  <script type="module">
    import init from './pkg/cash_ui.js';
    init('./pkg/cash_ui_bg.wasm');
  </script>
</body>
</html>
`;
fs.writeFileSync(path.join(dist, 'index.html'), head + tail);
const size = f => fs.statSync(path.join(dist, 'pkg', f)).size;
console.log(`dist ready: cash_ui_bg.wasm ${size('cash_ui_bg.wasm')} bytes, cash_ui.js ${size('cash_ui.js')} bytes`);
