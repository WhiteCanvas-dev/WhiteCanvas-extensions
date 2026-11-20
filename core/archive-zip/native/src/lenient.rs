// zip の目録（セントラルディレクトリ）を、付加情報（extra field）の誤りに目をつぶって読む（T221）。
//
// zip のライブラリ（9.7）は、目録のどれか 1 つのエントリの付加情報が壊れていると（長さが領域からはみ出すなど）、
// 書庫ごと開くのを断る（`invalid Zip archive: Extra field content truncated`。無視する設定は無い）。
// 実ライブラリに、全エントリの付加情報に文字列（「Windows タスク …」の Shift_JIS）がそのまま入った zip があり、
// 7-Zip などでは開けるのに WhiteCanvas では表紙が作れなかった。
//
// ここではライブラリが断ったときだけ、目録を自前で読む。付加情報は ZIP64 の大きさ・位置（0x0001）だけを読み、
// 壊れていたらそこで読むのをやめる（ほかの付加情報は一覧にも読み取りにも要らない）。
// 名前の読み方（UTF-8 として読めなければ CP437）と暗号化の扱いは、ライブラリで読めるときと同じにする。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const EOCD_SIG: u32 = 0x0605_4b50;
const ZIP64_EOCD_SIG: u32 = 0x0606_4b50;
const ZIP64_LOCATOR_SIG: u32 = 0x0706_4b50;
const CENTRAL_SIG: u32 = 0x0201_4b50;
const LOCAL_SIG: u32 = 0x0403_4b50;
/// 目録の終わり（22 バイト）+ コメント（最大 65,535 バイト）
const EOCD_SEARCH: u64 = 22 + 65_535;

/// 目録の 1 エントリ
#[derive(Debug, Clone)]
pub struct Entry {
    name_raw: Vec<u8>,
    flags: u16,
    method: u16,
    crc32: u32,
    compressed_size: u64,
    pub size: u64,
    local_offset: u64,
}

impl Entry {
    /// 名前（UTF-8 → Shift_JIS → CP437 の順。ライブラリで読む書庫と同じ。T245）
    pub fn name(&self) -> String {
        crate::decode_entry_name(&self.name_raw)
    }

    /// 前の版の名前（UTF-8 として読めなければ CP437。zip 9.7 の `name()` と同じ）。展開済みの子の名前で頼まれたときに探す
    pub fn legacy_name(&self) -> String {
        cp437_name(&self.name_raw)
    }

    /// フォルダか（zip 9.7 と同じく、名前が `/` か `\` で終わる）
    pub fn is_dir(&self) -> bool {
        matches!(self.name_raw.last(), Some(b'/') | Some(b'\\'))
    }

    pub fn encrypted(&self) -> bool {
        self.flags & 0x1 != 0
    }
}

fn u16_at(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

fn u64_at(b: &[u8], i: usize) -> u64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[i..i + 8]);
    u64::from_le_bytes(a)
}

