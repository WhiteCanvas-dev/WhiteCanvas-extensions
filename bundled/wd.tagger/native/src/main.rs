// wd.tagger (Native): SmilingWolf の WD v3 系タガー（ONNX）をローカルで推論する Native Runtime Extension（T128）。
//
// コアの extension.rs::NativeRuntime と同じプロトコル（1 行 1 JSON-RPC 2.0、stdin → stdout）。
// `id` 無しの行は通知（progress.update / log / notify.post）。
//
//   initialize   { appVersion, dataDir, extensionDir }   → dataDir（<profile>/ext-data/wd.tagger）を覚える
//   wd/models    {}                                      → カタログ + ダウンロード状態（設定の optionsFrom と JS の info 用）
//   wd/download  { model, locale? }                      → ランタイム（onnxruntime.dll）とモデルのダウンロードを
//                                                          バックグラウンドで開始する（進行中なら状態だけ返す）
//   wd/tag       { imagePath, thresholds?, model?, threads?, autoDownload?, locale? }
//                                                        → { tags: [{ name, confidence, category }], model, elapsedMs }
//                                                          未ダウンロードなら（autoDownload のとき）ダウンロードを始めて
//                                                          エラー "downloading: ..." を返す
//   wd/unload    {}                                      → 読み込み済みセッションを捨ててメモリを解放する
//   shutdown
//
// CLI モード（アプリ無しで動作・速度を確認する用）:
//   plugin.exe --cli tag <image> [--model <id>] [--data-dir <dir>] [--threads n]
//   plugin.exe --cli download <model-id> --data-dir <dir>
//
// 前処理は SmilingWolf の公式 Space（wd-tagger/app.py）と同じ: RGBA → 白で合成 → 正方形に白でパディング →
// モデル入力サイズ（448）に bicubic 相当で縮小 → float32（0〜255、正規化なし）→ RGB→BGR → NHWC [1,H,W,3]。
// 出力は sigmoid 済みの確率 [1,N]。selected_tags.csv の category（0 general / 4 character / 9 rating。
// 1 artist / 3 copyright / 5 meta も一応対応）を契約（api-reference §2.9）の category にマップする

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

const PLUGIN_VERSION: &str = "0.1.0";
const ORT_VERSION: &str = "1.31.1";
const DEFAULT_INPUT_SIZE: u32 = 448;
const USER_AGENT: &str = "WhiteCanvas-wd.tagger/0.1";

struct ModelInfo {
    id: &'static str,
    label: &'static str,
    repo: &'static str,
    size_bytes: u64,
}

// サイズは 2026-11-01 時点の Hugging Face API の値（model.onnx）
const CATALOG: &[ModelInfo] = &[
    ModelInfo { id: "wd-vit-tagger-v3", label: "WD ViT v3（軽量・既定）", repo: "SmilingWolf/wd-vit-tagger-v3", size_bytes: 378_536_310 },
    ModelInfo { id: "wd-convnext-tagger-v3", label: "WD ConvNeXt v3", repo: "SmilingWolf/wd-convnext-tagger-v3", size_bytes: 394_990_732 },
    ModelInfo { id: "wd-swinv2-tagger-v3", label: "WD SwinV2 v3", repo: "SmilingWolf/wd-swinv2-tagger-v3", size_bytes: 467_460_978 },
    ModelInfo { id: "wd-eva02-large-tagger-v3", label: "WD EVA02-Large v3（高精度・大）", repo: "SmilingWolf/wd-eva02-large-tagger-v3", size_bytes: 1_260_435_999 },
];
const DEFAULT_MODEL: &str = "wd-vit-tagger-v3";

fn model_info(id: &str) -> Option<&'static ModelInfo> {
    CATALOG.iter().find(|m| m.id == id)
}

// ── 状態 ─────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
enum DownloadState {
    Running { done: u64, total: u64, step: String },
    Done,
    Failed(String),
}

struct TagRow {
    name: String,
    category: &'static str,
}

struct Loaded {
    session: ort::session::Session,
    input_name: String,
    output_name: String,
    input_size: u32,
    tags: Vec<TagRow>,
}

