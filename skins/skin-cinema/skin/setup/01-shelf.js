// ── シェルフ定義のデフォルト値 ─────────────────────────────────

const DEFAULT_SHELVES = [
  { id: 'recently_added',  label: '最近追加',       sort: 'imported',   order: 'desc', limit: 60, mediaType: 'has_video' },
  { id: 'most_watched',    label: '再生回数が多い', sort: 'view_count', order: 'desc', limit: 60, mediaType: 'has_video' },
]
const STORAGE_KEY         = 'shelves_v1'
const sourceList          = ref([])
const folderList         = ref([])
const groupActiveFilters = ref([])  // Array<string[]>: 各グループのアクティブフィルターキー
const groupFolderInput   = ref([])  // Array<string>: 各グループのフォルダ表示テキスト
const groupShowPicker    = ref([])  // Array<boolean>: 各グループのフィルターピッカー表示状態
const groupFolderFocus   = ref(-1) // フォーカス中のグループインデックス（-1=非表示）
const groupTagInput      = ref([])  // Array<string>: 各グループのタグ入力テキスト
const groupTagFocus      = ref(-1) // タグ入力フォーカス中のグループ（-1=非表示）
const tagSuggestions     = ref([])  // { name, media_count }[]
const _allTags           = ref([])  // 全タグキャッシュ（設定を開く時に一度だけ取得）
let _tagSuggestTimer     = null
const groupItemCounts    = ref([])  // Array<number | null>: null = 集計中
let _countTimer          = null

// Extension が宣言した検索フィルタートークン一覧（author:, site:, eval: 等）。
// ハードコードせず api.search.availableFilters() から動的に取得するため、
// 新しい Extension が追加されてもこのファイルの変更は不要。
const availableMetaFilters = ref([])
async function _loadAvailableMetaFilters() {
  availableMetaFilters.value = await api.search.availableFilters().catch(() => [])
}
function metaFilterLabel(token) {
  const m = (availableMetaFilters.value || []).find(x => x.token === token)
  return m ? (m.label + '（' + m.extensionName + '）') : token
}

// ── ヒーローセクション ──────────────────────────────────────────

const HERO_STORAGE_KEY = 'hero_config_v1'
const heroConfig = reactive({
  filterGroups: [],
  autoRotate: false,
  rotateIntervalSec: 8,
  maxItems: 200,
  order: 'sequential',    // 'sequential' | 'shuffled' | 'random'
  itemOrderDir: 'desc',   // 'sequential' モード時の並び順（追加日 降順/昇順）
})

const heroItems   = ref([])
const heroLoading = ref(false)
const heroIndex   = ref(Math.floor(Math.random() * 10000)) // 'random' モード用
const heroPos     = ref(0)                                 // 'sequential' / 'shuffled' モード用
let _heroOrderSeed = []
let _heroTimer = null

const heroCurrentItem = computed(function() {
  const n = heroItems.value.length
  if (n === 0) return null
  if (heroConfig.order === 'random') {
    return heroItems.value[heroIndex.value % n]
  }
  const pos = ((heroPos.value % n) + n) % n
  const idx = _heroOrderSeed[pos] ?? pos
  return heroItems.value[idx] ?? heroItems.value[pos]
})

function _shuffleArray(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp
  }
  return a
}

function _rebuildHeroOrder() {
  const n = heroItems.value.length
  _heroOrderSeed = Array.from({ length: n }, function(_, i) { return i })
  if (heroConfig.order === 'shuffled') _heroOrderSeed = _shuffleArray(_heroOrderSeed)
}

function nextHero() {
  const n = heroItems.value.length
  if (n <= 1) return
  if (heroConfig.order === 'random') {
    let idx = Math.floor(Math.random() * n)
    if (idx === heroIndex.value % n) idx = (idx + 1) % n
    heroIndex.value = idx
  } else {
    heroPos.value = (heroPos.value + 1) % n
  }
  // 手動切替でも自動切替タイマーの残り時間をリセットする
  _startHeroTimer()
}
function prevHero() {
  const n = heroItems.value.length
  if (n <= 1) return
  if (heroConfig.order === 'random') {
    let idx = Math.floor(Math.random() * n)
    if (idx === heroIndex.value % n) idx = (idx + n - 1) % n
    heroIndex.value = idx
  } else {
    heroPos.value = (heroPos.value - 1 + n) % n
  }
  _startHeroTimer()
}

function _stopHeroTimer() {
  if (_heroTimer) { clearInterval(_heroTimer); _heroTimer = null }
}
function _startHeroTimer() {
  _stopHeroTimer()
  if (!heroConfig.autoRotate) return
  const sec = Math.min(120, Math.max(2, heroConfig.rotateIntervalSec || 8))
  _heroTimer = setInterval(function() { nextHero() }, sec * 1000)
}

