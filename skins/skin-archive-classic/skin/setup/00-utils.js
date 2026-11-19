// ── ユーティリティ ─────────────────────────────────────────────

// サムネイル（カスタムサムネ含む）のキャッシュバスト用バージョン管理
const _thumbVersions = reactive(new Map())
function thumbVersion(mediaId) {
  return _thumbVersions.get(mediaId) ?? 0
}
api.events.onThumbGenerated(function (mediaId) {
  _thumbVersions.set(mediaId, (_thumbVersions.get(mediaId) ?? 0) + 1)
}).catch(function () {})

function formatDate(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

// ── 仮想スクロール（extensions/templates/virtual-scroll.js を書影カード用に調整） ──
// 書影は縦長（2:3 相当）なので、行高は列幅から縦長比率で算出する
// 列間の間隔（アイテムの間隔設定）は動的、行間は棚板の描画幅を確保するため固定
// 設定の範囲（manifest と同じ 20〜50）。以前の範囲（4〜40）で保存された値が残っていても範囲内に収める
function _colGap() { return Math.max(20, Math.min(50, Number(skinSettings.item_gap) || 20)) }
// 列数の範囲（manifest と同じ 6〜12）
function _gridCols() { return Math.max(6, Math.min(12, Number(skinSettings.grid_cols) || 6)) }
// 本の並びの左右余白。.arc-shelf-grid 自体は棚板の背景を全幅で見せるため
// パディングを持たず、本の位置だけをこの分だけ内側にオフセットする
const _VS_SIDE_PAD = 54
// 行間（= 表紙の下端から次の行の表紙上端までの隙間）。タイトルは表紙の下・
// 棚板のさらに下に表示するため、ここに「棚板の可視部分 + 余白 + タイトル」を
// 収める。3つが重ならないよう、下のアイテムと混同しない程度に広めに取る
const _VS_ROW_GAP  = 70
const _VS_ASPECT   = 1.45 // 書影の縦横比（高さ / 幅）
const _VS_BUFFER   = 2

const vs_cols     = ref(6)
const vs_colW     = ref(160)
// 実際に使う列間の間隔。列数を優先するため、設定の間隔では列が入らないときはここだけ詰める（設定値は変えない）
const vs_colGap   = ref(20)
// 間隔を詰める前に確保する列幅の下限。これを割るようなら間隔を 0 まで詰め、それでも入らなければ列幅を縮める
const _VS_MIN_COL_W = 60
const vs_rowH     = ref(260)
const vs_startIdx = ref(0)
const vs_endIdx   = ref(60)

// 棚板の CSS 背景パターン（repeating-linear-gradient）を行高に同期させるための1行分の高さ
const arcSlotH = computed(function () { return vs_rowH.value + _VS_ROW_GAP })

let _vsState = null

function vsTotalH(count) {
  if (!count) return 0
  const rows = Math.ceil(count / vs_cols.value)
  if (rows === 0) return 0
  // 行間だけでなく最終行の後ろの隙間分も含める。ここを含めないと
  // .arc-shelf-grid の高さが最終行の下端でちょうど終わってしまい、
  // 最後の棚板の線だけボックスの外にはみ出して描画されない
  return rows * vs_rowH.value + rows * _VS_ROW_GAP
}
function vsItemLeft(globalIdx) {
  return _VS_SIDE_PAD + (globalIdx % vs_cols.value) * (vs_colW.value + vs_colGap.value)
}
function vsItemTop(globalIdx) {
  return Math.floor(globalIdx / vs_cols.value) * (vs_rowH.value + _VS_ROW_GAP)
}
function vsScrollToTop() {
  if (_vsState) _vsState.scrollEl.scrollTop = 0
  vs_startIdx.value = 0
  vs_endIdx.value = 60
}

function _vsRecalc() {
  if (!_vsState) return
  const { scrollEl, gridEl, getCount, onRangeChange } = _vsState
  const rawW = gridEl.clientWidth
  if (!rawW) { requestAnimationFrame(_vsRecalc); return }
  const gridW = Math.max(1, rawW - _VS_SIDE_PAD * 2)

  // 列数は設定どおり（優先）。設定の間隔だと列幅が下限を割るときは間隔を詰める（設定は変わらず、見た目だけ止まる）。
  // 以前は列幅の下限から列数を減らしていたため、列数と間隔を最大にすると最後の列が次の行に回っていた
  const cols = _gridCols()
  const maxGap = cols > 1 ? Math.floor((gridW - cols * _VS_MIN_COL_W) / (cols - 1)) : 0
  const colGap = Math.max(0, Math.min(_colGap(), maxGap))
  const colW = Math.max(1, (gridW - (cols - 1) * colGap) / cols)
  // rowH は表紙（書影画像）だけの高さ。タイトルは行間（_VS_ROW_GAP）側に収める
  const rowH = Math.round(colW * _VS_ASPECT)

  vs_cols.value = cols
  vs_colW.value = colW
  vs_colGap.value = colGap
  vs_rowH.value = rowH

  const count = getCount()
  if (!count) {
    vs_startIdx.value = 0
    vs_endIdx.value = 0
    return
  }

  const slotH = rowH + _VS_ROW_GAP
  // gridEl の直前にフォルダ行・空状態などが入るため、スクロール量から
  // グリッド自身の開始位置（offsetTop）を差し引いてから行位置を算出する
  const scrollT = Math.max(0, scrollEl.scrollTop - gridEl.offsetTop)
  const viewH = scrollEl.clientHeight
  const totalRows = Math.ceil(count / cols)

  const firstRow = Math.max(0, Math.floor(scrollT / slotH) - _VS_BUFFER)
  const visRows = Math.ceil(viewH / slotH) + _VS_BUFFER * 2
  const lastRow = Math.min(totalRows - 1, firstRow + visRows)

  vs_startIdx.value = firstRow * cols
  vs_endIdx.value = Math.min(count, (lastRow + 1) * cols)
  if (onRangeChange) onRangeChange(vs_startIdx.value, vs_endIdx.value)
}

function _vsOnScroll() {
  if (!_vsState || _vsState.raf) return
  _vsState.raf = requestAnimationFrame(() => {
    if (_vsState) { _vsState.raf = null; _vsRecalc() }
  })
}

function vsMount(scrollEl, gridEl, getCountFn, onRangeChange) {
  vsDestroy()
  _vsState = { scrollEl, gridEl, raf: null, getCount: getCountFn || (() => 0), onRangeChange }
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
function vsRecalcNow() { _vsRecalc() }

// 設定画面で列数・間隔を変更したらその場でグリッドに反映する
// （_vsRecalc は scroll/resize 起点でしか呼ばれず、設定変更は監視していないため）
watch(function () { return [skinSettings.grid_cols, skinSettings.item_gap] }, function () {
  vsScrollToTop()
  vsRecalcNow()
})

// ── 3D傾き演出 ─────────────────────────────────────────────────
// 左右に倒す（rotateZ）のではなく、上端が奥（画面の奥）へ少し倒れ込む
// rotateX + perspective を使う。棚の背板に立てかけているような、
// 台形にすぼまって見える効果になる。media_id を簡易ハッシュして
// 基準角度に少しだけ個体差を持たせる（決定的なので再描画してもガタつかない）
function bookTilt(mediaId) {
  if (!mediaId) return 5
  let h = 0
  for (let i = 0; i < mediaId.length; i++) h = (h * 31 + mediaId.charCodeAt(i)) | 0
  const t = (Math.abs(h) % 1000) / 1000
  const base = 5     // 基準の傾き（度）。すべての本が奥へ傾く
  const jitter = 2   // 個体差の幅
  return Math.round((base + t * jitter) * 10) / 10
}

// 名前が省かれているときだけ、マウスを乗せると全文を出す（T233。Skin の中は iframe で、本体のツールチップの層が届かないので自前で出す）
const nameTip = ref(null)   // { text, style } か null
function onTitleEnter(item, e) {
  const el = e.currentTarget
  if (!(el.scrollWidth > el.clientWidth + 1)) return
  const r = el.getBoundingClientRect()
  // 名前の左端にそろえて出す。右に収まらない（全文の幅の上限 480px）ときは右端にそろえる
  const style = r.left + 480 > window.innerWidth - 8
    ? { right: Math.max(8, window.innerWidth - r.right) + 'px', top: (r.top - 6) + 'px' }
    : { left: Math.max(8, r.left) + 'px', top: (r.top - 6) + 'px' }
  nameTip.value = { text: (item.filename || '').replace(/\.[^/.]+$/, ''), style: style }
}
function onTitleLeave() { nameTip.value = null }
