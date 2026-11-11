// ── 位置と動き ───────────────────────────────────────────────
// target: 止まる先の番号（整数）。pos: 今描いている位置（小数）。pos を target へ毎フレーム寄せて滑らかに動かす。
// ドラッグ中は pos を指に合わせて直接動かし、離したら一番近い番号を target にする
const target = ref(0)
const pos = ref(0)
const dragging = ref(false)
// 中央が止まった番号（止まって 280ms。右パネルの追従に使う）
const settledIndex = ref(-1)
// L サイズを頼む番号（同じアイテムに 1.5 秒止まったときだけ）。L は初回の生成に数秒かかり、その間は
// thumb:// の要求が 1 つずつしか処理されず、左右に入ってくるアイテムのサムネまで待たされる。
// 流している間・クリックで送っている間は頼まず、止まって眺めるときだけ高画質にする
const largeIndex = ref(-1)
const LARGE_DELAY_MS = 1500
let _settleTimer = null
let _largeTimer = null
let _raf = null
let _lastTs = 0

function clampIndex(i) {
  const max = Math.max(0, provTotal.value - 1)
  return Math.max(0, Math.min(max, Math.round(i)))
}

// 動き出したら止まった判定を取り消す（L サイズの予約も）
function resetSettle() {
  settledIndex.value = -1
  largeIndex.value = -1
  if (_settleTimer) { clearTimeout(_settleTimer); _settleTimer = null }
  if (_largeTimer) { clearTimeout(_largeTimer); _largeTimer = null }
}

function isStill() {
  return !dragging.value && Math.abs(pos.value - target.value) < 0.01
}

function scheduleSettle() {
  resetSettle()
  const at = target.value
  _settleTimer = setTimeout(function () {
    _settleTimer = null
    if (isStill() && target.value === at) {
      settledIndex.value = at
      onSettled(at)
    }
  }, 280)
  _largeTimer = setTimeout(function () {
    _largeTimer = null
    if (isStill() && target.value === at) largeIndex.value = at
  }, LARGE_DELAY_MS)
}

function tick(ts) {
  _raf = null
  const dt = _lastTs ? Math.min(64, ts - _lastTs) : 16.7
  _lastTs = ts
  if (dragging.value) return
  const diff = target.value - pos.value
  if (Math.abs(diff) < 0.002) {
    pos.value = target.value
    _lastTs = 0
    scheduleSettle()
    return
  }
  // フレーム時間によらず同じ速さで寄せる（60fps で 1 フレーム 18%）
  const k = 1 - Math.pow(1 - 0.18, dt / 16.7)
  // 遠くへ飛ぶとき（スクラバー・Home / End）は途中の何千枚も描かないよう、残りが多ければ手前まで瞬間移動する
  if (Math.abs(diff) > 12) pos.value = target.value - Math.sign(diff) * 12
  pos.value += (target.value - pos.value) * k
  startAnim()
}

function startAnim() {
  if (_raf === null) _raf = requestAnimationFrame(tick)
}

function moveTo(index) {
  const next = clampIndex(index)
  if (next === target.value && Math.abs(pos.value - next) < 0.002) return
  target.value = next
  resetSettle()
  requestAround()
  startAnim()
}
function moveBy(delta) { moveTo(target.value + delta) }

// アニメーションなしで移動する（一覧の入れ替え直後）
function jumpTo(index, silent) {
  const next = clampIndex(index)
  target.value = next
  pos.value = next
  if (!silent) requestAround()
  scheduleSettle()
}

// 正方形の枠に元の縦横比のまま収める大きさ。サムネの画像は数百 px なので CSS の max-width だけだと拡大されず小さく描かれる。
// 縦横が分からないもの（Web ブックマークの一部など）は 4:3 として扱う
function fitStyle(item, size) {
  const w = item && item.width > 0 ? item.width : 4
  const h = item && item.height > 0 ? item.height : 3
  const scale = size / Math.max(w, h)
  return { width: Math.round(w * scale) + 'px', height: Math.round(h * scale) + 'px' }
}

