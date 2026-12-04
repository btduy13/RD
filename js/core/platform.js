// window.electronAPI on both shells. Electron's preload defines it; under Tauri the same calls go to Rust commands.
(function () {
  if (window.electronAPI || !window.__TAURI__ || !window.__TAURI__.core) return;
  const { invoke } = window.__TAURI__.core;
  let pendingUpdate = null;
  let reportProgress = () => {};

  async function installPendingUpdate() {
    if (!pendingUpdate) return { ok: false, error: "Chưa tìm thấy bản cập nhật." };
    try {
      let total = 0;
      let received = 0;
      await pendingUpdate.download((event) => {
        if (event.event === "Started") total = event.data.contentLength || 0;
        if (event.event === "Progress" && total > 0) {
          received += event.data.chunkLength;
          reportProgress(Math.min(99, Math.round((received / total) * 100)));
        }
      });
      // install() runs the installer and exits the process with no window close event, so save first as close.rs does.
      await autoSaveBeforeClose();
      reportProgress(100);
      await pendingUpdate.install();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  window.electronAPI = {
    getLocalVersion: () => window.__TAURI__.app.getVersion(),
    getBootSessionId: () => invoke("get_boot_session_id"),
    openExternalUrl: (url) => invoke("open_external_url", { url }),
    // Only Tauri has checkForUpdate: the updater plugin reads latest.json and compares versions itself.
    checkForUpdate: async () => {
      pendingUpdate = await window.__TAURI__.updater.check();
      return pendingUpdate && window.RDUpdateOffer.offerFromTauriUpdate(pendingUpdate);
    },
    // Installs what the last check found. The plugin downloads only that URL and refuses a bad signature.
    downloadAndInstallUpdate: () => installPendingUpdate(),
    onDownloadProgress: (callback) => { reportProgress = callback; },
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