async function _loadHeroConfig() {
  const raw = await api.storage.get(HERO_STORAGE_KEY).catch(() => null)
  if (raw) {
    try { Object.assign(heroConfig, JSON.parse(raw)) } catch (e) { /* 無視 */ }
  }
}
async function _saveHeroConfig() {
  await api.storage.set(HERO_STORAGE_KEY, JSON.stringify(heroConfig))
}

async function _fetchHeroPool() {
  heroLoading.value = true
  try {
    const groups = heroConfig.filterGroups || []
    const limit = Math.min(200, Math.max(1, heroConfig.maxItems || 200))
    let result
    if (groups.length > 0) {
      const sets = await Promise.all(groups.map(function(g) {
        const f = { limit: limit, sort: 'imported', order: heroConfig.itemOrderDir || 'desc' }
        if (g.mediaType === 'web_bookmark') { f.mediaType = 'web_bookmark'; f.hasDuration = true }
        else if (g.mediaType)              f.mediaType = g.mediaType
        if (g.tags?.length)      f.tags      = g.tags
        if (g.ratingMin != null) f.ratingMin = g.ratingMin
        if (g.ratingMax != null) f.ratingMax = g.ratingMax
        if (g.libraryId)         f.libraryId = g.libraryId
        if (g.folder)            f.folder    = g.folder
        if (g.text)              f.text      = g.text
        if (g.date)              f.date      = g.date
        if (g.metaFilters?.length) f.metaFilters = g.metaFilters
        return api.media.search(f)
      }))
      const seen = new Set()
      result = []
      for (const set of sets) {
        for (const item of (set || [])) {
          const key = item.mediaId ?? item.media_id
          if (!seen.has(key)) { seen.add(key); result.push(item) }
        }
      }
      result = result.slice(0, limit)
    } else {
      result = await api.media.search({ limit: limit, sort: 'imported', order: heroConfig.itemOrderDir || 'desc' }).catch(() => [])
    }
    heroItems.value = result || []
    heroPos.value = 0
    heroIndex.value = Math.floor(Math.random() * 10000)
    _rebuildHeroOrder()
  } catch (e) {
    console.error('hero fetch error:', e)
    heroItems.value = []
  } finally {
    heroLoading.value = false
  }
  _startHeroTimer()
}

async function openHero(mediaId, items) {
  await api.media.open(mediaId, items).catch(console.error)
}

// ヒーロー画像のクリック/ダブルクリック: シェルフカードと同じ挙動。
// 「シングルクリックで詳細を開く」が有効な間は、click/dblclick の遅延判定を
// 挟まず（即座に反応させるため）ダブルクリック再生の方を無効化して共存させる。
function onHeroClick() {
  const item = heroCurrentItem.value
  if (!item) return
  if (!skinSettings.shelf_click_opens_detail) return
  loadHeroDetail(item.media_id, item.media_type, item.thumb_status, item)
  toggleDetail()
}
function onHeroDblClick() {
  if (skinSettings.shelf_click_opens_detail) return
  const item = heroCurrentItem.value
  if (!item) return
  openHero(item.media_id, heroItems.value)
}

// 詳細モーダル
const showDetail = ref(false)
const heroDetail = reactive({ mediaId: null, loading: false, importedAt: null, mtime: null, filename: null, mediaType: null, width: null, height: null, duration_ms: null, rating: null })

// rating がコア側（MetadataPanel 等）で編集された場合に詳細モーダルの表示へ即時反映する
api.events.onMediaRatingChanged(function(payload) {
  if (payload && payload.mediaId === heroDetail.mediaId) {
    heroDetail.rating = payload.rating
  }
}).catch(function() {})

// ── コンタクトシート（詳細パネル内 水平ストリップ） ─────────────

const csFrames      = ref([])
const csSelectedUrl = ref(null)
const csOffset      = ref(0)
const csScrolled    = ref(false)
const csAtEnd       = ref(false)
let   _csUnlisten   = null


function _csGetMaxOffset() {
  const cards = document.querySelector('[data-skin-active] .cinema-detail-cs__cards')
  const row   = document.querySelector('[data-skin-active] .cinema-detail-cs__row')
  if (!cards || !row) return 0
  return Math.max(0, cards.offsetWidth - row.clientWidth)
}

function _csSetOffset(val) {
  const max     = _csGetMaxOffset()
  const clamped = Math.max(0, Math.min(val, max))
  csOffset.value   = clamped
  csScrolled.value = clamped > 0
  csAtEnd.value    = clamped >= max - 1
}