// L サイズ（?size=l）は元ファイルを開いて作るので、書庫本体と書庫の中のファイル（バーチャル展開の子）では作れず、
// 灰色のプレースホルダー（320×320 の SVG）が返る。重ねるとサムネが消えたように見えるので最初から頼まない
function canUseLarge(item) {
  return !!item && item.media_type !== 'archive' && !item.is_virtual && !absentKind(item)
}

// 不在の種類（デフォルト表示の ThumbnailCell と同じ優先順。無ければ null）。不在のアイテムが一覧に来るのは
// 設定「グリッドビューに不在ファイルを表示する」がオンのときだけで（<media-provider> がその設定に従う）、
// Skin は隠さず、薄くして右上に印を出すだけにする（ファイルの状態はユーザーに正直に見せる）
function absentKind(item) {
  if (!item) return null
  if (item.presence_status === 'unmounted') return 'unmounted'
  if (item.is_virtual && item.parent_presence_status && item.parent_presence_status !== 'present') return 'parent'
  if (item.presence_status === 'absent') return 'file'
  if (item.presence_status === 'source_removed') return 'sourceRemoved'
  return null
}
function absentLabel(item) {
  const kind = absentKind(item)
  return kind ? api.i18n.t('coverflow.absent.' + kind) : ''
}

// L サイズを読み終えたら出す。下の通常サムネより大きくなければ（プレースホルダー・元が小さい画像）出さずに外す
function onLargeLoad(e) {
  const img = e.target
  const base = img.previousElementSibling
  if (base && base.naturalWidth && img.naturalWidth <= base.naturalWidth) {
    img.remove()
    return
  }
  img.classList.add('is-loaded')
}

// ── 描く枚数と 1 枚ごとの置き方 ─────────────────────────────────
// 中央の前後 visibleSpan() 枚だけを描く。d = その番号 - 今の位置。|d| < 1 の間は中央の姿と左右の姿を補間する
const cfSlots = computed(function () {
  const total = provTotal.value
  if (total === 0 || stageW.value === 0) return []
  const p = pos.value
  const span = visibleSpan()
  const size = itemSize.value
  const cGap = centerGap()
  const sGap = sideGap()
  const angle = tiltAngle()
  // 左右は奥へ大きく下げる（浅いと傾いた手前の辺が中央と同じくらい大きく見える）
  const depth = size * 0.95
  const from = Math.max(0, Math.floor(p) - span)
  const to = Math.min(total - 1, Math.ceil(p) + span)
  const slots = []
  for (let i = from; i <= to; i++) {
    const d = i - p
    const a = Math.min(1, Math.abs(d))
    const sign = d < 0 ? -1 : 1
    const x = sign * (a * cGap + Math.max(0, Math.abs(d) - 1) * sGap)
    const rot = -sign * a * angle
    const z = -a * depth
    const center = i === target.value
    const item = itemAt(i)
    slots.push({
      index: i,
      item: item,
      center: center,
      hires: center && largeIndex.value === i && canUseLarge(item),
      absent: absentKind(item),
      imgStyle: fitStyle(item, size),
      style: {
        width: size + 'px',
        height: size + 'px',
        marginLeft: (-size / 2) + 'px',
        transform: 'translate3d(' + x.toFixed(1) + 'px, 0, ' + z.toFixed(1) + 'px) rotateY(' + rot.toFixed(2) + 'deg)',
        // 中央に近いものほど手前に重ねる
        zIndex: String(1000 - Math.round(Math.abs(d) * 10)),
      },
    })
  }
  return slots
})

// 舞台の CSS 変数（床の線の高さ・遠近の強さ）
const stageVars = computed(function () {
  const size = itemSize.value
  return {
    '--cf-size': size + 'px',
    '--cf-perspective': Math.round(size * 3.2) + 'px',
  }
})

const centerItem = computed(function () { return itemAt(target.value) })

// 設定画面で傾き・間隔を変えたらその場で描き直す（cfSlots は skinSettings を読んでいるので自動）。
// 大きさが変わったら描く枚数も変わるので、前後を取り直す
watch(function () { return [stageW.value, skinSettings.item_spacing] }, function () { requestAround() })
