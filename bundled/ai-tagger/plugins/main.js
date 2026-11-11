// ai-tagger: 画像に Danbooru 形式のタグを AI で提案・付与する Extension（T127）。
//
// 役割分担:
//   - 推定エンジンはプロバイダー Extension（tagger:<id>.info / .tag。api-reference §2.9）に委ねる。
//     app.ext.list('tagger:') で列挙し、設定「使用するタガー」で選ぶ（未選択なら最初のもの）
//   - ここが持つのは「整形」と「付与フロー」: しきい値（固定 / MCut）・カテゴリ別 ON/OFF・除外リスト・
//     置換表・アンダースコア → 空白・親タグへの振り分け・既存タグの除外・レーティングのメタデータ保存
//   - UI は右クリック「AI でタグを提案...」（単体 / 複数選択）→ app.ui.showModal の候補ダイアログ。
//     しきい値はダイアログ内のスライダーでその場で変えられる（再推論はしない。プロバイダーには
//     CANDIDATE_FLOOR のしきい値で広めに取っておき、絞り込みはこちらで行う）
//   - チェック状態・スライダー値は modal-action の `inputs`（T127 でコアに追加）で受け取る
//
// 1 回の流れ:
//   suggest(ids) → 各 id について getFilePath → tagger.tag → shape → listForMedia で既存タグを印
//   → render（auto_apply なら即 apply）→ rethreshold / rerun / select-all / apply / cancel

var PREFIX = 'tagger:';
var CANDIDATE_FLOOR = 0.1;                    // プロバイダーに渡すしきい値（候補を広めに取る）
var CATEGORIES = ['general', 'character', 'copyright', 'artist', 'meta'];
var MCUT_CHARACTER_FLOOR = 0.15;              // MCut 時のキャラしきい値の下限（WD の UI と同じ）

var state = {
  taggers: [],      // [{ id, label, ready, models, defaultThresholds, error? }]
  session: null,    // 候補ダイアログの状態（下記 newSession）
};

// ── ユーティリティ ───────────────────────────────────────────────────────

function t(key, params) {
  var s = app.i18n.t(key);
  if (params) {
    Object.keys(params).forEach(function (k) {
      s = s.replace('{' + k + '}', String(params[k]));
    });
  }
  return s;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function setting(key, fallback) {
  var v = app.settings.get(key);
  return v == null || v === '' ? fallback : v;
}

function num(v, fallback) {
  var n = typeof v === 'number' ? v : parseFloat(String(v));
  return isNaN(n) ? fallback : n;
}

function bool(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  return String(v) === 'true' || String(v) === '1';
}

function lines(text) {
  return String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(function (l) {
    return l && l.charAt(0) !== '#';
  });
}

function globToRegExp(pat) {
  var re = pat.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + re + '$');
}

function clamp01(v) {
  return Math.max(CANDIDATE_FLOOR, Math.min(1, v));
}

function pct(v) {
  return Math.round(v * 100) + '%';
}

function thumbUrl(mediaId) {
  return 'http://thumb.localhost/media/' + encodeURIComponent(mediaId);
}

function notify(type, title, body) {
  app.notify.post({ type: type, title: title, body: body || '' });
}

// ── 設定 ─────────────────────────────────────────────────────────────────

