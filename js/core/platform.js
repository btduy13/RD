// window.electronAPI on both shells. Electron's preload defines it; under Tauri the same calls go to Rust commands.
// Calls Tauri does not have yet answer like a failed Electron call ({ ok: false, error }), so callers take their
// existing error path.
(function () {
  if (window.electronAPI || !window.__TAURI__ || !window.__TAURI__.core) return;
  const { invoke } = window.__TAURI__.core;
  const missing = (name) => () => Promise.resolve({ ok: false, error: `Bản Tauri chưa hỗ trợ ${name}.` });
  const bootSessionId = `tauri-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  window.electronAPI = {
    getLocalVersion: () => window.__TAURI__.app.getVersion(),
    getBootSessionId: () => Promise.resolve(bootSessionId),
    openExternalUrl: missing("mở liên kết"),
    downloadAndInstallUpdate: missing("cập nhật"),
    onDownloadProgress: () => {},
    readExcelFile: missing("đọc file Excel mẫu"),
    saveBackupOnExit: missing("sao lưu"),
    openBackupFolder: missing("mở thư mục sao lưu"),
    saveExcelAndOpen: missing("lưu file Excel"),
    writeLog: missing("ghi log"),
    printWindow: missing("in"),
    getPrinters: () => Promise.resolve([]),
    printToPDF: missing("xuất PDF"),
    printHtmlToPDF: missing("xuất PDF"),
    printHtml: missing("in"),
    writeStateFile: (json) => invoke("write_state_file", { json }),
    readStateFile: () => invoke("read_state_file"),
    getDatabaseHealth: () => invoke("get_database_health"),
    // Sent as text: Tauri would re-format numbers in the stored records if it parsed the delta itself.
    writeStateDelta: (delta) => invoke("write_state_delta", { delta: JSON.stringify(delta) })
  };
})();
