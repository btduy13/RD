//! Hand port of `js/core/print-settings.js`. rust-anything cannot bridge it ("exports no functions": the file is
//! a browser IIFE that assigns `module.exports` inside the closure), so the tests below cover every branch.
//! Arguments the JS compares with `===` take `&str`; arguments it passes through `Number()` take `&Value`.

use super::printer_job::to_number;
use serde::Serialize;
use serde_json::Value;

pub const PRINT_FONT_SCALE_OPTIONS: [f64; 16] =
    [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.5];
pub const PRINT_PAPER_SIZES: [&str; 2] = ["A4", "A5"];
pub const A5_WIDTH_RATIO: f64 = 148.0 / 210.0;
pub const PRINT_TEMPLATE_FONT_FAMILIES: [&str; 4] = ["Times New Roman", "Arial", "Tahoma", "Verdana"];
const TEXT_ALIGNS: [&str; 3] = ["left", "center", "right"];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSettings {
    pub font_family: String,
    pub content_font_size: f64,
    pub table_font_size: f64,
    pub title_font_size: f64,
    pub line_height: f64,
    pub text_align: String,
    pub margin_top_mm: f64,
    pub margin_right_mm: f64,
    pub margin_bottom_mm: f64,
    pub margin_left_mm: f64,
    pub show_logo: bool,
    pub show_qr: bool,
    pub show_signatures: bool,
}

pub fn default_print_template_settings() -> TemplateSettings {
    TemplateSettings {
        font_family: "Times New Roman".into(),
        content_font_size: 13.0,
        table_font_size: 13.0,
        title_font_size: 18.0,
        line_height: 1.25,
        text_align: "left".into(),
        margin_top_mm: 10.0,
        margin_right_mm: 5.0,
        margin_bottom_mm: 10.0,
        margin_left_mm: 5.0,
        show_logo: true,
        show_qr: true,
        show_signatures: true,
    }
}

/// `clampNumber`: `Number(value)` clamped to `[min, max]`, `fallback` when not finite. A missing key is
/// `undefined` (NaN), `null` is 0.
fn clamp_number(value: Option<&Value>, min: f64, max: f64, fallback: f64) -> f64 {
    let n = value.map_or(f64::NAN, to_number);
    if n.is_finite() {
        n.max(min).min(max)
    } else {
        fallback
    }
}

pub fn normalize_print_template_settings(value: &Value) -> TemplateSettings {
    let empty = serde_json::Map::new();
    let raw = value.as_object().unwrap_or(&empty);
    let d = default_print_template_settings();
    let pick = |key: &str, allowed: &[&str], fallback: String| match raw.get(key).and_then(Value::as_str) {
        Some(s) if allowed.contains(&s) => s.to_string(),
        _ => fallback,
    };
    let num = |key: &str, min: f64, max: f64, fallback: f64| clamp_number(raw.get(key), min, max, fallback);
    let flag = |key: &str| raw.get(key) != Some(&Value::Bool(false));
    TemplateSettings {
        font_family: pick("fontFamily", &PRINT_TEMPLATE_FONT_FAMILIES, d.font_family),
        content_font_size: num("contentFontSize", 8.0, 24.0, d.content_font_size),
        table_font_size: num("tableFontSize", 8.0, 20.0, d.table_font_size),
        title_font_size: num("titleFontSize", 12.0, 32.0, d.title_font_size),
        line_height: num("lineHeight", 1.0, 2.0, d.line_height),
        text_align: pick("textAlign", &TEXT_ALIGNS, d.text_align),
        margin_top_mm: num("marginTopMm", 0.0, 30.0, d.margin_top_mm),
        margin_right_mm: num("marginRightMm", 0.0, 30.0, d.margin_right_mm),
        margin_bottom_mm: num("marginBottomMm", 0.0, 30.0, d.margin_bottom_mm),
        margin_left_mm: num("marginLeftMm", 0.0, 30.0, d.margin_left_mm),
        show_logo: flag("showLogo"),
        show_qr: flag("showQr"),
        show_signatures: flag("showSignatures"),
    }
}

