// video-convert の専用の画面（sandbox iframe の中で動く。T298）。
// 外とのやり取りは wcPage だけ: wcPage.call で plugins/main.js の provides を呼ぶ・進み具合は wcPage.on で受ける
// （plugins/main.js が app.tabs.postToPage で送る）。inline の onclick は CSP で動かないので addEventListener で付ける。
// 変換したものの再生は thumb:// の /media/<id>/file/converted.mp4（本体が Range で返す）。元のファイルには触らない

(function () {
  var t = wcPage.t;
  var esc = wcPage.escapeHtml;
  var OUT_NAME = 'converted.mp4';
  // 調べる 1 回分（ffprobe を件数ぶん開くので、1 回の呼び出しを短くして進み具合を出す）
  var INSPECT_CHUNK = 10;

  var state = {
    rows: [], // plugins/main.js の item
    byId: {},
    checked: {},
    scanning: false,
    stopRequested: false,
    filterFormat: '',
    filterState: '',
    status: null,
    pendingConfirm: null,
    previewId: null,
    expanded: {}, // 詳細を開いている行
    info: {}, // 詳細に出すアイテムの情報（開くたびに読み直す。タグや★はほかの画面で変わる）
    tab: 'list', // 'list'（変換の候補）| 'excluded'（除外）
    excluded: [], // 除外したもの（plugins/main.js の excludedList）
    exChecked: {},
    anchorId: null, // Shift+クリックの範囲選択の起点（最後に Shift なしで押した行。T303）
    exAnchorId: null, // 除外のタブの同じもの
  };

  var $ = function (id) { return document.getElementById(id); };

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    wcPage.setTitle(t('videoConvert.title'));
  }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (i === 0 ? String(n) : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  function formatDuration(ms) {
    var s = Math.round((Number(ms) || 0) / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    var pad = function (x) { return (x < 10 ? '0' : '') + x; };
    return (h > 0 ? h + ':' + pad(m) : m) + ':' + pad(ss);
  }

  function setStatus(text) { $('vc-status-text').textContent = text || ''; }

  function setLoading(text, ratio) {
    var box = $('vc-loading');
    if (text === null) { box.hidden = true; return; }
    box.hidden = false;
    $('vc-loading-text').textContent = text;
    $('vc-loading-bar').style.width = (ratio === null || ratio === undefined) ? '30%' : Math.round(ratio * 100) + '%';
    $('vc-loading-bar').classList.toggle('vc-bar__fill--busy', ratio === null || ratio === undefined);
  }

  // ── 表示 ─────────────────────────────────────────────────────
  function codecLabel(c) {
    var map = { h264: 'H.264', hevc: 'HEVC', mpeg4: 'MPEG-4', msmpeg4v3: 'MS-MPEG4 v3', msmpeg4v2: 'MS-MPEG4 v2', wmv3: 'WMV9', wmv2: 'WMV8', wmv1: 'WMV7',
      vp6f: 'VP6', vp6: 'VP6', flv1: 'Sorenson H.263', mpeg2video: 'MPEG-2', mpeg1video: 'MPEG-1', vc1: 'VC-1', vp8: 'VP8', vp9: 'VP9', av1: 'AV1',
      aac: 'AAC', mp3: 'MP3', ac3: 'AC-3', eac3: 'E-AC-3', dts: 'DTS', wmav2: 'WMA', wmapro: 'WMA Pro', pcm_s16le: 'PCM', mp2: 'MP2',
      opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', subrip: 'SRT', ass: 'ASS', ssa: 'SSA', mov_text: 'MP4 Text', hdmv_pgs_subtitle: 'PGS',
      dvd_subtitle: 'DVD', dvb_subtitle: 'DVB', webvtt: 'WebVTT' };
    return map[c] || String(c || '?').toUpperCase();
  }

  function streamsHtml(sum, p, after) {
    if (!sum) return '<span class="vc-muted">—</span>';
    var lines = [];
    lines.push('<b>' + esc(after ? 'MP4' : sum.containerLabel) + '</b>');
    if (sum.video) {
      var w = after && p && p.width ? p.width : sum.video.width;
      var h = after && p && p.height ? p.height : sum.video.height;
      var v = codecLabel(after && p ? 'h264' : sum.video.codec) + ' ' + w + '×' + h;
      if (after && p) v += ' <span class="vc-tag">' + esc(t(p.video === 'copy' ? 'videoConvert.plan.copy' : 'videoConvert.plan.encode')) + '</span>';
      lines.push(t('videoConvert.stream.video') + ': ' + v);
    } else {
      lines.push(t('videoConvert.stream.video') + ': ' + esc(t('videoConvert.stream.none')));
    }
    if (sum.audio.length === 0) {
      lines.push(t('videoConvert.stream.audio') + ': ' + esc(t('videoConvert.stream.none')));
    } else {
      lines.push(t('videoConvert.stream.audio') + ': ' + sum.audio.map(function (a, i) {
        var s = codecLabel(after && p && p.audio[i] === 'aac' ? 'aac' : a.codec);
        if (a.lang) s += ' (' + esc(a.lang) + ')';
        if (after && p) s += ' <span class="vc-tag">' + esc(t(p.audio[i] === 'copy' ? 'videoConvert.plan.copy' : 'videoConvert.plan.encode')) + '</span>';
        return s;
      }).join(', '));
    }
    if (sum.subs.length > 0) {
      var subs = sum.subs.map(function (s, i) {
        var label = codecLabel(s.codec) + (s.lang ? ' (' + esc(s.lang) + ')' : '');
        if (!after || !p) return label;
        return p.subs[i] === 'text'
          ? codecLabel('mov_text') + (s.lang ? ' (' + esc(s.lang) + ')' : '')
          : '<s>' + label + '</s>';
      });
      lines.push('<span class="vc-subs">' + esc(t('videoConvert.stream.subs', { count: sum.subs.length })) + ': ' + subs.join(', ') + '</span>');
    }
    return lines.join('<br>');
  }

  function notesHtml(p) {
    if (!p || !p.notes || p.notes.length === 0) return '';
    return '<ul class="vc-notes">' + p.notes.map(function (n) {
      return '<li class="vc-note vc-note--' + esc(n) + '">' + esc(t('videoConvert.note.' + n)) + '</li>';
    }).join('') + '</ul>';
  }

  function stateHtml(row) {
    var label = '<span class="vc-state vc-state--' + esc(row.state) + '">' + esc(t('videoConvert.state.' + row.state)) + '</span>';
    if (row.state === 'converting' && typeof row.progress === 'number') {
      label += '<div class="vc-muted">' + Math.round(row.progress * 100) + '%' + (row.speed ? ' · ' + Number(row.speed).toFixed(1) + '×' : '') + '</div>';
    }
    if (row.state === 'converted') label += verifyBadgeHtml(row.verify);
    if (row.error) label += '<div class="vc-error">' + esc(row.error) + '</div>';
    return label;
  }

  // 変換後の自動の判定（T300）。要確認なら理由を並べ、置き換えの前に「確認」で見てもらう（置き換えは止めない）
  function verifyBadgeHtml(v) {
    if (!v) return '';
    if (v.status === 'checking') return '<div class="vc-verify vc-verify--checking">' + esc(t('videoConvert.verify.checking')) + '</div>';
    if (v.status === 'ok') return '<div class="vc-verify vc-verify--ok">' + esc(t('videoConvert.verify.ok')) + '</div>';
    var reasons = (v.reasons || []).map(function (k) { return t('videoConvert.verify.reason.' + k); }).join(' / ');
    return '<div class="vc-verify vc-verify--warn" title="' + esc(t('videoConvert.verify.warnHint')) + '">' +
      esc(t('videoConvert.verify.warn')) + (reasons ? '<span class="vc-verify__why">' + esc(reasons) + '</span>' : '') + '</div>';
  }

  function verifySectionHtml(r) {
    var v = r.verify;
    if (r.state !== 'converted') return '';
    var rows = [];
    if (!v) {
      rows.push(kv('videoConvert.verify.result', esc(t('videoConvert.verify.none'))));
    } else {
      var result = v.status === 'checking' ? 'videoConvert.verify.checking' : v.status === 'ok' ? 'videoConvert.verify.ok' : 'videoConvert.verify.warn';
      rows.push(kv('videoConvert.verify.result', esc(t(result))));
      if (v.order) {
        rows.push(kv('videoConvert.verify.order', esc(v.order.checked === 0
          ? t('videoConvert.verify.orderNoB')
          : t(v.order.bad > 0 ? 'videoConvert.verify.orderBad' : 'videoConvert.verify.orderOk', { bad: v.order.bad, checked: v.order.checked }))));
      }
      if (v.length) {
        rows.push(kv('videoConvert.verify.length', esc(t('videoConvert.verify.lengthDiff', { got: Math.round(v.length.gotMs / 1000), want: Math.round(v.length.wantMs / 1000) }))));
      }
      if (v.audioDiffSec !== null && v.audioDiffSec !== undefined) {
        rows.push(kv('videoConvert.verify.audio', esc(t('videoConvert.verify.audioDiff', { sec: v.audioDiffSec.toFixed(2) }))));
      }
      if (v.picture) {
        rows.push(kv('videoConvert.verify.picture', esc(t('videoConvert.verify.ssim', { mean: v.picture.mean.toFixed(3), min: v.picture.min.toFixed(3), frames: v.picture.frames }))));
      } else if (v.status !== 'checking') {
        rows.push(kv('videoConvert.verify.picture', esc(t('videoConvert.verify.pictureNone'))));
      }
    }
    return '<section><h4>' + esc(t('videoConvert.verify.title')) + '</h4><dl>' + rows.join('') + '</dl>' +
      '<p class="vc-muted vc-verify__note">' + esc(t('videoConvert.verify.note')) + '</p>' +
      '<button type="button" class="vc-btn vc-btn--small" data-act="verify" data-id="' + esc(r.id) + '"' + hintAttr('videoConvert.action.verify') + '>' + esc(t('videoConvert.action.verify')) + '</button>' +
      '</section>';
  }

  // 変換中のバー（サムネイルの下。ユーザーから。状態の欄では枠からはみ出していた）
  function progressHtml(row) {
    if (row.state !== 'converting') return '';
    var pct = typeof row.progress === 'number' ? Math.round(row.progress * 100) : null;
    return '<div class="vc-bar vc-bar--thumb"><div class="vc-bar__fill' + (pct === null ? ' vc-bar__fill--busy' : '') +
      '" style="width:' + (pct === null ? 30 : pct) + '%"></div></div>';
  }

  // ボタンのツールチップ（翻訳に <キー>.hint があるときだけ。無ければ翻訳はキーをそのまま返す）
  function hintAttr(key) {
    var h = t(key + '.hint');
    return h && h !== key + '.hint' ? ' title="' + esc(h) + '"' : '';
  }

  function actionsHtml(row) {
    var b = function (act, key, cls) {
      // 文言は短く、何をするかはツールチップに出す（ユーザーから。行のボタンがはみ出していた）
      return '<button type="button" class="vc-btn vc-btn--small' + (cls ? ' ' + cls : '') + '" data-act="' + act + '" data-id="' + esc(row.id) + '"' + hintAttr(key) + '>' + esc(t(key)) + '</button>';
    };
    var detail = '<button type="button" class="vc-btn vc-btn--small vc-btn--detail' + (state.expanded[row.id] ? ' vc-btn--on' : '') +
      '" data-act="detail" data-id="' + esc(row.id) + '"' + hintAttr('videoConvert.action.detail') + ' aria-expanded="' + (state.expanded[row.id] ? 'true' : 'false') + '">' +
      esc(t('videoConvert.action.detail')) + '</button>';
    return actionButtons(row, b) + detail;
  }

  function actionButtons(row, b) {
    switch (row.state) {
      case 'candidate':
      case 'failed':
        return b('convert', 'videoConvert.action.convert') + b('exclude', 'videoConvert.action.exclude');
      case 'queued':
      case 'converting':
        return b('cancel', 'videoConvert.action.cancel');
      case 'converted':
        return b('preview', 'videoConvert.action.preview', 'vc-btn--primary') + b('replace', 'videoConvert.action.replace') + b('saveas', 'videoConvert.action.saveAs') + b('discard', 'videoConvert.action.discard') + b('exclude', 'videoConvert.action.exclude');
      default:
        return '';
    }
  }

  function visibleRows() {
    return state.rows.filter(function (r) {
      if (state.filterFormat && (!r.before || r.before.containerLabel !== state.filterFormat)) return false;
      if (state.filterState && r.state !== state.filterState) return false;
      return true;
    });
  }

  function rowHtml(r) {
    var sizeAfter = r.state === 'converted' && r.outSize ? ' → ' + formatSize(r.outSize) : '';
    var dur = r.before && r.before.durationMs ? '<span class="vc-muted">' + formatDuration(r.before.durationMs) + '</span>' : '';
    return '<tr data-id="' + esc(r.id) + '" class="vc-row vc-row--' + esc(r.state) + (state.checked[r.id] ? ' vc-row--checked' : '') + '">' +
      '<td class="vc-col-check"><input type="checkbox" data-check="' + esc(r.id) + '"' + (state.checked[r.id] ? ' checked' : '') + ' /></td>' +
      '<td class="vc-col-thumb"><img loading="lazy" src="' + esc(wcPage.thumbUrl(r.id)) + '" alt="" />' + progressHtml(r) + '</td>' +
      '<td class="vc-file"><div class="vc-name">' + esc(r.filename) + '</div><div class="vc-path" title="' + esc(r.path || '') + '">' + esc(r.path || '') + '</div>' + dur + '</td>' +
      '<td class="vc-streams">' + streamsHtml(r.before, null, false) + '</td>' +
      '<td class="vc-streams">' + streamsHtml(r.before, r.plan, true) + notesHtml(r.plan) + '</td>' +
      '<td class="vc-size">' + formatSize(r.size) + sizeAfter + '</td>' +
      '<td class="vc-state-cell">' + stateHtml(r) + '</td>' +
      '<td class="vc-col-actions"><div class="vc-actions">' + actionsHtml(r) + '</div></td>' +
      '</tr>' + (state.expanded[r.id] ? detailRowHtml(r) : '');
  }

  // ── 詳細（行の下に開く。ユーザーから。以前はコアの右パネルに出していた）──
  function kv(key, value) {
    return '<dt>' + esc(t(key)) + '</dt><dd>' + value + '</dd>';
  }

  function videoText(v) {
    if (!v) return esc(t('videoConvert.detail.none'));
    return esc(codecLabel(v.codec) + ' ' + v.width + '×' + v.height + (v.pixFmt ? ' (' + v.pixFmt + ')' : ''));
  }

  function audioText(list) {
    if (!list || list.length === 0) return esc(t('videoConvert.detail.none'));
    return list.map(function (a) {
      return esc(codecLabel(a.codec) + (a.channels ? ' ' + a.channels + 'ch' : '') + (a.lang ? ' (' + a.lang + ')' : ''));
    }).join('<br>');
  }

  function subsText(list) {
    if (!list || list.length === 0) return esc(t('videoConvert.detail.none'));
    return list.map(function (s) {
      return esc(codecLabel(s.codec) + (s.lang ? ' (' + s.lang + ')' : '') + ' · ' + t(s.text ? 'videoConvert.detail.subsText' : 'videoConvert.detail.subsImage'));
    }).join('<br>');
  }

  function planText(how) {
    return esc(t(how === 'copy' ? 'videoConvert.plan.copy' : 'videoConvert.plan.encode'));
  }

  function detailRowHtml(r) {
    var b = r.before;
    var p = r.plan;
    var a = r.after;
    var parts = [];
    parts.push(infoSectionHtml(r));
    if (b) {
      parts.push('<section><h4>' + esc(t('videoConvert.detail.before')) + '</h4><dl>' +
        kv('videoConvert.detail.container', esc(b.containerLabel + ' (' + b.container + ')')) +
        kv('videoConvert.stream.video', videoText(b.video)) +
        kv('videoConvert.stream.audio', audioText(b.audio)) +
        kv('videoConvert.detail.subs', subsText(b.subs)) +
        (b.others ? kv('videoConvert.detail.others', esc(String(b.others))) : '') +
        '</dl></section>');
    }
    if (a) {
      // 変換したもの（実際に書き出した中身）
      parts.push('<section><h4>' + esc(t('videoConvert.detail.after')) + '</h4><dl>' +
        kv('videoConvert.detail.container', 'MP4') +
        kv('videoConvert.stream.video', videoText(a.video) + (p ? ' · ' + planText(p.video) : '')) +
        kv('videoConvert.stream.audio', audioText(a.audio)) +
        kv('videoConvert.detail.subs', subsText(a.subs)) +
        (r.outSize ? kv('videoConvert.detail.outSize', esc(formatSize(r.outSize))) : '') +
        (r.encoder ? kv('videoConvert.detail.encoder', esc(t('videoConvert.encoder.name.' + r.encoder))) : '') +
        (r.convertedAt ? kv('videoConvert.detail.convertedAt', esc(formatDate(r.convertedAt))) : '') +
        '</dl></section>');
      parts.push(verifySectionHtml(r));
    } else if (b && p) {
      // まだ変換していない: 変換のしかた
      parts.push('<section><h4>' + esc(t('videoConvert.detail.plan')) + '</h4><dl>' +
        kv('videoConvert.detail.container', 'MP4') +
        kv('videoConvert.stream.video', b.video ? esc('H.264 ' + p.width + '×' + p.height) + ' · ' + planText(p.video) : esc(t('videoConvert.detail.none'))) +
        kv('videoConvert.stream.audio', b.audio.length ? b.audio.map(function (x, i) { return esc(p.audio[i] === 'copy' ? codecLabel(x.codec) : 'AAC') + ' · ' + planText(p.audio[i] === 'copy' ? 'copy' : 'encode'); }).join('<br>') : esc(t('videoConvert.detail.none'))) +
        kv('videoConvert.detail.subs', b.subs.length ? b.subs.map(function (x, i) { return esc(p.subs[i] === 'text' ? codecLabel('mov_text') : t('videoConvert.detail.dropped')); }).join('<br>') : esc(t('videoConvert.detail.none'))) +
        '</dl>' + notesHtml(p) + '</section>');
    }
    if (r.error) parts.push('<section><h4>' + esc(t('videoConvert.detail.error')) + '</h4><pre class="vc-detail__error">' + esc(r.error) + '</pre></section>');
    return '<tr class="vc-detail" data-detail-for="' + esc(r.id) + '"><td colspan="8"><div class="vc-detail__body">' + parts.join('') + '</div></td></tr>';
  }

  async function toggleDetail(id) {
    state.expanded[id] = !state.expanded[id];
    renderRow(id);
    if (!state.expanded[id]) return;
    try {
      state.info[id] = await wcPage.call('videoConvert.mediaInfo', { mediaId: id });
    } catch (e) {
      state.info[id] = null;
    }
    if (state.expanded[id]) renderRow(id);
  }

  function stars(n) {
    if (!n) return esc(t('videoConvert.detail.noRating'));
    var s = '';
    for (var i = 1; i <= 5; i++) s += i <= n ? '★' : '☆';
    return '<span class="vc-stars">' + s + '</span>';
  }

  // アイテムの情報（名前・場所・大きさ・長さ・解像度・★・タグ・日時）
  function infoSectionHtml(r) {
    var info = state.info[r.id];
    if (info === undefined) return '<section class="vc-detail__info"><p class="vc-muted">' + esc(t('videoConvert.detail.loading')) + '</p></section>';
    if (!info) return '';
    var tags = info.tags && info.tags.length
      ? info.tags.map(function (x) { return '<span class="vc-chip">' + esc(x) + '</span>'; }).join('')
      : esc(t('videoConvert.detail.noTags'));
    return '<section class="vc-detail__info"><h4>' + esc(t('videoConvert.detail.item')) + '</h4><dl>' +
      kv('videoConvert.detail.name', '<button type="button" class="vc-link" data-act="copy-name" data-id="' + esc(r.id) + '"' + hintAttr('videoConvert.detail.copyName') + '>' + esc(info.filename) + '</button>') +
      kv('videoConvert.detail.path', info.path ? '<button type="button" class="vc-link" data-act="reveal" data-id="' + esc(r.id) + '"' + hintAttr('videoConvert.detail.reveal') + '>' + esc(info.path) + '</button>' : '') +
      kv('videoConvert.detail.size', esc(formatSize(info.size))) +
      (info.durationMs ? kv('videoConvert.detail.duration', esc(formatDuration(info.durationMs))) : '') +
      (info.width ? kv('videoConvert.detail.resolution', esc(info.width + ' × ' + info.height)) : '') +
      kv('videoConvert.detail.rating', stars(info.rating)) +
      kv('videoConvert.detail.tags', tags) +
      (info.mtime ? kv('videoConvert.detail.mtime', esc(formatDate(info.mtime))) : '') +
      (info.importedAt ? kv('videoConvert.detail.importedAt', esc(formatDate(info.importedAt))) : '') +
      '</dl></section>';
  }

  function render() {
    var rows = visibleRows();
    $('vc-rows').innerHTML = rows.map(rowHtml).join('');
    var empty = $('vc-empty');
    empty.hidden = rows.length > 0;
    empty.textContent = state.rows.length === 0 ? t('videoConvert.empty.never') : t('videoConvert.empty.filtered');
    renderFilters();
    updateButtons();
    updateSummary();
  }

  // 件数の行（1 行だけ描き直したときも数え直す。変換の進み具合・終わりは 1 行ずつ届く）
  function updateSummary() {
    if (state.scanning || state.tab !== 'list') return;
    var rows = visibleRows();
    var counts = {};
    rows.forEach(function (r) { counts[r.state] = (counts[r.state] || 0) + 1; });
    var filtered = !!(state.filterFormat || state.filterState);
    setStatus(state.rows.length === 0 ? '' : t(filtered ? 'videoConvert.summaryFiltered' : 'videoConvert.summary', {
      shown: rows.length,
      total: state.rows.length,
      converted: counts.converted || 0,
      waiting: (counts.queued || 0) + (counts.converting || 0),
    }));
  }

  // 1 行だけ描き直す（進み具合が 1 秒ごとに来るので、表ごと描き直さない）
  function renderRow(id) {
    var r = state.byId[id];
    var tr = document.querySelector('tr[data-id="' + CSS.escape(id) + '"]');
    if (!r || !tr) { render(); return; }
    var next = tr.nextElementSibling;
    if (next && next.getAttribute('data-detail-for') === id) next.remove();
    var tmp = document.createElement('tbody');
    tmp.innerHTML = rowHtml(r);
    var nodes = Array.prototype.slice.call(tmp.children);
    tr.replaceWith.apply(tr, nodes);
    updateButtons();
    updateSummary();
  }

  function renderFilters() {
    var formats = {};
    state.rows.forEach(function (r) { if (r.before) formats[r.before.containerLabel] = (formats[r.before.containerLabel] || 0) + 1; });
    var fSel = $('vc-filter-format');
    var keep = state.filterFormat;
    fSel.innerHTML = '<option value="">' + esc(t('videoConvert.filter.all')) + '</option>' + Object.keys(formats).sort().map(function (f) {
      return '<option value="' + esc(f) + '"' + (f === keep ? ' selected' : '') + '>' + esc(f) + ' (' + formats[f] + ')</option>';
    }).join('');
    var sSel = $('vc-filter-state');
    // 置き換え済み・保存済みは一覧からすぐ消える（T301）ので、絞り込みにも出さない（T304）
    var states = ['candidate', 'queued', 'converting', 'converted', 'failed'];
    sSel.innerHTML = '<option value="">' + esc(t('videoConvert.filter.all')) + '</option>' + states.map(function (s) {
      return '<option value="' + s + '"' + (s === state.filterState ? ' selected' : '') + '>' + esc(t('videoConvert.state.' + s)) + '</option>';
    }).join('');
  }

  function checkedIds(states) {
    return visibleRows().filter(function (r) { return state.checked[r.id] && (!states || states.indexOf(r.state) >= 0); }).map(function (r) { return r.id; });
  }

  function updateButtons() {
    $('vc-convert').disabled = state.scanning || checkedIds(['candidate', 'failed']).length === 0;
    $('vc-replace').disabled = state.scanning || checkedIds(['converted']).length === 0;
    $('vc-saveas').disabled = state.scanning || checkedIds(['converted']).length === 0;
    $('vc-cancel').disabled = checkedIds(['queued', 'converting']).length === 0;
    $('vc-exclude').disabled = state.scanning || checkedIds(['candidate', 'failed', 'converted']).length === 0;
    $('vc-count-list').textContent = String(state.rows.length);
    var vis = visibleRows();
    $('vc-check-all').checked = vis.length > 0 && vis.every(function (r) { return state.checked[r.id]; });
  }

  // 設定の欄（設定 → Extension の画面と同じ値。変えたらすぐ保存する）と、実際に使うエンコーダー
  var QUALITIES = ['best', 'high', 'standard', 'custom'];
  // カスタムの品質の値は、変換に使うエンコーダーの物を出す（エンコーダーを変えても、それぞれの値は覚えておく）
  var QUALITY_KEY = { h264_nvenc: 'nvenc', h264_amf: 'amf', h264_mf_hw: 'mf', h264_mf: 'mf' };
  var MAX_HEIGHTS = [0, 2160, 1440, 1080, 720, 480];
  var ENCODERS = ['auto', 'h264_nvenc', 'h264_amf', 'h264_mf_hw', 'h264_mf'];
  var ENCODER_OPTION_KEY = { auto: 'auto', h264_nvenc: 'nvenc', h264_amf: 'amf', h264_mf_hw: 'mfHw', h264_mf: 'mf' };

  function renderEncoder() {
    var s = state.status;
    if (!s) return;
    var avail = (s.encoders && s.encoders.available) || [];
    $('vc-set-quality').innerHTML = QUALITIES.map(function (q) {
      return '<option value="' + q + '"' + (q === s.quality ? ' selected' : '') + '>' + esc(t('videoConvert.settings.quality.options.' + q)) + '</option>';
    }).join('');
    // この PC で使えないものも選べるが、その印を付ける（使えなければ自動と同じに、使えるものを使う）
    $('vc-set-encoder').innerHTML = ENCODERS.map(function (e) {
      var label = t('videoConvert.settings.encoder.options.' + ENCODER_OPTION_KEY[e]);
      if (e !== 'auto' && avail.indexOf(e) < 0) label += ' ' + t('videoConvert.encoder.unavailable');
      return '<option value="' + e + '"' + (e === s.encoder ? ' selected' : '') + '>' + esc(label) + '</option>';
    }).join('');
    $('vc-set-auto').checked = !!s.autoConvert;
    renderCustom();
    $('vc-encoder').textContent = s.using
      ? t('videoConvert.encoder.usingNow', { name: t('videoConvert.encoder.name.' + s.using) })
      : t('videoConvert.encoder.none');
  }

  function renderCustom() {
    var s = state.status;
    var box = $('vc-custom');
    box.hidden = !s;
    if (!s) return;
    // プリセットのときも、そのプリセットの値を見せる（変えられない。カスタムにすると変えられる。参考にできるように。ユーザーから）
    var custom = s.quality === 'custom';
    var c = custom ? (s.custom || {}) : presetAsCustom(s);
    box.classList.toggle('vc-custom--preset', !custom);
    $('vc-custom-title').textContent = custom ? t('videoConvert.custom.title') : t('videoConvert.custom.presetTitle', { name: t('videoConvert.settings.quality.options.' + s.quality) });
    var enc = s.using || 'h264_mf';
    var qk = QUALITY_KEY[enc] || 'mf';
    var range = (s.customRanges || {})['custom_q_' + qk] || [0, 100];
    $('vc-c-rate').value = c.custom_rate;
    var byQuality = c.custom_rate !== 'bitrate';
    $('vc-c-quality-wrap').hidden = !byQuality;
    $('vc-c-bitrate-wrap').hidden = byQuality;
    var qi = $('vc-c-quality');
    qi.min = range[0];
    qi.max = range[1];
    qi.value = c['custom_q_' + qk];
    qi.setAttribute('data-key', 'custom_q_' + qk);
    $('vc-c-quality-hint').textContent = t('videoConvert.custom.qualityHint.' + qk);
    $('vc-c-bitrate').value = c.custom_bitrate_kbps;
    // 速度は NVIDIA は p1〜p7、AMD は 3 段階。Windows のエンコーダーには無い
    var sp = $('vc-c-speed');
    if (qk === 'nvenc') {
      sp.innerHTML = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map(function (v) { return '<option value="' + v + '">' + v + '</option>'; }).join('');
      sp.value = c.custom_nvenc_preset;
      sp.setAttribute('data-key', 'custom_nvenc_preset');
    } else if (qk === 'amf') {
      sp.innerHTML = ['speed', 'balanced', 'quality'].map(function (v) { return '<option value="' + v + '">' + esc(t('videoConvert.settings.custom_amf_preset.options.' + v)) + '</option>'; }).join('');
      sp.value = c.custom_amf_preset;
      sp.setAttribute('data-key', 'custom_amf_preset');
    }
    sp.hidden = qk === 'mf';
    $('vc-c-speed-none').hidden = qk !== 'mf';
    $('vc-c-audio').value = c.custom_audio_kbps;
    $('vc-c-maxh').innerHTML = MAX_HEIGHTS.map(function (h) {
      return '<option value="' + h + '">' + esc(h === 0 ? t('videoConvert.settings.custom_max_height.options.none') : h + 'p') + '</option>';
    }).join('');
    $('vc-c-maxh').value = String(c.custom_max_height || 0);
  }

  // プリセットの値を、カスタムの欄と同じ形にする（本体の plugins/main.js の encodeConfig のプリセットと同じ値）
  function presetAsCustom(s) {
    var v = (s.presets || {})[s.quality] || {};
    return {
      custom_rate: 'quality',
      custom_q_nvenc: v.nvenc,
      custom_q_amf: v.amf,
      custom_q_mf: v.mf,
      custom_bitrate_kbps: (s.custom || {}).custom_bitrate_kbps,
      custom_nvenc_preset: 'p6',
      custom_amf_preset: 'quality',
      custom_audio_kbps: 192,
      custom_max_height: 0,
    };
  }

  // カスタムの欄を変えたら保存する。プリセットのときに変えたら、そのプリセットの値を元に「カスタム」へ切り替える
  // （変えた所以外はプリセットの値のまま。ユーザーと決めた）
  function saveCustom(patch) {
    var s = state.status;
    if (s && s.quality !== 'custom') patch = Object.assign({ quality: 'custom' }, presetAsCustom(s), patch);
    return saveSettings(patch);
  }

  var savedTimer = null;
  async function saveSettings(patch) {
    try {
      state.status = await wcPage.call('videoConvert.saveSettings', patch);
      renderEncoder();
      await reload();
      $('vc-saved').textContent = t('videoConvert.settings.saved');
    } catch (e) {
      $('vc-saved').textContent = t('videoConvert.settings.saveFailed', { error: String(e && e.message || e) });
      loadStatus();
    }
    clearTimeout(savedTimer);
    savedTimer = setTimeout(function () { $('vc-saved').textContent = ''; }, 2500);
  }

  function upsert(row) {
    if (!state.byId[row.id]) state.rows.push(row);
    else state.rows[state.rows.indexOf(state.byId[row.id])] = row;
    state.byId[row.id] = row;
  }

  function dropRow(id) {
    var r = state.byId[id];
    if (!r) return;
    state.rows.splice(state.rows.indexOf(r), 1);
    delete state.byId[id];
    delete state.checked[id];
  }

  // ── 探す ─────────────────────────────────────────────────────
  async function scan() {
    state.scanning = true;
    state.stopRequested = false;
    $('vc-scan').disabled = true;
    $('vc-scan-stop').hidden = false;
    updateButtons();
    try {
      var offset = 0;
      var total = 0;
      var ids = [];
      setLoading(t('videoConvert.scan.listing'), null);
      for (;;) {
        var r = await wcPage.call('videoConvert.scan', { offset: offset });
        total = r.total;
        ids = ids.concat(r.ids);
        // 進まなかった（途中で件数が減った）ら終える
        if (r.next <= offset) break;
        offset = r.next;
        setLoading(t('videoConvert.scan.listingCount', { done: Math.min(offset, total), total: total }), total ? offset / total : null);
        if (state.stopRequested || offset >= total) break;
      }
      for (var i = 0; i < ids.length && !state.stopRequested; i += INSPECT_CHUNK) {
        setLoading(t('videoConvert.scan.inspecting', { done: i, total: ids.length }), ids.length ? i / ids.length : 1);
        var res = await wcPage.call('videoConvert.inspect', { mediaIds: ids.slice(i, i + INSPECT_CHUNK) });
        res.rows.forEach(upsert);
        res.gone.forEach(dropRow);
        render();
      }
      if (!state.stopRequested) await wcPage.call('videoConvert.markScanned', {});
      setLoading(null);
      state.scanning = false;
      render();
      if (state.stopRequested) setStatus(t('videoConvert.scan.stopped'));
    } catch (e) {
      setLoading(null);
      state.scanning = false;
      render();
      setStatus(t('videoConvert.scan.failed', { error: String(e && e.message || e) }));
    } finally {
      state.scanning = false;
      $('vc-scan').disabled = false;
      $('vc-scan-stop').hidden = true;
      updateButtons();
    }
  }

  // ── 操作 ─────────────────────────────────────────────────────
  async function convert(ids) {
    if (ids.length === 0) return;
    await wcPage.call('videoConvert.enqueue', { mediaIds: ids });
    await reload();
  }

  async function cancel(ids) {
    if (ids.length === 0) return;
    await wcPage.call('videoConvert.cancel', { mediaIds: ids });
    await reload();
  }

  function confirmThen(text, fn) {
    state.pendingConfirm = fn;
    $('vc-confirm-text').textContent = text;
    $('vc-confirm').hidden = false;
  }

  function replace(ids) {
    if (ids.length === 0) return;
    confirmThen(t('videoConvert.confirm.replace', { count: ids.length }), async function () {
      closePreview();
      setLoading(t('videoConvert.replacing', { count: ids.length }), null);
      try {
        var res = await wcPage.call('videoConvert.replace', { mediaIds: ids });
        var failed = res.results.filter(function (r) { return !r.ok; });
        await reload();
        setStatus(failed.length === 0
          ? t('videoConvert.replaced', { count: res.results.length })
          : t('videoConvert.replacedPartly', { ok: res.results.length - failed.length, failed: failed.length }));
      } finally {
        setLoading(null);
      }
    });
  }

  // ── 別名で保存 ─────────────────────────────────────────────
  // 1 件なら名前を入れる画面を出す（既定は「元の名前.mp4」）。2 件以上は既定の名前でまとめて保存する（ユーザーと決めた）
  var saveAsIds = [];
  function defaultName(id) {
    var r = state.byId[id];
    return r ? String(r.filename).replace(/\.[^.]*$/, '') + '.mp4' : '';
  }

  function openSaveAs(ids) {
    if (ids.length === 0) return;
    if (ids.length > 1) {
      confirmThen(t('videoConvert.saveAs.confirmMany', { count: ids.length }), function () { doSaveAs(ids, {}); });
      return;
    }
    saveAsIds = ids;
    var r = state.byId[ids[0]];
    $('vc-saveas-lead').textContent = t('videoConvert.saveAs.lead', { name: r ? r.filename : '' });
    $('vc-saveas-name').value = defaultName(ids[0]);
    $('vc-saveas-error').hidden = true;
    $('vc-saveas-dialog').hidden = false;
    var input = $('vc-saveas-name');
    input.focus();
    // 拡張子の前までを選んでおく（名前だけ打ち替えやすいように）
    var dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  }

  function closeSaveAs() {
    $('vc-saveas-dialog').hidden = true;
    saveAsIds = [];
  }

  async function doSaveAs(ids, names) {
    setLoading(t('videoConvert.saveAs.saving', { count: ids.length }), null);
    try {
      var res = await wcPage.call('videoConvert.saveAs', { mediaIds: ids, names: names });
      var failed = res.results.filter(function (x) { return !x.ok; });
      await reload();
      setStatus(failed.length === 0
        ? t('videoConvert.saveAs.done', { count: res.results.length })
        : t('videoConvert.saveAs.partly', { ok: res.results.length - failed.length, failed: failed.length }));
      return res;
    } finally {
      setLoading(null);
    }
  }

  async function submitSaveAs() {
    var id = saveAsIds[0];
    var name = $('vc-saveas-name').value.trim();
    if (!id) return;
    if (!name) { $('vc-saveas-error').textContent = t('videoConvert.replaceError.name'); $('vc-saveas-error').hidden = false; return; }
    var names = {};
    names[id] = name;
    var res = await doSaveAs([id], names);
    var r = res && res.results[0];
    if (r && !r.ok) {
      // 名前が使えない・同じ名前があるときは、画面を開いたまま理由を出す（名前を直せるように）
      $('vc-saveas-error').textContent = r.error;
      $('vc-saveas-error').hidden = false;
      return;
    }
    closeSaveAs();
    closePreview();
  }

  // 変換したものを確かめ直す（T300）。結果は 'item' の知らせで届く
  async function reverify(id) {
    await wcPage.call('videoConvert.verify', { mediaIds: [id] });
    await reload();
  }

  async function discard(ids) {
    closePreview();
    await wcPage.call('videoConvert.discard', { mediaIds: ids });
    await reload();
  }

  // ── 除外 ─────────────────────────────────────────────────
  async function exclude(ids) {
    if (ids.length === 0) return;
    await wcPage.call('videoConvert.exclude', { mediaIds: ids });
    ids.forEach(dropRow);
    render();
    await loadExcluded();
    setStatus(t('videoConvert.excluded.done', { count: ids.length }));
  }

  async function unexclude(ids) {
    if (ids.length === 0) return;
    var res = await wcPage.call('videoConvert.unexclude', { mediaIds: ids });
    res.rows.forEach(upsert);
    ids.forEach(function (id) { delete state.exChecked[id]; });
    render();
    await loadExcluded();
    setStatus(t('videoConvert.excluded.undone', { count: ids.length }));
  }

  async function loadExcluded() {
    state.excluded = await wcPage.call('videoConvert.excludedList', {});
    renderExcluded();
  }

  function formatDate(value) {
    var d = new Date(value);
    return isNaN(d.getTime()) ? String(value || '') : d.toLocaleString(wcPage.locale);
  }

  function renderExcluded() {
    $('vc-count-excluded').textContent = String(state.excluded.length);
    $('vc-ex-rows').innerHTML = state.excluded.map(function (x) {
      return '<tr data-id="' + esc(x.id) + '" class="vc-row' + (state.exChecked[x.id] ? ' vc-row--checked' : '') + '">' +
        '<td class="vc-col-check"><input type="checkbox" data-excheck="' + esc(x.id) + '"' + (state.exChecked[x.id] ? ' checked' : '') + ' /></td>' +
        '<td class="vc-col-thumb"><img loading="lazy" src="' + esc(wcPage.thumbUrl(x.id)) + '" alt="" /></td>' +
        '<td class="vc-file"><div class="vc-name">' + esc(x.filename) + '</div><div class="vc-path" title="' + esc(x.path || '') + '">' + esc(x.path || '') + '</div></td>' +
        '<td>' + esc(x.format || '') + '</td>' +
        '<td class="vc-size">' + formatSize(x.size) + '</td>' +
        '<td class="vc-size">' + esc(formatDate(x.excludedAt)) + '</td>' +
        '<td class="vc-col-actions"><button type="button" class="vc-btn vc-btn--small" data-act="unexclude" data-id="' + esc(x.id) + '"' + hintAttr('videoConvert.action.unexclude') + '>' + esc(t('videoConvert.action.unexclude')) + '</button></td>' +
        '</tr>';
    }).join('');
    var empty = $('vc-ex-empty');
    empty.hidden = state.excluded.length > 0;
    empty.textContent = t('videoConvert.excluded.empty');
    var ids = state.excluded.map(function (x) { return x.id; });
    $('vc-unexclude').disabled = !ids.some(function (id) { return state.exChecked[id]; });
    $('vc-ex-check-all').checked = ids.length > 0 && ids.every(function (id) { return state.exChecked[id]; });
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.vc-tab').forEach(function (b) {
      var on = b.getAttribute('data-tab') === tab;
      b.classList.toggle('vc-tab--active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('vc-controls-list').hidden = tab !== 'list';
    $('vc-pane-list').hidden = tab !== 'list';
    $('vc-controls-excluded').hidden = tab !== 'excluded';
    $('vc-pane-excluded').hidden = tab !== 'excluded';
    if (tab === 'excluded') {
      setStatus('');
      loadExcluded();
    } else {
      render();
    }
  }

  // 詳細の名前のコピー・場所を開く（T304）。どちらもページからはできないので、コアのページの口に頼む
  // 済んだことは押した名前の横に少しの間出す（上の件数の欄は、行が描き直されるたびに件数で上書きされて見えない）
  async function copyName(id, btn) {
    var info = state.info[id];
    if (!info) return;
    try {
      await wcPage.clipboard.writeText(info.filename);
      btn.setAttribute('data-copied', t('videoConvert.detail.copied'));
      clearTimeout(btn._copiedTimer);
      btn._copiedTimer = setTimeout(function () { btn.removeAttribute('data-copied'); }, 1500);
    } catch (e) {
      setStatus(t('videoConvert.detail.copyFailed', { error: String(e && e.message || e) }));
    }
  }

  async function reveal(id) {
    try {
      await wcPage.revealMedia(id);
    } catch (e) {
      setStatus(t('videoConvert.detail.revealFailed', { error: String(e && e.message || e) }));
    }
  }

  // コアのビューアーの設定（音量・刻み。ユーザーから。以前は音量が 100% で、刻みも決まっていなかった）
  var viewerSettings = { initialVolume: 0.2, volumeStep: 0.05, seekStepSec: 5 };
  var volumeReady = false; // 開いたときの音量を当てる前の volumechange は保存しない

  async function openPreview(id) {
    var r = state.byId[id];
    if (!r) return;
    state.previewId = id;
    $('vc-preview-title').textContent = r.filename + ' → MP4';
    var v = $('vc-preview-video');
    try {
      viewerSettings = await wcPage.viewer.getSettings();
    } catch (e) { /* 読めなければ前の値のまま */ }
    volumeReady = false;
    v.volume = viewerSettings.initialVolume;
    v.muted = false;
    volumeReady = true;
    // 作り直したときに前の中身が出ないよう、作った時刻を付ける
    v.src = wcPage.thumbUrl(id) + '/file/' + OUT_NAME + '?v=' + encodeURIComponent(r.convertedAt || '');
    $('vc-preview').hidden = false;
    v.focus();
    v.play().catch(function () { /* 自動再生できなければ手で */ });
  }

  function togglePlay() {
    var v = $('vc-preview-video');
    if (v.paused) v.play().catch(function () {}); else v.pause();
  }

  // 全画面にするのは映像と音量の表示を入れた枠（映像だけを全画面にすると音量の表示が見えない）
  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(function () {});
    } else {
      $('vc-preview-stage').requestFullscreen().catch(function () { /* 許されていなければ何もしない */ });
    }
  }

  function seekBy(sec) {
    var v = $('vc-preview-video');
    if (!isFinite(v.duration)) return;
    v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + sec));
  }

  var volumeToastTimer = null;
  function volumeBy(delta) {
    var v = $('vc-preview-video');
    v.muted = false;
    v.volume = Math.max(0, Math.min(1, Math.round((v.volume + delta) * 100) / 100));
    // 今の音量を映像の上に一瞬出す（コアのビューアーと同じ。ホイールでは操作部の音量の表示が出ないため）
    var toast = $('vc-preview-volume');
    toast.textContent = t('videoConvert.preview.volume', { pct: Math.round(v.volume * 100) });
    toast.hidden = false;
    clearTimeout(volumeToastTimer);
    volumeToastTimer = setTimeout(function () { toast.hidden = true; }, 900);
  }

  function closePreview() {
    if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
    var v = $('vc-preview-video');
    v.pause();
    v.removeAttribute('src');
    v.load();
    $('vc-preview').hidden = true;
    state.previewId = null;
  }

  async function reload() {
    var res = await wcPage.call('videoConvert.list', {});
    state.rows = [];
    state.byId = {};
    res.rows.forEach(upsert);
    render();
  }


  async function loadStatus() {
    try {
      state.status = await wcPage.call('videoConvert.status', {});
      renderEncoder();
    } catch (e) { /* 出せなくても一覧は使える */ }
  }

  // ── イベント ─────────────────────────────────────────────────
  function bind() {
    // 表の見出しを上のバーのすぐ下に固定する（T304）。上のバーはボタンの折り返し・タブの切り替えで高さが変わるので、測って CSS 変数に入れる
    var head = document.querySelector('.vc-head');
    if (head) {
      var syncHeadHeight = function () { document.documentElement.style.setProperty('--vc-head-h', head.offsetHeight + 'px'); };
      syncHeadHeight();
      new ResizeObserver(syncHeadHeight).observe(head);
    }
    $('vc-scan').addEventListener('click', scan);
    $('vc-scan-stop').addEventListener('click', function () { state.stopRequested = true; });
    $('vc-convert').addEventListener('click', function () { convert(checkedIds(['candidate', 'failed'])); });
    $('vc-replace').addEventListener('click', function () { replace(checkedIds(['converted'])); });
    $('vc-saveas').addEventListener('click', function () { openSaveAs(checkedIds(['converted'])); });
    $('vc-preview-saveas').addEventListener('click', function () { if (state.previewId) openSaveAs([state.previewId]); });
    $('vc-saveas-ok').addEventListener('click', submitSaveAs);
    $('vc-saveas-cancel').addEventListener('click', closeSaveAs);
    $('vc-saveas-name').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitSaveAs(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSaveAs(); }
    });
    $('vc-cancel').addEventListener('click', function () { cancel(checkedIds(['queued', 'converting'])); });
    $('vc-filter-format').addEventListener('change', function (e) { state.filterFormat = e.target.value; render(); });
    $('vc-filter-state').addEventListener('change', function (e) { state.filterState = e.target.value; render(); });
    $('vc-exclude').addEventListener('click', function () { exclude(checkedIds(['candidate', 'failed', 'converted'])); });
    $('vc-unexclude').addEventListener('click', function () {
      unexclude(state.excluded.filter(function (x) { return state.exChecked[x.id]; }).map(function (x) { return x.id; }));
    });
    document.querySelectorAll('.vc-tab').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
    });
    $('vc-ex-check-all').addEventListener('change', function (e) {
      state.excluded.forEach(function (x) { state.exChecked[x.id] = e.target.checked; });
      renderExcluded();
    });
    $('vc-ex-rows').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act="unexclude"]');
      if (btn) { unexclude([btn.getAttribute('data-id')]); return; }
      var tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      var id = tr.getAttribute('data-id');
      // Shift+クリックは起点からの範囲選択（T303。候補の一覧と同じ。付けるだけ・起点は動かさない）。
      // 描き直すので、チェックボックスでブラウザが押す前の値に戻しても、新しい要素には効かない
      if (e.shiftKey && state.exAnchorId) {
        var exIds = state.excluded.map(function (x) { return x.id; });
        var a = exIds.indexOf(state.exAnchorId);
        var b = exIds.indexOf(id);
        if (a >= 0 && b >= 0) {
          if (e.target.closest('input')) e.preventDefault();
          for (var i = Math.min(a, b); i <= Math.max(a, b); i++) state.exChecked[exIds[i]] = true;
          renderExcluded();
          return;
        }
      }
      state.exAnchorId = id;
      // チェックボックスそのものを押したときは、ブラウザが付け外しした値に合わせる
      var cb = tr.querySelector('input[data-excheck]');
      state.exChecked[id] = e.target === cb ? cb.checked : !state.exChecked[id];
      renderExcluded();
    });
    $('vc-check-all').addEventListener('change', function (e) {
      visibleRows().forEach(function (r) { state.checked[r.id] = e.target.checked; });
      render();
    });
    $('vc-confirm-ok').addEventListener('click', function () {
      $('vc-confirm').hidden = true;
      var fn = state.pendingConfirm;
      state.pendingConfirm = null;
      if (fn) fn();
    });
    $('vc-confirm-cancel').addEventListener('click', function () {
      $('vc-confirm').hidden = true;
      state.pendingConfirm = null;
    });
    $('vc-preview-close').addEventListener('click', closePreview);
    $('vc-preview').addEventListener('click', function (e) { if (e.target === $('vc-preview')) closePreview(); });
    $('vc-preview-replace').addEventListener('click', function () { if (state.previewId) replace([state.previewId]); });
    $('vc-preview-discard').addEventListener('click', function () { if (state.previewId) discard([state.previewId]); });
    // 「確認」の画面のキー: コアのビューアーと同じ（Space 再生 / 一時停止・← → シーク・↑ ↓ 音量・Esc 閉じる）
    document.addEventListener('keydown', function (e) {
      if ($('vc-preview').hidden || !$('vc-saveas-dialog').hidden) return;
      if (e.target && e.target.closest && e.target.closest('button, input')) return;
      if (e.key === 'Escape') { closePreview(); }
      else if (e.key === ' ') { togglePlay(); }
      else if (e.key === 'ArrowLeft') { seekBy(-viewerSettings.seekStepSec); }
      else if (e.key === 'ArrowRight') { seekBy(viewerSettings.seekStepSec); }
      else if (e.key === 'ArrowUp') { volumeBy(viewerSettings.volumeStep); }
      else if (e.key === 'ArrowDown') { volumeBy(-viewerSettings.volumeStep); }
      else if (e.key === 'f' || e.key === 'F') { toggleFullscreen(); }
      else return;
      e.preventDefault();
    });
    var pv = $('vc-preview-video');
    // 映像のクリックで一時停止 / 再生、ダブルクリックで全画面（ユーザーから。コアのビューアーと同じ）。
    // クリックは少し待ってから一時停止にし、その間に 2 回目が来たらダブルクリックとして取り消す（全画面にするたびに止まらないように）。
    // 下の操作部のクリックは、ブラウザの操作部に任せる
    var clickTimer = null;
    var onControls = function (e) { return e.clientY > pv.getBoundingClientRect().bottom - 48; };
    pv.addEventListener('click', function (e) {
      if (onControls(e)) return;
      e.preventDefault();
      clearTimeout(clickTimer);
      clickTimer = setTimeout(togglePlay, 220);
    });
    pv.addEventListener('dblclick', function (e) {
      if (onControls(e)) return;
      e.preventDefault();
      clearTimeout(clickTimer);
      toggleFullscreen();
    });
    // 「確認」の画面の中のホイールで音量を上げ下げする（ユーザーから。上で大きく・下で小さく。刻みはビューアーの設定）。
    // passive: false にしないと preventDefault が効かず、裏の一覧がスクロールする
    $('vc-preview').addEventListener('wheel', function (e) {
      if (e.deltaY === 0) return;
      e.preventDefault();
      volumeBy(e.deltaY < 0 ? viewerSettings.volumeStep : -viewerSettings.volumeStep);
    }, { passive: false });
    // 音量を変えたら「前回の音量」としてビューアーと共有する（「前回を引き継ぐ」の設定で使われる）
    pv.addEventListener('volumechange', function () {
      if (!volumeReady || pv.muted) return;
      wcPage.viewer.saveVolume(pv.volume).catch(function () {});
    });

    // 起点から押した行までにチェックを付ける（T303。ユーザーから）。範囲は画面に並んでいる順で取る（絞り込み・並びのとおり）。
    // 付けるだけで外さない・起点は動かさない（エクスプローラーと同じ。続けて Shift+クリックすると起点から選び直せる）。
    // 起点が見えていない（絞り込みで隠れた・行が消えた）ときは false を返し、ふつうのクリックとして扱う
    function selectRange(fromId, toId) {
      var trs = Array.prototype.slice.call($('vc-rows').querySelectorAll('tr.vc-row[data-id]'));
      var ids = trs.map(function (tr) { return tr.getAttribute('data-id'); });
      var a = ids.indexOf(fromId);
      var b = ids.indexOf(toId);
      if (a < 0 || b < 0) return false;
      var lo = Math.min(a, b);
      var hi = Math.max(a, b);
      for (var i = lo; i <= hi; i++) {
        state.checked[ids[i]] = true;
        trs[i].classList.add('vc-row--checked');
        var cb = trs[i].querySelector('input[data-check]');
        if (cb) cb.checked = true;
      }
      updateButtons();
      return true;
    }
    // Shift+クリックで行の文字が選ばれないようにする（範囲選択のときに文字が青く選ばれて見づらい）
    var noShiftTextSelect = function (e) {
      if (e.shiftKey && e.target.closest('tr.vc-row') && !e.target.closest('button')) e.preventDefault();
    };
    $('vc-rows').addEventListener('mousedown', noShiftTextSelect);
    $('vc-ex-rows').addEventListener('mousedown', noShiftTextSelect);
    $('vc-rows').addEventListener('change', function (e) {
      var id = e.target.getAttribute && e.target.getAttribute('data-check');
      if (!id) return;
      state.anchorId = id;
      state.checked[id] = e.target.checked;
      var row = e.target.closest('tr[data-id]');
      if (row) row.classList.toggle('vc-row--checked', e.target.checked);
      updateButtons();
    });
    $('vc-rows').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (btn) {
        var id = btn.getAttribute('data-id');
        var act = btn.getAttribute('data-act');
        if (act === 'convert') convert([id]);
        else if (act === 'cancel') cancel([id]);
        else if (act === 'preview') openPreview(id);
        else if (act === 'replace') replace([id]);
        else if (act === 'discard') discard([id]);
        else if (act === 'exclude') exclude([id]);
        else if (act === 'detail') toggleDetail(id);
        else if (act === 'saveas') openSaveAs([id]);
        else if (act === 'verify') reverify(id);
        else if (act === 'copy-name') copyName(id, btn);
        else if (act === 'reveal') reveal(id);
        return;
      }
      var tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      var id = tr.getAttribute('data-id');
      // Shift+クリックは起点からの範囲選択（チェックボックスを押したときも。ブラウザが付け外しする前に止める）
      // 起点そのものを Shift+クリックしたときも範囲（1 行だけ）として付ける（ふつうのクリックとして外さない）
      if (e.shiftKey && state.anchorId && selectRange(state.anchorId, id)) {
        var input = e.target.closest('input');
        if (input) {
          // 止めると change は来ないが、ブラウザがこのあと押す前の値に戻すので、戻ったあとで付け直す
          e.preventDefault();
          setTimeout(function () { input.checked = !!state.checked[id]; }, 0);
        }
        return;
      }
      // チェックボックスそのものは change で扱う
      if (e.target.closest('input')) return;
      // 行のクリックはチェックの付け外し（ユーザーから。詳しい情報は「詳細」で行の下に出す）
      state.anchorId = id;
      state.checked[id] = !state.checked[id];
      var cb = tr.querySelector('input[data-check]');
      if (cb) cb.checked = state.checked[id];
      tr.classList.toggle('vc-row--checked', !!state.checked[id]);
      updateButtons();
    });
    $('vc-rows').addEventListener('dblclick', function (e) {
      var tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      var r = state.byId[tr.getAttribute('data-id')];
      if (r && r.state === 'converted') openPreview(r.id);
    });

    wcPage.on('item', function (row) {
      // 別名で保存したものは隠す（T301）
      if (row.state === 'savedAs' || row.state === 'replaced') { dropRow(row.id); render(); return; }
      upsert(row); renderRow(row.id);
    });
    // 置き換え・別名で保存が済んだ行は消す（T301）
    wcPage.on('removed', function (p) { if (p && p.id) { dropRow(p.id); render(); } });
    wcPage.on('progress', function (p) {
      var r = state.byId[p.id];
      if (!r) return;
      r.progress = p.progress;
      r.speed = p.speed;
      r.state = 'converting';
      renderRow(p.id);
    });
    wcPage.on('settings', function () { loadStatus(); });
    $('vc-set-quality').addEventListener('change', function (e) { saveSettings({ quality: e.target.value }); });
    $('vc-set-encoder').addEventListener('change', function (e) { saveSettings({ encoder: e.target.value }); });
    $('vc-set-auto').addEventListener('change', function (e) { saveSettings({ autoConvert: e.target.checked }); });
    $('vc-c-rate').addEventListener('change', function (e) { saveCustom({ custom_rate: e.target.value }); });
    $('vc-c-quality').addEventListener('change', function (e) { var p = {}; p[e.target.getAttribute('data-key')] = Number(e.target.value); saveCustom(p); });
    $('vc-c-bitrate').addEventListener('change', function (e) { saveCustom({ custom_bitrate_kbps: Number(e.target.value) }); });
    $('vc-c-speed').addEventListener('change', function (e) { var p = {}; p[e.target.getAttribute('data-key')] = e.target.value; saveCustom(p); });
    $('vc-c-audio').addEventListener('change', function (e) { saveCustom({ custom_audio_kbps: Number(e.target.value) }); });
    $('vc-c-maxh').addEventListener('change', function (e) { saveCustom({ custom_max_height: Number(e.target.value) }); });
    $('vc-redetect').addEventListener('click', async function () {
      $('vc-redetect').disabled = true;
      try {
        await wcPage.call('videoConvert.redetectEncoders', {});
        await loadStatus();
      } finally {
        $('vc-redetect').disabled = false;
      }
    });
  }

  applyI18n();
  bind();
  loadStatus();
  loadExcluded();
  reload().then(function () {
    if (state.rows.length === 0) setStatus(t('videoConvert.empty.never'));
  });
})();
