// ── 検索結果グリッド ────────────────────────────────────────────
// skinFilters    : tab.filters の computed ref（useSkin.ts から渡される）
// skinTextQuery  : tab.query の computed ref（同上）

const searchQuery   = ref('')
const searchResults = ref([])
const searchLoading = ref(false)
const searchOrder   = ref('desc')
let _searchTimer    = null

// スキン起動時に存在するタイプを確認（グローバル：検索前のトップページで使用）
const _globalAvailableTypes = ref(undefined)
;(async () => {
  // mediaTypeAnd を使うことで manifest の has_video ベースを維持したまま probe する
  const candidates = ['video', 'web_bookmark', 'virtual']
  const found = []
  for (const type of candidates) {
    const res = await api.media.search({ mediaTypeAnd: type, limit: 1 })
    if (res && res.length > 0) found.push(type)
  }
  _globalAvailableTypes.value = found.length > 0 ? found : undefined
})()

/**
 * tab.filters (pill 配列) + テキストクエリ → extension_skin_search 用パラメータに変換
 * タグは pill.label から名前を抽出（filterValue は UUID のため）
 * コア組み込み（tag:/folder:/library:/type:/date:/rating:）以外の pill は、
 * Extension が searchFilters で宣言した独自トークン（例: author:, site:, eval:）とみなし
 * metaFilters に集約する。新規 Extension が追加されてもここを変更する必要はない。
 */
function _buildSearchParams(textQuery, filters) {
  const tags = []
  let folder    = undefined
  let source    = undefined
  let mediaType = undefined
  let date      = undefined
  let ratingMin = null
  let ratingMax = null
  const metaFilters = []

  for (const pill of filters) {
    const val   = pill.value
    const lower = val.toLowerCase()
    if (lower.startsWith('tag:')) {
      // pill.label は 'tag: TagName' 形式 → タグ名を抽出（filterValue は UUID）
      const name = pill.label.replace(/^tag:\s*/i, '').trim()
      if (name) tags.push(name)
    } else if (lower.startsWith('folder:')) {
      folder = val.slice(7)          // lib_id:path 形式をそのまま Rust に渡す
    } else if (lower.startsWith('library:')) {
      source = val.slice(8)          // library_id UUID
    } else if (lower.startsWith('type:')) {
      mediaType = val.slice(5)
    } else if (lower.startsWith('date:')) {
      date = val.slice(5)
    } else if (lower.startsWith('rating:')) {
      const expr = val.slice(7)
      const m = expr.match(/^([<>]=?|=)(\d+)$/)
      if (m) {
        const op = m[1], n = parseInt(m[2], 10)
        if      (op === '>=') { ratingMin = n }
        else if (op === '>')  { ratingMin = n + 1 }
        else if (op === '<=') { ratingMax = n }
        else if (op === '<')  { ratingMax = n - 1 }
        else if (op === '=')  { ratingMin = n; ratingMax = n }
      }
    } else {
      const ci = val.indexOf(':')
      if (ci > 0) {
        metaFilters.push({ token: val.slice(0, ci), value: val.slice(ci + 1) })
      }
    }
  }

  return { tags, folder, source, mediaType, date, ratingMin, ratingMax, text: textQuery, metaFilters }
}

// 検索結果に実在するタイプのみ type: 候補として絞り込む（シェルフビューと同じ方式）
// 検索前 → グローバル probe 結果、検索後 → 現在の結果から導出
const searchAvailableTypes = computed(() => {
  if (searchResults.value.length > 0) {
    const types = new Set(searchResults.value.map(item => item.media_type))
    // is_virtual は SQLite の 0/1 整数
    if (searchResults.value.some(item => item.is_virtual)) types.add('virtual')
    return [...types]
  }
  return _globalAvailableTypes.value  // probe 完了まで undefined（全表示）、完了後は絞り込み
})

/** 検索ラベル（ナビゲーション表示用） */
function _buildSearchLabel(textQuery, filters) {
  const parts = []
  if (textQuery) parts.push(textQuery)
  for (const pill of filters) parts.push(pill.label)
  return parts.join(' · ')
}

// opts.silent: ライブラリの変化で取り直すとき（T167）。「読み込み中」を出さず、失敗しても今の結果を消さない
async function _doSearch(params, opts) {
  const silent = !!(opts && opts.silent)
  if (!silent) searchLoading.value = true
  try {
    const req = {
      // mediaType は manifest.mediaFilter から自動適用（has_video）— ここでは不要
      sort: 'imported',
      order: searchOrder.value,
      limit: 200,
    }
    if (params.text)                       req.text         = params.text
    if (params.tags && params.tags.length) req.tags         = params.tags
    if (params.folder)                     req.folder       = params.folder
    if (params.source)                     req.source       = params.source
    if (params.date)                       req.date         = params.date
    if (params.ratingMin != null)          req.ratingMin    = params.ratingMin
    if (params.ratingMax != null)          req.ratingMax    = params.ratingMax
    // type: フィルターは manifest の has_video ベースに AND で追加
    if (params.mediaType)                  req.mediaTypeAnd = params.mediaType
    if (params.metaFilters && params.metaFilters.length) req.metaFilters = params.metaFilters
    const results = await api.media.search(req)
    searchResults.value = results || []
  } catch (_) {
    if (!silent) searchResults.value = []
  } finally {
    searchLoading.value = false
  }
}

function toggleSearchOrder() {
  searchOrder.value = searchOrder.value === 'desc' ? 'asc' : 'desc'
  // watch が searchOrder の変化を検知して自動再検索するため個別呼び出し不要
}

function clearSearch() {
  // タブの検索テキスト + pill を両方クリアする（skinApi 経由。以前はコアの SearchBar の
  // 内部クラスを querySelector して click していたが、allowlist 外の手段だったため T103 で置き換え）
  api.search.clear()
  // watch が tab state の変化を検知して searchQuery / searchResults を自動クリアする
}

// tab.query と tab.filters の変化をリアクティブに監視
// skinFilters は addFilter が push でインプレース変更するため deep: true が必要
watch(
  [skinFilters, skinTextQuery, searchOrder],
  ([filters, text]) => {
    const hasContent = text || filters.length > 0
    if (!hasContent) {
      searchQuery.value   = ''
      searchResults.value = []
      if (_searchTimer) { clearTimeout(_searchTimer); _searchTimer = null }
      return
    }

    searchQuery.value = _buildSearchLabel(text, filters)

    if (_searchTimer) clearTimeout(_searchTimer)
    const params = _buildSearchParams(text, filters)
    _searchTimer = setTimeout(() => _doSearch(params), 300)
  },
  { deep: true },
)
