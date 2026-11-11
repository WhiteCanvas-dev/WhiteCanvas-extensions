// ── 仮想スクロール（skin-cinema 固有） ──────────────────────────────
// templates/virtual-scroll.js のコア関数をそのまま使い、
// skin-cinema の検索結果グリッドとシェルフ全件表示グリッドに接続する。
//
// 対象グリッド:
//   .cinema-search-results > .cinema-search-results__grid  (searchQuery 有効時)
//   .cinema-search-results > .cinema-search-results__grid  (shelfViewId 有効時)
//
// 仮想化方式: 絶対配置 + グリッドコンテナに明示的な height を設定
// CSS の repeat(auto-fill, minmax(260px, 1fr)) を JS で再現する

// ── 定数 ─────────────────────────────────────────────────────────────
// _VS_MIN_COL は skinSettings.thumb_size から動的に決定する（S/M/L）
const _VS_SIZE_MAP  = { s: 240, m: 320, l: 400 }
const _VS_COL_GAP = 12
const _VS_ROW_GAP = 40
const _VS_LABEL_H = 24
const _VS_BUFFER  = 2

// ── リアクティブ状態 ─────────────────────────────────────────────────
const vs_cols     = ref(4)
const vs_colW     = ref(260)
const vs_rowH     = ref(180)
const vs_startIdx = ref(0)
const vs_endIdx   = ref(100)

let _vsState    = null
let _vsInitTimer = null

// ── 位置計算 ─────────────────────────────────────────────────────────

function vsTotalH(count) {
  if (!count) return 0
  const rows = Math.ceil(count / vs_cols.value)
  if (rows === 0) return 0
  return rows * vs_rowH.value + (rows - 1) * _VS_ROW_GAP
}

function vsItemLeft(globalIdx) {
  return (globalIdx % vs_cols.value) * (vs_colW.value + _VS_COL_GAP)
}

function vsItemTop(globalIdx) {
  return Math.floor(globalIdx / vs_cols.value) * (vs_rowH.value + _VS_ROW_GAP)
}

// ── computed: 検索結果グリッド用 ─────────────────────────────────────

const vs_searchTotalH = computed(() => vsTotalH(searchResults.value.length))

const vs_searchDisplayItems = computed(() =>
  searchResults.value.slice(vs_startIdx.value, vs_endIdx.value)
)

// ── computed: シェルフ全件表示グリッド用 ────────────────────────────

const vs_shelfViewTotalH = computed(() => vsTotalH(shelfViewItems.value.length))

const vs_shelfViewDisplayItems = computed(() =>
  shelfViewItems.value.slice(vs_startIdx.value, vs_endIdx.value)
)

// ── コア計算 ─────────────────────────────────────────────────────────

function _vsRecalc() {
  if (!_vsState) return
  const { scrollEl, gridEl, getCount } = _vsState
  const gridW = gridEl.clientWidth
  if (!gridW) {
    // レイアウトが未確定の場合は次フレームで再計算
    requestAnimationFrame(_vsRecalc)
    return
  }

  const count  = getCount()
  const minCol = _VS_SIZE_MAP[skinSettings.thumb_size] ?? 260
  const cols   = Math.max(1, Math.floor((gridW + _VS_COL_GAP) / (minCol + _VS_COL_GAP)))
  const colW  = Math.max(1, (gridW - (cols - 1) * _VS_COL_GAP) / cols)
  const rowH  = Math.round(colW * 9 / 16 + _VS_LABEL_H)

  vs_cols.value = cols
  vs_colW.value = colW
  vs_rowH.value = rowH

  if (!count) {
    vs_startIdx.value = 0
    vs_endIdx.value   = 0
    return
  }

  const slotH     = rowH + _VS_ROW_GAP
  const scrollT   = scrollEl.scrollTop
  const viewH     = scrollEl.clientHeight
  const totalRows = Math.ceil(count / cols)

  const firstRow = Math.max(0, Math.floor(scrollT / slotH) - _VS_BUFFER)
  const visRows  = Math.ceil(viewH / slotH) + _VS_BUFFER * 2
  const lastRow  = Math.min(totalRows - 1, firstRow + visRows)

  vs_startIdx.value = firstRow * cols
  vs_endIdx.value   = Math.min(count, (lastRow + 1) * cols)
}

function _vsOnScroll() {
  if (!_vsState || _vsState.raf) return
  _vsState.raf = requestAnimationFrame(() => {
    if (_vsState) { _vsState.raf = null; _vsRecalc() }
  })
}

function vsMount(scrollEl, gridEl, getCountFn) {
  vsDestroy()
  _vsState = { scrollEl, gridEl, raf: null, getCount: getCountFn || (() => 0) }
  scrollEl.addEventListener('scroll', _vsOnScroll, { passive: true })
  const observer = new ResizeObserver(_vsRecalc)
  observer.observe(gridEl)
  _vsState.observer = observer
  _vsRecalc()
}

