// ── i18n ──────────────────────────────────────────────────────
app.i18n.registerLocale('ja', {
  'contactSheet.regenerateLabel': 'コンタクトシートを再生成',
  'contactSheet.successTitle':    'コンタクトシート生成完了',
  'contactSheet.failureTitle':    'コンタクトシート生成失敗',
  'contactSheet.errorNoPath':     'ファイルパスを取得できませんでした',
  'contactSheet.errorNoFrameDir': 'フレームディレクトリを取得できませんでした',
  'contactSheet.statusGenerated':    '生成済み',
  'contactSheet.statusNotGenerated': '未生成',
  'contactSheet.extensionName':      'コンタクトシート',
});
app.i18n.registerLocale('en', {
  'contactSheet.regenerateLabel': 'Regenerate Contact Sheet',
  'contactSheet.successTitle':    'Contact Sheet Generated',
  'contactSheet.failureTitle':    'Contact Sheet Failed',
  'contactSheet.errorNoPath':     'Could not get file path',
  'contactSheet.errorNoFrameDir': 'Could not get frame directory',
  'contactSheet.statusGenerated':    'Generated',
  'contactSheet.statusNotGenerated': 'Not generated',
  'contactSheet.extensionName':      'Contact Sheet',
});

// ffprobe / フレーム抽出 1 回あたりの上限。1 枚はキーフレームへのシーク + デコードだけなので通常 1 秒未満。
// 超えたらコアが ffmpeg を止めて失敗にする（固まった ffmpeg でキューが止まらないため。T142）
var FFMPEG_TIMEOUT_MS = 30000;

// ── プレビューオーバーレイ（生成済みバッジ） ─────────────────────
var currentSource = 'panel'; // 'panel'（右パネル） | 'viewer'（ビューアー）

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Extension アイコン（manifest.json の icon と同じ図案。currentColor で塗り分けを継承）
var BADGE_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" xmlns="http://www.w3.org/2000/svg">' +
  '<rect x="2" y="2" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="2"/>' +
  '<rect x="13" y="2" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="2"/>' +
  '<rect x="2" y="13" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="2"/>' +
  '<rect x="13" y="13" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="2"/>' +
'</svg>';

// 現在フォーカス中のメディアがコンタクトシート生成済みならバッジを表示する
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
  var exists = app.thumb.fileExists(mediaId, '001.webp');
  var position = app.settings.get('position') || 'bottom-right';
  var statusLabel = exists ? app.i18n.t('contactSheet.statusGenerated') : app.i18n.t('contactSheet.statusNotGenerated');
  var tooltip = esc(app.i18n.t('contactSheet.extensionName')) + '：' + esc(statusLabel);
  var bgColor = exists ? 'rgba(74,158,255,0.85)' : 'rgba(255,255,255,0.22)';
  // ネイティブ title 属性はウィンドウ端で自動折り返され縦長になるため使わない。
  // data-tooltip + CSS ::after の自前ツールチップは white-space:nowrap で横長を維持し、
  // 画面外にはみ出すことを許容する。position に応じて向きを決め、なるべく画面内に収める。
  var vAnchor = position.indexOf('top') === 0 ? 'top: 100%; margin-top: 4px;' : 'bottom: 100%; margin-bottom: 4px;';
  var hAnchor = position.indexOf('left') !== -1 ? 'left: 0;' : 'right: 0;';
  var html =
    '<style>' +
      '.cs-badge{display:flex;align-items:center;justify-content:center;' +
      'width:20px;height:20px;border-radius:50%;background:' + bgColor + ';' +
      'color:#fff;position:relative;}' +
      '.cs-badge[data-tooltip]:hover::after{content:attr(data-tooltip);position:absolute;' +
      vAnchor + hAnchor +
      'padding:4px 8px;background:rgba(0,0,0,0.9);color:#fff;font-size:11px;' +
      'white-space:nowrap;border-radius:4px;pointer-events:none;z-index:20;}' +
    '</style>' +
    '<div class="cs-badge" data-tooltip="' + tooltip + '">' + BADGE_ICON + '</div>';
  app.ui.setPreviewOverlay({ position: position, html: html });
}

// ffprobe で動画の長さ（秒）を取得する
function probeDurationSec(filePath) {
  var result = app.ffmpeg.exec(
    ['-v', 'quiet', '-print_format', 'json', '-show_entries', 'format=duration', filePath],
    { binary: 'ffprobe', timeout_ms: FFMPEG_TIMEOUT_MS }
  );
  if (!result || result.exit_code !== 0) return 0;
  try {
    var info = JSON.parse(result.stdout);
    var d = parseFloat(info.format && info.format.duration);
    return isNaN(d) ? 0 : d;
  } catch (e) { return 0; }
}

// 動画の長さからフレーム枚数を決定する（秒単位）
// < 60s → 3枚 / < 180s → 6枚 / それ以上 → 9枚
function frameCountForDuration(durationSec) {
  if (durationSec < 60) return 3;
  if (durationSec < 180) return 6;
  return 9;
}

