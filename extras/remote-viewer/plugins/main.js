// remote-viewer: ライブラリをブラウザから見られるようにする Extension の JS 側（T184。仕様は
// docs/設計書/EXTENSIONS-other.md の `remote-viewer`）。
//
// 役割の分け方:
//   - この JS（QuickJS）: 設定の保存（app.storage）・ナビ項目・専用タブ（pages/）向けの provides。
//     設定は Native に渡して待ち受けを始め直す（app.native.call('server/apply')）
//   - native/（Rust。bin/windows/plugin.exe）: 待ち受け・ログイン・配信。ブラウザの画面（web/）も配る
//   - pages/（本体のタブの中の sandbox iframe）: 状態・QR コード・設定・ログイン中の機器の表示と操作だけ。
//     処理は wcPage.call でここの provides を呼んで頼む

var CONFIG_KEY = 'config';

// Native の config.rs と同じ既定（ここで埋めてから渡す）
var DEFAULTS = {
  enabled: false,
  lan: false,
  port: 38452,
  allowWrite: true,
  sessionDays: 30,
  maxEdge: 4096,
  libraryIds: [],
  excludeTags: [],
  // 動画を PC で変換して配る（T241）
  transcode: 'unsupported',
  transcodeMaxHeight: 1080,
  transcodeQuality: 'standard',
  transcodeEncoder: 'auto',
  transcodeCacheGb: 10,
};
var TRANSCODE_HEIGHTS = [0, 480, 720, 1080, 1440, 2160];

function t(key, params) {
  var s = app.i18n.t(key);
  if (params) {
    Object.keys(params).forEach(function (k) {
      s = s.split('{' + k + '}').join(String(params[k]));
    });
  }
  return s;
}

function loadConfig() {
  var raw = app.storage.get(CONFIG_KEY);
  var saved = {};
  try {
    saved = raw ? JSON.parse(raw) : {};
  } catch (e) {
    saved = {};
  }
  var c = {};
  Object.keys(DEFAULTS).forEach(function (k) {
    c[k] = saved[k] === undefined ? DEFAULTS[k] : saved[k];
  });
  return c;
}

// ページから受け取った設定を、型と範囲をそろえてから保存する
function sanitize(input) {
  var c = loadConfig();
  var src = input || {};
  function int(v, min, max, def) {
    var n = Math.floor(Number(v));
    return isFinite(n) && n >= min && n <= max ? n : def;
  }
  function strings(v) {
    return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && x.trim() !== ''; }).map(function (x) { return x.trim(); }) : [];
  }
  if ('enabled' in src) c.enabled = !!src.enabled;
  if ('lan' in src) c.lan = !!src.lan;
  if ('allowWrite' in src) c.allowWrite = !!src.allowWrite;
  if ('port' in src) c.port = int(src.port, 1024, 65535, DEFAULTS.port);
  if ('sessionDays' in src) c.sessionDays = int(src.sessionDays, 0, 3650, DEFAULTS.sessionDays);
  if ('maxEdge' in src) c.maxEdge = int(src.maxEdge, 256, 16384, DEFAULTS.maxEdge);
  if ('libraryIds' in src) c.libraryIds = strings(src.libraryIds);
  if ('excludeTags' in src) c.excludeTags = strings(src.excludeTags);
  if ('transcode' in src) c.transcode = src.transcode === 'all' ? 'all' : 'unsupported';
  if ('transcodeMaxHeight' in src) {
    var h = Math.floor(Number(src.transcodeMaxHeight));
    c.transcodeMaxHeight = TRANSCODE_HEIGHTS.indexOf(h) >= 0 ? h : DEFAULTS.transcodeMaxHeight;
  }
  if ('transcodeQuality' in src) c.transcodeQuality = ['high', 'standard', 'low'].indexOf(src.transcodeQuality) >= 0 ? src.transcodeQuality : DEFAULTS.transcodeQuality;
  if ('transcodeEncoder' in src) c.transcodeEncoder = typeof src.transcodeEncoder === 'string' && src.transcodeEncoder ? src.transcodeEncoder : 'auto';
  if ('transcodeCacheGb' in src) c.transcodeCacheGb = int(src.transcodeCacheGb, 1, 1000, DEFAULTS.transcodeCacheGb);
  return c;
}

function native(method, params) {
  return app.native.call(method, params || {}, { timeoutMs: 30000 });
}

function apply(config) {
  return native('server/apply', { config: config });
}

// 待ち受けの失敗（ポートが使われている等）を通知に出す
function notifyError(status) {
  if (!status || !status.error) return;
  var code = String(status.error).split(':')[0];
  var key = 'remoteViewer.error.' + code;
  var body = t(key);
  if (body === key) body = String(status.error);
  app.notify.post({ id: 'server-error', type: 'error', title: t('remoteViewer.notify.errorTitle'), body: body });
}

app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: 'remote-viewer',
    icon:
      '<rect x="2" y="4" width="14" height="10" rx="1.5" stroke="currentColor" stroke-width="1.5" fill="none"/>' +
      '<path d="M6 18h6M9 14v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>' +
      '<rect x="17" y="9" width="5" height="11" rx="1" stroke="currentColor" stroke-width="1.5" fill="none"/>',
    tooltip: t('remoteViewer.nav.tooltip'),
    page: 'main',
  });
  var c = loadConfig();
  if (c.enabled) {
    try {
      notifyError(apply(c));
    } catch (e) {
      app.notify.post({ id: 'server-error', type: 'error', title: t('remoteViewer.notify.errorTitle'), body: String(e && e.message ? e.message : e) });
    }
  }
});

// この PC で使える H.264 のエンコーダー（本体が試して覚えておく。T241）
function encoders(force) {
  try {
    return app.ffmpeg.h264Encoders(force ? { force: true } : {});
  } catch (e) {
    return { available: [], checkedAt: null };
  }
}

// 専用タブに出す状態をまとめて返す
function state() {
  var sources = (app.source.list() || []).map(function (s) {
    return { libraryId: s.library_id, name: s.name, path: s.full_path };
  });
  return {
    config: loadConfig(),
    status: native('server/status'),
    auth: native('auth/status'),
    sessions: native('sessions/list'),
    sources: sources,
    encoders: encoders(false),
  };
}

app.ext.provide('remoteViewer.state', function () {
  return state();
});

app.ext.provide('remoteViewer.saveConfig', function (params) {
  var c = sanitize(params && params.config);
  app.storage.set(CONFIG_KEY, JSON.stringify(c));
  var status = apply(c);
  notifyError(status);
  return state();
});

app.ext.provide('remoteViewer.loginUrl', function (params) {
  return native('server/loginUrl', { url: params && params.url });
});

app.ext.provide('remoteViewer.regenerateToken', function () {
  native('auth/regenerateToken');
  return state();
});

app.ext.provide('remoteViewer.setPassword', function (params) {
  native('auth/setPassword', { password: params && params.password });
  return state();
});

app.ext.provide('remoteViewer.clearPassword', function () {
  native('auth/clearPassword');
  return state();
});

app.ext.provide('remoteViewer.revokeSession', function (params) {
  native('sessions/revoke', { id: params && params.id });
  return state();
});

app.ext.provide('remoteViewer.redetectEncoders', function () {
  encoders(true);
  return state();
});

app.ext.provide('remoteViewer.revokeAll', function () {
  native('sessions/revokeAll');
  return state();
});
