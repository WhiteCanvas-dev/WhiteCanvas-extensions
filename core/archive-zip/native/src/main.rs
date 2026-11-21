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

mod lenient;

/// パスワード付きの書庫のときに返すエラー（T256）。本体はこの語で「パスワード付き」と見分ける。
/// 後ろに以前の文（Password required to decrypt file）を付けて、ログで何が起きたか分かるようにしておく
pub(crate) const PASSWORD_REQUIRED: &str = "password_required: Password required to decrypt file";

/// エントリの名前を文字にする（T245）。UTF-8 として読めればそのまま（UTF-8 の印のある名前・英数字だけの名前）、
/// 読めなければ Shift_JIS（日本語の Windows で作った zip は印を付けずに Shift_JIS で書く）、それでも読めなければ CP437
/// （zip の規格の既定）。以前は UTF-8 でなければ CP437 で読んでいて、日本語の名前が化けていた
/// （本番の comic の zip 100 件のうち 30 件。例: 「第09巻」が「æµ09è¬」）
pub fn decode_entry_name(raw: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(raw) {
        return s.to_string();
    }
    if let Some(s) = encoding_rs::SHIFT_JIS.decode_without_bom_handling_and_without_replacement(raw) {
        return s.into_owned();
    }
    // 数バイトだけ壊れた Shift_JIS（実ライブラリにある）は、壊れた所だけ置き換え文字にして日本語で読む。
    // 置き換えが多い・日本語の文字が無いものは Shift_JIS ではないとみて CP437（前と同じ）
    let (s, _) = encoding_rs::SHIFT_JIS.decode_without_bom_handling(raw);
    let replaced = s.chars().filter(|&c| c == '\u{FFFD}').count();
    let japanese = s.chars().any(|c| matches!(c, '\u{3040}'..='\u{30FF}' | '\u{4E00}'..='\u{9FFF}'));
    if replaced <= 2 && japanese {
        return s.into_owned();
    }
    lenient::cp437_name(raw)
}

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

const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "avif"];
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

/// 中身が画像かを先頭のバイトで見る（JPEG・PNG・GIF・WebP・BMP・TIFF。`IMAGE_EXTS` と同じ形式）
fn sniff_image(b: &[u8]) -> bool {
    b.starts_with(&[0xff, 0xd8, 0xff])
        || b.starts_with(b"\x89PNG\r\n\x1a\n")
        || b.starts_with(b"GIF87a")
        || b.starts_with(b"GIF89a")
        || (b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP")
        || b.starts_with(b"II*\0")
        || b.starts_with(b"MM\0*")
        // BMP は印が 2 バイトしか無いので、続く見出しの大きさ（BITMAPINFOHEADER など）も見る
        || (b.len() >= 18 && b.starts_with(b"BM") && matches!(u32::from_le_bytes([b[14], b[15], b[16], b[17]]), 12 | 40 | 52 | 56 | 108 | 124))
}

/// 中身を見るのに読む先頭のバイト数
const SNIFF_BYTES: usize = 32;
/// 中身を見るエントリの上限（拡張子で画像が 1 つも無い書庫だけで見るが、念のため）
const SNIFF_LIMIT: usize = 5000;

/// 開いた zip。ふだんは zip のライブラリで読み、ライブラリが目録の付加情報の誤りで断ったときだけ自前で読む（T221）
enum Opened {
    Lib(zip::ZipArchive<BufReader<File>>),
    Lenient { file: File, entries: Vec<lenient::Entry> },
}

/// 目録から読んだ 1 エントリ（読み方によらない形）
struct Listed {
    index: usize,
    name: String,
    size: u64,
    is_dir: bool,
    encrypted: bool,
}

/// ライブラリのエラーが、目録の付加情報（extra field）の誤りによるものか
fn is_extra_field_error(e: &zip::result::ZipError) -> bool {
    e.to_string().to_ascii_lowercase().contains("extra")
}

/// zip を開く。読むのは末尾の目録（セントラルディレクトリ）だけで、エントリの本体には触れない。
/// 目録は数十バイトずつの読み込みの連続なので、まとめて読む
fn open_archive(path: &str) -> Result<Opened, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    match zip::ZipArchive::new(BufReader::with_capacity(64 * 1024, file)) {
        Ok(archive) => Ok(Opened::Lib(archive)),
        Err(e) if is_extra_field_error(&e) => {
            eprintln!("[archive-zip] 目録の付加情報が壊れているため、付加情報を読まずに開きます: {e}");
            let mut file = File::open(path).map_err(|e| e.to_string())?;
            let entries = lenient::read_central_directory(&mut file)?;
            Ok(Opened::Lenient { file, entries })
        }
        Err(e) => Err(e.to_string()),
    }
}

