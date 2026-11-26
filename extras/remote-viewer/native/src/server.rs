// 待ち受け・ログイン・ブラウザ向けの API と配信（T184）。
//
// 守ること:
//   - 公開範囲（ソース・除外タグ）の外のものは、一覧にも 1 件の配信にも出さない。1 件ずつの配信は毎回
//     app.media.query の mediaIds で「一覧と同じ条件で見えるか」を確かめる（visible）
//   - ファイルのパスはブラウザから受け取らない。必ず本体の API（getFilePath / image.resized / extractEntry など）が返したものだけを送る
//   - 書き換え（評価・タグ）は設定で許したときだけ。ファイルには触らない
//   - POST / PUT は JSON だけを受け付ける（よそのサイトのフォームから送らせない。JSON の送信は事前確認が要り、こちらは許可しない）

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use axum::extract::{ConnectInfo, Path as UrlPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use crate::auth::{self, Auth};
use crate::config::Config;
use crate::core::{Core, CoreError};
use crate::files;
use crate::hls::{self, Hls};
use crate::netinfo;
use crate::video::{self, Play};

const COOKIE: &str = "wcrv";
/// keychain のキー（本体の keychain はプロファイルと Extension ごとの名前空間）
const KEY_TOKEN: &str = "access_token";
const KEY_PASSWORD: &str = "password_hash";
/// 1 回に返す件数の上限（無限スクロールで少しずつ読む）
const MAX_PAGE: i64 = 200;
/// 書庫のページの一覧を覚えておく数（めくるたびに書庫を開かない）
const PAGES_CACHE: usize = 32;
/// 画面のファイルの CSP。通信は自分（このサーバー）だけ。inline の script は使わない
const CSP: &str = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

#[derive(Default)]
struct Status {
    running: bool,
    bound_lan: bool,
    error: Option<String>,
}

pub struct Shared {
    core: Arc<Core>,
    config: RwLock<Config>,
    auth: Mutex<Auth>,
    web_dir: RwLock<Option<PathBuf>>,
    status: Mutex<Status>,
    pages: Mutex<HashMap<String, Vec<String>>>,
    secrets_loaded: Mutex<bool>,
    /// パブリックのネットワークの名前と調べた時刻（Windows に聞くのに時間がかかるので 30 秒覚えておく）
    public_nets: Mutex<Option<(std::time::Instant, Vec<String>)>>,
    /// 動画を変換しながら配る（T241）
    hls: Arc<Hls>,
}

struct Running {
    shutdown: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}

pub struct App {
    shared: Arc<Shared>,
    running: tokio::sync::Mutex<Option<Running>>,
}

type AppState = Arc<Shared>;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl App {
    pub fn new(core: Arc<Core>) -> Self {
        let hls = Arc::new(Hls::default());
        hls.spawn_watchdog(core.clone());
        App {
            shared: Arc::new(Shared {
                hls,
                core,
                config: RwLock::new(Config::default()),
                auth: Mutex::new(Auth::default()),
                web_dir: RwLock::new(None),
                status: Mutex::new(Status::default()),
                pages: Mutex::new(HashMap::new()),
                secrets_loaded: Mutex::new(false),
                public_nets: Mutex::new(None),
            }),
            running: tokio::sync::Mutex::new(None),
        }
    }

    pub async fn init(&self, web_dir: Option<PathBuf>, data_dir: Option<PathBuf>) {
        *self.shared.web_dir.write().unwrap() = web_dir;
        if let Some(d) = data_dir {
            lock(&self.shared.auth).set_path(d.join("sessions.json"));
        }
    }

    /// トークンとパスワードのハッシュを本体の keychain から読む（無ければトークンを作る）
    async fn ensure_secrets(&self) -> Result<(), String> {
        if *lock(&self.shared.secrets_loaded) {
            return Ok(());
        }
        let core = &self.shared.core;
        let token = core.call("app.keychain.get", json!({ "key": KEY_TOKEN })).await.map_err(|e| e.to_string())?;
        let token = match token.as_str().filter(|s| !s.is_empty()) {
            Some(t) => t.to_string(),
            None => {
                let t = auth::random_hex(24);
                core.call("app.keychain.set", json!({ "key": KEY_TOKEN, "value": t })).await.map_err(|e| e.to_string())?;
                t
            }
        };
        let password = core.call("app.keychain.get", json!({ "key": KEY_PASSWORD })).await.map_err(|e| e.to_string())?;
        {
            let mut a = lock(&self.shared.auth);
            a.token = Some(token);
            a.password_hash = password.as_str().filter(|s| !s.is_empty()).map(str::to_string);
        }
        *lock(&self.shared.secrets_loaded) = true;
        Ok(())
    }

    pub async fn stop(&self) {
        if let Some(r) = self.running.lock().await.take() {
            let _ = r.shutdown.send(());
            let _ = r.task.await;
        }
        // 待ち受けを止めたら、変換も止める（見る人がいない）
        self.shared.hls.stop_all(&self.shared.core).await;
        let mut s = lock(&self.shared.status);
        s.running = false;
        s.bound_lan = false;
    }

    /// 設定を受け取り、待ち受けを始め直す（オフなら止める）
    pub async fn apply(&self, params: Value) -> Result<Value, String> {
        let config: Config = serde_json::from_value::<Config>(params.get("config").cloned().unwrap_or(Value::Null))
            .unwrap_or_default()
            .normalized();
        *self.shared.config.write().unwrap() = config.clone();
        self.stop().await;
        lock(&self.shared.status).error = None;
        if !config.enabled {
            return Ok(self.status().await);
        }
        if let Err(e) = self.ensure_secrets().await {
            lock(&self.shared.status).error = Some(format!("secrets:{e}"));
            return Ok(self.status().await);
        }
        // LAN に公開しないときは 127.0.0.1 だけ。公開するときは全部のアドレス（IPv4）
        let addr: SocketAddr = if config.lan {
            ([0, 0, 0, 0], config.port).into()
        } else {
            ([127, 0, 0, 1], config.port).into()
        };
        let listener = match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => l,
            Err(e) => {
                let code = if e.kind() == std::io::ErrorKind::AddrInUse { "portInUse" } else { "bindFailed" };
                lock(&self.shared.status).error = Some(format!("{code}:{e}"));
                return Ok(self.status().await);
            }
        };
        let router = router(self.shared.clone());
        let (tx, rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let svc = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, svc)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await;
        });
        *self.running.lock().await = Some(Running { shutdown: tx, task });
        {
            let mut s = lock(&self.shared.status);
            s.running = true;
            s.bound_lan = config.lan;
        }
        Ok(self.status().await)
    }

    /// LAN に公開しているときだけ、パブリックのネットワークを調べる（30 秒覚えておく）
    async fn public_networks(&self, lan: bool) -> Vec<String> {
        if !lan {
            return Vec::new();
        }
        if let Some((at, list)) = lock(&self.shared.public_nets).as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(30) {
                return list.clone();
            }
        }
        let list = tokio::task::spawn_blocking(netinfo::public_networks).await.unwrap_or_default();
        *lock(&self.shared.public_nets) = Some((std::time::Instant::now(), list.clone()));
        list
    }

    pub async fn status(&self) -> Value {
        let config = self.shared.config.read().unwrap().clone();
        let lan_running = {
            let s = lock(&self.shared.status);
            s.running && s.bound_lan
        };
        let public_networks = self.public_networks(lan_running).await;
        let s = lock(&self.shared.status);
        let mut urls = vec![json!({ "kind": "local", "url": format!("http://127.0.0.1:{}/", config.port) })];
        if s.running && s.bound_lan {
            for ip in netinfo::lan_ipv4() {
                urls.push(json!({ "kind": "lan", "url": format!("http://{ip}:{}/", config.port) }));
            }
        }
        json!({
            "running": s.running,
            "lan": s.bound_lan,
            "port": config.port,
            "urls": urls,
            "error": s.error,
            "publicNetworks": public_networks,
        })
    }

    /// ログイン用の URL（トークン入り）と、その QR コード
    pub async fn login_url(&self, params: Value) -> Result<Value, String> {
        self.ensure_secrets().await?;
        let base = params.get("url").and_then(|v| v.as_str()).unwrap_or("");
        if !base.starts_with("http://") || !base.ends_with('/') {
            return Err(format!("url が正しくありません: {base}"));
        }
        let token = lock(&self.shared.auth).token.clone().unwrap_or_default();
        let url = format!("{base}auth?t={token}");
        let svg = netinfo::qr_svg(&url)?;
        Ok(json!({ "url": url, "svg": svg }))
    }

    pub async fn auth_status(&self) -> Value {
        let _ = self.ensure_secrets().await;
        let a = lock(&self.shared.auth);
        json!({ "hasPassword": a.password_hash.is_some(), "minPasswordLength": auth::MIN_PASSWORD_LEN })
    }

    pub async fn regenerate_token(&self) -> Result<Value, String> {
        self.ensure_secrets().await?;
        let t = auth::random_hex(24);
        self.shared
            .core
            .call("app.keychain.set", json!({ "key": KEY_TOKEN, "value": t }))
            .await
            .map_err(|e| e.to_string())?;
        lock(&self.shared.auth).token = Some(t);
        Ok(json!({ "ok": true }))
    }

    pub async fn set_password(&self, params: Value) -> Result<Value, String> {
        self.ensure_secrets().await?;
        let pw = params.get("password").and_then(|v| v.as_str()).unwrap_or("");
        if pw.chars().count() < auth::MIN_PASSWORD_LEN {
            return Err("passwordTooShort".to_string());
        }
        let hash = auth::hash_password(pw)?;
        self.shared
            .core
            .call("app.keychain.set", json!({ "key": KEY_PASSWORD, "value": hash }))
            .await
            .map_err(|e| e.to_string())?;
        lock(&self.shared.auth).password_hash = Some(hash);
        Ok(json!({ "ok": true }))
    }

    pub async fn clear_password(&self) -> Result<Value, String> {
        self.ensure_secrets().await?;
        self.shared
            .core
            .call("app.keychain.remove", json!({ "key": KEY_PASSWORD }))
            .await
            .map_err(|e| e.to_string())?;
        lock(&self.shared.auth).password_hash = None;
        Ok(json!({ "ok": true }))
    }

    pub async fn sessions(&self) -> Value {
        let days = self.shared.config.read().unwrap().session_days;
        let mut a = lock(&self.shared.auth);
        a.prune(days);
        let list: Vec<Value> = a
            .sessions
            .iter()
            .map(|s| json!({ "id": s.id, "label": s.label, "method": s.method, "createdAt": s.created_at, "lastSeen": s.last_seen }))
            .collect();
        json!(list)
    }

    pub async fn revoke_session(&self, params: Value) -> Result<Value, String> {
        let id = params.get("id").and_then(|v| v.as_str()).unwrap_or("");
        Ok(json!({ "removed": lock(&self.shared.auth).revoke(id) }))
    }

    pub async fn revoke_all_sessions(&self) -> Result<Value, String> {
        lock(&self.shared.auth).revoke_all();
        Ok(json!({ "ok": true }))
    }
}

