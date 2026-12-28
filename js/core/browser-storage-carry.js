'use strict';
// Electron keeps preferences, the login, cloud-sync bookkeeping and unsaved drafts in the page's localStorage; Tauri's
// WebView2 profile starts empty. main.js writes the carried keys to <data folder>/browser-storage.json at startup and on
// close, and the Tauri shell runs importSnapshot as an initialization script (src-tauri/src/commands/browser_storage.rs),
// so the keys are in place before any app script reads localStorage.
// Snapshot: { version: 1, exportedAt: ISO time, keys: { <key>: <stored string> } }.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RdBrowserStorageCarry = api;
})(typeof window !== 'undefined' ? window : this, function () {
  const SNAPSHOT_VERSION = 1;
  const SNAPSHOT_FILE = 'browser-storage.json';
  // Set in Tauri's storage once a snapshot has been imported; its value is the snapshot's exportedAt.
  const MARKER_KEY = 'rd_browser_storage_imported';
  // What moves to Tauri. Left out on purpose: rd_accounting_error_logs (diagnostics), rd_accounting_online_cache (a stale
  // full-state copy the loader would fall back to instead of the shared database) and rd_accounting_last_sync_cache
  // (obsolete, deleted at startup).
  const CARRIED = {
    keys: [
      'rd_user_prefs', 'theme', 'sidebar-collapsed', 'rd_font_scale', 'rd.assetsView', 'rd.voucherDetailPane',
      'rd_accounting_auth_session',
      'rd_accounting_cloud_settings', 'rd_accounting_central_accounts',
      'rd_accounting_sync_dataset', 'rd_accounting_sync_v2_dataset',
      'rd_accounting_last_pulled_cloud_ts',
      'rd_accounting_cloud_push_pending', 'rd_accounting_cloud_push_pending_manifest',
      'rd_accounting_cloud_new_voucher_ledger',
      'rd_migrations_279_done'
    ],
    prefixes: ['rd_draft_']
  };

  // Self-contained: main.js sends its source into the Electron page (pickCarriedExpression).
  function pickCarried(storage, carried) {
    const out = {};
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (carried.keys.includes(key) || carried.prefixes.some(p => key.startsWith(p))) out[key] = storage.getItem(key);
    }
    return out;
  }

  function pickCarriedExpression(storageName) {
    return `(${pickCarried})(${storageName}, ${JSON.stringify(CARRIED)})`;
  }

  function buildSnapshot(keys, now) {
    return { version: SNAPSHOT_VERSION, exportedAt: new Date(now).toISOString(), keys };
  }

  function isCarried(key) {
    return CARRIED.keys.includes(key) || CARRIED.prefixes.some(p => key.startsWith(p));
  }

  // Imports once: after the marker is set it does nothing, and a key Tauri already has is never replaced.
  // Returns the keys it wrote.
  function importSnapshot(storage, snapshot) {
    if (storage.getItem(MARKER_KEY) !== null) return [];
    if (!snapshot || snapshot.version !== SNAPSHOT_VERSION || !snapshot.keys || typeof snapshot.keys !== 'object') return [];
    const imported = [];
    for (const key of Object.keys(snapshot.keys)) {
      const value = snapshot.keys[key];
      if (typeof value !== 'string' || !isCarried(key) || storage.getItem(key) !== null) continue;
      storage.setItem(key, value);
      imported.push(key);
    }
    storage.setItem(MARKER_KEY, String(snapshot.exportedAt || ''));
    return imported;
  }

  return { SNAPSHOT_VERSION, SNAPSHOT_FILE, MARKER_KEY, CARRIED, pickCarried, pickCarriedExpression, buildSnapshot, importSnapshot };
});
