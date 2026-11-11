// ── シェルフ全件表示（「すべて見る」） ──────────────────────────

const shelfViewId      = ref(null)
const shelfViewLabel   = ref('')
const shelfViewItems   = ref([])
const shelfViewLoading = ref(false)
const shelfViewOrder   = ref('desc')
const shelfViewFilter  = ref('')
let   _shelfViewDef    = null
let   _shelfViewFilterTimer = null

// 現在の一覧に実際に存在するメディアタイプ（type: 候補の絞り込みに使用）
const shelfViewAvailableTypes = computed(() => {
  const types = [...new Set(shelfViewItems.value.map(item => item.media_type))]
  return types.length > 0 ? types : undefined
})

/**
 * "tag:name type:video rating:>=3 フリーテキスト" → API パラメータに変換
 * extension_skin_search は tags を名前の配列として受け付ける
 */
function _parseShelfViewFilter(query) {
  const tags = []
  let mediaType = undefined
  let ratingMin = null
  let ratingMax = null
  let date = undefined
  let source = undefined
  let folder = undefined
  const textParts = []
  for (const token of query.trim().split(/\s+/)) {
    if (!token) continue
    const lower = token.toLowerCase()
    if (lower.startsWith('tag:')) {
      const name = token.slice(4)
      if (name) tags.push(name)
    } else if (lower.startsWith('type:')) {
      mediaType = token.slice(5)
    } else if (lower.startsWith('date:')) {
      const val = lower.slice(5)
      if (['today', 'week', 'month', 'year'].includes(val)) date = val
    } else if (lower.startsWith('rating:')) {
      const expr = token.slice(7)
      const m = expr.match(/^([<>]=?|=)(\d+)$/)
      if (m) {
        const op = m[1]; const n = parseInt(m[2], 10)
        if (op === '>=') ratingMin = n
        else if (op === '>') ratingMin = n + 1
        else if (op === '<=') ratingMax = n
        else if (op === '<') ratingMax = n - 1
        else if (op === '=') { ratingMin = n; ratingMax = n }
      }
    } else if (lower.startsWith('source:')) {
      const val = token.slice(7)
      if (val) source = val
    } else if (lower.startsWith('library:')) {
      // folder-tree の source サジェストは 'library:uuid' 形式で登録される
      const val = token.slice(8)
      if (val) source = val
    } else if (lower.startsWith('folder:')) {
      // Rust 側で {library_id}:{%20エンコード済みパス} をパースするためそのまま渡す
      const val = token.slice(7)
      if (val) folder = val
    } else {
      textParts.push(token)
    }
  }
  return { tags, mediaType, ratingMin, ratingMax, date, source, folder, text: textParts.join(' ') }
}

// opts.silent: ライブラリの変化で取り直すとき（T167）。「読み込み中」を出さず、失敗しても今の一覧を消さない
async function _doShelfViewFetch(opts) {
  const silent = !!(opts && opts.silent)
  const def = _shelfViewDef
  if (!def) return
  if (!silent) shelfViewLoading.value = true
  try {
    const parsed = _parseShelfViewFilter(shelfViewFilter.value)

    // filterGroups があればグループ並列検索、なければ旧フラットフィルターを1グループに変換
    const groups = def.filterGroups?.length
      ? def.filterGroups
      : (def.mediaType || def.folder || def.folders?.length || def.libraryId || def.tags?.length || def.text || def.date
          ? [{ mediaType: def.mediaType, folder: def.folder ?? def.folders?.[0],
               libraryId: def.libraryId, tags: def.tags, text: def.text, date: def.date,
               ratingMin: def.ratingMin, ratingMax: def.ratingMax }]
          : [])

    let items
    if (groups.length > 0) {
      const sets = await Promise.all(groups.map(g => {
        const f = { sort: def.sort, order: shelfViewOrder.value, limit: 500 }
        // mediaType: グループ優先（絞り込みクエリは後述 mediaTypeAnd で AND）
        if (g.mediaType === 'web_bookmark') { f.mediaType = 'web_bookmark'; f.hasDuration = true }
        else if (g.mediaType)              f.mediaType = g.mediaType
        if (parsed.mediaType)              f.mediaTypeAnd = parsed.mediaType
        // folder/source: 絞り込みクエリが優先、なければグループ値
        const fld = parsed.folder !== undefined ? parsed.folder : g.folder
        if (fld) f.folder = fld
        const src = parsed.source !== undefined ? parsed.source : g.libraryId
        if (src) f.libraryId = src
        // tags: グループと絞り込みを AND マージ
        const mergedTags = [...(g.tags || []), ...(parsed.tags || [])]
        if (mergedTags.length) f.tags = mergedTags
        // rating: 絞り込みが優先
        const rMin = parsed.ratingMin != null ? parsed.ratingMin : (g.ratingMin ?? null)
        const rMax = parsed.ratingMax != null ? parsed.ratingMax : (g.ratingMax ?? null)
        if (rMin != null) f.ratingMin = rMin
        if (rMax != null) f.ratingMax = rMax
        // date/text
        if (parsed.date)  f.date = parsed.date
        else if (g.date)  f.date = g.date
        const textParts = [g.text, parsed.text].filter(Boolean)
        if (textParts.length) f.text = textParts.join(' ')
        return api.media.search(f)
      }))
      // グループ結果をマージ（media_id で重複除去）
      const seen = new Set()
      items = []
      for (const set of sets) {
        for (const item of (set || [])) {
          const key = item.mediaId ?? item.media_id
          if (!seen.has(key)) { seen.add(key); items.push(item) }
        }
      }
    } else {
      // グループもフィルターもない場合は絞り込みクエリのみ適用
      const f = { sort: def.sort, order: shelfViewOrder.value, limit: 500 }
      if (parsed.source)         f.source    = parsed.source
      if (parsed.folder)         f.folder    = parsed.folder
      if (parsed.tags?.length)   f.tags      = parsed.tags
      if (parsed.mediaType)      f.mediaType = parsed.mediaType
      if (parsed.ratingMin != null) f.ratingMin = parsed.ratingMin
      if (parsed.ratingMax != null) f.ratingMax = parsed.ratingMax
      if (parsed.date)           f.date      = parsed.date
      if (parsed.text)           f.text      = parsed.text
      items = await api.media.search(f)
    }

    shelfViewItems.value = items || []
  } catch (_) {
    if (!silent) shelfViewItems.value = []
  } finally {
    shelfViewLoading.value = false
  }
}

