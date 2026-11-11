// ── Skin 独自のプレーヤー（T164） ─────────────────────────────────
// ダブルクリック / Enter で、カバーフローの上に画面の 6 割ほどのパネルを重ねて開く。
// 動画は <video>、画像は <img>（どちらも thumb:// の ?size=full。動画は Range で読むのでシークが効く）、
// 書庫はページを 1 枚ずつ読む（api.archive）。Web ブックマーク等はコアのビューアーに任せる。
// 設定（音量・刻み・読み方向）はコアのビューアー設定を読み、閲覧記録・変換もコアと同じ口を使う

const player = reactive({
  open: false,
  index: -1,
  item: null,
  kind: '', // 'video' | 'image' | 'archive'
  loading: false,
  error: '',
  // 動画
  src: '',
  needsRemux: false,
  remuxing: false,
  playing: false,
  current: 0,
  duration: 0,
  volume: 0.2,
  muted: false,
  // 書庫
  pages: [],
  page: 0,
  pageSrc: '',
  // 見開き（2 ページ並べる）。spread はユーザーの選択、shown は今出している枚数（横長のページは 1 枚だけ）
  spread: false,
  pageSrc2: '',
  shown: 1,
  // 全画面（Fullscreen API。SkinFrame の iframe に allow="fullscreen" がある）
  fullscreen: false,
  // 上端に浮かぶ帯（ファイル名・ボタン）を出しているか。上端にマウスを近づけたときだけ出す
  topVisible: false,
})

// 上端からこの高さ以内にマウスがあれば帯を出す（帯そのものの高さ + 少し）
const TOP_HOVER_PX = 72
function onPlayerMouseMove(e) {
  const r = e.currentTarget.getBoundingClientRect()
  const near = e.clientY - r.top <= TOP_HOVER_PX
  if (player.topVisible !== near) player.topVisible = near
}

function onPlayerMouseLeave() {
  player.topVisible = false
}

// 動画のクリックは再生 / 停止、ダブルクリックは全画面。ダブルクリックの 1 回目で再生 / 停止が切り替わらないよう、
// クリックは少し待ってから処理し、その間にダブルクリックが来たら取り消す
const DBLCLICK_WAIT_MS = 230
let _clickTimer = null

function onVideoClick() {
  if (_clickTimer) return
  _clickTimer = setTimeout(function () { _clickTimer = null; togglePlay() }, DBLCLICK_WAIT_MS)
}

function onPlayerDblClick() {
  if (_clickTimer) { clearTimeout(_clickTimer); _clickTimer = null }
  toggleFullscreen()
}

let _viewerSettings = null
let _videoEl = null
let _panelEl = null
let _openSeq = 0
let _saveVolTimer = null

function viewerSettings() {
  if (_viewerSettings) return Promise.resolve(_viewerSettings)
  return api.viewer.getSettings().then(function (s) { _viewerSettings = s; return s }).catch(function () {
    // 読めなくても再生はする（コアのビューアーの既定値）
    _viewerSettings = { volumeMode: 'default', defaultVolume: 0.2, lastVolume: null, initialVolume: 0.2, volumeStep: 0.05, seekStepSec: 5, readingDirection: 'rtl' }
    return _viewerSettings
  })
}

function playerKind(item) {
  if (!item) return ''
  if (item.media_type === 'video') return 'video'
  if (item.media_type === 'image') return 'image'
  if (item.media_type === 'archive') return 'archive'
  return ''
}

function fullSrc(item) {
  return 'http://thumb.localhost/media/' + item.media_id + '?size=full'
}

// 開く。プレーヤーで扱えない種類（Web ブックマーク等）はコアのビューアーで開く
function openPlayer(index) {
  const item = itemAt(index)
  if (!item) return
  const kind = playerKind(item)
  if (!kind) { openInViewer(index); return }
  const seq = ++_openSeq
  resetPlayerMedia()
  player.open = true
  player.index = index
  player.item = item
  player.kind = kind
  player.loading = true
  player.error = ''
  // 帯は開いたときには出さない（上端にマウスを近づけたときだけ）。前の開閉で出ていた分も消す
  player.topVisible = false
  // 不在（ファイルが見つからない等）なら読みに行かず理由だけ出す（読めずに黒い画面のままになるのを避ける。閲覧も数えない）
  if (absentKind(item)) {
    player.error = absentLabel(item)
    player.loading = false
    return
  }
  // 開いたときに 1 回だけ記録する（書庫のページ送りでは数えない。コアのビューアーと同じ）
  api.media.recordView(item.media_id).catch(function () {})
  viewerSettings().then(function (s) {
    if (seq !== _openSeq) return
    player.volume = s.initialVolume
    player.muted = s.initialVolume === 0
    player.spread = !!s.defaultSpread
    if (kind === 'video') return prepareVideo(item, seq)
    if (kind === 'archive') return prepareArchive(item, seq)
    player.src = fullSrc(item)
  }).catch(function (e) {
    if (seq === _openSeq) player.error = String(e)
  }).then(function () {
    if (seq === _openSeq && kind !== 'video') player.loading = false
  })
}

