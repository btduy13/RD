"""Measure a checkout of RD for the Rust-core review.

usage: python -I measure.py <checkout root> <out.json>

Per outermost function in js/**/*.js (IIFE wrappers are descended into), classify:
  dom    - touches document/window or a DOM API anywhere in its body
  io     - else: fs/require/fetch/localStorage/electronAPI/supabase
  global - else: reads a free `state` or a top-level mutable let/var of any js file
  pure   - else
Precedence dom > io > global > pure: one DOM touch puts the whole function in dom.
Scopes are approximate: a name declared anywhere in the function counts as local.
Also per js/core file: free identifiers (not declared in the file, not a builtin) and where
they are defined, regex traps, key-order and number traps.
"""
import json, os, re, sys
import tree_sitter_javascript as tsjs
from tree_sitter import Language, Parser

JS = Language(tsjs.language())
parser = Parser(JS)

DOM_IDS = {"document", "window", "HTMLElement", "Element", "alert", "confirm", "prompt",
           "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "MutationObserver",
           "ResizeObserver", "IntersectionObserver", "CustomEvent", "KeyboardEvent", "navigator",
           "location", "history", "FileReader", "DOMParser"}
DOM_PROPS = {"innerHTML", "outerHTML", "textContent", "classList", "querySelector", "querySelectorAll",
             "getElementById", "getElementsByClassName", "addEventListener", "removeEventListener",
             "appendChild", "insertAdjacentHTML", "createElement", "dataset", "closest",
             "getBoundingClientRect", "scrollIntoView", "removeChild", "replaceChildren"}
IO_IDS = {"fs", "require", "fetch", "localStorage", "sessionStorage", "indexedDB", "XMLHttpRequest",
          "WebSocket", "electronAPI", "supabase", "supabaseClient", "process"}
IO_PROPS = {"electronAPI", "readFileSync", "writeFileSync", "invoke"}
BUILTINS = set("""Object Array Math JSON Number String Boolean Date Map Set WeakMap WeakSet Promise Error
TypeError RangeError SyntaxError RegExp Symbol parseInt parseFloat isNaN isFinite Infinity NaN undefined
console Intl encodeURIComponent decodeURIComponent encodeURI decodeURI setTimeout clearTimeout setInterval
clearInterval globalThis module exports require __dirname __filename Buffer process BigInt Reflect Proxy
arguments URL URLSearchParams TextEncoder TextDecoder structuredClone queueMicrotask crypto atob btoa
Uint8Array Uint16Array Int32Array Float64Array ArrayBuffer DataView Function eval self escape unescape
AbortController performance""".split())


def text(src, n):
    return src[n.start_byte:n.end_byte].decode("utf8", "replace")


def walk(n):
    stack = [n]
    while stack:
        x = stack.pop()
        yield x
        stack.extend(reversed(x.children))


FUNC_TYPES = {"function_declaration", "function_expression", "arrow_function", "method_definition",
              "generator_function_declaration", "function"}


def is_iife(fn):
    p = fn.parent
    while p is not None and p.type == "parenthesized_expression":
        p = p.parent
    return p is not None and p.type == "call_expression" and p.child_by_field_name("function") is not None \
        and fn.start_byte >= p.child_by_field_name("function").start_byte \
        and fn.end_byte <= p.child_by_field_name("function").end_byte


def outer_functions(root):
    out = []

    def visit(n):
        for c in n.children:
            if c.type in FUNC_TYPES:
                if is_iife(c):
                    visit(c)
                else:
                    out.append(c)
            else:
                visit(c)
    visit(root)
    return out


def pattern_names(n, src, acc):
    for x in walk(n):
        if x.type in ("identifier", "shorthand_property_identifier_pattern"):
            acc.add(text(src, x))


def declared_names(n, src):
    acc = set()
    for x in walk(n):
        t = x.type
        if t == "variable_declarator":
            nm = x.child_by_field_name("name")
            if nm is not None:
                pattern_names(nm, src, acc)
        elif t in ("function_declaration", "generator_function_declaration", "class_declaration",
                   "function_expression"):
            nm = x.child_by_field_name("name")
            if nm is not None:
                acc.add(text(src, nm))
        elif t == "formal_parameters":
            for c in x.children:
                if c.type == "assignment_pattern":
                    pattern_names(c.child_by_field_name("left"), src, acc)
                else:
                    pattern_names(c, src, acc)
        elif t == "arrow_function":
            p = x.child_by_field_name("parameter")
            if p is not None:
                acc.add(text(src, p))
        elif t == "catch_clause":
            p = x.child_by_field_name("parameter")
            if p is not None:
                pattern_names(p, src, acc)
        elif t == "for_in_statement":
            left = x.child_by_field_name("left")
            if left is not None:
                pattern_names(left, src, acc)
    return acc