async function openShelfView(def) {
  _shelfViewDef          = def
  shelfViewId.value      = def.id
  shelfViewLabel.value   = def.label
  shelfViewOrder.value   = def.order || 'desc'
  shelfViewFilter.value  = ''
  shelfViewItems.value   = []
  await _doShelfViewFetch()
}

function closeShelfView() {
  shelfViewId.value     = null
  shelfViewFilter.value = ''
}

function toggleShelfViewOrder() {
  shelfViewOrder.value = shelfViewOrder.value === 'desc' ? 'asc' : 'desc'
  _doShelfViewFetch()
}

function onShelfViewFilterUpdate(val) {
  shelfViewFilter.value = val
  if (_shelfViewFilterTimer) clearTimeout(_shelfViewFilterTimer)
  _shelfViewFilterTimer = setTimeout(_doShelfViewFetch, 300)
}

// ── ライブラリの変化に追従（T167） ────────────────────────────────
// 監視で動画が増えた・消えた、取り込み・削除などで届く。シェルフ・「すべて見る」・検索結果は
// api.media.search で自前に取っているので、ここで取り直さないとタブを開き直すまで古いまま。
// 続けて届くので少し待ってまとめ、スクロール位置（横送り）・開いているパネルは保ったまま差し替える。
// ヒーローは自動で切り替わる候補の束なので取り直さない（取り直すと表示中の 1 枚が飛ぶ）
let _libraryChangedTimer = null
api.events.onLibraryChanged(function () {
  if (_libraryChangedTimer) clearTimeout(_libraryChangedTimer)
  _libraryChangedTimer = setTimeout(function () {
    _libraryChangedTimer = null
    for (const def of shelfDefs.value) _fetchShelf(def, { silent: true })
    if (shelfViewId.value) _doShelfViewFetch({ silent: true })
    if (searchQuery.value) _doSearch(_buildSearchParams(skinTextQuery.value, skinFilters.value), { silent: true })
  }, 400)
}).catch(function () {})

// ── ステータスバーの件数（T168） ─────────────────────────────────
// ホームはシェルフを何本も並べるので「件数」に決まった意味が無く、出さない（<media-provider> の自動の件数は
// 動画の総数で、表示と合わない）。一覧が 1 つになる検索結果と「すべて見る」の間だけ、その件数を出す。
// 表示の優先順はテンプレートと同じ（検索結果 → すべて見る → シェルフ）。読み込み中は出さない
watch(function () {
  if (searchQuery.value) return searchLoading.value ? null : searchResults.value.length
  if (shelfViewId.value) return shelfViewLoading.value ? null : shelfViewItems.value.length
  return null
}, function (n) {
  api.ui.setItemCount(n).catch(function () {})
}, { immediate: true })
