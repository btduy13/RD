'use strict';
/*
 * Generates core/: a CommonJS mirror of the 17 accounting-rule files in js/core, for rust-anything.
 * In the app these files are plain <script> tags that reach each other through browser globals and export
 * only behind `if (typeof module !== "undefined")`. rust-anything cannot follow either. Each mirror file is
 * the original body, with `require` lines for the names it uses from the other core files and one plain
 * `module.exports = { ... }` at the end. The app keeps loading js/core; core/ is never shipped.
 *
 *   node scripts/core-cjs.js           write core/
 *   node scripts/core-cjs.js --check   exit 1 when core/ differs from what js/core generates
 */
const fs = require('fs');
const path = require('path');

const DOMAIN_FILES = [
  'accounting-engine.js', 'accounting-recalc.js', 'chart-of-accounts.js', 'debts-core.js', 'inventory-core.js',
  'month-close.js', 'partner-identity.js', 'partner-merge.js', 'payroll-calc.js', 'product-case-dedupe.js',
  'product-identity.js', 'reports-core.js', 'state-diff.js', 'sync-core.js', 'tax-reports-core.js', 'tax-rules.js',
  'utils-core.js'
];

// Files whose body sits inside a wrapper function: an IIFE `(function (root) { ... })(...)`, or a UMD
// `(function (root, factory) { ... })(..., function () { ...; return api; })`.
const WRAPPED = { 'month-close.js': 'iife', 'product-case-dedupe.js': 'factory' };

const PACKAGE_JSON = {
  name: 'rd-core-js',
  version: '0.0.0',
  private: true,
  type: 'commonjs',
  description: 'Generated from js/core by scripts/core-cjs.js for rust-anything. Do not edit.',
  license: 'MIT'
};

const KEYWORDS = new Set(('break case catch class const continue debugger default delete do else export extends finally for ' +
  'function if import in instanceof let new return super switch this throw try typeof var void while with yield await ' +
  'async of static get set null true false undefined NaN Infinity').split(' '));
const REGEX_AFTER_WORD = new Set('return typeof case do else in of new delete void throw instanceof yield await'.split(' '));
const ID_START = /[\p{L}_$]/u;
const ID_PART = /[\p{L}\p{N}_$\u200c\u200d]/u;

// Tokens: { t: 'id' | 'num' | 'str' | 'tmpl' | 're' | 'p', v, s, e }. Comments are skipped.
function lex(src) {
  const out = [];
  const braceStack = []; // per open `{` or `${`: true when it is a template substitution
  let i = 0;
  const prev = () => out[out.length - 1];
  const regexAllowed = () => {
    const p = prev();
    if (!p) return true;
    if (p.t === 'id') return REGEX_AFTER_WORD.has(p.v);
    if (p.t === 'p') return !(p.v === ')' || p.v === ']' || p.v === '}');
    return false;
  };
  const readTemplate = start => { // from just after ` or }, until ` or ${
    let j = start;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') return { end: j + 1, open: false };
      if (c === '$' && src[j + 1] === '{') return { end: j + 2, open: true };
      j++;
    }
    throw new Error('unterminated template');
  };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\ufeff') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const j = src.indexOf('*/', i + 2); if (j < 0) throw new Error('unterminated comment'); i = j + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (src[j] !== c) { if (src[j] === '\\') j++; if (j >= src.length || src[j] === '\n') throw new Error(`unterminated string at ${i}`); j++; }
      out.push({ t: 'str', v: src.slice(i + 1, j), s: i, e: j + 1 }); i = j + 1; continue;
    }
    if (c === '`') {
      const r = readTemplate(i + 1);
      out.push({ t: 'tmpl', v: '`', open: r.open, s: i, e: r.end });
      if (r.open) braceStack.push(true);
      i = r.end; continue;
    }
    if (c === '}' && braceStack.length && braceStack[braceStack.length - 1]) {
      braceStack.pop();
      const r = readTemplate(i + 1);
      out.push({ t: 'tmpl', v: '}', open: r.open, s: i, e: r.end });
      if (r.open) braceStack.push(true);
      i = r.end; continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1, inClass = false;
      while (j < src.length) {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '\n') throw new Error(`unterminated regex at ${i}`);
        if (inClass) { if (d === ']') inClass = false; } else if (d === '[') inClass = true; else if (d === '/') break;
        j++;
      }
      j++;
      while (j < src.length && /[a-z]/.test(src[j])) j++;
      out.push({ t: 're', v: src.slice(i, j), s: i, e: j }); i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
      let j = i + 1;
      while (j < src.length && /[0-9a-zA-Z_.]/.test(src[j])) j++;
      out.push({ t: 'num', v: src.slice(i, j), s: i, e: j }); i = j; continue;
    }
    if (ID_START.test(c) || c === '\\') {
      let j = i + 1;
      while (j < src.length && ID_PART.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j), s: i, e: j }); i = j; continue;
    }
    const three = src.slice(i, i + 3), two = src.slice(i, i + 2);
    const punct = ['...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??='].includes(three) ? three
      : ['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '<<', '>>', '**', '&=', '|=', '^='].includes(two) ? two : c;
    if (punct === '{') braceStack.push(false);
    if (punct === '}') braceStack.pop();
    out.push({ t: 'p', v: punct, s: i, e: i + punct.length }); i += punct.length;
  }
  return out;
}