function loadConfig() {
  var replace = {};
  lines(setting('replace_map', '')).forEach(function (l) {
    var i = l.indexOf('=');
    if (i <= 0) return;
    replace[normalizeKey(l.slice(0, i))] = l.slice(i + 1).trim();
  });
  var include = {};
  CATEGORIES.forEach(function (c) {
    include[c] = bool(setting('include_' + c, null), c !== 'artist' && c !== 'meta');
  });
  var parents = {};
  CATEGORIES.forEach(function (c) {
    parents[c] = String(setting('parent_' + c, '')).trim().replace(/^\/+|\/+$/g, '');
  });
  return {
    taggerId: String(setting('tagger', '')),
    thresholds: {
      general: clamp01(num(setting('threshold_general', 0.35), 0.35)),
      character: clamp01(num(setting('threshold_character', 0.85), 0.85)),
    },
    mcut: bool(setting('use_mcut', false), false),
    maxTags: Math.max(0, Math.floor(num(setting('max_tags', 40), 40))),
    include: include,
    ratingToMetadata: bool(setting('rating_to_metadata', true), true),
    // レーティングの扱い（T153）。表示名は対応表（タガーの値=表示名）で決め、右パネル・airating:・タグ名に同じ語を使う
    ratingAsTag: bool(setting('rating_as_tag', false), false),
    ratingParent: String(setting('rating_parent', 'レーティング')).trim().replace(/^\/+|\/+$/g, ''),
    ratingNames: ratingNameMap(setting('rating_names', null)),
    underscore: bool(setting('underscore_to_space', true), true),
    excludes: lines(setting('exclude_list', '')).map(globToRegExp),
    replace: replace,
    parents: parents,
    skipExisting: bool(setting('skip_existing', false), false),
    autoApply: bool(setting('auto_apply', false), false),
    saveCaption: bool(setting('save_caption', true), true),
    batchLimit: Math.max(1, Math.floor(num(setting('batch_limit', 20), 20))),
    timeoutMs: Math.max(1000, Math.floor(num(setting('timeout_ms', 120000), 120000))),
  };
}

