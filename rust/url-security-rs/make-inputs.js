'use strict';
// Writes inputs.jsonl: the URLs and release objects that reach every branch of js/core/url-security.js.
//   node rust/url-security-rs/make-inputs.js && rust-anything record rust/url-security-rs --messages --inputs rust/url-security-rs/inputs.jsonl ...
const fs = require('fs');
const path = require('path');

const urls = [
  'https://abcdefgh.supabase.co/rest/v1/rd_rows?select=*',
  'https://img.vietqr.io/image/970436-0123456789-compact2.png?amount=100000&addInfo=PT1',
  'https://example.com/',
  'http://example.com',
  'HTTPS://EXAMPLE.COM/A',
  '  https://example.com  ',
  'http:example.com',
  'https:/\\example.com',
  'https://ví-dụ.vn/trang',
  'https://xn--v-d-0na.vn/',
  'https://[::1]:8080/x',
  'https://256.0.0.1/',
  'https://exa mple.com',
  'https://',
  'https://user:pass@example.com',
  'https://user@example.com',
  'https://:pass@example.com',
  'file:///C:/Windows/System32/calc.exe',
  'javascript:alert(1)',
  'mailto:a@b.vn',
  'ftp://example.com/x',
  'data:text/html,hi',
  'vbscript:msgbox',
  '\u0000https://example.com',
  'x',
  '',
  'https://example.com/' + 'a'.repeat(4096 - 20),
  'https://example.com/' + 'a'.repeat(4097 - 20),
  'https://github.com/btduy13/RD/releases/download/v3.8.4/RD-Setup-3.8.4.exe',
  'https://GitHub.com/btduy13/rd/releases/latest',
  'https://github.com/btduy13/rd/releases/download/v%20x/a%2Fb.exe',
  'https://github.com/btduy13/rd/releases/download/v1/a/b',
  'https://github.com/btduy13/rd/releases/download/%E0%A4%A/x.exe',
  'https://github.com/btduy13/rd/releases/download/v1/',
  'https://github.com/btduy13/RDX/releases/download/v1/a.exe',
  'http://github.com/btduy13/rd/releases/download/v1/a.exe',
  'https://github.com.evil.vn/btduy13/rd/releases/download/v1/a.exe',
  'https://release-assets.githubusercontent.com/github-production-release-asset/1',
  'https://OBJECTS.githubusercontent.com/x',
  'http://objects.githubusercontent.com/x',
  'https://raw.githubusercontent.com/x'
];
const urlFns = ['isAllowedExternalUrl', 'isAllowedUpdateRequestUrl', 'isAllowedUpdateRedirectUrl', 'parseReleaseAssetUrl'];

const hex = 'ab'.repeat(32);
const releases = [
  [{ assets: [{ name: 'a.exe', digest: `sha256:${hex}` }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe', digest: `SHA256:${hex.toUpperCase()}` }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe', digest: `sha256:${hex}0` }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe', digest: `sha256:${hex.slice(2)}zz` }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe' }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe', digest: 7 }] }, 'a.exe'],
  [{ assets: [{ name: 'a.exe', digest: null }] }, 'a.exe'],
  [{ assets: [null, { name: 'b.exe', digest: `sha256:${hex}` }, { name: 'b.exe', digest: 'sha256:x' }] }, 'b.exe'],
  [{ assets: [{ name: 'a.exe', digest: `sha256:${hex}` }] }, 'b.exe'],
  [{ assets: 'a.exe' }, 'a.exe'],
  [{}, 'a.exe'],
  [null, 'a.exe'],
  [[], 'a.exe'],
  [{ assets: [{ name: 1, digest: `sha256:${hex}` }] }, '1']
];

const lines = [];
for (const url of urls) for (const fn of urlFns) lines.push({ fn, args: [url] });
for (const args of releases) lines.push({ fn: 'expectedSha256FromRelease', args });
fs.writeFileSync(path.join(__dirname, 'inputs.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
console.log(`${lines.length} inputs`);