fn read_at(file: &mut File, pos: u64, len: usize) -> Result<Vec<u8>, String> {
    file.seek(SeekFrom::Start(pos)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// 目録を読む。読むのはファイルの末尾（目録の終わりと目録）だけで、エントリの本体には触れない
pub fn read_central_directory(file: &mut File) -> Result<Vec<Entry>, String> {
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let tail_len = file_len.min(EOCD_SEARCH);
    let tail = read_at(file, file_len - tail_len, tail_len as usize)?;
    let eocd = (0..tail.len().saturating_sub(21))
        .rev()
        .find(|&i| u32_at(&tail, i) == EOCD_SIG)
        .ok_or("invalid Zip archive: 目録の終わりが見つかりません")?;
    let eocd_pos = file_len - tail_len + eocd as u64;
    let mut count = u16_at(&tail, eocd + 10) as u64;
    let mut cd_size = u32_at(&tail, eocd + 12) as u64;
    let mut cd_offset = u32_at(&tail, eocd + 16) as u64;

    // ZIP64: 値が上限で埋まっていれば、手前の ZIP64 の目録の終わりから読む
    if (count == 0xffff || cd_size == 0xffff_ffff || cd_offset == 0xffff_ffff) && eocd_pos >= 20 {
        let loc = read_at(file, eocd_pos - 20, 20)?;
        if u32_at(&loc, 0) == ZIP64_LOCATOR_SIG {
            let z = read_at(file, u64_at(&loc, 8), 56)?;
            if u32_at(&z, 0) == ZIP64_EOCD_SIG {
                count = u64_at(&z, 32);
                cd_size = u64_at(&z, 40);
                cd_offset = u64_at(&z, 48);
            }
        }
    }

    // 書庫の前に別のデータが付いている（自己解凍形式など）と、記録上の位置と実際の位置がずれる。
    // 目録は目録の終わりの直前にあるので、実際の位置との差を全エントリの位置に足す
    let cd_actual = eocd_pos.checked_sub(cd_size).ok_or("invalid Zip archive: 目録の大きさが合いません")?;
    let shift = cd_actual as i128 - cd_offset as i128;
    let cd = read_at(file, cd_actual, cd_size as usize)?;

    let mut entries = Vec::with_capacity(count.min(1 << 20) as usize);
    let mut p = 0usize;
    while p + 46 <= cd.len() && u32_at(&cd, p) == CENTRAL_SIG {
        let name_len = u16_at(&cd, p + 28) as usize;
        let extra_len = u16_at(&cd, p + 30) as usize;
        let comment_len = u16_at(&cd, p + 32) as usize;
        let end = p + 46 + name_len + extra_len + comment_len;
        if end > cd.len() {
            return Err("invalid Zip archive: 目録が途中で切れています".to_string());
        }
        let mut entry = Entry {
            name_raw: cd[p + 46..p + 46 + name_len].to_vec(),
            flags: u16_at(&cd, p + 8),
            method: u16_at(&cd, p + 10),
            crc32: u32_at(&cd, p + 16),
            compressed_size: u32_at(&cd, p + 20) as u64,
            size: u32_at(&cd, p + 24) as u64,
            local_offset: u32_at(&cd, p + 42) as u64,
        };
        apply_zip64_extra(&mut entry, &cd[p + 46 + name_len..p + 46 + name_len + extra_len]);
        entry.local_offset = (entry.local_offset as i128 + shift).max(0) as u64;
        entries.push(entry);
        p = end;
    }
    if (entries.len() as u64) != count {
        eprintln!("[archive-zip] 目録のエントリの数が合いません（記録 {count}・読めた数 {}）", entries.len());
    }
    Ok(entries)
}

/// 付加情報のうち ZIP64 の大きさ・位置（0x0001）だけを読む。ブロックが壊れていたら、そこで読むのをやめる
fn apply_zip64_extra(entry: &mut Entry, extra: &[u8]) {
    let mut q = 0usize;
    while q + 4 <= extra.len() {
        let id = u16_at(extra, q);
        let len = u16_at(extra, q + 2) as usize;
        if q + 4 + len > extra.len() {
            return;
        }
        if id == 0x0001 {
            let block = &extra[q + 4..q + 4 + len];
            let mut r = 0usize;
            let mut take = |field: &mut u64, full: u64| {
                if *field == full && r + 8 <= block.len() {
                    *field = u64_at(block, r);
                    r += 8;
                }
            };
            take(&mut entry.size, 0xffff_ffff);
            take(&mut entry.compressed_size, 0xffff_ffff);
            take(&mut entry.local_offset, 0xffff_ffff);
            return;
        }
        q += 4 + len;
    }
}

/// エントリの本体（圧縮されたまま）を読む手前まで進め、その大きさだけ読めるリーダーを返す
fn raw_reader<'a>(file: &'a mut File, entry: &Entry) -> Result<std::io::Take<&'a mut File>, String> {
    if entry.encrypted() {
        return Err("unsupported Zip archive: Password required to decrypt file".to_string());
    }
    let local = read_at(file, entry.local_offset, 30)?;
    if u32_at(&local, 0) != LOCAL_SIG {
        return Err("invalid Zip archive: ローカルヘッダが見つかりません".to_string());
    }
    // ローカルヘッダの名前と付加情報の長さは、目録の値と違うことがあるので、ローカルヘッダの値で飛ばす
    let skip = u16_at(&local, 26) as u64 + u16_at(&local, 28) as u64;
    file.seek(SeekFrom::Start(entry.local_offset + 30 + skip)).map_err(|e| e.to_string())?;
    Ok(file.take(entry.compressed_size))
}

/// 展開しながら読むリーダー（無圧縮と deflate だけ。ほかの方式はエラー）
fn decoder<'a>(file: &'a mut File, entry: &Entry) -> Result<Box<dyn Read + 'a>, String> {
    let raw = raw_reader(file, entry)?;
    match entry.method {
        0 => Ok(Box::new(raw)),
        8 => Ok(Box::new(flate2::read::DeflateDecoder::new(raw))),
        m => Err(format!("unsupported Zip archive: Compression method {m} not supported")),
    }
}

