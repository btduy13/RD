//! The Rust port of `js/core/backup-store.js`. The Tauri shell compiles this file into its own crate
//! (`src-tauri/src/commands/files.rs`), so it uses only std, `serde_json`, `chrono` and `getrandom`.
//! Values arrive as JS passes them: `undefined` is
//! `{"$undefined": true}`, a string with a lone surrogate is `{"$utf16": [...]}` and a Date is
//! `{"$date": "<ISO>"}`.

#![forbid(unsafe_code)]

#[path = "port/pinned.rs"]
mod pinned;

use chrono::{DateTime, Datelike, FixedOffset, Local, Timelike, Utc};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::Path;

const DEFAULT_MAX_BACKUP_BYTES: f64 = 512.0 * 1024.0 * 1024.0;

fn is_undefined(value: &Value) -> bool {
    *value == json!({ "$undefined": true })
}

fn marker<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.as_object().filter(|o| o.len() == 1)?.get(key)
}

fn string_units(value: &Value) -> Option<Vec<u16>> {
    if let Value::String(s) = value {
        return Some(s.encode_utf16().collect());
    }
    let units = marker(value, "$utf16")?.as_array()?;
    units.iter().map(|u| u.as_u64().and_then(|u| u16::try_from(u).ok())).collect()
}

/// A JS number as the bindings carry it: NaN, the infinities and -0 as `{"$num": ...}`.
fn number(n: f64) -> Value {
    if n.is_nan() || n.is_infinite() || (n == 0.0 && n.is_sign_negative()) {
        let name = if n.is_nan() {
            "NaN"
        } else if n == 0.0 {
            "-0"
        } else if n > 0.0 {
            "Infinity"
        } else {
            "-Infinity"
        };
        return json!({ "$num": name });
    }
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 { Value::from(n as i64) } else { Value::from(n) }
}

/// JS `StringToNumber`: trimmed decimal, `Infinity` or 0x/0o/0b literals; "" is 0; anything else NaN.
fn string_to_number(text: &str) -> f64 {
    let t = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let radix = [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)];
    if let Some((digits, base)) = radix.iter().find_map(|(p, b)| t.strip_prefix(p).map(|d| (d, *b))) {
        return u128::from_str_radix(digits, base).map_or(f64::NAN, |v| v as f64);
    }
    let unsigned = t.strip_prefix(['+', '-']).unwrap_or(t);
    let decimal = unsigned.bytes().any(|b| b.is_ascii_digit())
        && unsigned.bytes().all(|b| b.is_ascii_digit() || b"eE.+-".contains(&b));
    match unsigned {
        _ if t.is_empty() => 0.0,
        "Infinity" if t.starts_with('-') => f64::NEG_INFINITY,
        "Infinity" => f64::INFINITY,
        _ if decimal => t.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// JS `String(value)` for what `Array.prototype.join` and relational comparison print.
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(js_string).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        other => other.to_string(),
    }
}

/// The number JS compares with in `byteLength > maxBytes`.
fn to_number(value: &Value) -> f64 {
    match (value, marker(value, "$num").and_then(Value::as_str)) {
        (Value::Null, _) => 0.0,
        (Value::Bool(b), _) => f64::from(u8::from(*b)),
        (Value::Number(n), _) => n.as_f64().unwrap_or(f64::NAN),
        (Value::String(_) | Value::Array(_), _) => string_to_number(&js_string(value)),
        (_, Some("Infinity")) => f64::INFINITY,
        (_, Some("-Infinity")) => f64::NEG_INFINITY,
        (_, Some("-0")) => -0.0,
        _ => f64::NAN,
    }
}

/// `options.<key>` with `options = {}` as the default: null throws as JS does, primitives have no keys.
fn option(options: &Value, key: &str) -> Result<Value, String> {
    match options {
        Value::Null => Err(format!("TypeError: Cannot read properties of null (reading '{key}')")),
        Value::Object(o) if !is_undefined(options) => {
            Ok(o.get(key).cloned().unwrap_or_else(|| json!({ "$undefined": true })))
        }
        _ => Ok(json!({ "$undefined": true })),
    }
}