#[derive(Default)]
struct State {
    data_dir: Option<PathBuf>,
    downloads: HashMap<String, DownloadState>, // key: "runtime" | model id
    sessions: HashMap<String, Loaded>,
    loaded_threads: HashMap<String, usize>,
}

type Shared = Arc<Mutex<State>>;
type Out = Arc<Mutex<io::Stdout>>;

static ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();

fn data_dir(state: &State) -> PathBuf {
    state.data_dir.clone().unwrap_or_else(|| {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("data")))
            .unwrap_or_else(|| PathBuf::from("data"))
    })
}

fn runtime_dir(base: &Path) -> PathBuf {
    base.join("runtime")
}
fn runtime_dll(base: &Path) -> PathBuf {
    runtime_dir(base).join("onnxruntime.dll")
}
fn model_dir(base: &Path, id: &str) -> PathBuf {
    base.join("models").join(id)
}
fn model_file(base: &Path, id: &str) -> PathBuf {
    model_dir(base, id).join("model.onnx")
}
fn tags_file(base: &Path, id: &str) -> PathBuf {
    model_dir(base, id).join("selected_tags.csv")
}
fn runtime_ready(base: &Path) -> bool {
    runtime_dll(base).is_file()
}
fn model_ready(base: &Path, id: &str) -> bool {
    model_file(base, id).is_file() && tags_file(base, id).is_file()
}

// ── 文言（Native には i18n が無いので ja / en を持つ）──────────────────────

fn msg(locale: &str, key: &str, a: &str, b: &str) -> String {
    let ja = locale.starts_with("ja");
    match key {
        "dl_done_title" => if ja { format!("モデル「{a}」のダウンロードが完了しました") } else { format!("Model \"{a}\" downloaded") },
        "dl_done_body" => if ja { "もう一度「AI でタグを提案...」を実行してください".to_string() } else { "Run \"Suggest tags with AI...\" again".to_string() },
        "dl_fail_title" => if ja { format!("モデル「{a}」のダウンロードに失敗しました") } else { format!("Failed to download model \"{a}\"") },
        "rt_done_title" => if ja { "ONNX Runtime のダウンロードが完了しました".to_string() } else { "ONNX Runtime downloaded".to_string() },
        "downloading" => if ja { format!("downloading: {a} をダウンロード中（{b}）。完了すると通知が出るので、もう一度実行してください") } else { format!("downloading: downloading {a} ({b}). A notification is posted when done; run again") },
        "not_downloaded" => if ja { format!("not_downloaded: モデル「{a}」は未ダウンロードです（設定 → Extension → WD Tagger で自動ダウンロードを ON にするか、モデルを選び直してください）") } else { format!("not_downloaded: model \"{a}\" is not downloaded") },
        "dl_failed" => if ja { format!("download_failed: ダウンロードに失敗しました: {a}") } else { format!("download_failed: download failed: {a}") },
        _ => key.to_string(),
    }
}

// ── 通知 ─────────────────────────────────────────────────────────────────

fn write_line(out: &Out, v: &Value) {
    let mut line = serde_json::to_string(v).unwrap_or_default();
    line.push('\n');
    let mut o = out.lock().unwrap_or_else(|e| e.into_inner());
    let _ = o.write_all(line.as_bytes());
    let _ = o.flush();
}

fn notify(out: &Out, method: &str, params: Value) {
    write_line(out, &json!({ "jsonrpc": "2.0", "method": method, "params": params }));
}

fn log(out: &Out, level: &str, message: String) {
    notify(out, "log", json!({ "level": level, "message": message }));
}

fn ok(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err(id: Value, code: i64, message: String) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

// ── ダウンロード ─────────────────────────────────────────────────────────

fn http_agent() -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_global(None)
        .user_agent(USER_AGENT)
        .build();
    config.into()
}

