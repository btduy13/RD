"use strict";

const fs = require("fs");
const path = require("path");

const LOCKED_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const MAX_COPIES = 50;

// Ký tự cấm trong tên file Windows được thay bằng "_". Dấu / và \ cũng vậy: số phiếu "BH/12" không được
// bị cắt còn "12.xlsx", và tên file không bao giờ đi ra ngoài thư mục đích.
function safeExcelFileName(filename) {
  return String(filename || "export.xlsx").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
}

// Lưu file vào dir. File cùng tên đang mở trong Excel thì bị khóa ghi: lưu thành "tên (2).xlsx", "tên (3).xlsx"...
// thay vì thất bại và để người dùng nhìn file cũ.
function saveExcelFile(dir, filename, buffer, writeFileSync = fs.writeFileSync) {
  const safeName = safeExcelFileName(filename);
  const extension = path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - extension.length);
  for (let copy = 1; ; copy++) {
    const name = copy === 1 ? safeName : `${stem} (${copy})${extension}`;
    const filePath = path.join(dir, name);
    try {
      writeFileSync(filePath, buffer);
      return { filePath, fileName: name, renamed: copy > 1 };
    } catch (err) {
      if (!LOCKED_CODES.has(err && err.code) || copy >= MAX_COPIES) throw err;
    }
  }
}

module.exports = { safeExcelFileName, saveExcelFile };
