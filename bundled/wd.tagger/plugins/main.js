// wd.tagger (JS): ai-tagger（T127）向けの tagger:wd.* プロバイダー（T128）。
//
// 推論・ダウンロードは同じ Extension の Native バイナリ（native/、bin/windows/plugin.exe）が行い、
// この JS 側は「設定（モデル・スレッド数・自動ダウンロード）を読んで Native に渡す」「契約（api-reference §2.9）の
// 形に整える」「通知の文言を i18n する」だけを担当する。Native へは app.native.call（T128 で追加）で呼ぶ。
//
//   tagger:wd.info()        → { id, label, ready, models, defaultThresholds }
//   tagger:wd.tag(params)   → { tags, caption?, model }（Native の wd/tag をそのまま。未ダウンロードならダウンロードを
//                              始めてエラーを投げる。完了は Native が notify.post で知らせる）
//   wd.tagger.models()      → 設定「使用するモデル」の選択肢（ダウンロード済み / サイズを label に出す）

var TAGGER_ID = 'wd';
var TAG_TIMEOUT_MS = 180000;        // モデル読み込み（初回 数秒〜十数秒）+ 推論
var notifiedDownload = {};          // モデル ID → 開始通知を出したか（連打で通知を増やさない）

function t(key, params) {
  var s = app.i18n.t(key);
  if (params) {
    Object.keys(params).forEach(function (k) {
      s = s.replace('{' + k + '}', String(params[k]));
    });
  }
  return s;
}

function setting(key, fallback) {
  var v = app.settings.get(key);
  return v == null || v === '' ? fallback : v;
}

function num(v, fallback) {
  var n = typeof v === 'number' ? v : parseFloat(String(v));
  return isNaN(n) ? fallback : n;
}

function bool(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  return String(v) === 'true' || String(v) === '1';
}

function mb(bytes) {
  return Math.round(num(bytes, 0) / 1000000);
}

function locale() {
  try {
    return app.i18n.locale() || 'ja';
  } catch (e) {
    return 'ja';
  }
}

function status() {
  return app.native.call('wd/models', {}, { timeoutMs: 15000 }) || { models: [], runtime: {} };
}

function selectedModel(st) {
  var id = String(setting('model', ''));
  var models = st && st.models ? st.models : [];
  for (var i = 0; i < models.length; i++) {
    if (models[i].id === id) return id;
  }
  return (st && st.defaultModel) || 'wd-vit-tagger-v3';
}

function modelLabel(m) {
  if (m.downloaded) return m.label + ' ' + t('wdTagger.model.downloaded');
  if (m.download && m.download.state === 'running') {
    var pct = m.download.total > 0 ? Math.floor(m.download.done * 100 / m.download.total) : 0;
    return m.label + ' ' + t('wdTagger.model.downloading', { pct: pct });
  }
  return m.label + ' ' + t('wdTagger.model.notDownloaded', { mb: mb(m.sizeBytes) });
}

// Native のエラー応答は "RPC エラー: {"code":-32001,"message":"downloading: <文言>"}" の形で届く
// （コアはエラーオブジェクトの JSON をそのまま文字列にする）。message の先頭の機械判定用の接頭辞
// （downloading / not_downloaded / download_failed）を code として取り出し、文言だけにする
function parseNativeError(e) {
  var raw = String(e && e.message ? e.message : e).replace(/^RPC エラー: /, '');
  var m = raw;
  if (raw.charAt(0) === '{') {
    try {
      var obj = JSON.parse(raw);
      if (obj && obj.message != null) m = String(obj.message);
    } catch (err) {
      m = raw;
    }
  }
  var code = (m.match(/^([a-z_]+): /) || [])[1] || '';
  return { code: code, message: code ? m.slice(code.length + 2) : m };
}