/// URL を dest に保存する（.part に書いてから rename）。progress(done, total) を定期的に呼ぶ
fn download_to(url: &str, dest: &Path, expected: u64, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    let part = dest.with_extension("part");
    let agent = http_agent();
    let mut resp = agent.get(url).call().map_err(|e| format!("GET {url}: {e}"))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(expected);
    let mut reader = resp.body_mut().as_reader();
    let mut file = std::fs::File::create(&part).map_err(|e| format!("create {}: {e}", part.display()))?;
    let mut buf = vec![0u8; 1 << 20];
    let mut done: u64 = 0;
    let mut last = Instant::now();
    progress(0, total);
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("read {url}: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| format!("write {}: {e}", part.display()))?;
        done += n as u64;
        if last.elapsed() >= Duration::from_millis(500) {
            progress(done, total);
            last = Instant::now();
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && done < total {
        let _ = std::fs::remove_file(&part);
        return Err(format!("途中で切れました（{done} / {total} bytes）"));
    }
    std::fs::rename(&part, dest).map_err(|e| format!("rename {}: {e}", dest.display()))?;
    progress(done, total);
    Ok(())
}

/// 公式リリースの zip から onnxruntime.dll（と providers_shared）を runtime/ に取り出す
fn download_runtime(base: &Path, mut progress: impl FnMut(u64, u64, &str)) -> Result<(), String> {
    let dir = runtime_dir(base);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let zip_path = dir.join(format!("onnxruntime-win-x64-{ORT_VERSION}.zip"));
    let url = format!(
        "https://github.com/microsoft/onnxruntime/releases/download/v{ORT_VERSION}/onnxruntime-win-x64-{ORT_VERSION}.zip"
    );
    if !zip_path.is_file() {
        download_to(&url, &zip_path, 0, |d, t| progress(d, t, "runtime"))?;
    }
    let file = std::fs::File::open(&zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("zip open: {e}"))?;
    let wanted = ["onnxruntime.dll", "onnxruntime_providers_shared.dll"];
    let mut found = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_string();
        let Some(file_name) = name.rsplit('/').next() else { continue };
        if !wanted.contains(&file_name) || !name.contains("/lib/") {
            continue;
        }
        let dest = dir.join(file_name);
        let mut out = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        found += 1;
    }
    if found == 0 {
        return Err("zip に onnxruntime.dll がありません".into());
    }
    let _ = std::fs::remove_file(&zip_path);
    Ok(())
}

fn download_model(base: &Path, info: &ModelInfo, mut progress: impl FnMut(u64, u64, &str)) -> Result<(), String> {
    let dir = model_dir(base, info.id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tags = tags_file(base, info.id);
    if !tags.is_file() {
        let url = format!("https://huggingface.co/{}/resolve/main/selected_tags.csv", info.repo);
        download_to(&url, &tags, 0, |_, _| {})?;
    }
    let model = model_file(base, info.id);
    if !model.is_file() {
        let url = format!("https://huggingface.co/{}/resolve/main/model.onnx", info.repo);
        download_to(&url, &model, info.size_bytes, |d, t| progress(d, t, "model"))?;
    }
    Ok(())
}

/// ランタイム → モデルの順にバックグラウンドで取得する。既に進行中なら false
fn start_download(state: &Shared, out: &Out, model_id: &str, locale: &str) -> bool {
    let Some(info) = model_info(model_id) else { return false };
    let base = {
        let mut st = state.lock().unwrap();
        let base = data_dir(&st);
        let running = |k: &str| matches!(st.downloads.get(k), Some(DownloadState::Running { .. }));
        if running("runtime") || running(model_id) {
            return false;
        }
        if !runtime_ready(&base) {
            st.downloads.insert("runtime".into(), DownloadState::Running { done: 0, total: 0, step: "runtime".into() });
        }
        if !model_ready(&base, model_id) {
            st.downloads.insert(model_id.to_string(), DownloadState::Running { done: 0, total: info.size_bytes, step: "model".into() });
        }
        base
    };
    let state = state.clone();
    let out = out.clone();
    let locale = locale.to_string();
    thread::spawn(move || {
        let set = |key: &str, s: DownloadState| {
            state.lock().unwrap().downloads.insert(key.to_string(), s);
        };
        let report = |key: &str, done: u64, total: u64, step: &str| {
            set(key, DownloadState::Running { done, total, step: step.to_string() });
            notify(&out, "progress.update", json!({
                "taskId": format!("wd-download:{key}"), "current": done, "total": total, "step": step,
            }));
        };
        if !runtime_ready(&base) {
            log(&out, "info", format!("ONNX Runtime {ORT_VERSION} をダウンロードします → {}", runtime_dir(&base).display()));
            match download_runtime(&base, |d, t, s| report("runtime", d, t, s)) {
                Ok(()) => {
                    set("runtime", DownloadState::Done);
                    log(&out, "info", "ONNX Runtime のダウンロード完了".into());
                }
                Err(e) => {
                    log(&out, "error", format!("ONNX Runtime のダウンロード失敗: {e}"));
                    set("runtime", DownloadState::Failed(e.clone()));
                    set(info.id, DownloadState::Failed(e.clone()));
                    notify(&out, "notify.post", json!({ "type": "error", "title": msg(&locale, "dl_fail_title", info.label, ""), "body": e }));
                    return;
                }
            }
        }
        if !model_ready(&base, info.id) {
            log(&out, "info", format!("モデル {} をダウンロードします（{} MB）", info.id, info.size_bytes / 1_000_000));
            match download_model(&base, info, |d, t, s| report(info.id, d, t, s)) {
                Ok(()) => {
                    set(info.id, DownloadState::Done);
                    log(&out, "info", format!("モデル {} のダウンロード完了", info.id));
                    notify(&out, "notify.post", json!({ "type": "success", "title": msg(&locale, "dl_done_title", info.label, ""), "body": msg(&locale, "dl_done_body", "", "") }));
                }
                Err(e) => {
                    log(&out, "error", format!("モデル {} のダウンロード失敗: {e}", info.id));
                    set(info.id, DownloadState::Failed(e.clone()));
                    notify(&out, "notify.post", json!({ "type": "error", "title": msg(&locale, "dl_fail_title", info.label, ""), "body": e }));
                }
            }
        } else {
            set(info.id, DownloadState::Done);
            notify(&out, "notify.post", json!({ "type": "success", "title": msg(&locale, "rt_done_title", "", ""), "body": msg(&locale, "dl_done_body", "", "") }));
        }
    });
    true
}

fn status_json(state: &State) -> Value {
    let base = data_dir(state);
    let dl = |key: &str| -> Value {
        match state.downloads.get(key) {
            Some(DownloadState::Running { done, total, step }) => json!({ "state": "running", "done": done, "total": total, "step": step }),
            Some(DownloadState::Done) => json!({ "state": "done" }),
            Some(DownloadState::Failed(e)) => json!({ "state": "failed", "error": e }),
            None => Value::Null,
        }
    };
    let models: Vec<Value> = CATALOG
        .iter()
        .map(|m| {
            json!({
                "id": m.id,
                "label": m.label,
                "repo": m.repo,
                "sizeBytes": m.size_bytes,
                "downloaded": model_ready(&base, m.id),
                "loaded": state.sessions.contains_key(m.id),
                "download": dl(m.id),
            })
        })
        .collect();
    json!({
        "dataDir": base.to_string_lossy(),
        "defaultModel": DEFAULT_MODEL,
        "runtime": { "version": ORT_VERSION, "downloaded": runtime_ready(&base), "download": dl("runtime") },
        "models": models,
    })
}

// ── 推論 ─────────────────────────────────────────────────────────────────

fn category_name(cat: &str) -> &'static str {
    match cat.trim() {
        "0" => "general",
        "1" => "artist",
        "3" => "copyright",
        "4" => "character",
        "5" => "meta",
        "9" => "rating",
        _ => "general",
    }
}

fn load_tags(path: &Path) -> Result<Vec<TagRow>, String> {
    let mut rdr = csv::ReaderBuilder::new().has_headers(true).flexible(true).from_path(path).map_err(|e| format!("tags csv: {e}"))?;
    let headers = rdr.headers().map_err(|e| e.to_string())?.clone();
    let name_idx = headers.iter().position(|h| h == "name").unwrap_or(1);
    let cat_idx = headers.iter().position(|h| h == "category").unwrap_or(2);
    let mut out = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|e| e.to_string())?;
        let name = rec.get(name_idx).unwrap_or("").to_string();
        let category = category_name(rec.get(cat_idx).unwrap_or("0"));
        out.push(TagRow { name, category });
    }
    Ok(out)
}

