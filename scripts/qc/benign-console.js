'use strict';
// The only console errors QC scenarios ignore: the app runs offline under the harness, so its update check and its web font and
// CDN script fail, and the Tauri build's CSP refuses the update check's fetches. Anything else (a ReferenceError in an update
// function, say) counts.
const UPDATE_HOSTS = /(?:api\.github\.com|raw\.githubusercontent\.com|cdn\.jsdelivr\.net)/.source;
const BENIGN = [
  /^Check update error: (?:Error: )?(?:Không thể kết nối máy chủ cập nhật|Could not fetch a valid release JSON from the remote)/,
  /^Failed to load resource: net::ERR_NAME_NOT_RESOLVED \(https:\/\/(?:fonts\.googleapis\.com|cdn\.jsdelivr\.net)\//,
  new RegExp(`^Connecting to 'https://${UPDATE_HOSTS}/[^']*' violates the following Content Security Policy directive`),
  new RegExp(`^Fetch API cannot load https://${UPDATE_HOSTS}/\\S* Refused to connect because it violates the document's Content Security Policy`)
];

const isBenign = (message) => BENIGN.some(re => re.test(message));

module.exports = { isBenign };
