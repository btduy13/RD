// Replays the Rust NFD algorithm in JS against the generated tables and checks it against
// String.prototype.normalize("NFD") over every code point and over random mark soup.
'use strict';
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');

const pick = name => {
  const head = `const ${name}: &str = `;
  const start = src.indexOf(head) + head.length;
  const end = src.indexOf('\n', start);
  return JSON.parse(src.slice(start, end).replace(/;$/, ''));
};
const from36 = s => parseInt(s, 36) || 0;

const decompText = pick('DECOMP');
const classText = pick('CLASS');

const DEC = new Map();
{
  let cp = 0;
  for (const rec of decompText.split(' ')) {
    const i = rec.indexOf(':');
    cp += from36(rec.slice(0, i));
    DEC.set(cp, rec.slice(i + 1).split('.').map(from36));
  }
}
const CLS = new Map();
{
  let start = 0;
  for (const rec of classText.split(' ')) {
    const [d, len, rank] = rec.split(':');
    start += from36(d);
    for (let cp = start; cp <= start + from36(len); cp++) CLS.set(cp, from36(rank));
  }
}
const ccc = cp => CLS.get(cp) || 0;

const SBase = 0xAC00, LBase = 0x1100, VBase = 0x1161, TBase = 0x11A7, TCount = 28, NCount = 588, SCount = 11172;
const decomposeInto = (cp, out) => {
  if (cp >= SBase && cp < SBase + SCount) {
    const i = cp - SBase;
    out.push(LBase + Math.floor(i / NCount));
    out.push(VBase + Math.floor((i % NCount) / TCount));
    const t = i % TCount;
    if (t > 0) out.push(TBase + t);
    return;
  }
  const d = DEC.get(cp);
  if (d) out.push(...d); else out.push(cp);
};
const nfd = (codePoints) => {
  const out = [];
  for (const cp of codePoints) decomposeInto(cp, out);
  let start = 0;
  while (start < out.length) {
    if (ccc(out[start]) === 0) { start++; continue; }
    let end = start;
    while (end < out.length && ccc(out[end]) !== 0) end++;
    const run = out.slice(start, end)
      .map((cp, i) => [cp, i])
      .sort((a, b) => ccc(a[0]) - ccc(b[0]) || a[1] - b[1])
      .map(p => p[0]);
    for (let i = 0; i < run.length; i++) out[start + i] = run[i];
    start = end;
  }
  return out;
};
const toStr = cps => cps.map(cp => String.fromCodePoint(cp)).join('');
const ofStr = s => [...s].map(c => c.codePointAt(0));

let bad = 0, checked = 0;
const check = s => {
  checked++;
  const got = toStr(nfd(ofStr(s)));
  const want = s.normalize('NFD');
  if (got !== want && bad++ < 10) {
    console.log('MISMATCH', JSON.stringify(s), 'got', JSON.stringify(got), 'want', JSON.stringify(want));
  }
};

for (let cp = 0; cp <= 0x10FFFF; cp++) {
  if (cp >= 0xD800 && cp <= 0xDFFF) continue;
  check(String.fromCodePoint(cp));
}
// random soup of marks and starters, to exercise canonical ordering
const markList = [...CLS.keys()];
const starters = [0x61, 0x1E00, 0x0041, 0x4E00, 0xAC01, 0x1F600, 0x111, 0x110];
let seed = 12345;
const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
for (let i = 0; i < 60000; i++) {
  const len = 1 + rnd(7);
  let s = '';
  for (let j = 0; j < len; j++) {
    s += rnd(3) === 0
      ? String.fromCodePoint(starters[rnd(starters.length)])
      : String.fromCodePoint(markList[rnd(markList.length)]);
  }
  check(s);
}
console.log(bad === 0 ? `OK ${checked} strings` : `FAILED ${bad} of ${checked}`);
