// Web ブックマーク登録 Extension — IconRail に登録ボタンを追加する
// ダイアログは Vue 側 WebBookmarkDialog.vue が担当し、wc:open-web-bookmark-dialog イベントで開く

// ── i18n ──────────────────────────────────────────────────────
app.i18n.registerLocale('ja', {
  'webBookmark.navTooltip': 'Webブックマークを登録',
  'webBookmark.refreshLabel': 'メタデータを再取得',
});
app.i18n.registerLocale('en', {
  'webBookmark.navTooltip': 'Register Web Bookmark',
  'webBookmark.refreshLabel': 'Refresh Metadata',
});

app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: 'web-bookmark',
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    tooltip: app.i18n.t('webBookmark.navTooltip'),
    invoke: 'web_bookmark_open_dialog',
  });
  // 右クリック「メタデータを再取得」を Web ブックマークにも出す（画像は meta-image が出している）。
  // 押すと media-indexed が来て、下の処理がタイトル・サムネイルを、そのサイトの Adapter が自分の情報
  // （YouTube の再生数など）を取り直す。Adapter の無いサイトはタイトル・サムネイルだけ（T191）
  app.ui.addContextMenuItem({
    label: app.i18n.t('webBookmark.refreshLabel'),
    actionHook: '__core:refresh-metadata',
    mediaType: 'web_bookmark',
    sortOrder: 10,
  });
});

// 再スキャン時に Web ブックマークの OGP（タイトル・サムネ）を再取得する
app.hooks.register('media-indexed', async function (payload) {
  if (payload.mediaType !== 'web_bookmark') return;
  await app.webBookmark.refetchMeta(payload.mediaId);
});
