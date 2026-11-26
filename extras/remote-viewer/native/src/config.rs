// 設定（JS が app.storage に保存し、server/apply で渡す）

use serde::{Deserialize, Serialize};

/// 既定のポート（MCP サーバーは 38451）
pub const DEFAULT_PORT: u16 = 38452;
/// 縮小版にする長辺の既定（ユーザーと決めた。T184）
pub const DEFAULT_MAX_EDGE: u32 = 4096;
/// ログインの有効期限の既定（最後に使ってから。0 は無期限）
pub const DEFAULT_SESSION_DAYS: u32 = 30;
/// 変換した断片（HLS）の合計の上限の既定（GB。T241。ユーザーと決めた）
pub const DEFAULT_TRANSCODE_CACHE_GB: u32 = 10;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// 待ち受けるか（既定はオフ。Extension を入れただけでは待ち受けない）
    pub enabled: bool,
    /// LAN でも待ち受けるか（オフなら 127.0.0.1 だけ）
    pub lan: bool,
    pub port: u16,
    /// ブラウザから評価・タグを書き換えてよいか
    pub allow_write: bool,
    /// ログインの有効期限（最後に使ってからの日数。0 は無期限）
    pub session_days: u32,
    /// これより長辺が大きい画像は縮小版を送る
    pub max_edge: u32,
    /// 公開するソース（空ならすべて）
    pub library_ids: Vec<String>,
    /// このタグが付いたものは出さない（名前。MCP の除外タグと同じ）
    pub exclude_tags: Vec<String>,
    /// 動画を PC で変換して配る対象（T241）: "unsupported"（ブラウザで再生できないものだけ。既定）/ "all"（すべて）
    pub transcode: String,
    /// 変換したあとの最大の高さ（0 は元のまま）
    pub transcode_max_height: u32,
    /// 画質: "high" / "standard" / "low"
    pub transcode_quality: String,
    /// エンコーダー: "auto"（使えるものの先頭）か名前（h264_nvenc など）
    pub transcode_encoder: String,
    /// 変換した断片の合計の上限（GB）
    pub transcode_cache_gb: u32,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            enabled: false,
            lan: false,
            port: DEFAULT_PORT,
            allow_write: true,
            session_days: DEFAULT_SESSION_DAYS,
            max_edge: DEFAULT_MAX_EDGE,
            library_ids: Vec::new(),
            exclude_tags: Vec::new(),
            transcode: "unsupported".into(),
            transcode_max_height: 1080,
            transcode_quality: "standard".into(),
            transcode_encoder: "auto".into(),
            transcode_cache_gb: DEFAULT_TRANSCODE_CACHE_GB,
        }
    }
}

impl Config {
    /// 受け取った値を使える範囲に収める
    pub fn normalized(mut self) -> Self {
        if self.port < 1024 {
            self.port = DEFAULT_PORT;
        }
        self.max_edge = self.max_edge.clamp(256, 16384);
        self.session_days = self.session_days.min(3650);
        self.library_ids.retain(|s| !s.trim().is_empty());
        self.exclude_tags = self.exclude_tags.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        if !matches!(self.transcode.as_str(), "unsupported" | "all") {
            self.transcode = "unsupported".into();
        }
        if !matches!(self.transcode_max_height, 0 | 480 | 720 | 1080 | 1440 | 2160) {
            self.transcode_max_height = 1080;
        }
        if !matches!(self.transcode_quality.as_str(), "high" | "standard" | "low") {
            self.transcode_quality = "standard".into();
        }
        if self.transcode_encoder.trim().is_empty() {
            self.transcode_encoder = "auto".into();
        }
        self.transcode_cache_gb = self.transcode_cache_gb.clamp(1, 1000);
        self
    }

    /// 本体の app.media.query に渡す公開範囲
    pub fn restrict(&self, params: &mut serde_json::Value) {
        if !self.library_ids.is_empty() {
            params["libraryIds"] = serde_json::json!(self.library_ids);
        }
        if !self.exclude_tags.is_empty() {
            params["excludeTags"] = serde_json::json!(self.exclude_tags);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_missing_fields() {
        let c: Config = serde_json::from_str("{\"enabled\":true}").unwrap();
        assert!(c.enabled);
        assert_eq!(c.port, DEFAULT_PORT);
        assert_eq!(c.max_edge, DEFAULT_MAX_EDGE);
        assert!(c.allow_write);
    }

    #[test]
    fn normalized_clamps() {
        let c = Config { port: 80, max_edge: 10, session_days: 99999, exclude_tags: vec![" a ".into(), "".into()], ..Config::default() }
            .normalized();
        assert_eq!(c.port, DEFAULT_PORT);
        assert_eq!(c.max_edge, 256);
        assert_eq!(c.session_days, 3650);
        assert_eq!(c.exclude_tags, vec!["a".to_string()]);
        let t = Config { transcode: "x".into(), transcode_max_height: 999, transcode_quality: "".into(), transcode_cache_gb: 0, ..Config::default() }
            .normalized();
        assert_eq!(t.transcode, "unsupported");
        assert_eq!(t.transcode_max_height, 1080);
        assert_eq!(t.transcode_quality, "standard");
        assert_eq!(t.transcode_cache_gb, 1);
    }

    #[test]
    fn restrict_adds_only_what_is_set() {
        let mut p = serde_json::json!({});
        Config::default().restrict(&mut p);
        assert_eq!(p, serde_json::json!({}));
        let c = Config { library_ids: vec!["L1".into()], exclude_tags: vec!["NSFW".into()], ..Config::default() };
        c.restrict(&mut p);
        assert_eq!(p["libraryIds"], serde_json::json!(["L1"]));
        assert_eq!(p["excludeTags"], serde_json::json!(["NSFW"]));
    }
}
