// ── テンプレートへ渡すもの ──────────────────────────────────────
return {
  // 表示用
  thumbSrc, thumbSrcLarge, typeLabel, formatDuration,
  // <media-provider> とのつなぎ・舞台
  bindProvider, mountRoot, mountStage, provTotal,
  // 位置と描画
  target, cfSlots, stageVars, centerItem, dragging, onLargeLoad, absentLabel,
  // 操作
  onKey, onWheel, onPointerDown, onPointerMove, onPointerUp,
  onItemClick, onItemDblClick, onItemContextMenu, onScrub, moveBy, movePage,
  // Skin 独自のプレーヤー（T164）
  player, closePlayer, playerStep, openPlayerInViewer, remuxAndPlay, turnPage,
  mountPlayerVideo, mountPlayerPanel, onVideoEvent, togglePlay, onSeekInput, onVolumeInput, toggleMute,
  onPlayerWheel, toggleFullscreen, formatClock, onPlayerMouseMove, onPlayerMouseLeave, onVideoClick, onPlayerDblClick, onPageInput, onPageChange, toggleSpread, pageLabel, readingRtl,
}