const isP = (tok, v) => tok && tok.t === 'p' && tok.v === v;
const OPEN = { '(': ')', '[': ']', '{': '}' };

function matching(toks, i) {
  const close = OPEN[toks[i].v];
  let depth = 0;
  for (let j = i; j < toks.length; j++) {
    if (toks[j].t !== 'p') continue;
    if (OPEN[toks[j].v]) depth++;
    else if (toks[j].v === ')' || toks[j].v === ']' || toks[j].v === '}') { depth--; if (depth === 0) { if (toks[j].v !== close) throw new Error('bracket mismatch'); return j; } }
  }
  throw new Error('unbalanced brackets');
}

// Depth of every token: brackets opened before it and not yet closed (template `${` counts as `{`).
function depths(toks) {
  const d = new Array(toks.length);
  let depth = 0;
  toks.forEach((tok, i) => {
    if (tok.t === 'p' && (tok.v === ')' || tok.v === ']' || tok.v === '}')) depth--;
    if (tok.t === 'tmpl' && tok.v === '}') depth--;
    d[i] = depth;
    if (tok.t === 'p' && OPEN[tok.v]) depth++;
    if (tok.t === 'tmpl' && tok.open) depth++;
  });
  return d;
}

// Index just past the statement that starts at token i (an `if` with or without braces, or up to its `;`).
function statementEnd(toks, i) {
  if (toks[i].t === 'id' && toks[i].v === 'if') {
    const close = matching(toks, i + 1);
    const next = close + 1;
    const end = isP(toks[next], '{') ? matching(toks, next) + 1 : statementEnd(toks, next);
    if (toks[end] && toks[end].t === 'id' && toks[end].v === 'else') throw new Error('if/else export is not handled');
    return end;
  }
  for (let j = i; j < toks.length; j++) {
    if (isP(toks[j], ';')) return j + 1;
    if (toks[j].t === 'p' && OPEN[toks[j].v]) j = matching(toks, j);
  }
  throw new Error('statement without end');
}

// Cuts [from, to) and the rest of the line(s) it sits on, when nothing else shares them.
function cut(src, from, to) {
  const lineStart = src.lastIndexOf('\n', from - 1) + 1;
  const nl = src.indexOf('\n', to);
  const lineEnd = nl < 0 ? src.length : nl + 1;
  if (src.slice(lineStart, from).trim() || src.slice(to, lineEnd).trim()) throw new Error(`statement shares a line: ${src.slice(lineStart, lineEnd)}`);
  return src.slice(0, lineStart) + src.slice(lineEnd);
}

// Keys of an object literal starting at token i; shorthand entries only.
function objectKeys(toks, i, file) {
  const close = matching(toks, i);
  const keys = [];
  for (let j = i + 1; j < close; j++) {
    const tok = toks[j];
    if (tok.t !== 'id' || !(isP(toks[j + 1], ',') || j + 1 === close)) throw new Error(`${file}: export object entry is not a plain name near "${tok.v}"`);
    keys.push(tok.v);
    j++;
  }
  return keys;
}

