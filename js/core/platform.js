// window.electronAPI on both shells. Electron's preload defines it; under Tauri the same calls go to Rust commands.
// Calls Tauri does not have yet answer like a failed Electron call ({ ok: false, error }), so callers take their
// existing error path.
(function () {
  if (window.electronAPI || !window.__TAURI__ || !window.__TAURI__.core) return;
  const { invoke } = window.__TAURI__.core;
  const missing = (name) => () => Promise.resolve({ ok: false, error: `Bản Tauri chưa hỗ trợ ${name}.` });

  window.electronAPI = {
    getLocalVersion: () => window.__TAURI__.app.getVersion(),
    getBootSessionId: () => invoke("get_boot_session_id"),
    openExternalUrl: (url) => invoke("open_external_url", { url }),
    downloadAndInstallUpdate: missing("cập nhật"),
    onDownloadProgress: () => {},
    readExcelFile: (filename) => invoke("read_excel_file", { filename }),
    saveBackupOnExit: (jsonData) => invoke("save_backup_on_exit", { jsonData }),
    openBackupFolder: () => invoke("open_backup_folder"),
    saveExcelAndOpen: (filename, base64Data) => invoke("save_excel_and_open", { filename, base64Data }),
    writeLog: (content) => invoke("write_log", { content }),
    printWindow: () => invoke("print_window"),
    getPrinters: () => invoke("get_printers"),
    printToPDF: (filename) => invoke("print_to_pdf", { filename }),
    printHtmlToPDF: (voucherHtml, filename, printFontScale, printPaperSize) =>
      invoke("print_html_to_pdf", { voucherHtml, filename, printFontScale, printPaperSize }),
    printHtml: (voucherHtml, printFontScale, printPaperSize, printerOptions) =>
      invoke("print_html", { voucherHtml, printFontScale, printPaperSize, printerOptions }),
    writeStateFile: (json) => invoke("write_state_file", { json }),
    readStateFile: () => invoke("read_state_file"),
    getDatabaseHealth: () => invoke("get_database_health"),
    // Sent as text: Tauri would re-format numbers in the stored records if it parsed the delta itself.
    writeStateDelta: (delta) => invoke("write_state_delta", { delta: JSON.stringify(delta) })
  };
})();