def used_ids(n, src):
    ids, props = [], set()
    for x in walk(n):
        if x.type in ("identifier", "shorthand_property_identifier"):
            ids.append((text(src, x), x.start_point[0] + 1))
        elif x.type == "property_identifier":
            props.add(text(src, x))
    return ids, props


def top_level_decls(root, src):
    funcs, mutables, consts = set(), set(), set()
    for c in root.children:
        if c.type in ("function_declaration", "generator_function_declaration", "class_declaration"):
            nm = c.child_by_field_name("name")
            if nm is not None:
                funcs.add(text(src, nm))
        elif c.type in ("lexical_declaration", "variable_declaration"):
            kind = c.children[0].type  # let / const / var
            for d in c.children:
                if d.type != "variable_declarator":
                    continue
                names = set()
                pattern_names(d.child_by_field_name("name"), src, names)
                val = d.child_by_field_name("value")
                if val is not None and val.type in ("function_expression", "arrow_function", "function"):
                    funcs |= names
                elif kind == "const":
                    consts |= names
                else:
                    mutables |= names
    return funcs, mutables, consts


def js_files(root):
    out = []
    for dp, dns, fns in os.walk(os.path.join(root, "js")):
        dns[:] = [d for d in dns if d not in ("graphify-out", "node_modules")]
        for f in fns:
            if f.endswith(".js"):
                out.append(os.path.join(dp, f))
    return sorted(out)


REGEX_CHECKS = {
    "lookaround": re.compile(r"\(\?<?[=!]"),
    "backref": re.compile(r"\\[1-9]|\\k<"),
    "word_class": re.compile(r"\\[wW]"),
    "word_boundary": re.compile(r"\\[bB]"),
    "digit_class": re.compile(r"\\[dD]"),
}


