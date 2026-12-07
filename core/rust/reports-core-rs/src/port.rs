//! The Rust port of `reports-core.js`.
//!
//! Everything works on UTF-16 code units and `serde_json::Value`, because the source is called
//! with untyped data and has to throw the same `TypeError` on the same read. `jsx` holds the JS
//! primitives (property reads, truthiness, `ToNumber`, own-key order); it is copied verbatim from
//! `accounting-engine-rs`.
//!
//! Three exports stay in JS (see the crate README and `rust/MAP.md`):
//! `reportVouchersChronological` sorts vouchers with `localeCompare` over free-form `date` and
//! `id` strings, which is ICU collation ("a" < "B" < "b") and not code-unit order, and
//! `journalReportRows` and `ledgerReportRows` both read their rows, their running balance and
//! their float sums out of that order. There is no ICU collator in the cargo cache.
//!
//! `reportAccounts` sorts with `localeCompare` too, and *is* ported, because the source closes its
//! key domain: every key of `byCode` is either a literal base code (`reports-core.js:20`) or has
//! passed `/^\d{3,}$/` (`reports-core.js:32`), and JS `\d` without the `u` flag is `[0-9]`. Over
//! `[0-9]{3,}` ICU collation and code-unit order agree — digit primary weights ascend with their
//! code points, digits carry no case or accent variants, and a prefix sorts first either way — so
//! the result does not depend on the collator or its locale. `trialBalanceRows` inherits that row
//! order and is ported for the same reason.
//!
//! `isTT99Family` and `getAccountName` with the two chart tables (`chart-of-accounts.js`), and
//! `isHiddenOpeningAlias` and `getOpeningBalanceForAccount` (`accounting-engine.js`) are copied in
//! rather than reached through a path dependency: a sibling crate's `build.rs` fails the gate's
//! `runtime` check.

#![forbid(unsafe_code)]

mod jsx;

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::{Map, Value};

use crate::js;
use jsx::{
    array_index, eq_literal, for_each_values, get, get_if_truthy, inherits_entries, is_nullish,
    js_set, js_string, own_keys, read_of, to_number, to_string_units, truthy, type_error,
    undefined, units, units_str,
};

type Units = Vec<u16>;

// ================================================================= JS primitives
//
// Copied from `accounting-engine-rs/src/port.rs`.

/// JS `WhiteSpace` and `LineTerminator`: what `trim` skips. U+FEFF counts and U+0085 does not,
/// the other way round from Rust's `char::is_whitespace`.
const SPACES: [u16; 14] = [
    0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000,
    0xFEFF,
];

fn is_space(unit: u16) -> bool {
    SPACES.contains(&unit) || (0x2000..=0x200A).contains(&unit)
}

fn trim(u: &[u16]) -> &[u16] {
    let keep = |&c: &u16| !is_space(c);
    let start = u.iter().position(keep).unwrap_or(u.len());
    &u[start..u.iter().rposition(keep).map_or(start, |i| i + 1)]
}

/// JS `toUpperCase`, which is Unicode's full case mapping. Lone surrogates pass through, so the
/// conversion runs over the well-formed stretches between them.
fn upper(u: &[u16]) -> Units {
    if let Ok(s) = String::from_utf16(u) {
        return units(&s.to_uppercase());
    }
    let mut out = Units::new();
    let mut run = String::new();
    for decoded in char::decode_utf16(u.iter().copied()) {
        match decoded {
            Ok(c) => run.push(c),
            Err(lone) => {
                out.extend(units(&run.to_uppercase()));
                run.clear();
                out.push(lone.unpaired_surrogate());
            }
        }
    }
    out.extend(units(&run.to_uppercase()));
    out
}

/// `String(v)`.
fn s(v: &Value) -> Units {
    to_string_units(v)
}

/// `String(v ?? "")`, which leaves only `null` and `undefined` out.
fn nullish_as_empty(v: &Value) -> Units {
    if is_nullish(v) { Units::new() } else { s(v) }
}

/// `Number(v) || 0`.
fn or0(v: &Value) -> f64 {
    let n = to_number(v);
    if n == 0.0 || n.is_nan() { 0.0 } else { n }
}

/// A number as a value the wire can carry (`NaN`, `Infinity` and `-0` become markers).
fn num(n: f64) -> Value {
    js::number(n)
}

fn str_value(u: &[u16]) -> Value {
    js_string(u)
}