/// The message JS keeps in `error.message`: the error without its class.
pub(crate) fn js_error_message(error: &str) -> &str {
    ["TypeError: ", "SyntaxError: ", "RangeError: ", "URIError: "]
        .iter()
        .find_map(|c| error.strip_prefix(c))
        .unwrap_or(error)
}

/// V8's `JSON.parse` over UTF-16 units: the values it builds (every number a double, lone surrogates
/// kept, array-index keys first) and the messages it throws.
struct Parser<'a> {
    s: &'a [u16],
    i: usize,
}

impl Parser<'_> {
    fn at(&self) -> Option<u8> {
        self.s.get(self.i).map(|&u| u8::try_from(u).unwrap_or(0xFF))
    }

    fn fail<T>(&self, message: Option<&str>) -> Result<T, String> {
        let (s, at) = (self.s, self.i);
        let lines =
            s[..at].iter().enumerate().filter(|&(k, &c)| c == 0x0A || (c == 0x0D && s.get(k + 1) != Some(&0x0A)));
        let line_start = lines.clone().next_back().map_or(0, |(k, _)| k + 1);
        let place = format!("at position {at} (line {} column {})", lines.count() + 1, at - line_start + 1);
        let whole = String::from_utf16_lossy(s);
        let text = match (message, self.at()) {
            (Some(m), _) => format!("{m}{} {place}", if m.ends_with("JSON") { "" } else { " in JSON" }),
            (None, None) => "Unexpected end of JSON input".into(),
            (None, Some(b'"')) => format!("Unexpected string in JSON {place}"),
            (None, Some(b'-' | b'0'..=b'9')) => format!("Unexpected number in JSON {place}"),
            _ if ["[object Object]", "undefined", "Infinity", "NaN"].contains(&whole.as_str()) => {
                format!("\"{whole}\" is not valid JSON")
            }
            _ => {
                let len = s.len();
                let (from, to, pre, post) = match at {
                    _ if len <= 20 => (0, len, "", ""),
                    _ if at < 10 => (0, at + 10, "", "..."),
                    _ if at < len - 10 => (at - 10, at + 10, "...", "..."),
                    _ => (at - 10, len, "...", ""),
                };
                let (token, context) = (String::from_utf16_lossy(&s[at..=at]), String::from_utf16_lossy(&s[from..to]));
                format!("Unexpected token '{token}', {pre}\"{context}\"{post} is not valid JSON")
            }
        };
        Err(format!("SyntaxError: {text}"))
    }

    fn ws(&mut self) {
        while matches!(self.at(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }

    fn digits(&mut self, message: &str) -> Result<(), String> {
        if !self.at().is_some_and(|b| b.is_ascii_digit()) {
            return self.fail(Some(message));
        }
        while self.at().is_some_and(|b| b.is_ascii_digit()) {
            self.i += 1;
        }
        Ok(())
    }

    /// One value, without recursion. Arrays and objects not yet closed wait on `open`, each object's next key
    /// on `keys`, so depth costs heap rather than stack, as in V8. The caller discards what is left on `open`.
    fn nest(&mut self, open: &mut Vec<Value>, keys: &mut Vec<String>) -> Result<Value, String> {
        loop {
            self.ws();
            let mut value = match self.at() {
                Some(bracket @ (b'[' | b'{')) => {
                    self.i += 1;
                    self.ws();
                    open.push(if bracket == b'[' { json!([]) } else { json!({}) });
                    // `]` and `}` come two code points after `[` and `{`.
                    if self.at() != Some(bracket + 2) {
                        if bracket == b'{' {
                            keys.push(self.key("Expected property name or '}'")?);
                        }
                        continue;
                    }
                    self.i += 1;
                    open.pop().unwrap_or_default()
                }
                Some(b'"') => self
                    .string()
                    .map(|u| String::from_utf16(&u).map_or_else(|_| json!({ "$utf16": u }), Value::String))?,
                Some(b't') => self.word("true", Value::Bool(true))?,
                Some(b'f') => self.word("false", Value::Bool(false))?,
                Some(b'n') => self.word("null", Value::Null)?,
                Some(b'-' | b'0'..=b'9') => self.number()?,
                _ => return self.fail(None),
            };
            loop {
                self.ws();
                let Some(container) = open.last_mut() else { return Ok(value) };
                let close = if container.is_array() { b']' } else { b'}' };
                match container {
                    Value::Array(items) => items.push(value),
                    // Like V8, a repeated key keeps its first place and takes the last value.
                    object => object[keys.pop().unwrap_or_default()] = value,
                }
                match self.at() {
                    Some(b',') => {
                        self.i += 1;
                        self.ws();
                        if close == b'}' {
                            keys.push(self.key("Expected double-quoted property name")?);
                        }
                        break;
                    }
                    Some(b) if b == close => self.i += 1,
                    _ if close == b']' => return self.fail(Some("Expected ',' or ']' after array element")),
                    _ => return self.fail(Some("Expected ',' or '}' after property value")),
                }
                value = open.pop().unwrap_or_default();
                if let Value::Object(entries) = &mut value {
                    // V8's key order: array-index keys first and ascending, then the rest as they came.
                    let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k);
                    let mut sorted: Vec<_> = std::mem::take(entries).into_iter().collect();
                    sorted.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
                    *entries = sorted.into_iter().collect();
                }
            }
        }
    }

    /// A property name and its colon.
    fn key(&mut self, missing: &str) -> Result<String, String> {
        if self.at() != Some(b'"') {
            return self.fail(Some(missing));
        }
        let key = String::from_utf16_lossy(&self.string()?);
        self.ws();
        if self.at() != Some(b':') {
            return self.fail(Some("Expected ':' after property name"));
        }
        self.i += 1;
        Ok(key)
    }

    fn word(&mut self, word: &str, value: Value) -> Result<Value, String> {
        for expected in word.bytes() {
            if self.at() != Some(expected) {
                return self.fail(None);
            }
            self.i += 1;
        }
        Ok(value)
    }

    fn number(&mut self) -> Result<Value, String> {
        let start = self.i;
        if self.at() == Some(b'-') {
            self.i += 1;
            if !self.at().is_some_and(|b| b.is_ascii_digit()) {
                return self.fail(Some("No number after minus sign"));
            }
        }
        if self.at() == Some(b'0') {
            self.i += 1;
            if self.at().is_some_and(|b| b.is_ascii_digit()) {
                return self.fail(None);
            }
        } else {
            self.digits("")?;
        }
        if self.at() == Some(b'.') {
            self.i += 1;
            self.digits("Unterminated fractional number")?;
        }
        if matches!(self.at(), Some(b'e' | b'E')) {
            self.i += 1;
            self.i += usize::from(matches!(self.at(), Some(b'+' | b'-')));
            self.digits("Exponent part is missing a number")?;
        }
        Ok(number(String::from_utf16_lossy(&self.s[start..self.i]).parse().unwrap_or(f64::NAN)))
    }

    fn string(&mut self) -> Result<Vec<u16>, String> {
        self.i += 1;
        let mut out = Vec::new();
        loop {
            let Some(&unit) = self.s.get(self.i) else {
                return self.fail(Some("Unterminated string"));
            };
            match unit {
                0x22 => break,
                0x00..=0x1F => return self.fail(Some("Bad control character in string literal")),
                0x5C => {
                    self.i += 1;
                    match self.at() {
                        None => return self.fail(None),
                        Some(b'u') => {
                            let mut code = 0u16;
                            for _ in 0..4 {
                                self.i += 1;
                                let Some(digit) = self.at().and_then(|b| char::from(b).to_digit(16)) else {
                                    return self.fail(Some("Bad Unicode escape"));
                                };
                                code = code * 16 + u16::try_from(digit).unwrap_or(0);
                            }
                            out.push(code);
                        }
                        Some(c) => match b"\"\\/bfnrt".iter().position(|&e| e == c) {
                            Some(k) => out.push([0x22, 0x5C, 0x2F, 8, 0x0C, 0x0A, 0x0D, 9][k]),
                            None => return self.fail(Some("Bad escaped character")),
                        },
                    }
                }
                other => out.push(other),
            }
            self.i += 1;
        }
        self.i += 1;
        Ok(out)
    }
}

