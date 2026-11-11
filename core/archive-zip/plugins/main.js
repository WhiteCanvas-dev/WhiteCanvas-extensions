// ── i18n ──────────────────────────────────────────────────────
app.i18n.registerLocale('ja', {
  'archiveZip.expandLabel': 'バーチャル展開...',
});
app.i18n.registerLocale('en', {
  'archiveZip.expandLabel': 'Virtual Expand...',
});

// app-started でロケールが確定してから登録する
app.hooks.register('app-started', function () {
  app.ui.addContextMenuItem({
    label: app.i18n.t('archiveZip.expandLabel'),
    actionHook: '__core:archive-expand-virtual',
    mediaType: 'archive',
  });
});

// 書庫が取り込まれた / 更新された（監視・スキャン・メタデータ再取得）ときの処理。
// フォーマットの違いはコアの dispatch（manifest fileTypes.archive → 各 Native Extension）が
// 吸収するため、この Hook は zip / 7z / rar すべての書庫に対して有効。
// 1. 展開済み（子メディアを持つ）書庫なら子メディアを追従させる（spec-06 §6.6.1。T106）
// 2. 未展開（syncVirtual が null）で、所属ソースの書庫展開設定が auto なら全エントリを
//    バーチャル展開する（spec-07 §7.2.4。T109）。off なら右クリックの手動展開のみ
app.hooks.register('media-indexed', function (payload) {
  if (!payload || payload.mediaType !== 'archive' || payload.isVirtual) return;
  var result = app.archive.syncVirtual(payload.mediaId);
  if (result) {
    if (result.added || result.stale || result.absent || result.restored) {
      console.log('[archive-zip] 子メディアを追従: +' + result.added + ' stale=' + result.stale
        + ' absent=' + result.absent + ' restored=' + result.restored);
    }
    return;
  }
  if (!isAutoExpandSource(payload.mediaId)) return;
  var entries = app.archive.listEntries(payload.mediaId);
  if (!entries || entries.length === 0) return;
  var r = app.archive.expandVirtual(payload.mediaId, entries);
  console.log('[archive-zip] 自動展開: ' + entries.length + ' エントリ（added=' + (r ? r.added : '?') + '）');
});

// 対象メディアの所属ソース（library）の virtual_expansion が auto か。
// ソース一覧は件数が少ないため毎回取得する（設定変更が即反映される）
function isAutoExpandSource(mediaId) {
  var media = app.media.get(mediaId);
  if (!media || !media.library_id) return false;
  var sources = app.source.list() || [];
  for (var i = 0; i < sources.length; i++) {
    if (sources[i].library_id === media.library_id) {
      return sources[i].virtual_expansion === 'auto';
    }
  }
  return false;
}