/// JS own-key order: integer-like keys first, ascending, then the rest in insertion order.
fn js_order_deep(v: &mut Value) {
    match v {
        Value::Array(items) => items.iter_mut().for_each(js_order_deep),
        Value::Object(map) => {
            for (_, item) in map.iter_mut() {
                js_order_deep(item);
            }
            if map.keys().any(|k| array_index(k).is_some()) {
                let mut pairs: Vec<(String, Value)> = std::mem::take(map).into_iter().collect();
                pairs.sort_by_key(|(k, _)| (array_index(k).is_none(), array_index(k).unwrap_or(0)));
                for (k, item) in pairs {
                    map.insert(k, item);
                }
            }
        }
        _ => {}
    }
}

fn ordered(mut v: Value) -> Value {
    js_order_deep(&mut v);
    v
}

// ================================================================= chart of accounts
//
// The two tables and their `code|name|nature` lines are copied from
// `chart-of-accounts-rs/src/port.rs`, which spells out what `chart-of-accounts.js` spells out.
// Only the code-to-name index is rebuilt here, because `getAccountName` is all this unit reads.

const TT99_ACCOUNT_LINES: &str = r#"
111|Tiền mặt|D
1111*|Tiền Việt Nam|D
112|Tiền gửi không kỳ hạn|D
1121*|Tiền Việt Nam|D
113|Tiền đang chuyển|D
121|Chứng khoán kinh doanh|D
128|Đầu tư nắm giữ đến ngày đáo hạn|D
1281|Tiền gửi có kỳ hạn|D
1282|Trái phiếu|D
1283|Cho vay|D
1288|Các khoản đầu tư khác nắm giữ đến ngày đáo hạn|D
131|Phải thu của khách hàng|B
133|Thuế GTGT được khấu trừ|D
1331|Thuế GTGT được khấu trừ của hàng hóa, dịch vụ|D
1332|Thuế GTGT được khấu trừ của TSCĐ|D
136|Phải thu nội bộ|D
1361|Vốn kinh doanh ở đơn vị trực thuộc|D
1362|Phải thu nội bộ về chênh lệch tỷ giá|D
1363|Phải thu nội bộ về chi phí đi vay đủ điều kiện được vốn hoá|D
1368|Phải thu nội bộ khác|D
138|Phải thu khác|B
1381|Tài sản thiếu chờ xử lý|D
1383|Thuế TTĐB của hàng nhập khẩu|D
1388|Phải thu khác|B
141|Tạm ứng|D
151|Hàng mua đang đi đường|D
152|Nguyên liệu, vật liệu|D
153|Công cụ, dụng cụ|D
154|Chi phí sản xuất, kinh doanh dở dang|D
155|Sản phẩm|D
156|Hàng hóa|D
1561*|Giá mua hàng hóa|D
1562*|Chi phí thu mua hàng hóa|D
157|Hàng gửi đi bán|D
158|Nguyên liệu, vật tư tại kho bảo thuế|D
171|Giao dịch mua, bán lại trái phiếu chính phủ|D
211|Tài sản cố định hữu hình|D
212|Tài sản cố định thuê tài chính|D
213|Tài sản cố định vô hình|D
214|Hao mòn tài sản cố định|C
2141|Hao mòn TSCĐ hữu hình|C
2142|Hao mòn TSCĐ thuê tài chính|C
2143|Hao mòn TSCĐ vô hình|C
2147|Hao mòn BĐSĐT|C
215|Tài sản sinh học|D
2151|Súc vật nuôi cho sản phẩm định kỳ|D
21511|Súc vật nuôi cho sản phẩm định kỳ chưa đạt đến giai đoạn trưởng thành|D
21512|Súc vật nuôi cho sản phẩm định kỳ đạt đến giai đoạn trưởng thành|B
215121|Nguyên giá|D
215122|Giá trị khấu hao lũy kế|C
2152|Súc vật nuôi lấy sản phẩm một lần|D
2153|Cây trồng theo mùa vụ hoặc lấy sản phẩm một lần|D
217|Bất động sản đầu tư|D
221|Đầu tư vào công ty con|D
222|Đầu tư vào công ty liên doanh, liên kết|D
228|Đầu tư khác|D
2281|Đầu tư góp vốn vào đơn vị khác|D
2288|Đầu tư khác|D
229|Dự phòng tổn thất tài sản|C
2291|Dự phòng giảm giá chứng khoán kinh doanh|C
2292|Dự phòng tổn thất đầu tư vào đơn vị khác|C
2293|Dự phòng phải thu khó đòi|C
2294|Dự phòng giảm giá hàng tồn kho|C
2295|Dự phòng tổn thất tài sản sinh học|C
241|Xây dựng cơ bản dở dang|D
2411|Mua sắm TSCĐ|D
2412|Xây dựng cơ bản|D
2413|Sửa chữa, bảo dưỡng định kỳ TSCĐ|D
2414|Nâng cấp, cải tạo TSCĐ|D
242|Chi phí chờ phân bổ|D
243|Tài sản thuế thu nhập hoãn lại|D
244|Ký quỹ, ký cược|D
331|Phải trả cho người bán|B
332|Phải trả cổ tức, lợi nhuận|C
333|Thuế và các khoản phải nộp Nhà nước|B
3331|Thuế giá trị gia tăng phải nộp|C
33311|Thuế GTGT đầu ra|C
33312|Thuế GTGT hàng nhập khẩu|C
3332|Thuế tiêu thụ đặc biệt|C
3333|Thuế xuất, nhập khẩu|C
3334|Thuế thu nhập doanh nghiệp|B
3335|Thuế thu nhập cá nhân|C
3336|Thuế tài nguyên|C
3337|Thuế nhà đất, tiền thuê đất|C
3338|Thuế bảo vệ môi trường và các loại thuế khác|C
33381|Thuế bảo vệ môi trường|C
33382|Các loại thuế khác|C
3339|Phí, lệ phí và các khoản phải nộp khác|C
334|Phải trả người lao động|B
335|Chi phí phải trả|C
336|Phải trả nội bộ|C
3361|Phải trả nội bộ về vốn kinh doanh|C
3362|Phải trả nội bộ về chênh lệch tỷ giá|C
3363|Phải trả nội bộ về chi phí đi vay đủ điều kiện được vốn hóa|C
3368|Phải trả nội bộ khác|C
337|Thanh toán theo tiến độ hợp đồng xây dựng|B
338|Phải trả, phải nộp khác|B
3381|Tài sản thừa chờ giải quyết|C
3382|Kinh phí công đoàn|C
3383|Bảo hiểm xã hội|C
3384|Bảo hiểm y tế|C
3386|Bảo hiểm thất nghiệp|C
3387|Doanh thu chờ phân bổ|C
3388|Phải trả, phải nộp khác|B
341|Vay và nợ thuê tài chính|C
3411|Các khoản đi vay|C
3412|Nợ thuê tài chính|C
343|Trái phiếu phát hành|C
3431|Trái phiếu thường|C
3432|Trái phiếu chuyển đổi|C
344|Nhận ký quỹ, ký cược|C
347|Thuế thu nhập hoãn lại phải trả|C
352|Dự phòng phải trả|C
3521|Dự phòng bảo hành sản phẩm, hàng hóa|C
3522|Dự phòng bảo hành công trình xây dựng|C
3523|Dự phòng tái cơ cấu doanh nghiệp|C
3525|Dự phòng phải trả khác|C
353|Quỹ khen thưởng, phúc lợi|C
3531|Quỹ khen thưởng|C
3532|Quỹ phúc lợi|C
3533|Quỹ phúc lợi đã hình thành TSCĐ|C
3534|Quỹ thưởng ban quản lý điều hành công ty|C
356|Quỹ phát triển khoa học và công nghệ|C
3561|Quỹ phát triển khoa học và công nghệ|C
3562|Quỹ phát triển khoa học và công nghệ đã hình thành tài sản|C
357|Quỹ bình ổn giá|C
411|Vốn đầu tư của chủ sở hữu|C
4111|Vốn góp của chủ sở hữu|C
41111|Cổ phiếu phổ thông có quyền biểu quyết|C
41112|Cổ phiếu ưu đãi|C
4112|Thặng dư vốn|B
4113|Quyền chọn chuyển đổi trái phiếu|C
4118|Vốn khác|C
412|Chênh lệch đánh giá lại tài sản|B
413|Chênh lệch tỷ giá hối đoái|B
414|Quỹ đầu tư phát triển|C
418|Các quỹ khác thuộc vốn chủ sở hữu|C
419|Cổ phiếu mua lại của chính mình|D
421|Lợi nhuận sau thuế chưa phân phối|B
4211|Lợi nhuận sau thuế chưa phân phối lũy kế đến cuối năm trước|B
4212|Lợi nhuận sau thuế chưa phân phối năm nay|B
511|Doanh thu bán hàng và cung cấp dịch vụ|C
5111*|Doanh thu bán hàng hóa|C
515|Doanh thu hoạt động tài chính|C
521|Các khoản giảm trừ doanh thu|D
5211*|Chiết khấu thương mại|D
5212*|Hàng bán bị trả lại|D
5213*|Giảm giá hàng bán|D
621|Chi phí nguyên liệu, vật liệu trực tiếp|D
622|Chi phí nhân công trực tiếp|D
623|Chi phí sử dụng máy thi công|D
6231|Chi phí nhân công|D
6232|Chi phí vật liệu|D
6233|Chi phí dụng cụ sản xuất|D
6234|Chi phí khấu hao máy thi công|D
6237|Chi phí dịch vụ mua ngoài|D
6238|Chi phí bằng tiền khác|D
627|Chi phí sản xuất chung|D
6271|Chi phí nhân viên phân xưởng|D
6272|Chi phí vật liệu|D
6273|Chi phí dụng cụ sản xuất|D
6274|Chi phí khấu hao TSCĐ|D
6275|Thuế, phí, lệ phí|D
6277|Chi phí dịch vụ mua ngoài|D
6278|Chi phí bằng tiền khác|D
632|Giá vốn hàng bán|D
635|Chi phí tài chính|D
641|Chi phí bán hàng|D
6411|Chi phí nhân viên|D
6412|Chi phí vật liệu, bao bì|D
6413|Chi phí dụng cụ, đồ dùng|D
6414|Chi phí khấu hao TSCĐ|D
6415|Thuế, phí, lệ phí|D
6417|Chi phí dịch vụ mua ngoài|D
6418|Chi phí bằng tiền khác|D
642|Chi phí quản lý doanh nghiệp|D
6421|Chi phí nhân viên quản lý|D
6422|Chi phí vật liệu quản lý|D
6423|Chi phí đồ dùng văn phòng|D
6424|Chi phí khấu hao TSCĐ|D
6425|Thuế, phí và lệ phí|D
6426|Chi phí dự phòng|D
6427|Chi phí dịch vụ mua ngoài|D
6428|Chi phí bằng tiền khác|D
711|Thu nhập khác|C
811|Chi phí khác|D
821|Chi phí thuế thu nhập doanh nghiệp|D
8211|Chi phí thuế TNDN hiện hành|D
82111|Chi phí thuế TNDN hiện hành theo quy định của Luật thuế TNDN|D
82112!|Chi phí thuế TNDN bổ sung theo quy định về thuế tối thiểu toàn cầu|D
8212|Chi phí thuế TNDN hoãn lại|D
911|Xác định kết quả kinh doanh|B
"#;