/// Drops a parsed tree without recursion. serde_json's own Drop recurses once per level, which overflows
/// the stack on a backup nested 100,000 deep.
fn discard(value: Value) {
    let mut rest = vec![value];
    while let Some(mut value) = rest.pop() {
        rest.extend(value.as_array_mut().map(std::mem::take).unwrap_or_default());
        rest.extend(value.as_object_mut().map(std::mem::take).into_iter().flatten().map(|(_, v)| v));
    }
}

fn validate(json_data: &Value, max_bytes: &Value) -> Result<Value, String> {
    let units = string_units(json_data).ok_or("TypeError: Backup data must be a JSON string.")?;
    let max = if is_undefined(max_bytes) { DEFAULT_MAX_BACKUP_BYTES } else { to_number(max_bytes) };
    // Buffer.byteLength writes a lone surrogate as U+FFFD, three bytes.
    let bytes: usize = char::decode_utf16(units.iter().copied()).map(|c| c.map_or(3, char::len_utf8)).sum();
    if bytes as f64 > max {
        return Err("Backup data is too large.".into());
    }
    let (mut parser, mut open) = (Parser { s: &units, i: 0 }, Vec::new());
    let parsed = parser.nest(&mut open, &mut Vec::new());
    discard(Value::Array(open));
    // A top-level `{"$num": ...}` is a number, not an object.
    let object = units.iter().find(|u| !matches!(u, 0x20 | 0x09 | 0x0A | 0x0D)) == Some(&0x7B);
    if parser.i == units.len() && object {
        return parsed;
    }
    discard(parsed?);
    if parser.i != units.len() {
        return parser.fail(Some("Unexpected non-whitespace character after JSON"));
    }
    Err("Backup data must contain a JSON object.".into())
}

