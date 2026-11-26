// 動画を PC で変換しながら HLS で配る（T241。ユーザーと決めた）。
//
// - **一覧（プレイリスト）は最初から全部の断片を並べる**: 動画の長さから 4 秒ごとの断片を数え、`#EXT-X-ENDLIST` まで書いて返す。
//   ブラウザは初めからどこへでもシークできる（Jellyfin などと同じ）
// - **断片は頼まれたときに作る**: 無ければ、その断片の位置から ffmpeg を起動して続けて作る（本体の app.ffmpeg.start）。
//   作っている所から少し先までなら、そのまま待つ。離れた所へのシークは、その位置から作り直す
// - 断片の切れ目は 4 秒ごとに揃える: キーフレームを 4 秒ごとに打ち（`-force_key_frames`）、時刻は動画の頭からの時刻のまま
//   （`-output_ts_offset`）にする。途中から作り直した断片も、前に作った断片とそのままつながる
// - **作った断片は残す**（キャッシュ。Extension の置き場 `<置き場>/hls/<変換の設定>/`）。合計が上限を超えたら、
//   古く使ったメディアから消す。設定（エンコーダー・解像度・画質）を変えたら別のフォルダに作る
// - 同時に変換するのは 2 本まで（超えたら、いちばん長く使われていないものを止める）。30 秒どの断片も頼まれなければ止める

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use crate::config::Config;
use crate::core::{Core, CoreError};

/// 断片の長さ（秒）
pub const SEG_SECS: f64 = 4.0;
/// これだけ頼まれなければ変換を止める
const IDLE_STOP: Duration = Duration::from_secs(30);
/// 同時に変換する数
const MAX_JOBS: usize = 2;
/// 作っている所からこの断片の数まで先なら、作り直さずに待つ（それより先へのシークは、その位置から作り直す）
const LOOKAHEAD: u32 = 6;
/// 1 つの断片を待つ上限
const WAIT_SEGMENT: Duration = Duration::from_secs(45);

/// 変換に使う設定（エンコーダー・最大の高さ・画質）。フォルダの名前にもする
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    pub encoder: String,
    pub max_height: u32,
    pub quality: String,
}

impl Profile {
    pub fn key(&self) -> String {
        format!("{}-{}-{}", self.encoder, self.max_height, self.quality)
    }
}

/// 動画の情報（本体の app.media.playbackInfo）
#[derive(Debug, Clone, Copy)]
pub struct Source {
    pub duration_secs: f64,
    pub height: u32,
}

pub fn segment_count(duration_secs: f64) -> u32 {
    // NaN も 0 として扱う
    if duration_secs.is_nan() || duration_secs <= 0.0 {
        return 0;
    }
    (duration_secs / SEG_SECS).ceil().max(1.0) as u32
}

/// 全部の断片を並べた一覧
pub fn playlist(duration_secs: f64) -> String {
    let n = segment_count(duration_secs);
    let mut out = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n");
    out.push_str(&format!("#EXT-X-TARGETDURATION:{}\n#EXT-X-MEDIA-SEQUENCE:0\n", SEG_SECS.ceil() as u32));
    for i in 0..n {
        let len = if i + 1 == n { duration_secs - SEG_SECS * i as f64 } else { SEG_SECS };
        out.push_str(&format!("#EXTINF:{:.3},\n{}\n", len.max(0.001), segment_name(i)));
    }
    out.push_str("#EXT-X-ENDLIST\n");
    out
}

pub fn segment_name(n: u32) -> String {
    format!("{n:05}.ts")
}

/// `00012.ts` → 12
pub fn parse_segment(name: &str) -> Option<u32> {
    let stem = name.strip_suffix(".ts")?;
    if stem.is_empty() || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    stem.parse().ok()
}

/// 変換したあとの高さ（元より大きくはしない）
pub fn output_height(src_height: u32, max_height: u32) -> u32 {
    if max_height == 0 || src_height == 0 || src_height <= max_height {
        src_height
    } else {
        max_height
    }
}

