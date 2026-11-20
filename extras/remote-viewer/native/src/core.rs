// 本体の app.* を呼ぶ（T184。api-reference §1.1「Extension から本体の app.* を呼ぶ」）。
// 依頼を stdout に書き、stdin に届いた応答を id で待ち手に渡す。id は本体からの依頼と取り違えないよう文字列にする。

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::oneshot;

/// 本体の API がエラーを返したとき（JSON-RPC の error）
#[derive(Debug, Clone)]
pub struct CoreError {
    pub code: i64,
    pub message: String,
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

pub struct Core {
    /// stdout への書き込みは 1 行単位で直列化する（本体への依頼と、本体への応答が混ざらないように）
    out: Mutex<std::io::Stdout>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    next_id: AtomicU64,
}

/// 本体の API を待つ既定の時間。書庫を開く・縮小版を作るなど重いものもあるので長めにする
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

impl Core {
    pub fn new() -> Self {
        Core { out: Mutex::new(std::io::stdout()), pending: Mutex::new(HashMap::new()), next_id: AtomicU64::new(1) }
    }

    pub fn write(&self, v: &Value) {
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        let _ = writeln!(out, "{v}");
        let _ = out.flush();
    }

    /// stdin に届いた `method` の無い行（こちらの依頼への応答）を待ち手に渡す
    pub fn deliver(&self, msg: Value) {
        let key = msg.get("id").map(|v| v.to_string()).unwrap_or_default();
        let tx = self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
        match tx {
            Some(tx) => {
                let _ = tx.send(msg);
            }
            None => eprintln!("[remote-viewer] 待ち手のない応答: {key}"),
        }
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, CoreError> {
        self.call_with_timeout(method, params, DEFAULT_TIMEOUT).await
    }

    pub async fn call_with_timeout(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, CoreError> {
        let id = format!("ms-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let key = Value::String(id.clone()).to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(key.clone(), tx);
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        let reply = match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(v)) => v,
            _ => {
                self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
                return Err(CoreError { code: -1, message: format!("本体からの応答がありません: {method}") });
            }
        };
        match reply.get("error") {
            Some(e) => Err(CoreError {
                code: e.get("code").and_then(|c| c.as_i64()).unwrap_or(-1),
                message: e.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string(),
            }),
            None => Ok(reply.get("result").cloned().unwrap_or(Value::Null)),
        }
    }
}
