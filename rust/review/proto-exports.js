// Prototype: in a COPY of js/core, replace guarded CommonJS exports with one unguarded
// `module.exports = { ...names }` literal, to test whether rust-anything only counts that form.
const fs = require("fs"), path = require("path");
const dir = process.argv[2];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".js"))) {
  const p = path.join(dir, f);
  const src = fs.readFileSync(p, "utf8");
  if (/^module\.exports\s*=\s*\{/m.test(src)) continue; // already unguarded literal
  let names;
  try { names = Object.keys(require(p)); } catch (e) { console.log("skip", f, e.message); continue; }
  if (!names.length) { console.log("none", f); continue; }
  const stripped = src.replace(/(if\s*\(typeof module[^)]*\)\s*)?module\.exports\s*=/g, "var __protoApi =");
  fs.writeFileSync(p, stripped + `\nmodule.exports = { ${names.join(", ")} };\n`);
  console.log(f, names.length);
}
