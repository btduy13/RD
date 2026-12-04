'use strict';
// Local proof of the Tauri update path, with a throwaway key and nothing published:
// 1. a throwaway signing key in .updater-keys/ (gitignored), made once with `cargo tauri signer generate`;
// 2. with --build, a debug build whose updater trusts that key and reads http://127.0.0.1:<PORT>/latest.json;
// 3. a fake installer signed by `cargo tauri signer sign`, turned into release assets by scripts/release/tauri-release-assets.js;
// 4. a local server for those assets, and scenarios/tauri-updater.js run in the build through tauri-harness.js.
//   node scripts/qc/tauri-updater-proof.js --out <dir> [--build]
// The build lands in <CARGO_TARGET_DIR or src-tauri/target>/debug and is copied to <out> before it runs.
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = 47613;
const PASSWORD = 'throwaway';
const OFFERED_VERSION = '9.9.9';
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const outDir = path.resolve(arg('out', path.join(os.tmpdir(), `rd-updater-proof-${Date.now()}`)));
const cargo = process.env.CARGO || path.join(os.homedir(), '.cargo', 'bin', 'cargo');
const targetDir = process.env.CARGO_TARGET_DIR || path.join(root, 'src-tauri', 'target');
const tauriCli = (args) => execFileSync(cargo, ['tauri', ...args], { cwd: path.join(root, 'src-tauri'), stdio: 'inherit' });
fs.mkdirSync(outDir, { recursive: true });

const keyPath = path.join(root, '.updater-keys', 'proof.key');
if (!fs.existsSync(keyPath)) {
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  tauriCli(['signer', 'generate', '--ci', '-p', PASSWORD, '-w', keyPath]);
}
const pubkey = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim();

const exe = path.join(outDir, 'rd-accounting-updater-proof.exe');
if (process.argv.includes('--build')) {
  const buildConfig = path.join(outDir, 'build-config.json');
  fs.writeFileSync(buildConfig, JSON.stringify({
    build: { beforeBuildCommand: 'node scripts/tauri-dist.js --offline' },
    plugins: { updater: { pubkey, endpoints: [`http://127.0.0.1:${PORT}/latest.json`], dangerousInsecureTransportProtocol: true } }
  }));
  tauriCli(['build', '--debug', '--no-bundle', '--config', buildConfig]);
  fs.copyFileSync(path.join(targetDir, 'debug', 'rd-accounting.exe'), exe);
}
if (!fs.existsSync(exe)) throw new Error(`${exe} not found: run with --build`);

// The bundle `tauri build` would leave, signed by the throwaway key, then the release assets made from it.
const bundleDir = path.join(outDir, 'nsis');
const assetsDir = path.join(outDir, 'assets');
fs.mkdirSync(bundleDir, { recursive: true });
const installer = path.join(bundleDir, `RD_${OFFERED_VERSION}_x64-setup.exe`);
fs.writeFileSync(installer, `proof installer ${new Date().toISOString()}`);
fs.rmSync(`${installer}.sig`, { force: true });
tauriCli(['signer', 'sign', '-f', keyPath, '-p', PASSWORD, installer]);
const assetsConfig = path.join(outDir, 'assets-config.json');
fs.writeFileSync(assetsConfig, JSON.stringify({ version: OFFERED_VERSION, plugins: { updater: { pubkey } } }));
execFileSync(process.execPath, [path.join(root, 'scripts', 'release', 'tauri-release-assets.js'), '--config', assetsConfig,
  '--bundle-dir', bundleDir, '--out', assetsDir, '--download-url', `http://127.0.0.1:${PORT}`], { stdio: 'inherit' });

// latest.json as written; with "x-proof: tampered" the same signature points at other bytes.
const requests = [];
const latest = JSON.parse(fs.readFileSync(path.join(assetsDir, 'latest.json'), 'utf8'));
const tampered = JSON.parse(JSON.stringify(latest));
for (const entry of Object.values(tampered.platforms)) entry.url = `http://127.0.0.1:${PORT}/tampered.exe`;
const server = http.createServer((req, res) => {
  const isTampered = req.headers['x-proof'] === 'tampered';
  requests.push(`${req.method} ${req.url}${isTampered ? ' (tampered)' : ''}`);
  if (req.url === '/latest.json') return res.end(JSON.stringify(isTampered ? tampered : latest));
  if (req.url === '/tampered.exe') return res.end('tampered installer bytes');
  const file = path.join(assetsDir, path.basename(req.url));
  if (!fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-length', fs.statSync(file).size);
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  // An empty file is an empty SQLite database: the app opens it and migrates it to the current schema.
  const db = path.join(outDir, 'empty.db');
  fs.writeFileSync(db, '');
  let code = 0;
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'tauri-harness.js'), '--exe', exe, '--db', db, '--out', path.join(outDir, 'run'),
      '--scenario', path.join(__dirname, 'scenarios', 'tauri-updater.js')], { stdio: 'inherit' });
  } catch (err) {
    code = err.status || 1;
  }
  server.close();
  const report = JSON.parse(fs.readFileSync(path.join(outDir, 'run', 'report.json'), 'utf8'));
  const result = report.result || {};
  const ok = !!result.offer && result.offer.version === OFFERED_VERSION && result.offer.shell === 'tauri'
    && result.good === 'verified' && /signature/i.test(String(result.tampered));
  console.log(JSON.stringify({ ok, harnessExit: code, result, failure: report.failure, requests }, null, 2));
  process.exit(ok ? 0 : 1);
});
