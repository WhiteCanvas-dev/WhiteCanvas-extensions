// ── テンプレートへのエクスポート ────────────────────────────────

return {
  // 右クリックメニュー（T158）
  onItemContextMenu,
  // ヒーロー
  heroIndex, nextHero, prevHero, openHero,
  heroItems, heroLoading, heroCurrentItem, openHeroSettings,
  onHeroClick, onHeroDblClick,
  showDetail, toggleDetail, onShelfCardClick, onShelfCardDblClick,
  heroDetail, loadHeroDetail,
  heroThumbKey, heroThumbRegen, regenThumb,
  detailMenuOpen, thumbSubmenuOpen, scenePickerOpen, imagePickerOpen,
  toggleDetailMenu, closeDetailMenu, toggleThumbSubmenu, onRegenThumbMenu, onOpenScenePicker, onOpenImagePicker,
  // コンタクトシートストリップ
  csFrames, csSelectedUrl, csOffset, csScrolled, csAtEnd,
  scrollCsLeft, scrollCsRight,
  startCsDrag, doCsDrag, endCsDrag,
  openCsFrame, onPreviewDblClick,
  // シェルフ
  shelfDefs, shelfItems, shelfLoading,
  addShelf, removeShelf, refreshShelf,
  // シェルフ設定モーダル（ヒーロー設定モーダルと共用）
  editingId, editingDraft, editingIsHero,
  openShelfSettings, closeShelfSettings, saveShelfSettings,
  // フィルターグループ
  groupActiveFilters, groupFolderInput, groupShowPicker, groupFolderFocus,
  addFilterGroup, removeFilterGroup, addGroupFilter, removeGroupFilter,
  selectGroupFolder, getAvailableGroupFilters,
  // タグオートコンプリート
  groupTagInput, groupTagFocus, tagSuggestions,
  onGroupTagInput, onGroupTagFocus, selectGroupTag, removeGroupTag,
  // グループ件数
  groupItemCounts,
  // ソース・フォルダ一覧（フィルター用）
  sourceList, folderList, folderSuggestions,
  // スクロール
  shelfScrolled, shelfAtEnd, shelfOffsets,
  scrollShelfLeft, scrollShelfRight,
  startShelfDrag, doShelfDrag, endShelfDrag,
  // 検索
  searchQuery, searchResults, searchLoading, searchOrder, searchAvailableTypes,
  toggleSearchOrder, clearSearch,
  // シェルフ全件表示
  shelfViewId, shelfViewLabel, shelfViewItems, shelfViewLoading, shelfViewOrder,
  shelfViewFilter, shelfViewAvailableTypes, onShelfViewFilterUpdate,
  openShelfView, closeShelfView, toggleShelfViewOrder,
  // 仮想スクロール (05-virtual-scroll.js)
  vs_cols, vs_colW, vs_rowH, vs_startIdx, vs_endIdx,
  vs_searchTotalH, vs_searchDisplayItems,
  vs_shelfViewTotalH, vs_shelfViewDisplayItems,
  vsItemLeft, vsItemTop, vsTotalH,
  // ユーティリティ
  formatDuration, formatDurationJa, formatDate, thumbVersion,
  onCardFocusIn, onCardFocusOut,
  onCardEnter, onCardLeave,
  navOverlapLeft, navOverlapRight,
}