// Strips the wrapper of WRAPPED files and returns { prefix, body, params, strict }.
function unwrap(src, kind, file) {
  const toks = lex(src);
  if (!(isP(toks[0], '(') && toks[1].v === 'function' && isP(toks[2], '('))) throw new Error(`${file}: expected a wrapper function`);
  const paramsClose = matching(toks, 2);
  const params = toks.slice(3, paramsClose).filter(t => t.t === 'id').map(t => t.v);
  const wrapperBodyOpen = paramsClose + 1;
  const wrapperBodyClose = matching(toks, wrapperBodyOpen);
  let bodyOpen = wrapperBodyOpen, bodyClose = wrapperBodyClose;
  if (kind === 'factory') {
    const fn = toks.findIndex((t, j) => j > wrapperBodyClose && t.t === 'id' && t.v === 'function');
    bodyOpen = matching(toks, fn + 1) + 1;
    bodyClose = matching(toks, bodyOpen);
  }
  const outerClose = matching(toks, 0);
  const callClose = matching(toks, outerClose + 1);
  const tail = toks.slice(callClose + 1);
  if (!(tail.length === 0 || (tail.length === 1 && isP(tail[0], ';')))) throw new Error(`${file}: code after the wrapper`);
  let body = src.slice(toks[bodyOpen].e, toks[bodyClose].s);
  let strict = false;
  const bt = lex(body);
  if (bt[0] && bt[0].t === 'str' && bt[0].v === 'use strict') {
    strict = true;
    body = cut(body, bt[0].s, isP(bt[1], ';') ? bt[1].e : bt[0].e);
  }
  // The IIFE's call argument, which its one parameter (`root`) is bound to: kept for uses of the parameter that
  // stay in the body after the browser bridge is cut.
  const arg = kind === 'iife' && params.length === 1 ? src.slice(toks[outerClose + 2].s, toks[callClose].s).trim() : '';
  return { prefix: src.slice(0, toks[0].s), body, params: kind === 'iife' ? params : [], arg, strict, factory: kind === 'factory' };
}