/// The local time JS reads with getHours() and friends. Node follows `TZ`, which rust-anything sets
/// to UTC while it records and diffs; chrono's `Local` ignores `TZ` on Windows, so read it here.
fn local_time(ms: i64) -> Option<DateTime<FixedOffset>> {
    let utc = DateTime::<Utc>::from_timestamp_millis(ms)?;
    let forced_utc = std::env::var("TZ").is_ok_and(|tz| matches!(tz.as_str(), "UTC" | "Etc/UTC" | "GMT"));
    Some(if forced_utc { utc.fixed_offset() } else { utc.with_timezone(&Local).fixed_offset() })
}

fn timestamp(now: &Value) -> Result<String, String> {
    let ms = match now {
        _ if is_undefined(now) => pinned::now_ms() as i64,
        Value::Null => {
            return Err("TypeError: Cannot read properties of null (reading 'getFullYear')".into());
        }
        date => marker(date, "$date")
            .and_then(Value::as_str)
            .and_then(|iso| DateTime::parse_from_rfc3339(iso).ok())
            .map(|d| d.timestamp_millis())
            .ok_or("TypeError: now.getFullYear is not a function")?,
    };
    let t = local_time(ms).ok_or("RangeError: Invalid time value")?;
    let (date, time) =
        ((t.year(), t.month(), t.day()), (t.hour(), t.minute(), t.second(), t.timestamp_subsec_millis()));
    Ok(format!("{}{:02}{:02}_{:02}{:02}{:02}_{:03}", date.0, date.1, date.2, time.0, time.1, time.2, time.3))
}

/// Port of `makeBackupTimestamp` (`js/core/backup-store.js:24`).
pub fn make_backup_timestamp(now: serde_json::Value) -> Result<serde_json::Value, String> {
    timestamp(&now).map(Value::String)
}

/// Port of `validateSerializedState` (`js/core/backup-store.js:9`). Drop a deeply nested result with `discard`.
pub fn validate_serialized_state(
    json_data: serde_json::Value,
    max_bytes: serde_json::Value,
) -> Result<serde_json::Value, String> {
    validate(&json_data, &max_bytes)
}