def main():
    root, outp = sys.argv[1], sys.argv[2]
    files = js_files(root)
    parsed = {}
    defs = {}  # name -> set of rel files (top-level function/const/let/var)
    mutables_all = set()
    for f in files:
        src = open(f, "rb").read()
        tree = parser.parse(src)
        rel = os.path.relpath(f, root).replace("\\", "/")
        parsed[rel] = (src, tree)
        fn, mut, con = top_level_decls(tree.root_node, src)
        for nm in fn | mut | con:
            defs.setdefault(nm, set()).add(rel)
        mutables_all |= mut
        # window.X = ... assignments define globals too
        for x in walk(tree.root_node):
            if x.type == "assignment_expression":
                left = x.child_by_field_name("left")
                if left is not None and left.type == "member_expression":
                    obj = left.child_by_field_name("object")
                    prop = left.child_by_field_name("property")
                    if obj is not None and prop is not None and text(src, obj) in ("window", "globalThis"):
                        defs.setdefault(text(src, prop), set()).add(rel)

    result = {"root": root, "files": {}}
    for rel, (src, tree) in parsed.items():
        nlines = src.count(b"\n") + (0 if src.endswith(b"\n") else 1)
        fstats = {"lines": nlines, "functions": 0, "func_lines": {"pure": 0, "global": 0, "dom": 0, "io": 0},
                  "func_count": {"pure": 0, "global": 0, "dom": 0, "io": 0}, "fn_detail": []}
        for fn in outer_functions(tree.root_node):
            decl = declared_names(fn, src)
            ids, props = used_ids(fn, src)
            names = {i for i, _ in ids}
            free = {i for i in names if i not in decl}
            if free & DOM_IDS or props & DOM_PROPS:
                cls = "dom"
            elif free & IO_IDS or props & IO_PROPS:
                cls = "io"
            elif "state" in free or (free & mutables_all):
                cls = "global"
            else:
                cls = "pure"
            ln = fn.end_point[0] - fn.start_point[0] + 1
            fstats["functions"] += 1
            fstats["func_lines"][cls] += ln
            fstats["func_count"][cls] += 1
            nm = fn.child_by_field_name("name")
            fstats["fn_detail"].append({"name": text(src, nm) if nm is not None else None,
                                        "line": fn.start_point[0] + 1, "lines": ln, "class": cls,
                                        "dom": sorted((free & DOM_IDS) | (props & DOM_PROPS)),
                                        "io": sorted((free & IO_IDS) | (props & IO_PROPS)),
                                        "globals": sorted(("state" in free and {"state"} or set()) | (free & mutables_all))})
        if rel.startswith("js/core/"):
            fdecl = declared_names(tree.root_node, src)
            ids, props = used_ids(tree.root_node, src)
            typeof_names = set()
            for x in walk(tree.root_node):
                if x.type == "unary_expression" and text(src, x).startswith("typeof"):
                    arg = x.child_by_field_name("argument")
                    if arg is not None and arg.type == "identifier":
                        typeof_names.add(text(src, arg))
            free = {}
            for i, line in ids:
                if i in fdecl or i in BUILTINS:
                    continue
                free.setdefault(i, []).append(line)
            ext = []
            for nm, lines in sorted(free.items()):
                where = sorted(defs.get(nm, []))
                if nm in DOM_IDS:
                    kind = "dom"
                elif nm in IO_IDS:
                    kind = "io"
                elif nm == "state" or nm in mutables_all:
                    kind = "global-state"
                elif any(w.startswith("js/core/") for w in where):
                    kind = "core"
                elif where:
                    kind = "outside-core"
                else:
                    kind = "undefined-here"
                ext.append({"name": nm, "kind": kind, "lines": lines[:5], "uses": len(lines),
                            "defined_in": where, "typeof_guarded": nm in typeof_names})
            fstats["free"] = ext
            # regex traps
            rx = {k: [] for k in REGEX_CHECKS}
            rx.update({"total": 0, "i_without_u": [], "y_flag": [], "new_RegExp": []})
            for x in walk(tree.root_node):
                if x.type == "regex":
                    rx["total"] += 1
                    pat = x.child_by_field_name("pattern")
                    flg = x.child_by_field_name("flags")
                    p = text(src, pat) if pat is not None else ""
                    fl = text(src, flg) if flg is not None else ""
                    line = x.start_point[0] + 1
                    for k, r in REGEX_CHECKS.items():
                        if r.search(p):
                            rx[k].append(line)
                    if "i" in fl and "u" not in fl:
                        rx["i_without_u"].append(line)
                    if "y" in fl:
                        rx["y_flag"].append(line)
                elif x.type == "new_expression":
                    c = x.child_by_field_name("constructor")
                    if c is not None and text(src, c) == "RegExp":
                        rx["new_RegExp"].append(x.start_point[0] + 1)
            fstats["regex"] = rx
            # key order and number traps
            s = src.decode("utf8", "replace")
            def lines_of(pattern):
                return [s.count("\n", 0, m.start()) + 1 for m in re.finditer(pattern, s)]
            fstats["key_order"] = {
                "object_keys_values_entries": lines_of(r"Object\.(keys|values|entries)\("),
                "for_in": [x.start_point[0] + 1 for x in walk(tree.root_node)
                           if x.type == "for_in_statement" and b" in " in src[x.start_byte:x.child_by_field_name("right").start_byte]],
                "json_stringify": lines_of(r"JSON\.stringify\("),
            }
            fstats["number"] = {
                "toFixed": lines_of(r"\.toFixed\("),
                "Math_round": lines_of(r"Math\.round\("),
                "Math_floor_ceil_trunc": lines_of(r"Math\.(floor|ceil|trunc)\("),
                "parseFloat": lines_of(r"\bparseFloat\("),
                "parseInt": lines_of(r"\bparseInt\("),
                "toLocaleString_or_NumberFormat": lines_of(r"toLocaleString\(|NumberFormat\("),
                "EPSILON_or_tolerance": lines_of(r"EPSILON|\b0\.00*1\b|1e-\d"),
            }
        fstats.pop("fn_detail") if not rel.startswith("js/core/") else None
        result["files"][rel] = fstats
    json.dump(result, open(outp, "w", encoding="utf8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
