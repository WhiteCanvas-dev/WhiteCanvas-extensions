// ── お気に入り（skin 独自★。アプリの rating とは別軸） ─────────────
// extension_storage（api.storage、ライブラリ単位で DB 永続化）に media_id 配列を保存する

const favoriteIds = reactive(new Set())
const favoriteItems = ref([])   // お気に入りタブ表示用（api.media.getByIds の結果）
const favoritesLoading = ref(false)

api.storage.get('favorites').then(function (raw) {
  if (!raw) return
  try {
    const arr = JSON.parse(raw)
    if (Array.isArray(arr)) arr.forEach(function (id) { favoriteIds.add(id) })
  } catch (e) { /* 破損データは無視 */ }
}).catch(function () {})

function _persistFavorites() {
  api.storage.set('favorites', JSON.stringify(Array.from(favoriteIds))).catch(function () {})
}

function isFavorite(mediaId) {
  return favoriteIds.has(mediaId)
}

function toggleFavorite(mediaId) {
  if (favoriteIds.has(mediaId)) favoriteIds.delete(mediaId)
  else favoriteIds.add(mediaId)
  _persistFavorites()
  if (activeTab.value === 'favorites') loadFavoriteItems()
}

// opts.keepScroll: ライブラリの変化で取り直すとき（T167）はスクロール位置を保つ
function loadFavoriteItems(opts) {
  const keepScroll = !!(opts && opts.keepScroll)
  const ids = Array.from(favoriteIds)
  if (ids.length === 0) { favoriteItems.value = []; return }
  // 取り直しのときは「読み込み中」を出さない（今の一覧を出したまま差し替える）
  if (!keepScroll) favoritesLoading.value = true
  api.media.getByIds(ids).then(function (items) {
    // 追加順（新しいお気に入りが先頭）で表示する
    const order = new Map(ids.slice().reverse().map(function (id, i) { return [id, i] }))
    items.sort(function (a, b) { return (order.get(a.media_id) ?? 0) - (order.get(b.media_id) ?? 0) })
    favoriteItems.value = items
    if (!keepScroll) vsScrollToTop()
    vsRecalcNow()
  }).catch(function () {
    favoriteItems.value = []
  }).finally(function () {
    favoritesLoading.value = false
  })
}

// ── 閲覧履歴（コアの media.last_viewed_at / view_count を表示。T107 でコアが記録するようになった） ──
// 以前は skin 専用のローカル履歴（api.storage 'history'）を持っていたが、ビューアー・外部アプリで開いた
// 時点でコアが記録するようになったため、Skin は「最終閲覧の新しい順に並べて表示する」だけになった。
// 旧ローカル履歴は不要になったので空にする（skinApi.storage に remove は無い）

const historyItems = ref([])
const historyLoading = ref(false)

api.storage.set('history', '').catch(function () {})

// opts.keepScroll: ライブラリの変化で取り直すとき（T167）はスクロール位置を保つ
function loadHistoryItems(opts) {
  const keepScroll = !!(opts && opts.keepScroll)
  if (!keepScroll) historyLoading.value = true
  const max = skinSettings.history_max_items || 100
  // last_viewed 降順は未閲覧（NULL）が末尾に来るので、先頭から閲覧済みだけを取り出す。
  // searchPaged には manifest の mediaFilter が付かないので、書庫だけに絞るのはここで書く
  // （付けないと、ビューアーで見た画像や動画も履歴に混ざる。T187）
  api.media.searchPaged({ query: 'type:archive', limit: max, offset: 0, sortKey: 'last_viewed', sortDir: 'desc' })
    .then(function (items) {
      historyItems.value = items.filter(function (it) { return it.last_viewed_at })
      if (!keepScroll) vsScrollToTop()
      vsRecalcNow()
    }).catch(function (e) {
      console.error('[skin-archive-classic] history load failed:', e)
      historyItems.value = []
    }).finally(function () {
      historyLoading.value = false
    })
}

// ビューアーで開いた（＝コアが閲覧を記録した）ら、履歴タブ表示中なら並びを更新する
api.events.onMediaViewed(function () {
  if (activeTab.value === 'history') loadHistoryItems()
}).catch(function () {})

// アーカイブを開いたときに呼ぶ共通処理。items は前後ナビ用の同一グリッド内アイテム一覧
function openArchive(mediaId, items) {
  api.media.open(mediaId, items).catch(function () {})
}