const TT133_ACCOUNT_LINES: &str = r#"
111|Tiền mặt|D
1111|Tiền Việt Nam|D
1112|Ngoại tệ|D
112|Tiền gửi Ngân hàng|D
1121|Tiền Việt Nam|D
1122|Ngoại tệ|D
121|Chứng khoán kinh doanh|D
128|Đầu tư nắm giữ đến ngày đáo hạn|D
1281|Tiền gửi có kỳ hạn|D
1288|Các khoản đầu tư khác nắm giữ đến ngày đáo hạn|D
131|Phải thu của khách hàng|B
133|Thuế GTGT được khấu trừ|D
1331|Thuế GTGT được khấu trừ của hàng hóa, dịch vụ|D
1332|Thuế GTGT được khấu trừ của TSCĐ|D
136|Phải thu nội bộ|D
1361|Vốn kinh doanh ở đơn vị trực thuộc|D
1368|Phải thu nội bộ khác|D
138|Phải thu khác|B
1381|Tài sản thiếu chờ xử lý|D
1386|Cầm cố, thế chấp, ký quỹ, ký cược|D
1388|Phải thu khác|B
141|Tạm ứng|D
151|Hàng mua đang đi đường|D
152|Nguyên liệu, vật liệu|D
153|Công cụ, dụng cụ|D
154|Chi phí sản xuất, kinh doanh dở dang|D
155|Thành phẩm|D
156|Hàng hóa|D
157|Hàng gửi đi bán|D
211|Tài sản cố định|D
2111|TSCĐ hữu hình|D
2112|TSCĐ thuê tài chính|D
2113|TSCĐ vô hình|D
214|Hao mòn tài sản cố định|C
2141|Hao mòn TSCĐ hữu hình|C
2142|Hao mòn TSCĐ thuê tài chính|C
2143|Hao mòn TSCĐ vô hình|C
2147|Hao mòn bất động sản đầu tư|C
217|Bất động sản đầu tư|D
228|Đầu tư góp vốn vào đơn vị khác|D
2281|Đầu tư vào công ty liên doanh, liên kết|D
2288|Đầu tư khác|D
229|Dự phòng tổn thất tài sản|C
2291|Dự phòng giảm giá chứng khoán kinh doanh|C
2292|Dự phòng tổn thất đầu tư vào đơn vị khác|C
2293|Dự phòng phải thu khó đòi|C
2294|Dự phòng giảm giá hàng tồn kho|C
241|Xây dựng cơ bản dở dang|D
2411|Mua sắm TSCĐ|D
2412|Xây dựng cơ bản|D
2413|Sửa chữa lớn TSCĐ|D
242|Chi phí trả trước|D
331|Phải trả cho người bán|B
333|Thuế và các khoản phải nộp Nhà nước|B
3331|Thuế giá trị gia tăng phải nộp|C
33311|Thuế GTGT đầu ra|C
33312|Thuế GTGT hàng nhập khẩu|C
3332|Thuế tiêu thụ đặc biệt|C
3333|Thuế xuất, nhập khẩu|C
3334|Thuế thu nhập doanh nghiệp|B
3335|Thuế thu nhập cá nhân|C
3336|Thuế tài nguyên|C
3337|Thuế nhà đất, tiền thuê đất|C
3338|Thuế bảo vệ môi trường và các loại thuế khác|C
3339|Phí, lệ phí và các khoản phải nộp khác|C
334|Phải trả người lao động|B
335|Chi phí phải trả|C
336|Phải trả nội bộ|C
3361|Phải trả nội bộ về vốn kinh doanh|C
3368|Phải trả nội bộ khác|C
338|Phải trả, phải nộp khác|B
3381|Tài sản thừa chờ giải quyết|C
3382|Kinh phí công đoàn|C
3383|Bảo hiểm xã hội|C
3384|Bảo hiểm y tế|C
3385|Bảo hiểm thất nghiệp|C
3386|Nhận ký quỹ, ký cược|C
3387|Doanh thu chưa thực hiện|C
3388|Phải trả, phải nộp khác|B
341|Vay và nợ thuê tài chính|C
3411|Các khoản đi vay|C
3412|Nợ thuê tài chính|C
352|Dự phòng phải trả|C
3521|Dự phòng bảo hành sản phẩm hàng hóa|C
3522|Dự phòng bảo hành công trình xây dựng|C
3524|Dự phòng phải trả khác|C
353|Quỹ khen thưởng, phúc lợi|C
3531|Quỹ khen thưởng|C
3532|Quỹ phúc lợi|C
3533|Quỹ phúc lợi đã hình thành TSCĐ|C
3534|Quỹ thưởng ban quản lý điều hành công ty|C
356|Quỹ phát triển khoa học và công nghệ|C
3561|Quỹ phát triển khoa học và công nghệ|C
3562|Quỹ phát triển khoa học và công nghệ đã hình thành TSCĐ|C
411|Vốn đầu tư của chủ sở hữu|C
4111|Vốn góp của chủ sở hữu|C
4112|Thặng dư vốn cổ phần|B
4118|Vốn khác|C
413|Chênh lệch tỷ giá hối đoái|B
418|Các quỹ thuộc vốn chủ sở hữu|C
419|Cổ phiếu quỹ|D
421|Lợi nhuận sau thuế chưa phân phối|B
4211|Lợi nhuận sau thuế chưa phân phối năm trước|B
4212|Lợi nhuận sau thuế chưa phân phối năm nay|B
511|Doanh thu bán hàng và cung cấp dịch vụ|C
5111|Doanh thu bán hàng hóa|C
5112|Doanh thu bán thành phẩm|C
5113|Doanh thu cung cấp dịch vụ|C
5118|Doanh thu khác|C
515|Doanh thu hoạt động tài chính|C
611|Mua hàng|D
631|Giá thành sản xuất|D
632|Giá vốn hàng bán|D
635|Chi phí tài chính|D
642|Chi phí quản lý kinh doanh|D
6421|Chi phí bán hàng|D
6422|Chi phí quản lý doanh nghiệp|D
711|Thu nhập khác|C
811|Chi phí khác|D
821|Chi phí thuế thu nhập doanh nghiệp|D
911|Xác định kết quả kinh doanh|B
"#;
/// Port of `parseChartLines` (`chart-of-accounts.js:341`), kept to the part `getAccountName`
/// needs: the code of each line, with the `*` and `!` markers stripped, mapped to its name. A
/// repeated code keeps the last line, the way `new Map(...)` does.
fn parse_chart_names(text: &str) -> HashMap<String, String> {
    let mut names = HashMap::new();
    for line in text.trim().split('\n') {
        let mut parts = line.split('|');
        let raw_code = parts.next().unwrap_or("");
        let name = parts.next().unwrap_or("");
        names.insert(raw_code.replace(['*', '!'], ""), name.to_string());
    }
    names
}