function resetPlayerMedia() {
  if (_videoEl) { try { _videoEl.pause() } catch (_) {} }
  if (_pageSeekTimer) { clearTimeout(_pageSeekTimer); _pageSeekTimer = null }
  player.src = ''
  player.needsRemux = false
  player.remuxing = false
  player.playing = false
  player.current = 0
  player.duration = 0
  player.pages = []
  player.page = 0
  player.pageSrc = ''
  player.pageSrc2 = ''
  player.shown = 1
}

// 動画: TS 形式で変換済みが無ければ、そのままでは再生できないので変換を案内する（コアのビューアーと同じ判断）。
// 書庫の中の動画は変換の対象外（元ファイルが書庫の中にあるため）
function prepareVideo(item, seq) {
  if (item.is_virtual) { player.src = fullSrc(item); return }
  return api.media.playbackInfo(item.media_id).then(function (info) {
    if (seq !== _openSeq) return
    if (info.actual_format === 'mpegts' && !info.has_remux_cache) {
      player.needsRemux = true
      player.loading = false
      return
    }
    player.src = fullSrc(item)
  })
}

function remuxAndPlay() {
  const item = player.item
  if (!item || player.remuxing) return
  const seq = _openSeq
  player.remuxing = true
  player.error = ''
  api.media.remux(item.media_id).then(function () {
    if (seq !== _openSeq) return
    player.remuxing = false
    player.needsRemux = false
    player.loading = true
    // 変換後は ?size=full が remux.mp4 を返す。同じ URL だとキャッシュが使われるので印を付ける
    player.src = fullSrc(item) + '&remux=' + Date.now()
  }).catch(function (e) {
    if (seq !== _openSeq) return
    player.remuxing = false
    player.error = api.i18n.t('coverflow.player.remuxFailed') + ' ' + String(e)
  })
}

// 書庫: 画像のページをパス順に並べ、読み方向に従って送る
function prepareArchive(item, seq) {
  return api.archive.listPages(item.media_id).then(function (pages) {
    if (seq !== _openSeq) return
    player.pages = pages
    player.page = 0
    if (pages.length === 0) { player.error = api.i18n.t('coverflow.player.archiveEmpty'); return }
    return loadArchivePage(seq)
  })
}

// 画像の縦横（見開きで横長のページを見分けるため）。読めなければ null
function imageSize(url) {
  return new Promise(function (resolve) {
    const img = new Image()
    img.onload = function () { resolve({ w: img.naturalWidth, h: img.naturalHeight }) }
    img.onerror = function () { resolve(null) }
    img.src = url
  })
}

// 今のページを読む。見開きなら次のページも読み、どちらかが横長ならデフォルトのビューアーと同じく 1 枚だけ出す
function loadArchivePage(seq) {
  const item = player.item
  const page = player.page
  const spread = player.spread
  const entry1 = player.pages[page]
  const entry2 = spread ? player.pages[page + 1] : null
  if (!item || !entry1) return Promise.resolve()
  const stale = function () { return seq !== _openSeq || player.page !== page || player.spread !== spread }
  player.loading = true
  return Promise.all([
    api.archive.readPage(item.media_id, entry1),
    entry2 ? api.archive.readPage(item.media_id, entry2) : Promise.resolve(''),
  ]).then(function (urls) {
    if (stale()) return
    if (!urls[1]) return [urls, null]
    return Promise.all([imageSize(urls[0]), imageSize(urls[1])]).then(function (sizes) { return [urls, sizes] })
  }).then(function (r) {
    if (!r || stale()) return
    const urls = r[0]
    const sizes = r[1]
    const wide = function (sz) { return !!sz && sz.w > sz.h }
    const two = !!urls[1] && !(wide(sizes[0]) || wide(sizes[1]))
    player.pageSrc = urls[0]
    player.pageSrc2 = two ? urls[1] : ''
    player.shown = two ? 2 : 1
    player.loading = false
  }).catch(function (e) {
    if (seq !== _openSeq) return
    player.error = String(e)
    player.loading = false
  })
}

// 見開き / 単独の切り替え（このプレーヤーの中だけ。ビューアー設定は変えない）
function toggleSpread() {
  if (player.kind !== 'archive') return
  player.spread = !player.spread
  loadArchivePage(_openSeq)
}

