'use strict';
// Run by scripts/qc/tauri-updater-proof.js: the build's updater points at that script's local latest.json. Checks the
// page's UpdateOffer, that the plugin downloads and verifies the signed installer, and that it refuses a manifest whose
// installer bytes do not match the signature (the server answers the "x-proof: tampered" header with that manifest).
// It never calls install(): that would run the installer and exit the app.
module.exports = async (qc) => qc.js(`(async () => {
  const offer = await window.electronAPI.checkForUpdate();
  const download = async (headers) => {
    const update = await window.__TAURI__.updater.check({ headers });
    try {
      await update.download(undefined, { headers });
      return "verified";
    } catch (err) {
      return String(err);
    }
  };
  return { offer, good: await download({}), tampered: await download({ "x-proof": "tampered" }) };
})()`);