// ─── ルーティング ─────────────────────────────────────────────

fn router(shared: AppState) -> Router {
    let private = Router::new()
        .route("/", get(index_page))
        .route("/api/config", get(api_config))
        .route("/api/media", get(api_media))
        .route("/api/sources", get(api_sources))
        .route("/api/folders", get(api_folders))
        .route("/api/dir", get(api_dir))
        .route("/api/tags", get(api_tags))
        .route("/api/item/{id}", get(api_item))
        .route("/api/item/{id}/rating", post(api_rating))
        .route("/api/item/{id}/tags", post(api_item_tags))
        .route("/api/item/{id}/viewed", post(api_viewed))
        .route("/api/item/{id}/folder-images", get(api_folder_images))
        .route("/api/item/{id}/folder-progress", post(api_folder_progress))
        .route("/api/video/{id}", get(api_video))
        .route("/api/archive/{id}/pages", get(api_pages))
        .route("/api/progress/{id}", get(api_progress_get).put(api_progress))
        .route("/api/video-progress/{id}", get(api_video_progress_get).put(api_video_progress))
        .route("/api/bookmarks", get(api_bookmarks).post(api_bookmark_change))
        .route("/api/bookmark-folders", get(api_bookmark_folders).post(api_bookmark_folder_change))
        .route("/api/history", get(api_history))
        .route("/api/history/clear", post(api_history_clear))
        .route("/api/history/remove", post(api_history_remove))
        .route("/api/logout", post(api_logout))
        .route("/thumb/{id}", get(thumb))
        .route("/image/{id}", get(image))
        .route("/video/{id}", get(video_file))
        .route("/hls/{id}/{file}", get(hls_file))
        .route("/archive/{id}/page/{n}", get(archive_page))
        .route_layer(middleware::from_fn_with_state(shared.clone(), require_session));
    Router::new()
        .route("/login", get(login_page))
        .route("/auth", get(auth_token))
        .route("/api/login", post(api_login))
        .route("/static/{file}", get(static_file))
        .merge(private)
        .with_state(shared)
}

fn error(status: StatusCode, code: &str) -> Response {
    (status, Json(json!({ "error": code }))).into_response()
}

fn core_error(e: CoreError) -> Response {
    eprintln!("[remote-viewer] 本体の API が失敗: {e}");
    let status = if e.code == -32004 { StatusCode::FORBIDDEN } else { StatusCode::INTERNAL_SERVER_ERROR };
    error(status, "core")
}

fn cookie_secret(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE)
        .map(|(_, v)| v.to_string())
}

fn session_cookie(secret: &str, days: u32) -> HeaderValue {
    // 期限なしの設定でもブラウザに覚えさせる期間は長めにとる（10 年）。期限はこちらの last_seen で決める
    let max_age = if days == 0 { 3650u64 * 86_400 } else { days as u64 * 86_400 };
    HeaderValue::from_str(&format!("{COOKIE}={secret}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}")).unwrap()
}

/// ログインが要るページ・API の手前。セッションが無ければ、画面は /login へ、API は 401
async fn require_session(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    let days = s.config.read().unwrap().session_days;
    let session = cookie_secret(req.headers()).and_then(|secret| lock(&s.auth).touch(&secret, days));
    match session {
        Some(sess) => {
            req.extensions_mut().insert(sess);
            next.run(req).await
        }
        None if req.uri().path() == "/" => Redirect::to("/login").into_response(),
        None => error(StatusCode::UNAUTHORIZED, "login"),
    }
}

// ─── 画面のファイル ─────────────────────────────────────────

fn web_file(s: &Shared, name: &str) -> Option<PathBuf> {
    // ファイル名だけを受け付ける（フォルダを辿らせない）
    if name.is_empty() || name.starts_with('.') || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return None;
    }
    let dir = s.web_dir.read().unwrap().clone()?;
    let p = dir.join(name);
    p.is_file().then_some(p)
}

fn mime_of(name: &str) -> &'static str {
    match Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        // ホーム画面のアプリの設定（T251）
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

async fn html_file(s: &Shared, name: &str) -> Response {
    let Some(p) = web_file(s, name) else { return StatusCode::NOT_FOUND.into_response() };
    match tokio::fs::read(&p).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CONTENT_SECURITY_POLICY, CSP),
                // URL にトークンを入れてログインするので、よそに Referer で漏らさない
                (header::REFERRER_POLICY, "no-referrer"),
                (header::CACHE_CONTROL, "no-cache"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn index_page(State(s): State<AppState>) -> Response {
    html_file(&s, "index.html").await
}

async fn login_page(State(s): State<AppState>, headers: HeaderMap) -> Response {
    // ログイン済みなら画面へ
    let days = s.config.read().unwrap().session_days;
    if let Some(secret) = cookie_secret(&headers) {
        if lock(&s.auth).touch(&secret, days).is_some() {
            return Redirect::to("/").into_response();
        }
    }
    html_file(&s, "login.html").await
}

async fn static_file(State(s): State<AppState>, UrlPath(file): UrlPath<String>, headers: HeaderMap) -> Response {
    match web_file(&s, &file) {
        Some(p) => files::serve(&p, mime_of(&file), &headers, 0).await,
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

// ─── ログイン ───────────────────────────────────────────────

fn user_agent(headers: &HeaderMap) -> String {
    headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

#[derive(Deserialize)]
struct TokenQuery {
    t: Option<String>,
}

/// QR コードの URL（/auth?t=<トークン>）。合えばセッションを作って画面へ
async fn auth_token(
    State(s): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let ip = peer.ip();
    let days = s.config.read().unwrap().session_days;
    let secret = {
        let mut a = lock(&s.auth);
        if a.locked(ip).is_some() {
            return Redirect::to("/login?e=locked").into_response();
        }
        let ok = match (&a.token, &q.t) {
            (Some(t), Some(given)) => auth::constant_eq(t, given),
            _ => false,
        };
        if !ok {
            a.record_failure(ip);
            return Redirect::to("/login?e=token").into_response();
        }
        a.clear_failures(ip);
        a.create_session(auth::device_label(&user_agent(&headers)), "qr")
    };
    let mut resp = Redirect::to("/").into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&secret, days));
    resp.headers_mut().insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    resp
}

#[derive(Deserialize)]
struct LoginBody {
    password: String,
}

async fn api_login(
    State(s): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> Response {
    let ip: IpAddr = peer.ip();
    let days = s.config.read().unwrap().session_days;
    let (hash, locked) = {
        let mut a = lock(&s.auth);
        (a.password_hash.clone(), a.locked(ip))
    };
    if let Some(secs) = locked {
        return (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "locked", "retryAfter": secs }))).into_response();
    }
    let Some(hash) = hash else { return error(StatusCode::FORBIDDEN, "noPassword") };
    // Argon2 の照合は重いので、待ち受けのスレッドを塞がない
    let pw = body.password;
    let ok = tokio::task::spawn_blocking(move || auth::verify_password(&pw, &hash)).await.unwrap_or(false);
    let mut a = lock(&s.auth);
    if !ok {
        a.record_failure(ip);
        return error(StatusCode::UNAUTHORIZED, "wrongPassword");
    }
    a.clear_failures(ip);
    let secret = a.create_session(auth::device_label(&user_agent(&headers)), "password");
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&secret, days));
    resp
}

async fn api_logout(State(s): State<AppState>, headers: HeaderMap, Json(_): Json<Value>) -> Response {
    if let Some(secret) = cookie_secret(&headers) {
        lock(&s.auth).revoke_secret(&secret);
    }
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_static("wcrv=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"));
    resp
}

// ─── 一覧 ───────────────────────────────────────────────────

impl Shared {
    fn config(&self) -> Config {
        self.config.read().unwrap().clone()
    }

    /// app.media.query に公開範囲を足して呼ぶ
    async fn query(&self, mut params: Value) -> Result<Value, CoreError> {
        self.config().restrict(&mut params);
        self.core.call("app.media.query", params).await
    }

    /// 一覧の 1 ページ。降順は「昇順の並びを後ろから読む」形にする（`reverse_by_ascending`）。
    /// 本体の検索は、並び替えの値が同じものを昇順でも降順でも登録した順に並べる。1 回のスキャンで取り込んだ
    /// ファイルは取り込み日時がみな同じなので、本体の降順のままだと「追加日」で昇順 / 降順を切り替えても
    /// 並びが変わらなかった。昇順の並び（値 → 登録した順）を逆から読めば、同じ値のものも含めて逆になる
    async fn list_page(&self, params: Value) -> Result<Value, CoreError> {
        let desc = params["order"].as_str() == Some("desc");
        let sort = params["sort"].as_str().unwrap_or("");
        if !desc || !reverse_by_ascending(sort) {
            return self.query(params).await;
        }
        let offset = params["offset"].as_i64().unwrap_or(0).max(0);
        let limit = params["limit"].as_i64().unwrap_or(60).max(1);
        let mut count = params.clone();
        count["order"] = json!("asc");
        count["offset"] = json!(0);
        count["limit"] = json!(1);
        let total = self.query(count).await?["total"].as_i64().unwrap_or(0);
        let (start, n) = match descending_window(total, offset, limit) {
            Some(w) => w,
            None => return Ok(json!({ "items": [], "total": total })),
        };
        let mut page = params;
        page["order"] = json!("asc");
        page["offset"] = json!(start);
        page["limit"] = json!(n);
        let mut r = self.query(page).await?;
        if let Some(items) = r["items"].as_array_mut() {
            items.reverse();
        }
        r["total"] = json!(total);
        Ok(r)
    }