/// エントリを展開して全部読む。大きさと CRC-32 が目録と合わなければエラー
pub fn read_entry(file: &mut File, entry: &Entry) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(entry.size.min(1 << 30) as usize);
    decoder(file, entry)?.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() as u64 != entry.size {
        return Err(format!("invalid Zip archive: 展開した大きさが合いません（{} / {}）", buf.len(), entry.size));
    }
    let mut crc = flate2::Crc::new();
    crc.update(&buf);
    if crc.sum() != entry.crc32 {
        return Err("invalid Zip archive: CRC-32 が合いません".to_string());
    }
    Ok(buf)
}

/// エントリの先頭の `n` バイトだけ展開して読む（中身が画像かを見る用）
pub fn read_prefix(file: &mut File, entry: &Entry, n: usize) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(n);
    decoder(file, entry)?.take(n as u64).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// UTF-8 として読めればそのまま、読めなければ CP437（zip 9.7 の `name()` と同じ読み方）
pub fn cp437_name(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(s) => s.to_string(),
        Err(_) => raw.iter().map(|&b| if b < 0x80 { b as char } else { CP437_HIGH[(b - 0x80) as usize] }).collect(),
    }
}

/// CP437 の 0x80〜0xFF（zip 9.7 の cp437.rs と同じ対応）
const CP437_HIGH: [char; 128] = [
    '\u{00c7}', '\u{00fc}', '\u{00e9}', '\u{00e2}', '\u{00e4}', '\u{00e0}', '\u{00e5}', '\u{00e7}',
    '\u{00ea}', '\u{00eb}', '\u{00e8}', '\u{00ef}', '\u{00ee}', '\u{00ec}', '\u{00c4}', '\u{00c5}',
    '\u{00c9}', '\u{00e6}', '\u{00c6}', '\u{00f4}', '\u{00f6}', '\u{00f2}', '\u{00fb}', '\u{00f9}',
    '\u{00ff}', '\u{00d6}', '\u{00dc}', '\u{00a2}', '\u{00a3}', '\u{00a5}', '\u{20a7}', '\u{0192}',
    '\u{00e1}', '\u{00ed}', '\u{00f3}', '\u{00fa}', '\u{00f1}', '\u{00d1}', '\u{00aa}', '\u{00ba}',
    '\u{00bf}', '\u{2310}', '\u{00ac}', '\u{00bd}', '\u{00bc}', '\u{00a1}', '\u{00ab}', '\u{00bb}',
    '\u{2591}', '\u{2592}', '\u{2593}', '\u{2502}', '\u{2524}', '\u{2561}', '\u{2562}', '\u{2556}',
    '\u{2555}', '\u{2563}', '\u{2551}', '\u{2557}', '\u{255d}', '\u{255c}', '\u{255b}', '\u{2510}',
    '\u{2514}', '\u{2534}', '\u{252c}', '\u{251c}', '\u{2500}', '\u{253c}', '\u{255e}', '\u{255f}',
    '\u{255a}', '\u{2554}', '\u{2569}', '\u{2566}', '\u{2560}', '\u{2550}', '\u{256c}', '\u{2567}',
    '\u{2568}', '\u{2564}', '\u{2565}', '\u{2559}', '\u{2558}', '\u{2552}', '\u{2553}', '\u{256b}',
    '\u{256a}', '\u{2518}', '\u{250c}', '\u{2588}', '\u{2584}', '\u{258c}', '\u{2590}', '\u{2580}',
    '\u{03b1}', '\u{00df}', '\u{0393}', '\u{03c0}', '\u{03a3}', '\u{03c3}', '\u{00b5}', '\u{03c4}',
    '\u{03a6}', '\u{0398}', '\u{03a9}', '\u{03b4}', '\u{221e}', '\u{03c6}', '\u{03b5}', '\u{2229}',
    '\u{2261}', '\u{00b1}', '\u{2265}', '\u{2264}', '\u{2320}', '\u{2321}', '\u{00f7}', '\u{2248}',
    '\u{00b0}', '\u{2219}', '\u{00b7}', '\u{221a}', '\u{207f}', '\u{00b2}', '\u{25a0}', '\u{00a0}',
];
