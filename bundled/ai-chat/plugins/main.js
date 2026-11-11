// ai-chat: 左サイドパネルのチャットから自然言語でライブラリを操作する Extension（T124）。
//
// 役割分担:
//   - AI への接続はプロバイダー Extension（ai-provider:<id>.info / .models / .chat）に委ねる。
//     app.ext.list('ai-provider:') で列挙し、app.ext.call(..., { onChunk }) でストリーミング受信する
//   - ツール（検索・詳細・タグ付け・評価・メモ）はコアの MCP ツール層（app.mcp.listTools / callTool）。
//     公開範囲（ソース・除外タグ）と書き込み許可は設定 → MCP サーバー と同じものが効く
//   - UI は registerNavItem + registerSidePanel + setSidePanelHtml。入力は panel-action の inputs、
//     送信は data-submit-on-enter、入力中の文字は data-keep で再描画をまたいで保持する
//
// 1 回の依頼の流れ:
//   send → history に user を積む → provider.chat（チャンクごとに再描画）→ toolCalls があれば
//   書き込み系は確認ステップ（pending）→ app.mcp.callTool → 結果を history に積んで再度 chat … を
//   max_tool_rounds まで繰り返す。search_media の結果はサムネ付きで表示し「サーチ欄に適用」で
//   app.search.setQuery に渡す

var PANEL_ID = 'ai-chat';
var STORAGE_KEY = 'state';
var WRITE_TOOLS = { add_tag: true, remove_tag: true, set_rating: true, set_memo: true };
var MAX_LOG = 80;
var CHAT_TIMEOUT_MS = 180000;   // チャンクが来ない時間の上限（長考や巨大入力に備えて長め）

var state = {
  providers: [],        // [{ id, label, configured, defaultModel, error? }]
  provider: null,       // 選択中のプロバイダー ID
  models: [],           // [{ id, label }]
  modelsError: null,
  model: '',
  modelByProvider: {}, // プロバイダーごとに最後に選んだモデルを覚える
  log: [],              // 表示用: { role: 'user'|'assistant'|'tool'|'system', ... }
  history: [],          // プロバイダーに渡す会話（共通形式）
  pending: null,        // 書き込み確認待ち: { calls: [{ id, name, args }] }
  busy: false,
  focusedMediaId: null,
  keepToken: 1,         // 入力欄の data-keep。送信後に進めて入力を空にする
  lastRender: 0,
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

function thumbUrl(mediaId) {
  return 'http://thumb.localhost/media/' + encodeURIComponent(mediaId);
}

function parseJsonSafe(s, fallback) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return fallback;
  }
}