// ページ番号の表示（見開きで 2 枚出しているときは「3-4」）
function pageLabel() {
  return player.shown === 2 ? (player.page + 1) + '-' + (player.page + 2) : String(player.page + 1)
}

// ページのシークバー。ドラッグ中は番号だけをすぐ変え、読み込みは手を止めてから（何百ページの書庫で毎回読まないように）。
// 離したとき（change）はすぐ読む。古い読み込みの結果は loadArchivePage が捨てる
const PAGE_SEEK_WAIT_MS = 120
let _pageSeekTimer = null

function setPageFromBar(e) {
  const n = Math.max(0, Math.min(player.pages.length - 1, Math.round(Number(e.target.value))))
  if (n === player.page && player.pageSrc) return false
  player.page = n
  return true
}

function onPageInput(e) {
  if (player.kind !== 'archive' || !setPageFromBar(e)) return
  if (_pageSeekTimer) clearTimeout(_pageSeekTimer)
  _pageSeekTimer = setTimeout(function () { _pageSeekTimer = null; loadArchivePage(_openSeq) }, PAGE_SEEK_WAIT_MS)
}

function onPageChange(e) {
  if (player.kind !== 'archive') return
  setPageFromBar(e)
  if (_pageSeekTimer) { clearTimeout(_pageSeekTimer); _pageSeekTimer = null }
  loadArchivePage(_openSeq)
}

// 見開きで 2 枚出しているときは 2 ページずつ進む（戻るときも見開きなら 2 ページ）
function turnPage(delta) {
  if (player.kind !== 'archive' || player.pages.length === 0) return
  const step = delta > 0 ? (player.shown || 1) : (player.spread ? 2 : 1)
  const next = Math.max(0, Math.min(player.pages.length - 1, player.page + (delta > 0 ? step : -step)))
  if (next === player.page) return
  player.page = next
  loadArchivePage(_openSeq)
}

// 右綴じ（rtl）か。ビューアー設定の読み方向（読めなければ右綴じ）
function readingRtl() {
  return !_viewerSettings || _viewerSettings.readingDirection !== 'ltr'
}

// ← → の向き。右綴じは ← が次のページ
function arrowPage(isRight) {
  turnPage(isRight === readingRtl() ? -1 : 1)
}

function closePlayer() {
  if (player.fullscreen) exitFullscreen()
  _openSeq++
  resetPlayerMedia()
  player.open = false
  player.item = null
  player.kind = ''
  player.error = ''
  player.loading = false
  player.topVisible = false
  if (_clickTimer) { clearTimeout(_clickTimer); _clickTimer = null }
  if (_rootEl) _rootEl.focus({ preventScroll: true })
}

// 前後のアイテムへ（カバーフローも一緒に動く）。プレーヤーで扱えない種類は飛ばさずコアのビューアーに任せる
function playerStep(delta) {
  const next = clampIndex(player.index + delta)
  if (next === player.index) return
  moveTo(next)
  openPlayer(next)
}

function openPlayerInViewer() {
  const index = player.index
  closePlayer()
  openInViewer(index)
}

// ── 動画の操作 ──────────────────────────────────────────────
function mountPlayerVideo(el) {
  _videoEl = el
  el.volume = player.volume
  el.muted = player.muted
}

function mountPlayerPanel(el) {
  _panelEl = el
}

function onVideoEvent(e) {
  const v = e.target
  switch (e.type) {
    case 'loadedmetadata': player.duration = v.duration || 0; player.loading = false; v.play().catch(function () {}); break
    case 'timeupdate': player.current = v.currentTime; break
    case 'play': player.playing = true; break
    case 'pause': case 'ended': player.playing = false; break
    case 'error': player.loading = false; player.error = api.i18n.t('coverflow.player.cannotPlay'); break
  }
}

function togglePlay() {
  if (!_videoEl || player.kind !== 'video') return
  if (_videoEl.paused) _videoEl.play().catch(function () {})
  else _videoEl.pause()
}

function seekTo(sec) {
  if (!_videoEl || !player.duration) return
  _videoEl.currentTime = Math.max(0, Math.min(player.duration, sec))
  player.current = _videoEl.currentTime
}

function seekBy(delta) {
  if (_videoEl) seekTo(_videoEl.currentTime + delta)
}

function onSeekInput(e) {
  seekTo(Number(e.target.value))
}

