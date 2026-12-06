// Phase D1 shadow (rust/PLAN.md), Tauri only. The JS core stays authoritative: every wrapped export still runs and
// returns its JS result. A sample of calls is also sent to the Rust port of the same export (src-tauri/src/core_shadow.rs)
// and any difference is logged to userData/core_shadow.jsonl. window.rustShadow.stats() shows the counts.
// On in debug builds; release builds need RD_CORE_SHADOW set. localStorage "rd.rustShadow" = "off" turns it off.
(function () {
  const tauri = window.__TAURI__ && window.__TAURI__.core;
  const table = window.RUST_SHADOW_TABLE;
  if (!tauri || !table) return;
  const { invoke } = tauri;

  // Marker encoding of core/rust/*-rs/index.cjs: values JSON cannot carry travel as one-key marker objects.
  const MARKERS = ["$undefined", "$utf16", "$num", "$bigint", "$date", "$bytes", "$buffer", "$map", "$set", "$object"];
  const single = (v, key) => Object.keys(v).length === 1 && key in v;
  const looksLikeMarker = (v) => {
    const keys = Object.keys(v);
    return keys.length === 1 && MARKERS.includes(keys[0]);
  };
  const enc = (v, key = "", skipToJson = false) => {
    if (v === undefined) return { $undefined: true };
    if (typeof v === "bigint") return { $bigint: String(v) };
    if (typeof v === "number") return Number.isFinite(v) && !Object.is(v, -0) ? v : { $num: Object.is(v, -0) ? "-0" : String(v) };
    if (typeof v === "string" && !v.isWellFormed()) return { $utf16: Array.from({ length: v.length }, (_, i) => v.charCodeAt(i)) };
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x, i) => enc(x, String(i)));
    if (v instanceof Date) return { $date: Number.isNaN(v.getTime()) ? "Invalid" : v.toISOString() };
    if (v instanceof Uint8Array) return { $bytes: Array.from(v) };
    if (v instanceof Map) return { $map: [...v].map(([k, x]) => [enc(k), enc(x)]) };
    if (v instanceof Set) return { $set: [...v].map((x) => enc(x)) };
    if (!skipToJson && typeof v.toJSON === "function") return enc(v.toJSON(key), key, true);
    const plain = Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== "function").map(([k, x]) => [k, enc(x, k)]));
    return looksLikeMarker(plain) ? { $object: plain } : plain;
  };
  // A port returns a function-valued property as {"$function": name}; the gate counts it equal to any function.
  const FUNCTION = function () {};
  const fromUnits = (units) => {
    let out = "";
    for (let i = 0; i < units.length; i += 8192) out += String.fromCharCode.apply(null, units.slice(i, i + 8192));
    return out;
  };
  const revive = (v) => Array.isArray(v) ? v.map(revive)
    : v !== null && typeof v === "object"
      ? (single(v, "$object") && v.$object !== null && typeof v.$object === "object" && !Array.isArray(v.$object)
          ? Object.fromEntries(Object.entries(v.$object).map(([k, x]) => [k, revive(x)]))
        : single(v, "$undefined") ? undefined
        : single(v, "$utf16") ? fromUnits(v.$utf16)
        : single(v, "$num") ? Number(v.$num)
        : single(v, "$bigint") ? BigInt(v.$bigint)
        : single(v, "$date") ? new Date(v.$date)
        : single(v, "$bytes") || single(v, "$buffer") ? Uint8Array.from(v.$bytes || v.$buffer)
        : single(v, "$map") ? new Map(v.$map.map(([k, x]) => [revive(k), revive(x)]))
        : single(v, "$set") ? new Set(v.$set.map(revive))
        : single(v, "$function") ? FUNCTION
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])))
      : v;
  // One text per outcome, so JS and Rust compare exactly: key order, -0, NaN, undefined and lone surrogates included.
  const text = (v) => JSON.stringify(enc(v));

  // Sampling keeps the shadow's cost on the page near BUDGET of each export's time between samples.
  const BUDGET = 0.01;
  const MIN_GAP_MS = 1000;
  const SLOW_SAMPLE_MS = 250;
  const SLOW_GAP_MS = 10 * 60 * 1000;
  const LOG_CHARS = 4000;

  const stats = { wrapped: 0, notFound: [], calls: 0, sampled: 0, same: 0, differ: 0, failed: 0, messageOnly: 0, byExport: {} };
  // Thrown errors compare by kind, as the gate does: V8 messages quote the caller's source ("list.filter is not a
  // function"), the port's cannot. A same-kind error with other text counts in messageOnly.
  const errorKind = (e) => (e == null ? null : String(e).split(":")[0]);
  const busy = new Set();
  const nextAt = Object.create(null);
  let depth = 0;

  function jsOutcome(ret, threw, error, args, sent, changed) {
    const after = changed ? changed.map((i) => text(args[i])) : null;
    return { ret: threw ? null : text(ret), error: threw ? String(error) : null, after, sent };
  }

  function rustOutcome(reply, changed, sent) {
    // A napi Err carries no arguments back (effects report their writes inside an ok reply), so `after` is not compared.
    if (!reply.ok) return { ret: null, error: reply.error, after: null };
    const value = JSON.parse(reply.text);
    if (!changed) return { ret: text(revive(value)), error: null, after: null };
    const after = changed.map((i) => (String(i) in value.after ? text(revive(value.after[i])) : sent[i]));
    return { ret: value.error === null ? text(revive(value.ret)) : null, error: value.error, after };
  }

  function firstDifference(a, b) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
  }

  function report(key, unit, name, js, rust, micros, clockMoved) {
    // jsMs: the JS export's own run; rustMs: the port's run in Tauri, JSON parse of the arguments included.
    const row = (stats.byExport[key] ||= { same: 0, differ: 0, jsMs: 0, rustMs: 0 });
    row.jsMs += js.ms;
    row.rustMs += (micros || 0) / 1000;
    const parts = [["error", errorKind(js.error), errorKind(rust.error)], ["ret", js.ret, rust.ret]];
    if (rust.after) js.after.forEach((a, i) => parts.push([`after[${i}]`, a, rust.after[i]]));
    const diff = parts.find(([, a, b]) => a !== b);
    if (!diff) {
      if (js.error !== rust.error) stats.messageOnly++;
      stats.same++;
      row.same++;
      return;
    }
    stats.differ++;
    row.differ++;
    const [part, a, b] = diff;
    const at = firstDifference(String(a), String(b));
    const from = Math.max(0, at - 200);
    const cut = (s) => (s == null ? s : String(s).slice(from, from + LOG_CHARS));
    if (row.differ === 1) console.warn(`[rust-shadow] ${key} differs in ${part} at char ${at}`);
    invoke("core_shadow_log", {
      entry: { unit, name, part, at, js: cut(part === "error" ? js.error : a), rust: cut(part === "error" ? rust.error : b), args: js.sent.map((s) => s.slice(0, LOG_CHARS)), micros, clockMoved },
    }).catch(() => {});
  }

  function wrap(holder, unit, name, changed) {
    const original = holder[name];
    const key = `${unit}/${name}`;
    if (typeof original !== "function") {
      stats.notFound.push(key);
      return;
    }
    const shadowed = function (...args) {
      stats.calls++;
      if (depth > 0 || busy.has(key) || performance.now() < (nextAt[key] || 0)) return original.apply(this, args);
      const t0 = performance.now();
      let sentValues;
      try {
        sentValues = args.map((a) => enc(a));
      } catch {
        nextAt[key] = Infinity;
        return original.apply(this, args);
      }
      const now = Date.now();
      const t1 = performance.now();
      let ret;
      let error;
      let threw = false;
      depth++;
      try {
        ret = original.apply(this, args);
      } catch (e) {
        threw = true;
        error = e;
      } finally {
        depth--;
      }
      // The port runs at `now`; if the clock ticked during the JS call, a timestamp written by it can differ by 1 ms.
      const clockMoved = Date.now() !== now;
      const t2 = performance.now();
      const sent = sentValues.map((v) => JSON.stringify(v));
      let js = null;
      try {
        js = jsOutcome(ret, threw, error, args, sent, changed);
        js.ms = t2 - t1;
      } catch {
        nextAt[key] = Infinity;
      }
      const cost = t1 - t0 + (performance.now() - t2);
      if (js) {
        const gap = Math.max(MIN_GAP_MS, cost / BUDGET, cost > SLOW_SAMPLE_MS ? SLOW_GAP_MS : 0);
        nextAt[key] = performance.now() + gap;
        busy.add(key);
        stats.sampled++;
        // Each argument travels as its JSON text, which the napi binding parses once; no Value round trip in Tauri.
        invoke("core_shadow", { unit, name, args: sent, now })
          .then((reply) => {
            if (reply.missing) throw new Error("no Rust port");
            report(key, unit, name, js, rustOutcome(reply, changed, sent), reply.micros, clockMoved);
          })
          .catch((e) => {
            stats.failed++;
            console.warn(`[rust-shadow] ${key}: ${e && e.message ? e.message : e}`);
          })
          .finally(() => busy.delete(key));
      }
      if (threw) throw error;
      return ret;
    };
    Object.defineProperty(shadowed, "name", { value: original.name });
    Object.defineProperty(shadowed, "length", { value: original.length });
    holder[name] = shadowed;
    stats.wrapped++;
  }

  window.rustShadow = { stats: () => JSON.parse(JSON.stringify(stats)) };
  if (localStorage.getItem("rd.rustShadow") === "off") return;
  invoke("core_shadow_enabled").then((enabled) => {
    if (!enabled) return;
    for (const [unit, { ns, exports }] of Object.entries(table)) {
      const holder = ns ? window[ns] : window;
      for (const [name, changed] of Object.entries(exports)) {
        if (holder) wrap(holder, unit, name, changed);
        else stats.notFound.push(`${unit}/${name}`);
      }
    }
    console.info(`[rust-shadow] on: ${stats.wrapped} exports wrapped, ${stats.notFound.length} not on the page`);
    // A summary line in the same log every 30 s while samples keep coming, so the log alone shows the coverage.
    let logged = -1;
    setInterval(() => {
      const done = stats.same + stats.differ + stats.failed;
      if (done === logged) return;
      logged = done;
      invoke("core_shadow_log", { entry: { summary: window.rustShadow.stats() } }).catch(() => {});
    }, 30000);
    invoke("core_shadow_log", { entry: { started: { wrapped: stats.wrapped, notFound: stats.notFound } } }).catch(() => {});
  }).catch((e) => {
    console.error("[rust-shadow] start failed", e);
    invoke("core_shadow_log", { entry: { startFailed: String((e && e.stack) || e) } }).catch(() => {});
  });
})();
