// ── 操作 ────────────────────────────────────────────────────
// ← → / ホイール / ドラッグ / 左右のクリックで中央を動かす。ダブルクリック / Enter は Skin 独自のプレーヤー（03-player.js）、
// 右クリックはコアのメニュー。右パネルは自動では開かない（中央をクリックしても開かない）。中央のアイテムを
// 右パネルに渡しておくだけなので、ユーザーが右端のボタンで開けば今の中央の詳細が出て、動かせば追従する

// open: false — 閉じていれば開かず、開いていれば中身だけ差し替える
function setPanelMedia(item) {
  api.panel.setMedia(item, { open: false }).catch(function () {})
}

function onSettled(index) {
  const item = itemAt(index)
  if (item) setPanelMedia(item)
}

// コアのビューアーで開く（プレーヤーの「デフォルトのビューアーで開く」と、プレーヤーで開けない種類）。
// デフォルト表示のダブルクリック（MediaGrid.vue）と同じく、一覧（タブの検索・絞り込み・並び順に従う）の読み込み済みの
// アイテムを全部渡し、ビューアー内で前後に送れるようにする。Web ブックマークはビューアーで送れないので除く
function openInViewer(index) {
  const item = itemAt(index)
  if (!item) return
  const items = (provItems.value || []).filter(function (it) { return it && it.media_type !== 'web_bookmark' })
  api.media.open(item.media_id, items).catch(console.error)
}

// ページ送り: 片側に見えている枚数 + 1 だけ進む（右に 5 枚見えていれば 6 枚。それまで画面の外だった 1 枚目が中央に来て、
// 見えていた 5 枚は反対側へ移る）。見えている枚数は窓の幅・右パネルの開閉・間隔の設定で変わるので、押したときに数える。
// 3D の変形後の見た目の箱（getBoundingClientRect）の中心が舞台の中にあるものを「見えている」とし、左右の多い方を使う
// （端に近いと片側が少なくなるため）
function pageSize() {
  if (!_stageEl) return 6
  const sr = _stageEl.getBoundingClientRect()
  let left = 0
  let right = 0
  const items = _stageEl.querySelectorAll('.cf-item')
  for (let i = 0; i < items.length; i++) {
    const idx = Number(items[i].dataset.index)
    if (idx === target.value) continue
    const r = items[i].getBoundingClientRect()
    const cx = (r.left + r.right) / 2
    if (cx <= sr.left || cx >= sr.right) continue
    if (idx < target.value) left++
    else right++
  }
  return Math.max(left, right, 1) + 1
}

function movePage(dir) {
  moveBy(dir * pageSize())
}

function onKey(e) {
  // プレーヤーを開いている間のキーはプレーヤーが受ける（03-player.js）
  if (player.open) { onPlayerKey(e); return }
  // 検索欄などの入力中は横取りしない
  const tag = e.target && e.target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return
  let handled = true
  switch (e.key) {
    case 'ArrowLeft': moveBy(-1); break
    case 'ArrowRight': moveBy(1); break
    case 'PageUp': movePage(-1); break
    case 'PageDown': movePage(1); break
    case 'Home': moveTo(0); break
    case 'End': moveTo(provTotal.value - 1); break
    case 'Enter': openPlayer(target.value); break
    default: handled = false
  }
  if (handled) e.preventDefault()
}

// ホイール: マウスの縦ホイールもトラックパッドの横スクロールも横の移動にする（量の大きい方を使う）。
// トラックパッドは細かい量が連続で来るので、一定量たまるごとに 1 枚送る
let _wheelAcc = 0
let _wheelResetTimer = null
const WHEEL_STEP = 60
function onWheel(e) {
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  // deltaMode 1（行単位）のマウスは 1 行 = 1 枚
  const px = e.deltaMode === 1 ? delta * WHEEL_STEP : delta
  _wheelAcc += px
  const steps = _wheelAcc > 0 ? Math.floor(_wheelAcc / WHEEL_STEP) : Math.ceil(_wheelAcc / WHEEL_STEP)
  if (steps !== 0) {
    _wheelAcc -= steps * WHEEL_STEP
    moveBy(steps)
  }
  if (_wheelResetTimer) clearTimeout(_wheelResetTimer)
  _wheelResetTimer = setTimeout(function () { _wheelAcc = 0 }, 200)
}

// ドラッグ: 指の移動量を左右の間隔で割った分だけ位置を動かす。離したときの速さで少し余分に流す
let _drag = null
// ドラッグを離した直後のクリックだけを無視する（離した位置のアイテムが中央へ動いたり右パネルが開いたりしないように）。
// 印のままにすると、ドラッグの click が舞台に落ちて消費されなかったとき次のクリックまで飲み込むので、時刻で区切る
let _dragEndedAt = 0
function onPointerDown(e) {
  if (e.button !== 0) return
  if (_rootEl) _rootEl.focus({ preventScroll: true })
  _drag = { id: e.pointerId, startX: e.clientX, startPos: pos.value, lastX: e.clientX, lastT: performance.now(), v: 0, moved: false, el: e.currentTarget }
}
function onPointerMove(e) {
  if (!_drag || e.pointerId !== _drag.id) return
  const dx = e.clientX - _drag.startX
  if (!_drag.moved) {
    if (Math.abs(dx) < 5) return
    // 5px 動いたらドラッグとして扱う（それ未満はクリック）
    _drag.moved = true
    dragging.value = true
    resetSettle()
    try { _drag.el.setPointerCapture(e.pointerId) } catch (_) {}
  }
  const now = performance.now()
  const dt = Math.max(1, now - _drag.lastT)
  _drag.v = (e.clientX - _drag.lastX) / dt
  _drag.lastX = e.clientX
  _drag.lastT = now
  const max = Math.max(0, provTotal.value - 1)
  pos.value = Math.max(-0.4, Math.min(max + 0.4, _drag.startPos - dx / Math.max(8, sideGap())))
}
function onPointerUp(e) {
  if (!_drag || e.pointerId !== _drag.id) return
  const wasDrag = _drag.moved
  const fling = -_drag.v * 180 / Math.max(8, sideGap())
  _drag = null
  if (!wasDrag) return
  _dragEndedAt = performance.now()
  dragging.value = false
  target.value = clampIndex(pos.value + fling)
  resetSettle()
  requestAround()
  startAnim()
}

function onItemClick(slot) {
  if (performance.now() - _dragEndedAt < 250) return
  if (slot.index !== target.value) { moveTo(slot.index); return }
  // 止まる前（280ms）にクリックされても右パネルの中身が今の中央になるよう、すぐ渡す（開きはしない）
  if (slot.item) setPanelMedia(slot.item)
}
function onItemDblClick(slot) {
  if (slot.item) openPlayer(slot.index)
}
function onItemContextMenu(slot, e) {
  if (!slot.item) return
  api.ui.showContextMenu({ mediaId: slot.item.media_id, x: e.clientX, y: e.clientY }).catch(console.error)
}

// スクラバー（下の位置のスライダー）。何万件あっても一気に飛べる
function onScrub(e) {
  moveTo(Number(e.target.value))
}