fn charts() -> &'static (HashMap<String, String>, HashMap<String, String>) {
    static CHARTS: OnceLock<(HashMap<String, String>, HashMap<String, String>)> = OnceLock::new();
    CHARTS.get_or_init(|| {
        (
            parse_chart_names(TT99_ACCOUNT_LINES),
            parse_chart_names(TT133_ACCOUNT_LINES),
        )
    })
}

/// `normalizeAccountingStandard(std) === "TT133"` (`chart-of-accounts.js:9`).
fn is_tt133(std: &Value) -> bool {
    upper(trim(&nullish_as_empty(std))) == units("TT133")
}

/// `isTT99Family` (`chart-of-accounts.js:13`).
fn is_tt99_family(std: &Value) -> bool {
    !is_tt133(std)
}

/// `getAccountName` (`chart-of-accounts.js:376`); `getChartAccount` is inlined. The empty string
/// stands for both "no such code" and a line with an empty name, as it does in the source.
fn account_name(code: &Value, std: &Value) -> Units {
    let chart = if is_tt133(std) {
        &charts().1
    } else {
        &charts().0
    };
    let key = units_str(trim(&nullish_as_empty(code)));
    chart.get(&key).map_or_else(Units::new, |n| units(n))
}

// ================================================================= accounting-engine
//
// Copied from `accounting-engine-rs/src/port.rs`, minus the `ordered` call each export makes
// there: every caller below has already ordered its arguments.