function vsDestroy() {
  if (!_vsState) return
  const { scrollEl, observer, raf } = _vsState
  scrollEl.removeEventListener('scroll', _vsOnScroll)
  observer.disconnect()
  if (raf) cancelAnimationFrame(raf)
  _vsState = null
}

function vsScrollToTop() {
  if (_vsState) _vsState.scrollEl.scrollTop = 0
  vs_startIdx.value = 0
  vs_endIdx.value   = 100
}

// ── 自動初期化 ───────────────────────────────────────────────────────
// searchQuery / shelfViewId が変化したら DOM が更新された後にグリッドを検索して vsMount する

function _vsScheduleInit() {
  if (_vsInitTimer) cancelAnimationFrame(_vsInitTimer)
  _vsInitTimer = requestAnimationFrame(() => {
    _vsInitTimer = null
    _vsDoInit()
  })
}

function _vsDoInit() {
  _vsInitTimer = null
  // api.currentTabId でこのスキンインスタンスが属するタブを特定する
  // document.querySelector('[data-skin-active]') は複数タブ時に誤ったタブを返すため使用しない
  const root = document.querySelector(`[data-tab-id="${api.currentTabId}"]`)
  if (!root) return
  const scrollEl = root.querySelector('.cinema-search-results')
  if (!scrollEl) { vsDestroy(); return }
  const gridEl = scrollEl.querySelector('.cinema-search-results__grid')
  if (!gridEl) { vsDestroy(); return }

  // どちらのグリッドが表示中かを判定し、総アイテム数を返す関数を渡す
  const getCount = () => {
    if (searchQuery.value) return searchResults.value.length
    if (shelfViewId.value) return shelfViewItems.value.length
    return 0
  }

  // 同じ要素に対して既に vsMount 済みなら再計算のみ
  if (_vsState && _vsState.scrollEl === scrollEl && _vsState.gridEl === gridEl) {
    _vsState.getCount = getCount
    _vsRecalc()
    return
  }

  vsMount(scrollEl, gridEl, getCount)
}

// サイズ → ホバー拡大倍率マップ（カードが小さいほど拡大率を上げる）
const _VS_HOVER_SCALE_MAP = { s: 1.4, m: 1.25, l: 1.3 }
// サイズ → ホバーパネル基準フォントサイズ（px）
const _VS_PANEL_FS_MAP   = { s: 10, m: 12, l: 14 }
// サイズ → アクションボタン拡大係数
const _VS_BTN_SCALE_MAP  = { s: 1.0, m: 1.15, l: 1.3 }

// サムネイルサイズ設定が変わったとき:
//   1. シェルフカード幅を CSS カスタムプロパティで即時反映
//   2. ホバー拡大倍率を CSS カスタムプロパティで即時反映
//   3. 仮想スクロールグリッドをトップに戻して再計算
// watchEffect を使うことで skinSettings.thumb_size の依存が確実に追跡される
watchEffect(() => {
  const size     = skinSettings.thumb_size
  const cardW    = _VS_SIZE_MAP[size] ?? 260
  // マウスオーバーズームが OFF の場合は倍率 1（拡大なし）にする
  const scale    = skinSettings.hover_zoom_enabled === false ? 1 : (_VS_HOVER_SCALE_MAP[size] ?? 1.7)
  const panelFs  = _VS_PANEL_FS_MAP[size] ?? 9
  const btnScale = _VS_BTN_SCALE_MAP[size] ?? 1.0
  const root     = document.querySelector(`[data-tab-id="${api.currentTabId}"]`)
  if (root) {
    root.style.setProperty('--cinema-shelf-card-w',     cardW + 'px')
    root.style.setProperty('--cinema-shelf-hover-scale', String(scale))
    root.style.setProperty('--cinema-shelf-panel-fs',   panelFs + 'px')
    root.style.setProperty('--cinema-shelf-btn-scale',  String(btnScale))
  }

  if (_vsState) {
    vsScrollToTop()
    _vsRecalc()
  }
})

// ビューが切り替わったとき（searchQuery / shelfViewId の変化）
// flush:'post' にすることで Vue の DOM 更新完了後にコールバックが実行される
watch([searchQuery, () => shelfViewId.value], _vsScheduleInit, { flush: 'post' })

// 検索結果が更新されたとき: スクロール位置リセット + 再初期化
watch(searchResults, () => {
  vsScrollToTop()
  _vsScheduleInit()
}, { flush: 'post' })

// シェルフ全件表示のアイテムが更新されたとき
watch(shelfViewItems, () => {
  vsScrollToTop()
  _vsScheduleInit()
}, { flush: 'post' })
