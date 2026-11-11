var IMAGE_EXT_RE = /^(jpg|jpeg|png|gif|webp|avif|bmp)$/;

app.hooks.register('web-bookmark:registered', function (payload) {
  var url = payload.sourceUrl || '';
  var clean = url.split('?')[0].split('#')[0];
  var ext = clean.split('.').pop().toLowerCase();
  if (!IMAGE_EXT_RE.test(ext)) return;

  app.metadata.set(payload.mediaId, '_web_content_type', 'image');

  try {
    app.thumb.generateFromUrl(payload.mediaId, url);
  } catch (e) {
    console.warn('[web-image.adapter] サムネイル生成失敗: ' + e);
  }
});
