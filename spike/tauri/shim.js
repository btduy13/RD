// S1 spike: window.electronAPI on Tauri. Reads go to Rust; writes and OS actions are stubs (the DB is a copy).
(function () {
  if (window.location.pathname.endsWith("print.html")) return;
  const inv = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  const ok = (extra) => Promise.resolve(Object.assign({ ok: true }, extra || {}));
  const bootId = "tauri-" + Date.now().toString(36);

  function printDocument(html, paper) {
    const size = paper === "A4" ? "A4" : "A5";
    return '<!doctype html><html lang="vi"><head><meta charset="utf-8"><link rel="stylesheet" href="fonts/be-vietnam-pro.css">'
      + '<link rel="stylesheet" href="styles.css"><style>@page{size:' + size + ';margin:0}body{background:#fff;color:#000}</style>'
      + '</head><body class="light-theme">' + String(html || "") + "</body></html>";
  }

  window.__rdSpikePrintDocument = printDocument;
  window.electronAPI = {
    getLocalVersion: () => Promise.resolve("3.8.4-tauri-spike"),
    getBootSessionId: () => Promise.resolve(bootId),
    openExternalUrl: () => ok(),
    downloadAndInstallUpdate: () => Promise.resolve({ ok: false, error: "spike" }),
    onDownloadProgress: () => {},
    readExcelFile: () => Promise.resolve({ ok: false, error: "spike" }),
    saveBackupOnExit: () => ok(),
    openBackupFolder: () => ok(),
    saveExcelAndOpen: () => ok(),
    writeLog: () => ok(),
    printWindow: () => ok(),
    getPrinters: () => Promise.resolve([]),
    printToPDF: () => ok(),
    printHtmlToPDF: (html, filename, scale, paper) => inv("print_pdf", { html: printDocument(html, paper), paper: paper || "A5", path: filename }),
    printHtml: (html, scale, paper, opts) => inv("print_html", { html: printDocument(html, paper), paper: paper || "A5", printer: (opts && opts.deviceName) || "" })
      .then((status) => ({ ok: status === "succeeded", status })),
    writeStateFile: () => ok(),
    readStateFile: () => inv("read_state_file"),
    getDatabaseHealth: () => inv("get_database_health"),
    writeStateDelta: () => ok(),
    confirm: (message) => window.confirm(message)
  };
})();
