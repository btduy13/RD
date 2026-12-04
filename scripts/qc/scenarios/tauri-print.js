'use strict';
// Xuất PDF một phiếu thu, một phiếu xuất kho (trả NCC) và một hóa đơn bán hàng ở khổ A4 và A5 qua
// window.electronAPI.printHtmlToPDF, đúng đường nút "Xuất PDF" của khung xem chứng từ, và đọc danh sách máy in.
// Chạy trên cả hai shell với --save-dir (thư mục NGOÀI repo: PDF có tên khách và số tiền), rồi so bằng
// scripts/qc/print-compare.py. Mỗi loại lấy phiếu có nhiều dòng hàng nhất để thử cả phân trang. Không ghi chứng từ.
//   node scripts/qc/tauri-harness.js --db <db> --out <dir> --save-dir <dir>/tauri --scenario scripts/qc/scenarios/tauri-print.js
//   electron scripts/qc/real-app-harness.js --db <db> --out <dir> --save-dir <dir>/electron --scenario scripts/qc/scenarios/tauri-print.js
const PICKS = [
  { name: 'receipt', type: 'receipt' },
  { name: 'stock-issue', type: 'purchase_return' },
  { name: 'sales', type: 'sales' }
];
const PAPERS = ['A4', 'A5'];

module.exports = async (qc) => {
  const printers = await qc.js('Promise.resolve(window.electronAPI.getPrinters())');
  const picks = await qc.js(`(() => {
    const lines = v => (Array.isArray(v.items) ? v.items.length : 0);
    return ${JSON.stringify(PICKS)}.map(p => {
      const v = state.vouchers.filter(x => x.type === p.type)
        .sort((a, b) => lines(b) - lines(a) || String(a.id).localeCompare(String(b.id)))[0];
      return v ? { ...p, id: v.id, lines: lines(v) } : p;
    });
  })()`);

  const docs = [];
  for (const pick of picks) {
    for (const paper of PAPERS) {
      if (!pick.id) {
        docs.push({ ...pick, paper, error: 'không có chứng từ loại này' });
        continue;
      }
      const file = `${pick.name}-${paper}.pdf`;
      const t0 = Date.now();
      const out = await qc.js(`(async () => {
        saveUserPrefs({ printPaperSize: ${JSON.stringify(paper)} });
        viewVoucher(${JSON.stringify(pick.id)});
        await new Promise(r => setTimeout(r, 300));
        const area = document.getElementById('voucher-print-area');
        const wrapped = wrapVoucherHtmlForPrint(area ? area.innerHTML.trim() : '');
        const res = await window.electronAPI.printHtmlToPDF(wrapped, ${JSON.stringify(file)}, getPrintFontScale(), getPrintPaperSize());
        return { res, paperUsed: getPrintPaperSize(), fontScale: getPrintFontScale(), htmlLength: wrapped.length };
      })()`);
      docs.push({ name: pick.name, type: pick.type, lines: pick.lines, paper, file, ms: Date.now() - t0, ...out });
    }
  }
  const empty = await qc.js(`Promise.resolve(window.electronAPI.printHtmlToPDF('  ', 'x.pdf', 1, 'A4'))`);
  const emptyPrint = await qc.js(`Promise.resolve(window.electronAPI.printHtml('', 1, 'A4', null))`);
  const badOptions = await qc.js(`Promise.resolve(window.electronAPI.printHtml('<p>x</p>', 1, 'A4', { directPrint: 'yes' }))`);
  const missingPrinter = await qc.js(`Promise.resolve(window.electronAPI.printHtml('<p>x</p>', 1, 'A4', { directPrint: true, deviceName: 'RD-QC-NoSuchPrinter' }))`);
  return {
    printerNames: Array.isArray(printers && printers.printers) ? printers.printers.map(p => p.name) : printers,
    printers,
    docs,
    answers: { empty, emptyPrint, badOptions, missingPrinter }
  };
};
