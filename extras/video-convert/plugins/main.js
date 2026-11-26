// video-convert: アプリの中で再生できない動画（AVI・FLV・WMV・中身が TS の mp4 など）を見つけて、
// H.264 + AAC の MP4 に変換する Extension（T298）。
//
// 流れ（ユーザーと決めた）:
//   1. 変換したものは、まずこの Extension の置き場（キャッシュ。app.thumb.getFrameDir）に作る。元のファイルには触らない
//   2. 専用の画面で変換前と変換後を見比べ、再生して確かめる
//   3. 利用者が「置き換える」を押したら、本体の app.media.replaceFile で元と差し替える
//      （元はゴミ箱へ・記録は新しい MP4 が引き継ぐ・同じ名前の別のファイルがあれば断る）
//   キャッシュに作ったものは、確かめるためだけに使う（ビューアー・Skin・Remote Viewer の再生には使わない）
//
// 役割の分け方:
//   - この JS（Extension 本体）: 見つける・調べる（ffprobe）・待ちの列・変換（app.ffmpeg.start。裏で動き、進み具合と終わりが
//     Hook で届く）・置き換える。状態は app.storage に持つ（起動し直しても一覧と待ちの列が残る）
//   - pages/main.js（専用の画面）: 表示と操作だけ。上の処理は wcPage.call で provides を呼ぶ
//
// 「確実に再生できる組」（ユーザーと決めた。これ以外を候補に出す）:
//   入れ物 MP4 / MOV（ffprobe の format_name の先頭が mov）か WebM（matroska で拡張子 .webm）×
//   映像 H.264（8 ビットの 4:2:0）/ VP8 / VP9 / AV1 × 音声 なし / AAC / MP3 / Opus / Vorbis / FLAC

var OUT_NAME = 'converted.mp4';
var NOTIFY_ID = 'convert';
var PAGE_ID = 'main';

var PLAYABLE_VIDEO = ['h264', 'vp8', 'vp9', 'av1'];
var PLAYABLE_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
// MP4 に入れたまま（入れ替えだけで）使える音声。それ以外は AAC にする
var MP4_COPY_AUDIO = ['aac', 'mp3'];
// MP4 の文字の字幕（mov_text）に移せる字幕。これ以外（画像の字幕など）は MP4 に入らないので無くなる
var TEXT_SUBTITLES = ['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'];
// 取り込みのときの自動の変換で、調べる前に候補にする拡張子（これ以外は再生できる形式がほとんどなので調べない。
// mp4 は中身が TS のことがあるので入れる）
var AUTO_EXTS = ['avi', 'flv', 'f4v', 'wmv', 'asf', 'ts', 'mts', 'm2ts', 'tp', 'mkv', 'mpg', 'mpeg', 'vob', 'rm', 'rmvb',
  '3gp', '3g2', 'divx', 'xvid', 'ogv', 'mp4', 'm4v', 'mov'];

// 試す順のエンコーダー（GPU の物 → Windows の物）。h264_mf は GPU があればその H.264 の部品を使う（hw）
var ENCODERS = ['h264_nvenc', 'h264_amf', 'h264_mf_hw', 'h264_mf'];

var running = null; // { mediaId, jobId }

function t(key, params) {
  var s = app.i18n.t(key);
  if (params) {
    Object.keys(params).forEach(function (k) {
      s = s.split('{' + k + '}').join(String(params[k]));
    });
  }
  return s;
}

// ── 保存（app.storage は文字列だけなので JSON にする）──────────────────
function load(key, fallback) {
  try {
    var v = app.storage.get(key);
    return v === null || v === undefined || v === '' ? fallback : JSON.parse(v);
  } catch (e) {
    return fallback;
  }
}
function save(key, value) { app.storage.set(key, JSON.stringify(value)); }
function itemKey(id) { return 'item:' + id; }
function loadItem(id) { return load(itemKey(id), null); }
function saveItem(item) { save(itemKey(item.id), item); }
function listIds() { return load('list', []); }
function saveList(ids) { save('list', ids); }
function queue() { return load('queue', []); }
function saveQueue(q) { save('queue', q); }
// 除外したもの（変換しない動画。ユーザーから）: { <mediaId>: { id, filename, path, size, format, excludedAt } }。
// 探しても・取り込みのときの自動の変換でも出さない。除外のタブで見られ、取り消せる
function excluded() { return load('excluded', {}); }
function saveExcluded(x) { save('excluded', x); }
function isExcluded(id) { return Object.prototype.hasOwnProperty.call(excluded(), id); }

function setting(key, fallback) {
  var v = app.settings.get(key);
  return v === null || v === undefined ? fallback : v;
}

function notifyPage(event, payload) {
  try { app.tabs.postToPage(PAGE_ID, event, payload); } catch (e) { /* 画面が開いていなければ何もしない */ }
}

function extOf(name) {
  var i = String(name || '').lastIndexOf('.');
  return i >= 0 ? String(name).slice(i + 1).toLowerCase() : '';
}

// ── 判定 ─────────────────────────────────────────────────────────
// 取り込みのときに meta-video が保存した情報（入れ物・映像・音声）で、確実に再生できるか。分からなければ null
function playableFromDb(filename, info) {
  if (!info || !info.actualFormat) return null;
  var fmt = String(info.actualFormat);
  var container = fmt === 'mov' || (fmt === 'matroska' && extOf(filename) === 'webm');
  if (!container) return false;
  if (!info.codec || PLAYABLE_VIDEO.indexOf(String(info.codec)) < 0) return false;
  if (info.audioCodec && PLAYABLE_AUDIO.indexOf(String(info.audioCodec)) < 0) return false;
  // H.264 の 10 ビット（再生できない）はここでは見分けられないが、まれなので再生できるとみなす
  // （調べ直すと、ライブラリのほとんどの動画を ffprobe で開くことになり、HDD では何十分もかかる）
  return true;
}

