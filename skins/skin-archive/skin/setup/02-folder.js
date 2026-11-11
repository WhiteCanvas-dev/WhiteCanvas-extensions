// ── フォルダ・タグ等の絞り込み（<left-panel> のフォルダツリー等と連携） ──
// folder-tree Extension 等がフォルダをクリックすると tab.filters（pill配列）に
// folder:/library:/tag: 等の pill が積まれる。これは useSkin.ts が skinFilters
// として公開している（コアの MediaProvider が effectiveQuery を組み立てる際に
// 使っているのと同じデータソース）。
//
// pill.value は「folder:{libraryId}:{path}」のようなクエリトークンそのもの
// なので、そのままクエリ文字列に連結できる（skin-cinema の 02-search.js のように
// オブジェクト形式へ変換する必要はない。こちらは searchPaged/count が受け取る
// クエリ構文がコアの検索バーと共通のため）。
//
// フォルダツリー UI 自体は自前実装せず <left-panel>（folder-tree Extension が
// 提供）をそのまま利用する。folder-tree はコア Extension のため常に存在する前提。

const activeFilterQuery = computed(function () {
  const parts = []
  for (const pill of skinFilters.value) {
    if (!pill.value) continue
    // type: pill はタブに残っていた以前の絞り込み（本スキン適用前からの状態）の
    // 可能性があるため無視する。本スキンは常に type:archive 固定であるべきで、
    // 他の type: と OR 結合されて対象外の種別まで表示されてしまうのを防ぐ
    if (/^type:/i.test(pill.value.trim())) continue
    parts.push(pill.value)
  }
  if (skinTextQuery.value && skinTextQuery.value.trim()) parts.push(skinTextQuery.value.trim())
  return parts.join(' ')
})
