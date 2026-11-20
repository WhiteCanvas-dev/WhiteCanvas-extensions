// 接続先の URL と QR コード

/// この PC の LAN の IPv4 アドレス（ループバック・リンクローカルを除く。プライベートのものを先に）
pub fn lan_ipv4() -> Vec<std::net::Ipv4Addr> {
    let mut out: Vec<std::net::Ipv4Addr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() => Some(v4),
            _ => None,
        })
        .collect();
    out.sort_by_key(|ip| (!ip.is_private(), *ip));
    out.dedup();
    out
}

/// Windows で「パブリック ネットワーク」になっている接続の名前（イーサネット / Wi-Fi など）。
/// ファイアウォールで「プライベート」だけを許可していると、この接続からはほかの機器がつながれないので、専用タブで知らせる。
/// 待ち受けを止めることはしない（ユーザーと決めた。T184）。調べられなければ空
pub fn public_networks() -> Vec<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 接続の名前は日本語のことがあるので、出力を UTF-8 にしてから読む
        let script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; \
                      Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' } | ForEach-Object { $_.InterfaceAlias }";
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
        match out {
            Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim().trim_start_matches('\u{feff}').to_string())
                .filter(|l| !l.is_empty())
                .collect(),
            _ => Vec::new(),
        }
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// 文字列を QR コードの SVG にする
pub fn qr_svg(text: &str) -> Result<String, String> {
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#000000"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build())
}

#[cfg(test)]
mod tests {
    #[test]
    fn qr_is_svg() {
        let svg = super::qr_svg("http://192.168.0.2:38452/auth?t=abc").unwrap();
        assert!(svg.contains("<svg"));
    }
}
