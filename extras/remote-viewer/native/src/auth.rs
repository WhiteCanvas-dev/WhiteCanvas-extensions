// ログイン（T184）。
//   - アクセス用のトークン: QR コードの URL に入れる。推測できない長さの乱数。作り直すと前の QR は使えない
//   - パスワード: 設定したときだけ使える。Argon2id のハッシュで持つ（平文では持たない）
//   - セッション: ログインした機器ごと。Cookie には乱数を渡し、こちらはその SHA-256 だけを持つ
//     （sessions.json を読まれても Cookie は作れない）。最後に使ってから session_days 日で切れる（0 は無期限）
//   - 失敗の回数制限: 同じ IP から 5 回続けて間違えると 15 分断る（ユーザーと決めた。固定）
// トークンとパスワードのハッシュは本体の keychain に置く（server.rs）。セッションはデータ置き場の sessions.json。

use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const MAX_FAILURES: u32 = 5;
pub const LOCK_DURATION: Duration = Duration::from_secs(15 * 60);
pub const MIN_PASSWORD_LEN: usize = 8;
/// last_seen を書き直す間隔（使うたびにファイルへ書かない）
const TOUCH_INTERVAL_MS: u64 = 60_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    /// Cookie の値の SHA-256（16 進）
    pub hash: String,
    /// 一覧に出す機器の名前（User-Agent から）
    pub label: String,
    /// どちらでログインしたか（"qr" / "password"）
    pub method: String,
    pub created_at: u64,
    pub last_seen: u64,
}

#[derive(Default)]
pub struct Auth {
    pub token: Option<String>,
    pub password_hash: Option<String>,
    pub sessions: Vec<Session>,
    failures: HashMap<IpAddr, (u32, Option<Instant>)>,
    path: Option<PathBuf>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// 推測できない乱数（16 進。bytes バイト）
pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("乱数を作れません");
    hex(&buf)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn sha256_hex(s: &str) -> String {
    hex(&Sha256::digest(s.as_bytes()))
}

/// 長さで早く抜けない比較（トークンの照合用）
pub fn constant_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub fn hash_password(password: &str) -> Result<String, String> {
    use argon2::password_hash::{PasswordHasher, SaltString};
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| e.to_string())?;
    let salt = SaltString::encode_b64(&salt).map_err(|e| e.to_string())?;
    argon2::Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| e.to_string())
}

pub fn verify_password(password: &str, phc: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    match PasswordHash::new(phc) {
        Ok(h) => argon2::Argon2::default().verify_password(password.as_bytes(), &h).is_ok(),
        Err(_) => false,
    }
}

/// User-Agent から一覧に出す短い名前を作る（例: "iPhone · Safari"）
pub fn device_label(ua: &str) -> String {
    let os = if ua.contains("iPhone") {
        "iPhone"
    } else if ua.contains("iPad") {
        "iPad"
    } else if ua.contains("Android") {
        "Android"
    } else if ua.contains("Windows") {
        "Windows"
    } else if ua.contains("Mac OS X") || ua.contains("Macintosh") {
        "Mac"
    } else if ua.contains("Linux") {
        "Linux"
    } else {
        "?"
    };
    // Edge / Chrome / Safari は順番に意味がある（Edge の UA は Chrome と Safari を含み、Chrome の UA は Safari を含む）
    let browser = if ua.contains("Edg/") {
        "Edge"
    } else if ua.contains("Firefox/") || ua.contains("FxiOS/") {
        "Firefox"
    } else if ua.contains("Chrome/") || ua.contains("CriOS/") {
        "Chrome"
    } else if ua.contains("Safari/") {
        "Safari"
    } else {
        "?"
    };
    format!("{os} · {browser}")
}