/// How Node's ERR_INVALID_ARG_TYPE describes a value that is not a path.
fn received(value: &Value) -> String {
    let separated = |digits: String| {
        let (sign, mut rest) = digits.split_at(usize::from(digits.starts_with('-')));
        let mut groups = Vec::new();
        while rest.len() >= 4 {
            groups.insert(0, &rest[rest.len() - 3..]);
            rest = &rest[..rest.len() - 3];
        }
        groups.insert(0, rest);
        format!("{sign}{}", groups.join("_"))
    };
    match (value, marker(value, "$num").and_then(Value::as_str)) {
        _ if is_undefined(value) => "undefined".into(),
        (Value::Null, _) => "null".into(),
        (Value::Bool(b), _) => format!("type boolean ({b})"),
        (Value::Number(n), _) => format!("type number ({})", separated(n.to_string())),
        (_, Some(special)) => format!("type number ({special})"),
        (Value::Array(_), _) => "an instance of Array".into(),
        _ if marker(value, "$date").is_some() => "an instance of Date".into(),
        _ => "an instance of Object".into(),
    }
}

/// `fs.mkdirSync(dir, { recursive: true })` for the values JS can pass.
fn make_dir(backup_dir: &Value) -> Result<&str, String> {
    let type_error = "TypeError: The \"path\" argument must be of type string or an instance of Buffer or URL.";
    match backup_dir.as_str() {
        None => Err(format!("{type_error} Received {}", received(backup_dir))),
        Some(dir) if dir.contains('\0') => {
            let escaped: String =
                dir.chars().map(|c| if c < ' ' { format!("\\x{:02X}", u32::from(c)) } else { c.into() }).collect();
            Err(format!(
                "TypeError: The argument 'path' must be a string, Uint8Array, or URL without null bytes. Received '{escaped}'"
            ))
        }
        Some("") => Err("ENOENT: no such file or directory, mkdir ''".into()),
        Some(dir) => fs::create_dir_all(dir).map(|()| dir).map_err(|e| e.to_string()),
    }
}

/// Port of `writeJsonBackup` (`js/core/backup-store.js:31`).
pub fn write_json_backup(
    backup_dir: serde_json::Value,
    json_data: serde_json::Value,
    options: serde_json::Value,
) -> Result<serde_json::Value, String> {
    validate(&json_data, &option(&options, "maxBytes")?).map(discard)?;
    let dir = Path::new(make_dir(&backup_dir)?);
    let stamp = timestamp(&option(&options, "now")?)?;
    let mut suffix = [0u8; 4];
    getrandom::fill(&mut suffix).map_err(|e| e.to_string())?;
    let filename = format!("RD_Backup_{stamp}_{:08x}.json", u32::from_be_bytes(suffix));
    let backup_path = dir.join(&filename);
    let temp_path = dir.join(format!(".{filename}.{}.tmp", std::process::id()));
    let text = String::from_utf16_lossy(&string_units(&json_data).unwrap_or_default());
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .and_then(|mut f| f.write_all(text.as_bytes()))
        .and_then(|()| fs::rename(&temp_path, &backup_path));
    if let Err(error) = written {
        let _ = fs::remove_file(&temp_path);
        return Err(error.to_string());
    }
    Ok(Value::String(backup_path.display().to_string()))
}

/// Port of `listJsonBackupsNewestFirst` (`js/core/backup-store.js:52`).
pub fn list_json_backups_newest_first(backup_dir: serde_json::Value) -> Result<serde_json::Value, String> {
    let Some(dir) = backup_dir.as_str().filter(|d| fs::metadata(d).is_ok()) else {
        return Ok(json!([]));
    };
    let mut files = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let name = entry.map_err(|e| e.to_string())?.file_name().to_string_lossy().into_owned();
        if name.starts_with("RD_Backup_") && name.ends_with(".json") {
            let modified =
                fs::metadata(Path::new(dir).join(&name)).and_then(|m| m.modified()).map_err(|e| e.to_string())?;
            let time = modified.duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
            files.push((name, time));
        }
    }
    files.sort_by(|a, b| b.1.total_cmp(&a.1));
    Ok(files.into_iter().map(|(name, time)| json!({ "name": name, "time": number(time) })).collect())
}