    /// 1 件が公開範囲の中なら、その MediaItem（一覧と同じ条件で確かめる）
    async fn visible(&self, id: &str) -> Option<Value> {
        let r = self.query(json!({ "mediaIds": [id], "limit": 1 })).await.ok()?;
        r["items"].as_array().and_then(|a| a.first()).cloned()
    }

    fn library_allowed(&self, lib: &str) -> bool {
        let c = self.config();
        c.library_ids.is_empty() || c.library_ids.iter().any(|l| l == lib)
    }
}

#[derive(Deserialize)]
struct ListQuery {
    q: Option<String>,
    mode: Option<String>,
    sort: Option<String>,
    order: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
}

/// 画面の並び替えの名前を、本体の検索（search.rs の sort_order_clause）の名前にする。
/// 本体は知らない名前を黙って「追加日」にするので、名前（name）・ランダム（random）がそのままだと効かなかった。
/// ランダムは画面が決めた種を `random:<種>` で渡す（ページを読み足しても順番が崩れないように）
fn core_sort(sort: Option<&str>) -> String {
    match sort.unwrap_or("imported") {
        "name" => "filename".to_string(),
        "rating" => "rating".to_string(),
        "view_count" => "view_count".to_string(),
        "last_viewed" => "last_viewed".to_string(),
        // ファイラー向け（ファイルごとに値が違うので、昇順 / 降順がはっきり効く）
        "mtime" => "mtime".to_string(),
        "size" => "size".to_string(),
        s if s.strip_prefix("random:").is_some_and(|seed| !seed.is_empty() && seed.chars().all(|c| c.is_ascii_digit()) && seed.len() <= 9) => {
            s.to_string()
        }
        "random" => "random:1".to_string(),
        _ => "imported_at".to_string(),
    }
}

/// 降順を「昇順の逆読み」にする並び替え。評価・最後に見た日は、本体の降順が「評価なし・見ていないもの」を
/// 最後に置くので、逆読みにせず本体の降順を使う（逆読みにするとそれらが先頭に来る）。ランダムは向きが無い
fn reverse_by_ascending(core_sort: &str) -> bool {
    matches!(core_sort, "imported_at" | "filename" | "view_count" | "mtime" | "size")
}

/// 降順の offset..offset+limit に当たる、昇順での読み出し範囲（開始・件数）。範囲の外なら None
fn descending_window(total: i64, offset: i64, limit: i64) -> Option<(i64, i64)> {
    let remaining = total - offset;
    if remaining <= 0 {
        return None;
    }
    let n = limit.min(remaining);
    Some((remaining - n, n))
}

fn core_order(order: Option<&str>) -> &'static str {
    if order == Some("asc") {
        "asc"
    } else {
        "desc"
    }
}

fn list_params(q: &ListQuery, query: String) -> Value {
    json!({
        "query": query,
        "sort": core_sort(q.sort.as_deref()),
        "order": core_order(q.order.as_deref()),
        "offset": q.offset.unwrap_or(0).max(0),
        "limit": q.limit.unwrap_or(60).clamp(1, MAX_PAGE),
    })
}

/// 表示（動画用・漫画用）ごとに出す種類（ソースの一覧で検索したとき。ライブラリ全体から引く）
fn mode_query(mode: &str) -> &'static str {
    match mode {
        // 動画と、長さのある Web ブックマーク
        "video" => "type:has_video",
        // 書庫と画像（書庫の中のファイルは書庫として 1 冊で出す）
        "manga" => "type:archive type:image -type:virtual",
        _ => "-type:virtual",
    }
}