impl Opened {
    fn listed(&self) -> Result<Vec<Listed>, String> {
        match self {
            Opened::Lib(archive) => {
                let mut out = Vec::with_capacity(archive.len());
                for i in 0..archive.len() {
                    // by_index_data は目録から読み済みの情報を返すだけで、ファイルを読まない。
                    // by_index はエントリごとに本体の手前までシークするので、一覧には使わない（T216）
                    let entry = archive.by_index_data(i).map_err(|e| e.to_string())?;
                    let name = decode_entry_name(entry.name_raw());
                    out.push(Listed { index: i, name, size: entry.size(), is_dir: entry.is_dir(), encrypted: entry.encrypted() });
                }
                Ok(out)
            }
            Opened::Lenient { entries, .. } => Ok(entries
                .iter()
                .enumerate()
                .map(|(i, e)| Listed { index: i, name: e.name(), size: e.size, is_dir: e.is_dir(), encrypted: e.encrypted() })
                .collect()),
        }
    }

    /// エントリの先頭の `n` バイトを展開して読む
    fn prefix(&mut self, index: usize, n: usize) -> Result<Vec<u8>, String> {
        match self {
            Opened::Lib(archive) => {
                let entry = archive.by_index(index).map_err(|e| e.to_string())?;
                let mut buf = Vec::with_capacity(n);
                std::io::Read::read_to_end(&mut std::io::Read::take(entry, n as u64), &mut buf).map_err(|e| e.to_string())?;
                Ok(buf)
            }
            Opened::Lenient { file, entries } => lenient::read_prefix(file, &entries[index], n),
        }
    }

    /// 名前でエントリを探して全部読む
    fn read(&mut self, entry_path: &str) -> Result<Vec<u8>, String> {
        match self {
            Opened::Lib(archive) => {
                // 生の名前で引けば目録の表から一度で見つかる（UTF-8 のまま・Shift_JIS に戻した名前）。見つからなければ全部の名前を読み比べる
                let sjis = encoding_rs::SHIFT_JIS.encode(entry_path).0;
                let index = archive
                    .index_for_name_raw(entry_path.as_bytes())
                    .or_else(|| archive.index_for_name_raw(&sjis))
                    .filter(|&i| archive.by_index_data(i).is_ok_and(|e| decode_entry_name(e.name_raw()) == entry_path))
                    .or_else(|| (0..archive.len()).find(|&i| archive.by_index_data(i).is_ok_and(|e| decode_entry_name(e.name_raw()) == entry_path)))
                    // 前の版（CP437 で読んでいた）の名前で展開済みの子からの依頼も読めるように
                    .or_else(|| archive.index_for_name(entry_path))
                    .ok_or_else(|| "specified file not found in archive".to_string())?;
                let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
                let mut buf = Vec::with_capacity(entry.size() as usize);
                std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
                Ok(buf)
            }
            Opened::Lenient { file, entries } => {
                let entry = entries
                    .iter()
                    .find(|e| e.name() == entry_path)
                    .or_else(|| entries.iter().find(|e| e.legacy_name() == entry_path))
                    .ok_or_else(|| "specified file not found in archive".to_string())?;
                lenient::read_entry(file, entry)
            }
        }
    }
}

