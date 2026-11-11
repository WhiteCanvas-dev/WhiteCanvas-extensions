// claude.provider: Anthropic Messages API を ai-chat の AI プロバイダーとして提供する（T124）。
//
// 契約（api-reference §1.8「AI プロバイダー Extension の作り方」）:
//   ai-provider:claude.info()           → { id, label, configured, defaultModel }
//   ai-provider:claude.models()         → { models: [{ id, label }] }
//   ai-provider:claude.chat(params, ctx) → { text, toolCalls, stopReason, message? }
//     params: { model, system?, messages, tools?, maxTokens? }
//     途中経過は ctx.emit({ type: 'text', text }) で呼び出し側（app.ext.call の onChunk）に流す
//
// ここでは SDK が使えない（QuickJS サンドボックス）ため、Messages API を app.net.stream で直接叩く。
// API キーは設定 type:"secret"（OS キーストア）に保存され、app.settings.get で実値が読める。

var PROVIDER_ID = 'claude';
var DEFAULT_MODEL = 'claude-opus-5-5';

function t(key, params) {
  var s = app.i18n.t(key);
  if (params) {
    Object.keys(params).forEach(function (k) {
      s = s.replace('{' + k + '}', String(params[k]));
    });
  }
  return s;
}

function setting(key, fallback) {
  var v = app.settings.get(key);
  return v == null || v === '' ? fallback : v;
}

function apiKey() {
  var k = app.settings.get('api_key');
  return k ? String(k) : '';
}

function baseUrl() {
  return String(setting('base_url', 'https://api.anthropic.com')).replace(/\/+$/, '');
}

function headers() {
  return {
    'x-api-key': apiKey(),
    'anthropic-version': String(setting('api_version', '2026-10-21')),
  };
}

function parseJsonSafe(s, fallback) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return fallback;
  }
}

/** エラー応答（JSON）から message を取り出す */
function errorMessage(body) {
  var j = parseJsonSafe(body, null);
  if (j && j.error && j.error.message) return String(j.error.message);
  return String(body || '').slice(0, 300);
}

// ── メッセージ変換（プロバイダー共通形式 → Messages API） ──────────────────

function imageBlock(img) {
  return {
    type: 'image',
    source: { type: 'base64', media_type: img.mediaType || 'image/webp', data: img.data },
  };
}

function convertMessages(messages) {
  var out = [];
  (messages || []).forEach(function (m) {
    if (m.role === 'user') {
      var images = m.images || [];
      if (images.length === 0) {
        out.push({ role: 'user', content: String(m.text || '') });
      } else {
        var parts = images.map(imageBlock);
        parts.push({ type: 'text', text: String(m.text || '') });
        out.push({ role: 'user', content: parts });
      }
    } else if (m.role === 'assistant') {
      var blocks = [];
      if (m.text) blocks.push({ type: 'text', text: String(m.text) });
      (m.toolCalls || []).forEach(function (c) {
        blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args || {} });
      });
      if (blocks.length > 0) out.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      var results = (m.results || []).map(function (r) {
        var content = r.images && r.images.length > 0
          ? r.images.map(imageBlock).concat([{ type: 'text', text: String(r.content || '') }])
          : String(r.content || '');
        return { type: 'tool_result', tool_use_id: r.id, content: content, is_error: !!r.isError };
      });
      if (results.length > 0) out.push({ role: 'user', content: results });
    }
  });
  return out;
}

function convertTools(tools) {
  return (tools || []).map(function (tool) {
    return {
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.inputSchema || { type: 'object', properties: {} },
    };
  });
}

// ── provides ─────────────────────────────────────────────────────────────

app.ext.provide('ai-provider:' + PROVIDER_ID + '.info', function () {
  return {
    id: PROVIDER_ID,
    label: t('claudeProvider.label'),
    configured: apiKey() !== '',
    defaultModel: String(setting('model', DEFAULT_MODEL)),
  };
});

