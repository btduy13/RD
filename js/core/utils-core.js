// Hàm thuần dùng chung: đọc số, định dạng tiền/ngày, chuỗi tiếng Việt, tiền dòng chứng từ, tra đối tác của chứng từ
// trên đối tượng trạng thái truyền vào. Không đọc biến toàn cục `state`, không chạm DOM.
// Nạp trước js/utils.js; utils.js giữ phần DOM/Electron và các tên cũ (getPartnerForVoucher, getPartnerNameForVoucher)
// làm lớp bọc truyền `state` vào.

function safeParseFloat(val) {
  if (val === undefined || val === null || val === "") return 0;
  if (typeof val === "number") return val;
  const str = String(val).trim();
  if (str === "") return 0;
  
  let cleaned = str;
  const hasComma = str.includes(",");
  const hasDot = str.includes(".");
  
  if (hasComma && hasDot) {
    if (str.indexOf(",") > str.indexOf(".")) {
      // Định dạng Việt Nam: 1.234,56 -> xóa chấm, thay phẩy bằng chấm
      cleaned = str.replace(/\./g, "").replace(",", ".");
    } else {
      // Định dạng Quốc tế: 1,234.56 -> xóa phẩy
      cleaned = str.replace(/,/g, "");
    }
  } else if (hasComma) {
    const commaCount = (str.match(/,/g) || []).length;
    if (commaCount > 1) {
      cleaned = str.replace(/,/g, "");
    } else {
      // C8 Fix: Check if digits after comma are exactly 3 → thousands separator (Vietnamese: "1,000" = 1000)
      const commaIdx = str.indexOf(",");
      const afterComma = str.substring(commaIdx + 1).replace(/[^\d]/g, "");
      if (afterComma.length === 3) {
        cleaned = str.replace(/,/g, ""); // Thousands separator
      } else {
        cleaned = str.replace(",", "."); // Decimal separator
      }
    }
  } else if (hasDot) {
    const dotCount = (str.match(/\./g) || []).length;
    if (dotCount > 1) {
      cleaned = str.replace(/\./g, "");
    }
  }
  
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

// Chèn văn bản (tên, diễn giải… từ Excel/máy khác) vào HTML an toàn.
function escapeHtmlText(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// localeCompare(..., { numeric }) dựng collator mới mỗi lần so sánh; dùng chung một cái khi sắp xếp ~20k chứng từ.
const naturalCollator = new Intl.Collator("vi", { numeric: true, sensitivity: "base" });
function naturalCompare(a, b) {
  return naturalCollator.compare(String(a ?? ""), String(b ?? ""));
}

// Mã đối tác chuẩn: bỏ khoảng trắng hai đầu, CHỮ HOA (kể cả chữ có dấu: "Mùi" → "MÙI").
function normalizePartnerCode(id) {
  return String(id == null ? "" : id).trim().toUpperCase();
}

// Trích xuất ID nằm trong dấu ngoặc kép ở cuối chuỗi, hỗ trợ cả ngoặc lồng nhau (ví dụ: "(37NGUYENBINH(CH))")
function extractIdFromParentheses(val) {
  if (!val) return "";
  const str = String(val).trim();
  if (!str.endsWith(")")) return "";
  
  let depth = 0;
  let lastOpenParenIdx = -1;
  for (let i = str.length - 1; i >= 0; i--) {
    if (str[i] === ')') {
      depth++;
    } else if (str[i] === '(') {
      depth--;
      if (depth === 0) {
        lastOpenParenIdx = i;
        break;
      }
    }
  }
  
  if (lastOpenParenIdx !== -1) {
    return str.substring(lastOpenParenIdx + 1, str.length - 1).trim();
  }
  return "";
}

// Lấy ngày hiện tại ở định dạng YYYY-MM-DD theo giờ địa phương.
// Dùng getFullYear/getMonth/getDate — không qua toISOString() (UTC) để tránh lệch 1 ngày (VN UTC+7).
function getLocalDateString(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Chuẩn hiển thị ngày duy nhất trên toàn ứng dụng: DD/MM/YYYY.
// Giá trị lưu trữ và input[type=date] vẫn dùng ISO YYYY-MM-DD để lọc/sắp xếp chính xác.
function formatDateDisplay(value) {
  if (value === undefined || value === null || value === "") return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${String(value.getDate()).padStart(2, "0")}/${String(value.getMonth() + 1).padStart(2, "0")}/${value.getFullYear()}`;
  }

  const raw = String(value).trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;

  const displayMatch = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (displayMatch) {
    return `${displayMatch[1].padStart(2, "0")}/${displayMatch[2].padStart(2, "0")}/${displayMatch[3]}`;
  }
  // Dữ liệu từ Excel / máy khác: chuỗi có < hoặc > không bao giờ là ngày, không trả về để khỏi lọt vào innerHTML.
  return /[<>]/.test(raw) ? "" : raw;
}

function getVoucherLineGrossAmount(item) {
  const qty = Number(item && item.qty) || 0;
  const price = Number(item && item.price) || 0;
  return Math.round(qty * price);
}

function getVoucherLineDiscountPercent(item) {
  const gross = getVoucherLineGrossAmount(item);
  const rawDiscount = Number(item && item.discount) || 0;
  if (rawDiscount <= 0) return 0;
  return rawDiscount > 100 && gross > 0 ? (rawDiscount / gross) * 100 : rawDiscount;
}

function getVoucherLineDiscountAmount(item) {
  return getVoucherLineGrossAmount(item) * (getVoucherLineDiscountPercent(item) / 100);
}

function getVoucherLineNetAmount(item) {
  // item.amount là thành tiền đã ghi sổ (sau CK); tính lại từ % có thể lệch 1đ do làm tròn.
  if (item && item.amount !== undefined && item.amount !== null && item.amount !== "" && Number.isFinite(Number(item.amount))) return Number(item.amount);
  return Math.round(getVoucherLineGrossAmount(item) - getVoucherLineDiscountAmount(item));
}

// Hàm escape thuộc tính HTML và JavaScript để tránh lỗi vỡ chuỗi khi ID hoặc Tên chứa dấu nháy kép / nháy đơn / dấu gạch chéo ngược
function escapeHtmlAttr(str) {
  if (str === undefined || str === null) return "";
  // 1. Escape cho JS (gạch chéo ngược \ và nháy đơn ')
  const jsEscaped = str.toString()
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'");
  // 2. Escape cho HTML Attribute (các ký tự đặc biệt khác bao gồm dấu ngoặc nhọn, nháy kép, và &)
  return jsEscaped.replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Bảng tra đối tác theo mã (cả dạng chữ hoa) và theo tên chữ thường; mỗi khóa giữ đối tác đầu tiên.
function buildPartnerLookup(partners) {
  const byId = {};
  const byName = {};
  // Tra đối tác theo đúng giá trị id (===), cho các chỗ cần `partners.find(x => x.id === someId)`.
  // Giữ bản ĐẦU TIÊN của mỗi id, đúng như find.
  const byExactId = new Map();
  if (Array.isArray(partners)) {
    partners.forEach(x => {
      if (x && !byExactId.has(x.id)) byExactId.set(x.id, x);
      const idKey = x.id !== undefined && x.id !== null ? String(x.id).trim() : "";
      const nameKey = x.name !== undefined && x.name !== null ? String(x.name).trim().toLowerCase() : "";
      if (idKey && !byId[idKey]) {
        byId[idKey] = x;
      }
      // Mã đối tác là chữ hoa: chứng từ cũ còn ghi mã chữ thường vẫn tìm được đối tác
      const upperKey = idKey.toUpperCase();
      if (upperKey && !byId[upperKey]) {
        byId[upperKey] = x;
      }
      if (nameKey && !byName[nameKey]) {
        byName[nameKey] = x;
      }
    });
  }
  return { byId, byName, byExactId };
}

// Tìm đối tác an toàn từ chứng từ để lấy thông tin liên hệ sđt, địa chỉ.
// `lookup` là buildPartnerLookup(st.partners) dựng sẵn; thiếu thì dựng ngay từ st.partners.
function findPartnerForVoucher(st, v, options = {}, lookup) {
  if (!v) return null;
  const { byId: partnerCacheById, byName: partnerCacheByName } = lookup || buildPartnerLookup(st.partners);

  const partnerIdStr = v.partnerId !== undefined && v.partnerId !== null ? String(v.partnerId).trim() : "";
  const partnerNameStr = v.partnerName !== undefined && v.partnerName !== null ? String(v.partnerName).trim() : "";

  let p = null;

  // 1. Tìm theo ID trước
  if (partnerIdStr) {
    p = partnerCacheById[partnerIdStr] || partnerCacheById[partnerIdStr.toUpperCase()];
    if (!p) {
      const extractedId = extractIdFromParentheses(partnerIdStr);
      if (extractedId) {
        p = partnerCacheById[extractedId];
      }
    }
  }

  // 2. Tìm theo tên nếu tìm theo ID thất bại hoặc nếu partnerId chính là tên đối tác
  if (!p && partnerNameStr) {
    const nameLower = partnerNameStr.toLowerCase();
    p = partnerCacheByName[nameLower];
    if (!p) {
      const extractedId = extractIdFromParentheses(partnerNameStr);
      if (extractedId) {
        p = partnerCacheById[extractedId];
      }
    }
  }

  if (!p && partnerIdStr) {
    const idLower = partnerIdStr.toLowerCase();
    p = partnerCacheByName[idLower] || partnerCacheById[idLower];
  }

  if (options.strict) {
    return p || null;
  }

    // 3. Fallback nâng cao: Tìm kiếm theo các cụm từ nằm trong ngoặc (...)
  if (!p) {
    const searchStrings = [partnerIdStr, partnerNameStr];
    for (const str of searchStrings) {
      if (!str) continue;
      const matches = str.match(/\(([^)]+)\)/g);
      if (matches) {
        for (const match of matches) {
          const inner = match.substring(1, match.length - 1).trim();
          if (!inner) continue;
          
          // Thử tìm theo ID khớp hoàn toàn
          const innerLower = inner.toLowerCase();
          p = partnerCacheById[innerLower] || (st.partners || []).find(item => String(item.id).toLowerCase() === innerLower);
          if (p) break;
          
          // Thử tìm theo ID/Tên chứa cụm từ này (chỉ áp dụng nếu cụm từ >= 4 ký tự để tránh khớp nhầm các từ khóa chung chung)
          if (innerLower.length >= 4) {
            p = (st.partners || []).find(item => 
              (item.name && item.name.toLowerCase().includes(innerLower)) || 
              (item.id && String(item.id).toLowerCase().includes(innerLower))
            );
            if (p) break;
          }
        }
      }
      if (p) break;
    }
  }

  return p;
}

// Lấy tên đối tác mới nhất một cách động dựa trên partnerId để liên kết CSDL
function partnerNameForVoucher(st, v, lookup) {
  const table = lookup || (v ? buildPartnerLookup(st.partners) : null);
  const p = findPartnerForVoucher(st, v, {}, table);
  if (p) {
    if (p.type === 'project' && p.parentId) {
      const parent = table.byExactId.get(p.parentId);
      if (parent) return `${p.name} (${parent.name})`;
    }
    return p.name;
  }
  return (v && v.partnerName) ? v.partnerName : "Khách hàng vãng lai";
}
// Loại bỏ dấu tiếng Việt và chuẩn hóa ký tự để tìm kiếm không dấu
function removeAccents(str) {
  if (!str) return "";
  return str.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

// matchStr: Tìm kiếm chuỗi con, không phân biệt hoa thường và dấu tiếng Việt
// Dùng cho các inline filter thay thế .toLowerCase().includes()
// Ví dụ: matchStr("An Trưng", "an tr") → true
function matchStr(text, query) {
  if (!query) return true;
  if (!text) return false;
  return removeAccents(text.toLowerCase()).includes(removeAccents(query.toLowerCase().trim()));
}

// Helper thống nhất khởi tạo remainingDebt cho chứng từ (BUG #5 Fix)
function ensureRemainingDebt(v) {
  if (v.remainingDebt === undefined) {
    const totalAmt = v.totalAmount || v.amount || 0;
    v.remainingDebt = (v.paymentMethod === "131" || v.paymentMethod === "331") ? totalAmt : 0;
  }
}

// Bộ lọc nâng cao (Advanced Filter) cho ô tìm kiếm
// Hỗ trợ: Không dấu, tìm kiếm AND đa từ khóa, tìm kiếm phủ định, tìm kiếm OR và lọc khoảng số
function matchAdvancedQuery(targetText, queryText, numericValue = null) {
  if (!queryText) return true;
  if (!targetText) targetText = "";

  const isMultiField = targetText.includes('\t');
  const fields = isMultiField ? targetText.split('\t') : [targetText];
  const cleanTarget = removeAccents(targetText.toLowerCase());
  const cleanQuery = removeAccents(queryText.toLowerCase().trim());

  // 1. Lọc khoảng số (Ví dụ: >100k, <5M, 100k-500k)
  if (numericValue !== null && typeof numericValue === "number") {
    // Kiểu so sánh: >100k, <5M, =500
    const numberMatch = cleanQuery.match(/^([><=]=?)\s*([0-9.]+)([kmM]?)$/);
    if (numberMatch) {
      const op = numberMatch[1];
      let val = parseFloat(numberMatch[2]);
      const unit = numberMatch[3].toLowerCase();
      if (unit === 'k') val *= 1000;
      else if (unit === 'm') val *= 1000000;

      if (op === '>') return numericValue > val;
      if (op === '>=') return numericValue >= val;
      if (op === '<') return numericValue < val;
      if (op === '<=') return numericValue <= val;
      if (op === '=' || op === '==') return numericValue === val;
    }

    // Kiểu khoảng: 100k-500k
    const rangeMatch = cleanQuery.match(/^([0-9.]+)([kmM]?)-([0-9.]+)([kmM]?)$/);
    if (rangeMatch) {
      let minVal = parseFloat(rangeMatch[1]);
      const minUnit = rangeMatch[2].toLowerCase();
      if (minUnit === 'k') minVal *= 1000;
      else if (minUnit === 'm') minVal *= 1000000;

      let maxVal = parseFloat(rangeMatch[3]);
      const maxUnit = rangeMatch[4].toLowerCase();
      if (maxUnit === 'k') maxVal *= 1000;
      else if (maxUnit === 'm') maxVal *= 1000000;

      return numericValue >= minVal && numericValue <= maxVal;
    }
  }

  // 2. Tìm kiếm OR (Sử dụng dấu phẩy hoặc dấu gạch đứng '|')
  if (cleanQuery.includes("|") || cleanQuery.includes(",")) {
    const parts = cleanQuery.split(/[|,]/).map(p => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      // Mỗi phần OR được xử lý riêng qua matchAdvancedQuery để giữ đúng logic exact word matching
      return parts.some(part => matchAdvancedQuery(targetText, part, numericValue));
    }
  }

  // 3. Tìm kiếm phủ định (Không chứa từ khóa bằng dấu '-') & Tìm kiếm AND đa từ khóa
  const tokens = cleanQuery.split(/\s+/).filter(Boolean);
  const posTokens = tokens.filter(t => !(t.startsWith("-") && t.length > 1));
  const negTokens = tokens.filter(t => t.startsWith("-") && t.length > 1).map(t => t.substring(1));
  const cleanFields = fields.map(f => removeAccents(f.toLowerCase()));

  // Kiểm tra từ khóa phủ định
  for (const neg of negTokens) {
    if (cleanFields.some(f => f.includes(neg))) return false;
  }

  if (posTokens.length === 0) return true;

  // Tìm kiếm đơn trường (single field) -> dùng substring matching của cả cụm từ theo thứ tự
  if (!isMultiField) {
    if (posTokens.length > 0) {
      const phraseQuery = posTokens.join(' ');
      return cleanTarget.includes(phraseQuery);
    }
    return true;
  }

  // Tìm kiếm đa trường (multi-field):
  // Với multi-word query: tìm toàn bộ cụm từ (theo thứ tự) dưới dạng substring
  // Ví dụ: "an tr" khớp "an trung", "Công ty An Trung", v.v.
  // Với single-word query: tìm substring trong tất cả các trường
  const nameField = cleanFields.length > 1 ? cleanFields[1] : cleanFields[0];

  if (posTokens.length > 1) {
    // Ghép toàn bộ tokens lại thành một chuỗi tìm kiếm duy nhất
    // rồi kiểm tra substring trong tên (không phân biệt dấu, không phân biệt hoa thường)
    const phraseQuery = posTokens.join(' ');
    // Tìm trong name field (bỏ dấu)
    if (nameField.includes(phraseQuery)) return true;
    // Fallback: tìm trong toàn bộ target (mã + tên)
    return cleanTarget.includes(phraseQuery);
  }

  // Single-word: kiểm tra substring trong tất cả trường
  const singleToken = posTokens[0];
  return cleanFields.some(fieldVal => fieldVal.includes(singleToken));
}

// H11 Fix: Cache Intl.NumberFormat instance for performance
const _vndFormatter = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });
function formatVND(value) {
  if (value === undefined || value === null || isNaN(value)) value = 0;
  return _vndFormatter.format(value);
}

// Formatter số tiền không có ký hiệu tiền tệ (dùng cho in ấn)
const _vndNumberOnly = new Intl.NumberFormat("vi-VN", { style: "decimal", maximumFractionDigits: 0 });
function formatVNDNoSymbol(value) {
  if (value === undefined || value === null || isNaN(value)) value = 0;
  return _vndNumberOnly.format(value);
}

// Thuật toán chuyển đổi Số thành Chữ tiếng Việt cực chuẩn và chuyên nghiệp
function numberToVietnameseWords(number) {
  // H7 Fix: Handle negative numbers
  const isNegative = number < 0;
  number = Math.abs(Math.round(number)); // Làm tròn số tiền thành số nguyên trước khi đọc chữ
  if (number === 0) return "Không đồng.";

  const units = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ", "triệu tỷ"];
  const digits = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];

  function readGroupThree(n, showZeroHundreds) {
    let hundred = Math.floor(n / 100);
    let ten = Math.floor((n % 100) / 10);
    let unit = n % 10;
    let res = "";

    if (hundred > 0 || showZeroHundreds) {
      res += digits[hundred] + " trăm ";
    }

    if (ten > 0) {
      if (ten === 1) res += "mười ";
      else res += digits[ten] + " mươi ";
    } else if (hundred > 0 && unit > 0) {
      res += "linh ";
    }

    if (unit > 0) {
      if (unit === 1 && ten > 1) res += "mốt";
      else if (unit === 5 && ten > 0) res += "lăm";
      else res += digits[unit];
    }

    return res.trim();
  }

  let str = "";
  let groups = [];
  let temp = number;

  while (temp > 0) {
    groups.push(temp % 1000);
    temp = Math.floor(temp / 1000);
  }

  for (let i = groups.length - 1; i >= 0; i--) {
    let g = groups[i];
    if (g > 0) {
      // Chỉ hiện "không trăm" ở các nhóm sau nhóm cao nhất nếu nhóm đó có hàng chục/đơn vị
      let showZero = i < groups.length - 1;
      let gRead = readGroupThree(g, showZero);
      if (gRead !== "") {
        str += gRead + " " + units[i] + " ";
      }
    }
  }

  str = str.trim();
  // Viết hoa chữ cái đầu tiên và thêm đuôi "đồng chẵn."
  const result = str.charAt(0).toUpperCase() + str.slice(1) + " đồng chẵn.";
  return isNegative ? "Âm " + result.charAt(0).toLowerCase() + result.slice(1) : result;
}

if (typeof window !== "undefined") {
  window.escapeHtmlText = escapeHtmlText;
  window.naturalCompare = naturalCompare;
  window.normalizePartnerCode = normalizePartnerCode;
  window.getLocalDateString = getLocalDateString;
  window.formatDateDisplay = formatDateDisplay;
  window.getVoucherLineGrossAmount = getVoucherLineGrossAmount;
  window.getVoucherLineDiscountPercent = getVoucherLineDiscountPercent;
  window.getVoucherLineDiscountAmount = getVoucherLineDiscountAmount;
  window.getVoucherLineNetAmount = getVoucherLineNetAmount;
  window.matchStr = matchStr;
  window.ensureRemainingDebt = ensureRemainingDebt;
  window.escapeHtmlAttr = escapeHtmlAttr;
}

const UTILS_CORE_API = {
  safeParseFloat, escapeHtmlText, naturalCompare, normalizePartnerCode, extractIdFromParentheses, getLocalDateString,
  formatDateDisplay, getVoucherLineGrossAmount, getVoucherLineDiscountPercent, getVoucherLineDiscountAmount,
  getVoucherLineNetAmount, escapeHtmlAttr, buildPartnerLookup, findPartnerForVoucher, partnerNameForVoucher,
  removeAccents, matchStr, ensureRemainingDebt, matchAdvancedQuery, formatVND, formatVNDNoSymbol,
  numberToVietnameseWords
};
if (typeof module !== "undefined" && module.exports) module.exports = UTILS_CORE_API;