// フレーム index から動画内タイムスタンプ（秒）を計算する
// サムネと同じ 5% スタート、90% エンドの均等分布
function frameTimeSec(index, count, durationSec) {
  var ratio = count === 1 ? 0.5 : 0.05 + 0.85 * (index / (count - 1));
  return durationSec * ratio;
}

// 秒数を "H:MM:SS" または "M:SS" 形式に変換する
function fmtTime(sec) {
  var s = Math.floor(sec);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var ss = s % 60;
  if (h > 0) {
    return h + ':' + (m < 10 ? '0' : '') + m + ':' + (ss < 10 ? '0' : '') + ss;
  }
  return m + ':' + (ss < 10 ? '0' : '') + ss;
}


// ffmpeg でフレームを抽出してフレームキャッシュに保存する
// { useGpu: true } でコアが GPU デコードを自動注入し、失敗時は CPU にフォールバックする
// 一時停止チェック + フレームごとに進捗を emit する
// 戻り値: { success: number, paused: boolean }
function extractFrames(mediaId, filePath, frameDir, count, durationSec) {
  var maxWidth = 480;
  var success = 0;
  // 1 枚も作れなかったときに理由として返す（最後に失敗したフレームの stderr）
  var lastError = '';
  for (var i = 0; i < count; i++) {
    if (app.contactSheetQueue.isPaused()) {
      return { success: success, paused: true };
    }
    var seek = frameTimeSec(i, count, durationSec).toFixed(3);
    var outName = ('00' + (i + 1)).slice(-3) + '.webp';
    var outPath = frameDir + '/' + outName;
    // SAR(非正方形ピクセル)を先に解消してから width に合わせてスケール
    // 例: 1920x1080 SAR=81:256 → display 607x1080(縦長) → 480x854 で保存
    var vf = 'scale=iw*sar:ih,setsar=1,scale=' + maxWidth + ':-2';
    var result = app.ffmpeg.exec(
      ['-y', '-ss', seek, '-i', filePath,
       '-vframes', '1', '-vf', vf, '-q:v', '80', outPath],
      { useGpu: true, timeout_ms: FFMPEG_TIMEOUT_MS }
    );
    if (result && result.exit_code === 0) success++;
    else lastError = result ? String(result.stderr || '').slice(-400).trim() : 'no result';
    app.event.emit('video-contact-sheet:progress', {
      mediaId: mediaId,
      progressPct: (i + 1) / count,
    });
  }
  return { success: success, paused: false, lastError: lastError };
}

// フレームリストを組み立てる（MetadataPanel・skin-cinema への即時送信に使う）
function buildFrames(mediaId, count, durationSec) {
  var frames = [];
  for (var i = 0; i < count; i++) {
    frames.push({
      url: 'http://thumb.localhost/media/' + mediaId + '/frame/' + (i + 1),
      timestamp: fmtTime(frameTimeSec(i, count, durationSec)),
    });
  }
  return frames;
}

// コンタクトシートを UI に送信する（ext_panels は使わず ContactSheet.vue で表示）
function savePanel(mediaId, count, durationSec) {
  app.ui.setContactSheet({ mediaId: mediaId, frames: buildFrames(mediaId, count, durationSec) });
}

// ── 選択変化 → コンタクトシート送信 ──────────────────────────

var _lastContactMediaId = null;
// 同じ mediaId への重複 ffprobe を防ぐキャッシュ
var _durationCache = {};

// mediaId のコンタクトシートを読み込んで setContactSheet する共通処理
function sendContactSheet(mediaId) {
  // 001.webp がなければフレーム未生成
  if (!app.thumb.fileExists(mediaId, '001.webp')) {
    app.ui.setContactSheet({ mediaId: mediaId, frames: [] });
    return;
  }

  var durationSec = _durationCache[mediaId];
  if (durationSec === undefined) {
    // 生成時に書き出した cs_duration.txt があれば ffprobe 不要（高速）
    var stored = app.thumb.readFile(mediaId, 'cs_duration.txt');
    if (stored !== null && stored !== '') {
      durationSec = parseFloat(stored) || 0;
    } else {
      // 旧フレームや cs_duration.txt がない場合のフォールバック
      var fileInfo = app.media.getFilePath(mediaId);
      durationSec = (fileInfo && fileInfo.path) ? probeDurationSec(fileInfo.path) : 0;
    }
    _durationCache[mediaId] = durationSec;
  }

  var count = frameCountForDuration(durationSec);
  app.ui.setContactSheet({ mediaId: mediaId, frames: buildFrames(mediaId, count, durationSec) });
}