function analyzeFile(file, src) {
  let prefix = '', body = src, params = [], arg = '', strict = false, factory = false;
  if (WRAPPED[file]) ({ prefix, body, params, arg, strict, factory } = unwrap(src, WRAPPED[file], file));
  let toks = lex(body);
  let dep = depths(toks);
  let apiKeys = null;
  const cuts = [];
  let lineStart = i => i === 0 || body.slice(toks[i - 1].e, toks[i].s).includes('\n');
  toks.forEach((tok, i) => {
    if (dep[i] !== 0 || !lineStart(i) || tok.t !== 'id') return;
    if (tok.v === 'if' && toks[i + 2] && toks[i + 2].v === 'typeof' && toks[i + 3].v === 'module') {
      const end = statementEnd(toks, i);
      const span = toks.slice(i, end);
      const k = span.findIndex((t, n) => t.v === 'module' && isP(span[n + 1], '.') && span[n + 2].v === 'exports' && isP(span[n + 3], '='));
      if (k < 0) throw new Error(`${file}: module guard without an export`);
      const valueTok = span[k + 4];
      if (isP(valueTok, '{')) apiKeys = objectKeys(toks, i + k + 4, file);
      else if (valueTok.t === 'id') {
        const decl = toks.findIndex((t, j) => dep[j] === 0 && ['const', 'let', 'var'].includes(t.v) && toks[j + 1].v === valueTok.v && isP(toks[j + 2], '='));
        if (decl < 0 || !isP(toks[decl + 3], '{')) throw new Error(`${file}: cannot find the object behind module.exports = ${valueTok.v}`);
        apiKeys = objectKeys(toks, decl + 3, file);
      } else throw new Error(`${file}: unexpected module.exports value`);
      cuts.push([tok.s, toks[end - 1].e]);
    } else if (factory && tok.v === 'return') {
      if (!isP(toks[i + 1], '{')) throw new Error(`${file}: factory must return an object literal`);
      apiKeys = objectKeys(toks, i + 1, file);
      cuts.push([tok.s, toks[statementEnd(toks, i) - 1].e]);
    } else if (params.length && !KEYWORDS.has(tok.v)) {
      const end = statementEnd(toks, i);
      const span = toks.slice(i, end);
      const usesParam = span.some((t, n) => t.t === 'id' && params.includes(t.v) && !isP(span[n - 1], '.'));
      if (usesParam) { // the IIFE's `root[k] = ...` browser bridge
        if (body.slice(tok.s, toks[end - 1].e).includes('\n')) throw new Error(`${file}: wrapper parameter used over several lines`);
        cuts.push([tok.s, toks[end - 1].e]);
      }
    }
  });
  if (!apiKeys) throw new Error(`${file}: no export found`);
  cuts.sort((a, b) => b[0] - a[0]).forEach(([s, e]) => { body = cut(body, s, e); });
  toks = lex(body);
  dep = depths(toks);
  lineStart = i => i === 0 || body.slice(toks[i - 1].e, toks[i].s).includes('\n');
  if (toks.some((t, k) => t.v === 'module' && isP(toks[k + 1], '.'))) throw new Error(`${file}: module.exports left after the cut`);
  const paramsLeft = params.filter(p => toks.some((t, k) => t.t === 'id' && t.v === p && !isP(toks[k - 1], '.') && !isP(toks[k - 1], '?.')));
  if (paramsLeft.length && !arg) throw new Error(`${file}: wrapper parameters ${paramsLeft.join(', ')} used in the body`);
  const bindings = paramsLeft.map(p => `const ${p} = ${arg};`);
  const STATEMENT_WORDS = ['function', 'async', 'class', 'const', 'let', 'var', 'if', 'for', 'while', 'return'];
  const top = new Set();
  toks.forEach((tok, i) => {
    if (dep[i] !== 0 || tok.t !== 'id' || !(lineStart(i) || isP(toks[i - 1], ';'))) return;
    const next = toks[i + 1];
    if (tok.v === 'function' || tok.v === 'class') {
      const n = isP(next, '*') ? toks[i + 2] : next;
      if (n.t === 'id') top.add(n.v);
    }
    if (tok.v === 'const' || tok.v === 'let' || tok.v === 'var') {
      if (next.t !== 'id') throw new Error(`${file}: destructuring at top level is not handled`);
      top.add(next.v);
      for (let j = i + 2; j < toks.length; j++) { // more declarators: `, name =`
        if (dep[j] === 0 && isP(toks[j], ';')) break;
        if (dep[j] === 0 && lineStart(j) && STATEMENT_WORDS.includes(toks[j].v)) break;
        if (dep[j] === 0 && isP(toks[j], ',') && toks[j + 1].t === 'id' && isP(toks[j + 2], '=')) top.add(toks[j + 1].v);
      }
    }
  });
  const used = new Set();
  toks.forEach((tok, i) => {
    if (tok.t !== 'id' || KEYWORDS.has(tok.v)) return;
    const p = toks[i - 1];
    if (isP(p, '.') || isP(p, '?.')) return;
    used.add(tok.v);
  });
  return { file, prefix, body, strict, top, used, apiKeys, bindings };
}

function wrapList(items, indent, width) {
  const lines = [];
  let line = '';
  items.forEach(item => {
    const piece = line ? `${line}, ${item}` : item;
    if (line && indent.length + piece.length + 1 > width) { lines.push(line + ','); line = item; } else line = piece;
  });
  if (line) lines.push(line);
  return lines.map(l => indent + l);
}