fn environment(base: &Path) -> Result<&'static ort::environment::Environment, String> {
    let dll = runtime_dll(base);
    ENV.get_or_init(|| {
        ort::init_from(dll.to_string_lossy().to_string())
            .map_err(|e| format!("onnxruntime.dll の読み込み失敗 ({}): {e}", dll.display()))?
            .with_name("wd.tagger")
            .build()
            .map_err(|e| format!("ort environment: {e}"))
    })
    .as_ref()
    .map_err(|e| e.clone())
}

fn load_session(base: &Path, id: &str, threads: usize) -> Result<Loaded, String> {
    let env = environment(base)?;
    let mut builder = ort::session::Session::builder(env).map_err(|e| e.to_string())?;
    builder = builder
        .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level3)
        .map_err(|e| e.to_string())?;
    if threads > 0 {
        builder = builder.with_intra_threads(threads).map_err(|e| e.to_string())?;
    }
    let session = builder.commit_from_file(model_file(base, id)).map_err(|e| format!("model load: {e}"))?;
    let input = session.inputs().first().ok_or("モデルに入力がありません")?;
    let output = session.outputs().first().ok_or("モデルに出力がありません")?;
    let input_name = input.name().to_string();
    let output_name = output.name().to_string();
    let input_size = input
        .dtype()
        .tensor_shape()
        .and_then(|s| s.iter().nth(1).copied())
        .filter(|&d| d > 0)
        .map(|d| d as u32)
        .unwrap_or(DEFAULT_INPUT_SIZE);
    let tags = load_tags(&tags_file(base, id))?;
    Ok(Loaded { session, input_name, output_name, input_size, tags })
}

