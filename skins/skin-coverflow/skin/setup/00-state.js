// ── 翻訳・サムネ ───────────────────────────────────────────────
// t() は Skin 自身の翻訳（locales/*.json。コアが init で渡す）。テンプレートでもコアが同じ t を渡している

// サムネが作り直されたら URL を変えて読み直させる（カスタムサムネ・再生成の反映）
const _thumbVersions = reactive(new Map())
function thumbVersion(mediaId) {
  return _thumbVersions.get(mediaId) ?? 0
}
api.events.onThumbGenerated(function (mediaId) {
  _thumbVersions.set(mediaId, (_thumbVersions.get(mediaId) ?? 0) + 1)
}).catch(function () {})

// 左右は通常サイズ、中央が止まったときだけ L サイズ（1280px）を重ねる。
// L は表示したときに作られて生成が直列なので、流している間の全部に頼むと詰まる
function thumbSrc(item) {
  return 'http://thumb.localhost/media/' + item.media_id + '?v=' + thumbVersion(item.media_id)
}
function thumbSrcLarge(item) {
  return 'http://thumb.localhost/media/' + item.media_id + '?size=l&v=' + thumbVersion(item.media_id)
}

function typeLabel(item) {
  const known = ['image', 'video', 'archive', 'web_bookmark']
  return api.i18n.t('coverflow.type.' + (known.indexOf(item.media_type) >= 0 ? item.media_type : 'other'))
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return ''
  const s = Math.round(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = function (n) { return (n < 10 ? '0' : '') + n }
  return h > 0 ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec)
}

// ── <media-provider> とのつなぎ ─────────────────────────────────
// データはタブの検索・並び順・左パネルの絞り込みに従う <media-provider> から受け取る（library-changed での更新もそちら任せ）。
// スロットの値はテンプレートの外から見えないので、スロット内の要素の vnode フックで受け取って覚えておく
const provItems = ref([])
const provTotal = ref(0)
let _requestItemRange = null
let _headId = null

function bindProvider(items, totalCount, requestItemRange) {
  _requestItemRange = requestItemRange
  if (provItems.value !== items) {
    // 一覧が丸ごと入れ替わった（検索・並び順の変更、ライブラリの更新）。
    // 先頭が変わっていれば別の一覧として先頭に戻し、同じなら位置を保つ（取り込みの通知のたびに先頭へ飛ばないように）
    const head = items && items[0] ? items[0].media_id : null
    const isNewList = head !== _headId
    _headId = head
    provItems.value = items
    provTotal.value = totalCount
    if (isNewList) jumpTo(0, true)
    else jumpTo(Math.min(target.value, Math.max(0, totalCount - 1)), true)
    requestAround()
    return
  }
  if (provTotal.value !== totalCount) provTotal.value = totalCount
}

function itemAt(index) {
  const arr = provItems.value
  return arr && index >= 0 && index < arr.length ? arr[index] : null
}

// 中央の前後だけを取りに行く（<media-provider> は 500 件単位で取り、取得済みの範囲は頼み直さない）
function requestAround() {
  if (!_requestItemRange || provTotal.value === 0) return
  const span = visibleSpan() + 60
  _requestItemRange(Math.max(0, target.value - span), Math.min(provTotal.value - 1, target.value + span))
}

// ── 舞台の大きさ ──────────────────────────────────────────────
const stageW = ref(0)
const stageH = ref(0)
let _stageObserver = null
let _rootEl = null
let _stageEl = null

function mountRoot(el) {
  _rootEl = el
  // iframe の中のキー操作を受けるためにフォーカスを持つ（クリックのたびにも戻す）
  el.focus({ preventScroll: true })
}

function mountStage(el) {
  _stageEl = el
  if (_stageObserver) _stageObserver.disconnect()
  _stageObserver = new ResizeObserver(function () {
    stageW.value = el.clientWidth
    stageH.value = el.clientHeight
  })
  _stageObserver.observe(el)
  stageW.value = el.clientWidth
  stageH.value = el.clientHeight
}

// アイテム 1 枚の一辺。縦は床の線より上に収まるように、横は左右に数枚見えるように
const itemSize = computed(function () {
  const byH = stageH.value * 0.5
  const byW = stageW.value * 0.3
  return Math.round(Math.max(96, Math.min(560, Math.min(byH, byW))))
})
function tiltAngle() { return Math.max(30, Math.min(80, Number(skinSettings.tilt_angle) || 60)) }
function spacingRatio() { return Math.max(12, Math.min(60, Number(skinSettings.item_spacing) || 28)) / 100 }
// 中央から最初の左右の 1 枚までの距離と、左右どうしの間隔
function centerGap() { return itemSize.value * 0.72 }
function sideGap() { return itemSize.value * spacingRatio() }
// 片側に描く枚数（画面の端まで + 余白 2 枚）。どれだけ件数があっても描くのはこの数だけ
function visibleSpan() {
  const half = stageW.value / 2
  const n = Math.ceil(Math.max(0, half - centerGap()) / Math.max(8, sideGap())) + 2
  return Math.max(3, Math.min(30, n))
}
