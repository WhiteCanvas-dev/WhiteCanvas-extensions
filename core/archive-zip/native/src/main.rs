// archive-zip Native Runtime エントリ（ハイブリッド Extension のネイティブ側）。
//
// stdin から 1 行 1 JSON-RPC 2.0 リクエストを読み、stdout へ 1 行 1 レスポンスを返す
// （コアの extension.rs::NativeRuntime::call と対になるプロトコル。LSP 方式）。
// UI 側（右クリックメニュー「バーチャル展開...」の登録）は同じ Extension の
// plugins/main.js（JS Runtime）が担う。こちらは ZIP/CBZ の読み取り処理のみを担当する。

use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Write};
use std::sync::{Arc, Mutex};
use std::thread;
use std::path::Path;

fn main() {
    let stdin = io::stdin();
    // 応答の書き込みは 1 行単位で直列化する（複数スレッドから書くため）
    let stdout: Arc<Mutex<io::Stdout>> = Arc::new(Mutex::new(io::stdout()));

    // T118: リクエストごとにスレッドを立てて並列に処理する。コアは応答を `id` で対応付けるので
    // 順序は問わない（listEntries / readEntry は読み取り専用で共有状態を持たない）。
    // 同時リクエスト数はコア側のキュー並列数（サムネ 4 ワーカー等）で自然に抑えられる。
    let mut workers: Vec<thread::JoinHandle<()>> = Vec::new();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[archive-zip] JSON parse error: {e}");
                continue;
            }
        };

        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let params = req.get("params").cloned().unwrap_or(Value::Null);

        match method.as_str() {
            "initialize" => write_response(&stdout, &ok_response(id, json!({ "ok": true, "parallel": true }))),
            "shutdown" => {
                // 処理中のリクエストを待ってから応答して終了する
                for w in workers.drain(..) {
                    let _ = w.join();
                }
                write_response(&stdout, &ok_response(id, json!({ "ok": true })));
                break;
            }
            _ => {
                workers.retain(|w| !w.is_finished());
                let stdout = stdout.clone();
                workers.push(thread::spawn(move || {
                    let response = match method.as_str() {
                        "archive/listEntries" => match handle_list_entries(&params) {
                            Ok(v) => ok_response(id, v),
                            Err(e) => err_response(id, &e),
                        },
                        "archive/readEntry" => match handle_read_entry(&params) {
                            Ok(v) => ok_response(id, v),
                            Err(e) => err_response(id, &e),
                        },
                        other => err_response(id, &format!("未対応のメソッド: {other}")),
                    };
                    write_response(&stdout, &response);
                }));
            }
        }
    }
}

fn write_response(stdout: &Mutex<io::Stdout>, resp: &Value) {
    let mut line = serde_json::to_string(resp).unwrap_or_default();
    line.push('\n');
    let mut out = stdout.lock().unwrap_or_else(|e| e.into_inner());
    let _ = out.write_all(line.as_bytes());
    let _ = out.flush();
}

fn ok_response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err_response(id: Value, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } })
}

// コアの archive::ArchiveEntry と同じ JSON 形状（entryPath/size/mediaType/hasImage/hasVideo）
#[derive(serde::Serialize)]
struct ArchiveEntryOut {
    #[serde(rename = "entryPath")]
    entry_path: String,
    size: i64,
    #[serde(rename = "mediaType")]
    media_type: String,
    #[serde(rename = "hasImage")]
    has_image: bool,
    #[serde(rename = "hasVideo")]
    has_video: bool,
}

const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff"];
const VIDEO_EXTS: &[&str] = &["mp4", "mov", "avi", "mkv", "webm"];

fn classify(entry_path: &str) -> Option<&'static str> {
    let ext = Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        Some("image")
    } else if VIDEO_EXTS.contains(&ext.as_str()) {
        Some("video")
    } else {
        None
    }
}

/// zip を開く。読むのは末尾の目録（セントラルディレクトリ）だけで、エントリの本体には触れない。
/// 目録は数十バイトずつの読み込みの連続なので、まとめて読む
fn open_archive(path: &str) -> Result<zip::ZipArchive<BufReader<File>>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    zip::ZipArchive::new(BufReader::with_capacity(64 * 1024, file)).map_err(|e| e.to_string())
}

fn handle_list_entries(params: &Value) -> Result<Value, String> {
    let path = params.get("path").and_then(|v| v.as_str()).ok_or("path が必要です")?;
    let archive = open_archive(path)?;

    let mut out = Vec::new();
    for i in 0..archive.len() {
        // by_index_data は目録から読み済みの情報を返すだけで、ファイルを読まない。
        // by_index はエントリごとに本体の手前までシークするので、一覧には使わない（T216）
        let entry = archive.by_index_data(i).map_err(|e| e.to_string())?;
        // パスワード付きのエントリは読めない（パスワードの入力は未対応）。読めないエントリを一覧に出すと、
        // 展開した子がどれもサムネイルを作れなくなるので、zip ごと断る（以前の版と同じ動きとエラー文）
        if entry.encrypted() {
            return Err("unsupported Zip archive: Password required to decrypt file".to_string());
        }
        if entry.is_dir() {
            continue;
        }
        let entry_path = match entry.name() {
            Ok(name) => name.into_owned(),
            Err(e) => {
                // 名前を文字にできないエントリは、あとから名前で読めないので一覧に出さない
                eprintln!("[archive-zip] エントリ {i} の名前を読めません: {e}");
                continue;
            }
        };
        let size = entry.size() as i64;

        // macOS メタファイルをスキップ（コアの旧実装と同じ扱い）
        if entry_path.starts_with("__MACOSX/") || entry_path.ends_with("/.DS_Store") || entry_path == ".DS_Store" {
            continue;
        }
        let Some(media_type) = classify(&entry_path) else { continue };
        out.push(ArchiveEntryOut {
            entry_path,
            size,
            media_type: media_type.to_string(),
            has_image: media_type == "image",
            has_video: media_type == "video",
        });
    }
    serde_json::to_value(out).map_err(|e| e.to_string())
}