/// 画像を読み、白背景で合成 → 正方形パディング → size×size に縮小 → BGR float32（0〜255）NHWC
fn preprocess(path: &Path, size: u32) -> Result<Vec<f32>, String> {
    let img = image::open(path).map_err(|e| format!("画像を開けません ({}): {e}", path.display()))?;
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let max_dim = w.max(h).max(1);
    let mut canvas = image::RgbImage::from_pixel(max_dim, max_dim, image::Rgb([255, 255, 255]));
    let ox = (max_dim - w) / 2;
    let oy = (max_dim - h) / 2;
    for (x, y, p) in rgba.enumerate_pixels() {
        let a = p[3] as f32 / 255.0;
        let blend = |c: u8| (c as f32 * a + 255.0 * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
        canvas.put_pixel(x + ox, y + oy, image::Rgb([blend(p[0]), blend(p[1]), blend(p[2])]));
    }
    let resized = if max_dim != size {
        image::imageops::resize(&canvas, size, size, image::imageops::FilterType::CatmullRom)
    } else {
        canvas
    };
    let mut data = Vec::with_capacity((size * size * 3) as usize);
    for p in resized.pixels() {
        data.push(p[2] as f32);
        data.push(p[1] as f32);
        data.push(p[0] as f32);
    }
    Ok(data)
}

fn run_tag(loaded: &mut Loaded, image_path: &Path, th_general: f32, th_character: f32) -> Result<Vec<Value>, String> {
    let size = loaded.input_size;
    let data = preprocess(image_path, size)?;
    let tensor = ort::value::Tensor::<f32>::from_array(([1usize, size as usize, size as usize, 3usize], data))
        .map_err(|e| format!("tensor: {e}"))?;
    let outputs = loaded
        .session
        .run(ort::inputs![loaded.input_name.as_str() => tensor])
        .map_err(|e| format!("run: {e}"))?;
    let (_, probs) = outputs[loaded.output_name.as_str()]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("output: {e}"))?;
    let mut tags = Vec::new();
    for (i, row) in loaded.tags.iter().enumerate() {
        let Some(&p) = probs.get(i) else { break };
        let keep = match row.category {
            "rating" => true,
            "character" => p >= th_character,
            _ => p >= th_general,
        };
        if keep {
            tags.push(json!({ "name": row.name, "confidence": p, "category": row.category }));
        }
    }
    Ok(tags)
}

