app.i18n.registerLocale('ja', {
  'media.refreshMetaLabel': 'メタデータを再取得',
  'media.reindexLabel':     '再スキャン',
});
app.i18n.registerLocale('en', {
  'media.refreshMetaLabel': 'Refresh Metadata',
  'media.reindexLabel':     'Rescan',
});

// 映像ストリームの回転（0 / 90 / 180 / 270 度）。新しい ffprobe は side_data_list の Display Matrix の rotation（-90 など）、
// 古い作りのファイルは tags.rotate（"90"）に書く。どちらも無ければ 0
function probeRotation(stream) {
    var deg = null;
    var sd = stream.side_data_list;
    if (Array.isArray(sd)) {
        for (var i = 0; i < sd.length; i++) {
            if (sd[i] && sd[i].rotation !== undefined && sd[i].rotation !== null) {
                deg = parseFloat(sd[i].rotation);
                break;
            }
        }
    }
    if ((deg === null || isNaN(deg)) && stream.tags && stream.tags.rotate !== undefined) {
        deg = parseFloat(stream.tags.rotate);
    }
    if (deg === null || isNaN(deg)) return 0;
    return ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
}

// ffprobe の JSON 出力から映像/音声ストリームと format セクションを解析する
function parseProbeJson(jsonStr) {
    var info;
    try { info = JSON.parse(jsonStr); } catch (e) { return null; }

    var result = {};

    // format → duration / bitrate / 実コンテナ形式
    var fmt = info.format;
    if (fmt) {
        if (fmt.duration) {
            var d = parseFloat(fmt.duration);
            if (!isNaN(d)) result.durationMs = Math.round(d * 1000);
        }
        if (fmt.bit_rate) {
            var br = parseInt(fmt.bit_rate, 10);
            if (!isNaN(br)) result.videoBitrateKbps = Math.round(br / 1000);
        }
        // format_name は "mpegts", "mp4" 等。カンマ区切りの場合は先頭を使う
        if (fmt.format_name) {
            result.actualFormat = fmt.format_name.split(',')[0].trim();
        }
    }

    // streams → 映像ストリーム（最初に見つかったもの）と音声コーデック
    var streams = info.streams;
    if (Array.isArray(streams)) {
        for (var i = 0; i < streams.length; i++) {
            var s = streams[i];
            if (s.codec_type === 'video' && result.codec === undefined) {
                result.codec  = s.codec_name || null;
                result.width  = s.width  || null;
                result.height = s.height || null;
                // DAR (display_aspect_ratio) で width を補正する
                // 非正方形ピクセル(SAR)の動画は pixel 次元と表示次元が異なる
                // 例: 1920x1080 SAR=81:256 → DAR=9:16 → 表示 width=607
                if (result.height && s.display_aspect_ratio &&
                    s.display_aspect_ratio !== 'N/A' && s.display_aspect_ratio !== '0:1') {
                    var darParts = s.display_aspect_ratio.split(':');
                    if (darParts.length === 2) {
                        var darW = parseInt(darParts[0], 10);
                        var darH = parseInt(darParts[1], 10);
                        if (darW > 0 && darH > 0) {
                            result.width = Math.round(result.height * darW / darH);
                        }
                    }
                }
                // 回転の情報（スマホの縦の動画など）が 90 / 270 度なら幅と高さを入れ替える。
                // 再生・サムネイルは向きを直して出すので、記録する大きさも表示の向きに合わせる（入れ替えないと縦の動画が横長として並ぶ）
                var rot = probeRotation(s);
                if (rot === 90 || rot === 270) {
                    var w = result.width;
                    result.width = result.height;
                    result.height = w;
                }
                // "30000/1001" 形式のフレームレートをパース
                if (s.r_frame_rate) {
                    var parts = s.r_frame_rate.split('/');
                    if (parts.length === 2) {
                        var num = parseFloat(parts[0]);
                        var den = parseFloat(parts[1]);
                        if (!isNaN(num) && !isNaN(den) && den !== 0) {
                            result.frameRate = Math.round(num / den * 1000) / 1000;
                        }
                    } else {
                        var fr = parseFloat(s.r_frame_rate);
                        if (!isNaN(fr)) result.frameRate = fr;
                    }
                }
            }
            if (s.codec_type === 'audio' && result.audioCodec === undefined) {
                result.audioCodec = s.codec_name || null;
            }
        }
    }

    return result;
}

// 右クリックメニューを登録する
app.hooks.register('app-started', function() {
  app.ui.addContextMenuItem({
    label: app.i18n.t('media.refreshMetaLabel'),
    actionHook: 'media:refresh-meta',
    mediaType: 'video',
    group: '再生成',
    sortOrder: 10,
  });
  app.ui.addContextMenuItem({
    label: app.i18n.t('media.reindexLabel'),
    actionHook: 'media:reindex',
    mediaType: 'video',
  });
});

// ファイル情報・サムネ・コンタクトシート・スプライトをすべて再取得する
// タグ等のユーザーデータは保持する
app.hooks.register('media:reindex', function(payload) {
  try {
    var mediaId = payload.mediaId;
    var fileInfo = app.media.getFilePath(mediaId);
    if (!fileInfo || !fileInfo.path) return { ok: false };

    // 1. ffprobe で最新メタデータを取得して DB に保存
    var result = app.ffmpeg.exec(
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', fileInfo.path],
      { binary: 'ffprobe' }
    );
    if (result && result.exit_code === 0) {
      var meta = parseProbeJson(result.stdout);
      if (meta) app.media.saveVideoDetail(mediaId, meta);
    }

    // 2. サムネ + フレームキャッシュ全削除 → 再生成キューに追加
    // → サムネ完成後に thumb-generated が発火 → コンタクトシートキューに自動追加
    app.thumb.forceRegenerate(mediaId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// メタデータのみ再取得（サムネ・スプライト・CSは再生成しない）
app.hooks.register('media:refresh-meta', function(payload) {
  try {
    var fileInfo = app.media.getFilePath(payload.mediaId);
    if (!fileInfo || !fileInfo.path) return { ok: false };
    var result = app.ffmpeg.exec(
      ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', fileInfo.path],
      { binary: 'ffprobe' }
    );
    if (result && result.exit_code === 0) {
      var meta = parseProbeJson(result.stdout);
      if (meta) app.media.saveVideoDetail(payload.mediaId, meta);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// media-indexed Hook を受けて動画メタデータ（時間・解像度・コーデック）を抽出し保存する
app.hooks.register('media-indexed', function(payload) {
    if (payload.mediaType !== 'video') return;
    try {
        // メディアファイルの絶対パスを取得する
        var fileInfo = app.media.getFilePath(payload.mediaId);
        if (!fileInfo || !fileInfo.path) return;

        // ffprobe で動画メタデータを取得する
        var result = app.ffmpeg.exec(
            ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', fileInfo.path],
            { binary: 'ffprobe' }
        );
        if (!result || result.exit_code !== 0) return;

        var meta = parseProbeJson(result.stdout);
        if (!meta) return;

        // 取得したメタデータを ext_video_detail / media テーブルに保存する
        app.media.saveVideoDetail(payload.mediaId, meta);
    } catch (e) {
        // ffprobe が利用不可な場合は静かに無視
    }
});
