//! The Rust port of `js/core/url-security.js`. The Tauri shell compiles this file into its own crate
//! (`src-tauri/src/commands/system.rs`), so it uses only std, `serde_json` and `url`.

#![forbid(unsafe_code)]

use serde_json::{Value, json};
use url::Url;

const UPDATE_REPOSITORY_PREFIX: &str = "/btduy13/rd/releases/";
const UPDATE_ASSET_HOSTS: [&str; 2] = [
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];

/// `parseSafeUrl`: a string of 1 to 4096 UTF-16 units that `new URL` accepts, with no credentials.
fn parse_safe_url(raw_url: &Value) -> Option<Url> {
    let text = raw_url.as_str()?;
    let len = text.encode_utf16().count();
    if len == 0 || len > 4096 {
        return None;
    }
    let parsed = Url::parse(text).ok()?;
    (parsed.username().is_empty() && parsed.password().is_none()).then_some(parsed)
}

/// `hostname.toLowerCase()`: `url` already lower-cases the host of http and https URLs.
fn hostname(parsed: &Url) -> String {
    parsed.host_str().unwrap_or("").to_lowercase()
}

fn update_request_url(raw_url: &Value) -> Option<Url> {
    let parsed = parse_safe_url(raw_url)?;
    let allowed = parsed.scheme() == "https"
        && hostname(&parsed) == "github.com"
        && parsed
            .path()
            .to_lowercase()
            .starts_with(UPDATE_REPOSITORY_PREFIX);
    allowed.then_some(parsed)
}

/// Port of `isAllowedExternalUrl` (`js/core/url-security.js:18`).
pub fn is_allowed_external_url(raw_url: serde_json::Value) -> Result<serde_json::Value, String> {
    let allowed =
        parse_safe_url(&raw_url).is_some_and(|p| p.scheme() == "https" || p.scheme() == "http");
    Ok(Value::Bool(allowed))
}

/// Port of `isAllowedUpdateRequestUrl` (`js/core/url-security.js:23`).
pub fn is_allowed_update_request_url(
    raw_url: serde_json::Value,
) -> Result<serde_json::Value, String> {
    Ok(Value::Bool(update_request_url(&raw_url).is_some()))
}

/// Port of `isAllowedUpdateRedirectUrl` (`js/core/url-security.js:29`).
pub fn is_allowed_update_redirect_url(
    raw_url: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if update_request_url(&raw_url).is_some() {
        return Ok(Value::Bool(true));
    }
    let allowed = parse_safe_url(&raw_url).is_some_and(|p| {
        p.scheme() == "https" && UPDATE_ASSET_HOSTS.contains(&hostname(&p).as_str())
    });
    Ok(Value::Bool(allowed))
}

/// JS `decodeURIComponent`: every `%XX` is decoded and the bytes must be UTF-8, else `URIError`.
fn decode_uri_component(text: &str) -> Result<String, String> {
    let malformed = || "URIError: URI malformed".to_string();
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3).ok_or_else(malformed)?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| malformed())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| malformed())
}

/// Port of `parseReleaseAssetUrl` (`js/core/url-security.js:36`).
pub fn parse_release_asset_url(raw_url: serde_json::Value) -> Result<serde_json::Value, String> {
    let Some(parsed) = update_request_url(&raw_url) else {
        return Ok(Value::Null);
    };
    // /^\/btduy13\/rd\/releases\/download\/([^/]+)\/([^/]+)$/i
    let path = parsed.path();
    let prefix = "/btduy13/rd/releases/download/";
    let rest = match path.get(..prefix.len()) {
        Some(head) if head.eq_ignore_ascii_case(prefix) => &path[prefix.len()..],
        _ => return Ok(Value::Null),
    };
    match rest.split_once('/') {
        Some((tag, name)) if !tag.is_empty() && !name.is_empty() && !name.contains('/') => {
            Ok(json!({ "tag": decode_uri_component(tag)?, "name": decode_uri_component(name)? }))
        }
        _ => Ok(Value::Null),
    }
}