// 単一選択のみコンタクトシートを表示。複数・0件はクリア
// バッジのクリアは行わない: selection-changed と media-focused（ビューアー側）は非同期に
// 独立発火し実行順序の保証がないため、ここで clearPreviewOverlay すると
// ダブルクリックでビューアーを開く際（選択1→0件を経由する）にビューアー側のバッジまで
// 巻き添えでクリアされてしまう競合が起きる。バッジ表示は media-focused に一元化する。
app.hooks.register('selection-changed', function(payload) {
  var ids = payload.mediaIds || [];
  if (ids.length !== 1) {
    if (_lastContactMediaId !== null) {
      _lastContactMediaId = null;
      app.ui.setContactSheet({ mediaId: null, frames: [] });
    }
    return;
  }
  var mediaId = ids[0];
  if (mediaId === _lastContactMediaId) return;
  _lastContactMediaId = mediaId;
  sendContactSheet(mediaId);
  renderBadge(mediaId);
});

// MetadataPanel が再オープンしたときや、パネル開放中に別アイテムを選んだときに補完する
app.hooks.register('media-focused', function(payload) {
  var mediaId = payload.mediaId;
  if (!mediaId) return;
  currentSource = payload.source || 'panel';
  _lastContactMediaId = mediaId;
  sendContactSheet(mediaId);
  renderBadge(mediaId);
});

// サムネイル生成後、動画の場合はコンタクトシートキューに積む
app.hooks.register('thumb-generated', function(payload) {
  if (payload.mediaType !== 'video') return;
  if (!app.config.getContactSheetAutoGenerate()) return;
  // CS が既に存在する場合はスキップ（サムネ再作成で上書きされないよう保護）
  if (app.thumb.fileExists(payload.mediaId, '001.webp')) return;
  app.contactSheetQueue.add(payload.mediaId);
});

// 右クリックメニュー: 動画に「コンタクトシートを再生成」を追加
// app-started でロケールが確定してから登録する
app.hooks.register('app-started', function () {
  app.ui.addContextMenuItem({
    label: app.i18n.t('contactSheet.regenerateLabel'),
    actionHook: 'contact-sheet:enqueue',
    batchActionHook: 'video-contact-sheet:enqueue-batch',
    mediaType: 'video',
    group: '再生成',
    sortOrder: 30,
  });
});

// 右クリックから呼ばれるエンキューハンドラ。ContactSheetQueue に積むだけ
app.hooks.register('contact-sheet:enqueue', function(payload) {
  app.contactSheetQueue.add(payload.mediaId);
  return { ok: true };
});

// 複数選択バッチ用: mediaIds を一括でキューに積む
app.hooks.register('video-contact-sheet:enqueue-batch', function(payload) {
  var ids = payload.mediaIds || [];
  for (var i = 0; i < ids.length; i++) {
    app.contactSheetQueue.add(ids[i]);
  }
  return { ok: true };
});

// コンタクトシート生成（常にキュー経由で呼ばれる）
// 一時停止チェック + 進捗 emit + 再開時のフレームスキップに対応
app.hooks.register('contact-sheet:generate', function(payload) {
  try {
    var mediaId = payload.mediaId;
    var fileInfo = app.media.getFilePath(mediaId);
    if (!fileInfo || !fileInfo.path) return { ok: false, code: 'file_not_found', error: app.i18n.t('contactSheet.errorNoPath') };

    var durationSec = probeDurationSec(fileInfo.path);
    var count = frameCountForDuration(durationSec);

    var frameDirInfo = app.thumb.getFrameDir(mediaId);
    if (!frameDirInfo || !frameDirInfo.path) return { ok: false, error: app.i18n.t('contactSheet.errorNoFrameDir') };

    var result = extractFrames(mediaId, fileInfo.path, frameDirInfo.path, count, durationSec);
    if (result.paused) return { ok: false, paused: true };
    // 1 枚も作れなかったら失敗にする。以前は成功扱いで終わり、失敗が記録されないまま起動のたびに積み直されていた（T149）
    if (result.success === 0) {
      return { ok: false, code: 'video_decode_failed', error: 'no frame extracted: ' + result.lastError };
    }

    // 次回表示時に ffprobe なしで即座に読めるよう duration を保存する
    app.thumb.writeFile(mediaId, 'cs_duration.txt', String(durationSec));
    _durationCache[mediaId] = durationSec;
    savePanel(mediaId, count, durationSec);
    // 生成完了時、フォーカス中のメディアと一致していればバッジを即時反映する
    if (mediaId === _lastContactMediaId) {
      renderBadge(mediaId);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// 設定変更（表示位置・on/off）を即座に反映する
app.settings.onChange(function () {
  renderBadge(_lastContactMediaId);
});


// メディア削除時にフレームキャッシュとパネルを削除する
// ゴミ箱移動（permanent: false）の場合はキャッシュを保持する
app.hooks.register('media-deleted', function(payload) {
  if (!payload.permanent) return;
  var ids = payload.mediaIds || [];
  for (var i = 0; i < ids.length; i++) {
    try {
      app.thumb.deleteFrames(ids[i]);
    } catch (e) {
      // キャッシュが存在しない場合は無視
    }
  }
});
