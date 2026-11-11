// 起動時: DB に pending / stale なサムネイルがあればキューに積む
// 実際の生成はコア Rust フォールバック（generate_sizes / generate_video_sizes）が並列処理する。
// registerThumbnailer は外部 Extension が独自フォーマットを追加する場合に使用する。
app.thumb.generatePending();

// スキャン完了後: 新規追加ファイル分をキューに積む
app.hooks.register('library-scan-completed', function (payload) {
  app.thumb.generatePending();
});
