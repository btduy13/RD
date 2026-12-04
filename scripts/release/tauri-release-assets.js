'use strict';
// Turns a signed Tauri NSIS bundle into the release assets both updaters read:
//   rd-accounting-tauri-setup-<ver>.exe          the installer (Electron's bridge downloads it, the Tauri updater too)
//   rd-accounting-tauri-setup-<ver>.exe.sha256   "<hex>  <name>", the sidecar main.js checks when GitHub gives no digest
//   rd-accounting-tauri-setup-<ver>.exe.sig      the minisign signature from `tauri build` (TAURI_SIGNING_PRIVATE_KEY)
//   latest.json                                  the Tauri updater manifest (plugins.updater.endpoints)
// It refuses a bundle whose signature does not verify against plugins.updater.pubkey: shipped, such a release would be
// refused by every installed Tauri app.
//   node scripts/release/tauri-release-assets.js --bundle-dir src-tauri/target/release/bundle/nsis --out <dir>
//        [--tag v3.9.0] [--download-url <base>] [--config <tauri.conf.json>]
// --download-url replaces https://github.com/btduy13/RD/releases/download/<tag> in latest.json (local updater proof).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { RELEASE_DOWNLOAD_URL, TAURI_UPDATER_PLATFORM, tauriSetupAsset } = require('../../js/core/update-offer');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.join(__dirname, '..', '..');
const config = JSON.parse(fs.readFileSync(arg('config', path.join(root, 'src-tauri', 'tauri.conf.json')), 'utf8'));
const version = config.version;
const tag = arg('tag', `v${version}`);
if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match tauri.conf.json version ${version}`);

const bundleDir = arg('bundle-dir', path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis'));
const outDir = path.resolve(arg('out', path.join(root, 'release-assets')));
const setups = fs.readdirSync(bundleDir).filter(name => name.endsWith(`_${version}_x64-setup.exe`));
if (setups.length !== 1) throw new Error(`Expected one *_${version}_x64-setup.exe in ${bundleDir}, found ${setups.length}`);
const installer = fs.readFileSync(path.join(bundleDir, setups[0]));
const signature = fs.readFileSync(path.join(bundleDir, `${setups[0]}.sig`), 'utf8').trim();

// Tauri's pubkey and .sig are base64 of minisign's text files. The key line is "Ed" + key id (8) + ed25519 key (32);
// the signature line is "ED" (BLAKE2b-512 prehashed) or "Ed" + key id (8) + ed25519 signature (64).
function minisignLine(base64Text) {
  const line = Buffer.from(base64Text, 'base64').toString('utf8').split(/\r?\n/)[1];
  if (!line) throw new Error(`Not a minisign key or signature: ${base64Text.slice(0, 40)}`);
  return Buffer.from(line, 'base64');
}
function verifyMinisign(data, base64Signature, base64Pubkey) {
  const key = minisignLine(base64Pubkey);
  const sig = minisignLine(base64Signature);
  if (!key.subarray(2, 10).equals(sig.subarray(2, 10))) return false;
  const message = sig.subarray(0, 2).toString() === 'ED' ? crypto.createHash('blake2b512').update(data).digest() : data;
  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10, 42)]),
    format: 'der',
    type: 'spki'
  });
  return crypto.verify(null, message, publicKey, sig.subarray(10, 74));
}
if (!verifyMinisign(installer, signature, config.plugins.updater.pubkey)) {
  throw new Error(`${setups[0]}.sig does not verify against plugins.updater.pubkey: the signing key and the pubkey differ`);
}

const name = tauriSetupAsset(version);
const sha256 = crypto.createHash('sha256').update(installer).digest('hex');
const downloadUrl = arg('download-url', `${RELEASE_DOWNLOAD_URL}/${tag}`);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, name), installer);
fs.writeFileSync(path.join(outDir, `${name}.sig`), signature);
fs.writeFileSync(path.join(outDir, `${name}.sha256`), `${sha256}  ${name}\n`);
fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  platforms: { [TAURI_UPDATER_PLATFORM]: { signature, url: `${downloadUrl}/${name}` } }
}, null, 2)}\n`);
console.log(`${name} ${sha256}\nlatest.json -> ${downloadUrl}/${name}\nassets in ${outDir}`);
