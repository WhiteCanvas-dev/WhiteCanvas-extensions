var YT_ICON = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">'
  + '<rect width="24" height="24" rx="4" fill="#FF0000"/>'
  + '<path d="M9.5 7.5v9l7-4.5z" fill="#fff"/>'
  + '</svg>';

function fmtViewCount(n) {
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '億回';
  if (n >= 10000)     return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万回';
  return n.toLocaleString() + '回';
}

function extractYoutubeId(url) {
  var m = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/.exec(url || '');
  return m ? m[1] : null;
}

// L サイズサムネ（1280px）の CDN フォールバック候補を提供する。
// OGP の og:image が取得できない、または解像度が低い動画向けに
// YouTube 画像 CDN（i.ytimg.com）の URL を候補として返す。
// コア（thumb.rs）が候補を順に試し、最初にダウンロードできた画像を採用する。
app.hooks.register('web-bookmark:thumbnail-fallback', function (payload) {
  var id = extractYoutubeId(payload && payload.sourceUrl);
  if (!id) return null;
  return {
    candidates: [
      'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg',
      'https://i.ytimg.com/vi/' + id + '/sddefault.jpg',
      'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
    ],
  };
});

app.hooks.register('app-started', function () {
  app.webBookmark.registerSite({ pattern: 'youtube.com', name: 'YouTube', svgIcon: YT_ICON });
  app.webBookmark.registerSite({ pattern: 'youtu.be',    name: 'YouTube', svgIcon: YT_ICON });
});

app.hooks.register('web-bookmark:registered', function (payload) {
  var url = payload.sourceUrl || '';
  if (!/(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/.test(url)) return;
  app.metadata.set(payload.mediaId, '_web_content_type', 'video');

  var thumbSize = app.settings.get('thumb_size') || 480;

  // oEmbed でサイト名・投稿者・タイトルを取得
  try {
    var oembed = app.http.get(
      'https://www.youtube.com/oembed?url=' + encodeURIComponent(url) + '&format=json'
    );
    if (oembed.ok) {
      var data = JSON.parse(oembed.body);
      if (data.provider_name) app.metadata.set(payload.mediaId, 'サイト名', data.provider_name);
      if (data.author_name)   app.metadata.set(payload.mediaId, '投稿者', data.author_name);
      if (data.title)         app.metadata.set(payload.mediaId, 'タイトル', data.title);
    }
  } catch (e) {
    console.error('[youtube.adapter] oEmbed error: ' + e);
  }

  // YouTube ページから概要・再生数・投稿日を取得
  try {
    var page = app.http.get(url);
    if (page.ok) {
      var body = page.body;

      // フル概要（ytInitialData の shortDescription）
      var dm = body.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
      if (dm && dm[1]) {
        var desc = dm[1]
          .replace(/\\n/g, '\n')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
          .replace(/\\u([\da-fA-F]{4})/g, function(_, h) {
            return String.fromCharCode(parseInt(h, 16));
          });
        app.metadata.set(payload.mediaId, '概要', desc);
      } else {
        // フォールバック: og:description
        var om = body.match(/property=["']og:description["'][^>]+content=["']([^"']*)/);
        if (!om) om = body.match(/content=["']([^"']*)["'][^>]+property=["']og:description/);
        if (om && om[1]) {
          app.metadata.set(payload.mediaId, '概要', om[1]
            .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
        }
      }

      // 再生数（ytInitialData の viewCount）
      var vm = body.match(/"viewCount":"(\d+)"/);
      if (vm && vm[1]) {
        app.metadata.set(payload.mediaId, '再生数', fmtViewCount(parseInt(vm[1], 10)));
      }

      // 投稿日（meta itemprop="datePublished"）
      var pm = body.match(/itemprop=["']datePublished["'][^>]+content=["']([^"']+)/);
      if (!pm) pm = body.match(/content=["']([^"']+)["'][^>]+itemprop=["']datePublished/);
      if (pm && pm[1]) {
        // "2024-01-15" → "2024/01/15"、"2024-01-15T12:34:56+09:00" → "2024/01/15 12:34"
        var dp = pm[1].match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
        var dateStr = dp
          ? dp[1] + '/' + dp[2] + '/' + dp[3] + (dp[4] && dp[5] ? ' ' + dp[4] + ':' + dp[5] : '')
          : pm[1];
        app.metadata.set(payload.mediaId, '投稿日', dateStr);
      }

      // 動画時間（ytInitialData の lengthSeconds → ext_video_detail に保存してサムネに表示）
      var lm = body.match(/"lengthSeconds":"(\d+)"/);
      if (lm && lm[1]) {
        app.media.setDuration(payload.mediaId, parseInt(lm[1], 10));
      }

      // サムネイル再取得（設定サイズを適用）
      try {
        app.webBookmark.refetchMeta(payload.mediaId, { thumbSize: thumbSize });
      } catch (_) {}
    }
  } catch (e) {
    console.error('[youtube.adapter] page fetch error: ' + e);
  }

  // 全文検索インデックスに登録（投稿者・タイトル・概要を対象）
  try {
    var searchParts = [];
    var author = app.metadata.get(payload.mediaId, '投稿者');
    var title  = app.metadata.get(payload.mediaId, 'タイトル');
    var desc   = app.metadata.get(payload.mediaId, '概要');
    if (author) searchParts.push(author);
    if (title)  searchParts.push(title);
    if (desc)   searchParts.push(desc);
    if (searchParts.length > 0) {
      app.extSearchText.add(payload.mediaId, searchParts.join(' '));
    }
  } catch (e) {
    console.error('[youtube.adapter] extSearchText error: ' + e);
  }
});
