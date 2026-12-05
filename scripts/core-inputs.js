'use strict';
/*
 * Builds core/rust/inputs/<domain file>.tests.jsonl: `record --inputs` files for rust-anything, taken from the calls the
 * test suite makes to the core/ domain functions. Each test file that `npm test` runs is run once under
 * scripts/core-capture.js, which loads core/ in place of js/core and logs each call's arguments.
 * Tests that load js/core through vm or readFileSync are not seen; only `require` reaches core/.
 *
 *   node scripts/core-inputs.js           write core/rust/inputs/*.tests.jsonl
 *   node scripts/core-inputs.js --check   exit 1 when core/rust/inputs/*.tests.jsonl differ from a fresh capture
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { DOMAIN_FILES } = require('./core-cjs.js');

const MAX_PER_FN = 25;
const repoRoot = path.join(__dirname, '..');
const outDir = path.join(repoRoot, 'core', 'rust', 'inputs');
const ours = n => n.endsWith('.tests.jsonl');

// The node test files `npm test` reaches, in its order.
function testFiles() {
  const scripts = require(path.join(repoRoot, 'package.json')).scripts;
  const files = [];
  const walk = cmd => cmd.split('&&').map(s => s.trim()).forEach(step => {
    const run = step.match(/^npm run (\S+)$/);
    const node = step.match(/^node (tests\/\S+\.js)$/);
    if (run) walk(scripts[run[1]]);
    else if (node && !files.includes(node[1])) files.push(node[1]);
  });
  walk(scripts.test);
  return files;
}

function capture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'core-inputs-'));
  const merged = new Map(DOMAIN_FILES.map(f => [f, new Map()]));
  const ran = [];
  const failed = [];
  testFiles().forEach(file => {
    const dir = path.join(tmp, String(ran.length));
    try {
      execFileSync(process.execPath, ['-r', path.join(__dirname, 'core-capture.js'), file], {
        cwd: repoRoot, env: { ...process.env, CORE_CAPTURE_DIR: dir }, stdio: 'ignore'
      });
    } catch (e) {
      // The test's own asserts failed with core/ in place of js/core. Its calls are still inputs: record computes
      // their results from core/. The caller lists these files.
      failed.push(file);
    }
    ran.push(file);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).forEach(name => {
      const byFn = merged.get(name.replace(/\.jsonl$/, ''));
      fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).forEach(line => {
        const fn = JSON.parse(line).fn;
        if (!byFn.has(fn)) byFn.set(fn, []);
        const lines = byFn.get(fn);
        if (lines.length < MAX_PER_FN && !lines.includes(line)) lines.push(line);
      });
    });
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  const files = new Map();
  merged.forEach((byFn, name) => {
    const fns = [...byFn.keys()].sort();
    if (fns.length) files.set(`${name}.tests.jsonl`, fns.map(fn => byFn.get(fn).join('\n')).join('\n') + '\n');
  });
  return { files, ran, failed };
}

if (require.main === module) {
  const { files, ran, failed } = capture();
  if (process.argv.includes('--check')) {
    const stale = [...files.keys()].filter(n => {
      const p = path.join(outDir, n);
      return !fs.existsSync(p) || fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== files.get(n);
    });
    if (fs.existsSync(outDir)) fs.readdirSync(outDir).filter(n => ours(n) && !files.has(n)).forEach(n => stale.push(n));
    if (stale.length) { console.error(`core/rust/inputs is stale, run node scripts/core-inputs.js: ${stale.join(', ')}`); process.exit(1); }
    console.log('core/rust/inputs matches the test suite');
  } else {
    fs.mkdirSync(outDir, { recursive: true });
    fs.readdirSync(outDir).filter(n => ours(n) && !files.has(n)).forEach(n => fs.unlinkSync(path.join(outDir, n)));
    files.forEach((content, n) => fs.writeFileSync(path.join(outDir, n), content));
    console.log(`ran ${ran.length} test files`);
    failed.forEach(f => console.log(`fails with core/ in place of js/core: ${f}`));
    files.forEach((content, n) => console.log(`${n}: ${content.split('\n').filter(Boolean).length} inputs`));
  }
}

module.exports = { testFiles, capture };
