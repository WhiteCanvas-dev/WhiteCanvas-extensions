// フォルダツリーパネル Extension
// app.source.list() / folderList() でソース・フォルダを取得し、
// HTML ツリーを生成して app.ui.setSidePanelHtml() で描画する。
// クリックは panel-action フックで受け取る。行のクリックで絞り込み、横の展開ボタンで開閉する（T226）。

// ── i18n ──────────────────────────────────────────────────────
app.i18n.registerLocale('ja', {
  'folderTree.header':              'フォルダ',
  'folderTree.showAll':             '全件表示',
  'folderTree.noSources':           'ソースが登録されていません',
  'folderTree.navTooltip':          'フォルダ',
  'folderTree.sourceSuggestion':    'ソース',
  'folderTree.folderSuggestion':    'フォルダ',
  'folderTree.expand':              '開く',
  'folderTree.collapse':            '閉じる',
  'folderTree.loading':             'フォルダの一覧を読み込んでいます…',
  'folderTree.loadingHint':         '起動した直後は、ライブラリの確認（起動時のスキャン）が終わるまで時間がかかることがあります',
  'folderTree.rescanFolder':        'このフォルダを再スキャン',
  'folderTree.rescanSource':        'このソースを再スキャン',
});
app.i18n.registerLocale('en', {
  'folderTree.header':              'Folders',
  'folderTree.showAll':             'Show All',
  'folderTree.noSources':           'No sources registered',
  'folderTree.navTooltip':          'Folders',
  'folderTree.sourceSuggestion':    'Source',
  'folderTree.folderSuggestion':    'Folder',
  'folderTree.expand':              'Expand',
  'folderTree.collapse':            'Collapse',
  'folderTree.loading':             'Loading the folder list…',
  'folderTree.loadingHint':         'Right after startup, this can take a while until the library check (startup scan) finishes',
  'folderTree.rescanFolder':        'Rescan this folder',
  'folderTree.rescanSource':        'Rescan this source',
});

var state = {
  sources: [],
  folders: [],
  expandedIds: {},   // { nodeId: true }
  activeFilter: null, // { label, value } | null
  loading: false,    // フォルダ一覧を読んでいる間（T225）
  loaded: false      // 一度でも読み終えたか
};

// ── ツリー構築 ─────────────────────────────────────────────────

function getParentRelPath(relPath) {
  var idx = Math.max(relPath.lastIndexOf('/'), relPath.lastIndexOf('\\'));
  return idx > 0 ? relPath.slice(0, idx) : null;
}

function buildTree() {
  return state.sources.map(function (src) {
    // FolderEntry は camelCase（Rust #[serde(rename_all = "camelCase")]）
    var srcFolders = state.folders
      .filter(function (f) { return f.libraryId === src.library_id; })
      .sort(function (a, b) { return a.relPath < b.relPath ? -1 : 1; });

    function makeNode(libraryId, relPath, name, storagePath) {
      return {
        id: 'fld:' + libraryId + ':' + relPath,
        relPath: relPath,
        label: name,
        filterLabel: 'folder: ' + name,
        filterValue: 'folder:' + libraryId + ':' + storagePath.replace(/ /g, '%20'),
        libraryId: libraryId,
        storagePath: storagePath,
        children: [],
        hasChildren: false
      };
    }

    var nodeMap = {};
    srcFolders.forEach(function (f) {
      nodeMap[f.relPath] = makeNode(f.libraryId, f.relPath, f.name, f.storagePath);
    });

    // folderList() は「直接ファイルを持つフォルダ」しか返さないので、Photos/Animals のように
    // サブフォルダだけを持つ中間フォルダ（Photos）は無い。親をたどって足りない分を補う
    // （folder: フィルターは前方一致なので、中間フォルダを選べば配下がまとめて出る）。
    // storagePath は末尾が relPath と一致するので、その手前の部分をソース側の接頭辞として使う
    srcFolders.forEach(function (f) {
      var prefix = f.storagePath.slice(0, f.storagePath.length - f.relPath.length);
      var parentPath = getParentRelPath(f.relPath);
      while (parentPath && !nodeMap[parentPath]) {
        var idx = Math.max(parentPath.lastIndexOf('/'), parentPath.lastIndexOf('\\'));
        var name = idx >= 0 ? parentPath.slice(idx + 1) : parentPath;
        nodeMap[parentPath] = makeNode(f.libraryId, parentPath, name, prefix + parentPath);
        parentPath = getParentRelPath(parentPath);
      }
    });

    var rootChildren = [];
    Object.keys(nodeMap).sort().forEach(function (relPath) {
      var node = nodeMap[relPath];
      var parentPath = getParentRelPath(relPath);
      var parent = parentPath ? nodeMap[parentPath] : null;
      if (parent) {
        parent.children.push(node);
        parent.hasChildren = true;
      } else {
        rootChildren.push(node);
      }
    });

    return {
      id: 'src:' + src.library_id,
      label: src.name || src.full_path,
      filterLabel: 'source: ' + (src.name || src.full_path),
      filterValue: 'library:' + src.library_id,
      libraryId: src.library_id,
      storagePath: '',
      children: rootChildren,
      hasChildren: rootChildren.length > 0
    };
  });
}

