//! The page around the Dioxus root: the app chrome (sidebar, header, horizon band) as static HTML, and the
//! repo's styles.css, dashboard.css and fonts/ served unchanged through the `rd` protocol (http://rd.repo/...).
//! Only `section#view-cash` is rendered by Dioxus.
//! The CSP blocks every origin except the page, the `rd` protocol and ws://127.0.0.1: Dioxus 0.7 desktop streams
//! DOM edits to the page over a loopback WebSocket (dioxus-desktop src/edits.rs).

use serde_json::Value;
use std::borrow::Cow;
use std::path::{Path, PathBuf};

pub fn repo_root() -> PathBuf {
    std::env::var("RD_REPO").map(PathBuf::from).unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(".."))
}

fn between<'a>(s: &'a str, start: &str, end: &str) -> &'a str {
    let a = s.find(start).unwrap_or_else(|| panic!("index.html has no {start}"));
    let b = a + s[a..].find(end).unwrap_or_else(|| panic!("index.html has no {end} after {start}")) + end.len();
    &s[a..b]
}

struct Chrome {
    body_class: String,
    sidebar: String,
    header: String,
    horizon: String,
}

/// Chrome cut from index.html, or the JS app's rendered chrome (RD_SPIKE_SHELL, written by qc/js-scenario.js)
/// so screenshots differ only inside the cash view.
fn chrome() -> Chrome {
    if let Ok(path) = std::env::var("RD_SPIKE_SHELL") {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("RD_SPIKE_SHELL readable")).expect("shell json");
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        return Chrome {
            body_class: s("bodyClass"),
            sidebar: s("sidebar").replace(r#"src="logo.jpg""#, r#"src="http://rd.repo/logo.jpg""#),
            header: s("header"),
            horizon: s("horizon"),
        };
    }
    let html = std::fs::read_to_string(repo_root().join("index.html")).expect("index.html readable");
    let sidebar = between(&html, r#"<aside id="main-sidebar""#, "</aside>")
        .replace(r#"src="logo.jpg""#, r#"src="http://rd.repo/logo.jpg""#)
        .replace(r#"<li class="menu-item active" data-tab="dashboard">"#, r#"<li class="menu-item" data-tab="dashboard">"#)
        .replace(r#"<li class="menu-item" data-tab="cash">"#, r#"<li class="menu-item active" data-tab="cash">"#);
    let header = between(&html, r#"<header class="header""#, "</header>")
        .replace(">Tổng quan</h1>", ">Quỹ tiền</h1>")
        .replace(r#"<span class="breadcrumb-item active">Tổng quan</span>"#, r#"<span class="breadcrumb-item active">Quỹ tiền</span>"#);
    let horizon = between(&html, r#"<div id="horizon-band""#, "</div>").to_string();
    let light = std::env::var("RD_SPIKE_THEME").is_ok_and(|t| t == "light");
    Chrome { body_class: if light { "light-theme".into() } else { String::new() }, sidebar, header, horizon }
}

// Records when the first cash rows reach the screen, for the startup number in RESULTS.md.
const FIRST_ROWS_PROBE: &str = r#"<script>
(function () {
  var mo = new MutationObserver(function () {
    if (!document.querySelector('#cash-table-body tr')) return;
    mo.disconnect();
    requestAnimationFrame(function () { setTimeout(function () { window.__firstRowsAt = performance.timeOrigin + performance.now(); }, 0); });
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
})();
</script>"#;

pub fn index_html() -> String {
    let c = chrome();
    let zoom = std::env::var("RD_SPIKE_ZOOM").ok().and_then(|z| z.parse::<f64>().ok()).filter(|z| *z != 1.0);
    // Same three properties applyFontSizeScale (js/ui-interactions.js) sets on body.
    let body_style = zoom.map(|z| format!(r#" style="zoom: {z}; height: {}vh; width: {}vw;""#, 100.0 / z, 100.0 / z)).unwrap_or_default();
    format!(
        r#"<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' http://rd.repo; font-src http://rd.repo data:; img-src 'self' data: http://rd.repo; connect-src 'self' ws://127.0.0.1:*">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark light">
  <title>RD - Quỹ tiền (Dioxus spike)</title>
  <link rel="stylesheet" href="http://rd.repo/fonts/be-vietnam-pro.css">
  <link rel="stylesheet" href="http://rd.repo/styles.css">
  <link rel="stylesheet" href="http://rd.repo/dashboard.css">
  {FIRST_ROWS_PROBE}
</head>
<body class="{body_class}"{body_style}>
  <div class="app-bg-decoration" aria-hidden="true"></div>
  <div class="app-container">
    {sidebar}
    <main class="main-wrapper">
      {header}
      {horizon}
      <div id="main-content" class="content-body" tabindex="-1">
        <section id="view-cash" class="tab-view active-tab"></section>
      </div>
    </main>
  </div>
</body>
</html>"#,
        body_class = c.body_class,
        sidebar = c.sidebar,
        header = c.header,
        horizon = c.horizon,
    )
}

/// Serves styles.css, dashboard.css and fonts/* from the repo, nothing else.
pub fn serve(path: &str) -> dioxus::desktop::wry::http::Response<Cow<'static, [u8]>> {
    use dioxus::desktop::wry::http::Response;
    let rel = path.trim_start_matches('/');
    let allowed = matches!(rel, "styles.css" | "dashboard.css" | "logo.jpg")
        || (rel.starts_with("fonts/") && !rel.contains("..") && (rel.ends_with(".woff2") || rel.ends_with(".css")));
    let body = allowed.then(|| std::fs::read(repo_root().join(rel)).ok()).flatten();
    match body {
        Some(bytes) => {
            let mime = match rel.rsplit('.').next() {
                Some("css") => "text/css; charset=utf-8",
                Some("jpg") => "image/jpeg",
                _ => "font/woff2",
            };
            Response::builder().header("Content-Type", mime).header("Access-Control-Allow-Origin", "*").body(Cow::Owned(bytes)).unwrap()
        }
        None => Response::builder().status(404).body(Cow::Borrowed(&b"not found"[..])).unwrap(),
    }
}
