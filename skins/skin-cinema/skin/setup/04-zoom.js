// ── カードズーム: 画面端はみ出し防止 ───────────────────────────
// transform-origin X/Y を動的調整してズームが viewport から飛び出さないようにする

const _ZOOM_S      = 1.7
const _ZOOM_MARGIN = 8  // viewport端からの最小余白(px)

// ナビボタンとズームカードの重なりをシェルフ単位で管理
// 重なる側のナビを非表示にして「矢印がカードの上に乗る」現象を防ぐ
const navOverlapLeft  = reactive({})
const navOverlapRight = reactive({})

function onCardEnter(e) {
  const card = e.currentTarget

  // getBoundingClientRect はカードの transform(scale) に影響されるため使わない。
  // offsetParent.getBoundingClientRect().left + card.offsetLeft で transform 非依存の viewport X を得る。
  const w = card.offsetWidth
  const S = _ZOOM_S
  let ox = w / 2

  const offsetParentEl = card.offsetParent
  const parentLeft = offsetParentEl ? offsetParentEl.getBoundingClientRect().left : 0
  const cardLeft = parentLeft + card.offsetLeft

  const shelfRow       = card.closest('.cinema-shelf__row')
  const searchResults  = card.closest('.cinema-search-results')
  const boundsEl       = shelfRow ?? searchResults
  const cb             = boundsEl ? boundsEl.getBoundingClientRect() : { left: 0, right: window.innerWidth }
  const leftBound  = cb.left  + _ZOOM_MARGIN
  const rightBound = cb.right - _ZOOM_MARGIN

  const scaledLeft  = cardLeft + ox * (1 - S)
  const scaledRight = cardLeft + ox + (w - ox) * S

  const hitsLeft  = scaledLeft  < leftBound
  const hitsRight = scaledRight > rightBound

  if (hitsLeft) {
    ox = (leftBound - cardLeft) / (1 - S)
  } else if (hitsRight) {
    ox = (rightBound - cardLeft - w * S) / (1 - S)
  }

  ox = Math.max(0, Math.min(w, ox))

  // ズームがナビボタン（72px幅）と重なる端カードの場合、そちら側のナビを隠す
  const shelfId = card.closest('.cinema-shelf')?.dataset?.shelfId
  if (shelfId) {
    navOverlapLeft[shelfId]  = hitsLeft
    navOverlapRight[shelfId] = hitsRight
  }

  // Y 方向: ナビバーに重ならないよう transform-origin の Y を動的に調整する
  const h = card.offsetHeight
  let oy = h * 0.8
  // tool-bar は Vue コンポーネントのため DOM タグ名では検索できない。クラス名で取得する。
  const navBar = document.querySelector('.cinema-nav-bar')
  if (navBar) {
    const topBound = navBar.getBoundingClientRect().bottom + _ZOOM_MARGIN
    const cardTop  = card.getBoundingClientRect().top
    const scaledTop = cardTop - oy * (S - 1)
    if (scaledTop < topBound) {
      oy = Math.max(0, (cardTop - topBound) / (S - 1))
    }
  }

  card.style.transformOrigin = `${(ox / w * 100).toFixed(1)}% ${(oy / h * 100).toFixed(1)}%`
}

function onCardLeave(e) {
  // transform-origin はリセット不要（フラッシュ防止）
  const card = e.currentTarget
  const shelfId = card.closest('.cinema-shelf')?.dataset?.shelfId
  if (shelfId) {
    navOverlapLeft[shelfId]  = false
    navOverlapRight[shelfId] = false
  }
}
