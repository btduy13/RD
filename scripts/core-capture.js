'use strict';
/*
 * Preload for `node -r`. Two effects, both only inside the process it preloads:
 *  1. A require of js/core/<domain file> loads core/<domain file>, the CommonJS mirror rust-anything records.
 *  2. Every function exported by a core/ domain file is wrapped. Each call appends {"fn", "args"} to
 *     $CORE_CAPTURE_DIR/<file>.jsonl, with the arguments as they were before the call (several core functions
 *     mutate the state they get).
 * A call whose arguments do not survive a JSON round trip (functions, Map, Date, undefined, NaN) is skipped, as is
 * one whose arguments exceed MAX_ARG_BYTES. Each function keeps at most MAX_PER_FN distinct argument lists.
 * scripts/core-inputs.js drives this over the test suite.
 */
const fs = require('fs');
const Module = require('module');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const { DOMAIN_FILES } = require('./core-cjs.js');

const OUT_DIR = process.env.CORE_CAPTURE_DIR;
const MAX_PER_FN = 25;
const MAX_ARG_BYTES = 64 * 1024;
const MAX_ATTEMPTS_PER_FN = 2000;

const repoRoot = path.join(__dirname, '..');
const jsCore = path.join(repoRoot, 'js', 'core');
const core = path.join(repoRoot, 'core');
const domain = new Set(DOMAIN_FILES);

const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  const file = resolve.call(this, request, parent, ...rest);
  if (path.dirname(file) === jsCore && domain.has(path.basename(file))) return path.join(core, path.basename(file));
  return file;
};

const seen = new Map();
const wrapped = new WeakSet();

function capture(file, name, args) {
  const key = `${file}:${name}`;
  const s = seen.get(key) || { keys: new Set(), attempts: 0 };
  seen.set(key, s);
  if (s.keys.size >= MAX_PER_FN || s.attempts >= MAX_ATTEMPTS_PER_FN) return;
  s.attempts++;
  let json;
  try { json = JSON.stringify(args); } catch (_) { return; }
  if (json === undefined || json.length > MAX_ARG_BYTES || s.keys.has(json)) return;
  if (!isDeepStrictEqual(JSON.parse(json), args)) return;
  s.keys.add(json);
  fs.appendFileSync(path.join(OUT_DIR, `${file}.jsonl`), `{"fn":${JSON.stringify(name)},"args":${json}}\n`);
}

if (OUT_DIR) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    const exports = load.call(this, request, parent, ...rest);
    let file;
    try { file = Module._resolveFilename(request, parent); } catch (_) { return exports; }
    if (path.dirname(file) !== core || !domain.has(path.basename(file)) || wrapped.has(exports)) return exports;
    wrapped.add(exports);
    const base = path.basename(file);
    Object.keys(exports).forEach(name => {
      const fn = exports[name];
      if (typeof fn !== 'function') return;
      exports[name] = function (...args) {
        capture(base, name, args);
        return fn.apply(this, args);
      };
    });
    return exports;
  };
}
