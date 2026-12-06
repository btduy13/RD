// Generates the canonical-decomposition and combining-class tables for utils-core-rs.
// Everything is derived from this node's own ICU, which is what the port must match.
'use strict';
const fs = require('fs');

const SBase = 0xAC00, SCount = 11172;
const isHangulSyllable = cp => cp >= SBase && cp < SBase + SCount;
const cps = [];
for (let cp = 0; cp <= 0x10FFFF; cp++) {
  if (cp >= 0xD800 && cp <= 0xDFFF) continue;
  cps.push(cp);
}

// --- combining class: nonzero or not -------------------------------------------------------
// X has ccc != 0 iff NFD reorders "́"+X (0 < ccc(X) < 230) or X+"̴" (ccc(X) > 1).
const reorders = s => s.normalize('NFD') !== s;
const marks = [];
for (const cp of cps) {
  if (isHangulSyllable(cp)) continue;
  const x = String.fromCodePoint(cp);
  if (x.normalize('NFD') !== x) continue; // decomposes; its parts carry the class
  if (reorders('́' + x) || reorders(x + '̴')) marks.push(cp);
}

// --- order the marks by combining class ----------------------------------------------------
// greater(a, b) is true when ccc(a) > ccc(b): NFD swaps them.
const greater = (a, b) => reorders('a' + String.fromCodePoint(a) + String.fromCodePoint(b));
// Insertion sort into buckets of equal class, each bucket keyed by its first member.
const buckets = []; // ascending by class
for (const cp of marks) {
  let lo = 0, hi = buckets.length;
  let hit = -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const rep = buckets[mid][0];
    if (greater(cp, rep)) lo = mid + 1;
    else if (greater(rep, cp)) hi = mid;
    else { hit = mid; break; }
  }
  if (hit >= 0) buckets[hit].push(cp);
  else buckets.splice(lo, 0, [cp]);
}
const classOf = new Map();
buckets.forEach((b, i) => b.forEach(cp => classOf.set(cp, i + 1))); // 1-based; 0 means starter

// --- canonical decompositions --------------------------------------------------------------
const decomp = [];
for (const cp of cps) {
  if (isHangulSyllable(cp)) continue; // algorithmic in the port
  const s = String.fromCodePoint(cp);
  const d = s.normalize('NFD');
  if (d !== s) decomp.push([cp, [...d].map(c => c.codePointAt(0))]);
}

// --- pack ----------------------------------------------------------------------------------
const b36 = n => n.toString(36);
// decompositions: entries sorted by code point, delta-encoded, "<delta>:<cp>.<cp>..."
let prev = 0;
const decompPacked = decomp.map(([cp, parts]) => {
  const rec = b36(cp - prev) + ':' + parts.map(b36).join('.');
  prev = cp;
  return rec;
}).join(' ');

// classes: runs of consecutive code points sharing a class, "<delta>:<len>:<class>"
const runs = [];
for (const cp of marks) {
  const cls = classOf.get(cp);
  const last = runs[runs.length - 1];
  if (last && last.end + 1 === cp && last.cls === cls) last.end = cp;
  else runs.push({ start: cp, end: cp, cls });
}
prev = 0;
const classPacked = runs.map(r => {
  const rec = b36(r.start - prev) + ':' + b36(r.end - r.start) + ':' + b36(r.cls);
  prev = r.start;
  return rec;
}).join(' ');

const chunk = (s, n) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out; };
const litList = s => chunk(s, 2000).map(c => JSON.stringify(c)).join(',\n    ');

const rs = `//! Canonical decomposition (NFD) and combining-class data, for \`removeAccents\`.
//!
//! \`String.prototype.normalize("NFD")\` has no equivalent in the crates this port may use, so the
//! tables are packed base-36 text here, read once into maps. They were generated from the same
//! Unicode build the recording used. \`CLASS\` holds ranks, not Unicode \`ccc\` values: canonical
//! ordering is a stable sort, so only the order of the classes is observable.

use std::collections::HashMap;
use std::sync::OnceLock;

/// \`<code point delta>:<part>.<part>…\` per decomposable code point, in code point order.
const DECOMP: &str = ${JSON.stringify(decompPacked)};

/// \`<start delta>:<run length>:<rank>\` per run of code points that share a combining class.
const CLASS: &str = ${JSON.stringify(classPacked)};

const S_BASE: u32 = 0xAC00;
const S_COUNT: u32 = 11172;

fn b36(text: &str) -> u32 {
    text.chars().fold(0, |acc, c| acc * 36 + c.to_digit(36).unwrap_or(0))
}

/// Walks a packed table: each record is \`<delta>:<rest>\`, the delta counted from the last key.
fn unpack(table: &str) -> impl Iterator<Item = (u32, &str)> {
    let mut key = 0u32;
    table.split(' ').map(move |record| {
        let (delta, rest) = record.split_once(':').unwrap_or((record, ""));
        key += b36(delta);
        (key, rest)
    })
}

fn decomp_map() -> &'static HashMap<u32, Vec<u32>> {
    static MAP: OnceLock<HashMap<u32, Vec<u32>>> = OnceLock::new();
    MAP.get_or_init(|| {
        unpack(DECOMP)
            .map(|(cp, parts)| (cp, parts.split('.').map(b36).collect()))
            .collect()
    })
}

/// The combining class rank: 0 for a starter, higher for a mark that sorts later.
pub fn combining_class(cp: u32) -> u32 {
    static MAP: OnceLock<HashMap<u32, u32>> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut map = HashMap::new();
        for (start, rest) in unpack(CLASS) {
            let (len, rank) = rest.split_once(':').unwrap_or((rest, ""));
            for cp in start..=start + b36(len) {
                map.insert(cp, b36(rank));
            }
        }
        map
    })
    .get(&cp)
    .copied()
    .unwrap_or(0)
}

/// Appends the full canonical decomposition of one code point. Hangul syllables are algorithmic
/// (Unicode 3.12), so they stay out of the table.
fn decompose_into(cp: u32, out: &mut Vec<u32>) {
    if (S_BASE..S_BASE + S_COUNT).contains(&cp) {
        let index = cp - S_BASE;
        out.push(0x1100 + index / 588);
        out.push(0x1161 + (index % 588) / 28);
        if !index.is_multiple_of(28) {
            out.push(0x11A7 + index % 28);
        }
    } else if let Some(parts) = decomp_map().get(&cp) {
        out.extend_from_slice(parts);
    } else {
        out.push(cp);
    }
}

/// JS \`String.prototype.normalize("NFD")\` over code points: decompose, then canonically order
/// each run of combining marks, which the Unicode algorithm sorts stably by class.
pub fn nfd(code_points: &[u32]) -> Vec<u32> {
    let mut out = Vec::with_capacity(code_points.len());
    for &cp in code_points {
        decompose_into(cp, &mut out);
    }
    let mut start = 0;
    while start < out.len() {
        let mut end = start;
        while end < out.len() && combining_class(out[end]) != 0 {
            end += 1;
        }
        if end == start {
            start += 1;
            continue;
        }
        out[start..end].sort_by_key(|&cp| combining_class(cp));
        start = end;
    }
    out
}
`;

const outPath = process.argv[2];
fs.writeFileSync(outPath, rs);
console.log('decomp entries', decomp.length, 'mark code points', marks.length, 'classes', buckets.length, 'runs', runs.length);
console.log('packed bytes: decomp', decompPacked.length, 'class', classPacked.length);
console.log('rust lines', rs.split('\n').length);