function startDownload(modelId, reason) {
  var r = app.native.call('wd/download', { model: modelId, locale: locale() }, { timeoutMs: 15000 }) || {};
  if (r.started && !notifiedDownload[modelId]) {
    notifiedDownload[modelId] = true;
    var m = (r.models || []).filter(function (x) { return x.id === modelId; })[0] || { label: modelId, sizeBytes: 0 };
    var runtime = r.runtime && !r.runtime.downloaded ? t('wdTagger.download.runtime', { version: r.runtime.version || '' }) : '';
    app.notify.post({
      type: 'info',
      title: t('wdTagger.download.title', { label: m.label }),
      body: t('wdTagger.download.body', { mb: mb(m.sizeBytes), runtime: runtime, reason: reason || '' }),
    });
  }
  return r;
}

// ── provides ───────────────────────────────────────────────────────────

app.ext.provide('tagger:' + TAGGER_ID + '.info', function () {
  var st;
  try {
    st = status();
  } catch (e) {
    return { id: TAGGER_ID, label: t('wdTagger.label'), ready: false, models: [], defaultThresholds: { general: 0.35, character: 0.85 }, error: String(e && e.message || e) };
  }
  var selected = selectedModel(st);
  return {
    id: TAGGER_ID,
    label: t('wdTagger.label'),
    ready: true,
    models: (st.models || []).map(function (m) {
      return { id: m.id, label: modelLabel(m), downloaded: !!m.downloaded, selected: m.id === selected };
    }),
    defaultModel: selected,
    defaultThresholds: { general: 0.35, character: 0.85 },
    runtime: st.runtime || {},
  };
});

app.ext.provide('tagger:' + TAGGER_ID + '.tag', function (params) {
  params = params || {};
  if (!params.imagePath) throw new Error('imagePath が必要です');
  var st = status();
  var modelId = params.model && String(params.model) ? String(params.model) : selectedModel(st);
  var req = {
    imagePath: String(params.imagePath),
    model: modelId,
    thresholds: params.thresholds || undefined,
    threads: Math.max(0, Math.floor(num(setting('threads', 0), 0))),
    autoDownload: bool(setting('auto_download', true), true),
    locale: locale(),
  };
  try {
    var r = app.native.call('wd/tag', req, { timeoutMs: TAG_TIMEOUT_MS }) || {};
    return { tags: r.tags || [], model: r.model || modelId, inferMs: r.inferMs, loadMs: r.loadMs };
  } catch (e) {
    var pe = parseNativeError(e);
    if (pe.code === 'downloading') {
      // Native がダウンロードを始めた（または進行中）。開始通知は 1 回だけ
      if (!notifiedDownload[modelId]) {
        notifiedDownload[modelId] = true;
        var m = (st.models || []).filter(function (x) { return x.id === modelId; })[0] || { label: modelId, sizeBytes: 0 };
        var runtime = st.runtime && !st.runtime.downloaded ? t('wdTagger.download.runtime', { version: st.runtime.version || '' }) : '';
        app.notify.post({
          type: 'info',
          title: t('wdTagger.download.title', { label: m.label }),
          body: t('wdTagger.download.body', { mb: mb(m.sizeBytes), runtime: runtime, reason: '' }),
        });
      }
    }
    throw new Error(pe.message);
  }
});

app.ext.provide('wd.tagger.models', function () {
  var st = status();
  return {
    models: (st.models || []).map(function (m) {
      return { id: m.id, label: modelLabel(m), downloaded: !!m.downloaded, sizeBytes: m.sizeBytes };
    }),
    runtime: st.runtime || {},
    dataDir: st.dataDir || '',
  };
});

// 設定でモデルを選び直したら（自動ダウンロード ON のとき）その場でダウンロードを始める。
// 右クリックの初回実行まで待たなくてよいように
app.hooks.register('settings-changed', function () {
  if (!bool(setting('auto_download', true), true)) return;
  var st;
  try {
    st = status();
  } catch (e) {
    return;
  }
  var id = selectedModel(st);
  var m = (st.models || []).filter(function (x) { return x.id === id; })[0];
  if (!m || m.downloaded) return;
  if (m.download && m.download.state === 'running') return;
  startDownload(id, t('wdTagger.download.reasonSettings'));
});
