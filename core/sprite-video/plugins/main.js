// ────────────────────────────────────────────────────────────
// sprite-video: シークバープレビュー用スプライトシート生成
//   - サムネイル: 160×90 px / 10列グリッド
//   - GPU デコード有効（失敗時 CPU フォールバック）
//   - 出力: {frame_dir}/sprite.webp + {frame_dir}/sprite.vtt
// ────────────────────────────────────────────────────────────

var THUMB_W = 160;
var THUMB_H = 90;
var COLS    = 10;

// 翻訳は locales/ja.json・locales/en.json（manifest の locales）。設定の項目名もここから引くので、1 か所にまとめる（T186）

// ── プレビューオーバーレイ（生成済みバッジ） ─────────────────────
var currentMediaId = null;
var currentSource = 'panel'; // 'panel'（右パネル） | 'viewer'（ビューアー）

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Extension アイコン（manifest.json の icon と同じ図案。currentColor で塗り分けを継承）
var BADGE_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" xmlns="http://www.w3.org/2000/svg">' +
  '<rect x="2" y="3" width="20" height="14" rx="2" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M9 9.5l5-3v6l-5-3z" fill="currentColor"/>' +
'</svg>';

// 現在フォーカス中のメディアがスプライト生成済みならバッジを表示する
function renderBadge(mediaId) {
  if (!mediaId) { app.ui.clearPreviewOverlay(); return; }
  // show_in_viewer 未設定（null）はデフォルト false として扱う。true 明示時のみ表示。
  if (currentSource === 'viewer' && app.settings.get('show_in_viewer') !== true) {
    app.ui.clearPreviewOverlay();
    return;
  }
  if (app.settings.get('show_badge') === false) { app.ui.clearPreviewOverlay(); return; }
  var media = app.media.get(mediaId);
  if (!media || media.media_type !== 'video') { app.ui.clearPreviewOverlay(); return; }

  // 未生成でもバッジは消さず、トーンダウン（薄いグレー）で「未生成」と分かるようにする
  var exists = app.thumb.fileExists(mediaId, 'sprite.webp');
  var position = app.settings.get('position') || 'bottom-right';
  var statusLabel = exists ? app.i18n.t('sprite.statusGenerated') : app.i18n.t('sprite.statusNotGenerated');
  var tooltip = esc(app.i18n.t('sprite.extensionName')) + '：' + esc(statusLabel);
  var bgColor = exists ? 'rgba(46,158,91,0.85)' : 'rgba(255,255,255,0.22)';
  // ネイティブ title 属性はウィンドウ端で自動折り返され縦長になるため使わない。
  // data-tooltip + CSS ::after の自前ツールチップは white-space:nowrap で横長を維持し、
  // 画面外にはみ出すことを許容する。position に応じて向きを決め、なるべく画面内に収める。
  var vAnchor = position.indexOf('top') === 0 ? 'top: 100%; margin-top: 4px;' : 'bottom: 100%; margin-bottom: 4px;';
  var hAnchor = position.indexOf('left') !== -1 ? 'left: 0;' : 'right: 0;';
  var html =
    '<style>' +
      '.sv-badge{display:flex;align-items:center;justify-content:center;' +
      'width:20px;height:20px;border-radius:50%;background:' + bgColor + ';' +
      'color:#fff;position:relative;}' +
      '.sv-badge[data-tooltip]:hover::after{content:attr(data-tooltip);position:absolute;' +
      vAnchor + hAnchor +
      'padding:4px 8px;background:rgba(0,0,0,0.9);color:#fff;font-size:11px;' +
      'white-space:nowrap;border-radius:4px;pointer-events:none;z-index:20;}' +
    '</style>' +
    '<div class="sv-badge" data-tooltip="' + tooltip + '">' + BADGE_ICON + '</div>';
  app.ui.setPreviewOverlay({ position: position, html: html });
}

// ── ユーティリティ ───────────────────────────────────────────