function _csAnimateOffset(target) {
  const start     = csOffset.value
  const max       = _csGetMaxOffset()
  const end       = Math.max(0, Math.min(target, max))
  const duration  = 320
  const startTime = performance.now()
  function step(now) {
    const t     = Math.min((now - startTime) / duration, 1)
    const eased = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t
    _csSetOffset(start + (end - start) * eased)
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

function scrollCsLeft()  { _csAnimateOffset(csOffset.value - 480) }
function scrollCsRight() { _csAnimateOffset(csOffset.value + 480) }

let _csDrag = {}
function startCsDrag(e) {
  if (_csDrag.rafId) { cancelAnimationFrame(_csDrag.rafId); _csDrag.rafId = null }
  _csDrag.dragging    = true
  _csDrag.captureSet  = false
  _csDrag.startX      = e.clientX
  _csDrag.startOffset = csOffset.value
  _csDrag.velHistory  = []
}
function doCsDrag(e) {
  if (!_csDrag.dragging) return
  var deltaX = e.clientX - _csDrag.startX
  if (!_csDrag.captureSet && Math.abs(deltaX) > 5) {
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.classList.add('is-cs-dragging')
    _csDrag.captureSet = true
  }
  if (!_csDrag.captureSet) return
  _csSetOffset(_csDrag.startOffset - deltaX)
  _csDrag.velHistory.push({ t: performance.now(), x: e.clientX })
  _csDrag.velHistory = _csDrag.velHistory.filter(function(p) { return performance.now() - p.t < 100 })
}
function endCsDrag(e) {
  if (!_csDrag.dragging) return
  _csDrag.dragging = false
  e.currentTarget.classList.remove('is-cs-dragging')
  var now    = performance.now()
  var recent = (_csDrag.velHistory || []).filter(function(p) { return now - p.t < 80 })
  if (recent.length < 2) return
  var dt = recent[recent.length - 1].t - recent[0].t
  if (dt === 0) return
  var pointerVps = (recent[recent.length - 1].x - recent[0].x) / dt
  if (Math.abs(pointerVps) < 0.05) return
  var velocity = -pointerVps * 16
  velocity = Math.max(-60, Math.min(60, velocity))
  var decay = 0.92
  function animate() {
    velocity *= decay
    if (Math.abs(velocity) < 0.5) { _csDrag.rafId = null; return }
    var before = csOffset.value
    _csSetOffset(before + velocity)
    if (csOffset.value === before) { _csDrag.rafId = null; return }
    _csDrag.rafId = requestAnimationFrame(animate)
  }
  _csDrag.rafId = requestAnimationFrame(animate)
}

function openCsFrame(frame) {
  if (!heroDetail.mediaId) return
  var parts = frame.timestamp.split(':').map(Number)
  var sec = 0
  if (parts.length === 3)      sec = parts[0] * 3600 + parts[1] * 60 + parts[2]
  else if (parts.length === 2) sec = parts[0] * 60 + parts[1]
  api.media.openViewer(heroDetail.mediaId, [heroDetail.mediaId], 0, sec).catch(console.error)
}

// プレビューのダブルクリック: コンタクトシートのフレームを選択中ならその時間から、
// サムネイル表示中なら最初から再生する
function onPreviewDblClick() {
  if (!heroDetail.mediaId) return
  if (csSelectedUrl.value) {
    var frame = csFrames.value.find(function(f) { return f.url === csSelectedUrl.value })
    if (frame) {
      openCsFrame(frame)
      return
    }
  }
  openHero(heroDetail.mediaId)
}

// ── サムネ再取得 ────────────────────────────────────────────────

const heroThumbKey   = ref(0)
const heroThumbRegen = ref(false)
async function regenThumb(mediaId) {
  if (!mediaId || heroThumbRegen.value) return
  heroThumbRegen.value = true
  await api.thumb.regenerateSingle(mediaId).catch(console.error)
  heroThumbKey.value++
  heroThumbRegen.value = false
}

// ── この動画の操作メニュー（サムネイル設定: 自動再取得・シーンから選択・画像から選ぶ） ──
const detailMenuOpen = ref(false)
const thumbSubmenuOpen = ref(false)
const scenePickerOpen = ref(false)
const imagePickerOpen = ref(false)
function toggleDetailMenu() {
  detailMenuOpen.value = !detailMenuOpen.value
  if (!detailMenuOpen.value) thumbSubmenuOpen.value = false
}
function closeDetailMenu() {
  detailMenuOpen.value = false
  thumbSubmenuOpen.value = false
}
function toggleThumbSubmenu() { thumbSubmenuOpen.value = !thumbSubmenuOpen.value }
function onRegenThumbMenu() {
  closeDetailMenu()
  regenThumb(heroDetail.mediaId)
}
function onOpenScenePicker() {
  closeDetailMenu()
  scenePickerOpen.value = true
}
function onOpenImagePicker() {
  closeDetailMenu()
  imagePickerOpen.value = true
}

function toggleDetail() {
  showDetail.value = !showDetail.value
  // 閉じる時はメニュー状態も畳んでおく（次にアイテムを開いた時に開きっぱなしを防ぐ）
  if (!showDetail.value) closeDetailMenu()
}

// シェルフカードのシングルクリック: 設定 ON の場合のみ詳細モーダルを開く
function onShelfCardClick(item) {
  if (!skinSettings.shelf_click_opens_detail) return
  loadHeroDetail(item.media_id, item.media_type, item.thumb_status, item)
  toggleDetail()
}
function onShelfCardDblClick(mediaId, items) {
  if (skinSettings.shelf_click_opens_detail) return
  openHero(mediaId, items)
}

async function loadHeroDetail(mediaId, mediaType, thumbStatus, item) {
  heroDetail.mediaId    = mediaId
  heroDetail.loading    = true
  closeDetailMenu() // 前回開いたままのメニュー状態を持ち越さない

  // CS リセット & リスナー再登録
  csFrames.value      = []
  csSelectedUrl.value = null
  csOffset.value      = 0
  csScrolled.value    = false
  csAtEnd.value       = false
  if (_csUnlisten) { _csUnlisten(); _csUnlisten = null }
  if (mediaId) {
    api.events.onContactSheetUpdate(function(payload) {
      if (payload && payload.mediaId === heroDetail.mediaId) {
        csFrames.value   = payload.frames || []
        csOffset.value   = 0
        csScrolled.value = false
        csAtEnd.value    = false
        setTimeout(function() { _csSetOffset(0) }, 60)
      }
    }).then(function(unlisten) {
      _csUnlisten = unlisten
      api.hooks.notifyMediaFocused(mediaId).catch(function() {})
    }).catch(function() {})
  }
  heroDetail.importedAt = null
  heroDetail.mtime      = null
  heroDetail.filename   = item?.filename ?? null
  heroDetail.mediaType  = item?.media_type ?? mediaType
  heroDetail.width      = item?.width ?? null
  heroDetail.height     = item?.height ?? null
  heroDetail.duration_ms = item?.duration_ms ?? null
  heroDetail.rating     = null

  // web_bookmark はローカルファイルがないためサムネが未生成の場合は source_url から再取得する
  if (mediaType === 'web_bookmark' && thumbStatus !== 'generated') {
    await api.thumb.regenerateSingle(mediaId).catch(console.error)
  }

  const meta = await api.media.getMetadata(mediaId).catch(() => null)
  heroDetail.importedAt = meta?.imported_at ?? null
  heroDetail.mtime      = meta?.mtime ?? null
  heroDetail.rating     = meta?.rating ?? null
  heroDetail.loading    = false
}

// ── シェルフ管理 ────────────────────────────────────────────────

const shelfDefs  = ref([])
const shelfItems = reactive({})
const shelfLoading = reactive({})

async function _loadDefs() {
  const raw = await api.storage.get(STORAGE_KEY).catch(() => null)
  shelfDefs.value = raw ? JSON.parse(raw) : [...DEFAULT_SHELVES]
}

async function _saveDefs() {
  await api.storage.set(STORAGE_KEY, JSON.stringify(shelfDefs.value))
}

// opts.silent: ライブラリの変化で取り直すとき（T167）。「読み込み中」を出さず今の列を出したまま差し替え、
// 失敗しても今の列を消さない
async function _fetchShelf(def, opts) {
  const silent = !!(opts && opts.silent)
  if (!silent) shelfLoading[def.id] = true
  try {
    const baseFilter = { sort: def.sort, order: def.order, limit: def.limit || 60 }
    // filterGroups があればグループ検索、なければ旧フラットフィルターを1グループとして扱う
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
        const f = { ...baseFilter }
        if (g.mediaType === 'web_bookmark') { f.mediaType = 'web_bookmark'; f.hasDuration = true }
        else if (g.mediaType)              f.mediaType = g.mediaType
        if (g.tags?.length)      f.tags      = g.tags
        if (g.ratingMin != null) f.ratingMin = g.ratingMin
        if (g.ratingMax != null) f.ratingMax = g.ratingMax
        if (g.libraryId)         f.libraryId = g.libraryId
        if (g.folder)            f.folder    = g.folder
        if (g.text)              f.text      = g.text
        if (g.date)              f.date      = g.date
        if (g.metaFilters?.length) f.metaFilters = g.metaFilters
        return api.media.search(f)
      }))
      const seen = new Set()
      items = []
      for (const set of sets) {
        for (const item of (set || [])) {
          const key = item.mediaId ?? item.media_id
          if (!seen.has(key)) { seen.add(key); items.push(item) }
        }
      }
    } else {
      items = await api.media.search(baseFilter)
    }
    shelfItems[def.id] = items || []
  } catch (e) {
    console.error('shelf fetch error:', e)
    if (!silent) shelfItems[def.id] = []
  } finally {
    shelfLoading[def.id] = false
  }
}

