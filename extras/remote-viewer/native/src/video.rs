// 動画をブラウザでどう再生させるか（T184）。元のファイルのまま送れるものだけ送り、ほかは「再生できません」と出す
// （ダウンロード・変換はしない）。以前は本体の入れ替え（app.media.remux）で TS・MKV を MP4 にして送っていたが、
// 本体から外した（T298。MP4 にしたいときは変換の Extension video-convert で元のファイルを置き換える）。
// 判定は本体の app.media.playbackInfo の値（ffprobe の形式名と ext_video_detail のコーデック）で行う。

#[derive(Debug, Clone, PartialEq)]
pub enum Play {
    /// 元のファイルをそのまま送る（Content-Type）
    Direct(&'static str),
    /// ブラウザでは再生できない（理由のキー: "videoCodec" / "audioCodec" / "container"）
    Unsupported(&'static str),
}

/// 今のブラウザがどれでも再生できる映像のコーデック（HEVC は Safari だけなので外す）
fn video_ok(codec: &str) -> bool {
    matches!(codec, "h264" | "vp8" | "vp9" | "av1")
}

/// MP4 に入れて再生できる音声
fn mp4_audio_ok(codec: &str) -> bool {
    matches!(codec, "aac" | "mp3" | "opus" | "flac")
}

/// WebM（Matroska）のまま再生できる組み合わせ
fn webm_ok(video: &str, audio: Option<&str>) -> bool {
    matches!(video, "vp8" | "vp9" | "av1") && audio.is_none_or(|a| matches!(a, "opus" | "vorbis"))
}

/// actual_format: ffprobe の format_name の先頭（"mov" / "matroska" / "mpegts" / "avi" など）。
/// ext: ファイルの拡張子（形式が取れていないときに使う）
pub fn decide(actual_format: Option<&str>, codec: Option<&str>, audio: Option<&str>, ext: &str) -> Play {
    let fmt = actual_format.map(|f| f.split(',').next().unwrap_or(f).trim().to_ascii_lowercase());
    let codec = codec.map(|c| c.trim().to_ascii_lowercase()).filter(|c| !c.is_empty());
    let audio = audio.map(|c| c.trim().to_ascii_lowercase()).filter(|c| !c.is_empty());
    let ext = ext.to_ascii_lowercase();

    if let Some(c) = &codec {
        if !video_ok(c) {
            return Play::Unsupported("videoCodec");
        }
    }
    let audio_mp4 = audio.as_deref().is_none_or(mp4_audio_ok);
    let container = fmt.clone().unwrap_or_else(|| match ext.as_str() {
        "mp4" | "m4v" | "mov" => "mov".into(),
        "webm" | "mkv" => "matroska".into(),
        other => other.into(),
    });
    match container.as_str() {
        "mov" | "mp4" => {
            if audio_mp4 {
                Play::Direct("video/mp4")
            } else {
                Play::Unsupported("audioCodec")
            }
        }
        "matroska" | "webm" => {
            // コーデックが分からないときは、拡張子が .webm ならそのまま試す
            let direct = match &codec {
                Some(c) => webm_ok(c, audio.as_deref()),
                None => ext == "webm",
            };
            if direct {
                Play::Direct("video/webm")
            } else {
                Play::Unsupported("container")
            }
        }
        // TS・AVI・FLV など: ブラウザはこの入れ物を読めない
        _ => Play::Unsupported("container"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decisions() {
        assert_eq!(decide(Some("mov,mp4,m4a,3gp,3g2,mj2"), Some("h264"), Some("aac"), "mp4"), Play::Direct("video/mp4"));
        assert_eq!(decide(Some("mpegts"), Some("h264"), Some("aac"), "ts"), Play::Unsupported("container"));
        assert_eq!(decide(Some("matroska,webm"), Some("vp9"), Some("opus"), "webm"), Play::Direct("video/webm"));
        assert_eq!(decide(Some("matroska,webm"), Some("h264"), Some("aac"), "mkv"), Play::Unsupported("container"));
        assert_eq!(decide(Some("mov,mp4"), Some("hevc"), Some("aac"), "mp4"), Play::Unsupported("videoCodec"));
        assert_eq!(decide(Some("avi"), Some("mpeg4"), Some("mp3"), "avi"), Play::Unsupported("videoCodec"));
        assert_eq!(decide(Some("mpegts"), Some("h264"), Some("ac3"), "ts"), Play::Unsupported("container"));
        // 音声なし
        assert_eq!(decide(Some("mov,mp4"), Some("h264"), None, "mp4"), Play::Direct("video/mp4"));
        // 形式が取れていない: 拡張子で
        assert_eq!(decide(None, None, None, "mp4"), Play::Direct("video/mp4"));
        assert_eq!(decide(None, None, None, "webm"), Play::Direct("video/webm"));
        assert_eq!(decide(None, None, None, "mkv"), Play::Unsupported("container"));
    }
}