function flattenTree(tree) {
  var result = [];
  function walk(nodes, level, isSource) {
    nodes.forEach(function (node) {
      result.push({ node: node, level: level, isSource: isSource });
      if (state.expandedIds[node.id] && node.children.length > 0) {
        walk(node.children, level + 1, false);
      }
    });
  }
  walk(tree, 0, true);
  return result;
}

// ── HTML 生成 ──────────────────────────────────────────────────

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escAttr(s) {
  return String(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function svgChevron(expanded) {
  var rotate = expanded ? ' style="transform:rotate(90deg)"' : '';
  return '<svg viewBox="0 0 10 10" fill="none" class="fp-icon"' + rotate + '>'
    + '<path d="M3 2l4 3-4 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
    + '</svg>';
}

function svgFolder() {
  return '<svg viewBox="0 0 16 16" fill="none" class="fp-icon">'
    + '<path d="M1.5 4.5a1 1 0 0 1 1-1H5.5l1.5 2H13a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1V4.5z"'
    + ' stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>'
    + '</svg>';
}

function svgList() {
  return '<svg viewBox="0 0 16 16" fill="none" class="fp-icon">'
    + '<line x1="2" y1="4" x2="14" y2="4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '<line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '<line x1="2" y1="12" x2="10" y2="12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '</svg>';
}

function renderHtml() {
  var tree = buildTree();
  var flatNodes = flattenTree(tree);
  var activeVal = state.activeFilter ? state.activeFilter.value : null;

  var html = '<div class="fp-header">' + app.i18n.t('folderTree.header') + '</div><div class="fp-body">';

  // 全件表示
  var allActive = !activeVal;
  html += '<button class="fp-btn' + (allActive ? ' fp-btn--active' : '')
    + '" data-action="clear" style="padding-left:8px">'
    + '<span class="fp-chevron"></span>'
    + svgList()
    + '<span class="fp-label fp-label--muted">' + app.i18n.t('folderTree.showAll') + '</span>'
    + '</button>';

  flatNodes.forEach(function (item) {
    var node = item.node;
    var isActive = activeVal === node.filterValue;
    var isExpanded = !!state.expandedIds[node.id];
    var indent = item.level * 14 + 8;

    var cls = 'fp-btn';
    if (item.isSource) cls += ' fp-btn--source';
    if (isActive) cls += ' fp-btn--active';

    html += '<button class="' + cls + '"'
      + ' data-action="click"'
      + ' data-node-id="' + escAttr(node.id) + '"'
      + ' data-has-children="' + (node.hasChildren ? '1' : '0') + '"'
      + ' data-filter-value="' + escAttr(node.filterValue) + '"'
      + ' data-label="' + escAttr(node.label) + '"'
      + ' data-filter-label="' + escAttr(node.filterLabel || node.label) + '"'
      + ' data-library-id="' + escAttr(node.libraryId) + '"'
      + ' data-storage-path="' + escAttr(node.storagePath) + '"'
      // 右クリックのメニュー（本体が出し、選ぶと panel-action の rescan が届く。T227）
      + ' data-context-menu="' + escAttr(JSON.stringify([{
        label: app.i18n.t(item.isSource ? 'folderTree.rescanSource' : 'folderTree.rescanFolder'),
        action: 'rescan'
      }])) + '"'
      + ' style="padding-left:' + indent + 'px">';

    // chevron エリア。開閉はここを押したときだけ（行のほかの場所は絞り込むだけ。T226）。
    // コアは押した要素から近い data-action を拾うので、ここに toggle を置くと行の click より先に拾われる
    html += '<span class="fp-chevron' + (isExpanded ? ' fp-chevron--open' : '') + '"';
    if (node.hasChildren) {
      html += ' data-action="toggle" data-node-id="' + escAttr(node.id) + '" role="button"'
        + ' aria-label="' + escAttr(app.i18n.t(isExpanded ? 'folderTree.collapse' : 'folderTree.expand')) + '"';
    }
    html += '>';
    if (node.hasChildren) html += svgChevron(isExpanded);
    html += '</span>';

    html += svgFolder();
    html += '<span class="fp-label">' + escHtml(node.label) + '</span>';
    html += '</button>';
  });

  // 読み込み中は理由を出す（T225。以前は読み終わるまで何も描かず、理由が分からなかった）。
  // 2 回目以降の読み直しでは、前のツリーを出したまま下に添える
  if (state.loading) {
    html += '<div class="fp-loading" data-testid="folder-tree-loading">' + app.i18n.t('folderTree.loading')
      + '<div style="margin-top:4px;opacity:0.8">' + app.i18n.t('folderTree.loadingHint') + '</div></div>';
  } else if (state.sources.length === 0) {
    html += '<div class="fp-empty">' + app.i18n.t('folderTree.noSources') + '</div>';
  }

  html += '</div>';
  app.ui.setSidePanelHtml('folders', html);
}

// ── データ読み込み ─────────────────────────────────────────────

function loadAndRender() {
  // 先に「読み込み中」を描いてから読む。フォルダ一覧（folderList）は全件分の索引を読むので、OS のキャッシュに無いと
  // HDD で数秒〜、起動時のスキャンと重なるとさらにかかる。setSidePanelHtml は呼んだ時点で画面に届くので、
  // 読んでいる間（この Extension のスレッドが止まっている間）も表示は出る（T225）
  state.loading = true;
  renderHtml();
  try {
    state.sources = app.source.list() || [];
    state.folders = app.source.folderList() || [];
    state.loaded = true;
  } finally {
    state.loading = false;
  }
  renderHtml();
  registerSearchSuggestions();
}

// folderList() は「直接ファイルを持つフォルダ」しか返さないので、サブフォルダだけを持つ中間のフォルダ
// （D:\movie\Test のような）を親をたどって補った一覧を返す（検索欄の folder: の候補用。T362。
// ツリーは buildTree が同じ決まりで補っている）。storagePath は末尾が relPath と一致するので、その手前を接頭辞に使う
function foldersWithIntermediates(folders) {
  var seen = {};
  var out = [];
  folders.forEach(function (f) {
    seen[f.libraryId + '\n' + f.relPath] = true;
    out.push(f);
  });
  folders.forEach(function (f) {
    var prefix = f.storagePath.slice(0, f.storagePath.length - f.relPath.length);
    var parentPath = getParentRelPath(f.relPath);
    while (parentPath && !seen[f.libraryId + '\n' + parentPath]) {
      seen[f.libraryId + '\n' + parentPath] = true;
      var idx = Math.max(parentPath.lastIndexOf('/'), parentPath.lastIndexOf('\\'));
      out.push({
        libraryId: f.libraryId,
        sourceName: f.sourceName,
        name: idx >= 0 ? parentPath.slice(idx + 1) : parentPath,
        relPath: parentPath,
        storagePath: prefix + parentPath,
      });
      parentPath = getParentRelPath(parentPath);
    }
  });
  return out;
}

function registerSearchSuggestions() {
  app.search.registerSuggestions(
    'source',
    app.i18n.t('folderTree.sourceSuggestion'),
    state.sources.map(function (s) {
      return { value: 'library:' + s.library_id, label: s.name, sublabel: s.full_path };
    })
  );
  app.search.registerSuggestions(
    'folder',
    app.i18n.t('folderTree.folderSuggestion'),
    foldersWithIntermediates(state.folders).map(function (f) {
      return {
        value: 'folder:' + f.libraryId + ':' + f.storagePath.replace(/ /g, '%20'),
        label: f.name,
        sublabel: f.sourceName + (f.relPath ? ' / ' + f.relPath : ''),
      };
    })
  );
}

// ── エントリポイント ───────────────────────────────────────────

app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: 'folders',
    tooltip: app.i18n.t('folderTree.navTooltip'),
    icon: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"'
      + ' stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/>',
  });

  app.ui.registerSidePanel({ id: 'folders' });

  loadAndRender();
});