pub fn normalize_print_font_scale(value: &Value) -> f64 {
    let n = to_number(value);
    if n.is_nan() || n <= 0.0 {
        1.0
    } else {
        n
    }
}

pub fn get_print_paper_fit_factor(paper_size: &str) -> f64 {
    if paper_size == "A5" {
        A5_WIDTH_RATIO
    } else {
        1.0
    }
}

pub fn get_voucher_paper_max_width(paper_size: &str) -> f64 {
    if paper_size == "A4" {
        800.0
    } else {
        js_math_round(800.0 * A5_WIDTH_RATIO)
    }
}

/// Deprecated in the JS too: the font scale only.
pub fn get_effective_print_scale(font_scale: &Value, _paper_size: &str) -> f64 {
    normalize_print_font_scale(font_scale)
}

pub fn get_paper_width_mm(paper_size: &str) -> f64 {
    if paper_size == "A4" {
        210.0
    } else {
        148.0
    }
}

pub fn get_paper_height_mm(paper_size: &str) -> f64 {
    if paper_size == "A4" {
        297.0
    } else {
        210.0
    }
}

/// CSS `@page` margin shorthand: "top right bottom left" in mm.
pub fn get_print_page_margins(settings: &Value) -> String {
    let s = normalize_print_template_settings(settings);
    [s.margin_top_mm, s.margin_right_mm, s.margin_bottom_mm, s.margin_left_mm]
        .map(|mm| format!("{}mm", js_number(mm)))
        .join(" ")
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarginPx {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

pub fn get_print_margin_px(settings: &Value, paper_size: &str, paper_width_px: &Value) -> MarginPx {
    let s = normalize_print_template_settings(settings);
    let width = to_number(paper_width_px);
    let paper_w = if width > 0.0 { width } else { get_voucher_paper_max_width(paper_size) };
    let px_per_mm = paper_w / get_paper_width_mm(paper_size);
    MarginPx {
        top: s.margin_top_mm * px_per_mm,
        right: s.margin_right_mm * px_per_mm,
        bottom: s.margin_bottom_mm * px_per_mm,
        left: s.margin_left_mm * px_per_mm,
    }
}

pub fn get_voucher_preview_page_height(paper_size: &str, paper_width_px: &Value) -> f64 {
    let width = to_number(paper_width_px);
    let paper_w = if width > 0.0 { width } else { get_voucher_paper_max_width(paper_size) };
    if paper_size == "A4" {
        paper_w * (297.0 / 210.0)
    } else {
        paper_w * (210.0 / 148.0)
    }
}

pub fn format_print_scale_label(scale: &Value) -> String {
    format!("{}%", js_number(js_math_round(normalize_print_font_scale(scale) * 100.0)))
}

/// `Math.round`: halves go up, also for negatives (`Math.round(-2.5)` is -2).
fn js_math_round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// `${n}` for the numbers these helpers print (finite, below 1e21): integers without a fraction.
pub fn js_number(n: f64) -> String {
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    format!("{n}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn constants_match_the_js() {
        assert_eq!(PRINT_FONT_SCALE_OPTIONS.len(), 16);
        assert_eq!(PRINT_PAPER_SIZES, ["A4", "A5"]);
        assert_eq!(serde_json::to_value(default_print_template_settings()).expect("json")["marginRightMm"], 5.0);
    }

    #[test]
    fn template_settings_clamp_fall_back_and_keep_flags() {
        assert_eq!(normalize_print_template_settings(&Value::Null), default_print_template_settings());
        assert_eq!(normalize_print_template_settings(&json!("x")), default_print_template_settings());
        let s = normalize_print_template_settings(&json!({
            "fontFamily": "Arial", "contentFontSize": 99, "tableFontSize": "9", "titleFontSize": null,
            "lineHeight": "abc", "textAlign": "center", "marginTopMm": -4, "marginRightMm": 12.5,
            "showLogo": false, "showQr": 0, "showSignatures": "false"
        }));
        assert_eq!(s.font_family, "Arial");
        assert_eq!(s.content_font_size, 24.0, "clamped to max");
        assert_eq!(s.table_font_size, 9.0, "Number(\"9\")");
        assert_eq!(s.title_font_size, 12.0, "Number(null) is 0, clamped to min");
        assert_eq!(s.line_height, 1.25, "NaN falls back");
        assert_eq!(s.text_align, "center");
        assert_eq!(s.margin_top_mm, 0.0);
        assert_eq!(s.margin_right_mm, 12.5);
        assert_eq!(s.margin_bottom_mm, 10.0, "missing key falls back");
        assert_eq!((s.show_logo, s.show_qr, s.show_signatures), (false, true, true), "only `false` turns a flag off");
        let bad = normalize_print_template_settings(&json!({ "fontFamily": "Comic Sans", "textAlign": "justify" }));
        assert_eq!((bad.font_family.as_str(), bad.text_align.as_str()), ("Times New Roman", "left"));
    }

    #[test]
    fn font_scale_defaults_to_one() {
        assert_eq!(normalize_print_font_scale(&json!(1.2)), 1.2);
        assert_eq!(normalize_print_font_scale(&json!("1.3")), 1.3);
        assert_eq!(normalize_print_font_scale(&json!(0)), 1.0);
        assert_eq!(normalize_print_font_scale(&json!(-1)), 1.0);
        assert_eq!(normalize_print_font_scale(&json!("abc")), 1.0);
        assert_eq!(normalize_print_font_scale(&Value::Null), 1.0);
        assert_eq!(get_effective_print_scale(&json!(1.1), "A4"), 1.1);
    }

    #[test]
    fn paper_helpers_treat_anything_but_a4_as_a5() {
        assert_eq!(get_print_paper_fit_factor("A5"), A5_WIDTH_RATIO);
        assert_eq!(get_print_paper_fit_factor("A4"), 1.0);
        assert_eq!(get_print_paper_fit_factor("a5"), 1.0, "the JS compares with === \"A5\"");
        assert_eq!(get_voucher_paper_max_width("A4"), 800.0);
        assert_eq!(get_voucher_paper_max_width("A5"), 564.0);
        assert_eq!(get_voucher_paper_max_width(""), 564.0);
        assert_eq!((get_paper_width_mm("A4"), get_paper_height_mm("A4")), (210.0, 297.0));
        assert_eq!((get_paper_width_mm("A5"), get_paper_height_mm("A5")), (148.0, 210.0));
    }

    #[test]
    fn margins_in_mm_and_pixels() {
        assert_eq!(get_print_page_margins(&Value::Null), "10mm 5mm 10mm 5mm");
        assert_eq!(get_print_page_margins(&json!({ "marginTopMm": 7.5 })), "7.5mm 5mm 10mm 5mm");
        let px = get_print_margin_px(&Value::Null, "A4", &json!(420));
        assert_eq!(px, MarginPx { top: 20.0, right: 10.0, bottom: 20.0, left: 10.0 });
        let fallback = get_print_margin_px(&Value::Null, "A4", &json!(0));
        assert_eq!(fallback.top, 10.0 * 800.0 / 210.0);
    }

    #[test]
    fn preview_height_and_scale_label() {
        assert_eq!(get_voucher_preview_page_height("A4", &json!(210)), 297.0);
        assert_eq!(get_voucher_preview_page_height("A5", &json!(148)), 210.0);
        assert_eq!(get_voucher_preview_page_height("A5", &Value::Null), 564.0 * (210.0 / 148.0));
        assert_eq!(format_print_scale_label(&json!(1.05)), "105%");
        assert_eq!(format_print_scale_label(&json!(0.705)), "71%");
        assert_eq!(format_print_scale_label(&json!(-3)), "100%");
        assert_eq!(js_math_round(-2.5), -2.0);
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_number(-0.0), "0");
        assert_eq!(js_number(f64::INFINITY), "Infinity");
    }
}