/// 映像のビットレート（kbps）。配信なので品質の値ではなくビットレートで決める（通信量の見当が付くように）
pub fn video_kbps(height: u32, quality: &str) -> u32 {
    let base: f64 = match height {
        h if h > 1440 => 16000.0,
        h if h > 1080 => 10000.0,
        h if h > 720 => 6000.0,
        h if h > 480 => 3500.0,
        _ => 2000.0,
    };
    let factor = match quality {
        "high" => 1.5,
        "low" => 0.6,
        _ => 1.0,
    };
    (base * factor).round() as u32
}

fn audio_kbps(quality: &str) -> u32 {
    match quality {
        "high" => 192,
        "low" => 96,
        _ => 160,
    }
}

/// エンコーダーごとの引数（ビットレートで決め、動きの多い場面で 1.5 倍まで使ってよいことにする。video-convert と同じ考え方）
pub fn encoder_args(encoder: &str, kbps: u32) -> Vec<String> {
    let rate = vec![
        "-b:v".to_string(),
        format!("{kbps}k"),
        "-maxrate".to_string(),
        format!("{}k", kbps * 3 / 2),
        "-bufsize".to_string(),
        format!("{}k", kbps * 2),
    ];
    let mut a: Vec<String> = match encoder {
        // 見ながら作るので、速さと画質の中ほど（p4）にする。forced-idr: 4 秒ごとに打つキーフレームを IDR にする
        // （IDR でないと HLS の断片の切れ目にならず、13 秒の動画が 1 つの断片になった。T241 で確かめた）
        "h264_nvenc" => ["-c:v", "h264_nvenc", "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-forced-idr", "1"].iter().map(|s| s.to_string()).collect(),
        "h264_amf" => ["-c:v", "h264_amf", "-quality", "balanced", "-rc", "vbr_peak", "-forced_idr", "1"].iter().map(|s| s.to_string()).collect(),
        _ => ["-c:v", "h264_mf", "-rate_control", "pc_vbr"].iter().map(|s| s.to_string()).collect(),
    };
    a.extend(rate);
    a.push("-pix_fmt".into());
    a.push(if encoder == "h264_nvenc" { "yuv420p" } else { "nv12" }.into());
    if encoder == "h264_mf_hw" {
        a.push("-hw_encoding".into());
        a.push("1".into());
    }
    a
}

/// 断片 `start` から終わりまで作る ffmpeg の引数
pub fn ffmpeg_args(input: &Path, dir: &Path, start: u32, src: Source, profile: &Profile) -> Vec<String> {
    let start_secs = SEG_SECS * start as f64;
    let height = output_height(src.height, profile.max_height);
    let mut a: Vec<String> = vec!["-hide_banner".into(), "-v".into(), "error".into()];
    // 頭からのときは -ss を付けない（付けると 0 秒へのシークで、頭の数フレームを落とす形式がある）
    if start > 0 {
        a.push("-ss".into());
        a.push(format!("{start_secs:.3}"));
    }
    a.push("-i".into());
    a.push(input.to_string_lossy().into_owned());
    for s in ["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"] {
        a.push(s.into());
    }
    a.extend(encoder_args(&profile.encoder, video_kbps(height, &profile.quality)));
    if profile.max_height > 0 && src.height > profile.max_height {
        // 幅は縦横比を保った偶数（4:2:0 は奇数の大きさを書けない）
        a.push("-vf".into());
        a.push(format!("scale=-2:{}", profile.max_height));
    }
    // キーフレームを 4 秒ごとに（断片の切れ目を揃える）。t は -ss の位置からの時刻で、start は 4 秒の倍数なので、
    // 頭からの時刻でも 4 秒ごとになる
    a.push("-force_key_frames".into());
    a.push(format!("expr:gte(t,n_forced*{SEG_SECS})"));
    for s in ["-c:a", "aac", "-ac", "2"] {
        a.push(s.into());
    }
    a.push("-b:a".into());
    a.push(format!("{}k", audio_kbps(&profile.quality)));
    if start > 0 {
        // 時刻を動画の頭からのままにする（途中から作った断片が、前に作った断片とつながるように）
        a.push("-output_ts_offset".into());
        a.push(format!("{start_secs:.3}"));
    }
    for s in ["-f", "hls", "-hls_time"] {
        a.push(s.into());
    }
    a.push(format!("{SEG_SECS}"));
    // temp_file: 書き終えてから名前を付ける（ある断片は書き終わっている）
    for s in ["-hls_segment_type", "mpegts", "-hls_list_size", "0", "-hls_flags", "temp_file+independent_segments", "-start_number"] {
        a.push(s.into());
    }
    a.push(start.to_string());
    a.push("-hls_segment_filename".into());
    a.push(dir.join("%05d.ts").to_string_lossy().into_owned());
    a.push("-y".into());
    // ffmpeg が書く一覧は使わない（こちらで全部の断片を並べた一覧を返す）
    a.push(dir.join(format!("ffmpeg-{start}.m3u8")).to_string_lossy().into_owned());
    a
}