// パネルアクション: 行のクリックで絞り込み、横の展開ボタン（toggle）で開閉（T226。以前は行のクリックで両方していた）
app.hooks.register('panel-action', function (payload) {
  if (payload.panelId !== 'folders') return;

  if (payload.action === 'clear') {
    state.activeFilter = null;
    app.search.clearFilter('library');
    app.search.clearFilter('folder');
    renderHtml();
    return;
  }

  if (payload.action === 'rescan') {
    // ソース（storagePath が空）ならソース全体、フォルダならその下だけを確かめ直す（T227）。
    // 裏で始まってすぐ返る。進み具合と完了は本体が通知に出し、終わると library-changed でツリーも読み直す
    var d = payload.dataset || {};
    if (d.libraryId) app.source.scan({ libraryId: d.libraryId, folder: d.storagePath || null });
    return;
  }

  if (payload.action === 'toggle') {
    // 開閉だけ。絞り込みは変えない
    if (state.expandedIds[payload.nodeId]) {
      delete state.expandedIds[payload.nodeId];
    } else {
      state.expandedIds[payload.nodeId] = true;
    }
    renderHtml();
    return;
  }

  if (payload.action === 'click') {
    // 絞り込みだけ（開閉はしない）。絞り込み中の行をもう一度押しても外さない（外すのは「全件表示」。T226。
    // 以前は同じ行のクリックで外れ、開いているソースを押すと閉じて全件に戻っていた）
    var prevVal = state.activeFilter ? state.activeFilter.value : null;
    if (prevVal !== payload.filterValue) {
      var pillLabel = payload.filterLabel || payload.label;
      state.activeFilter = { label: pillLabel, value: payload.filterValue };
      if (payload.filterValue.indexOf('library:') === 0) {
        app.search.clearFilter('folder');
        app.search.setFilter({ label: pillLabel, value: payload.filterValue });
      } else {
        app.search.clearFilter('library');
        app.search.setFilter({ label: pillLabel, value: payload.filterValue });
      }
    }

    renderHtml();
  }
});

