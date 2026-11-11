// sd-launcher: localhost で起動しているツール（Stable Diffusion WebUI 等）を
// URLタブ（iframe）で開くための最小サンプル。app.tabs.openUrl の呼び出し例。

app.i18n.registerLocale('ja', {
  'sdLauncher.menuLabel': 'このツールで開く',
});
app.i18n.registerLocale('en', {
  'sdLauncher.menuLabel': 'Open with this tool',
});

app.hooks.register('app-started', function () {
  app.ui.addContextMenuItem({
    label: app.i18n.t('sdLauncher.menuLabel'),
    actionHook: 'sd-launcher:open',
    group: 'ツール',
    sortOrder: 90,
  });
  // タブバー「+」右クリックの URL 入力ダイアログに候補を出す（コア側の直書き候補を置き換え。T103）
  app.tabs.registerUrlSuggestion({
    label: app.settings.get('tab_title') || 'Stable Diffusion WebUI',
    url: app.settings.get('url') || 'http://localhost:7860',
  });
});

app.hooks.register('sd-launcher:open', function () {
  var url = app.settings.get('url') || 'http://localhost:7860';
  var title = app.settings.get('tab_title') || 'Tool';
  app.tabs.openUrl(url, title);
  return { ok: true };
});