function pad2(n) { return n < 10 ? '0' + n : String(n); }
function pad3(n) { return n < 10 ? '00' + n : n < 100 ? '0' + n : String(n); }
function pad4(n) { return n < 10 ? '000' + n : n < 100 ? '00' + n : n < 1000 ? '0' + n : String(n); }

// 秒を VTT タイムスタンプ形式（HH:MM:SS.mmm）に変換
function toVttTime(sec) {
  var h  = Math.floor(sec / 3600);
  var m  = Math.floor((sec % 3600) / 60);
  var s  = Math.floor(sec % 60);
  var ms = Math.round((sec - Math.floor(sec)) * 1000);
  return pad2(h) + ':' + pad2(m) + ':' + pad2(s) + '.' + pad3(ms);
}

// ffprobe の上限。長さの取得はファイル先頭（mp4 は moov）を読むだけなので通常 1 秒未満。
// 超えたらコアが ffprobe を止めて失敗にする（video-contact-sheet と同じ 30 秒。T142）
var PROBE_TIMEOUT_MS = 30000;

// ffprobe で、コマを取れる長さ（秒）を取得する。
// ファイル全体の長さ（format）ではなく、映像の長さとの短いほうを使う（T312）: 音声が映像より数秒長い動画があり、
// 全体の長さでコマの位置を決めると、最後のコマを映像の終わりより後ろで取ろうとして失敗していた
// （ffmpeg は「Cannot allocate memory」で終わり、そのあとの取り直しで先頭から読み進めて時間切れにもなった）
function probeDuration(filePath) {
  var result = app.ffmpeg.exec(
    ['-v', 'quiet', '-print_format', 'json', '-select_streams', 'v:0',
     '-show_entries', 'format=duration:stream=duration', filePath],
    { binary: 'ffprobe', timeout_ms: PROBE_TIMEOUT_MS }
  );
  if (!result || result.exit_code !== 0) return 0;
  try {
    var info = JSON.parse(result.stdout);
    var whole = parseFloat(info.format && info.format.duration);
    var stream = info.streams && info.streams[0];
    var video = parseFloat(stream && stream.duration);
    if (isNaN(whole) || whole <= 0) return isNaN(video) ? 0 : video;
    // 映像の長さが書かれていない入れ物（mkv など）は全体の長さを使う
    return !isNaN(video) && video > 0 && video < whole ? video : whole;
  } catch (e) { return 0; }
}

// 最後のコマは、映像の終わりにぴったり置くと取れないことがあるので、少し手前にする
var END_MARGIN_SEC = 1;

// 動画の長さに応じたコマの間隔（秒）。いちばん細かい段階（high）の値
function baseInterval(durationSec) {
  if (durationSec < 120)  return 2;   // 2分未満: 2秒間隔
  if (durationSec < 600)  return 5;   // 10分未満: 5秒間隔
  if (durationSec < 3600) return 10;  // 1時間未満: 10秒間隔
  return 30;                           // 1時間以上: 30秒間隔
}

// 設定の細かさ（density）ごとの間隔の倍率。コマを 1 枚ずつ ffmpeg で切り出すので、生成時間はコマ数にほぼ比例する。
// 軽い段階は間隔を広げてコマ数を減らす（T231。high が以前の作りで、いちばん重い）
var DENSITY_FACTOR = { high: 1, medium: 2, low: 4 };

function calcInterval(durationSec) {
  var factor = DENSITY_FACTOR[app.settings.get('density')] || DENSITY_FACTOR.medium;
  var base = baseInterval(durationSec);
  var interval = base * factor;
  // 広げた間隔が短い動画の半分を超えるとコマが 1 枚になり、シークバーのどこに乗せても同じ絵になる。
  // 2 コマは取れる間隔まで戻す（high の間隔より細かくはしない。high は以前と同じ結果にする）
  if (factor > 1 && interval * 2 > durationSec) {
    interval = Math.max(base, Math.floor(durationSec / 2));
  }
  return interval;
}