/// `isHiddenOpeningAlias` (`accounting-engine.js:505`).
fn hidden_opening_alias(code: &Value, standard: &Value) -> bool {
    let text = s(code);
    !is_tt99_family(standard) && (text == units("244") || text == units("344"))
}

/// `getOpeningBalanceForAccount` (`accounting-engine.js:509`).
fn opening_balance_for_account(
    initial_balances: &Value,
    code: &Value,
    standard: &Value,
) -> Result<Value, String> {
    let empty = Value::Object(Map::new());
    let all = if truthy(initial_balances) {
        initial_balances
    } else {
        &empty
    };
    let key = units_str(&s(code));
    let primary = get(all, &key)?;
    let alias_key = if is_tt99_family(standard) {
        None
    } else {
        match key.as_str() {
            "1386" => Some("244"),
            "3386" => Some("344"),
            _ => None,
        }
    };
    let alias = match alias_key {
        Some(k) => get(all, k)?,
        None => undefined(),
    };
    if !truthy(&alias) {
        if truthy(&primary) {
            return Ok(primary);
        }
        let mut out = Map::new();
        js_set(&mut out, "type", Value::String("debit".into()));
        js_set(&mut out, "balance", num(0.0));
        return Ok(Value::Object(out));
    }
    let signed = |ob: &Value| -> Result<f64, String> {
        if !truthy(ob) {
            return Ok(0.0);
        }
        let sign = if eq_literal(&get(ob, "type")?, "credit") {
            -1.0
        } else {
            1.0
        };
        Ok(sign * or0(&get(ob, "balance")?))
    };
    let leading = if truthy(&primary) { &primary } else { &alias };
    let credit = eq_literal(&get(leading, "type")?, "credit");
    let net = signed(&primary)? + signed(&alias)?;
    let primary_name = get_if_truthy(&primary, "name")?;
    let name = if truthy(&primary_name) {
        primary_name
    } else {
        get(&alias, "name")?
    };
    let mut out = Map::new();
    js_set(&mut out, "name", name);
    js_set(
        &mut out,
        "type",
        Value::String(if credit { "credit" } else { "debit" }.into()),
    );
    js_set(&mut out, "balance", num(if credit { -net } else { net }));
    Ok(Value::Object(out))
}

