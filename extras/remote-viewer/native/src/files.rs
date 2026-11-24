// ファイルの配信（Range 対応）。動画のシーク・大きな画像の分割読み込みのため、`Range: bytes=a-b` に 206 で応える

use std::path::Path;

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

/// `bytes=a-b` / `bytes=a-` / `bytes=-n` を解く。満たせなければ None（416）。複数の範囲は扱わない（先頭だけ）
pub fn parse_range(value: &str, total: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;
    if total == 0 {
        return None;
    }
    let (start, end) = if a.is_empty() {
        // 末尾の n バイト
        let n: u64 = b.parse().ok()?;
        if n == 0 {
            return None;
        }
        (total.saturating_sub(n), total - 1)
    } else {
        let start: u64 = a.parse().ok()?;
        let end = if b.is_empty() { total - 1 } else { b.parse::<u64>().ok()?.min(total - 1) };
        (start, end)
    };
    if start > end || start >= total {
        return None;
    }
    Some((start, end))
}

/// 返すときのヘッダー（Content-Type・キャッシュ・Range を受け付けること）
fn base_headers(mime: &str, cache_secs: u32) -> HeaderMap {
    let mut out = HeaderMap::new();
    out.insert(header::CONTENT_TYPE, HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    out.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    out.insert(
        header::CACHE_CONTROL,
        if cache_secs > 0 {
            HeaderValue::from_str(&format!("private, max-age={cache_secs}")).unwrap()
        } else {
            HeaderValue::from_static("private, no-cache")
        },
    );
    // 中身を推測させない（Content-Type のとおりに扱わせる）
    out.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    out
}

/// Range を読んで (状態, 先頭, 長さ) を決める。満たせなければ None（呼ぶ側が out のまま 416 を返す）
fn decide_range(headers: &HeaderMap, out: &mut HeaderMap, total: u64) -> Option<(StatusCode, u64, u64)> {
    match headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        Some(r) => match parse_range(r, total) {
            Some((s, e)) => {
                out.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {s}-{e}/{total}")).unwrap());
                Some((StatusCode::PARTIAL_CONTENT, s, e - s + 1))
            }
            None => {
                out.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes */{total}")).unwrap());
                None
            }
        },
        None => Some((StatusCode::OK, 0, total)),
    }
}

/// ファイルを返す。cache_secs > 0 なら、ブラウザに覚えさせる（中身が変わらないサムネイル・縮小版など）
pub async fn serve(path: &Path, mime: &str, headers: &HeaderMap, cache_secs: u32) -> Response {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let total = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return StatusCode::NOT_FOUND.into_response(),
    };
    let mut out = base_headers(mime, cache_secs);
    let (status, start, len) = match decide_range(headers, &mut out, total) {
        Some(v) => v,
        None => return (StatusCode::RANGE_NOT_SATISFIABLE, out).into_response(),
    };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    out.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    let stream = tokio_util::io::ReaderStream::with_capacity(file.take(len), 256 * 1024);
    (status, out, Body::from_stream(stream)).into_response()
}

/// メモリの中身を返す（ファイルと同じく Range に応える）。書庫のページを本体が中身で返したとき用（T282）
pub fn serve_bytes(bytes: Vec<u8>, mime: &str, headers: &HeaderMap, cache_secs: u32) -> Response {
    let total = bytes.len() as u64;
    let mut out = base_headers(mime, cache_secs);
    let (status, start, len) = match decide_range(headers, &mut out, total) {
        Some(v) => v,
        None => return (StatusCode::RANGE_NOT_SATISFIABLE, out).into_response(),
    };
    out.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    let body = if status == StatusCode::OK {
        bytes
    } else {
        bytes[start as usize..(start + len) as usize].to_vec()
    };
    (status, out, Body::from(body)).into_response()
}

/// 本体の配信の API（`app.archive.extractEntry` / `app.image.resized`）の結果を返す。
/// `data`（base64）があれば中身から、無ければ `path` のファイルから（T282。縮めずに済む書庫の中身は、
/// 本体がキャッシュに写さずに中身で返す）
pub async fn serve_delivered(v: &serde_json::Value, headers: &HeaderMap, cache_secs: u32) -> Response {
    let mime = v["mime"].as_str().unwrap_or("application/octet-stream");
    if let Some(data) = v["data"].as_str() {
        use base64::Engine;
        return match base64::engine::general_purpose::STANDARD.decode(data) {
            Ok(bytes) => serve_bytes(bytes, mime, headers, cache_secs),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
    }
    serve(Path::new(v["path"].as_str().unwrap_or("")), mime, headers, cache_secs).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=900-5000", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-0,5-9", 1000), Some((0, 0)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=5-1", 1000), None);
        assert_eq!(parse_range("bytes=-0", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=0-", 0), None);
    }

    #[test]
    fn bytes_with_and_without_range() {
        let mut h = HeaderMap::new();
        let r = serve_bytes(b"0123456789".to_vec(), "image/png", &h, 60);
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "10");
        h.insert(header::RANGE, HeaderValue::from_static("bytes=2-4"));
        let r = serve_bytes(b"0123456789".to_vec(), "image/png", &h, 60);
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 2-4/10");
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "3");
        h.insert(header::RANGE, HeaderValue::from_static("bytes=20-"));
        assert_eq!(serve_bytes(b"0123456789".to_vec(), "image/png", &h, 60).status(), StatusCode::RANGE_NOT_SATISFIABLE);
    }
}