// ツリーに filterValue のノードがあるか（消えたソース・フォルダの強調を外すため）
function treeHasFilterValue(nodes, value) {
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].filterValue === value) return true;
    if (treeHasFilterValue(nodes[i].children, value)) return true;
  }
  return false;
}

// ソースの追加・削除・スキャン完了、監視で取り込んだ変化（T167）でツリーを再読み込み。
// 監視ではファイルをコピーするたびに届くので、開いているフォルダと絞り込み中の強調はそのまま残す
// （以前はソースの追加・削除のときだけだったので毎回畳んでいた）。強調は対象が消えたときだけ外す。
// 検索の絞り込み（pill）には触らない（以前から library-changed では外していない）
app.hooks.register('library-changed', function (payload) {
  // ソースの並べ替え（設定 → ソース のドラッグ）は中身が変わらないので、ソースの一覧だけを読み直して並べ替える。
  // フォルダ一覧（folderList）は重いので読まない（T228）
  if (payload && payload.reason === 'sources-reordered' && state.loaded) {
    state.sources = app.source.list() || [];
    renderHtml();
    registerSearchSuggestions();
    return;
  }
  loadAndRender();
  if (state.activeFilter && !treeHasFilterValue(buildTree(), state.activeFilter.value)) {
    state.activeFilter = null;
    renderHtml();
  }
});

// 言語変更時にパネルと検索サジェストを再描画
app.hooks.register('locale-changed', function () {
  renderHtml();
  registerSearchSuggestions();
});