// ================================================================= reports-core

/// Port of `getReportAccountCatalogName` (`reports-core.js:12`).
///
/// The app loads every core file, so `typeof getAccountName !== "function"` is always false and
/// only the second line is reachable (`core/rust/RULES.md`).
pub fn get_report_account_catalog_name(code: Value, std: Value) -> Result<Value, String> {
    let (code, std) = (ordered(code), ordered(std));
    Ok(str_value(&catalog_name(&code, &std)))
}

/// The body of `getReportAccountCatalogName`: the name under `std`, else the name under the other
/// chart (old data, e.g. 641 under TT133), else empty.
fn catalog_name(code: &Value, std: &Value) -> Units {
    let primary = account_name(code, std);
    if !primary.is_empty() {
        return primary;
    }
    let other = Value::String(if is_tt99_family(std) { "TT133" } else { "TT99" }.into());
    account_name(code, &other)
}

/// Port of `getReportBaseAccountCodes` (`reports-core.js:18`).
pub fn get_report_base_account_codes(std: Value) -> Result<Value, String> {
    let std = ordered(std);
    Ok(Value::Array(
        base_account_codes(is_tt99_family(&std))
            .iter()
            .map(|c| Value::String((*c).into()))
            .collect(),
    ))
}

fn base_account_codes(tt99: bool) -> [&'static str; 13] {
    [
        "111",
        "112",
        "131",
        "1331",
        "1388",
        "156",
        if tt99 { "244" } else { "1386" },
        "331",
        "3331",
        if tt99 { "344" } else { "3386" },
        "411",
        "511",
        "632",
    ]
}

