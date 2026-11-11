app.i18n.registerLocale('ja', {
  'metaImage.refreshMetaLabel': 'メタデータを再取得',
});
app.i18n.registerLocale('en', {
  'metaImage.refreshMetaLabel': 'Refresh Metadata',
});

// 右クリックメニューに「メタデータを再取得」を追加する。
// クリックすると media-indexed Hook が再発火し、meta-image 自身に加えて
// ai-meta-a1111 / ai-meta-comfyui 等の他の画像メタ系 Extension も
// （対象ファイルであれば）自動的に反応する。どの Extension を使うかを
// ここで選ぶ必要はない（コア側の実装は refresh_metadata_inner を参照）。
app.hooks.register('app-started', function () {
  app.ui.addContextMenuItem({
    label: app.i18n.t('metaImage.refreshMetaLabel'),
    actionHook: '__core:refresh-metadata',
    mediaType: 'image',
    group: '再生成',
    sortOrder: 10,
  });
});

// media-indexed Hook を受けて画像メタデータ（幅・高さ・フォーマット・EXIF）を抽出し保存する
app.hooks.register('media-indexed', function(payload) {
    if (payload.mediaType !== 'image') return;
    // バーチャル子はサムネキュー処理時にすでに抽出・保存済みのためスキップ
    if (payload.isVirtual) return;
    try {
        // コアの exif crate でメタデータを取得する
        var meta = app.image.readExif(payload.mediaId);
        if (!meta) return;

        // 取得したメタデータを ext_image_detail / media / metadata テーブルに保存する
        app.image.saveDetail(payload.mediaId, {
            width:      meta.width,
            height:     meta.height,
            format:     meta.format,
            colorSpace: meta.colorSpace,
            hasAlpha:   meta.hasAlpha,
            bitDepth:   meta.bitDepth,
            exif:       meta.exif
        });
    } catch (e) {
        // 画像が読み取れない場合は静かに無視
    }
});
