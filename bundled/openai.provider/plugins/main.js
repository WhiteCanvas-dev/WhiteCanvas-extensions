// openai.provider: OpenAI Chat Completions API（と互換エンドポイント）を ai-chat の AI プロバイダーとして
// 提供する（T124）。ベース URL・モデル・API キーを設定可能にして、Gemini 互換 / DeepSeek / Groq /
// OpenRouter / LM Studio / ollama 互換モードもこの 1 本でカバーする。
//
// 契約は claude.provider と同じ（api-reference §1.8「AI プロバイダー Extension の作り方」）:
//   ai-provider:openai.info / .models / .chat(params, ctx)
//
// 接続先が任意のため権限は net:fetch（全ホスト）。API キーは設定 type:"secret"。

var PROVIDER_ID = 'openai';
var DEFAULT_MODEL = 'gpt-5';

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
  var u = String(setting('base_url', 'https://api.openai.com/v1')).replace(/\/+$/, '');
  if (!u) throw new Error(t('openaiProvider.noBaseUrl'));
  return u;
}

function headers() {
  var h = {};
  var key = apiKey();
  if (key) h['Authorization'] = 'Bearer ' + key;
  return h;
}

function parseJsonSafe(s, fallback) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return fallback;
  }
}

function errorMessage(body) {
  var j = parseJsonSafe(body, null);
  if (j && j.error) {
    if (typeof j.error === 'string') return j.error;
    if (j.error.message) return String(j.error.message);
  }
  return String(body || '').slice(0, 300);
}

// ── メッセージ変換（プロバイダー共通形式 → Chat Completions） ──────────────

function imagePart(img) {
  return {
    type: 'image_url',
    image_url: { url: 'data:' + (img.mediaType || 'image/webp') + ';base64,' + img.data },
  };
}

function convertMessages(system, messages) {
  var out = [];
  if (system) out.push({ role: 'system', content: String(system) });
  (messages || []).forEach(function (m) {
    if (m.role === 'user') {
      var images = m.images || [];
      if (images.length === 0) {
        out.push({ role: 'user', content: String(m.text || '') });
      } else {
        var parts = [{ type: 'text', text: String(m.text || '') }].concat(images.map(imagePart));
        out.push({ role: 'user', content: parts });
      }
    } else if (m.role === 'assistant') {
      var msg = { role: 'assistant', content: m.text ? String(m.text) : null };
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map(function (c) {
          return { id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } };
        });
      }
      if (msg.content !== null || msg.tool_calls) out.push(msg);
    } else if (m.role === 'tool') {
      // tool メッセージの content は文字列のみ。画像を返すツール（get_thumbnail）の結果は
      // 続く user メッセージに image_url として添える
      var trailingImages = [];
      (m.results || []).forEach(function (r) {
        out.push({ role: 'tool', tool_call_id: r.id, content: String(r.content || '') });
        (r.images || []).forEach(function (img) { trailingImages.push(imagePart(img)); });
      });
      if (trailingImages.length > 0) {
        out.push({ role: 'user', content: [{ type: 'text', text: '(tool result image)' }].concat(trailingImages) });
      }
    }
  });
  return out;
}

function convertTools(tools) {
  return (tools || []).map(function (tool) {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || '',
        parameters: tool.inputSchema || { type: 'object', properties: {} },
      },
    };
  });
}

// ── provides ─────────────────────────────────────────────────────────────

app.ext.provide('ai-provider:' + PROVIDER_ID + '.info', function () {
  return {
    id: PROVIDER_ID,
    label: String(setting('label', 'OpenAI 互換')),
    // ローカルサーバーはキー不要なので、ベース URL があれば設定済みとみなす
    configured: String(setting('base_url', '')) !== '',
    defaultModel: String(setting('model', DEFAULT_MODEL)),
  };
});

app.ext.provide('ai-provider:' + PROVIDER_ID + '.models', function () {
  var r = app.net.fetch(baseUrl() + '/models', { method: 'GET', headers: headers(), timeoutMs: 20000 });
  if (!r.ok) throw new Error(t('openaiProvider.httpError', { status: r.status, message: errorMessage(r.body) }));
  var j = parseJsonSafe(r.body, {});
  var models = (j.data || [])
    .map(function (m) { return { id: m.id, label: m.id }; })
    .sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  return { models: models };
});

app.ext.provide('ai-provider:' + PROVIDER_ID + '.chat', function (params, ctx) {
  params = params || {};
  var body = {
    model: params.model || String(setting('model', DEFAULT_MODEL)),
    messages: convertMessages(params.system, params.messages),
    stream: true,
  };
  var maxTokens = Number(params.maxTokens || setting('max_tokens', 0)) || 0;
  if (maxTokens > 0) body.max_tokens = maxTokens;
  if (params.tools && params.tools.length > 0) body.tools = convertTools(params.tools);

  var text = '';
  var calls = {};          // index → { id, name, args(JSON 文字列) }
  var order = [];
  var finishReason = null;
  var streamError = null;
  var rawBody = '';

  var r = app.net.stream(
    baseUrl() + '/chat/completions',
    { method: 'POST', headers: headers(), body: body, timeoutMs: 600000 },
    function (chunk) {
      if (chunk.data === undefined) {
        rawBody += chunk.text || '';
        return true;
      }
      var data = String(chunk.data || '').trim();
      if (!data || data === '[DONE]') return true;
      var ev = parseJsonSafe(data, null);
      if (!ev) return true;
      if (ev.error) {
        streamError = ev.error.message ? String(ev.error.message) : JSON.stringify(ev.error);
        return true;
      }
      var choice = ev.choices && ev.choices[0];
      if (!choice) return true;
      var delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content !== '') {
        text += delta.content;
        if (ctx && ctx.emit && ctx.emit({ type: 'text', text: delta.content }) === false) return false;
      }
      (delta.tool_calls || []).forEach(function (tc) {
        var idx = tc.index == null ? order.length : tc.index;
        if (!calls[idx]) {
          calls[idx] = { id: '', name: '', args: '' };
          order.push(idx);
        }
        if (tc.id) calls[idx].id = tc.id;
        if (tc.function && tc.function.name) calls[idx].name += tc.function.name;
        if (tc.function && tc.function.arguments) calls[idx].args += tc.function.arguments;
      });
      if (choice.finish_reason) finishReason = choice.finish_reason;
      return true;
    }
  );

  if (!r.ok) throw new Error(t('openaiProvider.httpError', { status: r.status, message: errorMessage(rawBody) }));
  if (streamError) throw new Error(t('openaiProvider.streamError', { message: streamError }));

  var toolCalls = order.map(function (idx) {
    var c = calls[idx];
    return { id: c.id || ('call_' + idx), name: c.name, args: parseJsonSafe(c.args || '{}', {}) };
  });
  var result = { text: text, toolCalls: toolCalls, stopReason: 'end' };
  if (toolCalls.length > 0 || finishReason === 'tool_calls') result.stopReason = 'tool_use';
  else if (finishReason === 'length') result.stopReason = 'max_tokens';
  else if (finishReason === 'content_filter') {
    result.stopReason = 'refusal';
    result.message = t('openaiProvider.refused');
  }
  if (r.aborted) result.stopReason = 'aborted';
  return result;
});
