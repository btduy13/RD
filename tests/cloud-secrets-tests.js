// Cloud key and workspace secret: encrypted at rest through the desktop bridge, never written back into
// the form, carried between stations by one connection code, and never committed to the repo.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { webcrypto, createHash } = require("crypto");
const ROOT = path.join(__dirname, "..");
const KEY = "cloud_settings".replace(/^/, "rd_accounting_");

// The bridge stands in for Windows DPAPI: reversible only with this machine's own prefix.
const bridge = machine => ({
  protectText: async text => ({ ok: true, data: Buffer.from(machine + "|" + text).toString("base64") }),
  unprotectText: async data => {
    const [owner, ...rest] = Buffer.from(data, "base64").toString().split("|");
    return owner === machine ? { ok: true, data: rest.join("|") } : { ok: false, error: "other machine" };
  }
});

function app({ stored = {}, electronAPI = bridge("pc1"), role = "admin" } = {}) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, { id, value: "", checked: true, style: {}, dataset: {}, placeholder: "", textContent: "", innerHTML: "", setAttribute() {}, focus() {}, addEventListener() {} });
    return elements.get(id);
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, URL, Uint8Array, Math, Date, JSON, Promise, setTimeout,
    localStorage: { getItem: k => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = String(v); }, removeItem: k => { delete stored[k]; } },
    document: { getElementById: el, querySelectorAll: () => [], addEventListener() {} },
    cloudWorkspaceId: "ws-1", state: { users: [] }, toasts: [], copied: [], electronAPI,
    currentUser: { username: "sep", role }, openModal() {}, addEventListener() {}, closeModal() {}, updateCloudSyncBadge() {}, escapeHtmlText: String,
    showToast: (m, t) => ctx.toasts.push(`${t}: ${m}`), showConfirmModal: async () => true
  };
  ctx.navigator = { clipboard: { writeText: async t => { ctx.copied.push(t); } } };
  ctx.window = ctx;
  ctx.initCloudSync = async () => true;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/modules/settings.js"), "utf8"), ctx);
  ctx.el = el; ctx.stored = stored;
  ctx.settings = () => vm.runInContext("({ ...cloudSyncSettings })", ctx);
  ctx.fill = v => Object.entries({ "supabase-url": "", "supabase-key": "", "workspace-secret": "", "connect-code": "", ...v }).forEach(([k, x]) => { el("setting-cloud-" + k).value = x; });
  return ctx;
}
const LEGACY = JSON.stringify({ enabled: true, supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "KEY-123", workspaceSecret: "BI-MAT-456" });
const hidden = text => ["KEY-123", "BI-MAT-456"].forEach(s => assert.ok(!text.includes(s), "readable secret in: " + text));

