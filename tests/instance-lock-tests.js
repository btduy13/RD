'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HELD_MESSAGE, acquire, holdOrExit } = require('../js/core/instance-lock');

const root = path.join(__dirname, '..');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rd-instance-lock-'));

function testSecondAcquirerWaitsForTheFirst() {
  const dir = tempDir();
  const first = acquire(dir);
  assert.strictEqual(first.kind, 'Acquired');
  assert.strictEqual(acquire(dir).kind, 'HeldByOther');
  first.release();
  const second = acquire(dir);
  assert.strictEqual(second.kind, 'Acquired');
  second.release();
}

function testCreatesAMissingDataFolder() {
  const lock = acquire(path.join(tempDir(), 'data'));
  assert.strictEqual(lock.kind, 'Acquired');
  lock.release();
}

function testHeldFolderShowsTheMessageAndExits() {
  const dir = tempDir();
  const first = acquire(dir);
  const shown = [];
  const exits = [];
  holdOrExit(dir, { showErrorBox: (title, message) => shown.push(message) }, (code) => exits.push(code));
  assert.deepStrictEqual(shown, [HELD_MESSAGE]);
  assert.deepStrictEqual(exits, [0]);
  first.release();
}

// A process that dies holding the lock (crash, Task Manager kill) must not block the next start.
async function testLockDiesWithItsProcess() {
  const dir = tempDir();
  const holder = spawn(process.execPath, ['-e', `
    const lock = require(${JSON.stringify(path.join(root, 'js/core/instance-lock'))}).acquire(${JSON.stringify(dir)});
    console.log(lock.kind);
    setInterval(() => {}, 1000);
  `]);
  const kind = await new Promise((resolve) => holder.stdout.once('data', (chunk) => resolve(String(chunk).trim())));
  assert.strictEqual(kind, 'Acquired');
  assert.strictEqual(acquire(dir).kind, 'HeldByOther');
  holder.kill('SIGKILL');
  await new Promise((resolve) => holder.once('exit', resolve));
  const after = acquire(dir);
  assert.strictEqual(after.kind, 'Acquired');
  after.release();
}

function testMainLocksBeforeTheStoreOpens() {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const lockAt = main.indexOf("require('./js/core/instance-lock').holdOrExit(path.join(app.getPath('userData'), 'data'), dialog)");
  assert(lockAt > 0, 'main.js must lock the userData data folder');
  assert(lockAt < main.indexOf('app.whenReady()'), 'the lock must come before the store opens');
}

(async () => {
  if (process.platform !== 'win32') {
    console.log('instance lock tests skipped: the lock is Windows only');
    return;
  }
  testSecondAcquirerWaitsForTheFirst();
  testCreatesAMissingDataFolder();
  testHeldFolderShowsTheMessageAndExits();
  await testLockDiesWithItsProcess();
  testMainLocksBeforeTheStoreOpens();
  console.log('instance lock tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
