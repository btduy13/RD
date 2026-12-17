// Runs the real Supabase SQL chain (setup, V3, V4, V5, V6) on a throwaway in-process Postgres and
// checks the workspace secret on every RPC the public key may call.
// Usage: npm i --prefix <dir> @electric-sql/pglite && node scripts/qc/sql-security-check.js <dir>
const fs = require("fs"), path = require("path"), assert = require("assert");
const lib = path.resolve(process.argv[2] || ".", "node_modules/@electric-sql/pglite/dist");
const { PGlite } = require(path.join(lib, "index.cjs"));
const { pgcrypto } = require(path.join(lib, "contrib/pgcrypto.cjs"));
const ROOT = path.join(__dirname, "..", "..");
const WS = "00000000-0000-4000-8000-000000000001";
const SECRET = "test-only-secret";

const CALLS = secret => {
  const s = secret === undefined ? "" : `, p_workspace_secret => ${secret === null ? "null" : `'${secret}'`}`;
  const w = `p_workspace_id => '${WS}'`;
  return {
    rd_cloud_status: `select * from rd_cloud_status(${w}${s})`,
    rd_sync_snapshot: `select * from rd_sync_snapshot(${w}${s})`,
    rd_sync_delta: `select * from rd_sync_delta(${w}, p_after_version => 0${s})`,
    rd_ids_by_prefix: `select * from rd_ids_by_prefix(${w}, p_prefix => 'v_'${s})`,
    rd_find_ids: `select * from rd_find_ids(${w}, p_ids => array['v_1']${s})`,
    rd_rows_by_ids: `select * from rd_rows_by_ids(${w}, p_ids => array['v_1']${s})`,
    rd_apply_sync_transaction: `select rd_apply_sync_transaction(${w}, p_expected_sync_version => -1, p_rows => '[]', p_updated_by => 't'${s})`,
    rd_reserve_voucher_id: `select rd_reserve_voucher_id(${w}, p_lock_id => 'lock_x', p_data => '{}', p_updated_by => 't'${s})`
  };
};

(async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec("create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema extensions; grant usage on schema extensions to anon; create publication supabase_realtime;");
  const asAnon = async sql => {
    await db.exec("set role anon");
    try { return { rows: (await db.query(sql)).rows }; } catch (e) { return { error: e.message }; } finally { await db.exec("reset role"); }
  };
  const run = async file => { await db.exec(fs.readFileSync(path.join(ROOT, file), "utf8")); console.log("applied", file); };

  await run("supabase_setup.sql");
  await run("supabase_online_v3_migration.sql");
  await run("supabase_online_v4_egress_migration.sql");
  await db.query("insert into rd_accounting_data(workspace_id,id,data,last_modified) values ($1,'v_1','{\"id\":\"1\"}',1) on conflict do nothing", [WS]);
  const open = await asAnon(CALLS().rd_sync_snapshot);
  assert.ok(open.rows && open.rows.length > 0);
  console.log("before V6: the public key alone reads the ledger (the live server today)");

  await run("supabase_online_v5_sync_reliability_migration.sql");
  await run("supabase_online_v6_security_migration.sql");
  for (const [fn, sql] of Object.entries(CALLS())) assert.ok(!(await asAnon(sql)).error, `${fn} keeps working before a secret is set`);
  console.log("V6 without a secret row: all 8 functions still work");

  await db.query("insert into rd_workspace_secrets(workspace_id, secret_hash) values ($1, encode(extensions.digest($2,'sha256'),'hex'))", [WS, SECRET]);
  for (const [label, secret] of [["no secret", undefined], ["null secret", null], ["wrong secret", "nope"], ["empty secret", ""]]) {
    for (const [fn, sql] of Object.entries(CALLS(secret))) {
      const r = await asAnon(sql);
      assert.ok(r.error && r.error.includes("RD_WORKSPACE_SECRET_INVALID"), `${fn} must refuse ${label}: ${JSON.stringify(r).slice(0, 120)}`);
    }
  }
  for (const [fn, sql] of Object.entries(CALLS(SECRET))) assert.ok(!(await asAnon(sql)).error, `${fn} accepts the right secret`);
  console.log("V6 with a secret row: refused without it, accepted with it, on all 8 functions");

  for (const t of ["rd_accounting_data", "rd_workspaces", "rd_workspace_secrets"]) {
    for (const sql of [`select * from ${t}`, `delete from ${t}`]) assert.ok((await asAnon(sql)).error, `anon must not run: ${sql}`);
  }
  // Any other function the public key can execute would be a way around the secret.
  const extra = (await db.query("select p.proname, pg_get_function_identity_arguments(p.oid) args from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('anon', p.oid, 'execute')")).rows
    .filter(r => !r.args.includes("p_workspace_secret")).map(r => `${r.proname}(${r.args})`);
  assert.deepStrictEqual(extra, [], "functions callable by the public key without the secret");

  const vault = { v: 1, iv: "a", data: "b" };
  const ver = (await db.query("select sync_version from rd_workspaces where id=$1", [WS])).rows[0].sync_version;
  await asAnon(`select rd_apply_sync_transaction('${WS}', ${ver}, '${JSON.stringify([{ id: "metadata", data: { accountVault: vault, users: [1] } }])}', 't', '${SECRET}')`);
  const meta = (await db.query("select data from rd_accounting_data where id='metadata' and workspace_id=$1", [WS])).rows[0].data;
  assert.deepStrictEqual(meta, { accountVault: vault }, "the encrypted vault is stored, raw accounts are not");
  console.log("OK");
})().catch(e => { console.error("FAIL", e.message); process.exit(1); });