/// `(x || []).forEach(cb)`: a falsy `x` becomes an empty array, an `Array`, `Map`, `Set` or typed
/// array is walked, and anything else has no `forEach` to call.
fn for_each_or_empty(v: &Value, what: &str) -> Result<Vec<Value>, String> {
    if !truthy(v) {
        return Ok(Vec::new());
    }
    for_each_values(v).ok_or_else(|| type_error(&format!("{what} is not a function")))
}

/// `(v.entries || []).forEach(...)` (`reports-core.js:40` and `reports-core.js:125`).
///
/// `Array`, `Map`, `Set` and typed arrays each inherit an `entries` method, so the read finds a
/// truthy function there, even on an empty one, and `.forEach` on a function throws.
fn entries_of(v: &Value) -> Result<Vec<Value>, String> {
    if is_nullish(v) {
        return Err(read_of(v, "entries"));
    }
    if inherits_entries(v) {
        return Err(type_error("(v.entries || []).forEach is not a function"));
    }
    for_each_or_empty(&get(v, "entries")?, "(v.entries || []).forEach")
}

/// The accounts `reportAccounts` returns, as (code, name) in the order the source sorts them.
///
/// The sort is `a.code.localeCompare(b.code)` and runs here as a code-unit comparison: see the
/// module docs for why the two agree over the codes this function can hold.
fn report_account_list(st: &Value) -> Result<Vec<(String, Value)>, String> {
    let std = get(st, "accountingStandard")?;

    let mut accounts: Vec<(String, Value)> = Vec::new();
    let mut index: HashMap<String, ()> = HashMap::new();
    for code in base_account_codes(is_tt99_family(&std)) {
        let name = named(&Value::String(code.into()), code, &std);
        index.insert(code.to_string(), ());
        accounts.push((code.to_string(), name));
    }

    // `include(rawCode, name)` (`reports-core.js:30`).
    let mut include = |raw_code: &Value, name: Value| {
        let code_units = trim(&nullish_as_empty(raw_code)).to_vec();
        if code_units.len() < 3 || !code_units.iter().all(|c| (0x30..=0x39).contains(c)) {
            return;
        }
        // Every unit is an ASCII digit, so this is the same string the source holds.
        let code = units_str(&code_units);
        if index.contains_key(&code) {
            return;
        }
        let name = if truthy(&name) {
            name
        } else {
            named(&Value::String(code.clone()), &code, &std)
        };
        index.insert(code.clone(), ());
        accounts.push((code, name));
    };

    let raw_balances = get(st, "initialBalances")?;
    let empty = Value::Object(Map::new());
    let balances = if truthy(&raw_balances) {
        &raw_balances
    } else {
        &empty
    };
    for key in own_keys(balances)? {
        let key_value = Value::String(key.clone());
        // TT133 merges the 244/344 openings into 1386/3386, so they get no row of their own.
        if hidden_opening_alias(&key_value, &std) {
            continue;
        }
        let balance = get(balances, &key)?;
        include(&key_value, get_if_truthy(&balance, "name")?);
    }

    for v in for_each_or_empty(&get(st, "vouchers")?, "(st.vouchers || []).forEach")? {
        for e in entries_of(&v)? {
            include(&get(&e, "debit")?, undefined());
            include(&get(&e, "credit")?, undefined());
        }
    }

    accounts.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(accounts)
}

