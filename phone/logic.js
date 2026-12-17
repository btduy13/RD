// Phần tính toán của trang thử giọng nói, tách khỏi giao diện để test bằng Node.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.VoiceMic = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Repo công khai: câu mẫu không được chứa tên khách.
  const SAMPLE_SENTENCES = [
    "Lên đơn, co giảm sáu mươi ba tư Bình Minh hai chục cái",
    "Ống lạnh sáu mươi hai ly năm cây, ống lạnh hai bảy mười cây",
    "Ống nóng hai lăm PPR Bình Minh tám mét",
    "Tê đều chín mươi PPR năm cái, co chín mươi mười cái",
    "Nối giảm bốn mươi hai lăm mười lăm cái giá tám ngàn rưỡi",
    "Măng sông ren trong inox ba tư sáu cái",
    "Van khóa đồng bốn chín Sanwa hai cái",
    "Dây Cadivi một chấm năm màu đỏ hai cuộn",
    "Cầu dao Schneider hai pha hai mươi ampe ba cái",
    "Máy nước nóng năng lượng mặt trời hai trăm lít phi năm tám một bộ",
    "Keo dán ống hai lăm gam năm tuýp, băng keo non mười cuộn",
    "Chiết khấu tất cả mười lăm phần trăm",
    "Ống bốn lăm, phụ kiện mười sáu",
    "Dòng hai sửa thành ba mươi cái, bỏ dòng ba",
    "Sửa giá kho co sáu mươi thành mười hai ngàn rưỡi",
    "Thu tiền mặt, tổng cộng một triệu hai"
  ];

  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

  // Chrome trên Android trả mỗi đoạn kèm cả phần đã nói trước đó ("co", "co giảm", "co giảm 60").
  // Nối thẳng các đoạn sẽ lặp chữ, nên đoạn nào mở đầu bằng đoạn trước thì thay cho đoạn trước.
  function joinTranscripts(parts) {
    const out = [];
    for (const part of parts) {
      const text = clean(part);
      if (!text) continue;
      const last = out[out.length - 1];
      const extendsLast = last !== undefined &&
        `${text.toLowerCase()} `.startsWith(`${last.toLowerCase()} `);
      if (extendsLast) out[out.length - 1] = text;
      else out.push(text);
    }
    return out.join(" ");
  }

  function parseSentences(text) {
    return String(text || "").split(/\r?\n/).map(clean).filter(Boolean);
  }

  function supportProblem({ hasRecognition, isSecure, userAgent }) {
    const ua = String(userAgent || "");
    if (!isSecure) return "Trang phải mở bằng https thì mới dùng được mic.";
    // Trình duyệt nằm trong Zalo, Facebook... thường không cho dùng mic.
    if (/Zalo|FBAN|FBAV|Instagram|Line\//i.test(ua)) {
      return "Bạn đang mở trang trong một ứng dụng khác. Hãy mở bằng Chrome (Android) hoặc Safari (iPhone).";
    }
    if (!hasRecognition) return "Trình duyệt này không nhận giọng nói. Hãy dùng Chrome (Android) hoặc Safari (iPhone).";
    return "";
  }

  const ERROR_TEXT = {
    "not-allowed": "Chưa được phép dùng mic. Hãy cho phép mic trong cài đặt của trình duyệt rồi thử lại.",
    "service-not-allowed": "Điện thoại đang tắt nhận giọng nói. Trên iPhone, bật Siri hoặc Đọc chính tả trong Cài đặt.",
    "audio-capture": "Không tìm thấy mic.",
    "network": "Mất kết nối tới dịch vụ nhận giọng nói. Kiểm tra mạng rồi thử lại.",
    "no-speech": "Không nghe thấy gì. Hãy nói gần điện thoại hơn.",
    "language-not-supported": "Điện thoại này không nhận tiếng Việt.",
    "ended-immediately": "Điện thoại ngắt mic ngay khi vừa mở. Đóng ứng dụng khác đang dùng mic rồi thử lại."
  };
  const errorText = (code) => ERROR_TEXT[code] || `Lỗi nhận giọng nói: ${code}`;

  const VERDICT_TEXT = { right: "đúng", wrong: "sai" };

  function buildReport({ sentences, results, device }) {
    const tried = sentences.filter((s) => (results[s] || []).length > 0);
    const lastVerdicts = tried.map((s) => results[s][results[s].length - 1].verdict);
    const lines = [
      "KẾT QUẢ THỬ GIỌNG NÓI",
      `Máy: ${device.userAgent}`,
      `Giọng đọc tiếng Việt: ${device.voices.length ? device.voices.join(", ") : "không có"}`,
      `Đã thử ${tried.length}/${sentences.length} câu. Lần cuối nghe đúng ${lastVerdicts.filter((v) => v === "right").length}, sai ${lastVerdicts.filter((v) => v === "wrong").length}, chưa đánh giá ${lastVerdicts.filter((v) => !v).length}.`
    ];
    tried.forEach((sentence) => {
      lines.push("", `Câu ${sentences.indexOf(sentence) + 1}: ${sentence}`);
      results[sentence].forEach((r, i) => {
        const verdict = VERDICT_TEXT[r.verdict] || "chưa đánh giá";
        lines.push(`  Lần ${i + 1} (${verdict}, ${r.waitMs} ms): ${r.heard || "(không nghe được)"}`);
        if (r.error) lines.push(`    Lỗi: ${r.error}`);
        const raw = (r.raw || []).map(clean).filter(Boolean);
        if (raw.length > 1) lines.push(`    Đoạn gốc: ${raw.join(" | ")}`);
        const others = (r.alternatives || []).map(clean).filter((a) => a && !raw.includes(a));
        if (others.length) lines.push(`    Cách nghe khác: ${others.join(" | ")}`);
      });
    });
    return lines.join("\n");
  }

  return { SAMPLE_SENTENCES, joinTranscripts, parseSentences, supportProblem, errorText, buildReport };
});