async function loadAllShelves() {
  await _loadDefs()
  for (const def of shelfDefs.value) {
    _fetchShelf(def)
  }
}

async function addShelf() {
  if (shelfDefs.value.length >= 50) return
  const id = 'shelf_' + Date.now()
  const def = { id, label: '新しい列', sort: 'imported', order: 'desc', limit: 60, mediaType: 'has_video' }
  shelfDefs.value = [...shelfDefs.value, def]
  await _saveDefs()
  await _fetchShelf(def)
}

async function removeShelf(id) {
  shelfDefs.value = shelfDefs.value.filter(d => d.id !== id)
  delete shelfItems[id]
  await _saveDefs()
}

async function refreshShelf(id) {
  const def = shelfDefs.value.find(d => d.id === id)
  if (def) await _fetchShelf(def)
}

// ── シェルフ設定モーダル ────────────────────────────────────────

const editingId    = ref(null)
const editingDraft = ref(null)
const editingIsHero = ref(false) // true の間は editingDraft がヒーロー設定を表す

const FILTER_DEFS = [
  { key: 'mediaType', label: '種別' },
  { key: 'tags',      label: 'タグ' },
  { key: 'rating',    label: 'レーティング' },
  { key: 'source',    label: 'ソース' },
  { key: 'folder',    label: 'フォルダ' },
  { key: 'date',      label: '取り込み日' },
  { key: 'text',      label: 'テキスト' },
]