/// ``getReportAccountCatalogName(code, std) || `Tài khoản ${code}` ``, with `code` already the
/// trimmed digit string the template reads.
fn named(code: &Value, text: &str, std: &Value) -> Value {
    let catalog = catalog_name(code, std);
    if catalog.is_empty() {
        Value::String(format!("Tài khoản {text}"))
    } else {
        str_value(&catalog)
    }
}

/// Port of `reportAccounts` (`reports-core.js:23`).
pub fn report_accounts(st: Value) -> Result<Value, String> {
    let st = ordered(st);
    Ok(Value::Array(
        report_account_list(&st)?
            .into_iter()
            .map(|(code, name)| {
                let mut row = Map::new();
                js_set(&mut row, "code", Value::String(code));
                js_set(&mut row, "name", name);
                Value::Object(row)
            })
            .collect(),
    ))
}

/// Port of `reportOpeningBalance` (`reports-core.js:46`).
pub fn report_opening_balance(st: Value, acct_code: Value) -> Result<Value, String> {
    let (st, acct_code) = (ordered(st), ordered(acct_code));
    // `st.initialBalances` is read before `st.accountingStandard`, which is the property a nullish
    // `st` names in its TypeError.
    let initial_balances = get(&st, "initialBalances")?;
    let standard = get(&st, "accountingStandard")?;
    opening_balance_for_account(&initial_balances, &acct_code, &standard)
}

/// Port of `trialBalanceRows` (`reports-core.js:115`).
pub fn trial_balance_rows(st: Value) -> Result<Value, String> {
    let st = ordered(st);
    let accounts = report_account_list(&st)?;

    // One pass over every entry, so the float sums add up in source order.
    let mut moves: HashMap<&str, (f64, f64)> = accounts
        .iter()
        .map(|(code, _)| (code.as_str(), (0.0, 0.0)))
        .collect();
    // `st.vouchers.forEach` (`reports-core.js:124`) has no `|| []`, unlike line 40. Line 40 ran
    // first, so a truthy non-array has already thrown and only a falsy value reaches this read.
    let raw_vouchers = get(&st, "vouchers")?;
    let vouchers = match for_each_values(&raw_vouchers) {
        Some(items) => items,
        None if is_nullish(&raw_vouchers) => return Err(read_of(&raw_vouchers, "forEach")),
        None => return Err(type_error("st.vouchers.forEach is not a function")),
    };
    for v in vouchers {
        for e in entries_of(&v)? {
            let debit = units_str(trim(&nullish_as_empty(&get(&e, "debit")?)));
            let credit = units_str(trim(&nullish_as_empty(&get(&e, "credit")?)));
            // The source reads `e.amount` once per side; both reads see the same value.
            if let Some(m) = moves.get_mut(debit.as_str()) {
                m.0 += or0(&get(&e, "amount")?);
            }
            if let Some(m) = moves.get_mut(credit.as_str()) {
                m.1 += or0(&get(&e, "amount")?);
            }
        }
    }

    let initial_balances = get(&st, "initialBalances")?;
    let standard = get(&st, "accountingStandard")?;
    let mut rows = Vec::with_capacity(accounts.len());
    for (code, name) in &accounts {
        let opening = opening_balance_for_account(
            &initial_balances,
            &Value::String(code.clone()),
            &standard,
        )?;
        let debit_account = eq_literal(&get(&opening, "type")?, "debit");
        let balance = or0(&get(&opening, "balance")?);
        let (open_deb, open_cre) = if debit_account {
            (balance, 0.0)
        } else {
            (0.0, balance)
        };

        let (move_deb, move_cre) = moves[code.as_str()];

        let (close_deb, close_cre) = if debit_account {
            let net = open_deb + move_deb - move_cre;
            if net >= 0.0 { (net, 0.0) } else { (0.0, -net) }
        } else {
            let net = open_cre + move_cre - move_deb;
            if net >= 0.0 { (0.0, net) } else { (-net, 0.0) }
        };

        let mut row = Map::new();
        js_set(&mut row, "code", Value::String(code.clone()));
        js_set(&mut row, "name", name.clone());
        js_set(&mut row, "openDebit", num(open_deb));
        js_set(&mut row, "openCredit", num(open_cre));
        js_set(&mut row, "moveDebit", num(move_deb));
        js_set(&mut row, "moveCredit", num(move_cre));
        js_set(&mut row, "closeDebit", num(close_deb));
        js_set(&mut row, "closeCredit", num(close_cre));
        rows.push(Value::Object(row));
    }
    Ok(Value::Array(rows))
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
