// ── ユーティリティ ─────────────────────────────────────────────

// サムネイル（カスタムサムネ含む）のキャッシュバスト用バージョン管理。
// thumb-generated はカードのサムネ URL 生成ロジックとは独立に発火するため、
// media_id ごとの版番号を共有 state として持ち、各カード・ヒーロー・詳細モーダルの
// 画像 URL に共通で付与することでブラウザキャッシュの残留を防ぐ（コアの useThumbVersion と同等の仕組み）。
const _thumbVersions = reactive(new Map())
function thumbVersion(mediaId) {
  return _thumbVersions.get(mediaId) ?? 0
}
api.events.onThumbGenerated(function(mediaId) {
  _thumbVersions.set(mediaId, (_thumbVersions.get(mediaId) ?? 0) + 1)
}).catch(function() {})

function formatDate(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

function formatDuration(ms) {
  if (!ms) return ''
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  if (h > 0) return `${h}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

function formatDurationJa(ms) {
  if (!ms) return ''
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  if (h > 0) return `${h}時間${m % 60}分${s % 60}秒`
  if (m > 0) return `${m}分${s % 60}秒`
  return `${s}秒`
}

// タグ入力ロック: カード単位で付与・解除（グローバルリスナーなし）
function onCardFocusIn(e) {
  if (!e.target.classList.contains('tag-bar__input')) return
  const card = e.currentTarget
  card.classList.add('cinema-card--locked')
  const row = card.closest('.cinema-shelf__row, .cinema-search-results__grid')
  if (row) row.classList.add('cinema-shelf-row--active')
  document.querySelectorAll('.cinema-shelf__card:hover:not(.cinema-card--locked), .cinema-search-item:hover:not(.cinema-card--locked)')
    .forEach(el => el.classList.add('cinema-card--freeze-hover'))
}
function onCardFocusOut(e) {
  if (!e.target.classList.contains('tag-bar__input')) return
  const card = e.currentTarget
  setTimeout(() => {
    card.classList.remove('cinema-card--locked')
    const row = card.closest('.cinema-shelf__row, .cinema-search-results__grid')
    if (row) row.classList.remove('cinema-shelf-row--active')
    document.querySelectorAll('.cinema-card--freeze-hover')
      .forEach(el => el.classList.remove('cinema-card--freeze-hover'))
  }, 200)
}