const tests = {
  async "a station's existing readable settings are encrypted at start-up and still work"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    hidden(a.stored[KEY]);
    assert.strictEqual(a.settings().supabaseAnonKey, "KEY-123");
    const again = app({ stored: a.stored });
    await again.loadCloudSettings();
    assert.strictEqual(again.settings().supabaseAnonKey, "KEY-123");
    assert.strictEqual(again.settings().workspaceSecret, "BI-MAT-456");
  },
  async "the form never shows the key or secret, and saving it blank keeps them"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    a.openCloudSyncModal();
    ["supabase-key", "workspace-secret"].forEach(id => hidden(a.el("setting-cloud-" + id).value + a.el("setting-cloud-" + id).placeholder));
    assert.strictEqual(await a.saveCloudConfig(), true);
    assert.strictEqual(a.settings().supabaseAnonKey, "KEY-123");
    assert.strictEqual(a.settings().workspaceSecret, "BI-MAT-456");
    hidden(a.stored[KEY]);
  },
  async "one connection code sets up another station"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    await a.copyCloudConnectCode();
    const b = app({ electronAPI: bridge("pc2") });
    await b.loadCloudSettings();
    b.fill({ "connect-code": ` ${a.copied[0]}\n` });
    assert.strictEqual(await b.saveCloudConfig(), true);
    const { supabaseUrl, supabaseAnonKey, workspaceSecret } = b.settings();
    assert.deepStrictEqual([supabaseUrl, supabaseAnonKey, workspaceSecret], ["https://x.supabase.co", "KEY-123", "BI-MAT-456"]);
    hidden(b.stored[KEY]);
    assert.strictEqual(b.el("setting-cloud-connect-code").value, "", "the code does not stay on screen");
    b.fill({ "connect-code": "RDKN1.hong" });
    assert.strictEqual(await b.saveCloudConfig(), false);
    assert.strictEqual(b.settings().supabaseAnonKey, "KEY-123", "a broken code changes nothing");
  },
  async "settings encrypted on another machine are kept and the user is told to enter the code again"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    const before = a.stored[KEY];
    const b = app({ stored: { [KEY]: before }, electronAPI: bridge("pc2") });
    await b.loadCloudSettings();
    assert.strictEqual(b.stored[KEY], before);
    assert.strictEqual(b.settings().supabaseAnonKey, "");
    assert.ok(b.toasts.some(t => /mã kết nối/i.test(t)));
  },
  async "without the desktop bridge the settings still save and load"() {
    const a = app({ stored: { [KEY]: LEGACY }, electronAPI: null });
    await a.loadCloudSettings();
    assert.strictEqual(await a.saveCloudConfig(), true);
    const b = app({ stored: a.stored, electronAPI: null });
    await b.loadCloudSettings();
    assert.strictEqual(b.settings().supabaseAnonKey, "KEY-123");
  },
  async "only an administrator saves the connection or copies its secrets"() {
    for (const role of ["accountant", "viewer"]) {
      const a = app({ stored: { [KEY]: LEGACY }, role });
      await a.loadCloudSettings();
      a.fill({ "supabase-url": "https://evil.example", "supabase-key": "k" });
      assert.strictEqual(await a.saveCloudConfig(), false);
      await a.copyCloudConnectCode();
      await a.copyWorkspaceSecretSql();
      assert.deepStrictEqual(a.copied, []);
      assert.strictEqual(a.settings().supabaseUrl, "https://x.supabase.co");
    }
  },
  async "the SQL that turns the secret on carries only its hash"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    await a.copyWorkspaceSecretSql();
    hidden(a.copied[0]);
    assert.ok(a.copied[0].includes(createHash("sha256").update("BI-MAT-456").digest("hex")));
    assert.ok(a.copied[0].includes("'ws-1'"));
  },
  async "generated secrets are long and different, and the stored one can be removed"() {
    const a = app({ stored: { [KEY]: LEGACY } });
    await a.loadCloudSettings();
    a.generateWorkspaceSecret();
    const first = a.el("setting-cloud-workspace-secret").value;
    a.generateWorkspaceSecret();
    assert.ok(first.length >= 24 && first !== a.el("setting-cloud-workspace-secret").value);
    await a.removeWorkspaceSecret();
    assert.strictEqual(a.settings().workspaceSecret, "");
    assert.strictEqual(a.settings().supabaseAnonKey, "KEY-123");
  },
  async "no committed or shipped file contains a real Supabase key"() {
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).split("\n")
      .filter(f => /\.(js|json|jsonl|html|md|sql|rs|toml|yml|yaml|ts|css|txt|env|ps1|sh|bat)$/.test(f) && fs.existsSync(path.join(ROOT, f)));
    const found = files.filter(f => {
      const text = fs.readFileSync(path.join(ROOT, f), "utf8");
      if (/\bsb_(secret|publishable)_[A-Za-z0-9_-]{20,}/.test(text)) return true;
      return (text.match(/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]{20,}/g) || []).some(jwt => {
        try { return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url")).iss === "supabase"; } catch (e) { return false; }
      });
    });
    assert.deepStrictEqual(found, []);
  }
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "-", String(e.message).slice(0, 160).split("\n")[0]); }
  }
  console.log(failed ? `${failed} failed` : "cloud secrets tests passed");
  process.exitCode = failed ? 1 : 0;
})();