const folderSuggestions = computed(() => {
  const gIdx = groupFolderFocus.value
  if (gIdx < 0) return []
  const q = (groupFolderInput.value[gIdx] ?? '').trim().toLowerCase()
  const all = folderList.value
  if (!q) return all.slice(0, 15)
  return all
    .filter(f =>
      f.relPath.toLowerCase().includes(q) ||
      f.name.toLowerCase().includes(q) ||
      f.sourceName.toLowerCase().includes(q)
    )
    .slice(0, 15)
})

function _newGroup() {
  return {
    id:        'g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    mediaType: 'has_video',
    folder:    '',
    libraryId: '',
    tags:      [],
    ratingMin: null,
    ratingMax: null,
    date:      '',
    text:      '',
    metaFilters: [],  // Extension独自トークン（[{token, value}]）
  }
}

function _detectGroupActiveFilters(g) {
  const active = []
  if (g.mediaType && g.mediaType !== 'has_video') active.push('mediaType')
  if (g.tags?.length)                              active.push('tags')
  if (g.ratingMin != null || g.ratingMax != null)  active.push('rating')
  if (g.libraryId)                                 active.push('source')
  if (g.folder)                                    active.push('folder')
  if (g.date)                                      active.push('date')
  if (g.text)                                      active.push('text')
  for (const mf of (g.metaFilters ?? [])) active.push('meta:' + mf.token)
  return active
}

function getAvailableGroupFilters(gIdx) {
  const active = groupActiveFilters.value[gIdx] ?? []
  const fixed = FILTER_DEFS.filter(f => !active.includes(f.key))
  const dynamic = (availableMetaFilters.value || [])
    .filter(m => !active.includes('meta:' + m.token))
    .map(m => ({ key: 'meta:' + m.token, label: m.label + '（' + m.extensionName + '）' }))
  return [...fixed, ...dynamic]
}

function _initGroupState(filterGroups) {
  groupActiveFilters.value = filterGroups.map(g => _detectGroupActiveFilters(g))
  groupFolderInput.value   = filterGroups.map(g => {
    if (!g.folder) return ''
    const match = folderList.value.find(f => f.storagePath === g.folder)
    return match ? match.sourceName + ' > ' + match.relPath.replace(/[\/\\]/g, ' > ') : g.folder
  })
  groupShowPicker.value = filterGroups.map(() => false)
  groupFolderFocus.value = -1
  groupTagInput.value   = filterGroups.map(() => '')
  groupTagFocus.value   = -1
  tagSuggestions.value  = []
}

function openShelfSettings(def) {
  editingId.value = def.id
  const draft = JSON.parse(JSON.stringify(def))

  // filterGroups がない場合は旧フラットフィルターからマイグレーション
  if (!draft.filterGroups) {
    const hasOld = draft.mediaType || draft.folder || draft.folders?.length ||
                   draft.libraryId || draft.tags?.length ||
                   draft.ratingMin != null || draft.ratingMax != null || draft.date || draft.text
    if (hasOld) {
      const g = _newGroup()
      if (draft.mediaType) g.mediaType = draft.mediaType
      const firstFolder = draft.folder ?? draft.folders?.[0] ?? ''
      if (firstFolder) g.folder = firstFolder
      if (draft.libraryId) g.libraryId = draft.libraryId
      if (draft.tags?.length) { g.tags = draft.tags }
      if (draft.ratingMin != null) g.ratingMin = draft.ratingMin
      if (draft.ratingMax != null) g.ratingMax = draft.ratingMax
      if (draft.date) g.date = draft.date
      if (draft.text) g.text = draft.text
      draft.filterGroups = [g]
      // folders[] の2つ目以降は別グループに
      for (let i = 1; i < (draft.folders?.length ?? 0); i++) {
        const g2 = _newGroup(); g2.folder = draft.folders[i]
        draft.filterGroups.push(g2)
      }
    } else {
      draft.filterGroups = []
    }
  }

  // 旧フラットフィールドを削除
  ;['mediaType','folder','folders','libraryId','tags','tagsInput','ratingMin','ratingMax','date','text'].forEach(k => delete draft[k])

  editingDraft.value = draft
  _initGroupState(draft.filterGroups)
  _countGroups()
  _loadAvailableMetaFilters()
}

