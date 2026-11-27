// ── i18n ──────────────────────────────────────────────────────
// 翻訳は locales/ja.json・locales/en.json（manifest の locales）。設定の項目名もここから引くので、1 か所にまとめる（T186）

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

// ── 選んだ位置（T271） ──────────────────────────────────────────
// ふだんは長さから決めた等間隔の位置で作る。利用者がビューアーの「選ぶモード」で位置を選び直したら、
// その位置（秒の一覧）をメディアごとのメタデータに覚え、次からはその位置で作る（「コンタクトシートを再生成」でも保つ）。
// 置き場はキャッシュ（フレームの置き場）ではなくメタデータ: キャッシュを消しても、選んだ位置は残る。
// キーは _ で始める（本体は _ で始まるキーを内部用として右パネル・Skin の api.media.getExtInfo に出さない）。
// 0.7.0 までは _ の付かない frame_times で、右パネルに JSON がそのまま出ていた（T305）。起動時に付け替える
var TIMES_KEY = '_frame_times';
var LEGACY_TIMES_KEY = 'frame_times';
var MIN_FRAMES = 1;
var MAX_FRAMES = 12;

// 位置の一覧を、0 以上の数だけ・昇順・MAX_FRAMES 個までにする。使えるものが無ければ null
function cleanTimes(list) {
  if (!Array.isArray(list)) return null;
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var t = Number(list[i]);
    if (isFinite(t) && t >= 0) out.push(Math.round(t * 1000) / 1000);
  }
  out.sort(function (a, b) { return a - b; });
  if (out.length < MIN_FRAMES) return null;
  return out.slice(0, MAX_FRAMES);
}

// 利用者が選んだ位置。選んでいなければ null
function customTimes(mediaId) {
  var raw = app.metadata.get(mediaId, TIMES_KEY);
  if (raw === null || raw === undefined || raw === '') return null;
  try { return cleanTimes(JSON.parse(raw)); } catch (e) { return null; }
}

// 等間隔の位置（長さから決める）
function evenTimes(durationSec) {
  var count = frameCountForDuration(durationSec);
  var out = [];
  for (var i = 0; i < count; i++) out.push(Math.round(frameTimeSec(i, count, durationSec) * 1000) / 1000);
  return out;
}