fn handle_list_entries(params: &Value) -> Result<Value, String> {
    let path = params.get("path").and_then(|v| v.as_str()).ok_or("path が必要です")?;
    let mut archive = open_archive(path)?;
    let listed = archive.listed()?;

    // パスワード付きのエントリは読めない（パスワードの入力は未対応）。読めないエントリを一覧に出すと、
    // （エラーの文は password_required で始める。本体はこの語で「パスワード付き」と見分けて、エラーにせず一覧に理由を出す。T256）
    // 展開した子がどれもサムネイルを作れなくなるので、zip ごと断る（以前の版と同じ動きとエラー文）
    if listed.iter().any(|e| e.encrypted) {
        return Err(crate::PASSWORD_REQUIRED.to_string());
    }
    // フォルダと macOS のメタファイルは除く（コアの旧実装と同じ扱い）
    let candidates: Vec<&Listed> = listed
        .iter()
        .filter(|e| !e.is_dir)
        .filter(|e| !(e.name.starts_with("__MACOSX/") || e.name.ends_with("/.DS_Store") || e.name == ".DS_Store"))
        .collect();
    let mut kinds: Vec<Option<&'static str>> = candidates.iter().map(|e| classify(&e.name)).collect();

    // 拡張子で画像が 1 つも見つからない書庫に限り、拡張子で分からないエントリの中身の先頭を見る（T221）。
    // ダウンロードの途中の名前（`01.jpg.fdmdownload` など）のまま固めた書庫で、表紙が作れなかったため。
    // ふつうの書庫は拡張子で画像が見つかるので、ここで本体を読みに行くことはない（一覧は目録だけで作る。T216）
    if !kinds.contains(&Some("image")) {
        let mut sniffed = 0usize;
        for (i, e) in candidates.iter().enumerate() {
            if kinds[i].is_some() || e.size == 0 {
                continue;
            }
            if sniffed >= SNIFF_LIMIT {
                break;
            }
            sniffed += 1;
            match archive.prefix(e.index, SNIFF_BYTES) {
                Ok(head) if sniff_image(&head) => kinds[i] = Some("image"),
                Ok(_) => {}
                Err(err) => eprintln!("[archive-zip] {} の中身を見られません: {err}", e.name),
            }
        }
    }

    let out: Vec<ArchiveEntryOut> = candidates
        .iter()
        .zip(kinds)
        .filter_map(|(e, kind)| {
            let media_type = kind?;
            Some(ArchiveEntryOut {
                entry_path: e.name.clone(),
                size: e.size as i64,
                media_type: media_type.to_string(),
                has_image: media_type == "image",
                has_video: media_type == "video",
            })
        })
        .collect();
    serde_json::to_value(out).map_err(|e| e.to_string())
}