// ヒーローの設定モーダルを開く（シェルフ設定モーダルの filterGroups 編集機能を共用する）
function openHeroSettings() {
  editingIsHero.value = true
  editingId.value = '__hero__'
  const draft = JSON.parse(JSON.stringify({
    filterGroups:      heroConfig.filterGroups || [],
    autoRotate:        heroConfig.autoRotate,
    rotateIntervalSec: heroConfig.rotateIntervalSec,
    maxItems:          heroConfig.maxItems,
    order:             heroConfig.order,
    itemOrderDir:      heroConfig.itemOrderDir,
  }))
  editingDraft.value = draft
  _initGroupState(draft.filterGroups)
  _countGroups()
  _loadAvailableMetaFilters()
}

async function _countGroups() {
  const draft = editingDraft.value
  if (!draft?.filterGroups?.length) { groupItemCounts.value = []; return }
  groupItemCounts.value = draft.filterGroups.map(() => null)
  const counts = await Promise.all(draft.filterGroups.map(async (g) => {
    const f = { limit: 9999 }
    if (g.mediaType === 'web_bookmark') { f.mediaType = 'web_bookmark'; f.hasDuration = true }
    else if (g.mediaType) f.mediaType = g.mediaType
    if (g.folder)           f.folder    = g.folder
    if (g.libraryId)        f.libraryId = g.libraryId
    if (g.tags?.length)     f.tags      = g.tags
    if (g.ratingMin != null) f.ratingMin = g.ratingMin
    if (g.ratingMax != null) f.ratingMax = g.ratingMax
    if (g.date)             f.date      = g.date
    if (g.text)             f.text      = g.text
    if (g.metaFilters?.length) f.metaFilters = g.metaFilters
    const items = await api.media.search(f).catch(() => [])
    return (items ?? []).length
  }))
  groupItemCounts.value = counts
}

function _scheduleCountGroups() {
  if (_countTimer) clearTimeout(_countTimer)
  _countTimer = setTimeout(_countGroups, 600)
}

function closeShelfSettings() {
  editingId.value          = null
  editingDraft.value       = null
  editingIsHero.value      = false
  groupActiveFilters.value = []
  groupFolderInput.value   = []
  groupShowPicker.value    = []
  groupFolderFocus.value   = -1
  groupTagInput.value      = []
  groupTagFocus.value      = -1
  tagSuggestions.value     = []
  groupItemCounts.value    = []
  if (_countTimer) { clearTimeout(_countTimer); _countTimer = null }
}

function addFilterGroup() {
  const draft = editingDraft.value
  if (!draft) return
  const g = _newGroup()
  draft.filterGroups = [...draft.filterGroups, g]
  groupActiveFilters.value = [...groupActiveFilters.value, []]
  groupFolderInput.value   = [...groupFolderInput.value, '']
  groupShowPicker.value    = [...groupShowPicker.value, false]
  groupTagInput.value      = [...groupTagInput.value, '']
}

function removeFilterGroup(gIdx) {
  const draft = editingDraft.value
  if (!draft) return
  draft.filterGroups       = draft.filterGroups.filter((_, i) => i !== gIdx)
  groupActiveFilters.value = groupActiveFilters.value.filter((_, i) => i !== gIdx)
  groupFolderInput.value   = groupFolderInput.value.filter((_, i) => i !== gIdx)
  groupShowPicker.value    = groupShowPicker.value.filter((_, i) => i !== gIdx)
  groupTagInput.value      = groupTagInput.value.filter((_, i) => i !== gIdx)
  if (groupFolderFocus.value === gIdx) groupFolderFocus.value = -1
  if (groupTagFocus.value   === gIdx) groupTagFocus.value   = -1
}

function addGroupFilter(gIdx, key) {
  const arr = [...groupActiveFilters.value]
  if (!(arr[gIdx] ?? []).includes(key)) arr[gIdx] = [...(arr[gIdx] ?? []), key]
  groupActiveFilters.value = arr
  const sp = [...groupShowPicker.value]; sp[gIdx] = false
  groupShowPicker.value = sp

  if (key.startsWith('meta:')) {
    const token = key.slice(5)
    const draft = editingDraft.value
    const g = draft?.filterGroups[gIdx]
    if (g && !(g.metaFilters ?? []).some(mf => mf.token === token)) {
      g.metaFilters = [...(g.metaFilters ?? []), { token, value: '' }]
    }
  }
}