#[derive(Debug)]
pub enum SegError {
    /// 動画の長さの外
    OutOfRange,
    /// 変換が失敗した・時間内にできなかった
    Failed(String),
    Core(CoreError),
}

impl From<CoreError> for SegError {
    fn from(e: CoreError) -> Self {
        SegError::Core(e)
    }
}

struct Job {
    job_id: String,
    key: String,
    start: u32,
    dir: PathBuf,
    last_used: Instant,
}

impl Job {
    /// 作り終えた断片のうち、start から続いている最後の次（= 今作っている断片）
    fn produced(&self, total: u32) -> u32 {
        let mut n = self.start;
        while n < total && self.dir.join(segment_name(n)).exists() {
            n += 1;
        }
        n
    }
}

#[derive(Default)]
pub struct Hls {
    /// メディアの ID → 変換
    jobs: tokio::sync::Mutex<HashMap<String, Job>>,
}

impl Hls {
    /// 断片のファイルを返す（無ければ作って待つ）
    #[allow(clippy::too_many_arguments)]
    pub async fn segment(
        self: &Arc<Self>,
        core: &Arc<Core>,
        cfg: &Config,
        media_id: &str,
        input: &Path,
        n: u32,
        src: Source,
        profile: &Profile,
    ) -> Result<PathBuf, SegError> {
        let total = segment_count(src.duration_secs);
        if n >= total {
            return Err(SegError::OutOfRange);
        }
        let dir = segments_dir(core, media_id, profile).await?;
        let file = dir.join(segment_name(n));
        if file.exists() {
            self.touch(media_id).await;
            return Ok(file);
        }
        self.ensure_job(core, cfg, media_id, input, &dir, n, total, src, profile).await?;

        let started = Instant::now();
        let mut last_check = Instant::now();
        while started.elapsed() < WAIT_SEGMENT {
            if file.exists() {
                self.touch(media_id).await;
                return Ok(file);
            }
            // 変換が終わった（失敗・止められた）のに無ければ、待っても来ない
            if last_check.elapsed() > Duration::from_secs(2) {
                last_check = Instant::now();
                let running = running_jobs(core).await?;
                let alive = self.jobs.lock().await.get(media_id).is_some_and(|j| running.contains(&j.job_id));
                if !alive {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    if file.exists() {
                        return Ok(file);
                    }
                    return Err(SegError::Failed("ffmpeg が断片を作らずに終わりました".into()));
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Err(SegError::Failed("時間内に断片ができませんでした".into()))
    }

    async fn touch(&self, media_id: &str) {
        if let Some(j) = self.jobs.lock().await.get_mut(media_id) {
            j.last_used = Instant::now();
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn ensure_job(
        self: &Arc<Self>,
        core: &Arc<Core>,
        cfg: &Config,
        media_id: &str,
        input: &Path,
        dir: &Path,
        n: u32,
        total: u32,
        src: Source,
        profile: &Profile,
    ) -> Result<(), SegError> {
        let key = profile.key();
        let running = running_jobs(core).await?;
        let mut jobs = self.jobs.lock().await;
        // 終わった変換は外す
        jobs.retain(|_, j| running.contains(&j.job_id));
        if let Some(j) = jobs.get_mut(media_id) {
            if j.key == key && j.start <= n && n <= j.produced(total) + LOOKAHEAD {
                j.last_used = Instant::now();
                return Ok(());
            }
        }
        // 作り直す（同じメディアの前の変換は止める）
        if let Some(old) = jobs.remove(media_id) {
            let _ = core.call("app.ffmpeg.cancel", json!({ "jobId": old.job_id })).await;
        }
        // 同時に変換する数を超えるなら、いちばん長く使われていないものを止める
        while jobs.len() >= MAX_JOBS {
            let Some(oldest) = jobs.iter().min_by_key(|(_, j)| j.last_used).map(|(k, _)| k.clone()) else { break };
            if let Some(j) = jobs.remove(&oldest) {
                let _ = core.call("app.ffmpeg.cancel", json!({ "jobId": j.job_id })).await;
            }
        }
        // 設定を変える前に作った断片は使わないので消す（同じメディアのほかの設定のフォルダ）
        if let Some(parent) = dir.parent() {
            remove_other_profiles(parent, &key);
        }
        let args = ffmpeg_args(input, dir, n, src, profile);
        let duration_ms = ((src.duration_secs - SEG_SECS * n as f64).max(0.0) * 1000.0) as u64;
        let r = core
            .call(
                "app.ffmpeg.start",
                json!({ "args": args, "options": { "durationMs": duration_ms, "limitThreads": true, "meta": { "mediaId": media_id, "hls": true } } }),
            )
            .await?;
        let job_id = r["jobId"].as_str().unwrap_or("").to_string();
        if job_id.is_empty() {
            return Err(SegError::Failed("変換を始められませんでした".into()));
        }
        jobs.insert(media_id.to_string(), Job { job_id, key, start: n, dir: dir.to_path_buf(), last_used: Instant::now() });
        drop(jobs);

        // 合計の上限を超えた分を消す（使っているメディアは消さない）
        let keep: Vec<String> = self.jobs.lock().await.keys().cloned().collect();
        let cap = u64::from(cfg.transcode_cache_gb) * 1024 * 1024 * 1024;
        if let Some(root) = cache_root(dir) {
            tokio::task::spawn_blocking(move || evict(&root, cap, &keep));
        }
        Ok(())
    }

    /// 頼まれなくなった変換を止める（5 秒ごとに見る）
    pub fn spawn_watchdog(self: &Arc<Self>, core: Arc<Core>) {
        let me = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let idle: Vec<String> = {
                    let mut jobs = me.jobs.lock().await;
                    let ids: Vec<String> = jobs.iter().filter(|(_, j)| j.last_used.elapsed() > IDLE_STOP).map(|(k, _)| k.clone()).collect();
                    ids.iter().filter_map(|k| jobs.remove(k).map(|j| j.job_id)).collect()
                };
                for job_id in idle {
                    let _ = core.call("app.ffmpeg.cancel", json!({ "jobId": job_id })).await;
                }
            }
        });
    }

    /// すべて止める（待ち受けを止めたとき）
    pub async fn stop_all(&self, core: &Core) {
        let ids: Vec<String> = self.jobs.lock().await.drain().map(|(_, j)| j.job_id).collect();
        for job_id in ids {
            let _ = core.call("app.ffmpeg.cancel", json!({ "jobId": job_id })).await;
        }
    }
}

async fn running_jobs(core: &Core) -> Result<Vec<String>, CoreError> {
    let v = core.call("app.ffmpeg.running", json!({})).await?;
    Ok(v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default())
}

/// `<Extension の置き場>/<2文字>/<id>/hls/<設定>/`
async fn segments_dir(core: &Core, media_id: &str, profile: &Profile) -> Result<PathBuf, SegError> {
    let v = core.call("app.thumb.getFrameDir", json!({ "mediaId": media_id })).await?;
    let base = v["path"].as_str().filter(|p| !p.is_empty()).ok_or_else(|| SegError::Failed("置き場が分かりません".into()))?;
    let dir = PathBuf::from(base).join("hls").join(profile.key());
    tokio::fs::create_dir_all(&dir).await.map_err(|e| SegError::Failed(e.to_string()))?;
    Ok(dir)
}

/// `<置き場>/<2文字>/<id>/hls/<設定>` から `<置き場>`
fn cache_root(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().nth(4).map(Path::to_path_buf)
}

fn remove_other_profiles(hls_dir: &Path, key: &str) {
    let Ok(rd) = std::fs::read_dir(hls_dir) else { return };
    for e in rd.flatten() {
        if e.file_name().to_string_lossy() != key && e.path().is_dir() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

fn dir_size_and_newest(dir: &Path) -> (u64, SystemTime) {
    let mut size = 0;
    let mut newest = SystemTime::UNIX_EPOCH;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            if m.is_dir() {
                stack.push(e.path());
            } else {
                size += m.len();
                if let Ok(t) = m.modified() {
                    newest = newest.max(t);
                }
            }
        }
    }
    (size, newest)
}

/// 断片の合計が上限を超えたら、最後に作った・使ったのが古いメディアから消す（`keep` のメディアは消さない）
pub fn evict(root: &Path, cap: u64, keep: &[String]) {
    let mut all: Vec<(String, PathBuf, u64, SystemTime)> = Vec::new();
    let Ok(shards) = std::fs::read_dir(root) else { return };
    for shard in shards.flatten() {
        let Ok(items) = std::fs::read_dir(shard.path()) else { continue };
        for item in items.flatten() {
            let hls = item.path().join("hls");
            if hls.is_dir() {
                let (size, newest) = dir_size_and_newest(&hls);
                all.push((item.file_name().to_string_lossy().into_owned(), hls, size, newest));
            }
        }
    }
    let mut total: u64 = all.iter().map(|x| x.2).sum();
    all.sort_by_key(|x| x.3);
    for (id, path, size, _) in all {
        if total <= cap {
            break;
        }
        if keep.contains(&id) {
            continue;
        }
        if std::fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

/// 設定と使えるエンコーダーから、変換に使う設定を決める（使えるものが無ければ None）
pub fn choose_profile(cfg: &Config, available: &[String]) -> Option<Profile> {
    let encoder = if cfg.transcode_encoder != "auto" && available.iter().any(|a| a == &cfg.transcode_encoder) {
        cfg.transcode_encoder.clone()
    } else {
        available.first()?.clone()
    };
    Some(Profile { encoder, max_height: cfg.transcode_max_height, quality: cfg.transcode_quality.clone() })
}

/// 本体の app.ffmpeg.h264Encoders（本体が覚えておくので、2 回目からはすぐ返る）
pub async fn available_encoders(core: &Core) -> Vec<String> {
    match core.call("app.ffmpeg.h264Encoders", json!({ "options": {} })).await {
        Ok(v) => v["available"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// 本体の playbackInfo から長さと高さ
pub fn source_from(info: &Value) -> Option<Source> {
    let ms = info["durationMs"].as_f64().filter(|v| *v > 0.0)?;
    Some(Source { duration_secs: ms / 1000.0, height: info["height"].as_u64().unwrap_or(0) as u32 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_lists_every_segment() {
        let p = playlist(10.5);
        assert_eq!(segment_count(10.5), 3);
        assert!(p.contains("#EXTINF:4.000,\n00000.ts\n#EXTINF:4.000,\n00001.ts\n#EXTINF:2.500,\n00002.ts\n#EXT-X-ENDLIST"));
        assert!(p.contains("#EXT-X-PLAYLIST-TYPE:VOD"));
        assert_eq!(segment_count(8.0), 2);
        assert_eq!(segment_count(0.0), 0);
    }

    #[test]
    fn segment_names_round_trip() {
        assert_eq!(segment_name(12), "00012.ts");
        assert_eq!(parse_segment("00012.ts"), Some(12));
        assert_eq!(parse_segment("12.ts"), Some(12));
        assert_eq!(parse_segment("../a.ts"), None);
        assert_eq!(parse_segment("00012.mp4"), None);
        assert_eq!(parse_segment(".ts"), None);
    }

    #[test]
    fn heights_and_bitrates() {
        assert_eq!(output_height(2160, 1080), 1080);
        assert_eq!(output_height(720, 1080), 720);
        assert_eq!(output_height(2160, 0), 2160);
        assert_eq!(video_kbps(1080, "standard"), 6000);
        assert_eq!(video_kbps(720, "standard"), 3500);
        assert_eq!(video_kbps(1080, "high"), 9000);
        assert_eq!(video_kbps(480, "low"), 1200);
    }

    #[test]
    fn args_seek_and_offset_only_after_the_start() {
        let p = Profile { encoder: "h264_nvenc".into(), max_height: 720, quality: "standard".into() };
        let src = Source { duration_secs: 60.0, height: 1080 };
        let head = ffmpeg_args(Path::new("C:/v/a.avi"), Path::new("C:/c/hls/k"), 0, src, &p);
        assert!(!head.contains(&"-ss".to_string()));
        assert!(!head.contains(&"-output_ts_offset".to_string()));
        let mid = ffmpeg_args(Path::new("C:/v/a.avi"), Path::new("C:/c/hls/k"), 3, src, &p);
        let at = |k: &str| mid.iter().position(|a| a == k).map(|i| mid[i + 1].clone());
        assert_eq!(at("-ss").as_deref(), Some("12.000"));
        assert_eq!(at("-output_ts_offset").as_deref(), Some("12.000"));
        assert_eq!(at("-start_number").as_deref(), Some("3"));
        assert_eq!(at("-vf").as_deref(), Some("scale=-2:720"));
        assert_eq!(at("-c:v").as_deref(), Some("h264_nvenc"));
        // 元が最大より小さければ縮めない
        let small = ffmpeg_args(Path::new("a"), Path::new("d"), 0, Source { duration_secs: 5.0, height: 480 }, &p);
        assert!(!small.contains(&"-vf".to_string()));
    }

    #[test]
    fn choose_profile_prefers_setting_then_first() {
        let mut cfg = Config::default();
        let avail = vec!["h264_nvenc".to_string(), "h264_mf".to_string()];
        assert_eq!(choose_profile(&cfg, &avail).unwrap().encoder, "h264_nvenc");
        cfg.transcode_encoder = "h264_mf".into();
        assert_eq!(choose_profile(&cfg, &avail).unwrap().encoder, "h264_mf");
        cfg.transcode_encoder = "h264_amf".into();
        assert_eq!(choose_profile(&cfg, &avail).unwrap().encoder, "h264_nvenc");
        assert!(choose_profile(&cfg, &[]).is_none());
    }

    #[test]
    fn evict_removes_oldest_but_keeps_active() {
        let root = std::env::temp_dir().join(format!("rv-evict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for (id, bytes) in [("aaaa1", 100usize), ("bbbb2", 100), ("cccc3", 100)] {
            let d = root.join(&id[..2]).join(id).join("hls").join("k");
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("00000.ts"), vec![0u8; bytes]).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        // aaaa1 がいちばん古いが使っている → bbbb2 を消す
        evict(&root, 200, &["aaaa1".to_string()]);
        assert!(root.join("aa/aaaa1/hls").exists());
        assert!(!root.join("bb/bbbb2/hls").exists());
        assert!(root.join("cc/cccc3/hls").exists());
        assert_eq!(cache_root(&root.join("cc/cccc3/hls/k")).unwrap(), root);
        let _ = std::fs::remove_dir_all(&root);
    }
}
