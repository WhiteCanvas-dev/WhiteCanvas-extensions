// remote-viewer: WhiteCanvas のライブラリを、同じ PC や LAN 内のスマホ・別の PC のブラウザから見る Extension の
// Native 側（T184。仕様は docs/設計書/EXTENSIONS-other.md の `remote-viewer`）。
//
// 役割の分け方:
//   - この Native（Rust）: 待ち受け・ログイン・配信。ブラウザの画面（web/）もここが配る
//   - plugins/main.js（JS）: 設定の保存・本体の専用タブ（pages/）とナビ項目。設定を Native に渡して始める / 止める
//
// 本体とのやり取り（1 行 1 JSON-RPC 2.0）:
//   - 本体 → この Native（stdin に `method` 付き）: initialize / shutdown / server/* / auth/* / sessions/*
//     （JS の app.native.call から届く）
//   - この Native → 本体（stdout に `method` 付き。T184）: app.media.query などの本体の API。応答は stdin に
//     `method` の無い行で届くので、自分の id で待ち手に渡す（core.rs）

mod auth;
mod config;
mod core;
mod files;
mod hls;
mod netinfo;
mod server;
mod video;

use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::core::Core;
use crate::server::App;

#[tokio::main]
async fn main() {
    let core = Arc::new(Core::new());
    let app = Arc::new(App::new(core.clone()));

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[remote-viewer] JSON として読めない行: {e}");
                continue;
            }
        };
        // `method` の無い行は、こちらから本体へ出した依頼の応答
        if msg.get("method").is_none() {
            core.deliver(msg);
            continue;
        }
        let id = msg.get("id").cloned().unwrap_or(Value::Null);
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let params = msg.get("params").cloned().unwrap_or(Value::Null);

        if method == "shutdown" {
            app.stop().await;
            core.write(&json!({ "jsonrpc": "2.0", "id": id, "result": null }));
            break;
        }
        // 依頼は並べて処理する（server/apply が本体の keychain を呼んで待つ間も、ほかの依頼と応答を読み続ける）
        let app = app.clone();
        let core = core.clone();
        tokio::spawn(async move {
            let reply = match handle(&app, &method, params).await {
                Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32003, "message": e } }),
            };
            core.write(&reply);
        });
    }
    app.stop().await;
}

async fn handle(app: &App, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "initialize" => {
            // 画面のファイル（web/）は Extension の中。バイナリは <Extension>/bin/windows/ にある
            let ext_dir = params.get("extensionDir").and_then(|v| v.as_str()).map(PathBuf::from);
            let web_dir = ext_dir.and_then(|d| d.parent().and_then(|p| p.parent()).map(|p| p.join("web")));
            let data_dir = params.get("dataDir").and_then(|v| v.as_str()).map(PathBuf::from);
            app.init(web_dir, data_dir).await;
            Ok(json!({ "ok": true, "pluginVersion": env!("CARGO_PKG_VERSION") }))
        }
        "server/apply" => app.apply(params).await,
        "server/status" => Ok(app.status().await),
        "server/loginUrl" => app.login_url(params).await,
        "auth/status" => Ok(app.auth_status().await),
        "auth/regenerateToken" => app.regenerate_token().await,
        "auth/setPassword" => app.set_password(params).await,
        "auth/clearPassword" => app.clear_password().await,
        "sessions/list" => Ok(app.sessions().await),
        "sessions/revoke" => app.revoke_session(params).await,
        "sessions/revokeAll" => app.revoke_all_sessions().await,
        other => Err(format!("未対応のメソッド: {other}")),
    }
}