/// JS strict equality for values that came through JSON (`undefined` is a missing key or the marker).
fn strict_equal(a: Option<&Value>, b: &Value) -> bool {
    let undefined = json!({ "$undefined": true });
    match (a.unwrap_or(&undefined), b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (x, _) if *x == undefined => *b == undefined,
        (Value::Object(_) | Value::Array(_), _) => false,
        (x, y) => x == y,
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// JS `String(value)` as far as the digest test can tell: only a string or an array that joins to one
/// can start with "sha256:", so numbers, booleans and objects keep any text that cannot. A null at the
/// top was already dropped as falsy; inside an array it prints as "".
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(js_string).collect::<Vec<_>>().join(","),
        other => other.to_string(),
    }
}

/// Port of `expectedSha256FromRelease` (`js/core/url-security.js:43`).
pub fn expected_sha256_from_release(
    release: serde_json::Value,
    asset_name: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let assets = match release.get("assets") {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
    };
    let asset = assets
        .iter()
        .find(|a| truthy(a) && strict_equal(a.get("name"), &asset_name));
    let digest = asset
        .and_then(|a| a.get("digest"))
        .filter(|d| truthy(d))
        .map(js_string)
        .unwrap_or_default();
    // /^sha256:([a-f0-9]{64})$/i
    let hex = match digest.get(..7) {
        Some(head) if head.eq_ignore_ascii_case("sha256:") => &digest[7..],
        _ => return Ok(Value::Null),
    };
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(Value::String(hex.to_ascii_lowercase()))
    } else {
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allows_external(url: &str) -> bool {
        is_allowed_external_url(json!(url)) == Ok(json!(true))
    }

    #[test]
    fn external_links_allow_only_web_protocols_without_credentials() {
        assert!(allows_external("https://abc.supabase.co/rest/v1/x"));
        assert!(allows_external(
            "https://img.vietqr.io/image/970436-1-compact2.png"
        ));
        assert!(allows_external("http:example.com"));
        assert!(!allows_external("file:///C:/Windows/System32/calc.exe"));
        assert!(!allows_external("javascript:alert(1)"));
        assert!(!allows_external("https://user:pass@example.com"));
        assert!(!allows_external(""));
        assert!(!allows_external(&format!(
            "https://e.vn/{}",
            "a".repeat(4096)
        )));
        assert_eq!(is_allowed_external_url(json!(7)), Ok(json!(false)));
    }

    #[test]
    fn update_urls_stay_on_the_repository_and_asset_hosts() {
        let request = json!("https://GitHub.com/btduy13/RD/releases/download/v1/a.exe");
        assert_eq!(
            is_allowed_update_request_url(request.clone()),
            Ok(json!(true))
        );
        assert_eq!(
            is_allowed_update_redirect_url(json!("https://objects.githubusercontent.com/x")),
            Ok(json!(true))
        );
        assert_eq!(
            is_allowed_update_redirect_url(json!("http://objects.githubusercontent.com/x")),
            Ok(json!(false))
        );
        assert_eq!(
            parse_release_asset_url(request),
            Ok(json!({ "tag": "v1", "name": "a.exe" }))
        );
        assert_eq!(
            parse_release_asset_url(json!(
                "https://github.com/btduy13/rd/releases/download/%E0%A4%A/x"
            )),
            Err("URIError: URI malformed".to_string())
        );
        assert_eq!(
            parse_release_asset_url(json!(
                "https://github.com/btduy13/rd/releases/download/v1/a/b"
            )),
            Ok(Value::Null)
        );
    }

    #[test]
    fn release_digest_is_the_first_matching_asset() {
        let hex = "AB".repeat(32);
        let release = json!({ "assets": [null, { "name": "a", "digest": format!("SHA256:{hex}") }, { "name": "a" }] });
        assert_eq!(
            expected_sha256_from_release(release, json!("a")),
            Ok(json!("ab".repeat(32)))
        );
        let as_array = json!({ "assets": [{ "name": "a", "digest": [format!("sha256:{hex}")] }] });
        assert_eq!(
            expected_sha256_from_release(as_array, json!("a")),
            Ok(json!("ab".repeat(32)))
        );
        assert_eq!(
            expected_sha256_from_release(
                json!({ "assets": [{ "name": "a", "digest": 7 }] }),
                json!("a")
            ),
            Ok(Value::Null)
        );
        assert_eq!(
            expected_sha256_from_release(Value::Null, json!("a")),
            Ok(Value::Null)
        );
    }
}