function setVolume(v) {
  const vol = Math.max(0, Math.min(1, Math.round(v * 100) / 100))
  player.volume = vol
  player.muted = vol === 0
  if (_videoEl) { _videoEl.volume = vol; _videoEl.muted = vol === 0 }
  // 「前回の音量を引き継ぐ」ならビューアーと共有する（動かしている間は書き込みを間引く）
  if (_viewerSettings && _viewerSettings.volumeMode === 'inherit') {
    _viewerSettings.lastVolume = vol
    _viewerSettings.initialVolume = vol
    if (_saveVolTimer) clearTimeout(_saveVolTimer)
    _saveVolTimer = setTimeout(function () { api.viewer.saveVolume(vol).catch(function () {}) }, 300)
  }
}

function onVolumeInput(e) {
  setVolume(Number(e.target.value))
}

function toggleMute() {
  if (!_videoEl) return
  if (player.muted || player.volume === 0) {
    setVolume(player.volume > 0 ? player.volume : (_viewerSettings ? _viewerSettings.defaultVolume : 0.2) || 0.2)
  } else {
    player.muted = true
    _videoEl.muted = true
  }
}

function volumeStep() {
  return _viewerSettings ? _viewerSettings.volumeStep : 0.05
}

let _pageWheelAcc = 0
let _pageWheelResetTimer = null
const PAGE_WHEEL_STEP = 80

function onPlayerWheel(e) {
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  if (player.kind === 'video') {
    setVolume(player.volume + (delta < 0 ? 1 : -1) * volumeStep())
    return
  }
  // 書庫: 下に回すと次のページ（読み方向に関係なく）。動かし続けている間だけためる
  if (player.kind !== 'archive') return
  _pageWheelAcc += e.deltaMode === 1 ? delta * PAGE_WHEEL_STEP : delta
  if (Math.abs(_pageWheelAcc) >= PAGE_WHEEL_STEP) {
    turnPage(_pageWheelAcc > 0 ? 1 : -1)
    _pageWheelAcc = 0
  }
  if (_pageWheelResetTimer) clearTimeout(_pageWheelResetTimer)
  _pageWheelResetTimer = setTimeout(function () { _pageWheelAcc = 0 }, 200)
}

function seekStep() {
  return _viewerSettings ? _viewerSettings.seekStepSec : 5
}

// ── 全画面（パネルだけを全画面にする） ───────────────────────────
function toggleFullscreen() {
  if (player.fullscreen) { exitFullscreen(); return }
  if (!_panelEl || !_panelEl.requestFullscreen) return
  _panelEl.requestFullscreen().catch(function (e) { console.warn('[skin-coverflow] 全画面にできません:', e) })
}

function exitFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(function () {})
}

document.addEventListener('fullscreenchange', function () {
  player.fullscreen = !!document.fullscreenElement
})

// 全画面にするとフォーカスが Skin のルート（@keydown="onKey"）から外れ、キーがルートまで届かなくなる。
// プレーヤーを開いている間は、ルートの外に落ちたキーもここで拾ってプレーヤーに渡す（ルートの中なら onKey が受ける）
document.addEventListener('keydown', function (e) {
  if (!player.open) return
  if (_rootEl && _rootEl.contains(e.target)) return
  onPlayerKey(e)
})

// ── キー（プレーヤーを開いている間。02-input.js の onKey から呼ばれる） ─────────
function onPlayerKey(e) {
  const tag = e.target && e.target.tagName
  // シークバー・音量のスライダーにフォーカスがあるときの ← → はスライダーに任せる
  if (tag === 'INPUT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) return
  let handled = true
  switch (e.key) {
    case 'Escape':
      // 全画面中は全画面だけを解く（WebView2 では Esc でブラウザが全画面を解かないため自分で解く）。全画面でなければ閉じる
      if (player.fullscreen || document.fullscreenElement) exitFullscreen()
      else closePlayer()
      break
    case ' ': togglePlay(); break
    case 'ArrowLeft':
      if (player.kind === 'video') seekBy(-seekStep())
      else if (player.kind === 'archive') arrowPage(false)
      else playerStep(-1)
      break
    case 'ArrowRight':
      if (player.kind === 'video') seekBy(seekStep())
      else if (player.kind === 'archive') arrowPage(true)
      else playerStep(1)
      break
    case 'ArrowUp': if (player.kind === 'video') setVolume(player.volume + volumeStep()); break
    case 'ArrowDown': if (player.kind === 'video') setVolume(player.volume - volumeStep()); break
    case 'PageUp': playerStep(-1); break
    case 'PageDown': playerStep(1); break
    case 'f': case 'F': toggleFullscreen(); break
    default: handled = false
  }
  if (handled) e.preventDefault()
}

function formatClock(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0
  const s = Math.floor(sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const pad = function (n) { return (n < 10 ? '0' : '') + n }
  return h > 0 ? h + ':' + pad(m) + ':' + pad(ss) : m + ':' + pad(ss)
}