// WebVTT ファイル内容を生成
// 各エントリで sprite.webp の切り出し領域 (#xywh) を指定する
function buildVtt(mediaId, interval, frameCount) {
  var lines = ['WEBVTT', ''];
  var baseUrl = 'http://thumb.localhost/media/' + mediaId + '/sprite.webp';
  for (var i = 0; i < frameCount; i++) {
    var startSec = i * interval;
    var endSec   = (i + 1) * interval;
    var col = i % COLS;
    var row = Math.floor(i / COLS);
    lines.push(toVttTime(startSec) + ' --> ' + toVttTime(endSec));
    lines.push(baseUrl + '#xywh=' + (col * THUMB_W) + ',' + (row * THUMB_H) + ',' + THUMB_W + ',' + THUMB_H);
    lines.push('');
  }
  return lines.join('\n');
}

// ── スプライト生成 ────────────────────────────────────────────

function generateSprite(mediaId) {
  var fileInfo = app.media.getFilePath(mediaId);
  if (!fileInfo || !fileInfo.path) {
    return { ok: false, code: 'file_not_found', error: app.i18n.t('sprite.errorNoPath') };
  }

  var durationSec = probeDuration(fileInfo.path);
  // code はコアが翻訳して出す理由（api-reference §キューの失敗の理由）。error は原文（技術的な補足）
  if (durationSec <= 0) return { ok: false, code: 'video_probe_failed', error: 'ffprobe: duration not found' };

  var interval   = calcInterval(durationSec);
  var frameCount = Math.ceil(durationSec / interval);
  var rows       = Math.ceil(frameCount / COLS);

  var dirInfo = app.thumb.getFrameDir(mediaId);
  if (!dirInfo || !dirInfo.path) {
    return { ok: false, error: app.i18n.t('sprite.errorNoDir') };
  }

  var spritePath = dirInfo.path + '/sprite.webp';

  // sprite.webp が既存 = 再生成。一時フレームを使い回さず最初からやり直す。
  // 初回生成時のみ一時フレームを再利用（一時停止→再開の継続に使う）。
  var isRegeneration = app.thumb.fileExists(mediaId, 'sprite.webp');
  // 使い回すのは、同じ間隔・同じコマ数で作った一時フレームだけ（T312）。設定の細かさを変えたあとや、長さの決め方が変わったあとに
  // 前の回のコマを使い回すと、違う位置の絵が混ざる（本番で、半日前の回のコマに続けて作ろうとしていた）
  var tmpKey = interval + '|' + frameCount;
  var reuseTmp = !isRegeneration && app.thumb.readFile(mediaId, 'sptmp.key') === tmpKey;
  app.thumb.writeFile(mediaId, 'sptmp.key', tmpKey);

  // 動画尺に応じてタイムアウト（1フレームあたり最大15秒）
  var frameTimeoutMs = 15000;
  var tileTimeoutMs  = 60000;

  // ─ Step 1: フレームを1枚ずつ個別に抽出し、都度進捗を emit ──────────
  // tile フィルター1コマンドでは中間進捗が取れないため、
  // ループで抽出 → app.event.emit() で正確な % を報告する。
  var vfSingle = 'scale=iw*sar:ih,setsar=1,scale=' + THUMB_W + ':' + THUMB_H
    + ':force_original_aspect_ratio=decrease'
    + ',pad=' + THUMB_W + ':' + THUMB_H + ':(ow-iw)/2:(oh-ih)/2';

  var framePaths = [];
  // 目次を使って飛べない動画と分かったら true（T254）
  var outputSeek = false;
  for (var i = 0; i < frameCount; i++) {
    // フレーム抽出の前に一時停止チェック（フレーム単位での中断）
    var paused = app.spriteQueue.isPaused();
    if (paused) {
      console.log('[sprite-video] frame ' + i + ' で一時停止 → paused=true');
      return { ok: false, paused: true };
    }

    // 位置は VTT と同じ i * interval。映像の終わりの近くだけ手前に寄せる（T312）
    var seekSec   = Math.min(i * interval, Math.max(0, durationSec - END_MARGIN_SEC));
    var frameName = 'sptmp_' + pad4(i) + '.webp';
    var framePath = dirInfo.path + '/' + frameName;
    framePaths.push(framePath);

    // 再生成時は既存フレームを使わない。初回生成の一時停止再開時のみ使い回す。
    var existing = reuseTmp && app.thumb.fileExists(mediaId, 'sptmp_' + pad4(i) + '.webp');
    if (existing) {
      app.event.emit('sprite-video:progress', {
        mediaId:     mediaId,
        progressPct: (i + 1) / frameCount,
      });
      continue;
    }

    var fr = null;
    if (!outputSeek) {
      fr = app.ffmpeg.exec(
        ['-v', 'error', '-y', '-ss', String(seekSec), '-i', fileInfo.path,
         '-vf', vfSingle, '-vframes', '1', '-q:v', '80', framePath],
        { useGpu: true, timeout_ms: frameTimeoutMs }
      );
      // 終了コードが 0 のまま空のファイルだけ残すこともある（目次の壊れた flv で実際にあった）
      if (fr && fr.exit_code === 0 && !app.thumb.fileExists(mediaId, frameName)) {
        fr = { exit_code: -1, stderr: 'フレームを書き出しませんでした' };
      }
    }
    // 最後のコマが取れなければ、1 つ前のコマで埋める（T312）。長さの情報が実際の映像より長い動画は、終わりの近くに絵が無い。
    // ここで下の「読み進めて飛ぶ」に回すと、長い動画では先頭から終わりまで読むことになり、時間切れになっていた
    if ((!fr || fr.exit_code !== 0) && !outputSeek && i > 0 && i === frameCount - 1) {
      var prev = app.ffmpeg.exec(
        ['-v', 'error', '-y', '-i', framePaths[i - 1], '-q:v', '80', framePath],
        { timeout_ms: frameTimeoutMs }
      );
      if (prev && prev.exit_code === 0 && app.thumb.fileExists(mediaId, frameName)) {
        console.log('[sprite-video] 最後のコマが取れないので 1 つ前のコマで埋める: ' + fileInfo.path);
        fr = prev;
      }
    }
    if (!fr || fr.exit_code !== 0) {
      // 目次（インデックス）の壊れた動画（flv・wmv で実際にある）は、目次を使って飛ぶ（-ss を -i の前）と取り出せない。
      // 読み進めて飛ぶ（-ss を -i の後）で取り直し、うまくいけば残りのコマもその方法で取る（毎コマ 2 回走らせない）。
      // 先頭の 1 枚で代えることはしない（全部のコマが同じ絵になる）。時間切れは exec が例外を投げるので、ここには来ない（T254）
      var retry = app.ffmpeg.exec(
        ['-v', 'error', '-y', '-i', fileInfo.path, '-ss', String(seekSec),
         '-vf', vfSingle, '-vframes', '1', '-q:v', '80', framePath],
        { useGpu: false, timeout_ms: frameTimeoutMs }
      );
      if (retry && retry.exit_code === 0 && !app.thumb.fileExists(mediaId, frameName)) {
        retry = { exit_code: -1, stderr: 'フレームを書き出しませんでした' };
      }
      if (retry && retry.exit_code === 0) {
        if (!outputSeek) console.log('[sprite-video] 目次を使って飛べないので、読み進めて飛ぶ方法に切り替える: ' + fileInfo.path);
        outputSeek = true;
        fr = retry;
      } else if (!fr) {
        fr = retry;
      }
    }
    if (!fr || fr.exit_code !== 0) {
      // エラーは stderr 末尾に出るため末尾 400 文字を取る
      var errMsg = fr ? fr.stderr.slice(-400).trim() : '不明';
      return { ok: false, code: 'video_decode_failed', error: 'frame ' + i + ': ' + errMsg };
    }

    // 進捗: 0 始まりを避けるため (i+1)/frameCount で報告
    app.event.emit('sprite-video:progress', {
      mediaId:     mediaId,
      progressPct: (i + 1) / frameCount,
    });
  }

  // タイル結合前にも一時停止チェック
  if (app.spriteQueue.isPaused()) {
    return { ok: false, paused: true };
  }

  // ─ Step 2: 個別フレームをタイル結合（高速）────────────────────────
  // -i で先頭ファイルだけ指定し、movie= フィルターで全フレームを読み込む。
  // 入力が多い場合は image2 muxer のシーケンスパターンを使用する。
  var tmpPattern = dirInfo.path + '/sptmp_%04d.webp';
  var tileFilter = 'trim=end_frame=' + frameCount + ',tile=' + COLS + 'x' + rows;
  var tileResult = app.ffmpeg.exec(
    ['-y', '-i', tmpPattern, '-vf', tileFilter, '-vframes', '1', '-q:v', '80', spritePath],
    { timeout_ms: tileTimeoutMs }
  );

  if (!tileResult || tileResult.exit_code !== 0) {
    return { ok: false, code: 'video_decode_failed', error: 'tile: ' + (tileResult ? tileResult.stderr.slice(-400).trim() : 'no result') };
  }

  // VTT ファイルを書き込む
  var vttContent = buildVtt(mediaId, interval, frameCount);
  app.thumb.writeFile(mediaId, 'sprite.vtt', vttContent);

  return { ok: true };
}

