// ── 表示状態の統合管理 ───────────────────────────────────────────
// activeTab: 'all'（フォルダ閲覧含む） / 'favorites' / 'history'

const activeTab = ref('all')

const searchOpen = ref(false)
const searchQuery = ref('')
function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (!searchOpen.value) searchQuery.value = ''
}

// 「全て」タブのクエリ: type:archive + <left-panel> 側の絞り込み（skinFilters/skinTextQuery。
// 02-folder.js の activeFilterQuery） + 独自の虫眼鏡検索欄
const effectiveQuery = computed(function () {
  let q = 'type:archive'
  if (activeFilterQuery.value) q += ' ' + activeFilterQuery.value
  if (searchQuery.value.trim()) q += ' ' + searchQuery.value.trim()
  return q
})

// 「全て」タブ用: サーバー側ページングで取得するスパース配列（数十万件でも破綻しない）
const allTotalCount = ref(0)
const allItems = ref([])

function refetchAll() {
  if (activeTab.value !== 'all') return
  clearSelection()
  const query = effectiveQuery.value
  api.media.count({ query: query }).then(function (n) {
    allTotalCount.value = n
    allItems.value = new Array(n).fill(null)
    vsScrollToTop()
    vsRecalcNow()
  }).catch(function (e) {
    console.error('[skin-archive-classic] media.count failed:', query, e)
    allTotalCount.value = 0
    allItems.value = []
  })
}

function fetchAllRange(start, end) {
  if (activeTab.value !== 'all' || end <= start) return
  const query = effectiveQuery.value
  api.media.searchPaged({ query: query, limit: end - start, offset: start, sortKey: 'imported_at', sortDir: 'desc' })
    .then(function (items) {
      // クエリが変わっていたら破棄（フォルダ移動・検索の連打対策）
      if (effectiveQuery.value !== query) return
      for (let i = 0; i < items.length; i++) allItems.value[start + i] = items[i]
    }).catch(function (e) {
      console.error('[skin-archive-classic] media.searchPaged failed:', query, e)
    })
}

// 「全て」タブを、スクロール位置と選択を保ったまま取り直す（ライブラリの変化に追従するため。T167）。
// 並びは取り込みの新しい順なので、増えると位置がずれる。見えている範囲を先に取ってから配列を差し替え、
// 取り直している間にカードが空（読み込み中の表示）にならないようにする
function softRefetchAll() {
  const query = effectiveQuery.value
  api.media.count({ query: query }).then(function (n) {
    if (activeTab.value !== 'all' || effectiveQuery.value !== query) return null
    const start = Math.min(vs_startIdx.value, n)
    const end = Math.min(Math.max(vs_endIdx.value, start), n)
    const range = end > start
      ? api.media.searchPaged({ query: query, limit: end - start, offset: start, sortKey: 'imported_at', sortDir: 'desc' })
      : Promise.resolve([])
    return range.then(function (items) {
      if (activeTab.value !== 'all' || effectiveQuery.value !== query) return
      const next = new Array(n).fill(null)
      for (let i = 0; i < items.length && start + i < n; i++) next[start + i] = items[i]
      allTotalCount.value = n
      allItems.value = next
      // 件数が変わると棚の高さと見える範囲が変わる。範囲外の分はここから fetchAllRange が取る
      vsRecalcNow()
    })
  }).catch(function (e) {
    console.error('[skin-archive-classic] refetch after library-changed failed:', query, e)
  })
}

// ライブラリの中身が変わった（監視で書庫が増えた・消えた、書庫を展開した、など）ら表示中のタブを取り直す（T167）。
// 書庫を何本もコピーすると続けて届くので、少し待ってまとめて 1 回にする
let _libraryChangedTimer = null
api.events.onLibraryChanged(function () {
  if (_libraryChangedTimer) clearTimeout(_libraryChangedTimer)
  _libraryChangedTimer = setTimeout(function () {
    _libraryChangedTimer = null
    if (activeTab.value === 'all') softRefetchAll()
    else if (activeTab.value === 'favorites') loadFavoriteItems({ keepScroll: true })
    else if (activeTab.value === 'history') loadHistoryItems({ keepScroll: true })
  }, 400)
}).catch(function () {})

// ── 右パネル選択状態 ─────────────────────────────────────────────
// Pinia の useSelectionStore はスキン JS から直接触れないため、
// 独自の選択状態を持ち、コアの右パネル（iframe の外側）には api.panel.setMedia で渡す（T137）
// ※ 下の watch(..., { immediate: true }) が setup 中に refetchAll → clearSelection を呼ぶため、
//   selectedItem はその前に宣言しておく必要がある（後ろにあると TDZ で ReferenceError。T115 で修正）
const selectedItem = ref(null)
function selectItem(item) {
  selectedItem.value = item
  // コアの右パネル（iframe の外）に渡す。T137 で <right-panel :media> から置き換え。
  // 既定では自動で開かない（設定 open_right_panel。misc-20261106）。OFF でもメディアは渡すので、
  // ユーザーが右端のボタンで開けば選んだ書庫の情報・タグが出る
  api.panel.setMedia(item, { open: !!skinSettings.open_right_panel }).catch(() => {})
}
function clearSelection() {
  selectedItem.value = null
  api.panel.setMedia(null).catch(() => {})
}

watch(effectiveQuery, refetchAll, { immediate: true })

watch(activeTab, function (tab) {
  vsScrollToTop()
  clearSelection()
  if (tab === 'all') refetchAll()
  else if (tab === 'favorites') loadFavoriteItems()
  else if (tab === 'history') loadHistoryItems()
  vsRecalcNow()
})

// 現在のタブの表示対象アイテム配列・件数
const currentTotalCount = computed(function () {
  if (activeTab.value === 'all') return allTotalCount.value
  if (activeTab.value === 'favorites') return favoriteItems.value.length
  return historyItems.value.length
})

// コアのステータスバーに、表示中のタブ（全て / お気に入り / 閲覧履歴）の冊数を出す（T168）。
// <media-provider> を使わず自前で取っているので、知らせないと件数が出ない
watch(currentTotalCount, function (n) {
  api.ui.setItemCount(n).catch(function () {})
}, { immediate: true })
const currentDisplayItems = computed(function () {
  const src = activeTab.value === 'all' ? allItems.value
    : activeTab.value === 'favorites' ? favoriteItems.value
    : historyItems.value
  return src.slice(vs_startIdx.value, vs_endIdx.value)
})

// 仮想スクロールのマウント（テンプレートの棚グリッドがマウントされたら呼ぶ）
function mountShelfGrid(scrollEl, gridEl) {
  vsMount(scrollEl, gridEl, function () { return currentTotalCount.value }, function (start, end) {
    if (activeTab.value === 'all') fetchAllRange(start, end)
  })
}

function onCardOpen(item) {
  if (!item) return
  const items = activeTab.value === 'all' ? allItems.value.filter(Boolean)
    : activeTab.value === 'favorites' ? favoriteItems.value
    : historyItems.value
  openArchive(item.media_id, items)
}

// 右クリックでコアのメニュー（コア項目 + Extension 項目）を iframe の外側に出す（T158）。
// 座標は iframe 内の clientX / clientY のままでよい（コアが iframe の位置を足す）
function onItemContextMenu(item, e) {
  if (!item) return
  api.ui.showContextMenu({ mediaId: item.media_id, x: e.clientX, y: e.clientY }).catch(console.error)
}
