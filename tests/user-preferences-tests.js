'use strict';

const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function createStorage(initial) {
  const map = { ...(initial || {}) };
  return {
    map,
    getItem(key) { return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null; },
    setItem(key, value) { map[key] = String(value); }
  };
}

function loadUserPrefsModule(storage) {
  const sandbox = {
    window: {},
    console,
    JSON,
    localStorage: storage,
    getWebStorage() { return storage; }
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'js/core/user-preferences.js'), 'utf8'),
    sandbox
  );
  return sandbox;
}

function testMigrateLegacyTheme() {
  const storage = createStorage({ theme: 'light' });
  const api = loadUserPrefsModule(storage);
  const prefs = api.getUserPrefs();
  assert.equal(prefs.theme, 'light');
  assert.equal(JSON.parse(storage.getItem('rd_user_prefs')).theme, 'light');
  console.log('legacy theme migration passed');
}

function testActiveOnlyDefaultAppliedOnceToOldPrefs() {
  const storage = createStorage({ rd_user_prefs: JSON.stringify({ v: 1, debtActiveOnly: false, theme: 'dark' }) });
  let api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().debtActiveOnly, true, 'old saved false is replaced by the new default once');
  api.saveUserPrefs({ debtActiveOnly: false });
  api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().debtActiveOnly, false, 'a choice made after the upgrade is kept');
  console.log('active-only default migration passed');
}

function testDesignVersionSwitchesToDarkOnce() {
  const storage = createStorage({ rd_user_prefs: JSON.stringify({ v: 1, theme: 'light', designVersion: 'c1', debtActiveOnlyDefaulted: true }) });
  let api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().theme, 'dark', 'old light prefs move to the dark Binh minh design once');
  api.saveUserPrefs({ theme: 'light' });
  api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().theme, 'light', 'a light choice made after the upgrade is kept');
  assert.equal(JSON.parse(storage.getItem('rd_user_prefs')).designVersion, 'c2');
  console.log('design version dark default passed');
}

function testSaveAndMergePrefs() {
  const storage = createStorage({});
  const api = loadUserPrefsModule(storage);
  api.saveUserPrefs({ theme: 'light', lastTab: 'debts', debtsViewTab: 'company' });
  const prefs = api.getUserPrefs();
  assert.equal(prefs.theme, 'light');
  assert.equal(prefs.lastTab, 'debts');
  assert.equal(prefs.debtsViewTab, 'company');
  assert.equal(storage.getItem('theme'), 'light');
  console.log('save and merge prefs passed');
}

function testPrintFontScalePersist() {
  const storage = createStorage({});
  const api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().printFontScale, 1);
  api.saveUserPrefs({ printFontScale: 1.1 });
  const prefs = api.getUserPrefs();
  assert.equal(prefs.printFontScale, 1.1);
  assert.equal(JSON.parse(storage.getItem('rd_user_prefs')).printFontScale, 1.1);
  console.log('print font scale persist passed');
}

function testPrinterPreferencesPersist() {
  const storage = createStorage({});
  const api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().printDirectEnabled, true);
  assert.equal(api.getUserPrefs().printPrinterDeviceName, '');

  api.saveUserPrefs({
    printDirectEnabled: false,
    printPrinterDeviceName: 'Brother_QL_820NWB'
  });
  const prefs = api.getUserPrefs();
  const saved = JSON.parse(storage.getItem('rd_user_prefs'));
  assert.equal(prefs.printDirectEnabled, false);
  assert.equal(prefs.printPrinterDeviceName, 'Brother_QL_820NWB');
  assert.equal(saved.printDirectEnabled, false);
  assert.equal(saved.printPrinterDeviceName, 'Brother_QL_820NWB');
  console.log('printer preferences persist passed');
}

function testPrintTemplatePersist() {
  const storage = createStorage({});
  const api = loadUserPrefsModule(storage);
  assert.equal(api.getUserPrefs().printTemplate.marginRightMm, 5);
  const template = { ...api.getUserPrefs().printTemplate, fontFamily: 'Arial', marginRightMm: 4 };
  api.saveUserPrefs({ printTemplate: template });
  const saved = JSON.parse(storage.getItem('rd_user_prefs')).printTemplate;
  assert.equal(saved.fontFamily, 'Arial');
  assert.equal(saved.marginRightMm, 4);
  console.log('print template persist passed');
}

testMigrateLegacyTheme();
testSaveAndMergePrefs();
testActiveOnlyDefaultAppliedOnceToOldPrefs();
testDesignVersionSwitchesToDarkOnce();
testPrintFontScalePersist();
testPrinterPreferencesPersist();
testPrintTemplatePersist();
console.log('user preferences tests passed');
