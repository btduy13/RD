// Print the tables for REVIEW.md from measure.py output. usage: node tables.js m-base.json m-tip.json
const [base, tip] = process.argv.slice(2).map(f => require(require("path").resolve(f)));
const K = ["pure", "global", "dom", "io"];
function totals(m, filter) {
  const t = { files: 0, lines: 0, functions: 0, pure: 0, global: 0, dom: 0, io: 0 };
  for (const [rel, f] of Object.entries(m.files)) {
    if (!filter(rel)) continue;
    t.files++; t.lines += f.lines; t.functions += f.functions;
    for (const k of K) t[k] += f.func_lines[k];
  }
  t.fnlines = K.reduce((a, k) => a + t[k], 0);
  return t;
}
const scopes = { "js/** (all)": r => true, "js/core": r => r.startsWith("js/core/"), "js ngoài core": r => !r.startsWith("js/core/") };
console.log("## totals: scope | files | lines | functions | fnlines | pure | global | dom | io  (base -> tip)");
for (const [name, f] of Object.entries(scopes)) {
  for (const [lab, m] of [["base", base], ["tip", tip]]) {
    const t = totals(m, f);
    const pct = k => (100 * t[k] / t.fnlines).toFixed(0) + "%";
    console.log([name, lab, t.files, t.lines, t.functions, t.fnlines, `${t.pure} (${pct("pure")})`, `${t.global} (${pct("global")})`, `${t.dom} (${pct("dom")})`, `${t.io} (${pct("io")})`].join(" | "));
  }
}
console.log("\n## per js/core file (tip): file | lines | fns | pure | global | dom | io (fn counts) | regex total | lookaround | backref | \\w | \\b | i-no-u | newRegExp | keyorder(keys/forin/json) | toFixed | Math.round | floor/ceil | parseFloat");
for (const [rel, f] of Object.entries(tip.files)) {
  if (!rel.startsWith("js/core/")) continue;
  const c = f.func_count, r = f.regex, k = f.key_order, n = f.number;
  console.log([rel.slice(8), f.lines, f.functions, c.pure, c.global, c.dom, c.io, r.total, r.lookaround.length, r.backref.length, r.word_class.length, r.word_boundary.length, r.i_without_u.length, r.new_RegExp.length,
    `${k.object_keys_values_entries.length}/${k.for_in.length}/${k.json_stringify.length}`, n.toFixed.length, n.Math_round.length, n.Math_floor_ceil_trunc.length, n.parseFloat.length].join(" | "));
}
const sum = (sel) => Object.entries(tip.files).filter(([r]) => r.startsWith("js/core/")).reduce((a, [, f]) => a + sel(f), 0);
console.log("core sums: regex", sum(f => f.regex.total), "lookaround", sum(f => f.regex.lookaround.length), "backref", sum(f => f.regex.backref.length),
  "\\w", sum(f => f.regex.word_class.length), "\\b", sum(f => f.regex.word_boundary.length), "i-no-u", sum(f => f.regex.i_without_u.length),
  "newRegExp", sum(f => f.regex.new_RegExp.length), "keys", sum(f => f.key_order.object_keys_values_entries.length), "forin", sum(f => f.key_order.for_in.length),
  "json", sum(f => f.key_order.json_stringify.length), "toFixed", sum(f => f.number.toFixed.length), "round", sum(f => f.number.Math_round.length),
  "floorceil", sum(f => f.number.Math_floor_ceil_trunc.length), "parseFloat", sum(f => f.number.parseFloat.length), "parseInt", sum(f => f.number.parseInt.length),
  "locale", sum(f => f.number.toLocaleString_or_NumberFormat.length));
