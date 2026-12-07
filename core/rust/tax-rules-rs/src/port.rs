//! The Rust port of `tax-rules.js`.
//!
//! `tax_rules()` is `TAX_RULES` from the source, in source order: `getTaxRule` returns the
//! first rule whose window holds the date, so the order is behavior.

#![forbid(unsafe_code)]

use std::sync::OnceLock;

use serde_json::Value;

use crate::js;

fn tax_rules() -> &'static [Value] {
    static RULES: OnceLock<Vec<Value>> = OnceLock::new();
    RULES.get_or_init(|| {
        let Value::Array(rules) = serde_json::json!([
        {"key": "vat.reduced8.window", "value": {"rate": 8, "baseRate": 10, "from": "2025-07-01", "to": "2026-12-31"}, "from": "2025-07-01", "to": "2026-12-31", "ref": "NĐ 174/2025/NĐ-CP Điều 1 (NQ 204/2025/QH15) — giảm 10% → 8% đến hết 31/12/2026, chưa thấy văn bản gia hạn"},
        {"key": "vat.cashThreshold", "value": 20000000, "from": null, "to": "2025-06-30", "ref": "TT 219/2013/TT-BTC Điều 15 — từ 20 triệu đồng trở lên"},
        {"key": "vat.cashThreshold", "value": 5000000, "from": "2025-07-01", "to": null, "ref": "NĐ 181/2025/NĐ-CP Điều 26; NĐ 320/2025 Điều 9.1.c (chi phí TNDN) — từ 05 triệu đồng trở lên đã gồm thuế"},
        {"key": "cit.rateTiers", "value": [{"maxRevenue": 3000000000_i64, "rate": 15}, {"maxRevenue": 50000000000_i64, "rate": 17}, {"maxRevenue": null, "rate": 20}], "from": "2025-01-01", "to": null, "ref": "Luật Thuế TNDN 67/2025/QH15; NĐ 320/2025/NĐ-CP Điều 11 — ≤3 tỷ 15%, >3 đến 50 tỷ 17%, còn lại 20%"},
        {"key": "cit.reduction30", "value": {"percent": 30, "maxRevenue": 10000000000_i64}, "from": "2026-01-01", "to": "2027-12-31", "ref": "NĐ 398/2026/NĐ-CP Điều 3 (NQ 43/2026/QH16) — giảm 30% thuế TNDN năm 2026, 2027 nếu doanh thu chính năm đó ≤ 10 tỷ"},
        {"key": "cit.exemptRevenue", "value": 1000000000, "from": "2026-01-01", "to": null, "ref": "NĐ 141/2026/NĐ-CP Điều 2 (thêm khoản 15 Điều 4 NĐ 320/2025) — DN tổng doanh thu năm ≤ 01 tỷ được miễn thuế TNDN, không tạm nộp"},
        {"key": "pit.brackets", "value": [{"upTo": 5000000, "rate": 5}, {"upTo": 10000000, "rate": 10}, {"upTo": 18000000, "rate": 15}, {"upTo": 32000000, "rate": 20}, {"upTo": 52000000, "rate": 25}, {"upTo": 80000000, "rate": 30}, {"upTo": null, "rate": 35}], "from": null, "to": "2025-12-31", "ref": "Luật Thuế TNCN 04/2007/QH12 (sửa bởi Luật 26/2012/QH13) Điều 22 — biểu 7 bậc"},
        {"key": "pit.brackets", "value": [{"upTo": 10000000, "rate": 5}, {"upTo": 30000000, "rate": 10}, {"upTo": 60000000, "rate": 20}, {"upTo": 100000000, "rate": 30}, {"upTo": null, "rate": 35}], "from": "2026-01-01", "to": null, "ref": "Luật Thuế TNCN 109/2025/QH15 Điều 9, Điều 29.2 — biểu 5 bậc từ kỳ tính thuế 2026"},
        {"key": "pit.deductions", "value": {"self": 11000000, "dependent": 4400000}, "from": null, "to": "2025-12-31", "ref": "NQ 954/2020/UBTVQH14"},
        {"key": "pit.deductions", "value": {"self": 15500000, "dependent": 6200000}, "from": "2026-01-01", "to": null, "ref": "NQ 110/2025/UBTVQH15"},
        {"key": "pit.casualThreshold", "value": {"threshold": 2000000, "rate": 10}, "from": null, "to": "2026-06-30", "ref": "TT 111/2013/TT-BTC Điều 25.1.i — khấu trừ 10% khoản chi từ 2 triệu đồng/lần"},
        {"key": "pit.casualThreshold", "value": {"threshold": 5000000, "rate": 10}, "from": "2026-07-01", "to": null, "ref": "NĐ 253/2026/NĐ-CP Điều 50.2 — khấu trừ 10% khoản chi từ 5 triệu đồng/lần"},
        {"key": "ins.rates", "value": {"employer": {"bhxh": 17.5, "bhyt": 3, "bhtn": 1, "kpcd": 2}, "employee": {"bhxh": 8, "bhyt": 1.5, "bhtn": 1}}, "from": null, "to": null, "ref": "Luật BHXH 41/2024/QH15; Luật BHYT; Luật Việc làm; Luật Công đoàn — tổng 32% (+ KPCĐ 2%); lao động nước ngoài không đóng BHTN"},
        {"key": "ins.caps", "value": {"bhxhBhyt": 46800000, "bhtnRegionMultiplier": 20}, "from": null, "to": "2026-06-30", "ref": "NĐ 73/2024/NĐ-CP (lương cơ sở 2,34 triệu) × 20"},
        {"key": "ins.caps", "value": {"bhxhBhyt": 50600000, "bhtnRegionMultiplier": 20}, "from": "2026-07-01", "to": null, "ref": "NĐ 161/2026/NĐ-CP (lương cơ sở 2,53 triệu) × 20"},
        {"key": "ins.regionMinWage", "value": {"I": 4960000, "II": 4410000, "III": 3860000, "IV": 3450000}, "from": "2024-07-01", "to": "2025-12-31", "ref": "NĐ 74/2024/NĐ-CP"},
        {"key": "ins.regionMinWage", "value": {"I": 5310000, "II": 4730000, "III": 4140000, "IV": 3700000}, "from": "2026-01-01", "to": "2026-12-31", "ref": "NĐ 293/2025/NĐ-CP"},
        {"key": "ins.regionMinWage", "value": {"I": 5700000, "II": 5080000, "III": 4450000, "IV": 4040000}, "from": "2027-01-01", "to": null, "ref": "NĐ 399/2026/NĐ-CP"},
        {"key": "holidays", "from": "2025-01-01", "to": "2025-12-31", "ref": "Bộ luật Lao động 2019 Điều 112; thông báo nghỉ lễ 2025", "value": [{"date": "2025-01-01", "name": "Tết Dương lịch"}, {"date": "2025-01-27", "name": "Tết Nguyên đán"}, {"date": "2025-01-28", "name": "Tết Nguyên đán"}, {"date": "2025-01-29", "name": "Tết Nguyên đán (mùng 1)"}, {"date": "2025-01-30", "name": "Tết Nguyên đán"}, {"date": "2025-01-31", "name": "Tết Nguyên đán"}, {"date": "2025-04-07", "name": "Giỗ Tổ Hùng Vương (10/3 âm lịch)"}, {"date": "2025-04-30", "name": "Ngày Chiến thắng"}, {"date": "2025-05-01", "name": "Quốc tế Lao động"}, {"date": "2025-09-01", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2025-09-02", "name": "Quốc khánh"}]},
        {"key": "holidays", "from": "2026-01-01", "to": "2026-12-31", "ref": "BLLĐ 2019 Điều 112; NQ 28/2026/QH16 Điều 2 (24/11); lịch nghỉ công chức 2026 (01–04/01, Tết 14–22/02, Quốc khánh 29/8–02/9)", "value": [{"date": "2026-01-01", "name": "Tết Dương lịch"}, {"date": "2026-01-02", "name": "Nghỉ hoán đổi Tết Dương lịch (làm bù thứ Bảy 10/01)"}, {"date": "2026-02-16", "name": "Tết Nguyên đán"}, {"date": "2026-02-17", "name": "Tết Nguyên đán (mùng 1)"}, {"date": "2026-02-18", "name": "Tết Nguyên đán"}, {"date": "2026-02-19", "name": "Tết Nguyên đán"}, {"date": "2026-02-20", "name": "Tết Nguyên đán"}, {"date": "2026-04-27", "name": "Nghỉ bù Giỗ Tổ Hùng Vương"}, {"date": "2026-04-30", "name": "Ngày Chiến thắng"}, {"date": "2026-05-01", "name": "Quốc tế Lao động"}, {"date": "2026-08-31", "name": "Nghỉ hoán đổi Quốc khánh (làm bù thứ Bảy 22/08)"}, {"date": "2026-09-01", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2026-09-02", "name": "Quốc khánh"}, {"date": "2026-11-24", "name": "Ngày Văn hóa Việt Nam"}]},
        {"key": "holidays", "from": "2027-01-01", "to": "2027-12-31", "ref": "BLLĐ 2019 Điều 112; NQ 28/2026/QH16 Điều 2; Bộ Nội vụ thông báo lịch nghỉ Tết, Quốc khánh 2027 (10/2026)", "value": [{"date": "2027-01-01", "name": "Tết Dương lịch"}, {"date": "2027-02-04", "name": "Tết Nguyên đán"}, {"date": "2027-02-05", "name": "Tết Nguyên đán"}, {"date": "2027-02-08", "name": "Tết Nguyên đán"}, {"date": "2027-02-09", "name": "Tết Nguyên đán"}, {"date": "2027-02-10", "name": "Tết Nguyên đán"}, {"date": "2027-04-16", "name": "Giỗ Tổ Hùng Vương (10/3 âm lịch — tính theo âm lịch, chưa có thông báo)"}, {"date": "2027-04-30", "name": "Ngày Chiến thắng"}, {"date": "2027-05-03", "name": "Nghỉ bù Quốc tế Lao động (01/5 là thứ Bảy)"}, {"date": "2027-09-02", "name": "Quốc khánh"}, {"date": "2027-09-03", "name": "Quốc khánh (ngày liền kề)"}, {"date": "2027-11-24", "name": "Ngày Văn hóa Việt Nam"}]}
        ]) else {
            unreachable!("a json! array")
        };
        rules
    })
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// JS `String(value)` as UTF-16 code units, for the plain values a call can carry.
fn js_string_units(value: &Value) -> Vec<u16> {
    if let Some(u) = js::string_units(value) {
        return u;
    }
    if let Some(n) = js::as_number(value) {
        return units(&js::number_to_string(n));
    }
    match value {
        Value::Null => units("null"),
        Value::Bool(b) => units(if *b { "true" } else { "false" }),
        Value::Array(items) => {
            let mut out = Vec::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(u16::from(b','));
                }
                if !item.is_null() && !js::is_undefined(item) {
                    out.extend(js_string_units(item));
                }
            }
            out
        }
        _ if js::is_undefined(value) => units("undefined"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$bigint") => {
            units(o.get("$bigint").and_then(Value::as_str).unwrap_or_default())
        }
        Value::Object(o) if o.len() == 1 && o.contains_key("$map") => units("[object Map]"),
        Value::Object(o) if o.len() == 1 && o.contains_key("$set") => units("[object Set]"),
        _ => units("[object Object]"),
    }
}

/// `toRuleDate`: a `Date` as its local day, anything else as the first 10 UTF-16 units of
/// `String(date ?? "")`.
fn to_rule_date(date: &Value) -> Result<Vec<u16>, String> {
    if let Some(iso) = date
        .as_object()
        .filter(|o| o.len() == 1)
        .and_then(|o| o.get("$date"))
    {
        return date_local_ymd(iso);
    }
    let all = if date.is_null() || js::is_undefined(date) {
        Vec::new()
    } else {
        js_string_units(date)
    };
    Ok(all.into_iter().take(10).collect())
}

fn date_local_ymd(iso: &Value) -> Result<Vec<u16>, String> {
    let iso = iso.as_str().unwrap_or("Invalid");
    if iso == "Invalid" {
        return Ok(units("NaN-NaN-NaN"));
    }
    let millis = parse_iso_millis(iso).ok_or_else(|| format!("TypeError: bad date {iso}"))?;
    // `getFullYear`/`getMonth`/`getDate` read in Asia/Saigon, whose offset has history
    // (`core/rust/RULES.md` rule 11), so a pre-1976 date is not a fixed +7 away from UTC.
    let offset = saigon_offset_at(millis as f64);
    let (y, m, d) = civil_from_days((millis + offset).div_euclid(86_400_000));
    Ok(units(&format!("{y}-{m:02}-{d:02}")))
}

fn parse_iso_millis(iso: &str) -> Option<i64> {
    let (date, time) = iso.split_once('T')?;
    let (sign, date) = match date.as_bytes().first()? {
        b'+' => (1, &date[1..]),
        b'-' => (-1, &date[1..]),
        _ => (1, date),
    };
    let mut parts = date.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    let time = time.strip_suffix('Z')?;
    let (hms, ms) = time.split_once('.').unwrap_or((time, "0"));
    let mut t = hms.split(':');
    let h: i64 = t.next()?.parse().ok()?;
    let mi: i64 = t.next()?.parse().ok()?;
    let s: i64 = t.next()?.parse().ok()?;
    let ms: i64 = ms.parse().ok()?;
    let days = days_from_civil(sign * y, m, d);
    Some((((days * 24 + h) * 60 + mi) * 60 + s) * 1000 + ms)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// A rule's `from` or `to`; `None` when the source's `!r.from` holds (null or empty).
fn bound(rule: &Value, field: &str) -> Option<Vec<u16>> {
    rule.get(field)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(units)
}

/// Port of `getTaxRule` (`tax-rules.js:119`).
pub fn get_tax_rule(key: Value, date: Value) -> Result<Value, String> {
    let d = to_rule_date(&date)?;
    let Some(key) = js::string_units(&key) else {
        return Ok(Value::Null);
    };
    let found = tax_rules().iter().find(|r| {
        r.get("key").and_then(Value::as_str).map(units).as_ref() == Some(&key)
            && bound(r, "from").is_none_or(|from| from <= d)
            && bound(r, "to").is_none_or(|to| d <= to)
    });
    Ok(found.cloned().unwrap_or(Value::Null))
}

// ================================================================= Asia/Saigon

/// Asia/Saigon as node's ICU knows it: `(first UTC instant of the segment, offset east in ms)`.
/// The zone is UTC+7 today but was not always, so `core/rust/RULES.md` rule 11 forbids a fixed
/// offset wherever a result can depend on it. The first segment runs from the beginning of time;
/// LMT and PLMT share one offset, +7:06:30.
const SAIGON: [(f64, i64); 9] = [
    (f64::NEG_INFINITY, 25_590_000),
    (-1_851_577_590_000.0, 25_200_000),
    (-852_105_600_000.0, 28_800_000),
    (-782_643_600_000.0, 32_400_000),
    (-767_869_200_000.0, 25_200_000),
    (-718_095_600_000.0, 28_800_000),
    (-457_772_400_000.0, 25_200_000),
    (-315_648_000_000.0, 28_800_000),
    (171_820_800_000.0, 25_200_000),
];

/// `LocalTZA(t, true)`: the offset in force at a UTC instant.
fn saigon_offset_at(utc_ms: f64) -> i64 {
    let mut offset = SAIGON[0].1;
    for (start, value) in &SAIGON[1..] {
        if utc_ms >= *start {
            offset = *value;
        } else {
            break;
        }
    }
    offset
}
