// ブラウザの画面（T184。remote-viewer が配る）。
// どの表示も「今いる場所（ソース → フォルダ）」を共有し、そのフォルダの直下を表示ごとの見せ方で並べる
// （ライブラリ全体を並べない。数十万件でも、1 つのフォルダの直下だけを少しずつ読む。ユーザーと決めた）:
//   - ファイル: フォルダとすべてのファイル。リスト表示が基本（グリッドにも切り替えられる）。開いたときはこれ
//   - 動画: フォルダと、直下の動画（動画サイト風。16:9 のサムネイル）
//   - 本棚: フォルダと、直下の書庫と画像。書庫はページをめくって読む（内部の名前は manga）
// サイドバー: ソースの一覧・フォルダのブックマーク・履歴（ブラウザで開いたもの。どちらも機器をまたいで共有。サーバーに保存）・ログアウト
// ソースの一覧（いちばん上）で検索したときだけ、ライブラリ全体から引く（これも少しずつ読む）
// 通信はこのサーバーの /api だけ（CSP で自分以外には出られない）。ログインが切れたら /login へ。
(function () {
  'use strict';
  // hls.js は変換した動画を PC の Chrome・Edge で見るときだけ要るので、使うときに読み込む（T241）
  var hlsJsPromise = null;
  function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsJsPromise) return hlsJsPromise;
    hlsJsPromise = new Promise(function (resolve) {
      var sc = document.createElement('script');
      sc.src = '/static/hls.light.min.js';
      sc.onload = function () { resolve(window.Hls || null); };
      sc.onerror = function () { hlsJsPromise = null; resolve(null); };
      document.head.appendChild(sc);
    });
    return hlsJsPromise;
  }
  var t = WC.t;
  var $ = function (id) { return document.getElementById(id); };
  var PAGE = 60;

  // ─── 小物 ───────────────────────────────────────────────
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function svgIcon(path, size) {
    var s = size || 18;
    var w = document.createElement('span');
    w.className = 'ico';
    w.innerHTML = '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
    return w;
  }
  var ICON = {
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
    archive: '<path d="M4 4h16v4H4zM5 8v12h14V8M10 12h4"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    grid: '<rect x="4" y="4" width="7" height="7"/><rect x="13" y="4" width="7" height="7"/><rect x="4" y="13" width="7" height="7"/><rect x="13" y="13" width="7" height="7"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    pages: '<rect x="4" y="4" width="6" height="7"/><rect x="14" y="4" width="6" height="7"/><rect x="4" y="13" width="6" height="7"/><rect x="14" y="13" width="6" height="7"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    bookmark: '<path d="M7 4h10v16l-5-3.5L7 20z"/>',
    sources: '<rect x="3" y="5" width="18" height="6" rx="1.5"/><rect x="3" y="13" width="18" height="6" rx="1.5"/><path d="M7 8h.01M7 16h.01"/>',
    logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    newFolder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
    history: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    rtl: '<path d="M19.5 5v14" stroke-width="2"/><path d="M15.5 12H4.5M8.5 8l-4 4 4 4"/>',
    ltr: '<path d="M4.5 5v14" stroke-width="2"/><path d="M8.5 12h11M15.5 8l4 4-4 4"/>',
    spread: '<rect x="2.5" y="5" width="9" height="14" rx="1"/><rect x="12.5" y="5" width="9" height="14" rx="1"/>',
    single: '<rect x="7" y="4" width="10" height="16" rx="1"/>',
    // 1 ページずらす: 見開きの 2 ページと、1 ページ分ずれる矢印
    original: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5M10.5 8v5M8 10.5h5"/>',
    shift: '<rect x="2.5" y="3.5" width="8.5" height="12" rx="1"/><rect x="13" y="3.5" width="8.5" height="12" rx="1"/><path d="M6.5 20h11M14.5 17.5l3 2.5-3 2.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
    prev: '<path d="M6 5v14" stroke-width="2"/><path d="M19 5.5v13L9 12z" fill="currentColor"/>',
    next: '<path d="M18 5v14" stroke-width="2"/><path d="M5 5.5v13L15 12z" fill="currentColor"/>',
    repeat: '<path d="M4 11V9a2 2 0 0 1 2-2h12M15 4l3 3-3 3M20 13v2a2 2 0 0 1-2 2H6M9 20l-3-3 3-3"/>',
    repeatOne: '<path d="M4 11V9a2 2 0 0 1 2-2h12M15 4l3 3-3 3M20 13v2a2 2 0 0 1-2 2H6M9 20l-3-3 3-3"/><path d="M11.2 10.6l1.3-.9v4.6" stroke-width="1.8"/>',
    volume: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    mute: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
    fullscreenExit: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
    // ピクチャーインピクチャー（T283）
    pip: '<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  };

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem('wcrv.' + key);
      localStorage.setItem('wcrv.' + key, value);
    } catch (e) { /* 保存できなくても動く */ }
    return null;
  }

  // この機器だけの設定（T283。設定の画面で変える。ブラウザの保存に持つ）
  var VIDEO_SKIPS = [5, 10, 15, 30];
  var READER_JUMPS = [3, 5, 10, 20];
  function storedChoice(key, choices, fallback) {
    var raw = store(key);
    // 保存が無いときは既定（Number(null) は 0 なので、0 を選べる項目で取り違えないように）
    if (raw === null) return fallback;
    var v = Number(raw);
    return choices.indexOf(v) >= 0 ? v : fallback;
  }
  // 動画: 画面の左右を押す・← → キーで戻す / 送る秒数
  function videoSkipSec() { return storedChoice('videoSkip', VIDEO_SKIPS, 5); }
  // 漫画・画像: 左下・右下の隅を押して送るページ数
  function readerJumpPages() { return storedChoice('readerJump', READER_JUMPS, 5); }
  // 漫画・画像: ページをめくるときの動き（1 = 入れる。既定は入れる。T283）
  function readerAnim() { return storedChoice('readerAnim', [1, 0], 1) === 1; }
  // 漫画・画像: 左右を押してめくる範囲（端からの割合 %。T283）
  var READER_TAPS = [15, 20, 25, 30];
  function readerTapZone() { return storedChoice('readerTap', READER_TAPS, 20) / 100; }
  // 文字の選択肢（保存が無い・知らない値なら既定）
  function storedText(key, choices, fallback) {
    var v = store(key);
    return choices.indexOf(v) >= 0 ? v : fallback;
  }
  // 開いたときの画面（T283）: files / video / manga（どれもソースの一覧から）/ last（最後に見ていた表示とフォルダ）
  var START_SCREENS = ['files', 'video', 'manga', 'last'];
  function startScreen() { return storedText('startScreen', START_SCREENS, 'files'); }
  // 一覧のサムネイルの大きさ（T283）: s / m / l。<html> の data-thumbs で CSS が並べ方を変える
  var THUMB_SIZES = ['s', 'm', 'l'];
  function thumbSize() { return storedText('thumbSize', THUMB_SIZES, 'm'); }
  function applyThumbSize() { document.documentElement.setAttribute('data-thumbs', thumbSize()); }
  // 端末で動きを減らす設定にしているか（そのときは設定がオンでも動かさない）
  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function api(url, opts) {
    var o = opts || {};
    var init = { credentials: 'same-origin', method: o.method || 'GET', headers: {} };
    if (o.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    return fetch(url, init).then(function (r) {
      if (r.status === 401) {
        location.replace('/login');
        throw new Error('login');
      }
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) {
          var err = new Error(body.error || String(r.status));
          err.status = r.status;
          throw err;
        }
        return body;
      });
    });
  }

  function stem(name) {
    return String(name || '').replace(/\.[^./\\]+$/, '');
  }
  function fmtDuration(ms) {
    if (!ms) return '';
    var s = Math.round(ms / 1000);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
  }
  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(WC.lang === 'ja' ? 'ja-JP' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString(WC.lang === 'ja' ? 'ja-JP' : 'en-US', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function fmtSize(bytes) {
    var n = Number(bytes) || 0;
    var u = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i];
  }
  function typeIcon(item) {
    switch (item.media_type) {
      case 'video': return ICON.video;
      case 'archive': return ICON.archive;
      case 'web_bookmark': return ICON.web;
      default: return ICON.image;
    }
  }
  function thumbImg(item, cls) {
    var img = el('img', cls);
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.src = '/thumb/' + encodeURIComponent(item.media_id);
    // サムネイルがまだ無いもの: 種類のアイコンを出す
    img.addEventListener('error', function () {
      var ph = el('div', (cls || '') + ' thumb-ph');
      ph.appendChild(svgIcon(typeIcon(item), 28));
      if (img.parentNode) img.parentNode.replaceChild(ph, img);
    });
    return img;
  }

  // ─── 状態 ───────────────────────────────────────────────
  // 評価は選択肢に出さない（評価なしを昇順でも降順でも最後に置くので、評価の少ないフォルダでは切り替えても並びがほぼ変わらない。ユーザーと決めた）
  var SORTS = ['imported', 'name', 'mtime', 'size', 'view_count', 'last_viewed', 'random'];
  var state = {
    config: { allowWrite: false, maxEdge: 4096, viewer: { spread: false, readingDirection: 'rtl' } },
    // 開いたときはいつもファイラー（ソースの一覧）から始める（ユーザーと決めた）
    mode: 'files',
    query: '',
    sort: store('sort') || 'imported',
    // ランダムの種（ランダムを選ぶたびに変える。同じ種のうちはページを読み足しても順番が崩れない）
    seed: Math.floor(Math.random() * 1e8) + 1,
    order: store('order') || 'desc',
    filesLayout: store('filesLayout') || 'list',
    items: [],
    total: 0,
    offset: 0,
    loading: false,
    done: false,
    gen: 0, // 読み直しのたびに増やす（古い応答を捨てる）
    // 今いる場所（3 つの表示で共有。lib が null ならソースの一覧）
    files: { lib: null, libName: '', path: '', crumbs: [] },
    folders: [],
    page: 'browse', // browse（フォルダの一覧）/ bookmarks / history / settings
    histFilter: ['all', 'video', 'image', 'archive'].indexOf(store('histFilter')) >= 0 ? store('histFilter') : 'all', // 履歴の分類（T283）
    bookmarks: [], // フォルダのブックマーク（サーバーの保存。機器をまたいで共有）
    bmFolders: [], // ブックマークをまとめるフォルダ（1 段だけ。サーバーの保存。T249）
    history: [], // ブラウザで開いたもの（サーバーの保存。新しい順）
    pendingOpen: null, // 履歴から移ったあと、一覧が読めたら開くファイルの media_id
  };
  if (SORTS.indexOf(state.sort) < 0) state.sort = 'imported';

  // ─── 一覧 ───────────────────────────────────────────────
  var view = $('view');
  var statusEl = $('status');

  function setStatus(text) {
    statusEl.hidden = !text;
    statusEl.textContent = text || '';
  }

  function listUrl() {
    var p = new URLSearchParams();
    p.set('q', state.query);
    p.set('sort', state.sort === 'random' ? 'random:' + state.seed : state.sort);
    p.set('order', state.order);
    p.set('offset', String(state.offset));
    p.set('limit', String(PAGE));
    p.set('mode', state.mode);
    if (state.files.lib) {
      p.set('lib', state.files.lib);
      p.set('path', state.files.path);
      return '/api/dir?' + p.toString();
    }
    // ソースの一覧で検索したときだけ、ライブラリ全体から引く
    return '/api/media?' + p.toString();
  }

  function reload() {
    state.page = 'browse';
    // 開いたときの画面を「最後に見ていた場所」にしたとき用に、表示とフォルダを覚える（T283）
    store('lastPlace', JSON.stringify({ mode: state.mode, files: state.files }));
    state.gen++;
    state.items = [];
    state.total = 0;
    state.offset = 0;
    state.done = false;
    state.loading = false;
    state.folders = [];
    view.innerHTML = '';
    view.className = 'view view--' + state.mode + (state.mode === 'files' ? ' view--' + state.filesLayout : '');
    $('count').textContent = '';
    renderCrumbs();
    renderBar();
    applyPageChrome();
    if (!state.files.lib) {
      if (state.query) loadMore();
      else loadSources();
      return;
    }
    var gen = state.gen;
    loadFolders(gen).then(function () { if (gen === state.gen) loadMore(); });
  }

  function loadMore() {
    // 一覧の画面のときだけ続きを読む（履歴・ブックマークの画面は短く、無限スクロールの目印がすぐ見えるので、
    // ここで止めないと元のフォルダの一覧の続きが後ろに足されていた。T249）
    if (state.page !== 'browse') return;
    if (state.loading || state.done) return;
    if (!state.files.lib && !state.query) return;
    state.loading = true;
    var gen = state.gen;
    setStatus(t('list.loading'));
    api(listUrl())
      .then(function (r) {
        if (gen !== state.gen) return;
        var items = r.items || [];
        state.total = r.total || 0;
        state.offset += items.length;
        state.done = items.length < PAGE || state.offset >= state.total;
        var startIndex = state.items.length;
        state.items = state.items.concat(items);
        items.forEach(function (it, i) { view.appendChild(renderItem(it, startIndex + i)); });
        if (state.pendingOpen) {
          var wanted = state.pendingOpen;
          openPending();
          if (state.pendingOpen === wanted) {
            state.pendingOpen = null;
            openAlone(wanted);
          }
        }
        // フォルダしか無い場所では「0 件」を出さない
        $('count').textContent = state.total === 0 && state.folders.length > 0 ? '' : t('list.count', { n: state.total.toLocaleString() });
        setStatus(state.items.length === 0 && state.folders.length === 0 ? t('list.empty') : '');
      })
      .catch(function (e) {
        if (gen === state.gen && e.message !== 'login') setStatus(t('list.error'));
      })
      .finally(function () {
        if (gen === state.gen) {
          state.loading = false;
          // 画面が埋まるまで続けて読む
          requestAnimationFrame(checkSentinel);
        }
      });
  }

  function renderItem(item, index) {
    if (state.mode === 'video') return renderVideoCard(item, index);
    if (state.mode === 'manga') return renderBook(item, index);
    return state.filesLayout === 'grid' ? renderTile(item, index) : renderRow(item, index);
  }

  function renderVideoCard(item, index) {
    var a = el('button', 'vcard');
    a.type = 'button';
    var box = el('div', 'vcard__thumb');
    box.appendChild(thumbImg(item, 'vcard__img'));
    if (item.duration_ms) box.appendChild(el('span', 'vcard__dur', fmtDuration(item.duration_ms)));
    if (item.media_type === 'web_bookmark') box.appendChild(el('span', 'vcard__web', 'WEB'));
    a.appendChild(box);
    a.appendChild(el('div', 'vcard__title', stem(item.filename)));
    var meta = [fmtDate(item.imported_at)];
    if (item.view_count) meta.push(t('meta.views', { n: item.view_count }));
    a.appendChild(el('div', 'vcard__meta', meta.filter(Boolean).join(' · ')));
    a.addEventListener('click', function () { openItem(index); });
    return a;
  }

  function renderBook(item, index) {
    var b = el('button', 'book');
    b.type = 'button';
    var cover = el('div', 'book__cover');
    cover.appendChild(thumbImg(item, 'book__img'));
    b.appendChild(cover);
    b.appendChild(el('div', 'book__title', stem(item.filename)));
    b.addEventListener('click', function () { openItem(index); });
    return b;
  }

  function renderRow(item, index) {
    var r = el('button', 'frow');
    r.type = 'button';
    var th = el('div', 'frow__thumb');
    th.appendChild(thumbImg(item, 'frow__img'));
    r.appendChild(th);
    r.appendChild(el('div', 'frow__name', item.filename));
    r.appendChild(el('div', 'frow__size', item.file_size != null ? fmtSize(item.file_size) : ''));
    r.appendChild(el('div', 'frow__mtime', fmtDateTime(item.mtime)));
    r.addEventListener('click', function () { openItem(index); });
    return r;
  }

  function renderTile(item, index) {
    var b = el('button', 'tile');
    b.type = 'button';
    var th = el('div', 'tile__thumb');
    th.appendChild(thumbImg(item, 'tile__img'));
    b.appendChild(th);
    b.appendChild(el('div', 'tile__name', item.filename));
    b.addEventListener('click', function () { openItem(index); });
    return b;
  }

  // ─── ファイラー ─────────────────────────────────────────
  function loadSources() {
    var gen = state.gen;
    setStatus(t('list.loading'));
    api('/api/sources').then(function (list) {
      if (gen !== state.gen) return;
      setStatus(list.length ? '' : t('list.empty'));
      list.forEach(function (s) {
        view.appendChild(folderEntry(s.name, function () {
          state.files = { lib: s.libraryId, libName: s.name, path: '', crumbs: [] };
          reload();
        }));
      });
    }).catch(function () { setStatus(t('list.error')); });
  }

  function loadFolders(gen) {
    var p = new URLSearchParams({ lib: state.files.lib });
    if (state.files.path) p.set('path', state.files.path);
    return api('/api/folders?' + p.toString()).then(function (list) {
      if (gen !== state.gen) return;
      state.folders = (list || []).slice();
      if (state.sort === 'name' && state.order === 'desc') state.folders.reverse();
      state.folders.forEach(function (f) {
        view.appendChild(folderEntry(f.name, function () {
          state.files.crumbs = state.files.crumbs.concat([{ name: f.name, path: f.storagePath }]);
          state.files.path = f.storagePath;
          reload();
        }));
      });
    }).catch(function () { /* フォルダが読めなくてもファイルは出す */ });
  }

  function folderEntry(name, onOpen) {
    // 動画・漫画の表示では、その表示のカードの形でフォルダを出す
    if (state.mode === 'video') {
      var v = el('button', 'vcard vcard--folder');
      v.type = 'button';
      var vb = el('div', 'vcard__thumb thumb-ph');
      vb.appendChild(svgIcon(ICON.folder, 44));
      v.appendChild(vb);
      v.appendChild(el('div', 'vcard__title', name));
      v.appendChild(el('div', 'vcard__meta', t('files.folder')));
      v.addEventListener('click', onOpen);
      return v;
    }
    if (state.mode === 'manga') {
      var bk = el('button', 'book book--folder');
      bk.type = 'button';
      var cv = el('div', 'book__cover');
      var ph = el('div', 'book__folder');
      ph.appendChild(svgIcon(ICON.folder, 40));
      cv.appendChild(ph);
      bk.appendChild(cv);
      bk.appendChild(el('div', 'book__title', name));
      bk.addEventListener('click', onOpen);
      return bk;
    }
    var grid = state.filesLayout === 'grid';
    var b = el('button', grid ? 'tile tile--folder' : 'frow frow--folder');
    b.type = 'button';
    var th = el('div', grid ? 'tile__thumb' : 'frow__thumb');
    th.appendChild(svgIcon(ICON.folder, grid ? 40 : 22));
    b.appendChild(th);
    b.appendChild(el('div', grid ? 'tile__name' : 'frow__name', name));
    if (!grid) {
      b.appendChild(el('div', 'frow__size', t('files.folder')));
      b.appendChild(el('div', 'frow__mtime', ''));
    }
    b.addEventListener('click', onOpen);
    return b;
  }

  function renderCrumbs() {
    renderBookmarkButton();
    var c = $('crumbs');
    c.hidden = false;
    c.innerHTML = '';
    var root = el('button', 'crumb', t('files.sources'));
    root.type = 'button';
    root.addEventListener('click', function () {
      state.files = { lib: null, libName: '', path: '', crumbs: [] };
      reload();
    });
    c.appendChild(root);
    if (!state.files.lib) return;
    var parts = [{ name: state.files.libName, path: '' }].concat(state.files.crumbs);
    parts.forEach(function (p, i) {
      c.appendChild(el('span', 'crumb-sep', '›'));
      var b = el('button', 'crumb', p.name);
      b.type = 'button';
      b.addEventListener('click', function () {
        state.files.crumbs = state.files.crumbs.slice(0, i);
        state.files.path = p.path;
        reload();
      });
      c.appendChild(b);
    });
  }

  // ─── 無限スクロール ─────────────────────────────────────
  var sentinel = $('sentinel');
  function checkSentinel() {
    var r = sentinel.getBoundingClientRect();
    if (r.top < window.innerHeight + 800) loadMore();
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) loadMore();
    }, { rootMargin: '800px 0px' }).observe(sentinel);
  }
  window.addEventListener('scroll', function () { checkSentinel(); }, { passive: true });

  // ─── ヘッダー ───────────────────────────────────────────
  function renderBar() {
    document.querySelectorAll('.mode').forEach(function (b) {
      var on = b.getAttribute('data-mode') === state.mode;
      b.classList.toggle('mode--on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var sort = $('sort');
    if (!sort.options.length) {
      SORTS.forEach(function (k) {
        var o = el('option', null, t('sort.' + k));
        o.value = k;
        sort.appendChild(o);
      });
    }
    sort.value = state.sort;
    var order = $('order');
    order.innerHTML = '';
    order.appendChild(svgIcon(state.order === 'desc' ? ICON.down : ICON.up));
    order.title = t(state.order === 'desc' ? 'order.desc' : 'order.asc');
    order.hidden = state.sort === 'random';
    var layout = $('layout');
    layout.hidden = state.mode !== 'files' || state.page !== 'browse';
    layout.innerHTML = '';
    layout.appendChild(svgIcon(state.filesLayout === 'list' ? ICON.grid : ICON.list));
    layout.title = t(state.filesLayout === 'list' ? 'files.gridView' : 'files.listView');
  }

  $('modes').addEventListener('click', function (e) {
    var b = e.target.closest('.mode');
    if (!b) return;
    state.mode = b.getAttribute('data-mode');
    renderBar();
    reload();
  });
  var searchTimer = null;
  $('search').addEventListener('input', function () {
    clearTimeout(searchTimer);
    var v = this.value;
    searchTimer = setTimeout(function () {
      state.query = v.trim();
      reload();
    }, 350);
  });
  $('sort').addEventListener('change', function () {
    state.sort = this.value;
    if (state.sort === 'random') state.seed = Math.floor(Math.random() * 1e8) + 1;
    store('sort', state.sort);
    renderBar();
    reload();
  });
  $('order').addEventListener('click', function () {
    state.order = state.order === 'desc' ? 'asc' : 'desc';
    store('order', state.order);
    renderBar();
    reload();
  });
  $('layout').addEventListener('click', function () {
    state.filesLayout = state.filesLayout === 'list' ? 'grid' : 'list';
    store('filesLayout', state.filesLayout);
    renderBar();
    reload();
  });
  // ─── サイドバー ─────────────────────────────────────────
  // 「ソース」「ブックマーク」「履歴」は押すとメインの欄を切り替える（ブックマークと履歴はメインの欄に大きな一覧。
  // ユーザーと決めた）。ブックマーク・履歴の画面では検索と並び替えを隠し、上の表示（ファイル・動画・本棚）を
  // 押すと元のフォルダの一覧に戻る
  var side = $('side');
  var backdrop = $('side-backdrop');
  function setIcon(id, path, size) {
    var e = $(id);
    e.innerHTML = '';
    e.appendChild(svgIcon(path, size));
  }
  setIcon('menu', ICON.menu, 20);
  setIcon('side-sources-icon', ICON.sources);
  setIcon('side-bm-icon', ICON.bookmark);
  setIcon('side-hist-icon', ICON.history);
  setIcon('side-logout-icon', ICON.logout);
  setIcon('side-settings-icon', ICON.settings);
  // 狭い画面では、開いたら重ねて出し、どこかを押したら閉じる
  function openSide() {
    side.classList.add('side--open');
    backdrop.hidden = false;
  }
  function closeSide() {
    side.classList.remove('side--open');
    backdrop.hidden = true;
  }
  $('menu').addEventListener('click', function () {
    if (side.classList.contains('side--open')) closeSide();
    else openSide();
  });
  backdrop.addEventListener('click', closeSide);
  $('side-sources').addEventListener('click', function () {
    closeSide();
    state.files = { lib: null, libName: '', path: '', crumbs: [] };
    state.query = '';
    $('search').value = '';
    reload();
    window.scrollTo(0, 0);
  });
  $('side-bookmarks').addEventListener('click', function () {
    closeSide();
    showPage('bookmarks');
    loadBookmarks(); // 別の機器で変えた分（フォルダ・移したもの）も出す
  });
  $('side-history').addEventListener('click', function () {
    closeSide();
    showPage('history');
    loadHistory(); // 別の機器で開いた分も出す
  });
  $('side-settings').addEventListener('click', function () {
    closeSide();
    showPage('settings');
  });

  // サイドバーの選ばれている項目と、ページごとに出す・隠すもの
  function applyPageChrome() {
    var browse = state.page === 'browse';
    $('side-sources').classList.toggle('side__item--on', browse && !state.files.lib);
    $('side-bookmarks').classList.toggle('side__item--on', state.page === 'bookmarks');
    $('side-history').classList.toggle('side__item--on', state.page === 'history');
    $('side-settings').classList.toggle('side__item--on', state.page === 'settings');
    $('search-row').hidden = !browse;
    $('page-action').hidden = state.page !== 'history' || !state.history.length;
    $('bm-new-folder').hidden = state.page !== 'bookmarks';
    if (!browse) {
      $('order').hidden = true;
      $('bm-toggle').hidden = true;
      $('layout').hidden = true;
      document.querySelectorAll('.mode').forEach(function (b) { b.classList.remove('mode--on'); });
    }
  }

  // ブックマーク・履歴の画面（メインの欄に大きな一覧）
  function showPage(page) {
    state.page = page;
    state.gen++; // 読み込み中の一覧の続きを捨てる
    state.loading = false;
    state.pendingOpen = null;
    view.className = 'view view--page';
    $('count').textContent = '';
    setStatus('');
    var c = $('crumbs');
    c.innerHTML = '';
    c.appendChild(el('span', 'page-title', t('side.' + page)));
    applyPageChrome();
    renderPage();
    window.scrollTo(0, 0);
  }
  function renderPage() {
    if (state.page === 'bookmarks') renderBookmarksPage();
    else if (state.page === 'history') renderHistoryPage();
    else if (state.page === 'settings') renderSettingsPage();
    applyPageChrome();
  }
  // 1 行: 左に大きめのサムネイルかアイコン・名前・どこか・右に小さな文字（日時）か × のボタン
  function pageRow(thumb, name, where, aside, onOpen, onRemove, removeLabel) {
    var row = el('div', 'prow');
    var go = el('button', 'prow__go');
    go.type = 'button';
    var th = el('div', 'prow__thumb');
    th.appendChild(thumb);
    go.appendChild(th);
    var text = el('div', 'prow__text');
    text.appendChild(el('div', 'prow__name', name));
    if (where) text.appendChild(el('div', 'prow__where', where));
    go.appendChild(text);
    if (aside) go.appendChild(el('div', 'prow__aside', aside));
    go.addEventListener('click', onOpen);
    row.appendChild(go);
    if (onRemove) {
      var x = el('button', 'prow__x');
      x.type = 'button';
      x.title = removeLabel;
      x.setAttribute('aria-label', removeLabel);
      x.appendChild(svgIcon(ICON.close, 18));
      x.addEventListener('click', onRemove);
      row.appendChild(x);
    }
    return row;
  }

  // ─── フォルダのブックマーク ─────────────────────────────
  function bookmarkName(b) {
    return b.crumbs && b.crumbs.length ? b.crumbs[b.crumbs.length - 1].name : b.libName;
  }
  // どこのフォルダか（ソース › 親フォルダ…）。ソースそのもののブックマークなら空
  function bookmarkWhere(b) {
    var parts = [b.libName].concat((b.crumbs || []).slice(0, -1).map(function (c) { return c.name; }));
    return b.crumbs && b.crumbs.length ? parts.join(' › ') : '';
  }
  function isBookmarked() {
    var f = state.files;
    return !!f.lib && state.bookmarks.some(function (b) { return b.lib === f.lib && b.path === f.path; });
  }
  function goToFolder(f) {
    state.files = { lib: f.lib, libName: f.libName, path: f.path, crumbs: (f.crumbs || []).slice() };
    state.query = '';
    $('search').value = '';
  }
  // ブックマークの画面（T249・T250）: フォルダの木。同じ階層の中では「フォルダ → ブックマーク」の順に、保存の並びのまま出す。
  // フォルダは開閉でき、中にフォルダを作れる（深さ 5 段まで）。項目を長押しして（マウスは押したまま動かして）動かす:
  // ブックマークはフォルダへ入れる・並べ替える、フォルダはほかのフォルダの前後へ並べ替える・中へ入れる
  var BM_MAX_DEPTH = 5;
  function bmOpenFolders() {
    try { return JSON.parse(store('bmOpen') || '[]') || []; } catch (e) { return []; }
  }
  function setBmFolderOpen(id, open) {
    var list = bmOpenFolders().filter(function (x) { return x !== id; });
    if (open) list.push(id);
    store('bmOpen', JSON.stringify(list));
  }
  function bmFolderById(id) {
    return state.bmFolders.filter(function (f) { return f.id === id; })[0] || null;
  }
  // 親のフォルダの ID（無い ID を指していればいちばん上 = null）
  function bmParentOf(f) {
    return f.parent && bmFolderById(f.parent) ? f.parent : null;
  }
  // ブックマークの入っているフォルダ（無いフォルダを指していればいちばん上 = null）
  function bmFolderOf(b) {
    return b.folder && bmFolderById(b.folder) ? b.folder : null;
  }
  function bmChildFolders(parent) {
    return state.bmFolders.filter(function (f) { return bmParentOf(f) === parent; });
  }
  function bmChildBookmarks(parent) {
    return state.bookmarks.filter(function (b) { return bmFolderOf(b) === parent; });
  }
  function bmDepth(id) {
    var d = 0;
    var cur = id;
    while (cur && d <= state.bmFolders.length) {
      d++;
      var f = bmFolderById(cur);
      cur = f ? bmParentOf(f) : null;
    }
    return d;
  }
  // id が ancestor そのもの、またはその中にあるか
  function bmWithin(id, ancestor) {
    var cur = id;
    var steps = 0;
    while (cur && steps <= state.bmFolders.length) {
      if (cur === ancestor) return true;
      var f = bmFolderById(cur);
      cur = f ? bmParentOf(f) : null;
      steps++;
    }
    return false;
  }

  function bookmarkRow(b) {
    var row = pageRow(svgIcon(ICON.folder, 28), bookmarkName(b), bookmarkWhere(b), '', function () {
      goToFolder(b);
      reload();
      window.scrollTo(0, 0);
    }, function () {
      changeBookmark({ remove: { lib: b.lib, path: b.path } });
    }, t('bm.remove'));
    row.classList.add('prow--bm');
    row.bmItem = { kind: 'bm', b: b };
    attachBmDrag(row);
    return row;
  }
  function headButton(icon, label, onClick) {
    var x = el('button', 'prow__x bmf__btn');
    x.type = 'button';
    x.title = label;
    x.setAttribute('aria-label', label);
    x.appendChild(svgIcon(icon, 18));
    x.addEventListener('click', onClick);
    return x;
  }
  function folderSection(f, open) {
    var isOpen = open.indexOf(f.id) >= 0;
    var subFolders = bmChildFolders(f.id);
    var inside = bmChildBookmarks(f.id);
    var sec = el('section', 'bmf' + (isOpen ? ' bmf--open' : ''));
    sec.setAttribute('data-folder', f.id);
    var head = el('div', 'prow bmf__head');
    var toggle = el('button', 'prow__go bmf__toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    var chev = el('span', 'bmf__chev');
    chev.appendChild(svgIcon(ICON.chevron, 16));
    toggle.appendChild(chev);
    var th = el('div', 'prow__thumb bmf__icon');
    th.appendChild(svgIcon(ICON.folder, 28));
    toggle.appendChild(th);
    var text = el('div', 'prow__text');
    text.appendChild(el('div', 'prow__name bmf__name', f.name));
    toggle.appendChild(text);
    toggle.appendChild(el('div', 'bmf__count', String(subFolders.length + inside.length)));
    toggle.addEventListener('click', function () {
      setBmFolderOpen(f.id, !isOpen);
      renderPage();
    });
    head.appendChild(toggle);
    if (bmDepth(f.id) < BM_MAX_DEPTH) {
      head.appendChild(headButton(ICON.newFolder, t('bm.newSubfolder'), function () { createBmFolder(f.id); }));
    }
    head.appendChild(headButton(ICON.edit, t('bm.rename'), function () { startFolderRename(sec, f); }));
    head.appendChild(headButton(ICON.close, t('bm.removeFolder'), function () {
      changeFolders({ remove: { id: f.id } }).then(function (r) { if (r) toast(t('bm.folderRemoved')); });
    }));
    head.bmItem = { kind: 'folder', f: f };
    attachBmDrag(head);
    sec.appendChild(head);
    if (isOpen) {
      var body = el('div', 'bmf__body');
      if (!subFolders.length && !inside.length) body.appendChild(el('div', 'bmf__empty', t('bm.dropHere')));
      renderBmLevel(body, f.id, open);
      sec.appendChild(body);
    }
    return sec;
  }
  // ひとつの階層: フォルダ → ブックマーク
  function renderBmLevel(container, parent, open) {
    bmChildFolders(parent).forEach(function (f) { container.appendChild(folderSection(f, open)); });
    bmChildBookmarks(parent).forEach(function (b) { container.appendChild(bookmarkRow(b)); });
  }
  function renderBookmarksPage() {
    view.innerHTML = '';
    if (!state.bookmarks.length && !state.bmFolders.length) {
      setStatus(t('side.noBookmarks'));
      return;
    }
    setStatus('');
    var root = el('div', 'bm-root');
    renderBmLevel(root, null, bmOpenFolders());
    view.appendChild(root);
    // ドラッグ中だけ出す、いちばん上の階層へ出すところ
    view.appendChild(el('div', 'bm-root-zone', t('bm.dropRoot')));
    view.appendChild(el('p', 'bm-hint', t('bm.hint')));
  }

  // フォルダの名前をその場で変える（Enter・外を押すと決める。Esc でやめる）
  function startFolderRename(sec, f) {
    var head = sec.querySelector('.bmf__head');
    var toggle = sec.querySelector('.bmf__toggle');
    if (!head || !toggle || head.querySelector('.bmf__input')) return;
    var input = el('input', 'bmf__input');
    input.type = 'text';
    input.value = f.name;
    input.maxLength = 64;
    input.setAttribute('aria-label', t('bm.folderName'));
    // 入力欄はボタン（開閉）の外に置く（ボタンの中の入力欄は、ブラウザによってはフォーカスできない）。
    // 名前を変えている間は、開閉のボタンはアイコンだけにする
    toggle.classList.add('bmf__toggle--editing');
    head.insertBefore(input, toggle.nextSibling);
    var done = false;
    function finish(save) {
      if (done) return;
      done = true;
      var v = input.value.trim();
      if (save && v && v !== f.name) changeFolders({ rename: { id: f.id, name: v } });
      else renderPage();
    }
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
    input.focus();
    input.select();
  }

  var BM_ERRORS = { tooManyFolders: 'bm.tooManyFolders', folderTooDeep: 'bm.tooDeep', folderIntoItself: 'bm.intoItself' };
  // フォルダを作る・名前を変える・消す・移す。応答のフォルダとブックマークで描き直す。戻り値は応答（失敗なら null）
  function changeFolders(body) {
    return api('/api/bookmark-folders', { method: 'POST', body: body })
      .then(function (r) {
        state.bmFolders = (r && r.folders) || [];
        state.bookmarks = (r && r.bookmarks) || [];
        if (state.page === 'bookmarks') renderPage();
        renderBookmarkButton();
        return r;
      })
      .catch(function (e) {
        if (e.message === 'login') return null;
        toast(t(BM_ERRORS[e.message] || 'error.write'));
        if (state.page === 'bookmarks') renderPage();
        return null;
      });
  }
  // フォルダを作る（parent の中。null ならいちばん上）。作ったら開いて、すぐ名前を打てるようにする
  function createBmFolder(parent) {
    changeFolders({ create: { name: t('bm.newFolderName'), parent: parent } }).then(function (r) {
      if (!r || !r.created) return;
      if (parent) setBmFolderOpen(parent, true);
      setBmFolderOpen(r.created, true);
      renderPage();
      var sec = view.querySelector('.bmf[data-folder="' + r.created + '"]');
      var f = bmFolderById(r.created);
      if (sec && f) {
        sec.scrollIntoView({ block: 'nearest' });
        startFolderRename(sec, f);
      }
    });
  }
  $('bm-new-folder').addEventListener('click', function () { createBmFolder(null); });

  // ─── 長押しで動かす（T250）──────────────────────────────
  // 指（タッチ・ペン）は長押し（BM_HOLD_MS）で掴み、マウスは押したまま少し動かすと掴む。掴んだら行の写しが指について動き、
  // 離したところへ移す。一覧の外で離す・Esc でやめる。指は掴むまではふつうにスクロールでき、掴んだあとはスクロールさせない。
  // HTML の drag & drop は iPhone のタッチで動かないので、pointer イベント（指で掴んだあとの動きは touch イベント）で自前に動かす
  var BM_HOLD_MS = 400;
  var bmDrag = null; // 掴んでいるもの（{ item, row, ghost, dy, target }）
  var bmPress = null; // 押し始め（まだ掴んでいない）
  function attachBmDrag(row) {
    row.addEventListener('pointerdown', onBmPress);
    row.addEventListener('contextmenu', function (e) { if (e.pointerType !== 'mouse') e.preventDefault(); }); // 長押しのメニューを出さない
  }
  function onBmPress(e) {
    if (bmDrag || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // ボタン（× ・鉛筆・作る）と名前の入力欄を押したときは掴まない
    if (e.target.closest('.prow__x, .bmf__input')) return;
    var row = e.currentTarget;
    bmPress = { row: row, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse', timer: null, id: e.pointerId };
    if (!bmPress.mouse) {
      bmPress.timer = setTimeout(function () {
        if (bmPress && bmPress.row === row) beginBmDrag(bmPress.x, bmPress.y);
      }, BM_HOLD_MS);
    }
    document.addEventListener('pointermove', onBmPressMove, true);
    document.addEventListener('pointerup', onBmPressEnd, true);
    document.addEventListener('pointercancel', onBmPressEnd, true);
  }
  function clearBmPress() {
    if (bmPress && bmPress.timer) clearTimeout(bmPress.timer);
    bmPress = null;
    document.removeEventListener('pointermove', onBmPressMove, true);
    document.removeEventListener('pointerup', onBmPressEnd, true);
    document.removeEventListener('pointercancel', onBmPressEnd, true);
  }
  function onBmPressMove(e) {
    if (!bmPress || e.pointerId !== bmPress.id) return;
    var moved = Math.abs(e.clientX - bmPress.x) > 6 || Math.abs(e.clientY - bmPress.y) > 6;
    if (!moved) return;
    if (bmPress.mouse) beginBmDrag(e.clientX, e.clientY); // マウスは動かしたら掴む
    else clearBmPress(); // 指は長押しの前に動かしたらスクロール（掴まない）
  }
  function onBmPressEnd() { clearBmPress(); }

  function beginBmDrag(x, y) {
    var p = bmPress;
    clearBmPress();
    if (!p) return;
    var row = p.row;
    var r = row.getBoundingClientRect();
    var g = row.cloneNode(true);
    g.classList.add('prow--ghost');
    g.style.width = r.width + 'px';
    g.style.left = r.left + 'px';
    g.style.top = r.top + 'px';
    document.body.appendChild(g);
    bmDrag = { item: row.bmItem, row: row, ghost: g, dy: y - r.top, target: null, touch: !p.mouse };
    row.classList.add('prow--dragging');
    view.classList.add('view--bm-dragging');
    document.body.classList.add('bm-dragging');
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* 震えなくても動く */ } }
    document.addEventListener('pointermove', onBmDragPointer, true);
    document.addEventListener('pointerup', onBmDropPointer, true);
    document.addEventListener('pointercancel', onBmDragCancelPointer, true);
    document.addEventListener('touchmove', onBmDragTouch, { capture: true, passive: false });
    document.addEventListener('touchend', onBmDropTouch, true);
    document.addEventListener('touchcancel', cancelBmDrag, true);
    document.addEventListener('keydown', onBmDragKey, true);
    moveBmDrag(x, y);
  }
  function endBmDrag() {
    var d = bmDrag;
    bmDrag = null;
    document.removeEventListener('pointermove', onBmDragPointer, true);
    document.removeEventListener('pointerup', onBmDropPointer, true);
    document.removeEventListener('pointercancel', onBmDragCancelPointer, true);
    document.removeEventListener('touchmove', onBmDragTouch, { capture: true });
    document.removeEventListener('touchend', onBmDropTouch, true);
    document.removeEventListener('touchcancel', cancelBmDrag, true);
    document.removeEventListener('keydown', onBmDragKey, true);
    if (!d) return null;
    d.ghost.remove();
    d.row.classList.remove('prow--dragging');
    view.classList.remove('view--bm-dragging');
    document.body.classList.remove('bm-dragging');
    markBmDrop(null);
    // 離したあとに来るクリック（行を開く・開閉）を 1 回だけ捨てる
    var swallow = function (e) { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener('click', swallow, true);
    setTimeout(function () { window.removeEventListener('click', swallow, true); }, 400);
    return d;
  }
  function cancelBmDrag() { endBmDrag(); }
  function onBmDragKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endBmDrag(); }
  }
  function onBmDragPointer(e) {
    if (!bmDrag || !e.isPrimary) return;
    if (bmDrag.touch && e.pointerType !== 'mouse') return; // 指の動きは touchmove で受ける
    moveBmDrag(e.clientX, e.clientY);
  }
  function onBmDragTouch(e) {
    if (!bmDrag) return;
    e.preventDefault(); // 掴んでいる間はスクロールさせない
    var tch = e.touches[0];
    if (tch) moveBmDrag(tch.clientX, tch.clientY);
  }
  function onBmDropPointer(e) {
    if (!bmDrag) return;
    if (bmDrag.touch && e.pointerType !== 'mouse') return; // 指は touchend で落とす
    dropBm(e.clientX, e.clientY);
  }
  function onBmDragCancelPointer(e) {
    // 指で掴んでいるときの pointercancel（ブラウザがスクロールに切り替えた）は無視して touch イベントで続ける
    if (bmDrag && !bmDrag.touch) endBmDrag();
    else if (bmDrag && e.pointerType === 'mouse') endBmDrag();
  }
  function onBmDropTouch(e) {
    if (!bmDrag) return;
    var tch = e.changedTouches[0];
    if (tch) dropBm(tch.clientX, tch.clientY);
    else endBmDrag();
  }
  function moveBmDrag(x, y) {
    if (!bmDrag) return;
    bmDrag.ghost.style.top = (y - bmDrag.dy) + 'px';
    bmDrag.target = bmDropAt(x, y);
    markBmDrop(bmDrag.target);
    // 画面の上下の端では一覧を送る
    if (y < 60) window.scrollBy(0, -14);
    else if (y > window.innerHeight - 60) window.scrollBy(0, 14);
  }

  // 離したところに何が起きるか: { parent, before, mark, markEl, into } / null（何もしない）
  //  parent: 移す先の親のフォルダ（null はいちばん上）
  //  before: その前に並べる項目（ブックマークは { lib, path }、フォルダは ID。null は最後）
  function bmSiblingAfter(list, cur, skip) {
    var i = list.indexOf(cur);
    for (var k = i + 1; k < list.length; k++) if (list[k] !== skip) return list[k];
    return null;
  }
  function bmDropAt(x, y) {
    var d = bmDrag;
    var at = document.elementFromPoint(x, y);
    if (!at || !view.contains(at)) return null;
    var row = at.closest('.prow--bm, .bmf__head');
    var item = d.item;
    if (row && row !== d.row && row.bmItem) {
      var r = row.getBoundingClientRect();
      var frac = (y - r.top) / Math.max(r.height, 1);
      var over = row.bmItem;
      if (item.kind === 'bm') {
        if (over.kind === 'folder') {
          return { parent: over.f.id, before: null, markEl: row, mark: 'into', into: over.f };
        }
        var parent = bmFolderOf(over.b);
        var sibs = bmChildBookmarks(parent);
        if (frac < 0.5) return { parent: parent, before: { lib: over.b.lib, path: over.b.path }, markEl: row, mark: 'before' };
        var next = bmSiblingAfter(sibs, over.b, item.b);
        return { parent: parent, before: next ? { lib: next.lib, path: next.path } : null, markEl: row, mark: 'after' };
      }
      // フォルダを動かしている
      if (over.kind === 'folder') {
        if (bmWithin(over.f.id, item.f.id)) return null; // 自分の中へは入れない
        var fParent = bmParentOf(over.f);
        if (frac < 0.25) return { parent: fParent, before: over.f.id, markEl: row, mark: 'before' };
        if (frac > 0.75) {
          var nf = bmSiblingAfter(bmChildFolders(fParent), over.f, item.f);
          return { parent: fParent, before: nf ? nf.id : null, markEl: row, mark: 'after' };
        }
        return { parent: over.f.id, before: null, markEl: row, mark: 'into', into: over.f };
      }
      // ブックマークの上: そのブックマークのある階層のフォルダの最後へ
      var bParent = bmFolderOf(over.b);
      if (bParent && bmWithin(bParent, item.f.id)) return null;
      var sec = row.closest('.bmf');
      return { parent: bParent, before: null, markEl: sec ? sec.querySelector('.bmf__head') : null, mark: sec ? 'into' : 'root', into: bParent ? bmFolderById(bParent) : null };
    }
    if (row === d.row) return null;
    // 行の無いところ: 空のフォルダの中・いちばん上の階層へ出すところ
    var empty = at.closest('.bmf__empty');
    if (empty) {
      var es = empty.closest('.bmf');
      var eid = es.getAttribute('data-folder');
      if (item.kind === 'folder' && bmWithin(eid, item.f.id)) return null;
      return { parent: eid, before: null, markEl: es.querySelector('.bmf__head'), mark: 'into', into: bmFolderById(eid) };
    }
    if (at.closest('.bm-root-zone')) return { parent: null, before: null, markEl: null, mark: 'root' };
    return null;
  }
  function markBmDrop(target) {
    view.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach(function (e) {
      e.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
    view.classList.toggle('view--bm-root', !!target && target.mark === 'root');
    if (target && target.markEl) target.markEl.classList.add('drop-' + target.mark);
  }
  function dropBm(x, y) {
    var d = bmDrag;
    if (!d) return;
    var target = bmDropAt(x, y);
    endBmDrag();
    if (!target) return; // 一覧の外・動かせないところ: やめる
    var item = d.item;
    var msg = target.into && target.mark === 'into' ? t('bm.movedTo', { name: target.into.name }) : '';
    if (item.kind === 'bm') {
      var from = bmFolderOf(item.b);
      if (target.parent === from && target.before && target.before.lib === item.b.lib && target.before.path === item.b.path) return;
      if (!msg && target.parent === null && from !== null) msg = t('bm.movedOut');
      changeBookmark({ move: { lib: item.b.lib, path: item.b.path, folder: target.parent, before: target.before } })
        .then(function (ok) { if (ok && msg && target.parent !== from) toast(msg); });
    } else {
      if (target.before === item.f.id) return;
      var fromP = bmParentOf(item.f);
      if (!msg && target.parent === null && fromP !== null) msg = t('bm.movedOut');
      changeFolders({ move: { id: item.f.id, parent: target.parent, before: target.before } })
        .then(function (r) { if (r && msg && target.parent !== fromP) toast(msg); });
    }
  }
  function renderBookmarkButton() {
    var btn = $('bm-toggle');
    btn.hidden = state.page !== 'browse' || !state.files.lib;
    if (btn.hidden) return;
    var on = isBookmarked();
    btn.innerHTML = '';
    btn.appendChild(svgIcon(ICON.star, 20));
    btn.classList.toggle('bm-btn--on', on);
    btn.title = t(on ? 'bm.remove' : 'bm.add');
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  // 戻り値: 変えられたら true
  function changeBookmark(body) {
    return api('/api/bookmarks', { method: 'POST', body: body })
      .then(function (list) {
        state.bookmarks = list || [];
        if (state.page === 'bookmarks') renderPage();
        renderBookmarkButton();
        return true;
      })
      .catch(function (e) {
        if (e.message !== 'login') toast(e.message === 'tooManyBookmarks' ? t('bm.full') : t('error.write'));
        // フォルダが別の機器で消されていたなど: 今の保存を読み直す
        if (e.message === 'bookmarkFolder') loadBookmarks();
        return false;
      });
  }
  $('bm-toggle').addEventListener('click', function () {
    var f = state.files;
    if (!f.lib) return;
    if (isBookmarked()) changeBookmark({ remove: { lib: f.lib, path: f.path } });
    else changeBookmark({ add: { lib: f.lib, libName: f.libName, path: f.path, crumbs: f.crumbs } });
  });
  // ブックマークとフォルダを一緒に読む（フォルダの API がブックマークの一覧も返す）
  function loadBookmarks() {
    api('/api/bookmark-folders').then(function (r) {
      state.bmFolders = (r && r.folders) || [];
      state.bookmarks = (r && r.bookmarks) || [];
      if (state.page === 'bookmarks') renderPage();
      renderBookmarkButton();
    }).catch(function () {});
  }

  // ─── 履歴 ───────────────────────────────────────────────
  function historyWhere(h) {
    return [h.libName].concat((h.crumbs || []).map(function (c) { return c.name; })).join(' › ');
  }
  // 履歴の分類（T283）。動画には長さのある Web ブックマークも入れる（動画の表示と同じ）
  var HIST_FILTERS = ['all', 'video', 'image', 'archive'];
  function historyKind(h) {
    if (h.mediaType === 'video' || h.mediaType === 'web_bookmark') return 'video';
    if (h.mediaType === 'archive') return 'archive';
    return 'image';
  }
  function renderHistoryPage() {
    view.innerHTML = '';
    if (!state.history.length) {
      setStatus(t('side.noHistory'));
      return;
    }
    var chips = el('div', 'hist-filter');
    chips.setAttribute('role', 'tablist');
    HIST_FILTERS.forEach(function (f) {
      var b = el('button', 'hist-filter__chip' + (state.histFilter === f ? ' hist-filter__chip--on' : ''), t('history.filter.' + f));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.histFilter === f ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.histFilter = f;
        store('histFilter', f);
        renderPage();
      });
      chips.appendChild(b);
    });
    view.appendChild(chips);
    var shown = state.history.filter(function (h) {
      return state.histFilter === 'all' || historyKind(h) === state.histFilter;
    });
    setStatus(shown.length ? '' : t('history.noneOfKind'));
    shown.forEach(function (h) {
      var thumb = thumbImg({ media_id: h.mediaId, media_type: h.mediaType }, 'prow__img');
      var when = new Date(Number(h.at)).toLocaleString(WC.lang === 'ja' ? 'ja-JP' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      view.appendChild(pageRow(thumb, h.filename, historyWhere(h), when, function () { openFromHistory(h); }, function () {
        api('/api/history/remove', { method: 'POST', body: { mediaId: h.mediaId } })
          .then(function (list) {
            state.history = list || [];
            if (state.page === 'history') renderPage();
          })
          .catch(function (e) { if (e.message !== 'login') toast(t('error.write')); });
      }, t('history.remove')));
    });
  }
  // ─── 設定（T283）──────────────────────────────────────────
  // この機器だけの設定（ブラウザに保存）。項目は増やしていく
  function renderSettingsPage() {
    view.innerHTML = '';
    setStatus('');
    var box = el('div', 'settings');
    box.appendChild(el('p', 'settings__note', t('settings.deviceNote')));
    function choiceRow(label, hint, key, choices, current, format, onChange) {
      var row = el('div', 'settings__row');
      var text = el('div', 'settings__text');
      text.appendChild(el('div', 'settings__label', label));
      if (hint) text.appendChild(el('div', 'settings__hint', hint));
      row.appendChild(text);
      var sel = el('select', 'select settings__select');
      choices.forEach(function (c) {
        var o = el('option', null, format(c));
        o.value = String(c);
        if (c === current) o.selected = true;
        sel.appendChild(o);
      });
      sel.setAttribute('aria-label', label);
      sel.addEventListener('change', function () {
        store(key, sel.value);
        if (onChange) onChange(sel.value);
      });
      row.appendChild(sel);
      box.appendChild(row);
    }
    box.appendChild(el('h3', 'settings__group', t('settings.video')));
    choiceRow(t('settings.videoSkip'), t('settings.videoSkipHint'), 'videoSkip', VIDEO_SKIPS, videoSkipSec(),
      function (n) { return t('settings.seconds', { n: n }); });
    box.appendChild(el('h3', 'settings__group', t('settings.reader')));
    choiceRow(t('settings.readerJump'), t('settings.readerJumpHint'), 'readerJump', READER_JUMPS, readerJumpPages(),
      function (n) { return t('settings.pages', { n: n }); });
    choiceRow(t('settings.readerAnim'), t('settings.readerAnimHint'), 'readerAnim', [1, 0], readerAnim() ? 1 : 0,
      function (n) { return t(n ? 'settings.on' : 'settings.off'); });
    choiceRow(t('settings.readerTap'), t('settings.readerTapHint'), 'readerTap', READER_TAPS, Math.round(readerTapZone() * 100),
      function (n) { return t('settings.percent', { n: n }); });
    box.appendChild(el('h3', 'settings__group', t('settings.general')));
    choiceRow(t('settings.startScreen'), t('settings.startScreenHint'), 'startScreen', START_SCREENS, startScreen(),
      function (v) { return t('settings.start.' + v); });
    choiceRow(t('settings.thumbSize'), t('settings.thumbSizeHint'), 'thumbSize', THUMB_SIZES, thumbSize(),
      function (v) { return t('settings.thumb.' + v); }, applyThumbSize);
    view.appendChild(box);
  }

  $('page-action').addEventListener('click', function () {
    api('/api/history/clear', { method: 'POST', body: {} })
      .then(function () {
        state.history = [];
        if (state.page === 'history') renderPage();
      })
      .catch(function () { toast(t('error.write')); });
  });
  function loadHistory() {
    api('/api/history').then(function (list) {
      state.history = list || [];
      if (state.page === 'history') renderPage();
    }).catch(function () {});
  }
  // 履歴の項目: そのファイルのフォルダへ移り、一覧が読めたらそのファイルを開く。
  // 一覧の最初のページに無い（多いフォルダの後ろの方）ときは、そのファイルだけを開く
  function openFromHistory(h) {
    goToFolder(h);
    // 種類に合った表示で開く（動画は動画、書庫と画像は本棚。ファイルの表示のときはそのまま）
    if (state.mode !== 'files') {
      state.mode = h.mediaType === 'video' || h.mediaType === 'web_bookmark' ? 'video' : 'manga';
    }
    renderBar();
    state.pendingOpen = h.mediaId;
    reload();
    window.scrollTo(0, 0);
  }
  function openPending() {
    var id = state.pendingOpen;
    var index = -1;
    state.items.forEach(function (it, i) { if (it.media_id === id) index = i; });
    if (index >= 0) {
      state.pendingOpen = null;
      openItem(index);
      return;
    }
    if (!state.done) return; // まだ続きがある: 次のページで探す（最初のページを読んだ時点で無ければ下で開く）
    state.pendingOpen = null;
    openAlone(id);
  }
  // 一覧に無いファイルを、そのファイルだけで開く
  function openAlone(id) {
    api('/api/item/' + encodeURIComponent(id)).then(function (r) {
      var item = r.item;
      if (!item) return;
      if (item.media_type === 'video' || item.media_type === 'web_bookmark') openVideo(item);
      else if (item.media_type === 'archive') openReader(item);
      else openImages(item);
    }).catch(function () { toast(t('list.error')); });
  }

  $('logout').addEventListener('click', function () {
    api('/api/logout', { method: 'POST', body: {} }).finally(function () { location.replace('/login'); });
  });

  // ─── 開く ───────────────────────────────────────────────
  var overlay = $('overlay');
  var stage = $('ov-stage');
  var tools = $('ov-tools');
  var info = $('info');
  var current = null; // { item, kind, cleanup }
  var toastTimer = null;

  function toast(text, actionLabel, onAction) {
    var tEl = $('toast');
    // 全画面の間は全画面の要素の外が描かれないので、知らせをその中へ移す
    var host = document.fullscreenElement || document.webkitFullscreenElement || document.body;
    if (tEl.parentNode !== host) host.appendChild(tEl);
    tEl.innerHTML = '';
    tEl.appendChild(el('span', null, text));
    if (actionLabel) {
      var b = el('button', 'btn btn--small', actionLabel);
      b.type = 'button';
      b.addEventListener('click', function () { tEl.hidden = true; onAction(); });
      tEl.appendChild(b);
    }
    tEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { tEl.hidden = true; }, 5000);
  }

  // ─── iPhone などの音量（T249）───────────────────────────
  // iOS はページから <video> の音量を変えられない（volume がいつも 1）。音を Web Audio に通して、
  // ページの側で音量（GainNode）を下げる。AudioContext は利用者の操作の中で作らないと鳴らないので、
  // 最初に画面を触ったときに作っておき、動画を始めるときに動いていればそれに通す（動いていなければ今までどおり本体の音量）
  var pageVolumeLocked = (function () {
    try {
      var probe = document.createElement('video');
      probe.volume = 0.5;
      return Math.abs(probe.volume - 0.5) > 0.01;
    } catch (e) {
      return false;
    }
  })();
  var AudioCtx = window.AudioContext || window.webkitAudioContext || null;
  var audioCtx = null;
  function unlockAudio() {
    if (!pageVolumeLocked || !AudioCtx) return;
    try {
      if (!audioCtx) {
        // 消音スイッチがオンでも動画の音を鳴らす（Web Audio は既定では消音スイッチに従う。Safari 17 から）
        if (navigator.audioSession) {
          try { navigator.audioSession.type = 'playback'; } catch (e) { /* 古い Safari は無い */ }
        }
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state !== 'running') {
        var p = audioCtx.resume();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) {
      audioCtx = null; // 作れなければ本体の音量のまま
    }
  }
  if (pageVolumeLocked && AudioCtx) {
    ['touchend', 'click', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, unlockAudio, { capture: true, passive: true });
    });
    // 裏に回ると iOS は止めるので、戻ったときに動かし直す
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && audioCtx && audioCtx.state !== 'running') {
        var p = audioCtx.resume();
        if (p && p.catch) p.catch(function () {});
      }
    });
  }
  // 動いている AudioContext（Web Audio で音量を変えられるとき）。無ければ null
  function runningAudioCtx() {
    return audioCtx && audioCtx.state === 'running' ? audioCtx : null;
  }

  function openItem(index) {
    var item = state.items[index];
    if (!item) return;
    if (isVideoItem(item)) openVideoAt(index);
    else if (item.media_type === 'archive') openReader(item);
    else openImages(item);
  }

  function showOverlay(item, kind) {
    closeOverlay(true);
    current = { item: item, kind: kind, cleanup: null };
    overlay.hidden = false;
    overlay.className = 'overlay overlay--' + kind;
    $('ov-title').textContent = stem(item.filename);
    tools.innerHTML = '';
    stage.innerHTML = '';
    info.hidden = true;
    document.body.classList.add('noscroll');
    // 戻るボタンで閉じられるように
    if (!history.state || !history.state.ov) history.pushState({ ov: true }, '');
  }

  function closeOverlay(silent) {
    if (!current) return;
    if (current.cleanup) current.cleanup();
    current = null;
    overlay.hidden = true;
    stage.innerHTML = '';
    document.body.classList.remove('noscroll');
    if (!silent && history.state && history.state.ov) history.back();
  }
  $('ov-close').addEventListener('click', function () { closeOverlay(); });
  window.addEventListener('popstate', function () { if (current && !current.pip) closeOverlay(true); });
  $('ov-info').addEventListener('click', function () {
    if (!current) return;
    if (!info.hidden) {
      info.hidden = true;
      return;
    }
    renderInfo(current.item);
  });

  // 開いたことを記録する。history: false なら履歴には足さない（画像を前後に送って見た分）
  function markViewed(item, history) {
    api('/api/item/' + encodeURIComponent(item.media_id) + '/viewed', { method: 'POST', body: { history: history !== false } })
      .then(function () { if (history !== false) loadHistory(); })
      .catch(function () {});
  }

  function toolButton(label, onClick, iconPath) {
    var b = el('button', 'tool');
    b.type = 'button';
    if (iconPath) setToolIcon(b, iconPath, label);
    else b.textContent = label;
    b.addEventListener('click', onClick);
    tools.appendChild(b);
    return b;
  }
  // アイコンのボタン（状態で絵が変わるものは呼び直す。何の状態かは title で出す）
  function setToolIcon(b, iconPath, label) {
    b.classList.add('tool--icon');
    b.innerHTML = '';
    b.appendChild(svgIcon(iconPath, 22));
    b.title = label;
    b.setAttribute('aria-label', label);
  }

  // 動画（今の一覧の動画の間で前後に送る）。ブラウザの標準の操作部は使わず、自前の操作部を出す
  // （標準の「…」のメニューはダウンロードを出し、外を押しても閉じず、ページから手を入れられないため）
  function isVideoItem(it) {
    return it.media_type === 'video' || it.media_type === 'web_bookmark';
  }
  function openVideo(item) {
    openVideoResume([item], 0);
  }
  function openVideoAt(index) {
    var list = [];
    var pos = 0;
    state.items.forEach(function (it, i) {
      if (isVideoItem(it)) {
        if (i === index) pos = list.length;
        list.push(it);
      }
    });
    openVideoResume(list, pos);
  }

  // 動画の続き（T249）。見始め（10 秒まで）と見終わり（残り 15 秒）は覚えない（尋ねずに最初から）
  var RESUME_MIN_SEC = 10;
  var RESUME_END_SEC = 15;
  // 覚えていた位置から再生を始める秒（続きから再生しないなら 0）
  function resumePoint(progress, item) {
    if (!progress) return 0;
    var at = Number(progress.position) || 0;
    var d = (Number(item.duration_ms) || 0) / 1000 || Number(progress.duration) || 0;
    if (at < RESUME_MIN_SEC) return 0;
    if (d && at > d - RESUME_END_SEC) return 0;
    return at;
  }
  function videoDurationSec(item, progress) {
    return (Number(item.duration_ms) || 0) / 1000 || (progress && Number(progress.duration)) || 0;
  }
  // 続きの記録があれば、開く前に「続きから / 最初から」を選ばせる（書庫と同じ）
  function openVideoResume(list, pos) {
    if (!list.length) return;
    var it = list[pos];
    api('/api/video-progress/' + encodeURIComponent(it.media_id)).then(function (r) {
      var at = resumePoint(r.progress, it);
      if (!at) { openVideoList(list, pos, 0); return; }
      chooseStart(it, [
        { label: t('player.resumeFrom', { time: fmtTime(at), total: fmtTime(videoDurationSec(it, r.progress)) }), primary: true, run: function () { openVideoList(list, pos, at); } },
        { label: t('reader.fromStart'), run: function () { openVideoList(list, pos, 0); } },
      ]);
    }).catch(function () { openVideoList(list, pos, 0); });
  }
  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return h ? h + ':' + pad(m) + ':' + pad(r) : m + ':' + pad(r);
  }
  // リピート: なし（最後の動画まで続けて再生して止まる）→ 全体（最後の次は最初へ）→ 1 つ（同じ動画をくり返す）
  var REPEATS = ['off', 'all', 'one'];

  // startAt: 最初の動画を始める秒（開く前に「続きから」を選んだとき）。前へ・次へで移った動画は、覚えていれば続きから再生する
  function openVideoList(list, pos, startAt) {
    if (!list.length) return;
    showOverlay(list[pos], 'video');
    var player = el('div', 'player');
    var screen = el('div', 'player__screen');
    var hint = el('div', 'player__hint');
    hint.hidden = true;
    var bar = el('div', 'player-bar');
    player.appendChild(screen);
    player.appendChild(hint);
    player.appendChild(bar);
    // 上の帯: 左に閉じるボタン、ファイル名と場所（T283。以前は書庫と同じ真ん中の閉じるボタンに出していた）。
    // 操作部と一緒に出し入れする。全画面のときにも出るよう、全画面にする要素（player）の中に置く
    var top = el('div', 'player-top');
    var closeB = el('button', 'pbtn player-top__close');
    closeB.type = 'button';
    closeB.appendChild(svgIcon(ICON.close, 22));
    closeB.title = t('viewer.close');
    closeB.setAttribute('aria-label', t('viewer.close'));
    closeB.addEventListener('click', function (e) {
      e.stopPropagation();
      closeOverlay();
    });
    var topText = el('div', 'player-top__text');
    var closeName = el('div', 'player-top__name', '');
    var closeWhere = el('div', 'player-top__where', '');
    topText.appendChild(closeName);
    topText.appendChild(closeWhere);
    top.appendChild(closeB);
    top.appendChild(topText);
    // 詳細（評価・タグ）のボタンも同じ行の右端に（T283。ユーザーから。外側の上の帯は動画では出さない）
    var infoB = el('button', 'pbtn player-top__info');
    infoB.type = 'button';
    infoB.innerHTML = $('ov-info').innerHTML;
    infoB.title = t('viewer.info');
    infoB.setAttribute('aria-label', t('viewer.info'));
    infoB.addEventListener('click', function (e) {
      e.stopPropagation();
      $('ov-info').click();
      poke();
    });
    top.appendChild(infoB);
    player.appendChild(top);
    // 真ん中の一時停止 / 再生（薄く。操作部と一緒に出し入れする。T283）
    var centerB = el('button', 'player-center');
    centerB.type = 'button';
    centerB.addEventListener('click', function (e) {
      e.stopPropagation();
      togglePlay();
      poke();
    });
    player.appendChild(centerB);
    // ダブルタップで送ったときの表示（T283。ユーザーから: YouTube のように、押した側に ▶▶▶ と送った秒数の合計を出す）
    function skipFx(cls, arrow) {
      var fx = el('div', 'skip-fx ' + cls);
      fx.hidden = true;
      var arrows = el('div', 'skip-fx__arrows');
      for (var k = 0; k < 3; k++) arrows.appendChild(el('span', 'skip-fx__arrow', arrow));
      fx.appendChild(arrows);
      var label = el('div', 'skip-fx__label', '');
      fx.appendChild(label);
      player.appendChild(fx);
      return { box: fx, label: label, total: 0, timer: null };
    }
    var fxBack = skipFx('skip-fx--back', '◀');
    var fxFwd = skipFx('skip-fx--fwd', '▶');
    // 続けて叩いている間は秒数を足していき、止めたら少しして消す
    function showSkipFx(dir, sec) {
      var fx = dir < 0 ? fxBack : fxFwd;
      var other = dir < 0 ? fxFwd : fxBack;
      other.box.hidden = true;
      other.total = 0;
      fx.total += sec;
      fx.label.textContent = t('player.skipSec', { n: fx.total });
      // 叩くたびに矢印の流れを始めからやり直す
      fx.box.hidden = false;
      fx.box.classList.remove('skip-fx--play');
      void fx.box.offsetWidth;
      fx.box.classList.add('skip-fx--play');
      clearTimeout(fx.timer);
      fx.timer = setTimeout(function () {
        fx.box.hidden = true;
        fx.total = 0;
      }, 800);
    }
    stage.appendChild(player);
    var firstLoad = true;
    var lastSaveAt = 0;
    var vItem = null; // v で再生している動画（続きの記録に使う）

    var v = null; // 再生中の <video>（再生できないものを開いているときは null）
    var gen = 0; // 開き直したら古い応答を捨てる
    var timer = null;
    var hideTimer = null;
    var hintTimer = null;
    var seeking = false; // シークバーを動かしている間は再生位置で上書きしない
    var wheelTarget = null; // ホイールで送った先（シークが済むまで currentTime が古いので、ここに足していく）
    var wheelTimer = null;
    var volLocked = null; // iPhone などは音量をページから変えられない（変えても 1 のまま）
    var audioSrc = null; // Web Audio に通しているときの音の入口（MediaElementSource）と音量（GainNode）。T249
    var gain = null;
    var hlsPlayer = null; // 変換しながら配る動画を hls.js で再生しているとき（T241）
    // ページから音量を変えられるか（<video> の volume が効く・Web Audio に通している）
    function canSetVolume() {
      return !volLocked || !!gain;
    }
    // 今の音量（0〜1。ミュートは含めない）
    function currentVolume() {
      if (!v) return 0;
      return gain ? volume : v.volume;
    }
    var repeat = REPEATS.indexOf(store('repeat')) >= 0 ? store('repeat') : 'off';
    var savedVol = store('volume');
    var volume = savedVol !== null && isFinite(Number(savedVol)) ? Math.min(1, Math.max(0, Number(savedVol))) : 1;

    function setLabel(b, label) {
      b.title = label;
      b.setAttribute('aria-label', label);
    }
    function setIconOf(b, icon) {
      b.innerHTML = '';
      b.appendChild(svgIcon(icon, 22));
    }
    function pbtn(icon, label, onClick) {
      var b = el('button', 'pbtn');
      b.type = 'button';
      setIconOf(b, icon);
      setLabel(b, label);
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        onClick();
        poke();
      });
      return b;
    }

    var seek = el('input', 'seek player__seek');
    seek.type = 'range';
    seek.min = '0';
    seek.max = '1000';
    seek.step = '1';
    seek.value = '0';
    seek.setAttribute('aria-label', t('player.seek'));
    var row = el('div', 'player__row');
    var prevB = pbtn(ICON.prev, t('player.prev'), function () { go(-1); });
    var playB = pbtn(ICON.play, t('player.play'), togglePlay);
    var nextB = pbtn(ICON.next, t('player.next'), function () { go(1); });
    var time = el('span', 'player__time', '');
    var spacer = el('span', 'player__spacer');
    var repeatB = pbtn(ICON.repeat, '', cycleRepeat);
    var volB = pbtn(ICON.volume, t('player.mute'), toggleMute);
    var volR = el('input', 'player__vol');
    volR.type = 'range';
    volR.min = '0';
    volR.max = '100';
    volR.step = '1';
    volR.setAttribute('aria-label', t('player.volume'));
    var pipB = pbtn(ICON.pip, t('player.pip'), enterPip);
    var fsB = pbtn(ICON.fullscreen, t('player.fullscreen'), toggleFullscreen);
    [prevB, playB, nextB, time, spacer, repeatB, volB, volR, pipB, fsB].forEach(function (e) { row.appendChild(e); });
    bar.appendChild(seek);
    bar.appendChild(row);
    renderRepeat();

    function duration() {
      if (v && isFinite(v.duration) && v.duration > 0) return v.duration;
      return (list[pos].duration_ms || 0) / 1000;
    }
    function canGo(d) {
      if (repeat === 'all') return list.length > 1;
      var n = pos + d;
      return n >= 0 && n < list.length;
    }
    function go(d) {
      if (!canGo(d)) return;
      pos = (pos + d + list.length) % list.length;
      load();
    }
    // 再生位置を覚える（T249）。見始め・見終わりの位置なら記録を消す（次は尋ねずに最初から）
    function saveVideoProgress(me, it) {
      if (!me) return;
      lastSaveAt = Date.now();
      var d = isFinite(me.duration) && me.duration > 0 ? me.duration : (Number(it.duration_ms) || 0) / 1000;
      var p = me.ended ? d : me.currentTime;
      var keep = p >= RESUME_MIN_SEC && !(d && p > d - RESUME_END_SEC);
      api('/api/video-progress/' + encodeURIComponent(it.media_id), {
        method: 'PUT',
        body: { position: keep ? Math.round(p * 10) / 10 : 0, duration: Math.round((d || 0) * 10) / 10 },
      }).catch(function () { /* 覚えられなくても再生は続ける */ });
    }
    function stopVideo() {
      if (!v) return;
      // load() は current.item を次の動画に変えてから呼ぶので、再生していた動画（vItem）で覚える
      if (vItem) saveVideoProgress(v, vItem);
      vItem = null;
      v.pause();
      // hls.js を外す（変換の断片を読みに行くのも止まる。PC は 30 秒頼まれなければ変換を止める）
      if (hlsPlayer) {
        try { hlsPlayer.destroy(); } catch (e) { /* 外せなくても次へ進む */ }
        hlsPlayer = null;
      }
      v.removeAttribute('src');
      v.load();
      v = null;
      // Web Audio の経路を外す（<video> ごとに 1 つ作るので、次の動画は新しく作る）
      try { if (audioSrc) audioSrc.disconnect(); } catch (e) { /* 外せなくても次へ進む */ }
      try { if (gain) gain.disconnect(); } catch (e) { /* 同上 */ }
      audioSrc = null;
      gain = null;
    }
    // 再生できるものだけシーク・再生・音量・全画面を出す（前へ・次へ・リピートはいつも出す）
    function setReady(ready) {
      [seek, playB, time, volB, volR, pipB, fsB, centerB].forEach(function (e) { e.hidden = !ready; });
      if (ready && !canSetVolume()) volR.hidden = true;
      if (ready && !pipSupported()) pipB.hidden = true;
      player.classList.toggle('player--ready', ready);
    }
    function load() {
      var it = list[pos];
      current.item = it;
      $('ov-title').textContent = stem(it.filename);
      closeName.textContent = it.filename;
      closeWhere.textContent = '';
      if (!info.hidden) renderInfo(it);
      stopVideo();
      clearTimeout(timer);
      var token = ++gen;
      screen.innerHTML = '';
      setReady(false);
      prevB.disabled = !canGo(-1);
      nextB.disabled = !canGo(1);
      showChrome();
      // 閉じるボタンに添える場所（ソース › フォルダ…）
      api('/api/item/' + encodeURIComponent(it.media_id)).then(function (r) {
        var l = r.location;
        if (!l || token !== gen || !current) return;
        closeWhere.textContent = [l.libName].concat(l.folders || []).join(' › ');
      }).catch(function () { /* 場所が出なくても閉じられる */ });
      // どこから始めるか: 最初の動画は開く前に選んだ位置。前へ・次へで移った動画は、覚えていれば続きから（知らせに「最初から」を出す）
      var resume;
      if (firstLoad) {
        firstLoad = false;
        resume = Promise.resolve({ at: Number(startAt) || 0, auto: false });
      } else {
        resume = api('/api/video-progress/' + encodeURIComponent(it.media_id))
          .then(function (r) { return { at: resumePoint(r.progress, it), auto: true }; })
          .catch(function () { return { at: 0, auto: false }; });
      }
      resume.then(function (res) {
        if (token !== gen || !current) return;
        check(it, token, res);
      });
    }
    function check(it, token, res) {
      api('/api/video/' + encodeURIComponent(it.media_id)).then(function (r) {
        if (token !== gen || !current) return;
        screen.innerHTML = '';
        if (r.status === 'ready') {
          start(it, r.src, res, !!r.hls);
        } else if (r.status === 'external') {
          var a = el('a', 'btn btn--primary', t('video.external'));
          a.href = r.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          screen.appendChild(thumbImg(it, 'video-poster'));
          screen.appendChild(a);
        } else {
          screen.appendChild(thumbImg(it, 'video-poster'));
          screen.appendChild(el('p', 'msg', t('video.unsupported.' + (r.reason || 'videoCodec'))));
        }
      }).catch(function () {
        if (token === gen && current) screen.appendChild(el('p', 'msg', t('list.error')));
      });
    }
    function start(it, src, res, hls) {
      var me = el('video', 'video');
      v = me;
      vItem = it;
      lastSaveAt = Date.now();
      me.playsInline = true;
      me.preload = 'metadata';
      me.poster = '/thumb/' + encodeURIComponent(it.media_id) + '?size=l';
      if (volLocked === null) {
        me.volume = 0.5;
        volLocked = Math.abs(me.volume - 0.5) > 0.01;
      }
      me.volume = volume;
      // ページから音量を変えられない機器（iPhone など）は、音を Web Audio に通して音量を下げる（T249）。
      // AudioContext が動いていない（まだ画面を触っていない・作れない）ときは通さない
      // （止まった AudioContext に通すと音が出なくなるため。本体の音量のまま鳴らす）
      var ctx = volLocked ? runningAudioCtx() : null;
      if (ctx) {
        try {
          audioSrc = ctx.createMediaElementSource(me);
          gain = ctx.createGain();
          gain.gain.value = volume;
          audioSrc.connect(gain);
          gain.connect(ctx.destination);
        } catch (e) {
          audioSrc = null;
          gain = null;
        }
      }
      me.loop = repeat === 'one';
      var viewed = false;
      me.addEventListener('play', function () {
        if (!viewed) { viewed = true; markViewed(it); }
        renderPlay();
        poke();
      });
      me.addEventListener('pause', function () {
        renderPlay();
        showChrome();
        if (me === v && !me.ended) saveVideoProgress(me, it); // 止めたところを覚える（閉じたときは stopVideo が覚える）
      });
      me.addEventListener('timeupdate', function () {
        renderTime();
        // 再生中は 5 秒ごとに覚える（タブを閉じた・電池が切れたときも、だいたいの位置が残るように）
        if (me === v && !me.paused && Date.now() - lastSaveAt > 5000) saveVideoProgress(me, it);
      });
      me.addEventListener('loadedmetadata', renderTime);
      me.addEventListener('durationchange', renderTime);
      me.addEventListener('leavepictureinpicture', function () { if (me === v) onPipLeave(); });
      me.addEventListener('webkitpresentationmodechanged', function () {
        if (me === v && me.webkitPresentationMode !== 'picture-in-picture') onPipLeave();
      });
      me.addEventListener('volumechange', renderVolume);
      me.addEventListener('ended', function () {
        if (me !== v) return;
        saveVideoProgress(me, it); // 見終わったので記録を消す（次に開いたときは最初から）
        // リピートなし・全体のリピートは次の動画へ（なしなら最後の動画で止まる）
        if (canGo(1)) go(1);
        else { renderPlay(); showChrome(); }
      });
      // 続きから: 長さが分かってから位置を移す（iPhone は読み込む前の currentTime を受け付けない）
      var at = res && res.at > 0 ? res.at : 0;
      if (at) {
        var seekOnce = function () {
          me.removeEventListener('loadedmetadata', seekOnce);
          if (me !== v) return;
          try { me.currentTime = at; } catch (err) { /* 移せなければ最初から */ }
          renderTime();
        };
        me.addEventListener('loadedmetadata', seekOnce);
        if (res.auto) {
          toast(t('player.resumed', { time: fmtTime(at) }), t('reader.fromStart'), function () {
            if (me !== v) return;
            me.currentTime = 0;
            renderTime();
          });
        }
      }
      if (hls) attachHls(me, src);
      else me.src = src;
      screen.appendChild(me);
      setReady(true);
      renderPlay();
      renderVolume();
      renderTime();
      me.play().catch(function () { /* 自動再生が止められても、再生ボタンで始められる */ });
    }

    // 変換しながら配る動画（HLS。T241）。iPhone・Android などブラウザが自分で再生できるならそのまま、
    // できなければ hls.js（Apache-2.0。/static/hls.light.min.js）を読み込んで再生する
    function attachHls(me, src) {
      if (me.canPlayType('application/vnd.apple.mpegurl')) {
        me.src = src;
        return;
      }
      loadHlsJs().then(function (Hls) {
        if (me !== v) return;
        if (!Hls || !Hls.isSupported()) {
          screen.appendChild(el('p', 'msg', t('video.unsupported.hls')));
          return;
        }
        // Worker は blob: から作るので、CSP（script-src 'self'）で止まる。本体の画面の処理で十分軽い
        hlsPlayer = new Hls({ enableWorker: false, maxBufferLength: 30 });
        hlsPlayer.on(Hls.Events.ERROR, function (_e, data) {
          if (!data || !data.fatal || me !== v) return;
          // 断片が来ない（PC の変換が失敗した）ときは、続けても再生できない
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            screen.appendChild(el('p', 'msg', t('video.transcodeFailed')));
          } else {
            try { hlsPlayer.recoverMediaError(); } catch (e) { /* 直せなければそのまま */ }
          }
        });
        hlsPlayer.loadSource(src);
        hlsPlayer.attachMedia(me);
      });
    }

    function togglePlay() {
      if (!v) return;
      if (v.paused || v.ended) v.play().catch(function () {});
      else v.pause();
    }
    function renderPlay() {
      var playing = !!v && !v.paused && !v.ended;
      setIconOf(playB, playing ? ICON.pause : ICON.play);
      setLabel(playB, t(playing ? 'player.pause' : 'player.play'));
      centerB.innerHTML = '';
      centerB.appendChild(svgIcon(playing ? ICON.pause : ICON.play, 40));
      setLabel(centerB, t(playing ? 'player.pause' : 'player.play'));
    }

    // ピクチャーインピクチャー（T283）: 動画を画面の隅に小さく出したまま、一覧に戻る。
    // プレーヤーは閉じずに隠すだけにする（閉じると <video> が消えて小さな画面も終わる）。
    // 小さな画面から戻したらプレーヤーを出し直し、小さな画面を閉じたら（止まる）プレーヤーも閉じる
    function pipSupported() {
      var probe = v || document.createElement('video');
      // iPhone のホーム画面のアプリは、ページからのピクチャーインピクチャーを断る（NotSupportedError。Safari で開けばできる。
      // ユーザーの実機で確かめた）。ボタンを出さない
      var standalone = window.navigator.standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      if (standalone && probe.webkitSetPresentationMode) return false;
      return !!((document.pictureInPictureEnabled && probe.requestPictureInPicture) ||
        (probe.webkitSupportsPresentationMode && probe.webkitSupportsPresentationMode('picture-in-picture')));
    }
    function enterPip() {
      if (!v) return;
      var me = v;
      // iPhone の Safari は、標準の方式（requestPictureInPicture）が断られることがあった（ホーム画面のアプリで「できませんでした」。
      // ユーザーから）。iPhone 自前の方式（webkitSetPresentationMode）があればそちらで入る。
      // 自前の方式は失敗しても例外にならないので、入ったかは知らせ（webkitpresentationmodechanged）で受け、来なければ失敗にする
      if (me.webkitSupportsPresentationMode && me.webkitSupportsPresentationMode('picture-in-picture') && me.webkitSetPresentationMode) {
        var entered = false;
        var onMode = function () {
          if (me.webkitPresentationMode !== 'picture-in-picture') return;
          entered = true;
          me.removeEventListener('webkitpresentationmodechanged', onMode);
          afterPip(me);
        };
        me.addEventListener('webkitpresentationmodechanged', onMode);
        try {
          me.webkitSetPresentationMode('picture-in-picture');
        } catch (e) {
          me.removeEventListener('webkitpresentationmodechanged', onMode);
          pipFailed(e);
          return;
        }
        setTimeout(function () {
          if (entered) return;
          me.removeEventListener('webkitpresentationmodechanged', onMode);
          if (me.webkitPresentationMode === 'picture-in-picture') afterPip(me);
          else pipFailed({ name: 'mode:' + me.webkitPresentationMode });
        }, 1500);
        return;
      }
      if (!(document.pictureInPictureEnabled && me.requestPictureInPicture)) return;
      me.requestPictureInPicture().then(function () { afterPip(me); }).catch(pipFailed);
    }
    // 失敗の理由を添えて知らせる（実機でしか分からないことが多いので、名前だけでも出す）
    function pipFailed(e) {
      toast(t('player.pipFailed') + (e && e.name ? '（' + e.name + '）' : ''));
    }
    function afterPip(me) {
      if (me !== v || !current || current.pip) return;
      if (pseudoFs) setPseudoFs(false);
      if (fullscreenElement() === player) exitFullscreen();
      hideForPip();
    }
    // プレーヤーは消さずに見えなくするだけにする（iPhone は <video> を表示から外すと小さな画面も終わることがあるため。推測）
    function hideForPip() {
      current.pip = true;
      overlay.classList.add('overlay--pip');
      document.body.classList.remove('noscroll');
      // 戻るボタンの記録（開いたときに積んだ分）を外す。popstate では閉じない（current.pip）
      if (history.state && history.state.ov) history.back();
    }
    function onPipLeave() {
      if (!current || !current.pip) return;
      current.pip = false;
      if (v && !v.paused && !v.ended) {
        // 小さな画面から戻した: プレーヤーを出し直す
        overlay.classList.remove('overlay--pip');
        document.body.classList.add('noscroll');
        history.pushState({ ov: true }, '');
        poke();
      } else {
        closeOverlay(true);
      }
    }
    function renderTime() {
      if (!v) return;
      var d = duration();
      var cur = wheelTarget !== null ? wheelTarget : v.currentTime;
      if (!seeking) seek.value = String(d ? Math.round((cur / d) * 1000) : 0);
      time.textContent = fmtTime(cur) + ' / ' + fmtTime(d);
    }
    seek.addEventListener('input', function () {
      if (!v) return;
      seeking = true;
      var d = duration();
      var to = (Number(seek.value) / 1000) * d;
      v.currentTime = to;
      time.textContent = fmtTime(to) + ' / ' + fmtTime(d);
      poke();
    });
    seek.addEventListener('change', function () { seeking = false; renderTime(); });
    seek.addEventListener('click', function (e) { e.stopPropagation(); });

    function setVolume(x) {
      if (!v || !canSetVolume()) return;
      volume = Math.min(1, Math.max(0, x));
      if (gain) {
        gain.gain.value = volume; // Web Audio に通しているときは GainNode で下げる（iPhone など。T249）
      } else {
        v.volume = volume;
      }
      if (volume > 0 && v.muted) v.muted = false;
      store('volume', String(Math.round(volume * 100) / 100));
      renderVolume(); // GainNode を変えても volumechange は来ないので、ここで描き直す
    }
    function toggleMute() {
      if (!v) return;
      v.muted = !v.muted;
      showHint(v.muted ? t('player.muted') : t('player.volumeAt', { n: Math.round(currentVolume() * 100) }));
    }
    function renderVolume() {
      if (!v) return;
      var vol = currentVolume();
      var silent = v.muted || vol === 0;
      setIconOf(volB, silent ? ICON.mute : ICON.volume);
      setLabel(volB, t(v.muted ? 'player.unmute' : 'player.mute'));
      volR.value = String(Math.round((v.muted ? 0 : vol) * 100));
    }
    volR.addEventListener('input', function () {
      setVolume(Number(volR.value) / 100);
      poke();
    });
    volR.addEventListener('click', function (e) { e.stopPropagation(); });

    function cycleRepeat() {
      repeat = REPEATS[(REPEATS.indexOf(repeat) + 1) % REPEATS.length];
      store('repeat', repeat);
      if (v) v.loop = repeat === 'one';
      renderRepeat();
      prevB.disabled = !canGo(-1);
      nextB.disabled = !canGo(1);
      showHint(t('player.repeat.' + repeat));
    }
    function renderRepeat() {
      setIconOf(repeatB, repeat === 'one' ? ICON.repeatOne : ICON.repeat);
      repeatB.classList.toggle('pbtn--on', repeat !== 'off');
      setLabel(repeatB, t('player.repeat.' + repeat));
    }

    function fullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || null;
    }
    function exitFullscreen() {
      var exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (!exit) return;
      var p = exit.call(document);
      if (p && p.catch) p.catch(function () {});
    }
    // 自前の全画面（T251）: 要素の全画面が無いブラウザ（iPhone の Safari）では、プレーヤーを画面いっぱいに広げる。
    // 以前は動画だけの全画面（標準のプレーヤー。webkitEnterFullscreen）にしていたが、その中のなぞる操作は iOS が受け取り、
    // 下へなぞると全画面が終わって音量も変えられなかった。ホーム画面に追加したアプリで開けばアドレスバーも出ない
    var pseudoFs = false;
    function setPseudoFs(on) {
      pseudoFs = on;
      player.classList.toggle('player--pseudo-fs', on);
      document.documentElement.classList.toggle('pseudo-fs', on);
      renderFullscreen();
      poke();
    }
    function toggleFullscreen() {
      if (pseudoFs) { setPseudoFs(false); return; }
      if (fullscreenElement()) { exitFullscreen(); return; }
      var req = player.requestFullscreen || player.webkitRequestFullscreen;
      if (req) {
        var q = req.call(player);
        if (q && q.catch) q.catch(function () {});
      } else {
        setPseudoFs(true);
      }
    }
    function renderFullscreen() {
      var on = pseudoFs || fullscreenElement() === player;
      setIconOf(fsB, on ? ICON.fullscreenExit : ICON.fullscreen);
      setLabel(fsB, t(on ? 'player.exitFullscreen' : 'player.fullscreen'));
    }
    document.addEventListener('fullscreenchange', renderFullscreen);
    document.addEventListener('webkitfullscreenchange', renderFullscreen);

    // 操作部は再生中に 3 秒触らなければ隠す（止まっている間・情報を開いている間は出したまま）
    function showChrome() {
      clearTimeout(hideTimer);
      overlay.classList.remove('overlay--chrome-off');
    }
    function poke() {
      showChrome();
      if (v && !v.paused && !v.ended) {
        hideTimer = setTimeout(function () {
          if (v && !v.paused && info.hidden && !seeking) overlay.classList.add('overlay--chrome-off');
        }, 3000);
      }
    }
    // atBar: 時間の表示は真ん中ではなく下のバーの少し上に出す（T283。ユーザーから: 真ん中だと動画が見えにくい）。
    // 音量・ミュートなどは今までどおり真ん中
    function showHint(text, atBar) {
      hint.textContent = text;
      hint.classList.toggle('player__hint--bar', !!atBar);
      hint.hidden = false;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(function () { hint.hidden = true; }, 800);
    }
    // quiet: 真ん中に時間を出さない（ダブルタップは押した側に ▶▶▶ を出すので。T283）
    function seekBy(sec, quiet) {
      if (!v) return;
      var d = duration();
      var base = wheelTarget !== null ? wheelTarget : v.currentTime;
      var to = Math.max(0, base + sec);
      if (d) to = Math.min(to, d);
      wheelTarget = to;
      v.currentTime = to;
      if (!quiet) showHint(fmtTime(to) + ' / ' + fmtTime(d), true);
      renderTime();
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(function () { wheelTarget = null; }, 400);
    }
    function volumeBy(dx) {
      if (!v || !canSetVolume()) return;
      setVolume((v.muted ? 0 : currentVolume()) + dx);
      showHint(t('player.volumeAt', { n: Math.round(volume * 100) }));
    }

    // ホイール・タッチパッド: 左右でシーク（100px で 5 秒）、上下で音量（ホイール 1 目盛りで 5%）。Shift + ホイールは左右
    screen.addEventListener('wheel', function (e) {
      if (!v) return;
      e.preventDefault();
      poke();
      var unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      var dx = e.deltaX * unit, dy = e.deltaY * unit;
      if (e.shiftKey && !dx) { dx = dy; dy = 0; }
      if (Math.abs(dx) > Math.abs(dy)) seekBy(dx * 0.05);
      else if (dy) volumeBy(-dy * 0.0005);
    }, { passive: false });

    // タッチ: 左右になぞるとシーク（離したところへ。画面の幅で最大 3 分）、上下になぞると音量。軽く触ると操作部の出し入れ。
    // マウス: 押すと再生 / 一時停止
    var drag = null;
    // ダブルタップで送る（T283）: 前に押した端（-1 左 / 1 右 / 0 真ん中）と時刻、1 回だけのときに出し入れする予約
    var DOUBLE_TAP_MS = 300;
    var tapSide = 0;
    var tapAt = 0;
    var tapTimer = null;
    var lastTouchAt = 0; // 指のダブルタップで dblclick（全画面）が来ても無視する
    screen.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse') lastTouchAt = Date.now();
      if (!e.isPrimary) { drag = null; return; }
      drag = {
        x: e.clientX, y: e.clientY, t: Date.now(), type: e.pointerType, mode: null, to: null,
        time: v ? (wheelTarget !== null ? wheelTarget : v.currentTime) : 0,
        vol: v ? (v.muted ? 0 : currentVolume()) : 0,
      };
      if (e.pointerType !== 'mouse') {
        try { screen.setPointerCapture(e.pointerId); } catch (err) { /* 捕まえられなくても動く */ }
      }
    });
    screen.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'mouse') return;
      if (!drag || !e.isPrimary || !v) return;
      if (window.visualViewport && window.visualViewport.scale > 1.05) return; // 拡大中はなぞっても動かさない
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.mode) {
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        drag.mode = Math.abs(dx) > Math.abs(dy) ? 'seek' : (canSetVolume() ? 'vol' : 'none');
        showChrome();
      }
      if (drag.mode === 'seek') {
        var d = duration();
        var span = Math.min(d || 180, 180);
        var to = Math.max(0, drag.time + (dx / Math.max(screen.clientWidth, 1)) * span);
        if (d) to = Math.min(to, d);
        drag.to = to;
        var diff = Math.round(to - drag.time);
        hint.textContent = (diff >= 0 ? '+' : '−') + fmtTime(Math.abs(diff)) + '  (' + fmtTime(to) + ' / ' + fmtTime(d) + ')';
        hint.classList.add('player__hint--bar');
        hint.hidden = false;
        clearTimeout(hintTimer);
        seeking = true;
        seek.value = String(d ? Math.round((to / d) * 1000) : 0);
      } else if (drag.mode === 'vol') {
        setVolume(drag.vol - dy / Math.max(screen.clientHeight * 0.6, 1));
        showHint(t('player.volumeAt', { n: Math.round(volume * 100) }));
      }
    });
    screen.addEventListener('pointerup', function (e) {
      if (!drag || !e.isPrimary) return;
      var g = drag;
      drag = null;
      if (g.mode === 'seek') {
        seeking = false;
        if (v && g.to !== null) v.currentTime = g.to;
        clearTimeout(hintTimer);
        hintTimer = setTimeout(function () { hint.hidden = true; }, 500);
        poke();
        return;
      }
      if (g.mode) { poke(); return; }
      if (Date.now() - g.t > 500) return;
      var chromeOn = !overlay.classList.contains('overlay--chrome-off');
      if (g.type === 'mouse') {
        togglePlay(); // マウスは今までどおり押すと再生 / 一時停止（送るのは ← → キーとホイール）
        poke();
        return;
      }
      // 指: 左右の端をダブルタップすると何秒か戻す / 送る（設定の秒数。T283。ユーザーから: 1 回押しただけで送ると誤って送る）。
      // 続けて叩くとさらに送る。1 回だけなら、どこでも操作部（上の帯・真ん中の一時停止・下の帯）の出し入れ
      // （端はダブルタップを待つので、出し入れが少し遅れる）
      var rect = screen.getBoundingClientRect();
      var x = g.x - rect.left;
      var side = !v ? 0 : x < rect.width * 0.3 ? -1 : x > rect.width * 0.7 ? 1 : 0;
      var now = Date.now();
      if (side && tapSide === side && now - tapAt < DOUBLE_TAP_MS) {
        clearTimeout(tapTimer);
        tapTimer = null;
        tapAt = now;
        seekBy(side * videoSkipSec(), true);
        showSkipFx(side, videoSkipSec());
        // どこを押しても操作部を出し、消える時間も同じにする（ユーザーから。以前は出していないと出さず、
        // 送った秒数の表示だけが一瞬出て、操作部が出てすぐ消えたように見えた）
        poke();
        return;
      }
      clearTimeout(tapTimer);
      tapSide = side;
      tapAt = now;
      // 出すか隠すかは押したときの状態で決める（待っている間にほかの理由で出ても、隠してしまわないように）
      var show = !chromeOn;
      if (!side) { setChromeShown(show); return; }
      tapTimer = setTimeout(function () { tapTimer = null; setChromeShown(show); }, DOUBLE_TAP_MS);
    });
    function setChromeShown(show) {
      if (show) poke();
      else overlay.classList.add('overlay--chrome-off');
    }
    screen.addEventListener('pointercancel', function () {
      if (drag && drag.mode === 'seek') { seeking = false; hint.hidden = true; renderTime(); }
      drag = null;
    });
    screen.addEventListener('dblclick', function (e) {
      if (Date.now() - lastTouchAt < 1000) return; // 指のダブルタップは送る操作（全画面にしない）
      if (v && e.target === v) toggleFullscreen();
    });
    player.addEventListener('mousemove', function () {
      // 指で押したあとに iPhone などが送ってくるマウスの動きは無視する（T283。ユーザーから: 端を押すと操作部が
      // 一瞬出てすぐ消えた。この動きで出したあと、ダブルタップを待っていた出し入れが隠していた）
      if (Date.now() - lastTouchAt < 1000) return;
      poke();
    });

    function onKey(e) {
      var tag = e.target && e.target.tagName;
      if ((tag === 'INPUT' && e.target.type !== 'range') || tag === 'TEXTAREA') return; // タグの入力中は奪わない
      if (current && current.pip) return; // 小さな画面で見ている間（プレーヤーは隠れている）は奪わない
      if (e.key === 'Escape') {
        if (pseudoFs) setPseudoFs(false); // 自前の全画面は Esc で戻す（閉じない）
        else if (!fullscreenElement()) closeOverlay();
        return;
      }
      if (!v) return;
      if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); poke(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(videoSkipSec()); poke(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-videoSkipSec()); poke(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); volumeBy(0.05); poke(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); volumeBy(-0.05); poke(); }
      else if (e.key === 'f') toggleFullscreen();
      else if (e.key === 'm') toggleMute();
    }
    document.addEventListener('keydown', onKey);
    // タブを切り替えた・閉じたときにも位置を覚える（スマホはそのまま裏で終わることがある）
    function onHidden() {
      if (document.visibilityState === 'hidden' && v && vItem) saveVideoProgress(v, vItem);
    }
    document.addEventListener('visibilitychange', onHidden);

    current.cleanup = function () {
      gen++;
      clearTimeout(timer);
      clearTimeout(hideTimer);
      clearTimeout(hintTimer);
      clearTimeout(wheelTimer);
      clearTimeout(tapTimer);
      clearTimeout(fxBack.timer);
      clearTimeout(fxFwd.timer);
      // 小さな画面で見ていたら終わる（<video> を外すので、どのみち終わる）
      if (v && document.pictureInPictureElement === v && document.exitPictureInPicture) {
        document.exitPictureInPicture().catch(function () {});
      }
      stopVideo();
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHidden);
      document.removeEventListener('fullscreenchange', renderFullscreen);
      document.removeEventListener('webkitfullscreenchange', renderFullscreen);
      if (fullscreenElement() === player) exitFullscreen();
      if (pseudoFs) {
        pseudoFs = false;
        document.documentElement.classList.remove('pseudo-fs');
      }
    };
    load();
  }

  // 書庫（漫画のように読む）。続きの記録があれば、開く前に「続きから / 最初から」を選ばせる
  function openReader(item) {
    api('/api/progress/' + encodeURIComponent(item.media_id)).then(function (r) {
      var p = r.progress ? Number(r.progress.page) : 0;
      var total = r.progress ? Number(r.progress.total) : 0;
      // 最初のページ・最後のページで閉じたものは尋ねない（読み終えたものは最初から）
      if (!(p > 0 && total && p < total - 1)) { readArchive(item, 0, false); return; }
      chooseStart(item, [
        { label: t('reader.resumeFrom', { page: p + 1, total: total }), primary: true, run: function () { readArchive(item, p, true); } },
        { label: t('reader.fromStart'), run: function () { readArchive(item, 0, false); } },
      ]);
    }).catch(function () { readArchive(item, 0, false); });
  }

  // 画像: そのフォルダの画像だけを、書庫と同じビューアーでめくる（動画・書庫・ほかのファイルは入れない）。
  // 並びは今の一覧の並び替え。そのフォルダで前に見た画像があれば、開く前に「続きから / この画像から」を選ばせる
  function openImages(item) {
    var p = new URLSearchParams();
    p.set('sort', state.sort === 'random' ? 'random:' + state.seed : state.sort);
    p.set('order', state.order);
    api('/api/item/' + encodeURIComponent(item.media_id) + '/folder-images?' + p.toString()).then(function (r) {
      var images = r.items && r.items.length ? r.items : [item];
      var index = Math.max(0, Math.min(images.length - 1, Number(r.index) || 0));
      var total = images.length;
      var saved = r.progress ? Number(r.progress.index) : -1;
      // 開いた画像が覚えていた画像なら尋ねない。最初・最後の画像の記録も尋ねない（書庫と同じ）
      if (!(saved > 0 && saved < total - 1 && saved !== index)) { readArchive(item, index, false, images); return; }
      chooseStart(item, [
        { label: t('reader.resumeFrom', { page: saved + 1, total: total }), primary: true, run: function () { readArchive(item, saved, true, images); } },
        { label: t('reader.fromHere', { page: index + 1, total: total }), run: function () { readArchive(item, index, false, images); } },
      ]);
    }).catch(function () { readArchive(item, 0, false, [item]); });
  }

  // 開く前の選択肢（外を押す・Esc で開かずに閉じる）
  function chooseStart(item, options) {
    var back = el('div', 'choice');
    var box = el('div', 'choice__box');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.appendChild(el('p', 'choice__title', stem(item.filename)));
    function done() {
      document.removeEventListener('keydown', onKey, true);
      back.remove();
    }
    function option(label, cls, onPick) {
      var b = el('button', 'btn choice__btn' + (cls ? ' ' + cls : ''), label);
      b.type = 'button';
      b.addEventListener('click', function () { done(); onPick(); });
      box.appendChild(b);
      return b;
    }
    var first = null;
    options.forEach(function (o) {
      var b = option(o.label, o.primary ? 'btn--primary' : '', o.run);
      if (!first) first = b;
    });
    // 外を押す・Esc で何もせずに閉じる
    back.addEventListener('click', function (e) { if (e.target === back) done(); });
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); done(); }
    }
    document.addEventListener('keydown', onKey, true);
    back.appendChild(box);
    document.body.appendChild(back);
    first.focus();
  }

  // images を渡すと、書庫のページの代わりにその画像の並びをめくる
  function readArchive(item, startPage, resumed, images) {
    showOverlay(item, 'reader');
    overlay.classList.add('overlay--chrome-off');
    var id = encodeURIComponent(item.media_id);
    var isImages = !!images;
    var orig = false; // 画像: 元の大きさで見る（ページを移ると縮小版に戻す）
    var lastPage = -1;
    var viewedFirst = null; // 画像: 開いた 1 枚（履歴に足した分。閲覧の記録を二重にしない）
    var rtl = (state.config.viewer && state.config.viewer.readingDirection) !== 'ltr';
    var stored = store('readerDir');
    if (stored === 'rtl' || stored === 'ltr') rtl = stored === 'rtl';
    var spread = store('readerSpread');
    spread = spread === null ? !!(state.config.viewer && state.config.viewer.spread) : spread === '1';
    var coverAlone = store('readerShift') !== '1';
    var count = 0;
    var page = 0;
    var saveTimer = null;
    var alive = true;

    var pagesEl = el('div', 'pages');
    stage.appendChild(pagesEl);
    var bottom = el('div', 'reader-bar');
    var seek = el('input', 'seek');
    seek.type = 'range';
    seek.min = '0';
    var label = el('span', 'page-label');
    // 枚数はバーの上の左端に（T283。ユーザーから）
    bottom.appendChild(label);
    bottom.appendChild(seek);
    overlay.appendChild(bottom);
    // 操作部を隠して見ている間、左下に今の位置（25 / 63）を小さく出す（T283。操作部を出すと消える）
    var pos = el('div', 'page-pos', '');
    overlay.appendChild(pos);
    // ページの一覧: 今のページを開いたまま、画面の真ん中より少し下に横に並べる（横にスクロールし、押すとそのページへ）
    var strip = el('div', 'page-strip');
    strip.setAttribute('aria-label', t('reader.pages'));
    strip.hidden = true;
    overlay.appendChild(strip);
    var stripBtns = [];

    var dirBtn = toolButton('', function () {
      rtl = !rtl;
      store('readerDir', rtl ? 'rtl' : 'ltr');
      strip.style.direction = rtl ? 'rtl' : 'ltr';
      render();
      toast(t(rtl ? 'reader.rtl' : 'reader.ltr'));
    }, ICON.rtl);
    var spreadBtn = toolButton('', function () {
      spread = !spread;
      store('readerSpread', spread ? '1' : '0');
      render();
      toast(t(spread ? 'reader.spread' : 'reader.single'));
    }, ICON.spread);
    var shiftBtn = toolButton(t('reader.shift'), function () {
      coverAlone = !coverAlone;
      store('readerShift', coverAlone ? '0' : '1');
      render();
      toast(t('reader.shift'));
    }, ICON.shift);

    // 真ん中の幅の広い閉じるボタン（左上の閉じるボタンとタイトルの代わり。ファイル名とソースの中の場所を小さく添える）
    var closeBig = el('button', 'reader-close');
    closeBig.type = 'button';
    var closeHead = el('span', 'reader-close__head');
    closeHead.appendChild(svgIcon(ICON.close, 20));
    closeHead.appendChild(el('span', null, t('viewer.close')));
    closeBig.appendChild(closeHead);
    var closeName = el('span', 'reader-close__name', item.filename);
    closeBig.appendChild(closeName);
    var closeWhere = el('span', 'reader-close__where', '');
    closeBig.appendChild(closeWhere);
    closeBig.addEventListener('click', function () { closeOverlay(); });
    overlay.appendChild(closeBig);
    api('/api/item/' + id).then(function (r) {
      var l = r.location;
      if (!l || !alive) return;
      closeWhere.textContent = [l.libName].concat(l.folders || []).join(' › ');
    }).catch(function () { /* 場所が出なくても閉じられる */ });
    var origBtn = isImages ? toolButton(t('viewer.original'), function () {
      orig = !orig;
      render();
    }, ICON.original) : null;

    // 全画面（ビューアー全体。iPhone の Safari は要素の全画面が無いので出さない）
    function fsElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || null;
    }
    function exitFs() {
      var exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (!exit) return;
      var p = exit.call(document);
      if (p && p.catch) p.catch(function () {});
    }
    var requestFs = overlay.requestFullscreen || overlay.webkitRequestFullscreen;
    var fsBtn = requestFs ? toolButton(t('player.fullscreen'), toggleFs, ICON.fullscreen) : null;
    function toggleFs() {
      if (fsElement()) { exitFs(); return; }
      var q = requestFs.call(overlay);
      if (q && q.catch) q.catch(function () {});
    }
    function renderFs() {
      if (!fsBtn) return;
      var on = fsElement() === overlay;
      setToolIcon(fsBtn, on ? ICON.fullscreenExit : ICON.fullscreen, t(on ? 'player.exitFullscreen' : 'player.fullscreen'));
    }
    document.addEventListener('fullscreenchange', renderFs);
    document.addEventListener('webkitfullscreenchange', renderFs);

    function useSpread() {
      return spread && window.innerWidth > window.innerHeight;
    }
    // 見開きのとき、i を含む組（表紙だけ 1 ページにするかは coverAlone）
    function group(i) {
      if (!useSpread()) return [i];
      var start;
      if (coverAlone) {
        if (i === 0) return [0];
        start = i - ((i - 1) % 2);
      } else {
        start = i - (i % 2);
      }
      return start + 1 < count ? [start, start + 1] : [start];
    }
    function pageUrl(i, w) {
      if (isImages) {
        var mid = encodeURIComponent(images[i].media_id);
        if (w) return '/thumb/' + mid + '?size=s';
        return '/image/' + mid + (orig && i === page ? '?orig=1' : '');
      }
      return '/archive/' + id + '/page/' + i + (w ? '?w=' + w : '');
    }
    function render() {
      if (!count) return;
      // めくった向き（前のページから先へ = 1、戻る = -1。開いたときと描き直しだけのときは 0）
      var turned = lastPage >= 0 && page !== lastPage ? (page > lastPage ? 1 : -1) : 0;
      if (page !== lastPage) {
        orig = false;
        lastPage = page;
      }
      if (isImages) {
        // 情報（評価・タグ）と閉じるボタンの名前は、今の画像のもの
        current.item = images[page];
        closeName.textContent = images[page].filename;
        if (!info.hidden) renderInfo(images[page]);
      }
      if (origBtn) {
        // 長辺が配信の上限（maxEdge）を超えて縮小して送った画像にだけ出す（大きさが分からない画像にも出さない）
        var cur = images[page];
        var maxEdge = Number(state.config.maxEdge) || 0;
        origBtn.hidden = !(maxEdge && Math.max(Number(cur.width) || 0, Number(cur.height) || 0) > maxEdge);
        setToolIcon(origBtn, ICON.original, t(orig ? 'viewer.fitted' : 'viewer.original'));
        origBtn.classList.toggle('tool--on', orig);
      }
      var g = group(page);
      // めくるときの動き（T283。設定で止められる）: 紙の角をめくるように（下の pageCurl）。
      // めくる前のページの写しと、その大きさ（新しいページもだいたい同じ大きさとして使う）を取っておく
      var animate = turned && readerAnim() && !reduceMotion() && !skipCurl;
      var oldCopy = null;
      var oldRect = null;
      if (animate && pagesEl.children.length) {
        oldCopy = pagesEl.cloneNode(true);
        oldRect = pagesRect();
      }
      pagesEl.innerHTML = '';
      pagesEl.className = 'pages' + (g.length > 1 ? ' pages--spread' : '') + (rtl ? ' pages--rtl' : '');
      g.forEach(function (i) {
        var im = el('img', 'page');
        im.alt = '';
        im.src = pageUrl(i);
        pagesEl.appendChild(im);
      });
      if (oldCopy && oldRect) {
        // どちらも今のページをめくり上げて、下に（もう描いてある）移る先のページを見せる。
        // 先へは綴じていない側の角から、戻るときは綴じ側の角から（どちらも絵の端の角。T283。ユーザーから:
        // 以前の戻る動きは綴じ側の向こう＝画面の端から紙が出てきた）
        pageCurl(oldCopy, null, oldRect, turned > 0 ? rtl : !rtl, true);
      }
      var last = g[g.length - 1];
      label.textContent = t('reader.page', { page: (g.length > 1 ? (g[0] + 1) + '-' + (last + 1) : page + 1), total: count });
      pos.textContent = label.textContent;
      seek.max = String(count - 1);
      seek.value = String(page);
      clearSeekTarget();
      seek.style.direction = rtl ? 'rtl' : 'ltr';
      setToolIcon(dirBtn, rtl ? ICON.rtl : ICON.ltr, t(rtl ? 'reader.rtl' : 'reader.ltr'));
      setToolIcon(spreadBtn, spread ? ICON.spread : ICON.single, t(spread ? 'reader.spread' : 'reader.single'));
      shiftBtn.hidden = !useSpread();
      // 先読み（次の 3 ページ）
      for (var k = 1; k <= 3; k++) {
        if (last + k < count) new Image().src = pageUrl(last + k);
      }
      markStrip(false);
      saveProgress();
    }
    // ページの絵が実際に出ている範囲（ステージの中の座標）。見開きは 2 枚を合わせた範囲。読めていなければステージ全体
    function pagesRect() {
      var s = stage.getBoundingClientRect();
      var l = Infinity, tp = Infinity, r = -Infinity, b = -Infinity;
      Array.prototype.forEach.call(pagesEl.querySelectorAll('img'), function (im) {
        var q = im.getBoundingClientRect();
        if (q.width < 2 || q.height < 2) return;
        // 絵は object-fit: contain で要素の中に収まっているので、要素ではなく絵の出ている範囲を使う
        var x = q.left, y = q.top, w = q.width, h = q.height;
        if (im.naturalWidth && im.naturalHeight) {
          var sc = Math.min(q.width / im.naturalWidth, q.height / im.naturalHeight);
          w = im.naturalWidth * sc;
          h = im.naturalHeight * sc;
          var pos = getComputedStyle(im).objectPosition.split(' ');
          var fx = pos[0] === 'left' || pos[0] === '0%' || pos[0] === '0px' ? 0 : pos[0] === 'right' || pos[0] === '100%' ? 1 : 0.5;
          x = q.left + (q.width - w) * fx;
          y = q.top + (q.height - h) / 2;
        }
        l = Math.min(l, x); tp = Math.min(tp, y); r = Math.max(r, x + w); b = Math.max(b, y + h);
      });
      if (!(r > l && b > tp)) return { x: 0, y: 0, w: s.width, h: s.height };
      return { x: l - s.left, y: tp - s.top, w: r - l, h: b - tp };
    }

    // 紙の角をめくる動き（T283。ユーザーから: 紙のカタログのように）。
    // 綴じていない側の下の角を、綴じ側の向こうへ引いていく。折り目は「角」と「引いた先」を結ぶ線の垂直二等分線で、
    // 折り目より綴じ側はそのまま、角の側は折り返して裏（紙の色）を見せ、めくれた下には次のページが見える。
    // leaf: めくる紙の写し、under: めくった下に見せる写し（戻るときの今のページ。先へは下にある本物）、
    // forward: true で 0 → 1（めくり上げる）、false で 1 → 0（めくり戻す）
    var curlBox = null;
    var curlFrame = 0;
    function stopCurl() {
      if (curlFrame) cancelAnimationFrame(curlFrame);
      curlFrame = 0;
      if (curlBox) curlBox.remove();
      curlBox = null;
    }
    // めくる紙を組み立てる。layers は下から順に重ねる写し（めくった下に見せるもの）、leaf はめくる紙。
    // 返す draw(tt, lift) で形を決める（tt: 0 = めくる前、1 = めくり終わり。lift: 指で上下にずらした分）
    function makeCurl(layers, leaf, rect, hingeRight) {
      stopCurl();
      var box = el('div', 'curl');
      function layerClass(node) {
        return 'pages curl__layer' + (rtl ? ' pages--rtl' : '') + (node.children.length > 1 ? ' pages--spread' : '');
      }
      layers.forEach(function (node) {
        node.className = layerClass(node);
        box.appendChild(node);
      });
      leaf.className = layerClass(leaf);
      box.appendChild(leaf);
      var shade = el('div', 'curl__shade');
      var flap = el('div', 'curl__flap');
      box.appendChild(shade);
      box.appendChild(flap);
      stage.appendChild(box);
      curlBox = box;
      var W = rect.w;
      var H = rect.h;
      var bw = stage.clientWidth;
      var bh = stage.clientHeight;
      var c0 = hingeRight ? { x: 0, y: H } : { x: W, y: H };
      var c1 = hingeRight ? { x: 2 * W, y: H } : { x: -W, y: H };
      function poly(pts) {
        if (pts.length < 3) return 'polygon(0 0, 0 0, 0 0)';
        return 'polygon(' + pts.map(function (q) { return (q.x + rect.x) + 'px ' + (q.y + rect.y) + 'px'; }).join(', ') + ')';
      }
      // 多角形を直線で切って、片側（side > 0 なら n の向き）だけを残す
      function clipHalf(pts, m, n, side) {
        var out = [];
        function d(q) { return side * ((q.x - m.x) * n.x + (q.y - m.y) * n.y); }
        for (var i = 0; i < pts.length; i++) {
          var a = pts[i];
          var b = pts[(i + 1) % pts.length];
          var da = d(a);
          var db = d(b);
          if (da >= 0) out.push(a);
          if ((da >= 0) !== (db >= 0)) {
            var k = da / (da - db);
            out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
          }
        }
        return out;
      }
      // 折り目のところを暗く、離れるほど薄くする線形のグラデーション（向きは dir。ボックス全体の座標で計算する）
      function shadeGrad(m, dir, dark, spread) {
        var deg = Math.atan2(dir.x, -dir.y) * 180 / Math.PI;
        var len = Math.abs(bw * dir.x) + Math.abs(bh * dir.y);
        var at = ((m.x + rect.x - bw / 2) * dir.x + (m.y + rect.y - bh / 2) * dir.y) / len + 0.5;
        var end = at + spread / len;
        return 'linear-gradient(' + deg + 'deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) ' + (at * 100) + '%, rgba(0,0,0,' + dark + ') ' + (at * 100) + '%, rgba(0,0,0,0) ' + (end * 100) + '%, rgba(0,0,0,0) 100%)';
      }
      function draw(tt, lift) {
        var p = { x: c0.x + (c1.x - c0.x) * tt, y: c0.y - Math.sin(Math.PI * tt) * H * 0.16 + (lift || 0) * Math.sin(Math.PI * tt) };
        var dx = p.x - c0.x;
        var dy = p.y - c0.y;
        var len = Math.hypot(dx, dy);
        if (len < 0.5) {
          leaf.style.clipPath = 'none';
          flap.hidden = true;
          shade.hidden = true;
          return;
        }
        var n = { x: dx / len, y: dy / len };
        var m = { x: (c0.x + p.x) / 2, y: (c0.y + p.y) / 2 };
        var quad = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
        var front = clipHalf(quad, m, n, 1);
        var lifted = clipHalf(quad, m, n, -1);
        leaf.style.clipPath = poly(front);
        // めくれた紙の裏: 角の側を折り目で折り返した形
        var back = lifted.map(function (q) {
          var d = (q.x - m.x) * n.x + (q.y - m.y) * n.y;
          return { x: q.x - 2 * d * n.x, y: q.y - 2 * d * n.y };
        });
        // 折り返した紙は絵の範囲の中だけに出す（T283。ユーザーから: めくり終わりが画面の端まで出ていた）
        back = clipHalf(back, { x: 0, y: 0 }, { x: 1, y: 0 }, 1);
        back = clipHalf(back, { x: W, y: 0 }, { x: 1, y: 0 }, -1);
        back = clipHalf(back, { x: 0, y: 0 }, { x: 0, y: 1 }, 1);
        back = clipHalf(back, { x: 0, y: H }, { x: 0, y: 1 }, -1);
        flap.hidden = false;
        flap.style.clipPath = poly(back);
        flap.style.backgroundImage = shadeGrad(m, n, 0.22, Math.min(W, H) * 0.5);
        // めくれた下に落ちる影（折り目のそばだけ）
        shade.hidden = false;
        shade.style.clipPath = poly(lifted);
        shade.style.backgroundImage = shadeGrad(m, { x: -n.x, y: -n.y }, 0.35, Math.min(W, H) * 0.25);
      }
      // from → to へ動かして、終わったら done（指を離したあと・タップでめくったとき）
      function animate(from, to, lift, dur, done) {
        var start = performance.now();
        function frame(now) {
          var k = Math.min(1, (now - start) / dur);
          var e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          draw(from + (to - from) * e, lift * (1 - e));
          if (k < 1) curlFrame = requestAnimationFrame(frame);
          else {
            curlFrame = 0;
            if (done) done();
            stopCurl();
          }
        }
        curlFrame = requestAnimationFrame(frame);
      }
      return { draw: draw, animate: animate, width: W };
    }
    // タップ・キーでめくったとき: 最後までひとりでに動かす
    // leaf: めくる紙の写し、under: めくった下に見せる写し（戻るときの今のページ。先へは下にある本物）、
    // forward: true で 0 → 1（めくり上げる）、false で 1 → 0（めくり戻す）
    function pageCurl(leaf, under, rect, hingeRight, forward) {
      var c = makeCurl(under ? [under] : [], leaf, rect, hingeRight);
      c.draw(forward ? 0 : 1);
      c.animate(forward ? 0 : 1, forward ? 1 : 0, 0, 400); // 約 0.4 秒（T283。ユーザーから: 以前の 0.65 秒は遅かった）
    }

    // 指でめくる（T283。ユーザーから: 指の動きに合わせてめくり、ある程度めくって離すとめくれる）。
    // 横に動かし始めたらめくる紙を出し、指に合わせて動かす。離したときに 2 割を超えてめくっていた（か速く払った）ら
    // 最後までめくってそのページへ、そうでなければ元に戻す。めくる動きを切っているとき・拡大中は今までどおりの払う操作
    var drag = null;
    var dragUsed = false; // 指でめくった操作では、払う操作（attachGestures）を使わない
    var DRAG_THRESHOLD = 0.2;
    function neighbor(dirForward) {
      var g = group(page);
      if (dirForward) {
        var n = g[g.length - 1] + 1;
        return n < count ? n : -1;
      }
      var pv = g[0] - 1;
      return pv >= 0 ? group(pv)[0] : -1;
    }
    // そのページを描いた写し（めくる紙・めくった下に使う）
    function pagesFor(i) {
      var node = el('div', 'pages');
      group(i).forEach(function (k) {
        var im = el('img', 'page');
        im.alt = '';
        im.src = pageUrl(k);
        node.appendChild(im);
      });
      return node;
    }
    function dragStart(e) {
      dragUsed = false;
      drag = null;
      if (!count || e.touches.length !== 1) return;
      if (!readerAnim() || reduceMotion()) return;
      if (window.visualViewport && window.visualViewport.scale > 1.05) return;
      var tch = e.touches[0];
      drag = { x: tch.clientX, y: tch.clientY, t: Date.now(), on: false, forward: false, target: -1, curl: null, tt: 0, vx: 0, lastX: tch.clientX, lastT: Date.now() };
    }
    function dragMove(e) {
      if (!drag || e.touches.length !== 1) return;
      var tch = e.touches[0];
      var dx = tch.clientX - drag.x;
      var dy = tch.clientY - drag.y;
      if (!drag.on) {
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        // 右綴じは指を右へ動かすと先へ（払う操作と同じ向き）
        var forward = rtl ? dx > 0 : dx < 0;
        var target = neighbor(forward);
        if (target < 0) { drag = null; return; }
        var rect = pagesRect();
        var current = pagesEl.cloneNode(true);
        var other = pagesFor(target);
        drag.on = true;
        drag.forward = forward;
        drag.target = target;
        dragUsed = true;
        // 下に移る先のページ、上に今のページ（めくる紙）。先へは綴じていない側の角、戻るときは綴じ側の角からめくる
        drag.curl = makeCurl([other], current, rect, forward ? rtl : !rtl);
      }
      var now = Date.now();
      drag.vx = (tch.clientX - drag.lastX) / Math.max(1, now - drag.lastT);
      drag.lastX = tch.clientX;
      drag.lastT = now;
      var amount = Math.min(1, Math.max(0, Math.abs(dx) / (drag.curl.width * 1.2)));
      drag.tt = amount;
      drag.lift = dy * 0.5;
      drag.curl.draw(drag.tt, drag.lift);
    }
    function dragEnd() {
      var d = drag;
      drag = null;
      if (!d || !d.on) return;
      var amount = d.tt;
      // 払った速さ（px/ms）がめくる向きに十分なら、少しでもめくる
      var fling = (rtl ? d.vx : -d.vx) * (d.forward ? 1 : -1) > 0.6;
      var commit = amount >= DRAG_THRESHOLD || (fling && amount > 0.03);
      var to = commit ? 1 : 0;
      var dur = Math.max(120, Math.abs(to - d.tt) * 300); // 離したあとの残り（めくり切る・戻る）は速めに
      d.curl.animate(d.tt, to, d.lift, dur, function () {
        if (!commit) return;
        // めくり終わったら、動きを付けずにそのページを描く（もう同じ絵が見えている）
        skipCurl = true;
        page = d.target;
        render();
        skipCurl = false;
      });
    }
    var skipCurl = false;
    stage.addEventListener('touchstart', dragStart, { passive: true });
    stage.addEventListener('touchmove', dragMove, { passive: true });
    stage.addEventListener('touchend', dragEnd);
    stage.addEventListener('touchcancel', dragEnd);
    function saveProgress() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        if (isImages) {
          // そのフォルダで最後に見た画像を覚え、止まって見た画像は閲覧の記録に残す（履歴には足さない）
          var it = images[page];
          api('/api/item/' + encodeURIComponent(it.media_id) + '/folder-progress', { method: 'POST', body: {} }).catch(function () {});
          if (it.media_id !== viewedFirst) markViewed(it, false);
          viewedFirst = null;
          return;
        }
        api('/api/progress/' + id, { method: 'PUT', body: { page: page, total: count } }).catch(function () {});
      }, 800);
    }
    function next() {
      var g = group(page);
      var n = g[g.length - 1] + 1;
      if (n < count) { page = n; render(); }
    }
    function prev() {
      if (page <= 0) return;
      var g = group(page);
      var p = g[0] - 1;
      if (p < 0) return;
      page = group(p)[0];
      render();
    }
    function goto(i) {
      page = Math.max(0, Math.min(count - 1, i));
      page = group(page)[0];
      render();
    }
    function buildStrip() {
      if (stripBtns.length) return;
      for (var i = 0; i < count; i++) {
        (function (i) {
          var b = el('button', 'ps');
          b.type = 'button';
          b.setAttribute('aria-label', t('reader.page', { page: i + 1, total: count }));
          // 画像は枠の中、番号は枠の下（T283。ユーザーから）
          var frame = el('span', 'ps__frame');
          var im = el('img');
          im.loading = 'lazy';
          im.alt = '';
          im.src = pageUrl(i, 256);
          frame.appendChild(im);
          b.appendChild(frame);
          b.appendChild(el('span', 'ps__n', String(i + 1)));
          b.addEventListener('click', function () { goto(i); });
          strip.appendChild(b);
          stripBtns.push(b);
        })(i);
      }
    }
    // 今のページ（見開きなら 2 枚）に印を付け、帯を開いているときは真ん中に寄せる
    function markStrip(instant) {
      if (!stripBtns.length) return;
      var g = group(page);
      stripBtns.forEach(function (b, i) { b.classList.toggle('ps--on', g.indexOf(i) >= 0); });
      if (strip.hidden) return;
      var b = stripBtns[page];
      if (!b) return;
      quietStripScroll(instant ? 200 : 700);
      b.scrollIntoView({ inline: "center", block: "nearest", behavior: instant ? "auto" : "smooth" });
    }
    // 一覧を指で動かしたら、真ん中に来たページにバー（と枚数）を合わせる（T283。ユーザーから: バーで一覧が動くなら、
    // 一覧でもバーが動くように）。表示はそのまま（押したときに移る）。
    // こちらから一覧を動かしたとき（今のページに寄せる・バーに合わせる）は合わせ直さない
    var stripQuietUntil = 0;
    var stripScrollFrame = 0;
    function quietStripScroll(ms) { stripQuietUntil = Date.now() + ms; }
    strip.addEventListener('scroll', function () {
      if (Date.now() < stripQuietUntil || stripScrollFrame) return;
      stripScrollFrame = requestAnimationFrame(function () {
        stripScrollFrame = 0;
        if (Date.now() < stripQuietUntil || !stripBtns.length) return;
        var r = strip.getBoundingClientRect();
        var mid = r.left + r.width / 2;
        var best = -1;
        var bestDist = Infinity;
        stripBtns.forEach(function (b, k) {
          var br = b.getBoundingClientRect();
          var dist = Math.abs(br.left + br.width / 2 - mid);
          if (dist < bestDist) { bestDist = dist; best = k; }
        });
        if (best < 0) return;
        seekTarget = best;
        seek.value = String(best);
        label.textContent = t('reader.page', { page: best + 1, total: count });
      });
    }, { passive: true });
    function openStrip() {
      buildStrip();
      strip.style.direction = rtl ? 'rtl' : 'ltr';
      strip.hidden = false;
      markStrip(true);
    }
    function closeStrip() {
      strip.hidden = true;
    }
    // 操作部（閉じるボタン・上下の帯）とページの一覧は一緒に出し入れする（T283。以前は一覧を上のボタンで出していた）
    function setChrome(on) {
      overlay.classList.toggle('overlay--chrome-off', !on);
      if (on) openStrip();
      else {
        closeStrip();
        // バーで選びかけていた先は捨てて、今のページに戻す（ページ数の表示も描き直す）
        if (seekTarget >= 0 && count) render();
      }
    }
    // 下のバーを動かしている先（T283）: 表示は変えず、一覧をそこへ送って印を付ける。表示に移るのは一覧を押したとき。
    // 以前は動かすたびにページを描き直していて、iPhone では少し動かしたところでバーを掴めなくなっていた
    var seekTarget = -1;
    function showSeekTarget(i) {
      seekTarget = i;
      label.textContent = t('reader.page', { page: i + 1, total: count });
      if (strip.hidden) openStrip();
      stripBtns.forEach(function (b, k) { b.classList.toggle('ps--target', k === i); });
      var b = stripBtns[i];
      if (b) {
        quietStripScroll(200);
        b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
      }
    }
    function clearSeekTarget() {
      if (seekTarget < 0) return;
      seekTarget = -1;
      stripBtns.forEach(function (b) { b.classList.remove('ps--target'); });
    }
    // 隅を押して何ページか送る（T283。設定のページ数。向きは読む向きに合わせる）
    function jump(n) {
      if (!count) return;
      goto(page + n);
    }
    // マウスのホイールの上下で帯を横に送る（下へ回すと先のページへ）
    strip.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      var unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      strip.scrollLeft += (rtl ? -1 : 1) * e.deltaY * unit;
    }, { passive: false });
    seek.addEventListener('input', function () { showSeekTarget(Number(seek.value)); });
    var detach = attachGestures(stage, {
      onSwipe: function (dir) {
        if (dragUsed) { dragUsed = false; return; } // 指でめくった（めくる・戻すは dragEnd が決めた）
        // 右綴じ: 指を右へ（左から右へ）払うと次のページ
        if (dir === 'right') { if (rtl) next(); else prev(); }
        else { if (rtl) prev(); else next(); }
      },
      onTap: function (x, y) {
        // 操作部（真ん中の閉じるボタン・上下の帯・ページの一覧）を出しているときは、どこを押しても隠すだけにする
        // （以前は真ん中をもう一度押さないと消えず、端を押すとページがめくれた。T249）
        if (!overlay.classList.contains('overlay--chrome-off')) {
          setChrome(false);
          return;
        }
        var w = stage.clientWidth;
        // 左下・右下の隅は何ページか送る（T283。右綴じなら左が先）
        var corner = y > stage.clientHeight * 0.8;
        var n = readerJumpPages();
        // めくる範囲は左右の端（設定。既定 20%。T283）
        var zone = readerTapZone();
        if (x < w * zone) {
          if (corner) jump(rtl ? n : -n);
          else if (rtl) next(); else prev();
        } else if (x > w * (1 - zone)) {
          if (corner) jump(rtl ? -n : n);
          else if (rtl) prev(); else next();
        } else setChrome(true);
      },
    });
    function onKey(e) {
      if (e.key === 'ArrowLeft') { if (rtl) next(); else prev(); }
      else if (e.key === 'ArrowRight') { if (rtl) prev(); else next(); }
      else if (e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); next(); }
      else if (e.key === 'PageUp') prev();
      else if (e.key === 'f' && fsBtn) toggleFs();
      else if (e.key === 'Escape') {
        if (!overlay.classList.contains('overlay--chrome-off')) setChrome(false);
        else if (!fsElement()) closeOverlay(); // 全画面の間の Esc はブラウザが全画面を終わるだけにする
      }
    }
    document.addEventListener('keydown', onKey);
    function onResize() { if (count) goto(page); }
    window.addEventListener('resize', onResize);
    current.cleanup = function () {
      alive = false;
      stopCurl();
      stage.removeEventListener('touchstart', dragStart);
      stage.removeEventListener('touchmove', dragMove);
      stage.removeEventListener('touchend', dragEnd);
      stage.removeEventListener('touchcancel', dragEnd);
      detach();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      clearTimeout(saveTimer);
      bottom.remove();
      pos.remove();
      strip.remove();
      closeBig.remove();
      document.removeEventListener('fullscreenchange', renderFs);
      document.removeEventListener('webkitfullscreenchange', renderFs);
      if (fsElement() === overlay) exitFs();
    };

    (isImages ? Promise.resolve({ count: images.length }) : api('/api/archive/' + id + '/pages')).then(function (r) {
      if (!alive) return;
      count = r.count || 0;
      if (!count) {
        pagesEl.appendChild(el('p', 'msg', t('reader.empty')));
        return;
      }
      page = Math.max(0, Math.min(count - 1, startPage || 0));
      if (isImages) {
        viewedFirst = images[page].media_id;
        markViewed(images[page]); // 開いた 1 枚だけを履歴に足す
      } else {
        markViewed(item);
      }
      if (resumed && page > 0) toast(t('reader.resume', { page: page + 1, total: count }));
      goto(page);
    }).catch(function () {
      if (alive) pagesEl.appendChild(el('p', 'msg', t('list.error')));
    });
  }

  // スワイプとタップ（ピンチで拡大しているときは邪魔しない）
  function attachGestures(target, h) {
    var sx = 0, sy = 0, st = 0, multi = false;
    function down(e) {
      if (e.touches && e.touches.length > 1) { multi = true; return; }
      var p = e.touches ? e.touches[0] : e;
      sx = p.clientX; sy = p.clientY; st = Date.now(); multi = false;
    }
    function up(e) {
      if (multi) { if (!e.touches || e.touches.length === 0) multi = false; return; }
      if (window.visualViewport && window.visualViewport.scale > 1.05) return;
      var p = e.changedTouches ? e.changedTouches[0] : e;
      var dx = p.clientX - sx, dy = p.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        h.onSwipe(dx > 0 ? 'right' : 'left');
      } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && Date.now() - st < 400) {
        var r = target.getBoundingClientRect();
        h.onTap(p.clientX - r.left, p.clientY - r.top);
      }
    }
    var touch = 'ontouchstart' in window;
    target.addEventListener(touch ? 'touchstart' : 'mousedown', down, { passive: true });
    target.addEventListener(touch ? 'touchend' : 'mouseup', up);
    return function () {
      target.removeEventListener(touch ? 'touchstart' : 'mousedown', down);
      target.removeEventListener(touch ? 'touchend' : 'mouseup', up);
    };
  }

  // ─── 情報（評価・タグ） ─────────────────────────────────
  function renderInfo(item) {
    info.hidden = false;
    info.innerHTML = '';
    info.appendChild(el('h2', 'info__title', item.filename));
    api('/api/item/' + encodeURIComponent(item.media_id)).then(function (r) {
      if (!current || current.item.media_id !== item.media_id) return;
      var it = r.item || item;
      var canWrite = !!r.allowWrite;
      var dl = el('dl', 'info__meta');
      function row(k, v) {
        if (!v) return;
        dl.appendChild(el('dt', null, k));
        dl.appendChild(el('dd', null, v));
      }
      if (it.width && it.height) row(t('info.resolution'), it.width + ' × ' + it.height);
      if (it.duration_ms) row(t('info.duration'), fmtDuration(it.duration_ms));
      if (it.file_size != null) row(t('info.size'), fmtSize(it.file_size));
      row(t('info.added'), fmtDateTime(it.imported_at));
      info.appendChild(dl);

      // 評価
      info.appendChild(el('h3', 'info__h', t('info.rating')));
      var stars = el('div', 'stars');
      var rating = it.rating || 0;
      for (var i = 1; i <= 5; i++) {
        (function (n) {
          var s = el('button', 'star' + (n <= rating ? ' star--on' : ''), '★');
          s.type = 'button';
          s.disabled = !canWrite;
          s.addEventListener('click', function () {
            var value = n === rating ? null : n;
            api('/api/item/' + encodeURIComponent(item.media_id) + '/rating', { method: 'POST', body: { rating: value } })
              .then(function () {
                item.rating = value;
                renderInfo(item);
              })
              .catch(function () { toast(t('error.write')); });
          });
          stars.appendChild(s);
        })(i);
      }
      info.appendChild(stars);

      // タグ
      info.appendChild(el('h3', 'info__h', t('info.tags')));
      var tagBox = el('div', 'tags');
      (r.tags || []).forEach(function (tag) {
        var chip = el('span', 'tag', tag.path || tag.name);
        if (canWrite) {
          var x = el('button', 'tag__x', '×');
          x.type = 'button';
          x.title = t('info.removeTag');
          x.addEventListener('click', function () {
            api('/api/item/' + encodeURIComponent(item.media_id) + '/tags', { method: 'POST', body: { remove: tag.name } })
              .then(function () { renderInfo(item); })
              .catch(function () { toast(t('error.write')); });
          });
          chip.appendChild(x);
        }
        tagBox.appendChild(chip);
      });
      info.appendChild(tagBox);
      if (canWrite) {
        var form = el('form', 'tag-add');
        var input = el('input', 'input');
        input.placeholder = t('info.addTag');
        input.setAttribute('list', 'tag-suggest');
        var dataList = el('datalist');
        dataList.id = 'tag-suggest';
        var sugTimer = null;
        input.addEventListener('input', function () {
          clearTimeout(sugTimer);
          var q = input.value.trim();
          sugTimer = setTimeout(function () {
            api('/api/tags?q=' + encodeURIComponent(q)).then(function (list) {
              dataList.innerHTML = '';
              (list || []).forEach(function (s) {
                var o = el('option');
                o.value = s.name;
                dataList.appendChild(o);
              });
            }).catch(function () {});
          }, 200);
        });
        form.appendChild(input);
        form.appendChild(dataList);
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var name = input.value.trim();
          if (!name) return;
          api('/api/item/' + encodeURIComponent(item.media_id) + '/tags', { method: 'POST', body: { add: name } })
            .then(function () { renderInfo(item); })
            .catch(function () { toast(t('error.write')); });
        });
        info.appendChild(form);
      } else {
        info.appendChild(el('p', 'info__note', t('info.readOnly')));
      }
    }).catch(function () {
      info.appendChild(el('p', 'info__note', t('list.error')));
    });
  }

  // ─── 始める ─────────────────────────────────────────────
  WC.applyI18n();
  applyThumbSize();
  // 開いたときの画面（設定。T283）。既定はファイル（ソースの一覧）
  (function () {
    var start = startScreen();
    if (start === 'video' || start === 'manga') {
      state.mode = start;
      return;
    }
    if (start !== 'last') return;
    try {
      var last = JSON.parse(store('lastPlace') || 'null');
      if (last && ['files', 'video', 'manga'].indexOf(last.mode) >= 0) state.mode = last.mode;
      if (last && last.files && last.files.lib) {
        state.files = { lib: last.files.lib, libName: last.files.libName || '', path: last.files.path || '', crumbs: last.files.crumbs || [] };
      }
    } catch (e) { /* 覚えたものが読めなければ、ふだんどおりソースの一覧から */ }
  })();
  loadBookmarks();
  loadHistory();
  api('/api/config').then(function (c) { state.config = c; }).catch(function () {}).finally(function () {
    renderBar();
    reload();
  });
})();
