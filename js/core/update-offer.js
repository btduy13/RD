// An UpdateOffer is what an update installs and how it is verified, decided once from the release data:
//   { version, shell: "electron" | "tauri", url, sha256 }  found by Electron in a GitHub release. sha256 is GitHub's asset
//     digest or null; main.js re-reads the digest, or the "<asset>.sha256" sidecar, before it runs the installer.
//   { version, shell: "tauri", url, signature }            found by the Tauri updater plugin in latest.json. The plugin
//     refuses a download whose minisign signature does not match the pubkey in tauri.conf.json.
// shell "tauri" on Electron is the bridge: a release that carries the Tauri installer moves an Electron install to Tauri.
(function () {
  const RELEASE_DOWNLOAD_URL = "https://github.com/btduy13/RD/releases/download";
  // Release asset names. The release workflow names its uploads with these (scripts/release/tauri-release-assets.js).
  const electronSetupAsset = (version) => `rd-accounting-setup-${version}.exe`;
  const tauriSetupAsset = (version) => `rd-accounting-tauri-setup-${version}.exe`;
  const TAURI_UPDATER_PLATFORM = "windows-x86_64";

  const versionFromTag = (tag) => String(tag || "").replace(/^v/i, "").trim();

  function digestSha256(asset) {
    const match = /^sha256:([a-f0-9]{64})$/i.exec(String(asset.digest || ""));
    return match ? match[1].toLowerCase() : null;
  }

  // Without release JSON (GitHub API rate limit) only the version is known: the Electron installer at its usual URL.
  function offerForVersion(version) {
    return { version, shell: "electron", url: `${RELEASE_DOWNLOAD_URL}/v${version}/${electronSetupAsset(version)}`, sha256: null };
  }

  function offerFromRelease(release) {
    const version = versionFromTag(release && release.tag_name);
    if (!version) return null;
    const assets = Array.isArray(release.assets) ? release.assets.filter(a => a && typeof a.name === "string") : [];
    const tauri = assets.find(a => a.name === tauriSetupAsset(version));
    const electron = assets.find(a => a.name === electronSetupAsset(version))
      || assets.find(a => /\.exe$/i.test(a.name) && !/tauri/i.test(a.name));
    const asset = tauri || electron;
    if (!asset) return offerForVersion(version);
    return { version, shell: tauri ? "tauri" : "electron", url: asset.browser_download_url, sha256: digestSha256(asset) };
  }

  // The plugin's Update keeps the whole latest.json as rawJson; url and signature are its entry for this platform.
  function offerFromTauriUpdate(update) {
    const platforms = (update.rawJson && update.rawJson.platforms) || {};
    const entry = platforms[`${TAURI_UPDATER_PLATFORM}-nsis`] || platforms[TAURI_UPDATER_PLATFORM] || {};
    return { version: update.version, shell: "tauri", url: entry.url, signature: entry.signature };
  }

  const api = {
    RELEASE_DOWNLOAD_URL,
    TAURI_UPDATER_PLATFORM,
    electronSetupAsset,
    tauriSetupAsset,
    versionFromTag,
    offerForVersion,
    offerFromRelease,
    offerFromTauriUpdate
  };
  if (typeof window !== "undefined") window.RDUpdateOffer = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
