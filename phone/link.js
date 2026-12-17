// Kênh nối máy tính với điện thoại làm mic. Dùng chung cho app và trang điện thoại (voice-phone/).
//
// Máy chủ trung chuyển không được tin: nó chỉ thấy tin đã mã hóa. Khóa nằm sau dấu # của mã QR nên không gửi lên
// host nào. Mỗi chiều một khóa riêng, mỗi tin có số thứ tự nằm trong phần xác thực, nên tin giả, tin phát lại và
// tin bị dội ngược đều bị bỏ.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VoiceLink = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const VERSION = "1";
  const SCAN_TIMEOUT_MS = 5 * 60 * 1000;
  const SESSION_MAX_MS = 12 * 60 * 60 * 1000;
  const PING_MS = 20 * 1000;
  const SILENCE_MS = 50 * 1000;
  const RESEND_MS = 4 * 1000;
  const MAX_SENDS = 4;
  const MAX_TEXT = 2000;

  const subtle = () => globalThis.crypto.subtle;
  const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
  const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const fromB64 = (text) => Uint8Array.from(atob(String(text).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const randomId = (n = 16) => toB64(randomBytes(n));

  // ---------- Mã QR ----------
  const RELAY_URL = /^https:\/\/([a-z0-9-]{1,63})\.supabase\.co$/;
  const normalizeRelayUrl = (url) => String(url || "").trim().replace(/\/+$/, "");
  const isRelayUrl = (url) => RELAY_URL.test(normalizeRelayUrl(url));

  function createPairing({ relayUrl, relayKey }) {
    return { relayUrl: normalizeRelayUrl(relayUrl), relayKey, channel: `voice-${randomId()}`, secret: toB64(randomBytes(32)) };
  }
  function pairingUrl(pageUrl, pairing) {
    const params = new URLSearchParams({
      v: VERSION, r: RELAY_URL.exec(pairing.relayUrl)[1], k: pairing.relayKey, c: pairing.channel, s: pairing.secret
    });
    return `${pageUrl}#${params}`;
  }
  function parsePairing(hash) {
    const p = new URLSearchParams(String(hash || "").replace(/^#/, ""));
    const relayUrl = `https://${p.get("r")}.supabase.co`;
    if (p.get("v") !== VERSION || !isRelayUrl(relayUrl) || !p.get("k") || !/^voice-[\w-]{20,}$/.test(p.get("c") || "")) return null;
    try {
      if (fromB64(p.get("s")).length !== 32) return null;
    } catch {
      return null;
    }
    return { relayUrl, relayKey: p.get("k"), channel: p.get("c"), secret: p.get("s") };
  }

  // ---------- Mã hóa ----------
  async function createCodec(pairing, role) {
    const base = await subtle().importKey("raw", fromB64(pairing.secret), "HKDF", false, ["deriveKey"]);
    const text = (s) => new TextEncoder().encode(s);
    const derive = (direction) => subtle().deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: text(pairing.channel), info: text(`rd-voice-${VERSION}-${direction}`) },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
    );
    const [fromPc, fromPhone] = await Promise.all([derive("pc"), derive("phone")]);
    const [outKey, inKey] = role === "pc" ? [fromPc, fromPhone] : [fromPhone, fromPc];
    const epoch = randomId(12); // mỗi lần mở trang hoặc mở app là một lượt đánh số mới
    const seen = new Map();
    let seq = 0;
    const header = (m) => text(`${m.e}|${m.n}`);

    return {
      async seal(body) {
        const message = { e: epoch, n: ++seq };
        const iv = randomBytes(12);
        const data = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: header(message) }, outKey, text(JSON.stringify(body)));
        return { ...message, i: toB64(iv), d: toB64(data) };
      },
      // Trả null cho mọi tin không hợp lệ: không giải mã được, bị sửa hoặc phát lại.
      async open(message) {
        try {
          if (typeof message.e !== "string" || !Number.isSafeInteger(message.n)) return null;
          const data = await subtle().decrypt({ name: "AES-GCM", iv: fromB64(message.i), additionalData: header(message) }, inKey, fromB64(message.d));
          if (message.n <= (seen.get(message.e) || 0)) return null;
          seen.set(message.e, message.n);
          return JSON.parse(new TextDecoder().decode(data));
        } catch {
          return null;
        }
      }
    };
  }

  // ---------- Máy tính ----------
  // transport: { send(message), onMessage(fn), onStatus(fn), close() }
  async function hostLink({ pairing, transport, onState, onSay, now = Date.now }) {
    const codec = await createCodec(pairing, "pc");
    const startedAt = now();
    const handled = new Set();
    let device = null;
    let lastHeard = 0;
    let state = "waiting";
    let timer = null;
    let queue = Promise.resolve();

    function setState(next, detail) {
      if (state === next) return;
      state = next;
      onState(next, detail);
    }
    const send = (body) => {
      queue = queue.then(async () => { if (state !== "closed") transport.send(await codec.seal(body)); }).catch(() => {});
      return queue;
    };
    async function close(reason) {
      if (state === "closed") return;
      await send({ t: "end", reason });
      clearInterval(timer);
      setState("closed", reason);
      transport.close();
    }

    let incoming = Promise.resolve();
    transport.onMessage((message) => {
      incoming = incoming.then(async () => {
        const body = await codec.open(message);
        if (!body || state === "closed") return;
        if (!device && body.t === "hello" && typeof body.device === "string") device = body.device;
        if (body.device !== device) return void send({ t: "taken", device: body.device });
        lastHeard = now();
        setState("connected");
        if (body.t === "hello") send({ t: "welcome" });
        else if (body.t === "ping") send({ t: "pong" });
        else if (body.t === "bye") close("phone-left");
        else if (body.t === "say" && typeof body.id === "string" && typeof body.text === "string") {
          send({ t: "heard", id: body.id });
          if (handled.has(body.id)) return; // điện thoại gửi lại vì chưa nhận được báo đã nghe
          handled.add(body.id);
          const said = body.text.trim().slice(0, MAX_TEXT);
          if (said) onSay(said);
        }
      }).catch((err) => console.error("[voice-link]", err));
    });
    transport.onStatus((status) => {
      if (status === "failed" && state === "waiting") onState("relay-error");
    });
    timer = setInterval(() => {
      const at = now();
      if (!device && at - startedAt > SCAN_TIMEOUT_MS) close("scan-timeout");
      else if (at - startedAt > SESSION_MAX_MS) close("session-timeout");
      else if (state === "connected" && at - lastHeard > SILENCE_MS) setState("lost");
    }, 1000);
    timer.unref?.();

    return {
      get state() { return state; },
      reply: (text, { busy = false } = {}) => send({ t: busy ? "busy" : "reply", text: String(text || "") }),
      close
    };
  }

  // ---------- Điện thoại ----------
  async function phoneLink({ pairing, transport, device, onState, onReply }) {
    const codec = await createCodec(pairing, "phone");
    const waiting = new Map();
    let state = "connecting";
    let lastHeard = 0;
    let queue = Promise.resolve();

    function setState(next, detail) {
      if (state === next) return;
      state = next;
      onState(next, detail);
    }
    const stopped = () => state === "ended" || state === "taken";
    const send = (body) => {
      queue = queue.then(async () => { if (!stopped()) transport.send(await codec.seal({ ...body, device })); }).catch(() => {});
      return queue;
    };
    const hello = () => send({ t: "hello" });
    function stop(next, detail) {
      setState(next, detail);
      clearInterval(timer);
      waiting.forEach((w) => { clearInterval(w.timer); w.resolve(false); });
      waiting.clear();
      transport.close();
    }

    let incoming = Promise.resolve();
    transport.onMessage((message) => {
      incoming = incoming.then(async () => {
        const body = await codec.open(message);
        if (!body || stopped()) return;
        if (body.t === "taken") {
          if (body.device === device) stop("taken");
          return;
        }
        lastHeard = Date.now();
        if (body.t === "end") return stop("ended", body.reason);
        setState("connected");
        if (body.t === "heard" && waiting.has(body.id)) {
          const w = waiting.get(body.id);
          clearInterval(w.timer);
          waiting.delete(body.id);
          w.resolve(true);
        } else if (body.t === "busy" || body.t === "reply") onReply(body.text, body.t === "busy");
      }).catch((err) => console.error("[voice-link]", err));
    });
    transport.onStatus((status) => {
      if (status === "ready") hello();
      else if (status === "failed" && !stopped()) setState("lost");
    });
    const timer = setInterval(() => {
      if (state === "connected" && Date.now() - lastHeard > SILENCE_MS) setState("lost");
      send({ t: state === "connected" ? "ping" : "hello" });
    }, PING_MS);
    timer.unref?.();

    return {
      get state() { return state; },
      // true khi máy tính báo đã nhận; false khi gửi lại vài lần vẫn không thấy trả lời.
      say(text) {
        const id = randomId(9);
        const body = { t: "say", id, text: String(text).slice(0, MAX_TEXT) };
        return new Promise((resolve) => {
          let sends = 1;
          const retry = setInterval(() => {
            if (sends++ < MAX_SENDS) return void send(body);
            clearInterval(retry);
            waiting.delete(id);
            setState("lost");
            resolve(false);
          }, RESEND_MS);
          waiting.set(id, { timer: retry, resolve });
          send(body);
        });
      },
      wake: hello, // màn hình vừa mở khóa: chào lại ngay thay vì chờ nhịp sau
      leave: async () => { await send({ t: "bye" }); stop("ended", "phone-left"); }
    };
  }

  // ---------- Trung chuyển qua Supabase Realtime Broadcast ----------
  function supabaseTransport(supabaseLib, pairing) {
    const client = supabaseLib.createClient(pairing.relayUrl, pairing.relayKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const channel = client.channel(pairing.channel, { config: { private: false, broadcast: { self: false, ack: false } } });
    let messageFn = () => {};
    let statusFn = () => {};
    let ready = false;
    const pending = [];
    const push = (payload) => channel.send({ type: "broadcast", event: "m", payload });
    channel.on("broadcast", { event: "m" }, ({ payload }) => messageFn(payload));
    channel.subscribe((status) => {
      ready = status === "SUBSCRIBED";
      if (ready) {
        statusFn("ready");
        pending.splice(0).forEach(push);
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") statusFn("failed");
    });
    return {
      send(message) {
        if (ready) push(message);
        else if (pending.length < 20) pending.push(message);
      },
      onMessage(fn) { messageFn = fn; },
      onStatus(fn) { statusFn = fn; if (ready) fn("ready"); },
      close() { client.removeAllChannels(); }
    };
  }

  return { createPairing, pairingUrl, parsePairing, isRelayUrl, normalizeRelayUrl, createCodec, hostLink, phoneLink, supabaseTransport, randomId, SCAN_TIMEOUT_MS, SESSION_MAX_MS };
});
