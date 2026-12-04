//! Hand port of `js/core/voucher-print-document.js`, the page Electron's main.js prints and saves as PDF.
//! Electron reads styles.css from the app folder; the Tauri app passes the copy it embeds.

use super::settings::{get_voucher_paper_max_width, normalize_print_font_scale};
use serde_json::Value;

const VOUCHER_CSS_START: &str = "/* Thiết kế biểu mẫu kế toán in ấn */";
const VOUCHER_CSS_END: &str = "/* 8. FORMS & INPUTS */";

const FALLBACK_VOUCHER_CSS: &str = r#"
      .printable-voucher {
        font-family: "Times New Roman", Times, serif;
        font-size: 13px;
        color: #000;
      }
      table { width: 100%; border-collapse: collapse; }
      th, td { border: 1px solid #000; padding: 4px 6px; }
    "#;

fn voucher_table_scaled_font(px: &str) -> String {
    format!("calc(var(--voucher-template-table-font-size, {px}px) * var(--voucher-table-font-scale, 1))")
}

/// `readVoucherCssBlock`: the voucher section of styles.css, or "" when the markers are missing.
fn voucher_css_block(styles_css: &str) -> &str {
    match (styles_css.find(VOUCHER_CSS_START), styles_css.find(VOUCHER_CSS_END)) {
        (Some(start), Some(end)) if end > start => &styles_css[start..end],
        _ => "",
    }
}

/// `getVoucherPrintStyles`. `styles_css` is `None` when styles.css could not be read.
pub fn voucher_print_styles(styles_css: Option<&str>) -> String {
    let voucher_block = styles_css.map_or(FALLBACK_VOUCHER_CSS, voucher_css_block);
    let font13 = voucher_table_scaled_font("13");
    let font115 = voucher_table_scaled_font("11.5");
    format!(
        r#"
    html, body {{
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      height: auto !important;
      overflow: visible !important;
    }}
    .skip-link,
    .app-bg-decoration,
    .toast-container,
    .custom-context-menu {{
      display: none !important;
    }}
    {voucher_block}
    .printable-voucher {{
      box-shadow: none !important;
      margin: 0 auto !important;
      width: 100% !important;
      max-width: var(--voucher-paper-max-width, 100%) !important;
      border: none !important;
      background-color: #ffffff !important;
      box-sizing: border-box !important;
      overflow-x: hidden !important;
      zoom: 1 !important;
      transform: none !important;
      padding: 0 !important;
    }}
    .printable-voucher .voucher-rd-header {{
      padding: 6px 0 5px !important;
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }}
    .printable-voucher .voucher-rd-header-info {{
      font-size: var(--voucher-template-title-font-size, 18px) !important;
    }}
    .printable-voucher .voucher-rd-co-name {{
      font-size: calc(var(--voucher-template-title-font-size, 18px) * 0.7) !important;
      letter-spacing: 0 !important;
      white-space: nowrap !important;
    }}
    .printable-voucher .voucher-rd-co-unit {{
      font-size: calc(var(--voucher-template-title-font-size, 18px) * 0.6) !important;
    }}
    .printable-voucher .voucher-rd-co-addr,
    .printable-voucher .voucher-rd-co-tel {{
      font-size: calc(var(--voucher-template-title-font-size, 18px) * 0.6) !important;
    }}
    .printable-voucher .voucher-co-name {{
      font-size: var(--voucher-template-title-font-size, 18px) !important;
    }}
    .printable-voucher .voucher-co-addr {{
      font-size: calc(var(--voucher-template-title-font-size, 18px) * 0.85) !important;
    }}
    .printable-voucher .voucher-rd-header-qr img,
    .printable-voucher .voucher-rd-header-qr .voucher-rd-qr-box {{
      width: 80px !important;
      height: 80px !important;
    }}
    .printable-voucher .voucher-title,
    .printable-voucher .voucher-document-title {{
      font-size: calc(var(--voucher-template-content-font-size, 13px) * 1.35) !important;
      letter-spacing: 0.8px !important;
      line-height: 1.15 !important;
    }}
    .printable-voucher table {{
      width: 100% !important;
      font-size: {font13} !important;
    }}
    .printable-voucher table thead {{
      display: table-header-group !important;
    }}
    .printable-voucher table tfoot {{
      display: table-footer-group !important;
    }}
    .printable-voucher table th,
    .printable-voucher table td {{
      box-sizing: border-box !important;
      font-size: {font13} !important;
      padding: calc(3px * var(--voucher-table-font-scale, 1)) 4px !important;
      overflow-wrap: normal !important;
      word-wrap: normal !important;
    }}
    .printable-voucher table th {{
      white-space: nowrap !important;
    }}
    .printable-voucher table td.font-numeric,
    .printable-voucher table td.voucher-col-gc,
    .printable-voucher table th.voucher-col-gc {{
      white-space: nowrap !important;
      overflow-wrap: normal !important;
      word-wrap: normal !important;
    }}
    .printable-voucher table td.voucher-col-desc {{
      white-space: normal !important;
      overflow-wrap: break-word !important;
      word-wrap: break-word !important;
    }}
    .printable-voucher table tr,
    .printable-voucher .voucher-signatures,
    .printable-voucher .sig-block {{
      page-break-inside: avoid !important;
      break-inside: avoid !important;
    }}
    .printable-voucher.debt-notice-voucher {{
      max-width: none !important;
      padding: var(--voucher-template-margin-top, 10mm) var(--voucher-template-margin-right, 5mm) var(--voucher-template-margin-bottom, 10mm) var(--voucher-template-margin-left, 5mm) !important;
      margin: 0 !important;
    }}
    .printable-voucher.debt-notice-voucher .debt-notice-table {{
      width: 100% !important;
      table-layout: fixed;
    }}
    .printable-voucher.debt-notice-voucher .debt-notice-info-grid {{
      display: grid !important;
      grid-template-columns: 1.2fr 1fr;
      gap: 3px 12px;
    }}
    .printable-voucher.debt-notice-voucher .debt-notice-table th,
    .printable-voucher.debt-notice-voucher .debt-notice-table td {{
      padding: calc(3px * var(--voucher-table-font-scale, 1)) calc(5px * var(--voucher-table-font-scale, 1)) !important;
      font-size: {font115} !important;
      overflow-wrap: normal !important;
      word-wrap: normal !important;
    }}
    .printable-voucher.debt-notice-voucher .debt-notice-table td.font-numeric {{
      white-space: nowrap !important;
    }}
  "#
    )
}

/// The JS regex `--voucher-template-margin-<name>\s*:\s*([\d.]+)\s*mm` with `/i` (ASCII case folding):
/// the first match's number.
fn find_margin(html: &str, name: &str) -> Option<String> {
    let needle = format!("--voucher-template-margin-{name}");
    let lower = html.to_ascii_lowercase();
    let skip_space = |s: &str| s.trim_start_matches(is_js_space).len();
    let mut from = 0;
    while let Some(found) = lower[from..].find(&needle) {
        let start = from + found;
        from = start + 1;
        let rest = &lower[start + needle.len()..];
        let rest = &rest[rest.len() - skip_space(rest)..];
        let Some(rest) = rest.strip_prefix(':') else { continue };
        let rest = &rest[rest.len() - skip_space(rest)..];
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.').len();
        if digits == 0 {
            continue;
        }
        let after = &rest[digits..];
        if after[after.len() - skip_space(after)..].starts_with("mm") {
            // `lower` only folds ASCII, so offsets and the digits are the same as in `html`.
            return Some(rest[..digits].to_string());
        }
    }
    None
}

/// JS `\s`: WhiteSpace and LineTerminator.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// `extractVoucherPageMargins`: the margins the voucher template set inline, defaults 10mm 5mm 10mm 5mm.
pub fn extract_voucher_page_margins(voucher_html: &str) -> String {
    [("top", "10"), ("right", "5"), ("bottom", "10"), ("left", "5")]
        .map(|(name, fallback)| format!("{}mm", find_margin(voucher_html, name).unwrap_or_else(|| fallback.into())))
        .join(" ")
}

/// `buildVoucherPrintDocument`. `base_href` stands in for the app folder's file URL: relative image paths in the
/// voucher (logo.jpg) resolve against it.
pub fn build_voucher_print_document(
    voucher_html: &str,
    print_font_scale: &Value,
    print_paper_size: &Value,
    styles_css: Option<&str>,
    base_href: &str,
) -> String {
    let paper = if print_paper_size.as_str() == Some("A4") { "A4" } else { "A5" };
    let font_scale = super::settings::js_number(normalize_print_font_scale(print_font_scale));
    let paper_max_w = super::settings::js_number(get_voucher_paper_max_width(paper));
    let margins = extract_voucher_page_margins(voucher_html);
    let page_override = format!("@page {{ size: {paper} portrait; margin: {margins}; }}");
    let layout_vars = format!(
        r#"
    .printable-voucher {{
      --voucher-font-scale: 1;
      --voucher-table-font-scale: {font_scale};
      --voucher-paper-max-width: {paper_max_w}px;
      max-width: {paper_max_w}px !important;
      padding: 0 !important;
    }}
  "#
    );
    let styles = voucher_print_styles(styles_css);
    format!(
        r#"<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file: https://img.vietqr.io; style-src 'unsafe-inline'; font-src data: file:; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'">
  <base href="{base_href}">
  <style>{styles}{page_override}{layout_vars}</style>
</head>
<body>{voucher_html}</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn margins_come_from_the_inline_template_variables() {
        assert_eq!(extract_voucher_page_margins(""), "10mm 5mm 10mm 5mm");
        let html = r#"<div style="--voucher-template-margin-top: 12.5mm; --VOUCHER-TEMPLATE-MARGIN-LEFT:3 MM">"#;
        assert_eq!(extract_voucher_page_margins(html), "12.5mm 5mm 10mm 3mm");
        let second = "--voucher-template-margin-top: x; --voucher-template-margin-top: 8mm";
        assert_eq!(extract_voucher_page_margins(second), "8mm 5mm 10mm 5mm", "a failed match moves on");
        assert_eq!(extract_voucher_page_margins("--voucher-template-margin-top: 8px"), "10mm 5mm 10mm 5mm");
    }

    #[test]
    fn styles_use_the_voucher_block_or_the_fallback() {
        let css = format!("a{{}}{VOUCHER_CSS_START}.v{{color:red}}{VOUCHER_CSS_END}b{{}}");
        let styles = voucher_print_styles(Some(&css));
        assert!(styles.contains(".v{color:red}") && !styles.contains("a{}"));
        assert!(!voucher_print_styles(Some("no markers")).contains("font-family: \"Times New Roman\", Times, serif;"));
        assert!(voucher_print_styles(None).contains("font-family: \"Times New Roman\", Times, serif;"));
    }

    #[test]
    fn document_sets_paper_scale_and_base() {
        let doc = build_voucher_print_document("<p>x</p>", &json!("1.2"), &json!("A4"), None, "file:///C:/app/");
        assert!(doc.contains("@page { size: A4 portrait; margin: 10mm 5mm 10mm 5mm; }"));
        assert!(doc.contains("--voucher-table-font-scale: 1.2;"));
        assert!(doc.contains("max-width: 800px !important;"));
        assert!(doc.contains(r#"<base href="file:///C:/app/">"#));
        assert!(doc.ends_with("<body><p>x</p></body>\n</html>"));
        let a5 = build_voucher_print_document("", &Value::Null, &json!("a4"), None, "");
        assert!(
            a5.contains("size: A5 portrait") && a5.contains("--voucher-table-font-scale: 1;") && a5.contains("564px")
        );
    }
}