/// Port of `readLatestValidJsonBackup` (`js/core/backup-store.js:63`).
pub fn read_latest_valid_json_backup(
    backup_dir: serde_json::Value,
    options: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut invalid_files = Vec::new();
    for file in list_json_backups_newest_first(backup_dir.clone())?.as_array().into_iter().flatten() {
        let name = file["name"].as_str().unwrap_or_default();
        let path = Path::new(backup_dir.as_str().unwrap_or_default()).join(name);
        let attempt = fs::read(&path).map_err(|e| e.to_string()).and_then(|bytes| {
            let data = Value::String(String::from_utf8_lossy(&bytes).into_owned());
            validate(&data, &option(&options, "maxBytes")?).map(discard).map(|()| data)
        });
        match attempt {
            Ok(data) => {
                return Ok(json!({ "ok": true, "data": data, "filename": name, "invalidFiles": invalid_files }));
            }
            Err(error) => invalid_files.push(json!({ "filename": name, "error": js_error_message(&error) })),
        }
    }
    let error =
        if invalid_files.is_empty() { "No backup file is available." } else { "No valid JSON backup is available." };
    Ok(json!({ "ok": false, "error": error, "invalidFiles": invalid_files }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn undefined() -> Value {
        json!({ "$undefined": true })
    }

    fn parse_error(text: &str) -> String {
        validate_serialized_state(json!(text), undefined()).err().unwrap_or_default()
    }

    #[test]
    fn validation_follows_json_parse_and_the_byte_limit() {
        let parsed = validate_serialized_state(json!(r#"{"b":1,"2":[1.5,-0],"a":"ệ","a":"x"}"#), undefined());
        assert_eq!(parsed, Ok(json!({ "2": [1.5, { "$num": "-0" }], "b": 1, "a": "x" })));
        let lone = validate_serialized_state(json!(r#"{"s":"\ud800"}"#), json!(100));
        assert_eq!(lone, Ok(json!({ "s": { "$utf16": [0xD800] } })));
        assert_eq!(parse_error("[]"), "Backup data must contain a JSON object.");
        assert_eq!(parse_error("1e400"), "Backup data must contain a JSON object.");
        let not_text = validate_serialized_state(json!(7), undefined());
        assert_eq!(not_text, Err("TypeError: Backup data must be a JSON string.".into()));
        for (limit, ok) in [
            (json!(10), false),
            (json!(" 0x1 "), false),
            (Value::Null, false),
            (json!("abc"), true),
            (json!([11]), true),
        ] {
            assert_eq!(validate_serialized_state(json!(r#"{"a":"ệ"}"#), limit.clone()).is_ok(), ok, "{limit}");
        }
        let v8 = [
            ("", "Unexpected end of JSON input"),
            ("{", "Expected property name or '}' in JSON at position 1 (line 1 column 2)"),
            ("{\"a\":1,}", "Expected double-quoted property name in JSON at position 7 (line 1 column 8)"),
            ("{\"a\" 1}", "Expected ':' after property name in JSON at position 5 (line 1 column 6)"),
            ("{\"a\":1 2}", "Expected ',' or '}' after property value in JSON at position 7 (line 1 column 8)"),
            ("[1 2]", "Expected ',' or ']' after array element in JSON at position 3 (line 1 column 4)"),
            ("{\"a\":1}\n\nx", "Unexpected non-whitespace character after JSON at position 9 (line 3 column 1)"),
            ("\"abc", "Unterminated string in JSON at position 4 (line 1 column 5)"),
            ("\"\\x\"", "Bad escaped character in JSON at position 2 (line 1 column 3)"),
            ("\"\\u12g4\"", "Bad Unicode escape in JSON at position 5 (line 1 column 6)"),
            ("\"\u{1}\"", "Bad control character in string literal in JSON at position 1 (line 1 column 2)"),
            ("-x", "No number after minus sign in JSON at position 1 (line 1 column 2)"),
            ("1.", "Unterminated fractional number in JSON at position 2 (line 1 column 3)"),
            ("1e+", "Exponent part is missing a number in JSON at position 3 (line 1 column 4)"),
            ("[01]", "Unexpected number in JSON at position 2 (line 1 column 3)"),
            ("[t\"]", "Unexpected string in JSON at position 2 (line 1 column 3)"),
            ("NaN", "\"NaN\" is not valid JSON"),
            ("\u{feff}{}", "Unexpected token '\u{feff}', \"\u{feff}{}\" is not valid JSON"),
            ("abcdefghijklmnopqrstuvwxyz", "Unexpected token 'a', \"abcdefghij\"... is not valid JSON"),
            (
                "[[[[[[[[[[[[[[[[[[[[x]]]]]]]]]]",
                "Unexpected token 'x', ...\"[[[[[[[[[[x]]]]]]]]]\"... is not valid JSON",
            ),
            ("{\"aaaaaaaaaaaaaaaa\":1,\"b\":x}", "Unexpected token 'x', ...\"aa\":1,\"b\":x}\" is not valid JSON"),
        ];
        for (text, message) in v8 {
            assert_eq!(parse_error(text), format!("SyntaxError: {message}"), "{text:?}");
        }
    }

    #[test]
    fn timestamps_use_the_date_given_or_the_clock() {
        let ms = DateTime::parse_from_rfc3339("2026-07-12T12:00:00.000Z").map_or(0, |d| d.timestamp_millis());
        let local = local_time(ms).map(|t| t.format("%Y%m%d_%H%M%S_000").to_string());
        assert_eq!(make_backup_timestamp(json!({ "$date": "2026-07-12T12:00:00.000Z" })), Ok(Value::from(local)));
        assert_eq!(make_backup_timestamp(undefined()).map(|s| s.as_str().map(str::len)), Ok(Some(19)));
        assert!(make_backup_timestamp(Value::Null).is_err_and(|e| e.contains("null")));
        assert!(make_backup_timestamp(json!(5)).is_err_and(|e| e.contains("not a function")));
    }

    #[test]
    fn backups_are_written_atomically_and_read_newest_valid_first() {
        let path = std::env::temp_dir().join(format!("rd-backup-port-{}", std::process::id()));
        let dir = Value::String(path.display().to_string());
        let first = write_json_backup(dir.clone(), json!(r#"{"vouchers":[{"id":"BH1"}]}"#), undefined());
        let second = write_json_backup(dir.clone(), json!(r#"{"vouchers":[{"id":"BH2"}]}"#), json!("x"));
        assert_ne!(first, second, "same-millisecond backups must not overwrite each other");
        assert!(first.is_ok_and(|p| p.as_str().is_some_and(|p| p.contains("RD_Backup_") && p.ends_with(".json"))));
        let entries = fs::read_dir(&path).into_iter().flatten().flatten();
        let names: Vec<String> = entries.map(|e| e.file_name().to_string_lossy().into()).collect();
        assert_eq!(names.len(), 2);
        assert!(names.iter().all(|n| !n.ends_with(".tmp")), "temp files are renamed");

        let bad = "RD_Backup_99999999_999999_999_deadbeef.json";
        let future = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        let planted =
            fs::write(path.join(bad), "[]").and_then(|()| fs::File::options().write(true).open(path.join(bad)));
        assert!(planted.and_then(|f| f.set_modified(future)).is_ok());
        assert_eq!(list_json_backups_newest_first(dir.clone()).unwrap_or_default()[0]["name"], bad);
        let latest = read_latest_valid_json_backup(dir.clone(), json!({})).unwrap_or_default();
        assert_eq!(latest["ok"], true);
        assert_eq!(
            latest["invalidFiles"],
            json!([{ "filename": bad, "error": "Backup data must contain a JSON object." }])
        );
        let null_options = read_latest_valid_json_backup(dir.clone(), Value::Null).unwrap_or_default();
        assert_eq!(null_options["error"], "No valid JSON backup is available.");
        assert_eq!(null_options["invalidFiles"][0]["error"], "Cannot read properties of null (reading 'maxBytes')");
        let null_write = write_json_backup(dir.clone(), json!("{}"), Value::Null);
        assert_eq!(null_write, Err("TypeError: Cannot read properties of null (reading 'maxBytes')".into()));
        let _ = fs::remove_dir_all(&path);
        let empty = json!({ "ok": false, "error": "No backup file is available.", "invalidFiles": [] });
        assert_eq!(read_latest_valid_json_backup(dir, json!({})), Ok(empty));
        let no_dir = write_json_backup(json!(""), json!("{}"), json!({}));
        assert_eq!(no_dir, Err("ENOENT: no such file or directory, mkdir ''".into()));
        assert_eq!(js_error_message("TypeError: x"), "x");
    }
}