fn handle_read_entry(params: &Value) -> Result<Value, String> {
    let path = params.get("path").and_then(|v| v.as_str()).ok_or("path が必要です")?;
    let entry_path = params.get("entryPath").and_then(|v| v.as_str()).ok_or("entryPath が必要です")?;

    let mut archive = open_archive(path)?;
    let mut entry = archive.by_name(entry_path).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(entry.size() as usize);
    std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;

    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
    Ok(Value::String(b64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// 圧縮なしの小さな zip を一時フォルダに作る（名前が `/` で終わるものはフォルダ）
    fn write_zip(name: &str, entries: &[(&str, &[u8])]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wc-archive-zip-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        let mut writer = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (entry, data) in entries {
            if entry.ends_with('/') {
                writer.add_directory(*entry, options).unwrap();
            } else {
                writer.start_file(*entry, options).unwrap();
                writer.write_all(data).unwrap();
            }
        }
        writer.finish().unwrap();
        path
    }

    /// 目録（セントラルディレクトリ）の各エントリの見出し（"PK\x01\x02"）を書き換える
    fn patch_central_headers(path: &Path, patch: impl Fn(&mut [u8])) {
        let mut bytes = std::fs::read(path).unwrap();
        let starts: Vec<usize> =
            (0..bytes.len().saturating_sub(46)).filter(|&i| bytes[i..i + 4] == [0x50, 0x4b, 0x01, 0x02]).collect();
        assert!(!starts.is_empty());
        for start in starts {
            patch(&mut bytes[start..start + 46]);
        }
        std::fs::write(path, bytes).unwrap();
    }

    fn list(path: &Path) -> Result<Vec<(String, i64, String)>, String> {
        let value = handle_list_entries(&json!({ "path": path.to_str().unwrap() }))?;
        Ok(value
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                (
                    e["entryPath"].as_str().unwrap().to_string(),
                    e["size"].as_i64().unwrap(),
                    e["mediaType"].as_str().unwrap().to_string(),
                )
            })
            .collect())
    }

    fn read(path: &Path, entry: &str) -> Result<Vec<u8>, String> {
        use base64::Engine;
        let value = handle_read_entry(&json!({ "path": path.to_str().unwrap(), "entryPath": entry }))?;
        Ok(base64::engine::general_purpose::STANDARD.decode(value.as_str().unwrap()).unwrap())
    }

    #[test]
    fn list_returns_media_files_in_archive_order() {
        let path = write_zip(
            "list.zip",
            &[
                ("dir/", b""),
                ("dir/b.png", b"bbbb"),
                ("a.jpg", b"aa"),
                ("note.txt", b"text"),
                ("__MACOSX/._a.jpg", b"meta"),
                ("dir/.DS_Store", b"store"),
                ("clip.mp4", b"movie!"),
                ("写真/画像.webp", b"12345"),
            ],
        );
        assert_eq!(
            list(&path).unwrap(),
            vec![
                ("dir/b.png".to_string(), 4, "image".to_string()),
                ("a.jpg".to_string(), 2, "image".to_string()),
                ("clip.mp4".to_string(), 6, "video".to_string()),
                ("写真/画像.webp".to_string(), 5, "image".to_string()),
            ]
        );
        assert_eq!(read(&path, "a.jpg").unwrap(), b"aa");
        assert_eq!(read(&path, "写真/画像.webp").unwrap(), b"12345");
        assert!(read(&path, "missing.png").is_err());
    }

    /// T216: 一覧は目録だけから作り、エントリの本体の手前（ローカルヘッダ）を読みに行かない。
    /// ローカルヘッダの位置をでたらめにしても一覧は取れる（読みに行っていれば、ここで失敗する）
    #[test]
    fn list_does_not_read_local_headers() {
        let path = write_zip("no-local.zip", &[("a.png", b"aaaa"), ("b.png", b"bbbbbb")]);
        // 見出しの 42 バイト目から 4 バイトが、ローカルヘッダの位置
        patch_central_headers(&path, |header| header[42..46].copy_from_slice(&7u32.to_le_bytes()));
        assert_eq!(
            list(&path).unwrap(),
            vec![("a.png".to_string(), 4, "image".to_string()), ("b.png".to_string(), 6, "image".to_string())]
        );
        // 読むときは位置が要るので、こちらは失敗する
        assert!(read(&path, "a.png").is_err());
    }

    #[test]
    fn list_rejects_archive_with_encrypted_entry() {
        let path = write_zip("locked.zip", &[("open.png", b"aaaa"), ("locked.png", b"bbbb")]);
        // 見出しの 8 バイト目から 2 バイトがフラグ。ビット 0 が「暗号化されている」
        patch_central_headers(&path, |header| header[8] |= 0x01);
        let err = list(&path).unwrap_err();
        assert!(err.contains("Password required"), "{err}");
    }

    #[test]
    fn broken_files_are_errors() {
        let dir = std::env::temp_dir().join(format!("wc-archive-zip-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let not_zip = dir.join("not-a-zip.zip");
        std::fs::write(&not_zip, b"this is not a zip file").unwrap();
        assert!(list(&not_zip).is_err());
        assert!(list(&dir.join("does-not-exist.zip")).is_err());
    }
}