app.ext.provide('ai-provider:' + PROVIDER_ID + '.models', function () {
  if (!apiKey()) throw new Error(t('claudeProvider.noApiKey'));
  var r = app.net.fetch(baseUrl() + '/v1/models?limit=100', { method: 'GET', headers: headers(), timeoutMs: 20000 });
  if (!r.ok) throw new Error(t('claudeProvider.httpError', { status: r.status, message: errorMessage(r.body) }));
  var j = parseJsonSafe(r.body, {});
  var models = (j.data || []).map(function (m) {
    return { id: m.id, label: m.display_name || m.id };
  });
  return { models: models };
});

app.ext.provide('ai-provider:' + PROVIDER_ID + '.chat', function (params, ctx) {
  if (!apiKey()) throw new Error(t('claudeProvider.noApiKey'));
  params = params || {};
  var body = {
    model: params.model || String(setting('model', DEFAULT_MODEL)),
    max_tokens: Number(params.maxTokens || setting('max_tokens', 16000)) || 16000,
    stream: true,
    messages: convertMessages(params.messages),
  };
  if (params.system) body.system = String(params.system);
  if (params.tools && params.tools.length > 0) body.tools = convertTools(params.tools);

  var text = '';
  var blocks = {};        // index → { type, id, name, json }
  var toolCalls = [];
  var stopReason = null;
  var stopDetails = null;
  var streamError = null;
  var rawBody = '';       // SSE でない応答（エラー JSON 等）

  var r = app.net.stream(
    baseUrl() + '/v1/messages',
    { method: 'POST', headers: headers(), body: body, timeoutMs: 600000 },
    function (chunk) {
      if (chunk.data === undefined) {
        rawBody += chunk.text || '';
        return true;
      }
      if (!chunk.data) return true;
      var ev = parseJsonSafe(chunk.data, null);
      if (!ev) return true;
      switch (ev.type) {
        case 'content_block_start':
          if (ev.content_block && ev.content_block.type === 'tool_use') {
            blocks[ev.index] = { type: 'tool_use', id: ev.content_block.id, name: ev.content_block.name, json: '' };
          } else {
            blocks[ev.index] = { type: ev.content_block ? ev.content_block.type : 'text' };
          }
          break;
        case 'content_block_delta':
          if (ev.delta && ev.delta.type === 'text_delta') {
            text += ev.delta.text;
            // 呼び出し側が受信をやめた（false）ならこちらのストリームも止める
            if (ctx && ctx.emit && ctx.emit({ type: 'text', text: ev.delta.text }) === false) return false;
          } else if (ev.delta && ev.delta.type === 'input_json_delta') {
            var b = blocks[ev.index];
            if (b && b.type === 'tool_use') b.json += ev.delta.partial_json || '';
          }
          break;
        case 'content_block_stop':
          var done = blocks[ev.index];
          if (done && done.type === 'tool_use') {
            toolCalls.push({ id: done.id, name: done.name, args: parseJsonSafe(done.json || '{}', {}) });
          }
          break;
        case 'message_delta':
          if (ev.delta) {
            stopReason = ev.delta.stop_reason || stopReason;
            stopDetails = ev.delta.stop_details || stopDetails;
          }
          break;
        case 'error':
          streamError = ev.error && ev.error.message ? String(ev.error.message) : JSON.stringify(ev);
          break;
        default:
          break;
      }
      return true;
    }
  );

  if (!r.ok) throw new Error(t('claudeProvider.httpError', { status: r.status, message: errorMessage(rawBody) }));
  if (streamError) throw new Error(t('claudeProvider.streamError', { message: streamError }));

  var result = { text: text, toolCalls: toolCalls, stopReason: 'end' };
  if (stopReason === 'tool_use') result.stopReason = 'tool_use';
  else if (stopReason === 'max_tokens') result.stopReason = 'max_tokens';
  else if (stopReason === 'refusal') {
    result.stopReason = 'refusal';
    result.message = t('claudeProvider.refused', {
      category: stopDetails && stopDetails.category ? stopDetails.category : '-',
      explanation: stopDetails && stopDetails.explanation ? ': ' + stopDetails.explanation : '',
    });
  }
  if (r.aborted) result.stopReason = 'aborted';
  return result;
});
