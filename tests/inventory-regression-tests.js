'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const coreSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'inventory-core.js'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'inventory.js'), 'utf8');
const sandbox = {
  window: {},
  state: { vouchers: [], products: [], partners: [] },
  console,
  Date,
  Map,
  Set,
  Number,
  String,
  Array,
  Object,
  Math,
  JSON
};
vm.createContext(sandbox);
vm.runInContext(coreSource, sandbox, { filename: 'inventory-core.js' });
vm.runInContext(source, sandbox, { filename: 'inventory.js' });

const movement = sandbox.window.getInventoryVoucherProductMovement;
const makeId = sandbox.window.generateUniqueInventoryVoucherId;

const purchase = movement({
  type: 'purchase',
  items: [
    { productId: 'P1', qty: 2, price: 100 },
    { productId: 'P1', qty: 3, price: 200 },
    { productId: 'P2', qty: 99, price: 999 }
  ]
}, 'P1');
assert.equal(purchase.inQty, 5, 'all repeated product lines must be included');
assert.equal(purchase.outQty, 0);
assert.equal(purchase.unitCost, 160, 'movement cost should be quantity weighted');

const purchaseReturn = movement({
  type: 'purchase_return',
  items: [{ productId: 'P1', qty: 4, price: 300, cogsUnit: 125 }]
}, 'P1');
assert.equal(purchaseReturn.inQty, 0);
assert.equal(purchaseReturn.outQty, 4, 'purchase returns must leave inventory');
assert.equal(purchaseReturn.unitCost, 125, 'outbound movements must use recorded COGS');

const salesReturn = movement({
  type: 'sales_return',
  items: [{ productId: 'P1', qty: 2, price: 450, cogsUnit: 120 }]
}, 'P1');
assert.equal(salesReturn.inQty, 2, 'sales returns must re-enter inventory');

// The stock card counts a line written in another case for the catalog product, like recalculateAccounting does.
const engine = { window: {}, console };
vm.createContext(engine);
['chart-of-accounts.js', 'accounting-engine.js'].forEach(file =>
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'core', file), 'utf8'), engine, { filename: file }));
const sale = { type: 'sales', items: [{ productId: 'OLBMD34', qty: 4, price: 10, cogsUnit: 7 }] };
const caseOnly = engine.createProductResolver([{ id: 'OLBMd34' }]);
assert.equal(movement(sale, 'OLBMd34', caseOnly).outQty, 4, 'a line differing only in case belongs to the catalog product');
const both = engine.createProductResolver([{ id: 'OLBMd34' }, { id: 'OLBMD34' }]);
assert.equal(movement(sale, 'OLBMd34', both), null, 'an exact catalog match keeps the line');
assert.equal(movement(sale, 'OLBMD34', both).outQty, 4);

sandbox.state.vouchers = [{ id: 'PNK-Q1000' }, { id: 'PNK-Q1000-1' }];
assert.equal(makeId('PNK-Q', 1000), 'PNK-Q1000-2', 'generated inventory voucher IDs must avoid collisions');

// The update UI end to end on each shell: what it hands to downloadAndInstallUpdate after a check.
async function installedUrlAfterCheck({ release, checkForUpdate }) {
  const installed = [];
  const element = () => ({ style: {}, innerHTML: '', innerText: '' });
  const elements = new Map();
  const updateSandbox = {
    window: {
      RDUpdateOffer: require('../js/core/update-offer'),
      electronAPI: {
        getLocalVersion: async () => '3.8.4',
        downloadAndInstallUpdate: async (url) => { installed.push(url); return { ok: true }; },
        onDownloadProgress: () => {},
        ...(checkForUpdate ? { checkForUpdate } : {})
      }
    },
    document: { getElementById: (id) => elements.get(id) || elements.set(id, element()).get(id) },
    fetch: async (url) => {
      if (!release || !url.includes('/releases/latest')) return { ok: false, status: 500 };
      return { ok: true, json: async () => release };
    },
    AbortSignal: { timeout: () => undefined },
    showToast: () => {},
    setTimeout: () => {},
    console
  };
  vm.createContext(updateSandbox);
  vm.runInContext(source, updateSandbox, { filename: 'inventory.js' });
  await updateSandbox.window.initLocalVersionDisplay();
  await updateSandbox.window.checkForUpdates(true);
  await updateSandbox.window.triggerUpdateFlow();
  return installed;
}

(async () => {
  const download = (name) => `https://github.com/btduy13/RD/releases/download/v3.9.0/${name}`;
  const asset = (name) => ({ name, browser_download_url: download(name) });
  const electronRelease = { tag_name: 'v3.9.0', assets: [asset('rd-accounting-setup-3.9.0.exe')] };
  assert.deepEqual(await installedUrlAfterCheck({ release: electronRelease }), [download('rd-accounting-setup-3.9.0.exe')]);

  const bridgeRelease = { tag_name: 'v3.9.0', assets: [...electronRelease.assets, asset('rd-accounting-tauri-setup-3.9.0.exe')] };
  assert.deepEqual(await installedUrlAfterCheck({ release: bridgeRelease }), [download('rd-accounting-tauri-setup-3.9.0.exe')],
    'Electron must install the Tauri installer when the release carries it');

  const tauriOffer = { version: '3.9.1', shell: 'tauri', url: 'https://example.test/t.exe', signature: 'c2ln' };
  assert.deepEqual(await installedUrlAfterCheck({ checkForUpdate: async () => tauriOffer }), [tauriOffer.url],
    'Tauri must install what its updater plugin found, without the GitHub API');
  assert.deepEqual(await installedUrlAfterCheck({ checkForUpdate: async () => null }), [], 'nothing newer installs nothing');

  console.log('inventory regression tests passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});

