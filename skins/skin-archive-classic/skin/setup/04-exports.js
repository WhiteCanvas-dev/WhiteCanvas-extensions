// ── テンプレートへのエクスポート ────────────────────────────────

return {
  // ユーティリティ
  thumbVersion, formatDate, bookTilt,
  // 省いた名前の全文（T233）
  nameTip, onTitleEnter, onTitleLeave,
  // 仮想スクロール
  vs_cols, vs_colW, vs_rowH, vs_startIdx, vs_endIdx, arcSlotH,
  vsItemLeft, vsItemTop, vsTotalH,
  mountShelfGrid,
  // お気に入り
  favoriteItems, favoritesLoading, isFavorite, toggleFavorite,
  // 閲覧履歴
  historyItems, historyLoading,
  // タブ・検索・表示アイテム
  activeTab, searchOpen, searchQuery, toggleSearch,
  currentTotalCount, currentDisplayItems, onCardOpen,
  // 右パネル選択
  selectedItem, selectItem, clearSelection,
  // 右クリックメニュー（T158）
  onItemContextMenu,
}