function generate(repoRoot) {
  const coreDir = path.join(repoRoot, 'js', 'core');
  const units = DOMAIN_FILES.map(file => analyzeFile(file, fs.readFileSync(path.join(coreDir, file), 'utf8').replace(/\r\n/g, '\n')));
  // Names each file puts in the browser's global scope: its top-level declarations, or for a wrapped file only
  // what the wrapper assigns to `root` (the IIFE's api; the UMD's ProductCaseDedupe, reached by require instead).
  const browserGlobals = u => (WRAPPED[u.file] === 'factory' ? [] : WRAPPED[u.file] === 'iife' ? u.apiKeys : [...u.top]);
  const owner = new Map();
  units.forEach(u => browserGlobals(u).forEach(name => {
    if (owner.has(name)) throw new Error(`${name} is declared at top level in both ${owner.get(name)} and ${u.file}`);
    owner.set(name, u.file);
  }));
  units.forEach(u => u.apiKeys.forEach(k => { if (!u.top.has(k)) throw new Error(`${u.file} exports ${k}, which is not declared at its top level`); }));
  const imports = new Map(units.map(u => [u.file, new Map()]));
  const exported = new Map(units.map(u => [u.file, new Set(u.apiKeys)]));
  units.forEach(u => u.used.forEach(name => {
    const from = owner.get(name);
    if (!from || from === u.file || u.top.has(name)) return;
    if (!imports.get(u.file).has(from)) imports.get(u.file).set(from, new Set());
    imports.get(u.file).get(from).add(name);
    exported.get(from).add(name);
  }));
  const waves = waveOrder(imports);
  const files = new Map();
  files.set('package.json', JSON.stringify(PACKAGE_JSON, null, 2) + '\n');
  units.forEach(u => {
    const head = [`// Generated by scripts/core-cjs.js from js/core/${u.file}. Do not edit: change js/core/${u.file}, then run node scripts/core-cjs.js.`];
    if (u.strict) head.push('"use strict";');
    [...imports.get(u.file)].sort(([a], [b]) => a.localeCompare(b)).forEach(([from, names]) => {
      const list = [...names].sort();
      const one = `const { ${list.join(', ')} } = require("./${from}");`;
      if (one.length <= 120) head.push(one);
      else head.push('const {', ...wrapList(list, '  ', 120), `} = require("./${from}");`);
    });
    head.push(...u.bindings);
    const names = [...exported.get(u.file)];
    const tail = ['module.exports = {', ...wrapList(names, '  ', 120), '};'];
    const body = (u.prefix + u.body).replace(/\s+$/, '');
    files.set(u.file, `${head.join('\n')}\n${body}\n\n${tail.join('\n')}\n`);
  });
  return { files, waves, imports, exported };
}

function waveOrder(imports) {
  const wave = new Map();
  const visiting = new Set();
  const visit = (file, trail) => {
    if (wave.has(file)) return wave.get(file);
    if (visiting.has(file)) throw new Error(`require cycle: ${[...trail, file].join(' -> ')}`);
    visiting.add(file);
    let w = 0;
    imports.get(file).forEach((_, dep) => { w = Math.max(w, visit(dep, [...trail, file]) + 1); });
    visiting.delete(file);
    wave.set(file, w);
    return w;
  };
  [...imports.keys()].forEach(f => visit(f, []));
  return wave;
}

// Paths in core/ that differ from a fresh generation, including files that should not be there.
function staleFiles(repoRoot) {
  const { files } = generate(repoRoot);
  const outDir = path.join(repoRoot, 'core');
  const stale = [];
  files.forEach((content, rel) => {
    const p = path.join(outDir, rel);
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== content) stale.push(rel);
  });
  if (fs.existsSync(outDir)) fs.readdirSync(outDir).filter(f => f.endsWith('.js') && !files.has(f)).forEach(f => stale.push(f));
  return stale;
}

if (require.main === module) {
  const repoRoot = path.join(__dirname, '..');
  if (process.argv.includes('--check')) {
    const stale = staleFiles(repoRoot);
    if (stale.length) { console.error(`core/ is stale, run node scripts/core-cjs.js: ${stale.join(', ')}`); process.exit(1); }
    console.log('core/ matches js/core');
  } else {
    const { files, waves } = generate(repoRoot);
    const outDir = path.join(repoRoot, 'core');
    fs.mkdirSync(outDir, { recursive: true });
    files.forEach((content, rel) => fs.writeFileSync(path.join(outDir, rel), content));
    fs.readdirSync(outDir).filter(f => f.endsWith('.js') && !files.has(f)).forEach(f => fs.unlinkSync(path.join(outDir, f)));
    const byWave = new Map();
    waves.forEach((w, f) => { if (!byWave.has(w)) byWave.set(w, []); byWave.get(w).push(f.replace(/\.js$/, '')); });
    [...byWave.keys()].sort().forEach(w => console.log(`wave ${w}: ${byWave.get(w).sort().join(', ')}`));
  }
}

module.exports = { DOMAIN_FILES, generate, staleFiles, lex };
