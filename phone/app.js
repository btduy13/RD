(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const MIC_STOP_TIMEOUT_MS = 5000;
  const MAX_QUICK_ENDS = 3;

  const LINK_TEXT = {
    connecting: "Đang nối với máy tính…",
    connected: "Đã nối với máy tính",
    lost: "Mất kết nối, đang nối lại…",
    taken: "Mã này đang dùng cho điện thoại khác. Lấy mã mới trên máy tính.",
    ended: "Đã ngắt. Quét mã mới trên máy tính để nói tiếp."
  };

  // ---------- Mã ghép đôi ----------
  // Khóa lấy từ sau dấu # rồi xóa khỏi thanh địa chỉ; chỉ giữ trong thẻ này để tải lại trang vẫn vào được.
  function readPairing() {
    const fromLink = VoiceLink.parsePairing(location.hash);
    if (fromLink) {
      sessionStorage.setItem("rd_phone_pairing", location.hash);
      history.replaceState(null, "", location.pathname);
      return fromLink;
    }
    return VoiceLink.parsePairing(sessionStorage.getItem("rd_phone_pairing"));
  }
  function deviceId() {
    let id = localStorage.getItem("rd_phone_device");
    if (!id) {
      id = VoiceLink.randomId();
      localStorage.setItem("rd_phone_device", id);
    }
    return id;
  }

  let link = null;
  let linkState = "connecting";
  let recording = null;
  let lastReply = "";
  const ended = () => linkState === "ended" || linkState === "taken";
  const problem = VoiceMic.supportProblem({ hasRecognition: !!Recognition, isSecure: window.isSecureContext, userAgent: navigator.userAgent });

  function render() {
    $("link").textContent = LINK_TEXT[linkState];
    $("link").dataset.state = linkState;
    $("mic").textContent = !recording ? "Bấm để nói" : recording.stopping ? "Đang gửi…" : "Đang nghe. Bấm để gửi";
    $("mic").setAttribute("aria-pressed", String(!!recording));
    $("mic").disabled = !!problem || (recording ? recording.stopping : linkState !== "connected");
    $("send").disabled = ended() || !!recording;
    $("again").hidden = !lastReply;
    $("leave").hidden = ended();
    if (recording) $("heard").textContent = recording.text() || "…";
  }

  // ---------- Đọc câu trả lời ----------
  let unlocked = false;
  // iPhone chỉ cho đọc thành tiếng sau khi trang đã đọc một lần ngay trong cú chạm của người dùng.
  function unlockSpeech() {
    if (unlocked || !window.speechSynthesis) return;
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    speechSynthesis.speak(silent);
    unlocked = true;
  }
  function speak(text) {
    if (!window.speechSynthesis || !text) return;
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "vi-VN";
    const voice = speechSynthesis.getVoices().find((v) => /^vi\b/i.test(v.lang.replace("_", "-")));
    if (voice) utterance.voice = voice;
    speechSynthesis.speak(utterance);
  }

  async function send(text) {
    $("heard").textContent = text;
    $("status").textContent = "Đang gửi…";
    const delivered = await link.say(text);
    if (delivered) {
      if ($("status").textContent === "Đang gửi…") $("status").textContent = "Đang xử lý…";
      return;
    }
    $("status").textContent = "Máy tính chưa nhận được. Câu nằm trong ô dưới, bấm Gửi để thử lại.";
    if (!$("text").value) $("text").value = text;
  }

  // ---------- Nhận giọng ----------
  function startRecording() {
    unlockSpeech();
    if (window.speechSynthesis && speechSynthesis.speaking) speechSynthesis.cancel();
    const finished = []; // đoạn của các lượt nghe trước, khi trình duyệt tự ngắt vì im lặng
    let current = [];
    let error = "";
    let timer = null;
    let startedAt = 0;
    let quickEnds = 0;
    let recognition = null;

    const own = {
      stopping: false,
      text: () => VoiceMic.joinTranscripts([...finished, ...current]),
      stop() {
        own.stopping = true;
        // Có máy không báo kết thúc sau khi dừng: tự chốt để trang không treo.
        timer = setTimeout(finish, MIC_STOP_TIMEOUT_MS);
        recognition.stop();
        render();
      }
    };
    function finish() {
      if (recording !== own) return;
      clearTimeout(timer);
      recognition.onresult = recognition.onerror = recognition.onend = null;
      try { recognition.abort(); } catch { /* đã dừng */ }
      const heard = own.text();
      recording = null;
      $("heard").textContent = heard;
      $("status").textContent = heard && !error ? "" : VoiceMic.errorText(error || "no-speech");
      // Bị ngắt vì lỗi thì câu có thể thiếu: để người dùng xem rồi tự gửi.
      if (heard && error) $("text").value = heard;
      else if (heard) send(heard);
      render();
    }
    function listen() {
      recognition = new Recognition();
      recognition.lang = "vi-VN";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (event) => {
        current = Array.from(event.results, (r) => r[0].transcript);
        render();
      };
      recognition.onerror = (event) => {
        if (event.error !== "no-speech" && event.error !== "aborted") error = event.error;
      };
      recognition.onend = () => {
        quickEnds = performance.now() - startedAt < 500 ? quickEnds + 1 : 0;
        if (quickEnds >= MAX_QUICK_ENDS) error = error || "ended-immediately";
        if (own.stopping || error) return finish();
        finished.push(...current);
        current = [];
        listen();
      };
      startedAt = performance.now();
      try {
        recognition.start();
      } catch (e) {
        error = e.name || "start-failed";
        finish();
      }
    }
    recording = own;
    $("status").textContent = "Nói hết các món rồi bấm lần nữa để gửi.";
    listen();
    render();
  }

  // ---------- Khởi động ----------
  async function start() {
    const pairing = readPairing();
    if (!pairing) {
      linkState = "ended";
      render();
      $("link").textContent = "Mở trang này bằng cách quét mã QR trên máy tính.";
      return;
    }
    if (problem) $("status").textContent = `${problem} Bạn vẫn gõ được.`;
    link = await VoiceLink.phoneLink({
      pairing,
      device: deviceId(),
      transport: VoiceLink.supabaseTransport(supabase, pairing),
      onState(state) {
        linkState = state;
        if (ended()) sessionStorage.removeItem("rd_phone_pairing");
        render();
      },
      onReply(text, busy) {
        if (busy) return void ($("status").textContent = "Đang xử lý…");
        $("status").textContent = "";
        if (!text) return;
        lastReply = text;
        $("reply").textContent = text;
        if (!recording) speak(text);
        render();
      }
    });
    render();
  }

  let wakeLock = null;
  async function keepAwake() {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
    } catch { /* máy không hỗ trợ: màn hình tắt như thường */ }
  }

  $("mic").addEventListener("click", () => {
    if (!recording) keepAwake();
    if (recording) recording.stop();
    else startRecording();
  });
  $("type").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = $("text").value.trim();
    if (!text || !link || ended()) return;
    unlockSpeech();
    $("text").value = "";
    send(text);
  });
  $("again").addEventListener("click", () => speak(lastReply));
  $("leave").addEventListener("click", () => link?.leave());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (wakeLock) keepAwake();
    link?.wake();
  });

  render();
  start();
})();