fn handle_read_entry(params: &Value) -> Result<Value, String> {
    let path = params.get("path").and_then(|v| v.as_str()).ok_or("path が必要です")?;
    let entry_path = params.get("entryPath").and_then(|v| v.as_str()).ok_or("entryPath が必要です")?;

    let buf = open_archive(path)?.read(entry_path)?;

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
        // 本体が「パスワード付き」と見分ける語で始まる（T256）
        assert!(err.starts_with("password_required"), "{err}");
    }

    /// 先頭が JPEG の印のバイト列（中身の判定用。画像として正しい必要はない）
    const JPEG: &[u8] = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01 jpeg body";
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR png body";
    /// 実ライブラリの zip にあった壊れた付加情報（「Windows タスク …」の Shift_JIS。id 0x6957・長さ 28,516 として読まれ、17 バイトの領域からはみ出す）
    const BROKEN_EXTRA: &[u8] = b"Windows \x83\x5e\x83\x58\x83\x4e \x83\x00";

    /// 目録の付加情報を自由に入れた zip を手で組み立てる（ライブラリでは壊れた付加情報を書けないため）。
    /// エントリは（名前・中身・deflate で圧縮するか・目録の付加情報・フラグ）
    fn write_raw_zip<N: AsRef<[u8]>>(name: &str, entries: &[(N, &[u8], bool, &[u8], u16)]) -> PathBuf {
        fn u16le(v: &mut Vec<u8>, x: u16) {
            v.extend_from_slice(&x.to_le_bytes());
        }
        fn u32le(v: &mut Vec<u8>, x: u32) {
            v.extend_from_slice(&x.to_le_bytes());
        }
        let mut body = Vec::new();
        let mut central = Vec::new();
        for (entry_name, data, deflate, extra, flags) in entries {
            let mut crc = flate2::Crc::new();
            crc.update(data);
            let stored: Vec<u8> = if *deflate {
                let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                enc.write_all(data).unwrap();
                enc.finish().unwrap()
            } else {
                data.to_vec()
            };
            let method: u16 = if *deflate { 8 } else { 0 };
            let offset = body.len() as u32;
            // ローカルヘッダ
            u32le(&mut body, 0x0403_4b50);
            for x in [20u16, *flags, method, 0, 0x21] {
                u16le(&mut body, x);
            }
            for x in [crc.sum(), stored.len() as u32, data.len() as u32] {
                u32le(&mut body, x);
            }
            u16le(&mut body, entry_name.as_ref().len() as u16);
            u16le(&mut body, 0);
            body.extend_from_slice(entry_name.as_ref());
            body.extend_from_slice(&stored);
            // 目録
            u32le(&mut central, 0x0201_4b50);
            for x in [20u16, 20, *flags, method, 0, 0x21] {
                u16le(&mut central, x);
            }
            for x in [crc.sum(), stored.len() as u32, data.len() as u32] {
                u32le(&mut central, x);
            }
            for x in [entry_name.as_ref().len() as u16, extra.len() as u16, 0, 0, 0] {
                u16le(&mut central, x);
            }
            u32le(&mut central, 0);
            u32le(&mut central, offset);
            central.extend_from_slice(entry_name.as_ref());
            central.extend_from_slice(extra);
        }
        let cd_offset = body.len() as u32;
        let mut bytes = body;
        bytes.extend_from_slice(&central);
        u32le(&mut bytes, 0x0605_4b50);
        for x in [0u16, 0, entries.len() as u16, entries.len() as u16] {
            u16le(&mut bytes, x);
        }
        u32le(&mut bytes, central.len() as u32);
        u32le(&mut bytes, cd_offset);
        u16le(&mut bytes, 0);
        let dir = std::env::temp_dir().join(format!("wc-archive-zip-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    /// T221: 目録の付加情報が壊れていて zip のライブラリが断る書庫も、付加情報を読まずに一覧と中身が読める
    // T245: UTF-8 の印の無い Shift_JIS の名前は日本語で読み、前の版の名前（CP437）でも読める
    #[test]
    fn shift_jis_names_are_decoded() {
        let sjis = |s: &str| encoding_rs::SHIFT_JIS.encode(s).0.into_owned();
        let name = sjis("魔法先生 第09巻/001.jpg");
        let legacy = lenient::cp437_name(&name);
        assert_ne!(legacy, "魔法先生 第09巻/001.jpg");
        for (file, extra) in [("sjis.zip", &[][..]), ("sjis-broken-extra.zip", BROKEN_EXTRA)] {
            let path = write_raw_zip(file, &[(name.clone(), JPEG, true, extra, 0)]);
            assert_eq!(list(&path).unwrap(), vec![("魔法先生 第09巻/001.jpg".to_string(), JPEG.len() as i64, "image".to_string())], "{file}");
            assert_eq!(read(&path, "魔法先生 第09巻/001.jpg").unwrap(), JPEG, "{file}");
            // 前の版で展開した子は CP437 の名前で頼んでくる
            assert_eq!(read(&path, &legacy).unwrap(), JPEG, "{file}");
        }
    }

    #[test]
    fn utf8_and_ascii_names_are_unchanged() {
        // UTF-8 の印のある名前（フラグ 0x800）と英数字だけの名前は、今までどおり
        let path = write_raw_zip(
            "utf8.zip",
            &[("中文 페이지/001.jpg".as_bytes(), JPEG, true, &[][..], 0x800), ("plain/002.png".as_bytes(), PNG, false, &[][..], 0)],
        );
        let names: Vec<String> = list(&path).unwrap().into_iter().map(|e| e.0).collect();
        assert_eq!(names, vec!["中文 페이지/001.jpg".to_string(), "plain/002.png".to_string()]);
        assert_eq!(read(&path, "中文 페이지/001.jpg").unwrap(), JPEG);
        assert_eq!(read(&path, "plain/002.png").unwrap(), PNG);
        // Shift_JIS としても読めない名前（日本語の文字が無い）は CP437（前と同じ）
        assert_eq!(decode_entry_name(&[0xFF, 0x41]), "\u{00a0}A");
        // 数バイトだけ壊れた Shift_JIS は、壊れた所だけ置き換え文字にして日本語で読む
        let mut broken = encoding_rs::SHIFT_JIS.encode("第11巻/a001.jpg").0.into_owned();
        broken.insert(0, 0xFF);
        assert_eq!(decode_entry_name(&broken), "\u{FFFD}第11巻/a001.jpg");
    }

    #[test]
    fn archive_with_broken_extra_field_is_read_without_it() {
        let path = write_raw_zip(
            "broken-extra.zip",
            &[
                ("001.jpg", JPEG, true, BROKEN_EXTRA, 0),
                ("002.png", PNG, false, BROKEN_EXTRA, 0),
                ("note.txt", b"text", true, BROKEN_EXTRA, 0),
            ],
        );
        let err = zip::ZipArchive::new(File::open(&path).unwrap()).err().expect("ライブラリは断る");
        assert!(is_extra_field_error(&err), "{err}");
        assert_eq!(
            list(&path).unwrap(),
            vec![("001.jpg".to_string(), JPEG.len() as i64, "image".to_string()), ("002.png".to_string(), PNG.len() as i64, "image".to_string())]
        );
        assert_eq!(read(&path, "001.jpg").unwrap(), JPEG);
        assert_eq!(read(&path, "002.png").unwrap(), PNG);
        assert!(read(&path, "missing.jpg").is_err());
    }

    #[test]
    fn broken_extra_field_archive_keeps_encryption_and_crc_checks() {
        // 暗号化されたエントリがあれば、ライブラリで読めるときと同じエラーで断る
        let locked = write_raw_zip("broken-extra-locked.zip", &[("a.jpg", JPEG, false, BROKEN_EXTRA, 1)]);
        assert!(list(&locked).unwrap_err().contains("Password required"));
        // 中身が目録の CRC-32 と合わなければ読み取りはエラー
        let path = write_raw_zip("broken-extra-crc.zip", &[("a.jpg", JPEG, false, BROKEN_EXTRA, 0)]);
        let mut bytes = std::fs::read(&path).unwrap();
        let at = bytes.windows(4).position(|w| w == b"JFIF").unwrap();
        bytes[at] = b'X';
        std::fs::write(&path, bytes).unwrap();
        assert!(read(&path, "a.jpg").unwrap_err().contains("CRC"));
    }

    /// T221: 拡張子で画像が 1 つも無い書庫は、中身の先頭で画像かを見る（ダウンロードの途中の名前のまま固めた書庫）
    #[test]
    fn images_without_image_extension_are_found_by_content() {
        let path = write_zip(
            "fdm.zip",
            &[
                ("01.jpg.fdmdownload", JPEG),
                ("readme.txt", b"hello"),
                ("02.png.part", PNG),
                ("empty.fdmdownload", b""),
                ("bmlike.bin", b"BM but not a bitmap"),
            ],
        );
        assert_eq!(
            list(&path).unwrap(),
            vec![
                ("01.jpg.fdmdownload".to_string(), JPEG.len() as i64, "image".to_string()),
                ("02.png.part".to_string(), PNG.len() as i64, "image".to_string()),
            ]
        );
        assert_eq!(read(&path, "01.jpg.fdmdownload").unwrap(), JPEG);
        // 付加情報が壊れた書庫でも同じ
        let broken = write_raw_zip("fdm-broken.zip", &[("01.jpg.fdmdownload", JPEG, true, BROKEN_EXTRA, 0), ("x.txt", b"x", true, BROKEN_EXTRA, 0)]);
        assert_eq!(list(&broken).unwrap(), vec![("01.jpg.fdmdownload".to_string(), JPEG.len() as i64, "image".to_string())]);
    }

    /// 拡張子で画像が見つかる書庫では中身を見ない（ふつうの書庫の一覧は目録だけで作る）
    #[test]
    fn content_is_not_sniffed_when_an_image_extension_exists() {
        let path = write_zip("mixed.zip", &[("a.jpg", b"aa"), ("b.jpg.fdmdownload", JPEG)]);
        assert_eq!(list(&path).unwrap(), vec![("a.jpg".to_string(), 2, "image".to_string())]);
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