async fn api_media(State(s): State<AppState>, Query(q): Query<ListQuery>) -> Response {
    let mode = mode_query(q.mode.as_deref().unwrap_or(""));
    let query = format!("{mode} {}", q.q.as_deref().unwrap_or("")).trim().to_string();
    match s.list_page(list_params(&q, query)).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

async fn api_sources(State(s): State<AppState>) -> Response {
    match s.core.call("app.source.list", json!({})).await {
        Ok(v) => {
            let list: Vec<Value> = v
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|src| s.library_allowed(src["library_id"].as_str().unwrap_or("")))
                .map(|src| json!({ "libraryId": src["library_id"], "name": src["name"], "relativeRoot": src["relative_root"] }))
                .collect();
            Json(json!(list)).into_response()
        }
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct FolderQuery {
    lib: String,
    path: Option<String>,
}

async fn api_folders(State(s): State<AppState>, Query(q): Query<FolderQuery>) -> Response {
    if !s.library_allowed(&q.lib) {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let mut params = json!({ "libraryId": q.lib });
    if let Some(p) = q.path.as_deref().filter(|p| !p.is_empty()) {
        params["storagePath"] = json!(p);
    }
    match s.core.call("app.source.childFolders", params).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct DirQuery {
    lib: String,
    path: Option<String>,
    q: Option<String>,
    /// 表示（video / manga / files）。そのフォルダの直下のうち、表示に合う種類だけを返す
    mode: Option<String>,
    sort: Option<String>,
    order: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
}

/// フォルダの直下の種類の絞り込み（表示ごと。dir: には書庫の中のファイルを外す -type:virtual を別に付ける）
fn dir_mode_query(mode: &str) -> &'static str {
    match mode {
        "video" => "type:has_video",
        "manga" => "type:archive type:image",
        _ => "",
    }
}

/// フォルダの直下のファイル（3 つの表示で共有する「今いる場所」）。検索の dir:{ソース}:{パス}（直下だけ。T233）
async fn api_dir(State(s): State<AppState>, Query(q): Query<DirQuery>) -> Response {
    if !s.library_allowed(&q.lib) || q.lib.contains(char::is_whitespace) {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let path = q.path.as_deref().unwrap_or("").replace(' ', "%20");
    let mode = dir_mode_query(q.mode.as_deref().unwrap_or(""));
    let query = format!("dir:{}:{} -type:virtual {} {}", q.lib, path, mode, q.q.as_deref().unwrap_or("")).trim().to_string();
    let lq = ListQuery { q: None, mode: None, sort: q.sort.clone(), order: q.order.clone(), offset: q.offset, limit: q.limit };
    match s.list_page(list_params(&lq, query)).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct TagQuery {
    q: Option<String>,
}

async fn api_tags(State(s): State<AppState>, Query(q): Query<TagQuery>) -> Response {
    match s.core.call("app.tags.list", json!({ "query": q.q.unwrap_or_default(), "limit": 20 })).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

async fn api_config(State(s): State<AppState>) -> Response {
    let c = s.config();
    let viewer = s.core.call("app.viewer.getSettings", json!({})).await.unwrap_or(json!({}));
    Json(json!({ "allowWrite": c.allow_write, "maxEdge": c.max_edge, "viewer": viewer })).into_response()
}

// ─── 1 件 ───────────────────────────────────────────────────

async fn api_item(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    let tags = s.core.call("app.tags.listForMedia", json!({ "mediaId": id })).await.unwrap_or(json!([]));
    // 除外タグは一覧にも出さないので、タグの一覧からも外す
    let excluded = s.config().exclude_tags;
    let tags: Vec<Value> = tags
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|t| !excluded.iter().any(|x| Some(x.as_str()) == t["name"].as_str()))
        .collect();
    // 場所（ソースの名前とフォルダの名前の並び）。ビューアーの閉じるボタンに出す。求められなくても情報は返す
    let location = match locate(&s, &id).await {
        Ok(Some(l)) => json!({ "libName": l.lib_name, "folders": l.crumbs.iter().map(|c| c.name.clone()).collect::<Vec<_>>() }),
        _ => Value::Null,
    };
    Json(json!({ "item": item, "tags": tags, "allowWrite": s.config().allow_write, "location": location })).into_response()
}

#[derive(Deserialize)]
struct RatingBody {
    rating: Option<i64>,
}

async fn api_rating(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Json(b): Json<RatingBody>) -> Response {
    if !s.config().allow_write {
        return error(StatusCode::FORBIDDEN, "readOnly");
    }
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    if b.rating.is_some_and(|r| !(1..=5).contains(&r)) {
        return error(StatusCode::BAD_REQUEST, "rating");
    }
    match s.core.call("app.media.setRating", json!({ "mediaId": id, "rating": b.rating })).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct TagBody {
    add: Option<String>,
    remove: Option<String>,
}

async fn api_item_tags(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Json(b): Json<TagBody>) -> Response {
    if !s.config().allow_write {
        return error(StatusCode::FORBIDDEN, "readOnly");
    }
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let (method, name) = match (b.add, b.remove) {
        (Some(n), None) => ("app.tags.add", n),
        (None, Some(n)) => ("app.tags.remove", n),
        _ => return error(StatusCode::BAD_REQUEST, "tag"),
    };
    let name = name.trim().to_string();
    if name.is_empty() {
        return error(StatusCode::BAD_REQUEST, "tag");
    }
    match s.core.call(method, json!({ "mediaId": id, "tagName": name })).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => core_error(e),
    }
}

/// 開いたことの記録。本体の閲覧の記録（閲覧回数・最終閲覧日時）と、履歴（`history: false` なら足さない。
/// 画像を前後に送って見た分は閲覧回数だけ記録し、履歴は押して開いた 1 枚だけにするため）
async fn api_viewed(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Json(b): Json<Value>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    // 閲覧の記録は付け足しなので、失敗しても見るのは止めない
    let _ = s.core.call("app.media.recordView", json!({ "mediaId": id })).await;
    if b["history"].as_bool() != Some(false) {
        if let Err(e) = record_history(&s, &id, &item).await {
            eprintln!("[remote-viewer] 履歴に足せません ({id}): {e}");
        }
    }
    Json(json!({ "ok": true })).into_response()
}

// ─── 配信 ───────────────────────────────────────────────────

// ─── 同じフォルダの画像（画像を書庫と同じビューアーでめくる） ─────────

/// 1 つのフォルダから返す画像の上限（応答が大きくなりすぎないように）
const FOLDER_IMAGES_MAX: usize = 5000;

fn folder_progress_key(lib: &str, path: &str) -> String {
    format!("folderprogress:{lib}:{path}")
}

#[derive(Deserialize)]
struct SortQuery {
    sort: Option<String>,
    order: Option<String>,
}

/// その画像のあるフォルダの直下の画像（動画・書庫・ほかのファイル・書庫の中の画像は入れない）を、画面の並びで返す。
/// 開いた画像の位置（index）と、そのフォルダで最後に見た画像の位置（progress。無ければ null）も返す
async fn api_folder_images(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Query(q): Query<SortQuery>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    if item["media_type"].as_str() != Some("image") {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    // 幅と高さは、縮小して送った画像にだけ「元の大きさで見る」を出すのに使う
    let slim = |v: &Value| json!({ "media_id": v["media_id"], "filename": v["filename"], "media_type": v["media_type"], "width": v["width"], "height": v["height"] });
    // ソースの外（場所を求められない）なら、その 1 枚だけ
    let alone = Json(json!({ "items": [slim(&item)], "index": 0, "progress": Value::Null })).into_response();
    let Ok(Some(loc)) = locate(&s, &id).await else { return alone };
    let query = format!("dir:{}:{} -type:virtual type:image", loc.lib, loc.path.replace(' ', "%20"));
    let mut items: Vec<Value> = Vec::new();
    let mut offset: i64 = 0;
    loop {
        let lq = ListQuery { q: None, mode: None, sort: q.sort.clone(), order: q.order.clone(), offset: Some(offset), limit: Some(MAX_PAGE) };
        let r = match s.list_page(list_params(&lq, query.clone())).await {
            Ok(r) => r,
            Err(e) => return core_error(e),
        };
        let page = r["items"].as_array().cloned().unwrap_or_default();
        let n = page.len() as i64;
        items.extend(page.iter().map(slim));
        offset += n;
        if n == 0 || offset >= r["total"].as_i64().unwrap_or(0) || items.len() >= FOLDER_IMAGES_MAX {
            break;
        }
    }
    let pos = |mid: &str| items.iter().position(|v| v["media_id"].as_str() == Some(mid));
    // 上限より後ろの画像を開いたときは、その 1 枚だけ
    let Some(index) = pos(&id) else { return alone };
    let saved = s
        .core
        .call("app.storage.get", json!({ "key": folder_progress_key(&loc.lib, &loc.path) }))
        .await
        .ok()
        .and_then(|v| v.as_str().and_then(|t| serde_json::from_str::<Value>(t).ok()));
    // 覚えていた画像が今もフォルダにあれば、その位置（並び替えても同じ画像の位置になる）
    let progress = saved
        .and_then(|p| p["mediaId"].as_str().and_then(&pos))
        .map(|i| json!({ "index": i }))
        .unwrap_or(Value::Null);
    Json(json!({ "items": items, "index": index, "progress": progress })).into_response()
}

/// そのフォルダで最後に見た画像を覚える（フォルダごとに 1 つ。機器をまたいで共有）
async fn api_folder_progress(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    if item["media_type"].as_str() != Some("image") {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let loc = match locate(&s, &id).await {
        Ok(Some(l)) => l,
        Ok(None) => return Json(json!({ "ok": true })).into_response(), // ソースの外は覚えない
        Err(e) => return core_error(e),
    };
    let value = json!({ "mediaId": id, "at": auth::now_ms() }).to_string();
    match s.core.call("app.storage.set", json!({ "key": folder_progress_key(&loc.lib, &loc.path), "value": value })).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct SizeQuery {
    size: Option<String>,
}

async fn thumb(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Query(q): Query<SizeQuery>, headers: HeaderMap) -> Response {
    if s.visible(&id).await.is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let size = if q.size.as_deref() == Some("l") { "l" } else { "s" };
    match s.core.call("app.thumb.getPath", json!({ "mediaId": id, "size": size })).await {
        Ok(v) if v["exists"].as_bool() == Some(true) => {
            files::serve(Path::new(v["path"].as_str().unwrap_or("")), "image/webp", &headers, 600).await
        }
        Ok(_) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct ImageQuery {
    orig: Option<String>,
}

async fn image(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Query(q): Query<ImageQuery>, headers: HeaderMap) -> Response {
    let Some(item) = s.visible(&id).await else { return StatusCode::NOT_FOUND.into_response() };
    if item["media_type"].as_str() != Some("image") {
        return StatusCode::NOT_FOUND.into_response();
    }
    // 「元の大きさで見る」でも、ブラウザが表示できない形式は変換する（maxEdge なし = 形式の変換だけ）
    let mut params = json!({ "mediaId": id });
    if q.orig.is_none() {
        params["maxEdge"] = json!(s.config().max_edge);
    }
    // 書庫の中の画像は、縮めずに済むなら中身で受け取る（本体のキャッシュに写さない。T282）
    params["inline"] = json!(true);
    match s.core.call("app.image.resized", params).await {
        Ok(v) => files::serve_delivered(&v, &headers, 3600).await,
        Err(e) => core_error(e),
    }
}

fn file_ext(item: &Value) -> String {
    Path::new(item["filename"].as_str().unwrap_or("")).extension().and_then(|e| e.to_str()).unwrap_or("").to_string()
}

/// 再生の仕方と、本体の playbackInfo（長さ・大きさは変換に使う。T241）
async fn decide_video_info(s: &Shared, id: &str, item: &Value) -> Result<(Play, Value), CoreError> {
    let info = s.core.call("app.media.playbackInfo", json!({ "mediaId": id })).await?;
    let play = video::decide(info["actualFormat"].as_str(), info["codec"].as_str(), info["audioCodec"].as_str(), &file_ext(item));
    Ok((play, info))
}

/// 動画を再生できるか
async fn api_video(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    if item["media_type"].as_str() == Some("web_bookmark") {
        return Json(json!({ "status": "external", "url": item["source_url"] })).into_response();
    }
    if item["media_type"].as_str() != Some("video") {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let (play, info) = match decide_video_info(&s, &id, &item).await {
        Ok(v) => v,
        Err(e) => return core_error(e),
    };
    if transcode_profile(&s, &play, &info).await.is_some() {
        return Json(json!({ "status": "ready", "src": format!("/hls/{id}/index.m3u8"), "hls": true })).into_response();
    }
    match play {
        Play::Direct(_) => Json(json!({ "status": "ready", "src": format!("/video/{id}") })).into_response(),
        Play::Unsupported(reason) => Json(json!({ "status": "unsupported", "reason": reason })).into_response(),
    }
}

/// 変換して配るなら、その設定（T241）。設定の「変換の対象」がすべてか、ブラウザで再生できないとき。
/// 使えるエンコーダーが無い・長さが分からない（断片を並べられない）ときは変換しない（今までの動きに戻る）
async fn transcode_profile(s: &Shared, play: &Play, info: &Value) -> Option<(hls::Profile, hls::Source)> {
    let cfg = s.config();
    let wanted = cfg.transcode == "all" || matches!(play, Play::Unsupported(_));
    if !wanted {
        return None;
    }
    let src = hls::source_from(info)?;
    let available = hls::available_encoders(&s.core).await;
    let profile = hls::choose_profile(&cfg, &available)?;
    Some((profile, src))
}

/// 変換しながら配る HLS の一覧（`index.m3u8`）と断片（`00012.ts`）
async fn hls_file(State(s): State<AppState>, UrlPath((id, file)): UrlPath<(String, String)>) -> Response {
    let Some(item) = s.visible(&id).await else { return StatusCode::NOT_FOUND.into_response() };
    if item["media_type"].as_str() != Some("video") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (play, info) = match decide_video_info(&s, &id, &item).await {
        Ok(v) => v,
        Err(e) => return core_error(e),
    };
    let Some((profile, src)) = transcode_profile(&s, &play, &info).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if file == "index.m3u8" {
        let mut out = HeaderMap::new();
        out.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.apple.mpegurl"));
        out.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return (out, hls::playlist(src.duration_secs)).into_response();
    }
    let Some(n) = hls::parse_segment(&file) else { return StatusCode::NOT_FOUND.into_response() };
    let input = match s.core.call("app.media.getFilePath", json!({ "mediaId": id })).await {
        Ok(v) => PathBuf::from(v["path"].as_str().unwrap_or("")),
        Err(e) => return core_error(e),
    };
    match s.hls.segment(&s.core, &s.config(), &id, &input, n, src, &profile).await {
        Ok(path) => files::serve(&path, "video/mp2t", &HeaderMap::new(), 3600).await,
        Err(hls::SegError::OutOfRange) => StatusCode::NOT_FOUND.into_response(),
        Err(hls::SegError::Core(e)) => core_error(e),
        Err(hls::SegError::Failed(msg)) => {
            eprintln!("[remote-viewer] 変換できませんでした ({id} の {n}): {msg}");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

async fn video_file(State(s): State<AppState>, UrlPath(id): UrlPath<String>, headers: HeaderMap) -> Response {
    let Some(item) = s.visible(&id).await else { return StatusCode::NOT_FOUND.into_response() };
    if item["media_type"].as_str() != Some("video") {
        return StatusCode::NOT_FOUND.into_response();
    }
    // 「すべて変換する」の設定のときも、再生できるものは元のファイルのまま送る（設定を変える前に開いた画面から頼まれる）
    let (play, _) = match decide_video_info(&s, &id, &item).await {
        Ok(v) => v,
        Err(e) => return core_error(e),
    };
    match play {
        Play::Direct(mime) => match s.core.call("app.media.getFilePath", json!({ "mediaId": id })).await {
            Ok(v) => files::serve(Path::new(v["path"].as_str().unwrap_or("")), mime, &headers, 0).await,
            Err(e) => core_error(e),
        },
        Play::Unsupported(_) => StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response(),
    }
}

/// 書庫の画像のページ（本体のビューアーと同じ並び）。
/// 本体の `app.archive.listEntries` はページ順（エントリのパスの自然順。本体の T248）で返すので、ここでは並べ替えない
/// （以前の `sort()` はバイト順で、`9 → 100 → 10` のように並んでいた）
async fn archive_pages(s: &Shared, id: &str) -> Result<Vec<String>, CoreError> {
    if let Some(p) = lock(&s.pages).get(id) {
        return Ok(p.clone());
    }
    let entries = s.core.call("app.archive.listEntries", json!({ "mediaId": id })).await?;
    let pages: Vec<String> = entries
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e["hasImage"].as_bool() == Some(true))
        .filter_map(|e| e["entryPath"].as_str().map(str::to_string))
        .collect();
    let mut cache = lock(&s.pages);
    if cache.len() >= PAGES_CACHE {
        cache.clear();
    }
    cache.insert(id.to_string(), pages.clone());
    Ok(pages)
}

fn progress_key(id: &str) -> String {
    format!("progress:{id}")
}

async fn api_pages(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(item) = s.visible(&id).await else { return error(StatusCode::NOT_FOUND, "notFound") };
    if item["media_type"].as_str() != Some("archive") {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let pages = match archive_pages(&s, &id).await {
        Ok(p) => p,
        Err(e) => return core_error(e),
    };
    // 続きから読む（書庫ごとに最後に読んだページ。機器をまたいで共有）
    let progress = s
        .core
        .call("app.storage.get", json!({ "key": progress_key(&id) }))
        .await
        .ok()
        .and_then(|v| v.as_str().and_then(|t| serde_json::from_str::<Value>(t).ok()))
        .unwrap_or(Value::Null);
    let names: Vec<String> = pages.iter().map(|p| p.rsplit(['/', '\\']).next().unwrap_or(p).to_string()).collect();
    Json(json!({ "count": pages.len(), "names": names, "progress": progress })).into_response()
}

#[derive(Deserialize)]
struct PageQuery {
    orig: Option<String>,
    /// ページの一覧の小さな画像用（長辺）
    w: Option<u32>,
}

async fn archive_page(
    State(s): State<AppState>,
    UrlPath((id, n)): UrlPath<(String, usize)>,
    Query(q): Query<PageQuery>,
    headers: HeaderMap,
) -> Response {
    if s.visible(&id).await.is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let pages = match archive_pages(&s, &id).await {
        Ok(p) => p,
        Err(e) => return core_error(e),
    };
    let Some(entry) = pages.get(n) else { return StatusCode::NOT_FOUND.into_response() };
    // 縮めずに済むページは中身で受け取る（本体のキャッシュに原寸の写しを溜めない。T282）
    let mut params = json!({ "archiveMediaId": id, "entryPath": entry, "inline": true });
    match (q.w, q.orig.is_some()) {
        (Some(w), _) => params["maxEdge"] = json!(w),
        (None, false) => params["maxEdge"] = json!(s.config().max_edge),
        (None, true) => {}
    }
    match s.core.call("app.archive.extractEntry", params).await {
        Ok(v) => files::serve_delivered(&v, &headers, 3600).await,
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct ProgressBody {
    page: u64,
    total: u64,
}

/// 続きの記録だけ（書庫の中身は読まない）。開く前に「続きから / 最初から」を尋ねるのに使う
async fn api_progress_get(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let progress = s
        .core
        .call("app.storage.get", json!({ "key": progress_key(&id) }))
        .await
        .ok()
        .and_then(|v| v.as_str().and_then(|t| serde_json::from_str::<Value>(t).ok()))
        .unwrap_or(Value::Null);
    Json(json!({ "progress": progress })).into_response()
}

async fn api_progress(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Json(b): Json<ProgressBody>) -> Response {
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let value = json!({ "page": b.page, "total": b.total, "at": auth::now_ms() }).to_string();
    match s.core.call("app.storage.set", json!({ "key": progress_key(&id), "value": value })).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => core_error(e),
    }
}

// ─── 動画の続き（T249。ユーザーから）──────────────────────────
// 動画ごとに最後に見ていた位置（秒）を覚える。書庫の続き（progress:<id>）と同じく、機器をまたいで共有する
// （Extension の保存 app.storage の videoprogress:<id>）。見始め・見終わりの位置は画面が消すように送る

fn video_progress_key(id: &str) -> String {
    format!("videoprogress:{id}")
}

#[derive(Deserialize)]
struct VideoProgressBody {
    /// 再生位置（秒）。0 以下なら記録を消す
    position: f64,
    /// 動画の長さ（秒。分からなければ 0）
    duration: f64,
}

/// 動画の続きの記録だけを返す（`{ progress: { position, duration, at } | null }`）。開く前に「続きから / 最初から」を尋ねるのに使う
async fn api_video_progress_get(State(s): State<AppState>, UrlPath(id): UrlPath<String>) -> Response {
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    let progress = s
        .core
        .call("app.storage.get", json!({ "key": video_progress_key(&id) }))
        .await
        .ok()
        .and_then(|v| v.as_str().and_then(|t| serde_json::from_str::<Value>(t).ok()))
        .unwrap_or(Value::Null);
    Json(json!({ "progress": progress })).into_response()
}

async fn api_video_progress(State(s): State<AppState>, UrlPath(id): UrlPath<String>, Json(b): Json<VideoProgressBody>) -> Response {
    if s.visible(&id).await.is_none() {
        return error(StatusCode::NOT_FOUND, "notFound");
    }
    // 数でない値（NaN・無限）は保存しない（読み戻したときに JSON にならないため）
    if !b.position.is_finite() || !b.duration.is_finite() {
        return error(StatusCode::BAD_REQUEST, "position");
    }
    let key = video_progress_key(&id);
    let result = if b.position <= 0.0 {
        s.core.call("app.storage.remove", json!({ "key": key })).await
    } else {
        let value = json!({ "position": b.position, "duration": b.duration.max(0.0), "at": auth::now_ms() }).to_string();
        s.core.call("app.storage.set", json!({ "key": key, "value": value })).await
    };
    match result {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => core_error(e),
    }
}


// ─── フォルダのブックマーク ─────────────────────────────────
// サイドバーの「ブックマーク」に並ぶ、フォルダへの近道（T184。ユーザーから）。機器をまたいで同じものが出るよう、
// Extension の保存（app.storage の bookmarks）に置く。公開しないソースのものは一覧に出さない

const BOOKMARKS_KEY: &str = "bookmarks";
/// ブックマークの数の上限（保存が大きくなりすぎないように）
const MAX_BOOKMARKS: usize = 200;
/// パンくず（フォルダの深さ）の上限
const MAX_CRUMBS: usize = 64;

#[derive(Debug, Clone, serde::Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Crumb {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, serde::Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    /// ソース（library_id）
    pub lib: String,
    /// ソースの名前（パンくずの先頭）
    pub lib_name: String,
    /// フォルダの storagePath（空ならソースの直下）
    pub path: String,
    /// ソースからそのフォルダまでのパンくず（ソースは含まない）
    pub crumbs: Vec<Crumb>,
    #[serde(default)]
    pub added_at: u64,
    /// 入っているブックマークのフォルダの ID（無ければいちばん上。T249）。以前の保存には無い
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

impl Bookmark {
    fn same_place(&self, lib: &str, path: &str) -> bool {
        self.lib == lib && self.path == path
    }

    /// 受け取った値が使える形か（長さ・深さ・空でないか）
    fn valid(&self) -> bool {
        let short = |s: &str| s.chars().count() <= 1024;
        !self.lib.is_empty()
            && short(&self.lib)
            && short(&self.lib_name)
            && short(&self.path)
            && self.crumbs.len() <= MAX_CRUMBS
            && self.crumbs.iter().all(|c| short(&c.name) && short(&c.path) && !c.name.is_empty())
    }
}

/// 保存のブックマークを読む（壊れていれば空）
async fn load_bookmarks(s: &Shared) -> Result<Vec<Bookmark>, CoreError> {
    let raw = s.core.call("app.storage.get", json!({ "key": BOOKMARKS_KEY })).await?;
    Ok(raw.as_str().and_then(|t| serde_json::from_str::<Vec<Bookmark>>(t).ok()).unwrap_or_default())
}

async fn save_bookmarks(s: &Shared, list: &[Bookmark]) -> Result<(), CoreError> {
    let value = serde_json::to_string(list).unwrap_or_else(|_| "[]".into());
    s.core.call("app.storage.set", json!({ "key": BOOKMARKS_KEY, "value": value })).await?;
    Ok(())
}

/// 公開しているソースのものだけ（追加した順）
fn visible_bookmarks(s: &Shared, list: Vec<Bookmark>) -> Vec<Bookmark> {
    list.into_iter().filter(|b| s.library_allowed(&b.lib)).collect()
}

async fn api_bookmarks(State(s): State<AppState>) -> Response {
    match load_bookmarks(&s).await {
        Ok(list) => Json(visible_bookmarks(&s, list)).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct BookmarkBody {
    add: Option<Bookmark>,
    remove: Option<BookmarkPlace>,
    /// ブックマークをフォルダへ移す（folder が null ならいちばん上へ。T249）
    #[serde(rename = "move")]
    move_to: Option<BookmarkMove>,
}

#[derive(Deserialize)]
struct BookmarkPlace {
    lib: String,
    path: String,
}

#[derive(Deserialize)]
struct BookmarkMove {
    lib: String,
    path: String,
    folder: Option<String>,
    /// このブックマークの前に並べる（T250。無い・見つからなければ、そのフォルダの最後）
    #[serde(default)]
    before: Option<BookmarkPlace>,
}

/// ブックマークを移す: フォルダを変え、`before` の前（無ければ最後）に並べる。並びは保存の配列の順
fn move_bookmark(list: &mut Vec<Bookmark>, mv: &BookmarkMove) -> bool {
    let Some(from) = list.iter().position(|x| x.same_place(&mv.lib, &mv.path)) else { return false };
    let mut bm = list.remove(from);
    bm.folder = mv.folder.clone();
    let at = mv
        .before
        .as_ref()
        .and_then(|b| list.iter().position(|x| x.same_place(&b.lib, &b.path)))
        .unwrap_or(list.len());
    list.insert(at, bm);
    true
}

/// ブックマークを足す（同じ場所が既にあれば何もしない）/ 外す / フォルダへ移す。戻り値は今の一覧
async fn api_bookmark_change(State(s): State<AppState>, Json(b): Json<BookmarkBody>) -> Response {
    let mut list = match load_bookmarks(&s).await {
        Ok(l) => l,
        Err(e) => return core_error(e),
    };
    match (b.add, b.remove, b.move_to) {
        (Some(mut add), None, None) => {
            if !add.valid() || !s.library_allowed(&add.lib) {
                return error(StatusCode::BAD_REQUEST, "bookmark");
            }
            if !list.iter().any(|x| x.same_place(&add.lib, &add.path)) {
                if list.len() >= MAX_BOOKMARKS {
                    return error(StatusCode::BAD_REQUEST, "tooManyBookmarks");
                }
                add.added_at = auth::now_ms();
                add.folder = None; // 足したときはいちばん上（フォルダへはあとで移す）
                list.push(add);
            }
        }
        (None, Some(rm), None) => list.retain(|x| !x.same_place(&rm.lib, &rm.path)),
        (None, None, Some(mv)) => {
            if let Some(id) = &mv.folder {
                let folders = match load_bookmark_folders(&s).await {
                    Ok(f) => f,
                    Err(e) => return core_error(e),
                };
                if !folders.iter().any(|f| &f.id == id) {
                    return error(StatusCode::BAD_REQUEST, "bookmarkFolder");
                }
            }
            if !move_bookmark(&mut list, &mv) {
                return error(StatusCode::NOT_FOUND, "notFound");
            }
        }
        _ => return error(StatusCode::BAD_REQUEST, "bookmark"),
    }
    if let Err(e) = save_bookmarks(&s, &list).await {
        return core_error(e);
    }
    Json(visible_bookmarks(&s, list)).into_response()
}

// ─── ブックマークのフォルダ（T249・T250。ユーザーから）─────────────
// ブックマークをまとめるフォルダ。フォルダの中にフォルダを作れる（T250。深さは MAX_FOLDER_DEPTH まで）。
// 機器をまたいで同じものが出るよう、ブックマークと同じく Extension の保存（app.storage の bookmark_folders）に置く。
// 並びは保存の配列の順（同じ親のフォルダどうしの順。画面は親ごとに配列の順で並べる）

const BOOKMARK_FOLDERS_KEY: &str = "bookmark_folders";
/// フォルダの数の上限
const MAX_BOOKMARK_FOLDERS: usize = 50;
/// フォルダの名前の長さの上限（文字）
const MAX_FOLDER_NAME: usize = 64;
/// フォルダの深さの上限（いちばん上のフォルダが 1）
const MAX_FOLDER_DEPTH: usize = 5;

#[derive(Debug, Clone, serde::Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: u64,
    /// 親のフォルダの ID（無ければいちばん上。T250。以前の保存には無い）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

/// 親のフォルダ（無い ID を指していればいちばん上として扱う）
fn folder_parent<'a>(folders: &'a [BookmarkFolder], id: &str) -> Option<&'a str> {
    let p = folders.iter().find(|f| f.id == id)?.parent.as_deref()?;
    folders.iter().any(|f| f.id == p).then_some(p)
}

/// フォルダの深さ（いちばん上のフォルダが 1）。壊れた保存で親がぐるぐる回っていても止まる
fn folder_depth(folders: &[BookmarkFolder], id: &str) -> usize {
    let mut depth = 1;
    let mut cur = id;
    while let Some(p) = folder_parent(folders, cur) {
        depth += 1;
        if depth > folders.len() + 1 {
            break;
        }
        cur = p;
    }
    depth
}

/// `id` が `ancestor` そのもの、またはその中（子孫）にあるか
fn folder_within(folders: &[BookmarkFolder], id: &str, ancestor: &str) -> bool {
    let mut cur = Some(id);
    let mut steps = 0;
    while let Some(c) = cur {
        if c == ancestor {
            return true;
        }
        steps += 1;
        if steps > folders.len() + 1 {
            break;
        }
        cur = folder_parent(folders, c);
    }
    false
}

/// フォルダとその中のフォルダの段の数（中にフォルダが無ければ 1）
fn folder_height(folders: &[BookmarkFolder], id: &str) -> usize {
    folders
        .iter()
        .filter(|f| f.id != id && folder_within(folders, &f.id, id))
        .map(|f| folder_depth(folders, &f.id) + 1 - folder_depth(folders, id))
        .max()
        .unwrap_or(1)
}

/// フォルダを親 `parent` の中の `before` の前（無ければ最後）へ移す。
/// 自分の中へは移さない・深さの上限を超えるなら移さない（エラーのコードを返す）
fn move_folder(folders: &mut Vec<BookmarkFolder>, id: &str, parent: Option<&str>, before: Option<&str>) -> Result<(), &'static str> {
    let Some(from) = folders.iter().position(|f| f.id == id) else { return Err("notFound") };
    if let Some(p) = parent {
        if !folders.iter().any(|f| f.id == p) {
            return Err("bookmarkFolder");
        }
        if folder_within(folders, p, id) {
            return Err("folderIntoItself");
        }
        if folder_depth(folders, p) + folder_height(folders, id) > MAX_FOLDER_DEPTH {
            return Err("folderTooDeep");
        }
    }
    let mut f = folders.remove(from);
    f.parent = parent.map(str::to_string);
    let at = before.and_then(|b| folders.iter().position(|x| x.id == b)).unwrap_or(folders.len());
    folders.insert(at, f);
    Ok(())
}

/// フォルダを消す: 中のフォルダとブックマークは、消したフォルダの親へ出す（消さない）
fn remove_folder(folders: &mut Vec<BookmarkFolder>, bookmarks: &mut [Bookmark], id: &str) -> bool {
    let Some(at) = folders.iter().position(|f| f.id == id) else { return false };
    let parent = folder_parent(folders, id).map(str::to_string);
    for f in folders.iter_mut().filter(|f| f.parent.as_deref() == Some(id)) {
        f.parent = parent.clone();
    }
    for b in bookmarks.iter_mut().filter(|b| b.folder.as_deref() == Some(id)) {
        b.folder = parent.clone();
    }
    folders.remove(at);
    true
}

async fn load_bookmark_folders(s: &Shared) -> Result<Vec<BookmarkFolder>, CoreError> {
    let raw = s.core.call("app.storage.get", json!({ "key": BOOKMARK_FOLDERS_KEY })).await?;
    Ok(raw.as_str().and_then(|t| serde_json::from_str::<Vec<BookmarkFolder>>(t).ok()).unwrap_or_default())
}

async fn save_bookmark_folders(s: &Shared, list: &[BookmarkFolder]) -> Result<(), CoreError> {
    let value = serde_json::to_string(list).unwrap_or_else(|_| "[]".into());
    s.core.call("app.storage.set", json!({ "key": BOOKMARK_FOLDERS_KEY, "value": value })).await?;
    Ok(())
}

/// フォルダの名前を整える（前後の空白を除く・中の改行やタブは空白に）。空・長すぎるなら None
fn folder_name(raw: &str) -> Option<String> {
    let name: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name = name.trim().to_string();
    if name.is_empty() || name.chars().count() > MAX_FOLDER_NAME {
        return None;
    }
    Some(name)
}

/// フォルダの一覧と、ブックマークの一覧（どちらも今のもの）
async fn bookmark_folders_response(s: &Shared, folders: Vec<BookmarkFolder>, created: Option<String>) -> Response {
    match load_bookmarks(s).await {
        Ok(list) => Json(json!({ "folders": folders, "bookmarks": visible_bookmarks(s, list), "created": created })).into_response(),
        Err(e) => core_error(e),
    }
}

async fn api_bookmark_folders(State(s): State<AppState>) -> Response {
    match load_bookmark_folders(&s).await {
        Ok(folders) => bookmark_folders_response(&s, folders, None).await,
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
struct FolderBody {
    create: Option<FolderCreate>,
    rename: Option<FolderRename>,
    remove: Option<FolderId>,
    /// フォルダを別の親へ移す・並べ替える（T250）
    #[serde(rename = "move")]
    move_to: Option<FolderMove>,
}

#[derive(Deserialize)]
struct FolderCreate {
    name: String,
    /// 作る場所（親のフォルダの ID。無ければいちばん上。T250）
    #[serde(default)]
    parent: Option<String>,
}

#[derive(Deserialize)]
struct FolderMove {
    id: String,
    /// 移す先の親（null ならいちばん上）
    parent: Option<String>,
    /// このフォルダの前に並べる（無ければその親の最後）
    #[serde(default)]
    before: Option<String>,
}

#[derive(Deserialize)]
struct FolderRename {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct FolderId {
    id: String,
}

/// フォルダを作る / 名前を変える / 消す（中のフォルダとブックマークはひとつ上へ出す。消さない）/ 移す・並べ替える。
/// 戻り値は `{ folders, bookmarks, created }`（created は作ったフォルダの ID）
async fn api_bookmark_folder_change(State(s): State<AppState>, Json(b): Json<FolderBody>) -> Response {
    let mut folders = match load_bookmark_folders(&s).await {
        Ok(f) => f,
        Err(e) => return core_error(e),
    };
    let mut created = None;
    match (b.create, b.rename, b.remove, b.move_to) {
        (Some(c), None, None, None) => {
            let Some(name) = folder_name(&c.name) else { return error(StatusCode::BAD_REQUEST, "folderName") };
            if folders.len() >= MAX_BOOKMARK_FOLDERS {
                return error(StatusCode::BAD_REQUEST, "tooManyFolders");
            }
            if let Some(p) = &c.parent {
                if !folders.iter().any(|f| &f.id == p) {
                    return error(StatusCode::BAD_REQUEST, "bookmarkFolder");
                }
                if folder_depth(&folders, p) + 1 > MAX_FOLDER_DEPTH {
                    return error(StatusCode::BAD_REQUEST, "folderTooDeep");
                }
            }
            let id = auth::random_hex(6);
            folders.push(BookmarkFolder { id: id.clone(), name, created_at: auth::now_ms(), parent: c.parent });
            created = Some(id);
        }
        (None, Some(r), None, None) => {
            let Some(name) = folder_name(&r.name) else { return error(StatusCode::BAD_REQUEST, "folderName") };
            let Some(f) = folders.iter_mut().find(|f| f.id == r.id) else { return error(StatusCode::NOT_FOUND, "notFound") };
            f.name = name;
        }
        (None, None, Some(rm), None) => {
            // 先に中のブックマークを外へ出してからフォルダを消す（途中で止まっても、行き先の無いブックマークを残さない）
            let mut list = match load_bookmarks(&s).await {
                Ok(l) => l,
                Err(e) => return core_error(e),
            };
            if !remove_folder(&mut folders, &mut list, &rm.id) {
                return error(StatusCode::NOT_FOUND, "notFound");
            }
            if let Err(e) = save_bookmarks(&s, &list).await {
                return core_error(e);
            }
        }
        (None, None, None, Some(mv)) => {
            if let Err(code) = move_folder(&mut folders, &mv.id, mv.parent.as_deref(), mv.before.as_deref()) {
                let status = if code == "notFound" { StatusCode::NOT_FOUND } else { StatusCode::BAD_REQUEST };
                return error(status, code);
            }
        }
        _ => return error(StatusCode::BAD_REQUEST, "bookmarkFolder"),
    }
    if let Err(e) = save_bookmark_folders(&s, &folders).await {
        return core_error(e);
    }
    bookmark_folders_response(&s, folders, created).await
}

// ─── 履歴 ───────────────────────────────────────────────────
// サイドバーの「履歴」（T184。ユーザーから）。ブラウザで開いたものだけ（アプリで見たものは混ぜない）を、
// 機器をまたいで共有する（Extension の保存の history）。新しい順に HISTORY_MAX 件（20 件。ユーザーと決めた）。押すとそのファイルの
// フォルダへ移って開くので、フォルダ（ソース・パス・パンくず）も一緒に持つ。フォルダはファイルの場所から
// サーバーが求める（ソースの一覧で検索して開いたものでも、正しいフォルダへ飛べるように）

const HISTORY_KEY: &str = "history";
const HISTORY_MAX: usize = 20;

#[derive(Debug, Clone, serde::Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub media_id: String,
    pub filename: String,
    pub media_type: String,
    pub lib: String,
    pub lib_name: String,
    /// ファイルのあるフォルダの storagePath（空ならソースの直下）
    pub path: String,
    pub crumbs: Vec<Crumb>,
    pub at: u64,
}

/// ファイルの絶対パスから、ソースの中のフォルダ（storagePath とパンくず）を求める。
/// storagePath は `<relative_root>\<ソースの中のパス>`（relative_root が空なら `<ソースの中のパス>`。中の区切りは `\`）で、
/// 本体の app.source.childFolders が返すものと同じ形。ソースの外のファイルなら None
pub fn folder_of(file_path: &str, source_full_path: &str, relative_root: &str) -> Option<(String, Vec<Crumb>)> {
    let norm = |s: &str| s.replace('/', "\\");
    let file = norm(file_path);
    let root = norm(source_full_path).trim_end_matches('\\').to_string();
    // Windows のパスは大文字と小文字を区別しない
    if file.len() <= root.len() || !file[..root.len()].eq_ignore_ascii_case(&root) || file.as_bytes()[root.len()] != b'\\' {
        return None;
    }
    let inner = &file[root.len() + 1..];
    let mut segs: Vec<&str> = inner.split('\\').filter(|s| !s.is_empty()).collect();
    segs.pop(); // ファイル名
    let prefix = |joined: String| {
        if relative_root.is_empty() {
            joined
        } else {
            format!("{relative_root}\\{joined}")
        }
    };
    let mut crumbs = Vec::new();
    for i in 0..segs.len() {
        crumbs.push(Crumb { name: segs[i].to_string(), path: prefix(segs[..=i].join("\\")) });
    }
    let path = crumbs.last().map(|c| c.path.clone()).unwrap_or_default();
    Some((path, crumbs))
}

async fn load_history(s: &Shared) -> Result<Vec<HistoryEntry>, CoreError> {
    let raw = s.core.call("app.storage.get", json!({ "key": HISTORY_KEY })).await?;
    Ok(raw.as_str().and_then(|t| serde_json::from_str::<Vec<HistoryEntry>>(t).ok()).unwrap_or_default())
}

async fn save_history(s: &Shared, list: &[HistoryEntry]) -> Result<(), CoreError> {
    let value = serde_json::to_string(list).unwrap_or_else(|_| "[]".into());
    s.core.call("app.storage.set", json!({ "key": HISTORY_KEY, "value": value })).await?;
    Ok(())
}

/// 先頭に足す（同じファイルは前のものを消して先頭へ）。上限を超えた古いものは消す
fn push_history(list: &mut Vec<HistoryEntry>, entry: HistoryEntry) {
    list.retain(|e| e.media_id != entry.media_id);
    list.insert(0, entry);
    list.truncate(HISTORY_MAX);
}

/// 開いたファイルを履歴に足す（場所が求められなければ足さない。見るのは止めない）
/// メディアのある場所: ソースの ID・ソースの名前・フォルダ（storagePath とパンくず）。ソースの外なら None。
/// ディスクの絶対パスはブラウザに出さない（ソースの中の場所だけ）
struct Location {
    lib: String,
    lib_name: String,
    path: String,
    crumbs: Vec<Crumb>,
}

async fn locate(s: &Shared, id: &str) -> Result<Option<Location>, CoreError> {
    let media = s.core.call("app.media.get", json!({ "mediaId": id })).await?;
    let lib = media["library_id"].as_str().unwrap_or("").to_string();
    let file = s.core.call("app.media.getFilePath", json!({ "mediaId": id })).await?;
    let sources = s.core.call("app.source.list", json!({})).await?;
    let Some(src) = sources.as_array().and_then(|a| a.iter().find(|x| x["library_id"].as_str() == Some(lib.as_str()))).cloned() else {
        return Ok(None);
    };
    let Some((path, crumbs)) = folder_of(
        file["path"].as_str().unwrap_or(""),
        src["full_path"].as_str().unwrap_or(""),
        src["relative_root"].as_str().unwrap_or(""),
    ) else {
        return Ok(None);
    };
    Ok(Some(Location { lib, lib_name: src["name"].as_str().unwrap_or("").to_string(), path, crumbs }))
}

async fn record_history(s: &Shared, id: &str, item: &Value) -> Result<(), CoreError> {
    let Some(loc) = locate(s, id).await? else { return Ok(()) };
    let entry = HistoryEntry {
        media_id: id.to_string(),
        filename: item["filename"].as_str().unwrap_or("").to_string(),
        media_type: item["media_type"].as_str().unwrap_or("").to_string(),
        lib: loc.lib,
        lib_name: loc.lib_name,
        path: loc.path,
        crumbs: loc.crumbs,
        at: auth::now_ms(),
    };
    let mut list = load_history(s).await?;
    push_history(&mut list, entry);
    save_history(s, &list).await
}

/// 今も公開範囲の中にあるものだけ（消された・除外タグが付いた・公開しないソースのものは出さない）
async fn visible_history(s: &Shared, list: Vec<HistoryEntry>) -> Result<Vec<HistoryEntry>, CoreError> {
    if list.is_empty() {
        return Ok(list);
    }
    let ids: Vec<&str> = list.iter().map(|e| e.media_id.as_str()).collect();
    let r = s.query(json!({ "mediaIds": ids, "limit": HISTORY_MAX })).await?;
    let ok: std::collections::HashSet<String> = r["items"]
        .as_array()
        .map(|a| a.iter().filter_map(|i| i["media_id"].as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    Ok(list.into_iter().filter(|e| ok.contains(&e.media_id)).collect())
}

async fn api_history(State(s): State<AppState>) -> Response {
    let list = match load_history(&s).await {
        Ok(l) => l,
        Err(e) => return core_error(e),
    };
    match visible_history(&s, list).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRemoveBody {
    media_id: String,
}

/// 履歴から 1 件だけ消す。残りの一覧（今も公開範囲の中にあるもの）を返す
async fn api_history_remove(State(s): State<AppState>, Json(b): Json<HistoryRemoveBody>) -> Response {
    let mut list = match load_history(&s).await {
        Ok(l) => l,
        Err(e) => return core_error(e),
    };
    list.retain(|e| e.media_id != b.media_id);
    if let Err(e) = save_history(&s, &list).await {
        return core_error(e);
    }
    match visible_history(&s, list).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => core_error(e),
    }
}

async fn api_history_clear(State(s): State<AppState>, Json(_): Json<Value>) -> Response {
    match save_history(&s, &[]).await {
        Ok(_) => Json(json!([])).into_response(),
        Err(e) => core_error(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_filters() {
        assert_eq!(dir_mode_query("video"), "type:has_video");
        assert_eq!(dir_mode_query("manga"), "type:archive type:image");
        assert_eq!(dir_mode_query("files"), "");
        assert_eq!(dir_mode_query("other"), "");
        assert_eq!(mode_query("files"), "-type:virtual");
    }

    #[test]
    fn sort_names_map_to_core() {
        assert_eq!(core_sort(Some("name")), "filename");
        assert_eq!(core_sort(Some("imported")), "imported_at");
        assert_eq!(core_sort(None), "imported_at");
        assert_eq!(core_sort(Some("rating")), "rating");
        assert_eq!(core_sort(Some("view_count")), "view_count");
        assert_eq!(core_sort(Some("last_viewed")), "last_viewed");
        assert_eq!(core_sort(Some("random:12345")), "random:12345");
        // 種が数字でない・長すぎるものは使わない
        assert_eq!(core_sort(Some("random:12a")), "imported_at");
        assert_eq!(core_sort(Some("random:1234567890")), "imported_at");
        assert_eq!(core_sort(Some("random")), "random:1");
        assert_eq!(core_sort(Some("m.rowid; DROP")), "imported_at");
        assert_eq!(core_order(Some("asc")), "asc");
        assert_eq!(core_order(Some("x")), "desc");
    }

    #[test]
    fn descending_reads_ascending_backwards() {
        // 10 件を 4 件ずつ: 降順の 1 ページ目は昇順の 6..9（逆にして 9,8,7,6）
        assert_eq!(descending_window(10, 0, 4), Some((6, 4)));
        assert_eq!(descending_window(10, 4, 4), Some((2, 4)));
        assert_eq!(descending_window(10, 8, 4), Some((0, 2)));
        assert_eq!(descending_window(10, 10, 4), None);
        assert_eq!(descending_window(0, 0, 4), None);
        assert!(reverse_by_ascending("imported_at"));
        assert!(reverse_by_ascending("size"));
        assert!(!reverse_by_ascending("rating"));
        assert!(!reverse_by_ascending("last_viewed"));
        assert!(!reverse_by_ascending("random:5"));
        assert_eq!(core_sort(Some("mtime")), "mtime");
        assert_eq!(core_sort(Some("size")), "size");
    }

    #[test]
    fn folder_of_file() {
        // ストレージの直下がソースのとき（relative_root が空）
        let (path, crumbs) = folder_of(r"D:\media\anime\2024\a.mp4", r"D:\media", "").unwrap();
        assert_eq!(path, r"anime\2024");
        assert_eq!(crumbs, vec![
            Crumb { name: "anime".into(), path: "anime".into() },
            Crumb { name: "2024".into(), path: r"anime\2024".into() },
        ]);
        // ソースの直下のファイル
        let (path, crumbs) = folder_of(r"D:\media\a.jpg", r"D:\media\", "").unwrap();
        assert_eq!(path, "");
        assert!(crumbs.is_empty());
        // ストレージの中のフォルダがソースのとき（childFolders の storagePath と同じ形: relative_root + \ + 中のパス）
        let (path, _) = folder_of(
            r"D:\My Document\test\_wc-site-media\media\x.jpg",
            r"D:\My Document\test\_wc-site-media",
            "My Document/test/_wc-site-media",
        )
        .unwrap();
        assert_eq!(path, r"My Document/test/_wc-site-media\media");
        // 大文字と小文字の違い・区切りの向きは同じとみなす
        assert!(folder_of("d:/MEDIA/b/c.jpg", r"D:\media", "").is_some());
        // ソースの外・名前の頭だけ同じ別のフォルダ
        assert!(folder_of(r"D:\other\a.jpg", r"D:\media", "").is_none());
        assert!(folder_of(r"D:\media2\a.jpg", r"D:\media", "").is_none());
    }

    #[test]
    fn history_keeps_newest_unique() {
        let e = |id: &str| HistoryEntry {
            media_id: id.into(), filename: id.into(), media_type: "image".into(), lib: "L".into(),
            lib_name: "s".into(), path: String::new(), crumbs: vec![], at: 0,
        };
        let mut list = vec![];
        push_history(&mut list, e("a"));
        push_history(&mut list, e("b"));
        push_history(&mut list, e("a"));
        assert_eq!(list.iter().map(|x| x.media_id.as_str()).collect::<Vec<_>>(), vec!["a", "b"]);
        for i in 0..40 {
            push_history(&mut list, e(&format!("x{i}")));
        }
        assert_eq!(list.len(), HISTORY_MAX);
        assert_eq!(list[0].media_id, "x39");
    }

    #[test]
    fn bookmark_validation() {
        let ok = Bookmark { lib: "L".into(), lib_name: "src".into(), path: "a/b".into(), crumbs: vec![Crumb { name: "a".into(), path: "a".into() }], added_at: 0, folder: None };
        assert!(ok.valid());
        assert!(ok.same_place("L", "a/b"));
        assert!(!ok.same_place("L", "a"));
        assert!(!ok.same_place("M", "a/b"));
        let empty_lib = Bookmark { lib: String::new(), ..ok.clone() };
        assert!(!empty_lib.valid());
        let deep = Bookmark { crumbs: vec![Crumb { name: "x".into(), path: "x".into() }; 65], ..ok.clone() };
        assert!(!deep.valid());
        let long = Bookmark { path: "x".repeat(1025), ..ok };
        assert!(!long.valid());
    }

    /// 以前の保存（フォルダの項目が無い）も読め、フォルダに入っていないものは書き出しにも項目を出さない（T249）
    #[test]
    fn bookmark_folder_field_is_optional() {
        let old: Vec<Bookmark> = serde_json::from_str(r#"[{"lib":"L","libName":"src","path":"a","crumbs":[],"addedAt":1}]"#).unwrap();
        assert_eq!(old[0].folder, None);
        assert!(!serde_json::to_string(&old[0]).unwrap().contains("folder"));
        let inside: Vec<Bookmark> = serde_json::from_str(r#"[{"lib":"L","libName":"src","path":"a","crumbs":[],"folder":"f1"}]"#).unwrap();
        assert_eq!(inside[0].folder.as_deref(), Some("f1"));
        assert!(serde_json::to_string(&inside[0]).unwrap().contains(r#""folder":"f1""#));
    }

    fn folder(id: &str, parent: Option<&str>) -> BookmarkFolder {
        BookmarkFolder { id: id.into(), name: id.into(), created_at: 0, parent: parent.map(str::to_string) }
    }
    fn ids(folders: &[BookmarkFolder]) -> Vec<String> {
        folders.iter().map(|f| format!("{}<{}", f.id, f.parent.as_deref().unwrap_or("-"))).collect()
    }

    /// フォルダの木: 深さ・子孫・並べ替え・中へ入れる・自分の中へは入れない・深さの上限（T250）
    #[test]
    fn folder_tree_moves() {
        // a ─ b ─ c、d
        let mut f = vec![folder("a", None), folder("b", Some("a")), folder("c", Some("b")), folder("d", None)];
        assert_eq!(folder_depth(&f, "c"), 3);
        assert!(folder_within(&f, "c", "a"));
        assert!(!folder_within(&f, "d", "a"));
        assert_eq!(folder_height(&f, "a"), 3);
        assert_eq!(folder_height(&f, "d"), 1);
        // d を a の前へ（いちばん上の並べ替え）
        move_folder(&mut f, "d", None, Some("a")).unwrap();
        assert_eq!(ids(&f), ["d<-", "a<-", "b<a", "c<b"]);
        // a を自分の子孫 c の中へは入れない
        assert_eq!(move_folder(&mut f, "a", Some("c"), None), Err("folderIntoItself"));
        assert_eq!(move_folder(&mut f, "a", Some("a"), None), Err("folderIntoItself"));
        // 無い親へは入れない
        assert_eq!(move_folder(&mut f, "d", Some("x"), None), Err("bookmarkFolder"));
        // a（3 段）を d の中へ入れると 4 段で収まる
        move_folder(&mut f, "a", Some("d"), None).unwrap();
        assert_eq!(folder_depth(&f, "c"), 4);
        // e ─ g（2 段）を c（4 段目）の中へは入れられない（6 段になる）
        f.push(folder("e", None));
        f.push(folder("g", Some("e")));
        assert_eq!(move_folder(&mut f, "e", Some("c"), None), Err("folderTooDeep"));
        // 1 段の g は c の中へ入る（5 段）
        move_folder(&mut f, "g", Some("c"), None).unwrap();
        assert_eq!(folder_depth(&f, "g"), 5);
    }

    /// フォルダを消すと、中のフォルダとブックマークは消したフォルダの親へ出す（T250）
    #[test]
    fn removing_folder_moves_children_up() {
        let mut f = vec![folder("a", None), folder("b", Some("a")), folder("c", Some("b"))];
        let bm = |path: &str, folder: Option<&str>| Bookmark {
            lib: "L".into(), lib_name: "src".into(), path: path.into(), crumbs: vec![], added_at: 0, folder: folder.map(str::to_string),
        };
        let mut list = vec![bm("x", Some("b")), bm("y", Some("c")), bm("z", None)];
        assert!(remove_folder(&mut f, &mut list, "b"));
        assert_eq!(ids(&f), ["a<-", "c<a"]);
        assert_eq!(list.iter().map(|b| b.folder.clone()).collect::<Vec<_>>(), [Some("a".into()), Some("c".into()), None]);
        assert!(!remove_folder(&mut f, &mut list, "nothing"));
    }

    /// ブックマークをフォルダへ移し、指定したものの前に並べる（無ければ最後）（T250）
    #[test]
    fn bookmarks_move_and_reorder() {
        let bm = |path: &str| Bookmark { lib: "L".into(), lib_name: "src".into(), path: path.into(), crumbs: vec![], added_at: 0, folder: None };
        let mut list = vec![bm("a"), bm("b"), bm("c")];
        let mv = |path: &str, folder: Option<&str>, before: Option<&str>| BookmarkMove {
            lib: "L".into(), path: path.into(), folder: folder.map(str::to_string),
            before: before.map(|p| BookmarkPlace { lib: "L".into(), path: p.into() }),
        };
        assert!(move_bookmark(&mut list, &mv("c", None, Some("a"))));
        assert_eq!(list.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["c", "a", "b"]);
        assert!(move_bookmark(&mut list, &mv("c", Some("f"), None)));
        assert_eq!(list.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        assert_eq!(list[2].folder.as_deref(), Some("f"));
        assert!(!move_bookmark(&mut list, &mv("nothing", None, None)));
    }

    #[test]
    fn folder_names_are_trimmed_and_limited() {
        assert_eq!(folder_name("  漫画  ").as_deref(), Some("漫画"));
        assert_eq!(folder_name("a\nb\tc").as_deref(), Some("a b c"));
        assert_eq!(folder_name("   "), None);
        assert_eq!(folder_name(""), None);
        assert_eq!(folder_name(&"あ".repeat(64)).map(|s| s.chars().count()), Some(64));
        assert_eq!(folder_name(&"あ".repeat(65)), None);
    }
}