/** 最小限の Markdown（コードブロック・インラインコード・太字・改行）を HTML にする */
function renderMarkdown(text) {
  var s = String(text || '');
  var parts = s.split(/```/);
  var out = '';
  for (var i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      out += '<pre class="aic-pre">' + esc(parts[i].replace(/^[a-zA-Z0-9_-]*\n/, '')) + '</pre>';
      continue;
    }
    var p = esc(parts[i]);
    p = p.replace(/`([^`]+)`/g, '<code class="aic-code">$1</code>');
    p = p.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    p = p.replace(/\n/g, '<br>');
    out += p;
  }
  return out;
}

// ── 永続化 ───────────────────────────────────────────────────────────────

function loadState() {
  var saved = parseJsonSafe(app.storage.get(STORAGE_KEY) || '', null);
  if (!saved) return;
  if (saved.provider) state.provider = String(saved.provider);
  if (saved.model) state.model = String(saved.model);
  if (saved.modelByProvider && typeof saved.modelByProvider === 'object') state.modelByProvider = saved.modelByProvider;
  if (Array.isArray(saved.log)) state.log = saved.log;
  if (Array.isArray(saved.history)) state.history = saved.history;
}

function saveState() {
  // 画像（base64）は history に残ると大きいので、保存時は落とす（再送時は添付無しになる）
  var history = state.history.slice(-MAX_LOG).map(function (m) {
    if (m.role === 'user' && m.images) return { role: 'user', text: m.text };
    if (m.role === 'tool') {
      return { role: 'tool', results: m.results.map(function (r) { return { id: r.id, name: r.name, content: r.content, isError: r.isError }; }) };
    }
    return m;
  });
  app.storage.set(STORAGE_KEY, JSON.stringify({
    provider: state.provider,
    model: state.model,
    modelByProvider: state.modelByProvider,
    log: state.log.slice(-MAX_LOG),
    history: history,
  }));
}

// ── プロバイダー ─────────────────────────────────────────────────────────

function providerApi(method) {
  return 'ai-provider:' + state.provider + '.' + method;
}

function refreshProviders() {
  var ids = {};
  var order = [];
  app.ext.list('ai-provider:').forEach(function (e) {
    var id = String(e.api).slice('ai-provider:'.length).split('.')[0];
    if (id && !ids[id]) {
      ids[id] = true;
      order.push(id);
    }
  });
  state.providers = order.map(function (id) {
    try {
      var info = app.ext.call('ai-provider:' + id + '.info', {}, { timeoutMs: 5000 }) || {};
      return { id: id, label: info.label || id, configured: info.configured !== false, defaultModel: info.defaultModel || '' };
    } catch (e) {
      return { id: id, label: id, configured: false, defaultModel: '', error: e.message };
    }
  });
  var exists = state.providers.some(function (p) { return p.id === state.provider; });
  if (!exists) {
    state.provider = state.providers.length > 0 ? state.providers[0].id : null;
    state.model = '';
    state.models = [];
    state.modelsError = null;
  }
}

function currentProvider() {
  for (var i = 0; i < state.providers.length; i++) {
    if (state.providers[i].id === state.provider) return state.providers[i];
  }
  return null;
}

function refreshModels() {
  state.models = [];
  state.modelsError = null;
  var p = currentProvider();
  if (!p) return;
  if (!state.model) state.model = state.modelByProvider[p.id] || p.defaultModel || '';
  if (!p.configured) return;
  try {
    var r = app.ext.call(providerApi('models'), {}, { timeoutMs: 30000 }) || {};
    state.models = (r.models || []).map(function (m) { return { id: String(m.id), label: String(m.label || m.id) }; });
  } catch (e) {
    state.modelsError = e.message;
  }
  if (!state.model && state.models.length > 0) state.model = state.models[0].id;
}

// ── 描画 ─────────────────────────────────────────────────────────────────

var STYLE = '<style>'
  + '.aic{display:flex;flex-direction:column;height:100%;min-height:0;font-size:12px}'
  + '.aic-top{flex-shrink:0;padding:8px 10px;border-bottom:1px solid var(--skin-border);display:flex;flex-direction:column;gap:6px}'
  + '.aic-row{display:flex;align-items:center;gap:6px}'
  + '.aic-row label{color:var(--skin-text-secondary);font-size:11px;min-width:64px}'
  + '.aic select,.aic input[type=text],.aic textarea{flex:1;min-width:0;background:var(--skin-bg-base,transparent);color:var(--skin-text-primary);border:1px solid var(--skin-border);border-radius:4px;padding:4px 6px;font-size:12px;font-family:inherit}'
  + '.aic-icon{background:none;border:1px solid var(--skin-border);border-radius:4px;color:var(--skin-text-secondary);cursor:pointer;padding:2px 6px;font-size:12px}'
  + '.aic-icon:hover{color:var(--skin-accent);border-color:var(--skin-accent)}'
  + '.aic-log{flex:1;min-height:0;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:8px}'
  + '.aic-msg{max-width:100%;border-radius:8px;padding:6px 9px;line-height:1.5;word-break:break-word}'
  + '.aic-user{align-self:flex-end;background:color-mix(in srgb,var(--skin-accent) 18%,transparent);max-width:90%}'
  + '.aic-assistant{align-self:flex-start;background:color-mix(in srgb,var(--skin-text-primary) 7%,transparent);max-width:95%}'
  + '.aic-system{align-self:center;color:var(--skin-text-secondary);font-size:11px;text-align:center}'
  + '.aic-error{color:#e06c75}'
  + '.aic-tool{align-self:stretch;border:1px dashed var(--skin-border);border-radius:6px;padding:6px 8px;font-size:11px;color:var(--skin-text-secondary)}'
  + '.aic-tool-name{font-family:monospace;color:var(--skin-text-primary)}'
  + '.aic-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:4px;margin:6px 0}'
  + '.aic-thumb{aspect-ratio:1;border-radius:4px;overflow:hidden;background:color-mix(in srgb,var(--skin-text-primary) 8%,transparent);display:flex;align-items:center;justify-content:center;font-size:9px;text-align:center;padding:2px}'
  + '.aic-thumb img{width:100%;height:100%;object-fit:cover}'
  + '.aic-btn{background:color-mix(in srgb,var(--skin-accent) 16%,transparent);color:var(--skin-accent);border:1px solid var(--skin-accent);border-radius:4px;padding:3px 8px;cursor:pointer;font-size:11px}'
  + '.aic-btn:hover{background:color-mix(in srgb,var(--skin-accent) 28%,transparent)}'
  + '.aic-btn--ghost{background:none;color:var(--skin-text-secondary);border-color:var(--skin-border)}'
  + '.aic-pre{background:color-mix(in srgb,var(--skin-text-primary) 8%,transparent);padding:6px;border-radius:4px;overflow-x:auto;font-size:11px;white-space:pre-wrap}'
  + '.aic-code{background:color-mix(in srgb,var(--skin-text-primary) 10%,transparent);padding:0 3px;border-radius:3px;font-size:11px}'
  + '.aic-confirm{align-self:stretch;border:1px solid var(--skin-accent);border-radius:6px;padding:8px}'
  + '.aic-confirm ul{margin:4px 0 8px 16px;padding:0;font-family:monospace;font-size:11px}'
  + '.aic-compose{flex-shrink:0;border-top:1px solid var(--skin-border);padding:8px 10px;display:flex;flex-direction:column;gap:6px}'
  + '.aic-compose textarea{resize:vertical;min-height:56px}'
  + '.aic-attach{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--skin-text-secondary)}'
  + '.aic-attach img{width:28px;height:28px;object-fit:cover;border-radius:3px}'
  + '.aic-cursor::after{content:"▍";opacity:.6}'
  + '.aic-user img{max-width:120px;max-height:120px;border-radius:4px;display:block;margin-top:4px}'
  + '</style>';

function renderTop() {
  var html = '<div class="aic-top">';
  html += '<div class="aic-row"><label>' + esc(t('aiChat.provider')) + '</label>';
  if (state.providers.length === 0) {
    html += '<span class="aic-error">' + esc(t('aiChat.noProviders')) + '</span>';
  } else {
    html += '<select name="provider" data-change-action="set-provider">';
    state.providers.forEach(function (p) {
      html += '<option value="' + esc(p.id) + '"' + (p.id === state.provider ? ' selected' : '') + '>' + esc(p.label) + '</option>';
    });
    html += '</select>';
  }
  html += '<button class="aic-icon" data-action="refresh-providers" title="' + esc(t('aiChat.refreshProviders')) + '">↻</button></div>';

  var p = currentProvider();
  if (p) {
    html += '<div class="aic-row"><label>' + esc(t('aiChat.model')) + '</label>';
    if (state.models.length > 0) {
      html += '<select name="model" data-change-action="set-model">';
      var listed = false;
      state.models.forEach(function (m) {
        if (m.id === state.model) listed = true;
        html += '<option value="' + esc(m.id) + '"' + (m.id === state.model ? ' selected' : '') + '>' + esc(m.label) + '</option>';
      });
      if (!listed && state.model) html += '<option value="' + esc(state.model) + '" selected>' + esc(state.model) + '</option>';
      html += '</select>';
    } else {
      html += '<input type="text" name="model" value="' + esc(state.model) + '" data-keep="model" data-change-action="set-model">';
    }
    html += '<button class="aic-icon" data-action="refresh-models" title="' + esc(t('aiChat.refreshModels')) + '">↻</button></div>';
    if (!p.configured) html += '<div class="aic-error">' + esc(t('aiChat.notConfigured')) + '</div>';
    if (state.modelsError) html += '<div class="aic-error">' + esc(t('aiChat.modelsError', { message: state.modelsError })) + '</div>';
  }
  html += '</div>';
  return html;
}

function renderToolEntry(entry) {
  var html = '<div class="aic-tool">';
  entry.calls.forEach(function (c, i) {
    html += '<div><span>' + esc(t('aiChat.toolCall')) + ': </span><span class="aic-tool-name">' + esc(c.name) + '</span>'
      + ' <span>' + esc(JSON.stringify(c.args || {})) + '</span>'
      + (c.isError ? ' <span class="aic-error">(' + esc(t('aiChat.toolError')) + ': ' + esc(String(c.content || '').slice(0, 200)) + ')</span>' : '')
      + '</div>';
    if (c.search) {
      html += '<div>' + esc(t('aiChat.results', { count: c.search.count })) + ' <span class="aic-code">' + esc(c.search.query) + '</span></div>';
      if (c.search.items.length > 0) {
        html += '<div class="aic-grid">';
        c.search.items.forEach(function (item) {
          html += '<div class="aic-thumb" title="' + esc(item.filename) + '">';
          if (item.thumb_status === 'generated') html += '<img src="' + esc(thumbUrl(item.media_id)) + '" alt="">';
          else html += '<span>' + esc(item.filename) + '</span>';
          html += '</div>';
        });
        html += '</div>';
      }
      html += '<button class="aic-btn" data-action="apply-query" data-node-id="' + esc(entry.index + ':' + i) + '">' + esc(t('aiChat.applyQuery')) + '</button>';
    }
  });
  html += '</div>';
  return html;
}

function renderLog() {
  var html = '<div class="aic-log" data-autoscroll>';
  if (state.log.length === 0) html += '<div class="aic-system">' + esc(t('aiChat.empty')) + '</div>';
  state.log.forEach(function (m, index) {
    m.index = index;
    if (m.role === 'user') {
      html += '<div class="aic-msg aic-user">' + esc(m.text).replace(/\n/g, '<br>')
        + (m.mediaId ? '<img src="' + esc(thumbUrl(m.mediaId)) + '" alt="">' : '') + '</div>';
    } else if (m.role === 'assistant') {
      var streaming = state.busy && index === state.log.length - 1;
      html += '<div class="aic-msg aic-assistant' + (streaming ? ' aic-cursor' : '') + '">' + renderMarkdown(m.text) + '</div>';
    } else if (m.role === 'tool') {
      html += renderToolEntry(m);
    } else {
      html += '<div class="aic-system' + (m.error ? ' aic-error' : '') + '">' + esc(m.text) + '</div>';
    }
  });
  if (state.pending) {
    html += '<div class="aic-confirm"><div>' + esc(t('aiChat.confirmTitle')) + '</div><ul>';
    state.pending.calls.forEach(function (c) {
      html += '<li>' + esc(c.name) + ' ' + esc(JSON.stringify(c.args || {})) + '</li>';
    });
    html += '</ul><div class="aic-row"><button class="aic-btn" data-action="confirm-run">' + esc(t('aiChat.confirmRun')) + '</button>'
      + '<button class="aic-btn aic-btn--ghost" data-action="confirm-cancel">' + esc(t('aiChat.confirmCancel')) + '</button></div></div>';
  } else if (state.busy) {
    html += '<div class="aic-system">' + esc(t('aiChat.thinking')) + '</div>';
  }
  html += '</div>';
  return html;
}

function renderCompose() {
  var html = '<div class="aic-compose">';
  html += '<textarea name="message" rows="3" data-keep="' + state.keepToken + '" data-submit-on-enter="send" placeholder="' + esc(t('aiChat.placeholder')) + '"></textarea>';
  html += '<div class="aic-row">';
  if (setting('send_images', true) !== false && state.focusedMediaId) {
    html += '<label class="aic-attach"><input type="checkbox" name="attach" data-keep="attach"> '
      + '<img src="' + esc(thumbUrl(state.focusedMediaId)) + '" alt=""> ' + esc(t('aiChat.attach')) + '</label>';
  }
  html += '<span style="flex:1"></span>';
  html += '<button class="aic-btn aic-btn--ghost" data-action="clear" title="' + esc(t('aiChat.clear')) + '">🗑</button>';
  html += '<button class="aic-btn" data-action="send"' + (state.busy ? ' disabled' : '') + '>' + esc(t('aiChat.send')) + '</button>';
  html += '</div></div>';
  return html;
}

function render() {
  state.lastRender = Date.now();
  app.ui.setSidePanelHtml(PANEL_ID, STYLE + '<div class="aic"><div class="fp-header">' + esc(t('aiChat.header')) + '</div>'
    + renderTop() + renderLog() + renderCompose() + '</div>');
}

/** ストリーミング中の再描画は 120ms に 1 回まで */
function renderThrottled() {
  if (Date.now() - state.lastRender >= 120) render();
}

function pushSystem(text, isError) {
  state.log.push({ role: 'system', text: text, error: !!isError });
}

// ── ツール ───────────────────────────────────────────────────────────────

function listTools() {
  return app.mcp.listTools().map(function (tool) {
    return { name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || { type: 'object', properties: {} } };
  });
}

function runTool(call) {
  var result = { id: call.id, name: call.name, content: '', isError: false, images: [] };
  try {
    var r = app.mcp.callTool(call.name, call.args || {}) || {};
    var texts = [];
    (r.content || []).forEach(function (b) {
      if (b.type === 'text') texts.push(String(b.text || ''));
      else if (b.type === 'image') result.images.push({ mediaType: b.mimeType || 'image/webp', data: b.data });
    });
    result.content = texts.join('\n');
    if (!result.content && result.images.length > 0) result.content = '(image)';
    result.isError = !!r.isError;
  } catch (e) {
    result.content = 'Error: ' + e.message;
    result.isError = true;
  }
  return result;
}

/** ツールを実行して log / history に積む。search_media の結果はサムネ表示用に整形して持つ */
function executeCalls(calls) {
  var results = calls.map(runTool);
  var maxShown = Number(setting('max_results_shown', 12)) || 12;
  var entry = { role: 'tool', calls: [] };
  calls.forEach(function (c, i) {
    var r = results[i];
    var display = { name: c.name, args: c.args || {}, isError: r.isError, content: r.content };
    if (c.name === 'search_media' && !r.isError) {
      var parsed = parseJsonSafe(r.content, null);
      if (parsed && Array.isArray(parsed.items)) {
        display.search = {
          query: String(parsed.query == null ? '' : parsed.query),
          count: parsed.count != null ? parsed.count : parsed.items.length,
          items: parsed.items.slice(0, maxShown).map(function (it) {
            return { media_id: it.media_id, filename: it.filename, thumb_status: it.thumb_status };
          }),
        };
      }
    }
    entry.calls.push(display);
  });
  state.log.push(entry);
  state.history.push({ role: 'tool', results: results });
}

// ── 会話ループ ───────────────────────────────────────────────────────────

// 既定のプロンプト（翻訳キー aiChat.systemPrompt。設定画面に info 型で表示している）に追記分を連結する。
// 設定 use_default_prompt が OFF なら追記分だけ（空なら system 無し）
function systemPrompt() {
  var extra = String(setting('system_prompt', '') || '').trim();
  var useDefault = setting('use_default_prompt', true) !== false;
  if (!useDefault) return extra;
  return t('aiChat.systemPrompt') + (extra ? '\n\n' + extra : '');
}

function callProvider() {
  var p = currentProvider();
  if (!p) throw new Error(t('aiChat.noProviders'));
  var cur = { role: 'assistant', text: '' };
  state.log.push(cur);
  render();
  var res = app.ext.call(providerApi('chat'), {
    model: state.model || p.defaultModel || '',
    system: systemPrompt(),
    messages: state.history,
    tools: listTools(),
  }, {
    timeoutMs: CHAT_TIMEOUT_MS,
    onChunk: function (c) {
      if (c && c.type === 'text' && c.text) {
        cur.text += String(c.text);
        renderThrottled();
      }
      return true;
    },
  }) || {};
  cur.text = res.text != null ? String(res.text) : cur.text;
  if (!cur.text && (!res.toolCalls || res.toolCalls.length === 0)) cur.text = '';
  if (!cur.text) state.log.pop();
  return res;
}

/** 応答 → ツール実行 → 応答 … を回す。確認待ちになったら pending を置いて戻る */
function runLoop() {
  var maxRounds = Number(setting('max_tool_rounds', 8)) || 8;
  var round = 0;
  while (true) {
    var res = callProvider();
    var toolCalls = (res.toolCalls || []).filter(function (c) { return c && c.name; });
    state.history.push({ role: 'assistant', text: res.text || '', toolCalls: toolCalls });
    if (res.stopReason === 'refusal') {
      pushSystem(res.message || 'refusal', true);
      return;
    }
    if (res.stopReason === 'max_tokens') pushSystem(t('aiChat.maxTokens'));
    if (toolCalls.length === 0) return;
    round++;
    if (round > maxRounds) {
      pushSystem(t('aiChat.maxRounds', { max: maxRounds }), true);
      state.history.push({ role: 'tool', results: toolCalls.map(function (c) {
        return { id: c.id, name: c.name, content: 'Tool call limit reached', isError: true };
      }) });
      return;
    }
    var needsConfirm = setting('confirm_writes', true) !== false && toolCalls.some(function (c) { return WRITE_TOOLS[c.name]; });
    if (needsConfirm) {
      state.pending = { calls: toolCalls };
      return;
    }
    executeCalls(toolCalls);
    render();
  }
}

function finish() {
  state.busy = false;
  saveState();
  render();
}

function runGuarded(fn) {
  state.busy = true;
  try {
    fn();
  } catch (e) {
    pushSystem(t('aiChat.error', { message: e.message }), true);
    console.error('[ai-chat] ' + e.message);
  }
  finish();
}

// ── アクション ───────────────────────────────────────────────────────────

function onSend(inputs) {
  var text = String(inputs.message || '').trim();
  if (!text) return;
  if (state.busy || state.pending) {
    pushSystem(t('aiChat.busy'));
    render();
    return;
  }
  if (state.providers.length === 0) refreshProviders();
  var p = currentProvider();
  if (!p) {
    pushSystem(t('aiChat.noProviders'), true);
    render();
    return;
  }
  var userMsg = { role: 'user', text: text };
  var logMsg = { role: 'user', text: text };
  if (inputs.attach === true && state.focusedMediaId) {
    var thumb = runTool({ id: 'attach', name: 'get_thumbnail', args: { media_id: state.focusedMediaId } });
    if (!thumb.isError && thumb.images.length > 0) {
      userMsg.images = thumb.images;
      logMsg.mediaId = state.focusedMediaId;
    } else {
      pushSystem(t('aiChat.error', { message: thumb.content }), true);
    }
  }
  state.history.push(userMsg);
  state.log.push(logMsg);
  state.keepToken++;
  runGuarded(runLoop);
}

function onConfirm(run) {
  if (!state.pending) return;
  var calls = state.pending.calls;
  state.pending = null;
  runGuarded(function () {
    if (run) {
      executeCalls(calls);
    } else {
      pushSystem(t('aiChat.cancelledByUser'));
      state.history.push({ role: 'tool', results: calls.map(function (c) {
        return { id: c.id, name: c.name, content: 'The user cancelled this change. Do not retry it.', isError: true };
      }) });
    }
    render();
    runLoop();
  });
}

function onApplyQuery(nodeId) {
  var parts = String(nodeId || '').split(':');
  var entry = state.log[Number(parts[0])];
  var call = entry && entry.calls ? entry.calls[Number(parts[1])] : null;
  if (!call || !call.search) return;
  app.search.setQuery(call.search.query);
  pushSystem(t('aiChat.appliedQuery', { query: call.search.query }));
  saveState();
  render();
}

app.hooks.register('panel-action', function (payload) {
  if (payload.panelId !== PANEL_ID) return;
  var inputs = payload.inputs || {};
  switch (payload.action) {
    case 'send':
      onSend(inputs);
      break;
    case 'clear':
      state.log = [];
      state.history = [];
      state.pending = null;
      saveState();
      render();
      break;
    case 'set-provider':
      if (inputs.provider && inputs.provider !== state.provider) {
        state.provider = String(inputs.provider);
        state.model = '';
        refreshModels();
        saveState();
      }
      render();
      break;
    case 'set-model':
      state.model = String(inputs.model || '');
      if (state.provider) state.modelByProvider[state.provider] = state.model;
      saveState();
      render();
      break;
    case 'refresh-providers':
      refreshProviders();
      refreshModels();
      saveState();
      render();
      break;
    case 'refresh-models':
      refreshModels();
      saveState();
      render();
      break;
    case 'confirm-run':
      onConfirm(true);
      break;
    case 'confirm-cancel':
      onConfirm(false);
      break;
    case 'apply-query':
      onApplyQuery(payload.nodeId);
      break;
    default:
      break;
  }
});

app.hooks.register('media-focused', function (payload) {
  var id = payload && payload.mediaId ? String(payload.mediaId) : null;
  if (id === state.focusedMediaId) return;
  state.focusedMediaId = id;
  if (setting('send_images', true) !== false) render();
});

app.hooks.register('locale-changed', function () {
  render();
});

app.hooks.register('settings-changed', function () {
  render();
});

app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: PANEL_ID,
    tooltip: t('aiChat.navTooltip'),
    icon: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5v-7z" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linejoin="round"/><path d="M12 7.5l1 2.3 2.3 1-2.3 1-1 2.3-1-2.3-2.3-1 2.3-1z" fill="currentColor" opacity="0.8"/>',
  });
  app.ui.registerSidePanel({ id: PANEL_ID });
  loadState();
  // プロバイダー Extension はこの時点でまだ起動していないことがある（起動順）。失敗しても
  // パネルの ↻ か送信時に再検出する
  try {
    refreshProviders();
    refreshModels();
  } catch (e) {
    console.warn('[ai-chat] provider detection at startup: ' + e.message);
  }
  render();
});