function removeGroupFilter(gIdx, key) {
  const arr = [...groupActiveFilters.value]
  arr[gIdx] = (arr[gIdx] ?? []).filter(k => k !== key)
  groupActiveFilters.value = arr
  const draft = editingDraft.value
  if (!draft) return
  const g = draft.filterGroups[gIdx]
  if (!g) return
  if (key.startsWith('meta:')) {
    const token = key.slice(5)
    g.metaFilters = (g.metaFilters ?? []).filter(mf => mf.token !== token)
    return
  }
  switch (key) {
    case 'mediaType': g.mediaType = 'has_video'; break
    case 'tags':      g.tags = []
                      const ti = [...groupTagInput.value]; ti[gIdx] = ''
                      groupTagInput.value = ti; break
    case 'rating':    g.ratingMin = null; g.ratingMax = null; break
    case 'source':    g.libraryId = ''; break
    case 'folder':    g.folder = ''
                      const fi = [...groupFolderInput.value]; fi[gIdx] = ''
                      groupFolderInput.value = fi; break
    case 'date':      g.date = ''; break
    case 'text':      g.text = ''; break
  }
}

function selectGroupFolder(f, gIdx) {
  const draft = editingDraft.value
  if (!draft) return
  draft.filterGroups[gIdx].folder = f.storagePath
  const fi = [...groupFolderInput.value]
  fi[gIdx] = f.sourceName + ' > ' + f.relPath.replace(/[\/\\]/g, ' > ')
  groupFolderInput.value = fi
  groupFolderFocus.value = -1
}

function _filterTagSuggestions(query) {
  const q = query.trim().toLowerCase()
  const all = _allTags.value
  const filtered = q
    ? all.filter(t => t.name.toLowerCase().includes(q))
    : all
  tagSuggestions.value = filtered
    .sort((a, b) => (b.media_count ?? 0) - (a.media_count ?? 0))
    .slice(0, 50)
}

function onGroupTagInput(gIdx, val) {
  const ti = [...groupTagInput.value]; ti[gIdx] = val
  groupTagInput.value = ti
  if (_tagSuggestTimer) clearTimeout(_tagSuggestTimer)
  _tagSuggestTimer = setTimeout(() => _filterTagSuggestions(val), 150)
}

async function onGroupTagFocus(gIdx) {
  groupTagFocus.value = gIdx
  // 初回フォーカス時に全タグを一括取得してキャッシュ
  if (!_allTags.value.length) {
    _allTags.value = await api.tags.list().catch(() => []) ?? []
  }
  _filterTagSuggestions(groupTagInput.value[gIdx] ?? '')
  // v-if で DOM が描画されるのを待ってからフォーカス
  setTimeout(() => {
    document.querySelector('.cinema-tag-inline-input')?.focus()
  }, 0)
}

function selectGroupTag(name, gIdx) {
  const draft = editingDraft.value
  if (!draft) return
  const g = draft.filterGroups[gIdx]
  if (!g || g.tags.includes(name)) return
  g.tags = [...g.tags, name]
  const ti = [...groupTagInput.value]; ti[gIdx] = ''
  groupTagInput.value = ti
  tagSuggestions.value = []
  groupTagFocus.value = -1
}

function removeGroupTag(name, gIdx) {
  const draft = editingDraft.value
  if (!draft) return
  const g = draft.filterGroups[gIdx]
  if (!g) return
  g.tags = g.tags.filter(t => t !== name)
}

async function saveShelfSettings() {
  if (editingIsHero.value) {
    const updated = JSON.parse(JSON.stringify(editingDraft.value))
    updated.filterGroups = (updated.filterGroups || []).map(g => {
      delete g.tagsInput
      return g
    })
    heroConfig.filterGroups      = updated.filterGroups
    heroConfig.autoRotate        = !!updated.autoRotate
    heroConfig.rotateIntervalSec = Math.min(120, Math.max(2, updated.rotateIntervalSec || 8))
    heroConfig.maxItems          = Math.min(200, Math.max(1, updated.maxItems || 200))
    heroConfig.order             = updated.order || 'sequential'
    heroConfig.itemOrderDir      = updated.itemOrderDir === 'asc' ? 'asc' : 'desc'
    await _saveHeroConfig()
    await _fetchHeroPool()
    closeShelfSettings()
    return
  }

  const idx = shelfDefs.value.findIndex(d => d.id === editingId.value)
  if (idx < 0) { closeShelfSettings(); return }
  const updated = JSON.parse(JSON.stringify(editingDraft.value))
  // 各グループを清書
  updated.filterGroups = updated.filterGroups.map(g => {
    delete g.tagsInput  // 旧形式の互換性維持のため削除
    return g
  })
  const maxItems = Math.min(1000, Math.max(1, skinSettings.shelf_max_items ?? 200))
  updated.limit = Math.min(maxItems, Math.max(1, updated.limit || 60))
  shelfDefs.value = [...shelfDefs.value.slice(0, idx), updated, ...shelfDefs.value.slice(idx + 1)]
  await _saveDefs()
  await _fetchShelf(updated)
  closeShelfSettings()
}