// ── フック登録 ────────────────────────────────────────────────

// 詳細パネル選択時にバッジ（生成済み状態）を更新する（動画限定）。
// ステータス表示は setPreviewOverlay のバッジ + ツールチップに一本化済み
// （旧: メタパネルにテキスト行を出す sprite_status セクションは廃止）。
app.hooks.register('media-focused', function(payload) {
  if (!payload || !payload.mediaId) return;
  currentMediaId = payload.mediaId;
  currentSource = payload.source || 'panel';
  renderBadge(payload.mediaId);
});

// 右クリックメニュー登録
app.hooks.register('app-started', function() {
  app.ui.addContextMenuItem({
    label: app.i18n.t('sprite.regenerateLabel'),
    actionHook: 'sprite-video:enqueue',
    batchActionHook: 'sprite-video:enqueue-batch',
    mediaType: 'video',
    group: '再生成',
    sortOrder: 40,
  });
});

// 右クリックから呼ばれるエンキューハンドラ。Rust SpriteQueue に積むだけ
app.hooks.register('sprite-video:enqueue', function(payload) {
  app.spriteQueue.add(payload.mediaId);
  return { ok: true };
});

// 複数選択バッチ用: mediaIds を一括でキューに積む
app.hooks.register('sprite-video:enqueue-batch', function(payload) {
  var ids = payload.mediaIds || [];
  for (var i = 0; i < ids.length; i++) {
    app.spriteQueue.add(ids[i]);
  }
  return { ok: true };
});