// このメディアのコマの位置（選んだ位置があればそれ、無ければ等間隔）
function timesFor(mediaId, durationSec) {
  return customTimes(mediaId) || evenTimes(durationSec);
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


// 1 枚取り出す。目次（インデックス）の壊れた動画（flv・wmv で実際にある）は、目次を使って飛ぶ（-ss を -i の前）と
// 1 枚も取り出せない（終了コードが 0 のまま空のファイルだけ残すこともある）ので、失敗したときだけ、読み進めて飛ぶ（-ss を -i の後）→ 先頭の 1 枚、の順に取り直す。
// 時間切れは app.ffmpeg.exec が例外を投げるので、ここでは取り直さずにそのまま上へ返る（T254。本体のサムネイルと同じ）
function extractOneFrame(mediaId, filePath, seek, vf, outName, outPath) {
  var tail = ['-vframes', '1', '-vf', vf, '-q:v', '80', outPath];
  var tries = [
    ['-y', '-ss', seek, '-i', filePath].concat(tail),
    ['-y', '-i', filePath, '-ss', seek].concat(tail),
    ['-y', '-i', filePath].concat(tail),
  ];
  var first = null;
  for (var t = 0; t < tries.length; t++) {
    var r = app.ffmpeg.exec(tries[t], { useGpu: t === 0, timeout_ms: FFMPEG_TIMEOUT_MS });
    if (r && r.exit_code === 0 && app.thumb.fileExists(mediaId, outName)) return r;
    if (r && r.exit_code === 0) r = { exit_code: -1, stderr: 'フレームを書き出しませんでした' };
    if (!first) first = r;
  }
  return first; // どれも駄目なら、最初の理由（いちばん手がかりが多い）を返す
}

// ffmpeg でフレームを抽出してフレームキャッシュに保存する
// { useGpu: true } でコアが GPU デコードを自動注入し、失敗時は CPU にフォールバックする
// 一時停止チェック + フレームごとに進捗を emit する
// 戻り値: { success: number, paused: boolean }
function extractFrames(mediaId, filePath, frameDir, times) {
  var count = times.length;
  var maxWidth = 480;
  var success = 0;
  // 1 枚も作れなかったときに理由として返す（最後に失敗したフレームの stderr）
  var lastError = '';
  for (var i = 0; i < count; i++) {
    if (app.contactSheetQueue.isPaused()) {
      return { success: success, paused: true };
    }
    var seek = times[i].toFixed(3);
    var outName = ('00' + (i + 1)).slice(-3) + '.webp';
    var outPath = frameDir + '/' + outName;
    // SAR(非正方形ピクセル)を先に解消してから width に合わせてスケール
    // 例: 1920x1080 SAR=81:256 → display 607x1080(縦長) → 480x854 で保存
    var vf = 'scale=iw*sar:ih,setsar=1,scale=' + maxWidth + ':-2';
    var result = extractOneFrame(mediaId, filePath, seek, vf, outName, outPath);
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
// 作り直した回数（起動してから）。コマの URL は作り直しても同じなので、開いたままの右パネルは前の絵を出し続ける。
// 作り直すたびに URL に印（?v=）を足して、読み直させる（T271。本体は URL の ? から後ろを見ない）
var _frameVersion = {};

// timestamp は表示用（秒まで）。飛ぶ先は timeSec（選んだ位置は 1 秒より細かい。T271）
function buildFrames(mediaId, times) {
  var frames = [];
  var version = _frameVersion[mediaId] ? '?v=' + _frameVersion[mediaId] : '';
  for (var i = 0; i < times.length; i++) {
    frames.push({
      url: 'http://thumb.localhost/media/' + mediaId + '/frame/' + (i + 1) + version,
      timestamp: fmtTime(times[i]),
      timeSec: times[i],
    });
  }
  return frames;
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

  app.ui.setContactSheet({ mediaId: mediaId, frames: buildFrames(mediaId, timesFor(mediaId, durationSec)) });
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
  // 0.7.0 までのキーで覚えた位置を、新しいキーへ付け替える（T305）。済んでいれば当たる行が無いだけなので、毎回呼んでよい
  try {
    var moved = app.metadata.renameAll(LEGACY_TIMES_KEY, TIMES_KEY);
    if (moved > 0) console.log('[video-contact-sheet] 選んだ位置のキーを付け替えました: ' + moved + ' 件');
  } catch (e) {
    console.error('[video-contact-sheet] 選んだ位置のキーを付け替えられませんでした: ' + e.message);
  }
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
// manifest の workerHooks で作業用スレッドで動く（T266）。ffmpeg を何度も呼ぶ間、本体のスレッドの
// selection-changed / media-focused が待たされて、右パネルのシートが出るまで 1 秒ほど遅れていたため。
// 作業用スレッドは本体のスレッドと変数を共有しない（_lastContactMediaId はここでは分からない）ので、
// 右パネルへ出し直すのは、作り終えた知らせ（contact-sheet:generated）を受けた本体のスレッド
app.hooks.register('contact-sheet:generate', function(payload) {
  try {
    var mediaId = payload.mediaId;
    var fileInfo = app.media.getFilePath(mediaId);
    if (!fileInfo || !fileInfo.path) return { ok: false, code: 'file_not_found', error: app.i18n.t('contactSheet.errorNoPath') };

    var durationSec = probeDurationSec(fileInfo.path);
    // 選んだ位置があればその位置で作る（再生成でも保つ。T271）
    var times = timesFor(mediaId, durationSec);

    var frameDirInfo = app.thumb.getFrameDir(mediaId);
    if (!frameDirInfo || !frameDirInfo.path) return { ok: false, error: app.i18n.t('contactSheet.errorNoFrameDir') };

    var result = extractFrames(mediaId, fileInfo.path, frameDirInfo.path, times);
    if (result.paused) return { ok: false, paused: true };
    // 1 枚も作れなかったら失敗にする。以前は成功扱いで終わり、失敗が記録されないまま起動のたびに積み直されていた（T149）
    if (result.success === 0) {
      return { ok: false, code: 'video_decode_failed', error: 'no frame extracted: ' + result.lastError };
    }

    // 次回表示時に ffprobe なしで即座に読めるよう duration を保存する
    app.thumb.writeFile(mediaId, 'cs_duration.txt', String(durationSec));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// 作り終えたら、いま見ているメディアのシートだけ右パネルへ出し直す（T266）。
// 以前は作り終えるたびに送っていて、右パネルは送られたシートの持ち主が見ているメディアと違うと出さないので、
// キューで別の動画が作り終わるたびに、見ているシートが右パネルから消えていた
app.hooks.register('contact-sheet:generated', function(payload) {
  var mediaId = payload.mediaId;
  // 作り直しで長さの記録が変わることがあるので、覚えた長さは捨てて読み直す
  delete _durationCache[mediaId];
  _frameVersion[mediaId] = (_frameVersion[mediaId] || 0) + 1;
  if (mediaId !== _lastContactMediaId) return;
  sendContactSheet(mediaId);
  renderBadge(mediaId);
});

// 作り済みのコマの絵（選ぶモードが最初に並べる）。1 枚でも無ければ空を返す（画面が切り出す）
function frameUrls(mediaId, times) {
  var urls = [];
  for (var i = 0; i < times.length; i++) {
    if (!app.thumb.fileExists(mediaId, ('00' + (i + 1)).slice(-3) + '.webp')) return [];
  }
  var frames = buildFrames(mediaId, times);
  for (var k = 0; k < frames.length; k++) urls.push(frames[k].url);
  return urls;
}

// ── ビューアーの「選ぶモード」への口（T271。video-frames:* の決まり。api-reference §2.12） ──
// 作業用スレッド（workerHooks）でも同じスクリプトが動くので、登録は本体のスレッドだけで行う
if (!app.runtime.isWorker()) {
  app.ext.provide('video-frames:contact-sheet.info', function () {
    return { label: app.i18n.t('contactSheet.extensionName'), min: MIN_FRAMES, max: MAX_FRAMES };
  });

  // 今の位置。選んでいなければ等間隔の位置（長さは画面が渡す。無ければ記録・ffprobe から）
  app.ext.provide('video-frames:contact-sheet.get', function (params) {
    var mediaId = params && params.mediaId;
    if (!mediaId) throw new Error('mediaId が必要です');
    var custom = customTimes(mediaId);
    if (custom) return { times: custom, urls: frameUrls(mediaId, custom), custom: true };
    var durationSec = Number(params.durationSec) || 0;
    if (!(durationSec > 0)) {
      var stored = app.thumb.readFile(mediaId, 'cs_duration.txt');
      durationSec = stored ? (parseFloat(stored) || 0) : 0;
    }
    if (!(durationSec > 0)) {
      var fileInfo = app.media.getFilePath(mediaId);
      durationSec = (fileInfo && fileInfo.path) ? probeDurationSec(fileInfo.path) : 0;
    }
    var even = durationSec > 0 ? evenTimes(durationSec) : [];
    return { times: even, urls: frameUrls(mediaId, even), custom: false };
  });

  // 位置を選び直す。times が null なら等間隔に戻す。覚えたら、その位置で作り直す（キューに積む）
  app.ext.provide('video-frames:contact-sheet.set', function (params) {
    var mediaId = params && params.mediaId;
    if (!mediaId) throw new Error('mediaId が必要です');
    if (params.times === null || params.times === undefined) {
      app.metadata.remove(mediaId, TIMES_KEY);
    } else {
      var times = cleanTimes(params.times);
      if (!times) throw new Error('times には 0 以上の秒を ' + MIN_FRAMES + ' 個以上渡してください');
      app.metadata.set(mediaId, TIMES_KEY, JSON.stringify(times));
    }
    app.contactSheetQueue.add(mediaId);
    return { ok: true };
  });
}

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
