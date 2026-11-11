// quick-flag: rating とは独立したワンボタン評価（positive / negative / 未評価）。
// 生成AI画像の大量選別（negative を一括削除、等）を主目的とするが、
// ラベル・アイコンを設定でカスタマイズできるため good/bad 用途にも使える汎用設計。

var EXT_ID = 'quick-flag';
var META_KEY = 'evaluation';

var currentMediaId = null;
var currentSource = 'panel'; // 'panel'（右パネル） | 'viewer'（ビューアー）

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// 未設定（null）と「空欄で保存」を区別する。空欄はラベル省略（アイコンのみ）の意思表示として扱う。
function settingOr(key, fallback) {
  var v = app.settings.get(key);
  return (v === null || v === undefined) ? fallback : v;
}

function readSettings() {
  return {
    position: app.settings.get('position') || 'bottom-right',
    showPositive: app.settings.get('show_positive') !== false,
    showNegative: app.settings.get('show_negative') !== false,
    positiveLabel: settingOr('positive_label', 'Pick'),
    negativeLabel: settingOr('negative_label', 'Reject'),
    positiveIcon: app.settings.get('positive_icon') || '👍',
    negativeIcon: app.settings.get('negative_icon') || '👎',
  };
}

// ラベルが空欄ならアイコンのみを表示する（プレーンテキスト用。検索サジェストの label 等）。
function iconLabel(icon, label) {
  return label ? icon + ' ' + label : icon;
}

// ボタン HTML 用（icon/label を HTML エスケープしてから iconLabel と同じ組み方をする）。
function btnContent(icon, label) {
  return iconLabel(esc(icon), label ? esc(label) : '');
}

// 現在フォーカス中のメディアの評価状態をプレビューオーバーレイに描画する。
function render(mediaId) {
  if (!mediaId) {
    app.ui.clearPreviewOverlay();
    return;
  }
  var evaluation = app.metadata.get(mediaId, META_KEY);
  var s = readSettings();

  var buttons = '';
  if (s.showPositive) {
    buttons += '<button type="button" class="qf-btn qf-btn--positive' + (evaluation === 'positive' ? ' qf-btn--active' : '') + '" data-action="positive">' +
      btnContent(s.positiveIcon, s.positiveLabel) +
    '</button>';
  }
  if (s.showNegative) {
    buttons += '<button type="button" class="qf-btn qf-btn--negative' + (evaluation === 'negative' ? ' qf-btn--active' : '') + '" data-action="negative">' +
      btnContent(s.negativeIcon, s.negativeLabel) +
    '</button>';
  }
  if (!buttons) {
    app.ui.clearPreviewOverlay();
    return;
  }

  var html =
    '<style>' +
      '.qf-bar{display:flex;gap:4px;}' +
      '.qf-btn{display:flex;align-items:center;gap:3px;padding:3px 7px;border:none;border-radius:5px;' +
        'background:rgba(0,0,0,0.55);color:#fff;font-size:11px;line-height:1.4;cursor:pointer;' +
        'opacity:0.75;transition:opacity .12s,background .12s;}' +
      '.qf-btn:hover{opacity:1;}' +
      '.qf-btn--positive.qf-btn--active{background:#2e9e5b;opacity:1;}' +
      '.qf-btn--negative.qf-btn--active{background:#c0392b;opacity:1;}' +
    '</style>' +
    '<div class="qf-bar">' + buttons + '</div>';
  app.ui.setPreviewOverlay({ position: s.position, html: html });
}

// ビューアーでの表示可否設定（show_in_viewer）を反映しつつ描画する。
function renderForCurrentFocus() {
  if (currentSource === 'viewer' && !app.settings.get('show_in_viewer')) {
    app.ui.clearPreviewOverlay();
    return;
  }
  render(currentMediaId);
}

// 検索バーの eval: オートコンプリート候補を登録する（ラベル・アイコンは設定値に追従）。
function registerSearchSuggestions() {
  var s = readSettings();
  // 候補の表示名は「アイコン + ラベル」。アイコンは必須（設定が空でも既定値にフォールバック済み）、
  // ラベルは空欄なら省略してアイコンのみにする。
  app.search.registerSuggestions('eval', '評価', [
    { value: 'eval:positive', label: iconLabel(s.positiveIcon, s.positiveLabel) },
    { value: 'eval:negative', label: iconLabel(s.negativeIcon, s.negativeLabel) },
  ]);
}

app.hooks.register('app-started', function () {
  registerSearchSuggestions();
});

app.hooks.register('media-focused', function (payload) {
  currentMediaId = (payload && payload.mediaId) || null;
  currentSource = (payload && payload.source) || 'panel';
  renderForCurrentFocus();
});

app.hooks.register('preview-action', function (payload) {
  if (!payload || payload.extensionId !== EXT_ID) return;
  if (!currentMediaId) return;
  if (payload.action !== 'positive' && payload.action !== 'negative') return;

  var cur = app.metadata.get(currentMediaId, META_KEY);
  if (cur === payload.action) {
    // 同じボタンの再押下 → 未評価に戻す
    app.metadata.remove(currentMediaId, META_KEY);
  } else {
    app.metadata.set(currentMediaId, META_KEY, payload.action);
  }
  renderForCurrentFocus();
});

// 設定変更（ラベル・アイコン・表示位置・ビューアー表示可否）を、
// メディア切り替えを待たず即座に反映する。
// settings-changed Hook は自 Extension にのみ届くため extensionId のチェックは不要。
app.settings.onChange(function () {
  renderForCurrentFocus();
  registerSearchSuggestions();
});