fn tag_request(state: &Shared, out: &Out, params: &Value) -> Result<Value, (i64, String)> {
    let image_path = params.get("imagePath").and_then(|v| v.as_str()).ok_or((-32602, "imagePath が必要です".to_string()))?;
    let model_id = params.get("model").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_MODEL).to_string();
    let info = model_info(&model_id).ok_or((-32602, format!("未知のモデル: {model_id}")))?;
    let th = params.get("thresholds").cloned().unwrap_or(Value::Null);
    let th_general = th.get("general").and_then(|v| v.as_f64()).unwrap_or(0.35) as f32;
    let th_character = th.get("character").and_then(|v| v.as_f64()).unwrap_or(0.85) as f32;
    let threads = params.get("threads").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let auto_download = params.get("autoDownload").and_then(|v| v.as_bool()).unwrap_or(true);
    let locale = params.get("locale").and_then(|v| v.as_str()).unwrap_or("ja").to_string();

    let base = data_dir(&state.lock().unwrap());
    if !runtime_ready(&base) || !model_ready(&base, &model_id) {
        let (running, failed) = {
            let st = state.lock().unwrap();
            let get = |k: &str| st.downloads.get(k).cloned();
            let r = match (get("runtime"), get(&model_id)) {
                (Some(DownloadState::Running { done, total, step }), _) | (_, Some(DownloadState::Running { done, total, step })) => {
                    Some(if total > 0 { format!("{} {}%", step, done * 100 / total) } else { format!("{step} {} MB", done / 1_000_000) })
                }
                _ => None,
            };
            let f = match (get("runtime"), get(&model_id)) {
                (Some(DownloadState::Failed(e)), _) | (_, Some(DownloadState::Failed(e))) => Some(e),
                _ => None,
            };
            (r, f)
        };
        if let Some(p) = running {
            return Err((-32001, msg(&locale, "downloading", info.label, &p)));
        }
        if !auto_download {
            return Err((-32002, msg(&locale, "not_downloaded", info.label, "")));
        }
        if let Some(e) = failed {
            // 失敗後の再実行では再試行する
            state.lock().unwrap().downloads.remove(&model_id);
            state.lock().unwrap().downloads.remove("runtime");
            let _ = e;
        }
        start_download(state, out, &model_id, &locale);
        return Err((-32001, msg(&locale, "downloading", info.label, "0%")));
    }

    let started = Instant::now();
    let mut st = state.lock().unwrap();
    let reload = st.loaded_threads.get(&model_id).map(|&t| t != threads).unwrap_or(false);
    if reload {
        st.sessions.remove(&model_id);
    }
    if !st.sessions.contains_key(&model_id) {
        // 同時に複数モデルを抱えないよう、別モデルは捨てる（メモリ節約）
        st.sessions.clear();
        let loaded = load_session(&base, &model_id, threads).map_err(|e| (-32000, e))?;
        log(out, "info", format!("モデル {} を読み込みました（入力 {}px・タグ {}・{} ms）", model_id, loaded.input_size, loaded.tags.len(), started.elapsed().as_millis()));
        st.sessions.insert(model_id.clone(), loaded);
        st.loaded_threads.insert(model_id.clone(), threads);
    }
    let load_ms = started.elapsed().as_millis() as u64;
    let loaded = st.sessions.get_mut(&model_id).expect("session");
    let infer = Instant::now();
    let tags = run_tag(loaded, Path::new(image_path), th_general, th_character).map_err(|e| (-32000, e))?;
    Ok(json!({
        "tags": tags,
        "model": model_id,
        "inputSize": loaded.input_size,
        "loadMs": load_ms,
        "inferMs": infer.elapsed().as_millis() as u64,
        "elapsedMs": started.elapsed().as_millis() as u64,
    }))
}

// ── ディスパッチ ─────────────────────────────────────────────────────────