impl Auth {
    pub fn set_path(&mut self, path: PathBuf) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(list) = serde_json::from_str::<Vec<Session>>(&text) {
                self.sessions = list;
            }
        }
        self.path = Some(path);
    }

    fn save(&self) {
        let Some(path) = &self.path else { return };
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        // 書き途中で落ちても壊れないよう、一時ファイルに書いてから名前を変える
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, serde_json::to_string_pretty(&self.sessions).unwrap_or_default()).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }

    /// 今この IP が断られているか（残りの秒数）
    pub fn locked(&mut self, ip: IpAddr) -> Option<u64> {
        let now = Instant::now();
        match self.failures.get(&ip) {
            Some((_, Some(until))) if *until > now => Some((*until - now).as_secs().max(1)),
            Some((_, Some(_))) => {
                // 期限が過ぎた: 数え直し
                self.failures.remove(&ip);
                None
            }
            _ => None,
        }
    }

    pub fn record_failure(&mut self, ip: IpAddr) {
        let e = self.failures.entry(ip).or_insert((0, None));
        e.0 += 1;
        if e.0 >= MAX_FAILURES {
            e.1 = Some(Instant::now() + LOCK_DURATION);
        }
    }

    pub fn clear_failures(&mut self, ip: IpAddr) {
        self.failures.remove(&ip);
    }

    /// 新しいセッションを作り、Cookie に渡す値を返す
    pub fn create_session(&mut self, label: String, method: &str) -> String {
        let secret = random_hex(32);
        let now = now_ms();
        self.sessions.push(Session {
            id: random_hex(8),
            hash: sha256_hex(&secret),
            label,
            method: method.to_string(),
            created_at: now,
            last_seen: now,
        });
        self.save();
        secret
    }

    /// Cookie の値からセッションを探す。期限が切れていれば消して None。使った時刻を進める
    pub fn touch(&mut self, secret: &str, session_days: u32) -> Option<Session> {
        let hash = sha256_hex(secret);
        let now = now_ms();
        let idx = self.sessions.iter().position(|s| constant_eq(&s.hash, &hash))?;
        if session_days > 0 && now.saturating_sub(self.sessions[idx].last_seen) > session_days as u64 * 86_400_000 {
            self.sessions.remove(idx);
            self.save();
            return None;
        }
        if now.saturating_sub(self.sessions[idx].last_seen) > TOUCH_INTERVAL_MS {
            self.sessions[idx].last_seen = now;
            self.save();
        }
        Some(self.sessions[idx].clone())
    }

    /// 期限の切れたセッションを消す（一覧を出すとき）
    pub fn prune(&mut self, session_days: u32) {
        if session_days == 0 {
            return;
        }
        let now = now_ms();
        let before = self.sessions.len();
        self.sessions.retain(|s| now.saturating_sub(s.last_seen) <= session_days as u64 * 86_400_000);
        if self.sessions.len() != before {
            self.save();
        }
    }

    pub fn revoke(&mut self, id: &str) -> bool {
        let before = self.sessions.len();
        self.sessions.retain(|s| s.id != id);
        let removed = self.sessions.len() != before;
        if removed {
            self.save();
        }
        removed
    }

    pub fn revoke_secret(&mut self, secret: &str) {
        let hash = sha256_hex(secret);
        self.sessions.retain(|s| !constant_eq(&s.hash, &hash));
        self.save();
    }

    pub fn revoke_all(&mut self) {
        self.sessions.clear();
        self.save();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_roundtrip() {
        let h = hash_password("correct horse").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong", &h));
        assert!(!verify_password("x", "not a hash"));
    }

    #[test]
    fn lock_after_five_failures() {
        let mut a = Auth::default();
        let ip: IpAddr = "192.168.0.9".parse().unwrap();
        for _ in 0..4 {
            a.record_failure(ip);
            assert!(a.locked(ip).is_none());
        }
        a.record_failure(ip);
        assert!(a.locked(ip).unwrap() > 800);
        // ほかの IP は止めない
        assert!(a.locked("192.168.0.10".parse().unwrap()).is_none());
        a.clear_failures(ip);
        assert!(a.locked(ip).is_none());
    }

    #[test]
    fn sessions_store_only_hash_and_expire() {
        let mut a = Auth::default();
        let secret = a.create_session("Windows · Chrome".into(), "qr");
        assert_eq!(a.sessions.len(), 1);
        assert_ne!(a.sessions[0].hash, secret);
        assert!(a.touch(&secret, 30).is_some());
        assert!(a.touch("nope", 30).is_none());
        // 31 日前に使ったきり → 切れて消える
        a.sessions[0].last_seen = now_ms() - 31 * 86_400_000;
        assert!(a.touch(&secret, 30).is_none());
        assert!(a.sessions.is_empty());
        // 0 は無期限
        let s2 = a.create_session("x".into(), "password");
        a.sessions[0].last_seen = 1;
        assert!(a.touch(&s2, 0).is_some());
    }

    #[test]
    fn sessions_persist_to_file() {
        let dir = std::env::temp_dir().join(format!("wc-ms-auth-{}", random_hex(4)));
        let path = dir.join("sessions.json");
        let mut a = Auth::default();
        a.set_path(path.clone());
        let secret = a.create_session("iPhone · Safari".into(), "qr");
        let mut b = Auth::default();
        b.set_path(path);
        assert!(b.touch(&secret, 30).is_some());
        let id = b.sessions[0].id.clone();
        assert!(b.revoke(&id));
        assert!(b.sessions.is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn labels() {
        let iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
        assert_eq!(device_label(iphone), "iPhone · Safari");
        let edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0";
        assert_eq!(device_label(edge), "Windows · Edge");
        let android = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
        assert_eq!(device_label(android), "Android · Chrome");
    }

    #[test]
    fn constant_eq_works() {
        assert!(constant_eq("abc", "abc"));
        assert!(!constant_eq("abc", "abd"));
        assert!(!constant_eq("abc", "ab"));
    }
}