// スプライト生成（常にキュー経由: fromQueue=true）
app.hooks.register('sprite-video:generate', function(payload) {
  var result;
  try {
    result = generateSprite(payload.mediaId);
  } catch (e) {
    result = { ok: false, error: String(e) };
  }
  // 生成完了時、フォーカス中のメディアと一致していればバッジを即時反映する
  if (result && result.ok && payload.mediaId === currentMediaId) {
    renderBadge(currentMediaId);
  }
  return result;
});

// 設定変更（表示位置・on/off）を即座に反映する
app.settings.onChange(function () {
  renderBadge(currentMediaId);
});

// ファイル情報再取得時にスプライトを再生成キューに積む
// app.thumb.forceRegenerate で frame_dir ごと削除済みなので sptmp_ も消えている
app.hooks.register('media:reindex', function(payload) {
  if (!app.config.getSpriteAutoGenerate()) return { ok: true };
  app.spriteQueue.add(payload.mediaId);
  return { ok: true };
});

// メディア永久削除時にスプライトも削除（frame_dir ごと削除される）
app.hooks.register('media-deleted', function(payload) {
  if (!payload.permanent) return;
  var ids = payload.mediaIds || [];
  for (var i = 0; i < ids.length; i++) {
    try { app.thumb.deleteFrames(ids[i]); } catch (e) {}
  }
});
