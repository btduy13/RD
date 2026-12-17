(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const KEYS = { sentences: "rd_voice_sentences", results: "rd_voice_results" };
  const MIC_STOP_TIMEOUT_MS = 5000;
  const MAX_QUICK_ENDS = 3;

  function load(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      $("send-status").textContent = "Điện thoại không cho lưu. Hãy gửi kết quả trước khi đóng trang.";
    }
  }

  let sentences = load(KEYS.sentences, null) || VoiceMic.SAMPLE_SENTENCES;
  let results = load(KEYS.results, {});
  let index = 0;
  let session = null; // lần nói đang diễn ra

  const attemptsOf = (sentence) => (Object.hasOwn(results, sentence) ? results[sentence] : []);
  const lastAttempt = () => attemptsOf(sentences[index]).at(-1);

  // ---------- Đọc bằng giọng Việt ----------
  const vietnameseVoices = () => (window.speechSynthesis ? speechSynthesis.getVoices() : [])
    .filter((v) => /^vi\b/i.test(v.lang.replace("_", "-")));

  function speak(text) {
    if (!window.speechSynthesis) {
      $("status").textContent = "Trình duyệt này không đọc thành tiếng được.";
      return;
    }
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "vi-VN";
    const voice = vietnameseVoices()[0];
    if (voice) utterance.voice = voice;
    else $("status").textContent = "Điện thoại chưa báo có giọng Việt. Nghe thử xem có đọc đúng không.";
    speechSynthesis.speak(utterance);
  }

  // ---------- Hiển thị ----------
  function render() {
    const attempt = lastAttempt();
    const recording = !!session;
    $("sentence-count").textContent = `Câu ${index + 1}/${sentences.length}`;
    $("progress").textContent = `Đã thử ${sentences.filter((s) => attemptsOf(s).length).length}`;
    $("sentence").textContent = sentences[index];
    $("prev").disabled = recording || index === 0;
    $("next").disabled = recording || index === sentences.length - 1;
    $("mic").textContent = !recording ? (attempt ? "Nói lại câu này" : "Bấm để nói") : session.stopping ? "Đang xử lý…" : "Đang nghe. Bấm để dừng";
    $("mic").setAttribute("aria-pressed", String(recording));
    $("mic").disabled = !Recognition || !!(session && session.stopping);

    $("result").hidden = !recording && !attempt;
    $("verdict").hidden = recording;
    $("heard").textContent = recording ? session.text() || "…" : attempt ? attempt.heard || "(không nghe được)" : "";
    $("right").setAttribute("aria-pressed", String(attempt?.verdict === "right"));
    $("wrong").setAttribute("aria-pressed", String(attempt?.verdict === "wrong"));
    $("replay").disabled = !attempt?.heard;
    ["share", "copy", "clear", "save-sentences", "reset-sentences"].forEach((id) => { $(id).disabled = recording; });
  }

  // ---------- Nhận giọng ----------
  function startSession() {
    if (window.speechSynthesis) speechSynthesis.cancel();
    const sentence = sentences[index];
    const finished = []; // đoạn của các lượt nghe trước, khi trình duyệt tự ngắt vì im lặng
    const alternatives = new Set();
    let current = [];
    let error = "";
    let stoppedAt = 0;
    let timer = null;
    let startedAt = 0;
    let quickEnds = 0;
    let recognition = null;

    const own = {
      stopping: false,
      text: () => VoiceMic.joinTranscripts([...finished, ...current]),
      stop() {
        own.stopping = true;
        stoppedAt = performance.now();
        // Có máy không báo kết thúc sau khi dừng: tự chốt để trang không treo.
        timer = setTimeout(finish, MIC_STOP_TIMEOUT_MS);
        recognition.stop();
        render();
      }
    };

    function finish() {
      if (session !== own) return;
      clearTimeout(timer);
      recognition.onresult = recognition.onerror = recognition.onend = null;
      try { recognition.abort(); } catch { /* đã dừng */ }
      const heard = own.text();
      const attempt = {
        heard,
        raw: [...finished, ...current],
        alternatives: [...alternatives],
        waitMs: stoppedAt ? Math.round(performance.now() - stoppedAt) : 0,
        error,
        verdict: ""
      };
      session = null;
      // Lỗi trước khi nghe được chữ nào (chưa cấp quyền, mất mạng) vẫn ghi lại để biết máy nào không dùng được.
      results[sentence] = [...attemptsOf(sentence), attempt];
      save(KEYS.results, results);
      $("status").textContent = error ? VoiceMic.errorText(error) : heard ? "Đúng ý bạn nói không?" : VoiceMic.errorText("no-speech");
      render();
    }

    function listen() {
      recognition = new Recognition();
      recognition.lang = "vi-VN";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      recognition.onresult = (event) => {
        current = Array.from(event.results, (r) => r[0].transcript);
        Array.from(event.results).filter((r) => r.isFinal).forEach((r) => {
          for (let i = 1; i < r.length; i++) alternatives.add(r[i].transcript);
        });
        render();
      };
      recognition.onerror = (event) => {
        // Im lặng không phải lỗi khi người dùng còn đang giữ phiên nghe.
        if (event.error !== "no-speech" && event.error !== "aborted") error = event.error;
      };
      recognition.onend = () => {
        // Máy ngắt ngay sau khi mở, nhiều lần liền: dừng hẳn thay vì mở lại mãi.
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

    session = own;
    $("status").textContent = "Đọc câu ở trên, hoặc nói theo cách bạn hay nói.";
    listen();
    render();
  }

  // ---------- Nút bấm ----------
  $("mic").addEventListener("click", () => (session ? session.stop() : startSession()));
  function go(step) {
    index += step;
    $("status").textContent = "";
    render();
  }
  $("prev").addEventListener("click", () => go(-1));
  $("next").addEventListener("click", () => go(1));
  function setVerdict(verdict) {
    lastAttempt().verdict = verdict;
    save(KEYS.results, results);
    $("status").textContent = "Đã ghi.";
    render();
  }
  $("right").addEventListener("click", () => setVerdict("right"));
  $("wrong").addEventListener("click", () => setVerdict("wrong"));
  $("replay").addEventListener("click", () => speak(lastAttempt().heard));

  const report = () => VoiceMic.buildReport({
    sentences,
    results,
    device: { userAgent: navigator.userAgent, voices: vietnameseVoices().map((v) => v.name) }
  });
  async function copyReport() {
    const text = report();
    try {
      await navigator.clipboard.writeText(text);
      $("send-status").textContent = "Đã sao chép. Dán vào tin nhắn để gửi.";
    } catch {
      $("report").hidden = false;
      $("report").value = text;
      $("report").select();
      $("send-status").textContent = "Không tự sao chép được. Giữ vào ô bên dưới để sao chép.";
    }
  }
  $("copy").addEventListener("click", copyReport);
  $("share").addEventListener("click", async () => {
    if (!navigator.share) return copyReport();
    try {
      await navigator.share({ title: "Kết quả thử giọng nói", text: report() });
      $("send-status").textContent = "Đã mở bảng gửi.";
    } catch (e) {
      if (e.name !== "AbortError") await copyReport();
    }
  });
  $("clear").addEventListener("click", () => {
    if (!confirm("Xóa mọi kết quả trên điện thoại này?")) return;
    results = {};
    save(KEYS.results, results);
    $("report").hidden = true;
    $("send-status").textContent = "Đã xóa kết quả.";
    render();
  });

  function useSentences(list) {
    sentences = list;
    index = 0;
    $("sentences").value = sentences.join("\n");
    render();
  }
  $("save-sentences").addEventListener("click", () => {
    const list = VoiceMic.parseSentences($("sentences").value);
    if (!list.length) return alert("Hãy nhập ít nhất một câu.");
    save(KEYS.sentences, list);
    useSentences(list);
    scrollTo({ top: 0 });
  });
  $("reset-sentences").addEventListener("click", () => {
    if (!confirm("Bỏ bộ câu của bạn và dùng câu mẫu?")) return;
    localStorage.removeItem(KEYS.sentences);
    useSentences(VoiceMic.SAMPLE_SENTENCES);
  });

  // ---------- Khởi động ----------
  const problem = VoiceMic.supportProblem({
    hasRecognition: !!Recognition,
    isSecure: window.isSecureContext,
    userAgent: navigator.userAgent
  });
  $("support").textContent = problem || "Trình duyệt có hỗ trợ nhận giọng nói.";
  $("support").classList.toggle("bad", !!problem);
  if (window.speechSynthesis) speechSynthesis.getVoices(); // danh sách giọng tải chậm, gọi sớm để có sẵn
  useSentences(sentences);
})();
