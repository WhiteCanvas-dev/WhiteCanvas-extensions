// ニコニコ Adapter — web-video にサイト情報を登録する

var NICO_ICON = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">'
  + '<rect width="24" height="24" rx="4" fill="#252525"/>'
  + '<text x="12" y="17" font-size="13" font-weight="bold" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif">N</text>'
  + '</svg>';

app.hooks.register('app-started', function () {
  app.webBookmark.registerSite({
    pattern: 'nicovideo.jp',
    name: 'ニコニコ動画',
    svgIcon: NICO_ICON,
  });
  app.webBookmark.registerSite({
    pattern: 'nico.ms',
    name: 'ニコニコ動画',
    svgIcon: NICO_ICON,
  });
});

app.hooks.register('web-bookmark:registered', function (payload) {
  if (!payload.sourceUrl) return;
  var isNico = /nicovideo\.jp\/watch\/|nico\.ms\//.test(payload.sourceUrl);
  if (!isNico) return;
  app.metadata.set(payload.mediaId, '_web_content_type', 'video');
  console.log('[niconico.adapter] registered: ' + payload.mediaId);
});