function ffprobe(path) {
  var r = app.ffmpeg.exec(['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
    { binary: 'ffprobe', timeout_ms: 60000 });
  if (!r || r.exit_code !== 0) throw new Error((r && r.stderr) || 'ffprobe failed');
  return JSON.parse(r.stdout || '{}');
}

// ffprobe の結果を、画面に出す形にまとめる
function summarize(json, filename) {
  var streams = json.streams || [];
  var fmt = json.format || {};
  var video = null;
  var audio = [];
  var subs = [];
  var others = 0;
  streams.forEach(function (s) {
    var disp = s.disposition || {};
    if (s.codec_type === 'video' && !disp.attached_pic) {
      // bFrames: 表示の順がデコードの順と入れ替わるコマ（B フレーム）の深さ。AVI では入れ物を移すと表示の順が崩れることがある（T300）
      if (!video) video = { index: s.index, codec: s.codec_name || '', width: s.width || 0, height: s.height || 0, pixFmt: s.pix_fmt || '', bFrames: Number(s.has_b_frames) || 0, durationMs: Math.round((Number(s.duration) || 0) * 1000) };
      else others++;
    } else if (s.codec_type === 'audio') {
      audio.push({ index: s.index, codec: s.codec_name || '', channels: s.channels || 0, lang: (s.tags && s.tags.language) || '' });
    } else if (s.codec_type === 'subtitle') {
      subs.push({ index: s.index, codec: s.codec_name || '', lang: (s.tags && s.tags.language) || '', text: TEXT_SUBTITLES.indexOf(s.codec_name || '') >= 0 });
    } else {
      others++;
    }
  });
  var formatName = String(fmt.format_name || '').split(',')[0];
  return {
    container: formatName,
    containerLabel: containerLabel(formatName, filename),
    durationMs: Math.round((Number(fmt.duration) || 0) * 1000),
    video: video,
    audio: audio,
    subs: subs,
    others: others,
  };
}

function containerLabel(fmt, filename) {
  if (fmt === 'mov') return extOf(filename) === 'mov' ? 'MOV' : 'MP4';
  if (fmt === 'matroska') return extOf(filename) === 'webm' ? 'WebM' : 'MKV';
  var map = { avi: 'AVI', flv: 'FLV', asf: 'WMV / ASF', mpegts: 'MPEG-TS', mpeg: 'MPEG-PS', rm: 'RealMedia', ogg: 'Ogg' };
  return map[fmt] || fmt.toUpperCase();
}

function h264Playable(v) {
  return v && v.codec === 'h264' && (v.pixFmt === 'yuv420p' || v.pixFmt === 'yuvj420p' || v.pixFmt === '');
}

function isPlayable(sum, filename) {
  var container = sum.container === 'mov' || (sum.container === 'matroska' && extOf(filename) === 'webm');
  if (!container || !sum.video) return false;
  if (PLAYABLE_VIDEO.indexOf(sum.video.codec) < 0) return false;
  if (sum.video.codec === 'h264' && !h264Playable(sum.video)) return false;
  return sum.audio.every(function (a) { return PLAYABLE_AUDIO.indexOf(a.codec) >= 0; });
}

// 変換のしかた: 映像は H.264（8 ビット 4:2:0）ならそのまま、ほかはエンコード。音声は AAC / MP3 ならそのまま、ほかは AAC。
// 字幕は文字のものだけ MP4 の文字の字幕に移す（色・位置は無くなる）。画像の字幕などは無くなる。
// ただし AVI に入った B フレームありの H.264 はエンコードする（T300）: AVI には表示の時刻が無く、昔の Windows のエンコーダーは
// B フレームの遅れを空のコマで埋めている。そのまま MP4 に移すと表示の時刻がデコードの順で付き、ブラウザではコマの順が入れ替わって
// ガクガクになった（ffmpeg で見ると H.264 の中の順で並べ直すので気づけない）。B フレームの有無が分からない（以前の版で調べた）ときもエンコードする
function aviReorderRisk(sum) {
  return sum.container === 'avi' && !!sum.video && sum.video.codec === 'h264' && !(sum.video.bFrames === 0);
}

function plan(sum, cfg) {
  var notes = [];
  var video = 'none';
  var width = 0;
  var height = 0;
  if (sum.video) {
    width = sum.video.width;
    height = sum.video.height;
    var shrink = cfg.maxHeight > 0 && height > cfg.maxHeight;
    if (shrink) {
      // 縦横比を保って縮める（4:2:0 なので偶数にそろえる。ffmpeg に渡すフィルターと同じ計算）
      width = Math.floor(width * cfg.maxHeight / height / 2) * 2;
      height = Math.floor(cfg.maxHeight / 2) * 2;
      notes.push('shrink');
    }
    var reorder = h264Playable(sum.video) && aviReorderRisk(sum);
    if (reorder && !shrink) notes.push('aviReorder');
    video = h264Playable(sum.video) && !shrink && !reorder ? 'copy' : 'encode';
  } else {
    notes.push('noVideo');
  }
  var audio = sum.audio.map(function (a) { return MP4_COPY_AUDIO.indexOf(a.codec) >= 0 ? 'copy' : 'aac'; });
  var subs = sum.subs.map(function (x) { return x.text ? 'text' : 'drop'; });
  if (subs.indexOf('text') >= 0) notes.push('subsText');
  if (subs.indexOf('drop') >= 0) notes.push('subsDropped');
  if (sum.subs.some(function (x) { return x.codec === 'ass' || x.codec === 'ssa'; })) notes.push('subsStyleLost');
  if (sum.others > 0) notes.push('othersDropped');
  return { video: video, audio: audio, subs: subs, notes: notes, width: width, height: height };
}

// ── エンコーダー ──────────────────────────────────────────────────
// PC で使えるものを、実際に少しエンコードして確かめる（入っていても GPU やドライバーが無ければ失敗する）。結果は覚えておく
// 試し方は本体が持つ（app.ffmpeg.h264Encoders。Remote Viewer と同じ。T241）。本体が覚えておくので 2 回目からはすぐ返る
function detectEncoders(force) {
  var found = { available: [], checkedAt: null };
  try {
    found = app.ffmpeg.h264Encoders(force ? { force: true } : {}) || found;
  } catch (e) { /* 試せなければ「使えるものが無い」として扱う */ }
  return {
    available: (found.available || []).filter(function (n) { return ENCODERS.indexOf(n) >= 0; }),
    checkedAt: found.checkedAt || null,
  };
}

function chooseEncoder() {
  var wanted = setting('encoder', 'auto');
  var available = detectEncoders(false).available;
  if (wanted !== 'auto' && available.indexOf(wanted) >= 0) return wanted;
  return available.length > 0 ? available[0] : null;
}

// 画質のプリセット: best（最高画質。既定。ユーザーと決めた）/ high / standard / custom（値を自分で決める。レビュー中にユーザーから）
// プリセットの値（エンコーダーごとの本来の値。NVENC の CQ・AMF の QP は小さいほど、Windows の quality は大きいほど高画質）
var PRESET_VALUES = {
  best: { nvenc: 19, amf: 18, mf: 90 },
  high: { nvenc: 23, amf: 22, mf: 75 },
  standard: { nvenc: 28, amf: 26, mf: 60 },
};
// カスタムの既定（「最高画質」と同じ）と、受け付ける範囲
var CUSTOM_DEFAULTS = {
  custom_rate: 'quality',
  custom_q_nvenc: 19,
  custom_q_amf: 18,
  custom_q_mf: 90,
  custom_bitrate_kbps: 8000,
  custom_nvenc_preset: 'p6',
  custom_amf_preset: 'quality',
  custom_audio_kbps: 192,
  custom_max_height: 0,
};
var CUSTOM_RANGES = {
  custom_q_nvenc: [0, 51],
  custom_q_amf: [0, 51],
  custom_q_mf: [1, 100],
  custom_bitrate_kbps: [100, 200000],
  custom_audio_kbps: [32, 512],
};
var CUSTOM_CHOICES = {
  custom_rate: ['quality', 'bitrate'],
  custom_nvenc_preset: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  custom_amf_preset: ['speed', 'balanced', 'quality'],
  custom_max_height: [0, 2160, 1440, 1080, 720, 480],
};

// 変換に使う値をまとめる。プリセットなら決まった値、カスタムなら設定の値
function encodeConfig(preset) {
  var quality = preset || setting('quality', 'best');
  if (quality !== 'custom') {
    var v = PRESET_VALUES[quality] || PRESET_VALUES.best;
    return { quality: quality, rate: 'quality', q: v, bitrateKbps: 0, nvencPreset: 'p6', amfPreset: 'quality', audioKbps: 192, maxHeight: 0 };
  }
  var c = {};
  Object.keys(CUSTOM_DEFAULTS).forEach(function (k) { c[k] = setting(k, CUSTOM_DEFAULTS[k]); });
  return {
    quality: 'custom',
    rate: c.custom_rate,
    q: { nvenc: Number(c.custom_q_nvenc), amf: Number(c.custom_q_amf), mf: Number(c.custom_q_mf) },
    bitrateKbps: Number(c.custom_bitrate_kbps),
    nvencPreset: c.custom_nvenc_preset,
    amfPreset: c.custom_amf_preset,
    audioKbps: Number(c.custom_audio_kbps),
    maxHeight: Number(c.custom_max_height) || 0,
  };
}

function encoderArgs(name, cfg) {
  var br = cfg.rate === 'bitrate' && cfg.bitrateKbps > 0 ? cfg.bitrateKbps : 0;
  // ビットレートで決めるときは、動きの多い場面で上限の 1.5 倍まで使ってよいことにする
  var brArgs = br ? ['-b:v', br + 'k', '-maxrate', Math.round(br * 1.5) + 'k', '-bufsize', (br * 2) + 'k'] : [];
  if (name === 'h264_nvenc') {
    var nv = ['-c:v', 'h264_nvenc', '-preset', cfg.nvencPreset, '-tune', 'hq'];
    nv = nv.concat(br ? ['-rc', 'vbr'].concat(brArgs) : ['-rc', 'vbr', '-cq', String(cfg.q.nvenc), '-b:v', '0']);
    return nv.concat(['-pix_fmt', 'yuv420p']);
  }
  if (name === 'h264_amf') {
    var amf = ['-c:v', 'h264_amf', '-quality', cfg.amfPreset];
    if (br) {
      amf = amf.concat(['-rc', 'vbr_peak']).concat(brArgs);
    } else {
      var qp = String(cfg.q.amf);
      amf = amf.concat(['-rc', 'cqp', '-qp_i', qp, '-qp_p', qp, '-qp_b', qp]);
    }
    return amf.concat(['-pix_fmt', 'nv12']);
  }
  var mf = ['-c:v', 'h264_mf'];
  mf = mf.concat(br ? ['-rate_control', 'pc_vbr'].concat(brArgs) : ['-rate_control', 'quality', '-quality', String(cfg.q.mf)]);
  mf.push('-pix_fmt', 'nv12');
  if (name === 'h264_mf_hw') mf.push('-hw_encoding', '1');
  return mf;
}

function buildArgs(src, out, sum, p, encoder, cfg) {
  // +genpts: AVI などで時刻の無いパケットに時刻を付ける（入れ替えだけのときに MP4 に書けないことがある）
  var args = ['-y', '-hide_banner', '-v', 'error', '-fflags', '+genpts', '-i', src];
  if (sum.video) args.push('-map', '0:' + sum.video.index);
  sum.audio.forEach(function (a) { args.push('-map', '0:' + a.index); });
  sum.subs.forEach(function (x, i) { if (p.subs[i] === 'text') args.push('-map', '0:' + x.index); });
  if (p.video === 'copy') {
    args.push('-c:v', 'copy', '-tag:v', 'avc1');
  } else if (p.video === 'encode') {
    // 大きさは plan で決めたもの（最大の解像度で縮める・幅と高さは偶数。4:2:0 は奇数の大きさを書けない）
    args = args.concat(encoderArgs(encoder, cfg)).concat(['-vf', 'scale=' + p.width + ':' + p.height]);
  }
  p.audio.forEach(function (how, i) {
    if (how === 'copy') {
      args.push('-c:a:' + i, 'copy');
    } else {
      // 2ch のときの値。それより多いチャンネルは 2 倍にする
      var ch = sum.audio[i].channels || 2;
      args.push('-c:a:' + i, 'aac', '-b:a:' + i, (ch > 2 ? cfg.audioKbps * 2 : cfg.audioKbps) + 'k');
    }
  });
  if (p.subs.indexOf('text') >= 0) args.push('-c:s', 'mov_text');
  args.push('-dn', '-map_chapters', '0', '-movflags', '+faststart', '-max_muxing_queue_size', '4096', out);
  return args;
}

// ── 一覧の項目 ─────────────────────────────────────────────────────
function fileSig(m) { return String(m.file_size || 0) + '|' + String(m.mtime || ''); }

// メディアを調べて一覧の項目を作る（作り済みで、ファイルが変わっていなければ調べ直さない）。再生できるものは null
function inspect(id, force) {
  var m = app.media.get(id);
  if (!m || m.media_type !== 'video') return null;
  var prev = loadItem(id);
  var sig = fileSig(m);
  if (prev && prev.sig === sig && !force) return prev;
  var path = app.media.getFilePath(id).path;
  var sum = summarize(ffprobe(path), m.filename);
  if (isPlayable(sum, m.filename)) {
    if (prev) app.storage.remove(itemKey(id));
    return null;
  }
  // ファイルが変わったら、前に作った変換は使えない
  if (prev && prev.sig !== sig) app.thumb.removeFile(id, OUT_NAME);
  var item = {
    id: id,
    filename: m.filename,
    path: path,
    size: m.file_size || 0,
    sig: sig,
    before: sum,
    plan: plan(sum, encodeConfig()),
    state: 'candidate',
    error: null,
    progress: null,
    after: null,
    outSize: 0,
  };
  saveItem(item);
  return item;
}

// 一覧と記録から消す（変換したもの（キャッシュ）も）
function forget(id) {
  app.thumb.removeFile(id, OUT_NAME);
  app.storage.remove(itemKey(id));
  saveList(listIds().filter(function (x) { return x !== id; }));
}

// 一覧に出さない記録（T301）: 別名で保存したもの。元の動画は残るので、記録は「探しても候補に戻さない」目印として残し、行だけ隠す
function hiddenItem(item) {
  return !!item && item.state === 'savedAs';
}

function addToList(ids) {
  var list = listIds();
  var seen = {};
  list.forEach(function (x) { seen[x] = true; });
  ids.forEach(function (x) { if (!seen[x]) { list.push(x); seen[x] = true; } });
  saveList(list);
}

function setState(item, state, extra) {
  item.state = state;
  Object.keys(extra || {}).forEach(function (k) { item[k] = extra[k]; });
  saveItem(item);
  notifyPage('item', item);
  return item;
}

// ── 待ちの列と変換 ────────────────────────────────────────────────
function enqueue(ids) {
  var q = queue();
  var added = 0;
  ids.forEach(function (id) {
    if (q.indexOf(id) >= 0 || (running && running.mediaId === id)) return;
    q.push(id);
    added++;
    var item = loadItem(id);
    if (item && item.state !== 'replaced') setState(item, 'queued', { error: null, progress: null });
  });
  saveQueue(q);
  pump();
  return added;
}

// 次の 1 本を始める（動いている間は何もしない）。調べて変換の要らなかったものは飛ばす
function pump() {
  if (running) return;
  var q = queue();
  while (q.length > 0) {
    var id = q.shift();
    saveQueue(q);
    var item = null;
    try {
      item = inspect(id, false);
    } catch (e) {
      var failed = loadItem(id);
      if (failed) setState(failed, 'failed', { error: String(e && e.message || e) });
      continue;
    }
    if (!item) continue; // 再生できるので変換しない
    addToList([id]);
    if (item.state === 'converted' || item.state === 'replaced' || item.state === 'savedAs') continue;
    if (start(item)) return;
  }
  updateNotify();
}

function start(item) {
  // 待っている間に設定が変わっていることがあるので、始めるときの設定で決め直す
  var cfg = encodeConfig();
  item.plan = plan(item.before, cfg);
  var encoder = item.plan.video === 'encode' ? chooseEncoder() : null;
  if (item.plan.video === 'encode' && !encoder) {
    setState(item, 'failed', { error: t('videoConvert.error.noEncoder') });
    return false;
  }
  var dir = app.thumb.getFrameDir(item.id).path;
  var out = dir + '\\' + OUT_NAME;
  var args = buildArgs(item.path, out, item.before, item.plan, encoder, cfg);
  try {
    var r = app.ffmpeg.start(args, { durationMs: item.before.durationMs, meta: { mediaId: item.id } });
    running = { mediaId: item.id, jobId: r.jobId };
    setState(item, 'converting', { error: null, progress: 0, encoder: encoder });
    updateNotify();
    return true;
  } catch (e) {
    setState(item, 'failed', { error: String(e && e.message || e) });
    return false;
  }
}

function updateNotify() {
  var waiting = queue().length;
  if (!running && waiting === 0) return;
  var item = running ? loadItem(running.mediaId) : null;
  var pct = item && typeof item.progress === 'number' ? Math.round(item.progress * 100) : 0;
  app.notify.post({
    id: NOTIFY_ID,
    type: 'progress',
    title: t('videoConvert.notify.title'),
    body: item ? t('videoConvert.notify.converting', { name: item.filename, pct: pct, waiting: waiting }) : '',
    progress: { current: pct, total: 100 },
  });
}

app.hooks.register('ffmpeg-job-progress', function (p) {
  if (!running || p.jobId !== running.jobId) return;
  var item = loadItem(running.mediaId);
  if (!item) return;
  item.progress = typeof p.progressPct === 'number' ? p.progressPct : null;
  item.speed = p.speed;
  saveItem(item);
  notifyPage('progress', { id: item.id, progress: item.progress, speed: p.speed });
  updateNotify();
});

app.hooks.register('ffmpeg-job-done', function (p) {
  if (verifying[p.jobId]) {
    var vid = verifying[p.jobId];
    delete verifying[p.jobId];
    var vitem = loadItem(vid);
    if (!vitem || !vitem.verify) return;
    var v = vitem.verify;
    // 比べられなかった（ffmpeg が失敗した）ときは絵の結果なしで決める
    v.picture = p.ok ? readPictureCheck(vid, v.points || VERIFY_POINTS.length) : null;
    finishVerify(vitem, v);
    return;
  }
  if (!running || p.jobId !== running.jobId) return;
  var id = running.mediaId;
  running = null;
  var item = loadItem(id);
  if (item) {
    if (p.ok) {
      finishConverted(item);
    } else {
      app.thumb.removeFile(id, OUT_NAME);
      setState(item, p.canceled ? 'candidate' : 'failed', { progress: null, error: p.canceled ? null : shortError(p.error) });
    }
  }
  if (queue().length === 0) {
    app.notify.dismiss(NOTIFY_ID);
    if (item && p.ok) {
      app.notify.post({ type: 'success', title: t('videoConvert.notify.doneTitle'), body: t('videoConvert.notify.doneBody') });
    }
  }
  pump();
});

// 書き出したものを確かめる（映像があるか）。映像が無ければ失敗にする。
// 長さが元と合わないものは失敗にせず残し、自動の確認で「要確認（長さ）」にする（T300。ユーザーと決めた）。
// 元の途中が壊れている・入れ物の記録する長さが不正確なことが多く、変換したものは読めた所までは正しい。見て決めてもらう
function lengthOf(sum) {
  // 映像の長さで比べる（入れ物の長さは、音声だけが長いもので映像より長くなる）
  return sum.video && sum.video.durationMs > 0 ? sum.video.durationMs : sum.durationMs || 0;
}

function finishConverted(item) {
  try {
    var dir = app.thumb.getFrameDir(item.id).path;
    var sum = summarize(ffprobe(dir + '\\' + OUT_NAME), OUT_NAME);
    if (item.before.video && !sum.video) throw new Error(t('videoConvert.error.noVideoOut'));
    var want = lengthOf(item.before);
    var got = lengthOf(sum);
    item.lengthMismatch = want > 0 && Math.abs(got - want) > Math.max(2000, want * 0.02) ? { gotMs: got, wantMs: want } : null;
    var outSize = 0;
    try { outSize = Number(app.ffmpeg.exec(['-v', 'error', '-show_entries', 'format=size', '-of', 'csv=p=0', dir + '\\' + OUT_NAME], { binary: 'ffprobe' }).stdout.trim()) || 0; } catch (e) { outSize = 0; }
    setState(item, 'converted', { progress: null, after: sum, outSize: outSize, error: null, convertedAt: new Date().toISOString(), verify: null, lengthMismatch: item.lengthMismatch });
    verify(item);
  } catch (e) {
    app.thumb.removeFile(item.id, OUT_NAME);
    setState(item, 'failed', { progress: null, error: String(e && e.message || e) });
  }
}

// ── 変換したものを自動で確かめる（T300。ユーザーと決めた）─────────────────────
// 厳密にはしない。明らかにおかしいものを「要確認」にして、置き換えの前に「確認」で見てもらう（置き換えは止めない）:
//   1. 表示の順（order）: 5 か所 × 2 秒で、B フレームがあるのに、パケットの表示の時刻がデコードの順のまま一度も前に戻らない
//      → ブラウザで見るとコマの順が入れ替わってガクガクになる（今回の不具合の形。正しいものは 2 秒で何十回も戻る）
//   2. 音声の長さ（audio）: 変換後の音声と映像の長さが 1 秒以上違う（音ずれ・途中で切れた）
//   3. 絵（picture）: 5 か所 × 2 秒を元と変換後で同じ時刻からデコードし、小さな灰色にして SSIM（似ている度合い）で比べる。
//      平均が 0.85 未満か、1 コマでも 0.5 未満なら崩れ・真っ黒・ずれ。重いので裏で動かす（app.ffmpeg.start）
// ffmpeg のデコーダーは H.264 の中の順でコマを並べ直すので、1 の壊れ方は 3 では分からない（試して確かめた）
var VERIFY_POINTS = [0.1, 0.3, 0.5, 0.7, 0.9];
var VERIFY_SECONDS = 2;
var SSIM_MEAN_MIN = 0.85;
var SSIM_FRAME_MIN = 0.5;
var verifying = {}; // jobId → mediaId（絵の比較の ffmpeg）

function verifyPoints(durationMs) {
  var d = (durationMs || 0) / 1000;
  if (d <= VERIFY_SECONDS) return [0];
  var seen = {};
  return VERIFY_POINTS.map(function (p) { return Math.max(0, Math.min(d - VERIFY_SECONDS, d * p)); })
    .filter(function (x) { var k = x.toFixed(2); if (seen[k]) return false; seen[k] = true; return true; });
}

// 1. 表示の順。B フレームのある窓で、表示の時刻が一度も戻らない窓の数を返す（B フレームのある窓が無ければ 0）
function checkOrder(path, points) {
  var bad = 0;
  var checked = 0;
  points.forEach(function (at) {
    var r;
    try {
      r = app.ffmpeg.exec(['-v', 'error', '-select_streams', 'v:0', '-read_intervals', at.toFixed(3) + '%+' + VERIFY_SECONDS,
        '-show_entries', 'packet=pts_time:frame=pict_type', '-of', 'json', path], { binary: 'ffprobe', timeout_ms: 60000 });
    } catch (e) { return; }
    if (!r || r.exit_code !== 0) return;
    var j = {};
    try { j = JSON.parse(r.stdout || '{}'); } catch (e) { return; }
    var list = j.packets_and_frames || [];
    var pts = [];
    var b = 0;
    list.forEach(function (x) {
      if (x.type === 'packet') { var v = Number(x.pts_time); if (isFinite(v)) pts.push(v); }
      else if (x.pict_type === 'B') b++;
    });
    if (b === 0 || pts.length < 2) return;
    checked++;
    var back = 0;
    for (var i = 1; i < pts.length; i++) if (pts[i] < pts[i - 1]) back++;
    if (back === 0) bad++;
  });
  return { bad: bad, checked: checked };
}

// 2. 音声と映像の長さ
function checkAudio(path) {
  try {
    var r = app.ffmpeg.exec(['-v', 'error', '-show_entries', 'stream=codec_type,duration', '-of', 'json', path], { binary: 'ffprobe', timeout_ms: 60000 });
    var streams = (JSON.parse(r.stdout || '{}').streams) || [];
    var v = streams.filter(function (x) { return x.codec_type === 'video'; })[0];
    var a = streams.filter(function (x) { return x.codec_type === 'audio'; })[0];
    if (!v || !a) return null;
    var dv = Number(v.duration);
    var da = Number(a.duration);
    if (!isFinite(dv) || !isFinite(da)) return null;
    return Math.round(Math.abs(dv - da) * 1000) / 1000;
  } catch (e) {
    return null;
  }
}

// フィルターの中に書くパス（Windows のコロンと区切りを書けるようにする）
function filterPath(p) {
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}
function ssimName(k) { return 'verify-ssim-' + k + '.txt'; }

// 3. 絵の比較を裏で始める
function startPictureCheck(item, points) {
  var dir = app.thumb.getFrameDir(item.id).path;
  var out = dir + '\\' + OUT_NAME;
  var args = ['-hide_banner', '-v', 'error', '-y'];
  points.forEach(function (at) {
    args.push('-ss', at.toFixed(3), '-t', String(VERIFY_SECONDS), '-i', item.path);
    args.push('-ss', at.toFixed(3), '-t', String(VERIFY_SECONDS), '-i', out);
  });
  var chains = points.map(function (_, k) {
    app.thumb.removeFile(item.id, ssimName(k));
    // 大きさは元と変換後で同じにそろえる（縮めた変換でも比べられるように。縦横比は両方とも同じだけ崩れる）
    var prep = 'scale=320:240,setsar=1,format=gray,setpts=PTS-STARTPTS';
    return '[' + (2 * k) + ':v]' + prep + '[s' + k + '];[' + (2 * k + 1) + ':v]' + prep + '[o' + k + '];' +
      '[s' + k + '][o' + k + "]ssim=stats_file='" + filterPath(dir + '\\' + ssimName(k)) + "'[x" + k + ']';
  });
  args.push('-filter_complex', chains.join(';'));
  points.forEach(function (_, k) { args.push('-map', '[x' + k + ']', '-f', 'null', '-'); });
  var r = app.ffmpeg.start(args, { limitThreads: true, meta: { mediaId: item.id, verify: true } });
  verifying[r.jobId] = item.id;
}

// 絵の比較の結果を読む（窓ごとの stats_file の All:）
function readPictureCheck(id, count) {
  var sum = 0;
  var n = 0;
  var min = 1;
  for (var k = 0; k < count; k++) {
    var txt = app.thumb.readFile(id, ssimName(k));
    app.thumb.removeFile(id, ssimName(k));
    if (!txt) continue;
    String(txt).split(/\r?\n/).forEach(function (line) {
      var m = /All:([0-9.]+)/.exec(line);
      if (!m) return;
      var v = Number(m[1]);
      if (!isFinite(v)) return;
      sum += v; n++;
      if (v < min) min = v;
    });
  }
  return n > 0 ? { mean: Math.round(sum / n * 10000) / 10000, min: Math.round(min * 10000) / 10000, frames: n } : null;
}

// 変換が終わった 1 本を確かめる。1 と 2 はその場で、3 は裏で（終わったら finishVerify）
function verify(item) {
  var dir = app.thumb.getFrameDir(item.id).path;
  var out = dir + '\\' + OUT_NAME;
  var points = verifyPoints(item.before.durationMs);
  var v = { status: 'checking', reasons: [], order: null, audioDiffSec: null, picture: null, points: points.length };
  try {
    v.order = checkOrder(out, points);
    v.audioDiffSec = checkAudio(out);
  } catch (e) { /* 確かめられなかったものは理由に入れない */ }
  if (!item.before.video) {
    finishVerify(item, v);
    return;
  }
  setState(item, 'converted', { verify: v });
  try {
    startPictureCheck(item, points);
  } catch (e) {
    finishVerify(item, v);
  }
}

function finishVerify(item, v) {
  var reasons = [];
  var cur0 = loadItem(item.id) || item;
  v.length = cur0.lengthMismatch || null;
  if (v.length) reasons.push('length');
  if (v.order && v.order.bad > 0) reasons.push('order');
  if (v.audioDiffSec !== null && v.audioDiffSec >= 1) reasons.push('audio');
  if (v.picture && (v.picture.mean < SSIM_MEAN_MIN || v.picture.min < SSIM_FRAME_MIN)) reasons.push('picture');
  v.reasons = reasons;
  v.status = reasons.length > 0 ? 'warn' : 'ok';
  v.checkedAt = new Date().toISOString();
  var cur = loadItem(item.id) || item;
  // 確かめている間に捨てた・置き換えたものは書き換えない
  if (cur.state !== 'converted') return;
  setState(cur, 'converted', { verify: v });
}

function shortError(e) {
  var s = String(e || '');
  var lines = s.split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
  return lines.slice(-3).join('\n') || t('videoConvert.error.unknown');
}

function cancel(ids) {
  var q = queue().filter(function (x) { return ids.indexOf(x) < 0; });
  saveQueue(q);
  ids.forEach(function (id) {
    var item = loadItem(id);
    if (item && item.state === 'queued') setState(item, 'candidate', {});
  });
  if (running && ids.indexOf(running.mediaId) >= 0) app.ffmpeg.cancel(running.jobId);
  updateNotify();
}

// ── 置き換える ─────────────────────────────────────────────────────
function replaceErrorKey(msg) {
  var m = /replace:([a-z]+)/.exec(String(msg || ''));
  return m ? 'videoConvert.replaceError.' + m[1] : null;
}

// 置き換え・別名で保存の前の確かめ: 変換済みで、変換したあとに元のファイルが変わっておらず、変換したものが残っているか。
// だめなら { id, ok: false, error } を返す
function checkConverted(id) {
  var item = loadItem(id);
  if (!item || item.state !== 'converted') return { id: id, ok: false, error: t('videoConvert.error.notConverted') };
  var m = app.media.get(id);
  if (!m || fileSig(m) !== item.sig) {
    app.thumb.removeFile(id, OUT_NAME);
    setState(item, 'candidate', { after: null, error: t('videoConvert.error.changed') });
    return { id: id, ok: false, error: item.error };
  }
  if (!app.thumb.fileExists(id, OUT_NAME)) {
    setState(item, 'candidate', { after: null, error: t('videoConvert.error.outMissing') });
    return { id: id, ok: false, error: item.error };
  }
  return null;
}

// 別名で保存（ユーザーから。元のファイルも残したい人向け）: 変換したものを元の隣に name で置く。新しい MP4 は別のメディアとして
// 記録に入り、元のタグ・評価・メモが写る（本体の app.media.saveCopyAs）。元の動画は「保存済み」として一覧に残す（探しても戻らない）
function saveAsOne(id, name) {
  var bad = checkConverted(id);
  if (bad) return bad;
  var item = loadItem(id);
  var dir = app.thumb.getFrameDir(id).path;
  try {
    var r = app.media.saveCopyAs(id, dir + '\\' + OUT_NAME, name);
    setState(item, 'savedAs', { error: null, savedAs: { filename: r.filename, mediaId: r.mediaId, at: new Date().toISOString() } });
    // 行は隠す（T301）。記録は「探しても候補に戻さない」目印として残す。変換したもの（キャッシュ）は要らない
    app.thumb.removeFile(id, OUT_NAME);
    saveList(listIds().filter(function (x) { return x !== id; }));
    notifyPage('removed', { id: id });
    return { id: id, ok: true, filename: r.filename };
  } catch (e) {
    var msg = String(e && e.message || e);
    var key = replaceErrorKey(msg);
    // 同じ名前があるときは、別名で保存の言い方にする（置き換えの文言は「置き換えませんでした」なので）
    if (key === 'videoConvert.replaceError.exists') key = 'videoConvert.saveAsError.exists';
    var text = key ? t(key) : msg;
    setState(item, 'converted', { error: text });
    return { id: id, ok: false, error: text };
  }
}

function replaceOne(id) {
  var item = loadItem(id);
  if (!item || item.state !== 'converted') return { id: id, ok: false, error: t('videoConvert.error.notConverted') };
  var m = app.media.get(id);
  // 変換したあとに元のファイルが変わっていたら置き換えない（変換したものは古い中身から作ってある）
  if (!m || fileSig(m) !== item.sig) {
    app.thumb.removeFile(id, OUT_NAME);
    setState(item, 'candidate', { after: null, error: t('videoConvert.error.changed') });
    return { id: id, ok: false, error: item.error };
  }
  if (!app.thumb.fileExists(id, OUT_NAME)) {
    setState(item, 'candidate', { after: null, error: t('videoConvert.error.outMissing') });
    return { id: id, ok: false, error: item.error };
  }
  var dir = app.thumb.getFrameDir(id).path;
  try {
    var r = app.media.replaceFile(id, dir + '\\' + OUT_NAME);
    // 済んだらすぐ一覧と記録から消す（T301。ユーザーから。以前は「置き換え済み」で残り、「外す」を押す手間があった）。
    // 置き換えた MP4 は再生できるので、探しても候補に出ない。元はゴミ箱にある
    forget(id);
    notifyPage('removed', { id: id });
    return { id: id, ok: true, filename: r.filename };
  } catch (e) {
    var msg = String(e && e.message || e);
    var key = replaceErrorKey(msg);
    var text = key ? t(key) : msg;
    // 置き換えられなくても、変換したものは残す（同じ名前のファイルを片付ければ、変換し直さずに置き換えられる）
    setState(item, 'converted', { error: text });
    return { id: id, ok: false, error: text };
  }
}

// ── 画面（pages/main.js）から呼ぶ口 ──────────────────────────────────
function status() {
  return {
    encoders: detectEncoders(false),
    encoder: setting('encoder', 'auto'),
    quality: setting('quality', 'best'),
    custom: (function () { var c = {}; Object.keys(CUSTOM_DEFAULTS).forEach(function (k) { c[k] = setting(k, CUSTOM_DEFAULTS[k]); }); return c; })(),
    customRanges: CUSTOM_RANGES,
    presets: PRESET_VALUES,
    autoConvert: setting('auto_convert', false) === true,
    // 自動のとき実際に使うもの（画面に出す）
    using: chooseEncoder(),
    running: running ? running.mediaId : null,
    waiting: queue().length,
    excludedCount: Object.keys(excluded()).length,
  };
}

app.ext.provide('videoConvert.status', status);

// 変換したものを確かめ直す（T300。画面の「確かめ直す」と回帰）。変換済みのものだけ
app.ext.provide('videoConvert.verify', function (params) {
  var ids = (params && params.mediaIds) || [];
  var started = 0;
  ids.forEach(function (id) {
    var item = loadItem(id);
    if (!item || item.state !== 'converted' || !app.thumb.fileExists(id, OUT_NAME)) return;
    verify(item);
    started++;
  });
  return { started: started };
});

// 画面から設定を変える（設定 → Extension の画面と同じ値を保存する）。決めた選択肢以外は断る
var SETTING_CHOICES = {
  quality: ['best', 'high', 'standard', 'custom'],
  encoder: ['auto'].concat(ENCODERS),
};
app.ext.provide('videoConvert.saveSettings', function (params) {
  var p = params || {};
  Object.keys(SETTING_CHOICES).forEach(function (key) {
    if (p[key] === undefined) return;
    if (SETTING_CHOICES[key].indexOf(p[key]) < 0) throw new Error('invalid ' + key + ': ' + p[key]);
    app.settings.set(key, p[key]);
  });
  if (p.autoConvert !== undefined) app.settings.set('auto_convert', p.autoConvert === true);
  // カスタムの値: 選択肢は決めたものだけ、数値は範囲の中の整数だけ受け付ける
  Object.keys(CUSTOM_CHOICES).forEach(function (key) {
    if (p[key] === undefined) return;
    var v = key === 'custom_max_height' ? Number(p[key]) : p[key];
    if (CUSTOM_CHOICES[key].indexOf(v) < 0) throw new Error('invalid ' + key + ': ' + p[key]);
    app.settings.set(key, v);
  });
  Object.keys(CUSTOM_RANGES).forEach(function (key) {
    if (p[key] === undefined) return;
    var n = Number(p[key]);
    var r = CUSTOM_RANGES[key];
    if (!isFinite(n) || Math.round(n) !== n || n < r[0] || n > r[1]) throw new Error(t('videoConvert.custom.outOfRange', { min: r[0], max: r[1] }));
    app.settings.set(key, n);
  });
  return status();
});

app.ext.provide('videoConvert.redetectEncoders', function () {
  return detectEncoders(true);
});

// 動画を 500 件ずつ見て、確実に再生できるもの以外の ID を返す（取り込みのときの情報で分かるものは調べない）
app.ext.provide('videoConvert.scan', function (params) {
  var offset = Number(params && params.offset) || 0;
  var r = app.media.query({ query: 'type:video -type:virtual', limit: 500, offset: offset, sort: 'filename', order: 'asc' });
  var items = (r && r.items) || [];
  var ids = [];
  var ex = excluded();
  items.forEach(function (m) {
    if (Object.prototype.hasOwnProperty.call(ex, m.media_id)) return;
    var info = null;
    try { info = app.media.playbackInfo(m.media_id); } catch (e) { info = null; }
    if (playableFromDb(m.filename, info) !== true) ids.push(m.media_id);
  });
  return { total: (r && r.total) || 0, next: offset + items.length, ids: ids };
});

// 調べて一覧に入れる（小分けで呼ばれる）。再生できると分かったものは一覧から外す
app.ext.provide('videoConvert.inspect', function (params) {
  var ids = (params && params.mediaIds) || [];
  var rows = [];
  var gone = [];
  var ex = excluded();
  ids.forEach(function (id) {
    if (Object.prototype.hasOwnProperty.call(ex, id)) return;
    try {
      var item = inspect(id, !!(params && params.force));
      if (item && !hiddenItem(item)) rows.push(item);
      else gone.push(id);
    } catch (e) {
      var m = app.media.get(id);
      if (m) {
        var failed = loadItem(id) || { id: id, filename: m.filename, path: '', size: m.file_size || 0, sig: fileSig(m), before: null, plan: null, after: null, outSize: 0 };
        failed.state = 'failed';
        failed.error = t('videoConvert.error.probe') + ' ' + shortError(e && e.message || e);
        saveItem(failed);
        rows.push(failed);
      }
    }
  });
  addToList(rows.map(function (r) { return r.id; }));
  if (gone.length > 0) saveList(listIds().filter(function (x) { return gone.indexOf(x) < 0; }));
  return { rows: rows, gone: gone };
});

// 保存してある一覧（画面を開いたとき）。消されたメディアは外す
app.ext.provide('videoConvert.list', function () {
  var cfg = encodeConfig();
  var rows = [];
  var keep = [];
  listIds().forEach(function (id) {
    var item = loadItem(id);
    if (!item) return;
    if (!app.media.get(id)) { app.storage.remove(itemKey(id)); return; }
    // 以前の版（T301 より前）が残した「置き換え済み」は、もう要らないので消す
    if (item.state === 'replaced') { app.storage.remove(itemKey(id)); return; }
    if (hiddenItem(item)) return;
    if (item.before && (item.state === 'candidate' || item.state === 'queued' || item.state === 'failed')) item.plan = plan(item.before, cfg);
    keep.push(id);
    rows.push(item);
  });
  saveList(keep);
  return { rows: rows, scannedAt: load('scannedAt', null) };
});

app.ext.provide('videoConvert.markScanned', function () {
  save('scannedAt', new Date().toISOString());
  return true;
});

app.ext.provide('videoConvert.enqueue', function (params) {
  return { added: enqueue((params && params.mediaIds) || []) };
});

app.ext.provide('videoConvert.cancel', function (params) {
  cancel((params && params.mediaIds) || []);
  return true;
});

// 変換したものを捨てる（置き換えずにやめる）
app.ext.provide('videoConvert.discard', function (params) {
  ((params && params.mediaIds) || []).forEach(function (id) {
    app.thumb.removeFile(id, OUT_NAME);
    var item = loadItem(id);
    if (item && item.state === 'converted') setState(item, 'candidate', { after: null, error: null, outSize: 0 });
  });
  return true;
});

app.ext.provide('videoConvert.replace', function (params) {
  var results = ((params && params.mediaIds) || []).map(replaceOne);
  var ok = results.filter(function (r) { return r.ok; }).length;
  var failed = results.length - ok;
  // 行は済んだものから消えるので、何件済んで何件断られたかを知らせる（T301。断られた行は理由を付けて残る）
  if (ok > 0 || failed > 0) {
    app.notify.post({
      type: failed > 0 ? 'warning' : 'success',
      title: t('videoConvert.notify.replacedTitle'),
      body: failed > 0 ? t('videoConvert.notify.replacedBodyPartly', { count: ok, failed: failed }) : t('videoConvert.notify.replacedBody', { count: ok }),
    });
  }
  return { results: results };
});

// 詳細に出すアイテムの情報（ユーザーから。以前の右パネルに出ていたもの: 名前・場所・大きさ・長さ・解像度・★・タグ・日時）
app.ext.provide('videoConvert.mediaInfo', function (params) {
  var id = params && params.mediaId;
  var r = app.media.query({ mediaIds: [id], limit: 1, includeAbsent: true });
  var m = r && r.items && r.items[0];
  if (!m) return null;
  var path = '';
  try { path = app.media.getFilePath(id).path; } catch (e) { path = ''; }
  var tags = [];
  try { tags = (app.tags.listForMedia(id) || []).map(function (x) { return x.path || x.name; }); } catch (e) { tags = []; }
  return {
    filename: m.filename,
    path: path,
    size: m.file_size || 0,
    durationMs: m.duration_ms || 0,
    width: m.width || 0,
    height: m.height || 0,
    rating: m.rating || 0,
    tags: tags,
    mtime: m.mtime || null,
    importedAt: m.imported_at || null,
  };
});

// 除外する: 一覧から外し（変換の待ち・変換したものも捨てる）、除外のリストに入れる
app.ext.provide('videoConvert.exclude', function (params) {
  var ids = (params && params.mediaIds) || [];
  cancel(ids);
  var ex = excluded();
  var now = new Date().toISOString();
  ids.forEach(function (id) {
    var item = loadItem(id);
    var m = app.media.get(id);
    if (!m) return;
    ex[id] = {
      id: id,
      filename: m.filename,
      path: (item && item.path) || '',
      size: m.file_size || 0,
      format: item && item.before ? item.before.containerLabel : '',
      excludedAt: now,
    };
    app.thumb.removeFile(id, OUT_NAME);
    app.storage.remove(itemKey(id));
  });
  saveExcluded(ex);
  saveList(listIds().filter(function (x) { return ids.indexOf(x) < 0; }));
  return { count: Object.keys(ex).length };
});

// 除外したものの一覧（新しく除外した順）。消されたメディアは外す
app.ext.provide('videoConvert.excludedList', function () {
  var ex = excluded();
  var changed = false;
  Object.keys(ex).forEach(function (id) {
    if (!app.media.get(id)) { delete ex[id]; changed = true; }
  });
  if (changed) saveExcluded(ex);
  return Object.keys(ex).map(function (id) { return ex[id]; }).sort(function (a, b) {
    return a.excludedAt < b.excludedAt ? 1 : a.excludedAt > b.excludedAt ? -1 : 0;
  });
});

// 除外を取り消す: 調べ直して、再生できなければ候補の一覧に戻す
app.ext.provide('videoConvert.unexclude', function (params) {
  var ids = (params && params.mediaIds) || [];
  var ex = excluded();
  ids.forEach(function (id) { delete ex[id]; });
  saveExcluded(ex);
  var rows = [];
  ids.forEach(function (id) {
    try {
      var item = inspect(id, true);
      if (item) rows.push(item);
    } catch (e) { /* 読めなければ、次に探したときに出る */ }
  });
  addToList(rows.map(function (r) { return r.id; }));
  return { rows: rows, count: Object.keys(ex).length };
});

// 別名で保存: names は { <mediaId>: 名前 }（無ければ「元の名前.mp4」）
app.ext.provide('videoConvert.saveAs', function (params) {
  var ids = (params && params.mediaIds) || [];
  var names = (params && params.names) || {};
  var results = ids.map(function (id) {
    var item = loadItem(id);
    var stem = item ? String(item.filename).replace(/\.[^.]*$/, '') : id;
    return saveAsOne(id, names[id] || stem + '.mp4');
  });
  var ok = results.filter(function (r) { return r.ok; }).length;
  var failed = results.length - ok;
  if (ok > 0 || failed > 0) {
    app.notify.post({
      type: failed > 0 ? 'warning' : 'success',
      title: t('videoConvert.notify.savedAsTitle'),
      body: failed > 0 ? t('videoConvert.notify.savedAsBodyPartly', { count: ok, failed: failed }) : t('videoConvert.notify.savedAsBody', { count: ok }),
    });
  }
  return { results: results };
});

// 置き換えたものを一覧から外す（置き換えたものは再生できるので、探しても出ない。除外のリストには入れない）
app.ext.provide('videoConvert.remove', function (params) {
  var ids = (params && params.mediaIds) || [];
  cancel(ids);
  ids.forEach(function (id) {
    app.thumb.removeFile(id, OUT_NAME);
    app.storage.remove(itemKey(id));
  });
  saveList(listIds().filter(function (x) { return ids.indexOf(x) < 0; }));
  return true;
});

// ── 右クリック・取り込み・起動 ───────────────────────────────────────
app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: 'video-convert',
    icon: '<rect x="3" y="5" width="12" height="14" rx="2" stroke="currentColor" stroke-width="1.5" fill="none"/>' +
      '<path d="M15 10l5-3v10l-5-3" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/>' +
      '<path d="M7 12h5M10 9.5L12.5 12 10 14.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    tooltip: t('videoConvert.nav.tooltip'),
    page: PAGE_ID,
  });
  app.ui.addContextMenuItem({
    label: t('videoConvert.menu.convert'),
    actionHook: 'video-convert:enqueue',
    batchActionHook: 'video-convert:enqueue-batch',
    mediaType: 'video',
    sortOrder: 60,
  });
  // 前の起動で変換の途中だったもの: ffmpeg はアプリを閉じたときに止めているので、書きかけを捨てて待ちの列に戻す
  listIds().forEach(function (id) {
    var item = loadItem(id);
    if (item && item.state === 'converting') {
      app.thumb.removeFile(id, OUT_NAME);
      var q = queue();
      if (q.indexOf(id) < 0) { q.unshift(id); saveQueue(q); }
      item.state = 'queued';
      item.progress = null;
      saveItem(item);
    }
  });
  pump();
});