// ── シェルフ水平スクロール ──────────────────────────────────────

const shelfScrolled = reactive({})
const shelfAtEnd    = reactive({})
const shelfOffsets  = reactive({})

function _getMaxOffset(id) {
  const cards = document.querySelector(`[data-skin-active] [data-shelf-id="${id}"] .cinema-shelf__cards`)
  const row   = document.querySelector(`[data-skin-active] [data-shelf-id="${id}"] .cinema-shelf__row`)
  if (!cards || !row) return 0
  return Math.max(0, cards.offsetWidth - (row.clientWidth - 48))
}

function _setOffset(id, newOffset) {
  const max     = _getMaxOffset(id)
  const clamped = Math.max(0, Math.min(newOffset, max))
  shelfOffsets[id]  = clamped
  shelfScrolled[id] = clamped > 0
  shelfAtEnd[id]    = clamped >= max - 1
}

function _animateOffset(id, target) {
  const start     = shelfOffsets[id] || 0
  const max       = _getMaxOffset(id)
  const end       = Math.max(0, Math.min(target, max))
  const duration  = 380
  const startTime = performance.now()
  function step(now) {
    const t      = Math.min((now - startTime) / duration, 1)
    const eased  = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t
    _setOffset(id, start + (end - start) * eased)
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

function scrollShelfLeft(id)  { _animateOffset(id, (shelfOffsets[id] || 0) - 660) }
function scrollShelfRight(id) { _animateOffset(id, (shelfOffsets[id] || 0) + 660) }

// ドラッグスクロール（慣性付き）
let _drag = {}

function startShelfDrag(id, e) {
  if (!_drag[id]) _drag[id] = {}
  const s = _drag[id]
  if (s.rafId) { cancelAnimationFrame(s.rafId); s.rafId = null }
  s.dragging     = true
  s.captureSet   = false
  s.startX       = e.clientX
  s.startOffset  = shelfOffsets[id] || 0
  s.velHistory   = []
}
function doShelfDrag(id, e) {
  const s = _drag[id]
  if (!s || !s.dragging) return
  const deltaX = e.clientX - s.startX
  if (!s.captureSet && Math.abs(deltaX) > 5) {
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.classList.add('is-shelf-dragging')
    s.captureSet = true
  }
  if (!s.captureSet) return
  _setOffset(id, s.startOffset - deltaX)
  s.velHistory.push({ t: performance.now(), x: e.clientX })
  s.velHistory = s.velHistory.filter(p => performance.now() - p.t < 100)
}
function endShelfDrag(id, e) {
  const s = _drag[id]
  if (!s || !s.dragging) return
  s.dragging = false
  e.currentTarget.classList.remove('is-shelf-dragging')
  const now    = performance.now()
  const recent = (s.velHistory || []).filter(p => now - p.t < 80)
  if (recent.length < 2) return
  const dt = recent[recent.length - 1].t - recent[0].t
  if (dt === 0) return
  const pointerVps = (recent[recent.length - 1].x - recent[0].x) / dt
  if (Math.abs(pointerVps) < 0.05) return
  let velocity = -pointerVps * 16
  velocity = Math.max(-60, Math.min(60, velocity))
  const decay = 0.92
  function animate() {
    velocity *= decay
    if (Math.abs(velocity) < 0.5) { s.rafId = null; return }
    const before = shelfOffsets[id] || 0
    _setOffset(id, before + velocity)
    if ((shelfOffsets[id] || 0) === before) { s.rafId = null; return }
    s.rafId = requestAnimationFrame(animate)
  }
  s.rafId = requestAnimationFrame(animate)
}


// ── 初期化 ─────────────────────────────────────────────────────
loadAllShelves()
_loadHeroConfig().then(_fetchHeroPool)
api.source.list().then(list => { sourceList.value = list }).catch(console.error)
api.source.folderList().then(list => { folderList.value = list }).catch(console.error)
_loadAvailableMetaFilters()

// 設定モーダルが開いている間、フィルター変更で件数を自動更新（600ms デバウンス）
watch(editingDraft, (draft) => {
  if (!draft) return
  _scheduleCountGroups()
}, { deep: true })

// 右クリックでコアのメニュー（コア項目 + Extension 項目）を iframe の外側に出す（T158）。
// 座標は iframe 内の clientX / clientY のままでよい（コアが iframe の位置を足す）
function onItemContextMenu(item, e) {
  if (!item) return
  api.ui.showContextMenu({ mediaId: item.media_id, x: e.clientX, y: e.clientY }).catch(console.error)
}