// レーティングの対応表（1 行 1 件 `general=SFW`）。書かれていない値はタガーの値のまま使う
var RATING_NAMES_DEFAULT = 'general=SFW\nsensitive=SFW\nquestionable=SFW\nexplicit=NSFW';
function ratingNameMap(text) {
  var map = {};
  lines(text == null || String(text).trim() === '' ? RATING_NAMES_DEFAULT : text).forEach(function (l) {
    var i = l.indexOf('=');
    if (i <= 0) return;
    var k = l.slice(0, i).trim().toLowerCase();
    var v = l.slice(i + 1).trim().replace(/\//g, '／');
    if (k && v) map[k] = v;
  });
  return map;
}

// 除外・置換の照合キー: 小文字・アンダースコアと空白を同一視
function normalizeKey(name) {
  return String(name).trim().toLowerCase().replace(/[_\s]+/g, ' ');
}

// ── タガー ───────────────────────────────────────────────────────────────

function refreshTaggers() {
  var ids = {};
  var order = [];
  app.ext.list(PREFIX).forEach(function (e) {
    var id = String(e.api).slice(PREFIX.length).split('.')[0];
    if (id && !ids[id]) {
      ids[id] = true;
      order.push(id);
    }
  });
  state.taggers = order.map(function (id) {
    try {
      var info = app.ext.call(PREFIX + id + '.info', {}, { timeoutMs: 5000 }) || {};
      return {
        id: id,
        label: String(info.label || id),
        ready: info.ready !== false,
        models: Array.isArray(info.models) ? info.models : [],
        defaultThresholds: info.defaultThresholds || null,
      };
    } catch (e) {
      return { id: id, label: id, ready: false, models: [], defaultThresholds: null, error: e.message };
    }
  });
  return state.taggers;
}

function pickTagger(cfg) {
  refreshTaggers();
  var found = null;
  state.taggers.forEach(function (tg) {
    if (tg.id === cfg.taggerId) found = tg;
  });
  return found || state.taggers[0] || null;
}

// 設定画面の「使用するタガー」の選択肢（manifest settings.tagger.optionsFrom）
app.ext.provide('ai-tagger.taggers', function () {
  return {
    taggers: refreshTaggers().map(function (tg) {
      return { id: tg.id, label: tg.ready ? tg.label : tg.label + ' (!)' };
    }),
  };
});

// ── 整形 ─────────────────────────────────────────────────────────────────

function shapeTag(raw, cfg) {
  var cat = CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : 'general';
  var name = String(raw.name || '').trim();
  if (!name || !cfg.include[cat]) return null;
  var key = normalizeKey(name);
  for (var i = 0; i < cfg.excludes.length; i++) {
    if (cfg.excludes[i].test(key) || cfg.excludes[i].test(name.toLowerCase())) return null;
  }
  if (Object.prototype.hasOwnProperty.call(cfg.replace, key)) {
    var to = cfg.replace[key];
    if (to === '') return null;
    name = to;
  } else if (cfg.underscore) {
    name = name.replace(/_/g, ' ');
  }
  // `/` はコアのタグ階層の区切りなので、タグ名に含まれるもの（fate/stay_night 等）は全角にする
  name = name.replace(/\//g, '／');
  if (cfg.parents[cat]) name = cfg.parents[cat] + '/' + name;
  return { name: name, raw: String(raw.name), confidence: Math.max(0, Math.min(1, num(raw.confidence, 0))), category: cat };
}

function shapeResult(rawTags, cfg) {
  var out = [];
  var seen = {};
  var rating = null;
  (rawTags || []).forEach(function (r) {
    if (!r) return;
    if (r.category === 'rating') {
      var c = num(r.confidence, 0);
      if (!rating || c > rating.confidence) {
        var rawName = String(r.name);
        // name は表示名（右パネル・airating:・タグ名に使う）、raw はタガーの値
        rating = { name: cfg.ratingNames[rawName.toLowerCase()] || rawName, raw: rawName, confidence: c };
      }
      return;
    }
    var s = shapeTag(r, cfg);
    if (!s) return;
    var k = s.name.toLowerCase();
    if (seen[k]) {
      if (s.confidence > seen[k].confidence) seen[k].confidence = s.confidence;
      return;
    }
    seen[k] = s;
    out.push(s);
  });
  out.sort(function (a, b) { return b.confidence - a.confidence; });
  out.forEach(function (tg, i) {
    tg.idx = i;
    tg.key = tg.name.toLowerCase();
  });
  return { tags: out, rating: rating };
}

// MCut: 信頼度を降順に並べ、隣接する差が最大の位置の中間をしきい値にする
function mcutThreshold(confs) {
  if (confs.length < 2) return confs.length === 1 ? confs[0] : 0;
  var best = -1;
  var bi = 0;
  for (var i = 0; i < confs.length - 1; i++) {
    var d = confs[i] - confs[i + 1];
    if (d > best) {
      best = d;
      bi = i;
    }
  }
  return (confs[bi] + confs[bi + 1]) / 2;
}

function thresholdsFor(result, sess) {
  if (!sess.mcut) return sess.thresholds;
  var gen = [];
  var chr = [];
  result.tags.forEach(function (tg) {
    (tg.category === 'character' ? chr : gen).push(tg.confidence);
  });
  return {
    general: gen.length ? mcutThreshold(gen) : sess.thresholds.general,
    character: Math.max(MCUT_CHARACTER_FLOOR, chr.length ? mcutThreshold(chr) : sess.thresholds.character),
  };
}

// しきい値・上限本数を通った候補（result.tags の順 = 信頼度降順）
function visibleTags(result, sess) {
  var th = thresholdsFor(result, sess);
  var out = [];
  result.tags.forEach(function (tg) {
    var limit = tg.category === 'character' ? th.character : th.general;
    if (tg.confidence < limit) return;
    if (sess.cfg.skipExisting && result.existing[tg.key]) return;
    out.push(tg);
  });
  if (sess.cfg.maxTags > 0 && out.length > sess.cfg.maxTags) out = out.slice(0, sess.cfg.maxTags);
  return out;
}

// 複数件のとき: 全件の候補に共通して出るタグ（信頼度は最小値）
function computeCommon(sess) {
  if (sess.results.length < 2) return [];
  var counts = {};
  var info = {};
  var okResults = 0;
  sess.results.forEach(function (r) {
    if (r.error) return;
    okResults++;
    visibleTags(r, sess).forEach(function (tg) {
      counts[tg.key] = (counts[tg.key] || 0) + 1;
      if (!info[tg.key]) info[tg.key] = { key: tg.key, name: tg.name, category: tg.category, confidence: tg.confidence, existingAll: true };
      else info[tg.key].confidence = Math.min(info[tg.key].confidence, tg.confidence);
      if (!r.existing[tg.key]) info[tg.key].existingAll = false;
    });
  });
  var out = [];
  Object.keys(counts).forEach(function (k) {
    if (okResults > 1 && counts[k] === okResults) out.push(info[k]);
  });
  out.sort(function (a, b) { return b.confidence - a.confidence; });
  return out;
}

// ── セッション（候補ダイアログの状態）────────────────────────────────────

function newSession(ids, cfg, tagger) {
  return {
    ids: ids,
    cfg: cfg,
    tagger: tagger,
    model: '',
    thresholds: { general: cfg.thresholds.general, character: cfg.thresholds.character },
    mcut: cfg.mcut,
    results: [],      // [{ mediaId, filename, tags, rating, caption, model, error, existing: { key: true } }]
    checked: {},      // 'm<idx>:<tagIdx>' / 'c:<key>' → boolean（ユーザーが明示的に変えたもの）
  };
}

function runInference(sess) {
  sess.results = sess.ids.map(function (id) {
    var r = { mediaId: id, filename: id, tags: [], rating: null, caption: '', model: '', error: null, existing: {} };
    try {
      var m = app.media.get(id);
      if (m && m.filename) r.filename = String(m.filename);
      var fp = app.media.getFilePath(id);
      var params = {
        mediaId: id,
        imagePath: fp && fp.path ? fp.path : '',
        thresholds: { general: CANDIDATE_FLOOR, character: CANDIDATE_FLOOR },
      };
      if (sess.model) params.model = sess.model;
      var res = app.ext.call(PREFIX + sess.tagger.id + '.tag', params, { timeoutMs: sess.cfg.timeoutMs }) || {};
      var shaped = shapeResult(res.tags, sess.cfg);
      r.tags = shaped.tags;
      r.rating = shaped.rating;
      r.caption = res.caption ? String(res.caption) : '';
      r.model = res.model ? String(res.model) : '';
      (app.tags.listForMedia(id) || []).forEach(function (x) {
        r.existing[String(x.path || x.name).toLowerCase()] = true;
      });
    } catch (e) {
      r.error = e && e.message ? e.message : String(e);
    }
    return r;
  });
}

function isChecked(sess, key, fallback) {
  return Object.prototype.hasOwnProperty.call(sess.checked, key) ? sess.checked[key] : fallback;
}

// modal-action の inputs からチェック状態・しきい値を取り込む
function syncFromInputs(sess, inputs) {
  inputs = inputs || {};
  Object.keys(inputs).forEach(function (k) {
    if (k.indexOf('t:') === 0) sess.checked[k.slice(2)] = inputs[k] === true;
  });
  if (inputs.th_general !== undefined) sess.thresholds.general = clamp01(num(inputs.th_general, sess.thresholds.general));
  if (inputs.th_character !== undefined) sess.thresholds.character = clamp01(num(inputs.th_character, sess.thresholds.character));
  if (inputs.mcut !== undefined) sess.mcut = inputs.mcut === true;
}

// 付与するタグを決める: mediaId → { key: name }
function collectSelections(sess) {
  var common = computeCommon(sess);
  var commonKeys = {};
  common.forEach(function (c) { commonKeys[c.key] = c; });
  return sess.results.map(function (r, mi) {
    var names = {};
    if (r.error) return names;
    common.forEach(function (c) {
      if (r.existing[c.key]) return;
      if (isChecked(sess, 'c:' + encodeURIComponent(c.key), !c.existingAll)) names[c.key] = c.name;
    });
    visibleTags(r, sess).forEach(function (tg) {
      if (r.existing[tg.key] || commonKeys[tg.key]) return;
      if (isChecked(sess, 'm' + mi + ':' + tg.idx, true)) names[tg.key] = tg.name;
    });
    return names;
  });
}

function countSelections(selections) {
  var n = 0;
  selections.forEach(function (names) { n += Object.keys(names).length; });
  return n;
}

function applyToMedia(r, names, cfg) {
  var n = 0;
  var failed = null;
  Object.keys(names).forEach(function (k) {
    try {
      app.tags.add(r.mediaId, names[k]);
      n++;
    } catch (e) {
      failed = e && e.message ? e.message : String(e);
      console.error('[ai-tagger] tags.add failed: ' + names[k] + ': ' + failed);
    }
  });
  if (r.rating) {
    if (cfg.ratingToMetadata) {
      try { app.metadata.set(r.mediaId, 'rating', r.rating.name); } catch (e) { console.error('[ai-tagger] metadata.set failed: ' + e.message); }
    } else {
      // 保存しない設定なら、以前の推定で残っている値を消す（設定を切り替えただけでは消さない。再推定したものだけ）
      try { app.metadata.remove(r.mediaId, 'rating'); } catch (e) { console.error('[ai-tagger] metadata.remove failed: ' + e.message); }
    }
    if (cfg.ratingAsTag) {
      var ratingTag = (cfg.ratingParent ? cfg.ratingParent + '/' : '') + r.rating.name;
      try {
        app.tags.add(r.mediaId, ratingTag);
        n++;
      } catch (e) {
        failed = e && e.message ? e.message : String(e);
        console.error('[ai-tagger] tags.add failed: ' + ratingTag + ': ' + failed);
      }
    }
  }
  if (cfg.saveCaption && r.caption) {
    try { app.extSearchText.add(r.mediaId, r.caption); } catch (e) { console.error('[ai-tagger] extSearchText.add failed: ' + e.message); }
  }
  return { added: n, failed: failed };
}

function applySession(sess) {
  var selections = collectSelections(sess);
  var media = 0;
  var tags = 0;
  var failures = 0;
  var lastError = '';
  sess.results.forEach(function (r, i) {
    if (r.error) return;
    var res = applyToMedia(r, selections[i], sess.cfg);
    tags += res.added;
    if (res.added > 0 || (sess.cfg.ratingToMetadata && r.rating)) media++;
    if (res.failed) {
      failures++;
      lastError = res.failed;
    }
  });
  console.log('[ai-tagger] applied: ' + JSON.stringify({ media: media, tags: tags, failures: failures, ids: sess.ids }));
  if (failures > 0) {
    notify('error', t('aiTagger.notify.failedTitle'), t('aiTagger.notify.failedBody', { count: failures, message: lastError }));
  } else if (tags === 0) {
    notify('info', t('aiTagger.notify.nothingTitle'), t('aiTagger.notify.nothingBody'));
  } else {
    notify('success', t('aiTagger.notify.appliedTitle'), t('aiTagger.notify.appliedBody', { media: media, tags: tags }));
  }
}

// ── 描画 ─────────────────────────────────────────────────────────────────

var CSS = [
  '.ext-modal__body .ait{display:flex;flex-direction:column;gap:10px;min-width:460px;max-width:600px;font-size:12px}',
  '.ext-modal__body .ait-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-head select{font-size:12px;padding:2px 6px;background:var(--skin-bg-elevated,#242428);color:var(--skin-text-primary,#e0e0e4);border:1px solid var(--skin-border,#2e2e36);border-radius:4px}',
  '.ext-modal__body .ait-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--skin-border,#2e2e36);border-radius:6px;background:var(--skin-bg-surface,#1a1a1e)}',
  '.ext-modal__body .ait-controls label{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}',
  '.ext-modal__body .ait-controls input[type=range]{width:110px}',
  '.ext-modal__body .ait-controls .ait-val{min-width:34px;text-align:right;font-variant-numeric:tabular-nums;color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-controls .ait-spacer{flex:1}',
  '.ext-modal__body .ait-media{border:1px solid var(--skin-border,#2e2e36);border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}',
  '.ext-modal__body .ait-media-head{display:flex;align-items:center;gap:8px;min-height:36px}',
  '.ext-modal__body .ait-media-head img{width:36px;height:36px;object-fit:cover;border-radius:4px;background:var(--skin-bg-elevated,#242428)}',
  '.ext-modal__body .ait-fn{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.ext-modal__body .ait-badge{font-size:11px;padding:1px 6px;border-radius:10px;border:1px solid var(--skin-border,#2e2e36);color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-common{border-color:color-mix(in srgb,var(--skin-accent,#534ab7) 50%,var(--skin-border,#2e2e36))}',
  '.ext-modal__body .ait-section-title{font-weight:600;color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-hint{color:var(--skin-text-secondary,#8a8a96);font-size:11px}',
  '.ext-modal__body .ait-group{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}',
  '.ext-modal__body .ait-group-label{font-size:11px;color:var(--skin-text-secondary,#8a8a96);min-width:62px;padding-top:4px}',
  '.ext-modal__body .ait-tags{display:flex;flex-wrap:wrap;gap:4px;flex:1}',
  '.ext-modal__body .ait-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 8px 2px 4px;border-radius:12px;border:1px solid var(--skin-border,#2e2e36);background:var(--skin-bg-elevated,#242428);cursor:pointer;user-select:none}',
  '.ext-modal__body .ait-tag input{margin:0}',
  '.ext-modal__body .ait-tag .ait-conf{color:var(--skin-text-secondary,#8a8a96);font-size:10px;font-variant-numeric:tabular-nums}',
  '.ext-modal__body .ait-tag.ait-existing{opacity:.5;cursor:default}',
  '.ext-modal__body .ait-cat-character{border-color:color-mix(in srgb,#2ecc71 45%,var(--skin-border,#2e2e36))}',
  '.ext-modal__body .ait-cat-copyright{border-color:color-mix(in srgb,#9b59b6 45%,var(--skin-border,#2e2e36))}',
  '.ext-modal__body .ait-cat-artist{border-color:color-mix(in srgb,#e67e22 45%,var(--skin-border,#2e2e36))}',
  '.ext-modal__body .ait-cat-meta{border-color:color-mix(in srgb,#95a5a6 45%,var(--skin-border,#2e2e36))}',
  '.ext-modal__body .ait-caption{color:var(--skin-text-secondary,#8a8a96);font-size:11px}',
  '.ext-modal__body .ait-error{color:#e74c3c}',
  '.ext-modal__body .ait-empty{color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-foot{display:flex;align-items:center;gap:8px;justify-content:flex-end;padding-top:4px}',
  '.ext-modal__body .ait-foot .ait-summary{flex:1;color:var(--skin-text-secondary,#8a8a96)}',
  '.ext-modal__body .ait-primary{background:var(--skin-accent,#534ab7)!important;border-color:var(--skin-accent,#534ab7)!important;color:#fff!important}',
  '.ext-modal__body .ait-primary[disabled]{opacity:.5;cursor:default}',
].join('\n');

function renderTag(tg, inputName, checked, existing) {
  var cls = 'ait-tag ait-cat-' + tg.category + (existing ? ' ait-existing' : '');
  var title = tg.raw && tg.raw !== tg.name ? ' title="' + esc(tg.raw) + '"' : '';
  return '<label class="' + cls + '"' + title + '>' +
    '<input type="checkbox" name="' + esc(inputName) + '"' + (checked && !existing ? ' checked' : '') + (existing ? ' disabled' : '') + '>' +
    '<span class="ait-name">' + esc(tg.name) + '</span>' +
    '<span class="ait-conf">' + (existing ? esc(t('aiTagger.existing')) : pct(tg.confidence)) + '</span>' +
    '</label>';
}

function renderGroups(tags, nameFor, checkedFor, existingFor) {
  var html = '';
  CATEGORIES.forEach(function (cat) {
    var inCat = tags.filter(function (tg) { return tg.category === cat; });
    if (!inCat.length) return;
    html += '<div class="ait-group"><span class="ait-group-label">' + esc(t('aiTagger.category.' + cat)) + '</span><div class="ait-tags">';
    inCat.forEach(function (tg) {
      html += renderTag(tg, nameFor(tg), checkedFor(tg), existingFor(tg));
    });
    html += '</div></div>';
  });
  return html;
}

function renderControls(sess) {
  var modelSel = '';
  if (sess.tagger.models.length > 1) {
    modelSel = '<label>' + esc(t('aiTagger.model')) + ' <select name="model" data-change-action="rerun">';
    sess.tagger.models.forEach(function (m) {
      var id = String(m.id);
      var selected = sess.model ? sess.model === id : false;
      modelSel += '<option value="' + esc(id) + '"' + (selected ? ' selected' : '') + '>' + esc(m.label || id) + (m.downloaded === false ? ' (!)' : '') + '</option>';
    });
    modelSel += '</select></label>';
  }
  var used = sess.results.length && sess.results[0].model ? sess.results[0].model : '';
  return '<div class="ait-head">' +
    '<span>' + esc(t('aiTagger.tagger')) + ': <b>' + esc(sess.tagger.label) + '</b>' + (used && !modelSel ? ' / ' + esc(used) : '') + '</span>' +
    modelSel +
    '</div>' +
    '<div class="ait-controls">' +
    '<label>' + esc(t('aiTagger.thresholdGeneral')) + ' <input type="range" name="th_general" min="' + CANDIDATE_FLOOR + '" max="1" step="0.01" value="' + sess.thresholds.general + '" data-change-action="rethreshold"' + (sess.mcut ? ' disabled' : '') + '><span class="ait-val">' + (sess.mcut ? 'auto' : sess.thresholds.general.toFixed(2)) + '</span></label>' +
    '<label>' + esc(t('aiTagger.thresholdCharacter')) + ' <input type="range" name="th_character" min="' + CANDIDATE_FLOOR + '" max="1" step="0.01" value="' + sess.thresholds.character + '" data-change-action="rethreshold"' + (sess.mcut ? ' disabled' : '') + '><span class="ait-val">' + (sess.mcut ? 'auto' : sess.thresholds.character.toFixed(2)) + '</span></label>' +
    '<label><input type="checkbox" name="mcut" data-change-action="rethreshold"' + (sess.mcut ? ' checked' : '') + '>' + esc(t('aiTagger.mcut')) + '</label>' +
    '<span class="ait-spacer"></span>' +
    '<button type="button" data-action="select-all">' + esc(t('aiTagger.selectAll')) + '</button>' +
    '<button type="button" data-action="select-none">' + esc(t('aiTagger.selectNone')) + '</button>' +
    '</div>';
}

function renderMedia(r, mi, sess, commonKeys) {
  var html = '<section class="ait-media" data-media-id="' + esc(r.mediaId) + '">';
  html += '<div class="ait-media-head"><img src="' + thumbUrl(r.mediaId) + '" alt=""><span class="ait-fn" title="' + esc(r.filename) + '">' + esc(r.filename) + '</span>';
  // 表示名と、括弧内にタガーの値（表示名と同じならそのまま）
  if (r.rating) {
    var ratingLabel = r.rating.name === r.rating.raw ? r.rating.name : r.rating.name + '（' + r.rating.raw + '）';
    html += '<span class="ait-badge" title="' + esc(t('aiTagger.rating')) + '">' + esc(ratingLabel) + ' ' + pct(r.rating.confidence) + '</span>';
  }
  html += '</div>';
  if (r.error) {
    html += '<div class="ait-error">' + esc(t('aiTagger.error', { message: r.error })) + '</div></section>';
    return html;
  }
  var tags = visibleTags(r, sess).filter(function (tg) { return !commonKeys[tg.key]; });
  if (commonKeys && Object.keys(commonKeys).length) html += '<div class="ait-hint">' + esc(t('aiTagger.individual')) + '</div>';
  if (!tags.length) html += '<div class="ait-empty">' + esc(t('aiTagger.noCandidates')) + '</div>';
  else {
    html += renderGroups(tags,
      function (tg) { return 't:m' + mi + ':' + tg.idx; },
      function (tg) { return isChecked(sess, 'm' + mi + ':' + tg.idx, true); },
      function (tg) { return !!r.existing[tg.key]; });
  }
  if (r.caption) html += '<div class="ait-caption">' + esc(t('aiTagger.caption')) + ': ' + esc(r.caption) + '</div>';
  html += '</section>';
  return html;
}

function render() {
  var sess = state.session;
  if (!sess) return;
  var common = computeCommon(sess);
  var commonKeys = {};
  common.forEach(function (c) { commonKeys[c.key] = c; });
  var selections = collectSelections(sess);
  var count = countSelections(selections);

  var html = '<style>' + CSS + '</style><div class="ait">' + renderControls(sess);
  if (sess.results.length > 1) {
    html += '<section class="ait-media ait-common"><div class="ait-section-title">' + esc(t('aiTagger.common')) + '</div>' +
      '<div class="ait-hint">' + esc(t('aiTagger.commonHint', { count: sess.results.length })) + '</div>';
    if (!common.length) html += '<div class="ait-empty">' + esc(t('aiTagger.noCandidates')) + '</div>';
    else {
      html += renderGroups(common,
        function (c) { return 't:c:' + encodeURIComponent(c.key); },
        function (c) { return isChecked(sess, 'c:' + encodeURIComponent(c.key), !c.existingAll); },
        function (c) { return c.existingAll; });
    }
    html += '</section>';
  }
  sess.results.forEach(function (r, mi) {
    html += renderMedia(r, mi, sess, commonKeys);
  });
  html += '<div class="ait-foot"><span class="ait-summary"></span>' +
    '<button type="button" data-action="cancel">' + esc(t('aiTagger.cancel')) + '</button>' +
    '<button type="button" class="ait-primary" data-action="apply"' + (count === 0 ? ' disabled' : '') + '>' +
    esc(count === 0 ? t('aiTagger.applyNone') : t('aiTagger.apply', { count: count })) + '</button></div></div>';

  app.ui.showModal({
    title: sess.ids.length > 1 ? t('aiTagger.modal.titleBatch', { count: sess.ids.length }) : t('aiTagger.modal.title'),
    html: html,
  });
}

// ── 入口 ─────────────────────────────────────────────────────────────────

function suggest(ids) {
  ids = (ids || []).filter(function (id, i, arr) { return id && arr.indexOf(id) === i; });
  if (!ids.length) return;
  var cfg = loadConfig();
  if (ids.length > cfg.batchLimit) {
    notify('warning', t('aiTagger.notify.truncated', { limit: cfg.batchLimit, total: ids.length }), '');
    ids = ids.slice(0, cfg.batchLimit);
  }
  var tagger = pickTagger(cfg);
  if (!tagger) {
    notify('error', t('aiTagger.notify.noTagger'), t('aiTagger.notify.noTaggerBody'));
    return;
  }
  if (!tagger.ready) {
    notify('error', t('aiTagger.notify.notReady', { label: tagger.label }), tagger.error || t('aiTagger.notify.notReadyBody'));
    return;
  }
  var sess = newSession(ids, cfg, tagger);
  if (ids.length > 1) notify('info', t('aiTagger.notify.running'), t('aiTagger.notify.runningBody', { count: ids.length, label: tagger.label }));
  runInference(sess);

  var failed = sess.results.filter(function (r) { return r.error; });
  if (failed.length === sess.results.length) {
    notify('error', t('aiTagger.notify.failedTitle'), t('aiTagger.notify.failedBody', { count: failed.length, message: failed[0].error }));
    return;
  }
  if (cfg.autoApply) {
    applySession(sess);
    return;
  }
  state.session = sess;
  render();
}

app.hooks.register('app-started', function () {
  app.ui.addContextMenuItem({
    label: t('aiTagger.menu.suggest'),
    actionHook: 'ai-tagger:suggest',
    batchActionHook: 'ai-tagger:suggest-batch',
    mediaType: 'image',
    group: t('aiTagger.menu.group'),
    sortOrder: 50,
  });
});

app.hooks.register('ai-tagger:suggest', function (payload) {
  suggest([payload && payload.mediaId]);
});

app.hooks.register('ai-tagger:suggest-batch', function (payload) {
  suggest((payload && payload.mediaIds) || []);
});

app.hooks.register('modal-action', function (payload) {
  if (!payload || payload.extensionId !== 'ai-tagger') return;
  var sess = state.session;
  if (!sess) return;
  syncFromInputs(sess, payload.inputs);
  switch (payload.action) {
    case 'rethreshold':
      render();
      break;
    case 'rerun':
      sess.model = payload.inputs && payload.inputs.model ? String(payload.inputs.model) : '';
      sess.checked = {};
      runInference(sess);
      render();
      break;
    case 'select-all':
    case 'select-none': {
      var on = payload.action === 'select-all';
      computeCommon(sess).forEach(function (c) { sess.checked['c:' + encodeURIComponent(c.key)] = on; });
      sess.results.forEach(function (r, mi) {
        visibleTags(r, sess).forEach(function (tg) { sess.checked['m' + mi + ':' + tg.idx] = on; });
      });
      render();
      break;
    }
    case 'apply':
      state.session = null;
      app.ui.closeModal();
      applySession(sess);
      break;
    case 'cancel':
      state.session = null;
      app.ui.closeModal();
      break;
    default:
      break;
  }
});