function menuEnqueue(ids) {
  var ex = excluded();
  var changed = false;
  ids.forEach(function (id) { if (ex[id]) { delete ex[id]; changed = true; } });
  if (changed) saveExcluded(ex);
  var added = enqueue(ids);
  app.notify.post({ type: 'info', title: t('videoConvert.notify.title'), body: t('videoConvert.notify.queued', { count: added }) });
  return { ok: true };
}
app.hooks.register('video-convert:enqueue', function (p) { return menuEnqueue([p.mediaId]); });
app.hooks.register('video-convert:enqueue-batch', function (p) { return menuEnqueue(p.mediaIds || []); });

// 取り込みのときの自動の変換（設定。既定はオフ）。ここでは列に積むだけ（調べるのは順番が来てから）
app.hooks.register('media-indexed', function (p) {
  if (!p || p.mediaType !== 'video' || setting('auto_convert', false) !== true) return;
  var m = app.media.get(p.mediaId);
  if (!m || AUTO_EXTS.indexOf(extOf(m.filename)) < 0) return;
  if (isExcluded(p.mediaId)) return;
  var item = loadItem(p.mediaId);
  // 置き換えたもの（置き換えで media-indexed が来る）・変換し終えたものは積まない
  if (item && (item.state === 'replaced' || item.state === 'savedAs' || (item.state === 'converted' && item.sig === fileSig(m)))) return;
  enqueue([p.mediaId]);
});

app.settings.onChange(function () {
  notifyPage('settings', { encoder: setting('encoder', 'auto'), quality: setting('quality', 'best') });
});