fn dispatch(state: &Shared, out: &Out, id: Value, method: &str, params: Value) -> Value {
    match method {
        "wd/models" | "wd/status" => ok(id, status_json(&state.lock().unwrap())),
        "wd/download" => {
            let model_id = params.get("model").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_MODEL).to_string();
            if model_info(&model_id).is_none() {
                return err(id, -32602, format!("未知のモデル: {model_id}"));
            }
            let locale = params.get("locale").and_then(|v| v.as_str()).unwrap_or("ja");
            {
                let mut st = state.lock().unwrap();
                if matches!(st.downloads.get(&model_id), Some(DownloadState::Failed(_))) {
                    st.downloads.remove(&model_id);
                }
                if matches!(st.downloads.get("runtime"), Some(DownloadState::Failed(_))) {
                    st.downloads.remove("runtime");
                }
            }
            let started = start_download(state, out, &model_id, locale);
            let mut result = status_json(&state.lock().unwrap());
            result["started"] = Value::Bool(started);
            ok(id, result)
        }
        "wd/tag" => match tag_request(state, out, &params) {
            Ok(v) => ok(id, v),
            Err((code, m)) => err(id, code, m),
        },
        "wd/unload" => {
            let mut st = state.lock().unwrap();
            let n = st.sessions.len();
            st.sessions.clear();
            st.loaded_threads.clear();
            ok(id, json!({ "unloaded": n }))
        }
        other => err(id, -32601, format!("未対応のメソッド: {other}")),
    }
}

fn serve() {
    let stdin = io::stdin();
    let out: Out = Arc::new(Mutex::new(io::stdout()));
    let state: Shared = Arc::new(Mutex::new(State::default()));
    let mut workers: Vec<thread::JoinHandle<()>> = Vec::new();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[wd.tagger] JSON parse error: {e}");
                continue;
            }
        };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let params = req.get("params").cloned().unwrap_or(Value::Null);

        match method.as_str() {
            "initialize" => {
                if let Some(d) = params.get("dataDir").and_then(|v| v.as_str()) {
                    state.lock().unwrap().data_dir = Some(PathBuf::from(d));
                }
                write_line(&out, &ok(id, json!({ "ok": true, "pluginVersion": PLUGIN_VERSION, "parallel": true, "ortVersion": ORT_VERSION })));
            }
            "shutdown" => {
                for w in workers.drain(..) {
                    let _ = w.join();
                }
                write_line(&out, &ok(id, json!({ "ok": true })));
                break;
            }
            _ => {
                workers.retain(|w| !w.is_finished());
                let (state, out) = (state.clone(), out.clone());
                workers.push(thread::spawn(move || {
                    let response = dispatch(&state, &out, id, &method, params);
                    write_line(&out, &response);
                }));
            }
        }
    }
}

/// CLI モード: --cli tag <image> [--model id] [--data-dir dir] [--threads n] / --cli download <model> --data-dir dir
fn cli(args: &[String]) {
    let get = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
    let out: Out = Arc::new(Mutex::new(io::stdout()));
    let state: Shared = Arc::new(Mutex::new(State::default()));
    if let Some(d) = get("--data-dir") {
        state.lock().unwrap().data_dir = Some(PathBuf::from(d));
    }
    match args.get(1).map(String::as_str) {
        Some("download") => {
            let model = args.get(2).cloned().unwrap_or_else(|| DEFAULT_MODEL.to_string());
            start_download(&state, &out, &model, "ja");
            loop {
                thread::sleep(Duration::from_millis(500));
                let st = state.lock().unwrap();
                let base = data_dir(&st);
                let failed = st.downloads.values().any(|d| matches!(d, DownloadState::Failed(_)));
                if failed || (runtime_ready(&base) && model_ready(&base, &model)) {
                    drop(st);
                    thread::sleep(Duration::from_millis(200));
                    println!("{}", status_json(&state.lock().unwrap()));
                    break;
                }
            }
        }
        Some("tag") => {
            let image = args.get(2).cloned().unwrap_or_default();
            let params = json!({
                "imagePath": image,
                "model": get("--model").unwrap_or_else(|| DEFAULT_MODEL.to_string()),
                "threads": get("--threads").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
                "autoDownload": false,
                "thresholds": { "general": get("--general").and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.35), "character": get("--character").and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.85) },
            });
            let runs = get("--runs").and_then(|s| s.parse::<usize>().ok()).unwrap_or(1);
            for _ in 0..runs {
                match tag_request(&state, &out, &params) {
                    Ok(v) => println!("{v}"),
                    Err((code, m)) => {
                        eprintln!("error {code}: {m}");
                        std::process::exit(1);
                    }
                }
            }
        }
        _ => {
            eprintln!("usage: --cli tag <image> [--model id] [--data-dir dir] [--threads n] [--runs n] | --cli download <model> --data-dir dir");
            std::process::exit(2);
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--cli") {
        cli(&args);
        return;
    }
    serve();
}
