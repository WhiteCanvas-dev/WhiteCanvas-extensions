// ─────────────────────────────────────────────────────────────
// ComfyUI の prompt JSON（ノードグラフ）の解析
// （T104 でコア Rust（ai_meta.rs parse_comfyui_json）から移植。通常 Extension の固有処理を
//   コアに持たない原則に合わせた。戻り値のキーはコアの AiPromptMeta と同じ camelCase）
// ─────────────────────────────────────────────────────────────

// KSampler の positive / negative 参照 [nodeId, slot] を辿って CLIPTextEncode の text に到達する。
// 途中の Conditioning 系ノードは clip → conditioning の順で上流を辿る。
function resolveClipText(nodes, refVal) {
    if (!Array.isArray(refVal) || refVal.length === 0) return null;
    var nodeId = refVal[0];
    if (typeof nodeId === 'number') nodeId = String(nodeId);
    if (typeof nodeId !== 'string') return null;
    var node = nodes[nodeId];
    if (!node) return null;
    var inputs = node['inputs'] || {};
    if (node['class_type'] === 'CLIPTextEncode') {
        return typeof inputs['text'] === 'string' ? inputs['text'].trim() : null;
    }
    if (inputs['clip'] !== undefined) {
        var viaClip = resolveClipText(nodes, inputs['clip']);
        if (viaClip !== null) return viaClip;
    }
    if (inputs['conditioning'] !== undefined) {
        return resolveClipText(nodes, inputs['conditioning']);
    }
    return null;
}

function fileStem(name) {
    var base = String(name).replace(/.*[/\\]/, '');
    return base.replace(/\.[^.]+$/, '');
}

// ComfyUI の prompt JSON 文字列を解析して AiPromptMeta 形式のオブジェクトを返す。
// KSampler が無い・ポジティブプロンプトが空なら null（ComfyUI 形式ではないと判断）。
function parseComfyuiJson(jsonText) {
    var nodes;
    try { nodes = JSON.parse(jsonText); } catch (e) { return null; }
    if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) return null;

    var ksampler = null;
    var modelName = null;
    var loras = [];
    var clipSkip = null;

    for (var id in nodes) {
        var node = nodes[id];
        if (!node || typeof node !== 'object') continue;
        var ct = node['class_type'] || '';
        var inp = node['inputs'] || {};
        if (ct === 'KSampler' || ct === 'KSamplerAdvanced') {
            if (ksampler === null) ksampler = node;
        } else if (ct === 'CheckpointLoaderSimple' || ct === 'CheckpointLoader') {
            if (modelName === null && typeof inp['ckpt_name'] === 'string') {
                modelName = fileStem(inp['ckpt_name']);
            }
        } else if (ct === 'LoraLoader' || ct === 'LoraLoaderModelOnly') {
            var loraName = typeof inp['lora_name'] === 'string' ? inp['lora_name'] : '';
            if (loraName) {
                var weight = typeof inp['strength_model'] === 'number' ? inp['strength_model'] : 1.0;
                loras.push({ name: loraName, weight: weight });
            }
        } else if (ct === 'CLIPSetLastLayer') {
            // stop_at_clip_layer は負値（例: -2 → clip_skip 2）
            if (typeof inp['stop_at_clip_layer'] === 'number') {
                clipSkip = Math.abs(Math.trunc(inp['stop_at_clip_layer']));
            }
        }
    }

    if (ksampler === null) return null;
    var inputs = ksampler['inputs'] || {};
    var positive = resolveClipText(nodes, inputs['positive']);
    var negative = resolveClipText(nodes, inputs['negative']);
    if (!positive || positive.trim() === '') return null;

    var seed = null;
    if (typeof inputs['seed'] === 'number') seed = inputs['seed'];
    else if (typeof inputs['noise_seed'] === 'number') seed = inputs['noise_seed'];

    return {
        positivePrompt: positive,
        negativePrompt: negative,
        modelName: modelName,
        modelHash: null,
        seed: seed,
        steps: typeof inputs['steps'] === 'number' ? inputs['steps'] : null,
        cfgScale: typeof inputs['cfg'] === 'number' ? inputs['cfg'] : null,
        sampler: typeof inputs['sampler_name'] === 'string' ? inputs['sampler_name'] : null,
        loraList: loras.length > 0 ? JSON.stringify(loras) : null,
        embeddingList: null,
        clipSkip: clipSkip,
        width: null,
        height: null,
        hiresUpscale: null,
        hiresSteps: null,
        hiresUpscaler: null,
        hiresDenoising: null,
    };
}

// ComfyUI ワークフロー JSON から Hires fix 相当の情報を抽出する
// LatentUpscaleBy.scale_by → hires_upscale
// UpscaleModelLoader.model_name → hires_upscaler
// KSampler(denoise < 1.0) → hires_denoising / hires_steps
function extractHiresInfo(workflowJson) {
    var nodes;
    try { nodes = JSON.parse(workflowJson); } catch(e) { return {}; }

    var hiresUpscale   = null;
    var hiresUpscaler  = null;
    var hiresDenoising = null;
    var hiresSteps     = null;

    for (var id in nodes) {
        var node = nodes[id];
        var ct = node['class_type'];
        var inp = node['inputs'] || {};
        if (ct === 'LatentUpscaleBy') {
            var sb = inp['scale_by'];
            if (typeof sb === 'number' && sb > 1) hiresUpscale = sb;
        }
        if (ct === 'UpscaleModelLoader') {
            var mn = inp['model_name'];
            if (mn) hiresUpscaler = mn;
        }
        if ((ct === 'KSampler' || ct === 'KSamplerAdvanced') && hiresDenoising === null) {
            var dn = inp['denoise'];
            if (typeof dn === 'number' && dn > 0 && dn < 1.0) {
                hiresDenoising = dn;
                hiresSteps = inp['steps'] || null;
            }
        }
    }
    return {
        hiresUpscale:   hiresUpscale,
        hiresUpscaler:  hiresUpscaler,
        hiresDenoising: hiresDenoising,
        hiresSteps:     hiresSteps,
    };
}

// embedding:name → <embedding:name> に統一（両形式が混在する場合に正規化）
function normalizeEmbeddings(text) {
    if (!text) return text;
    // まず <embedding:name> をフラットな embedding:name に戻す
    var flat = text.replace(/<embedding:([^\s,<>()\[\]]+)>/gi, 'embedding:$1');
    // 全て <embedding:name> 形式に統一
    return flat.replace(/embedding:([^\s,<>()\[\]]+)/gi, '<embedding:$1>');
}

// media-indexed Hook を受けて PNG ファイルの ComfyUI メタデータを抽出・保存する
app.hooks.register('media-indexed', function (payload) {
    if (payload.mediaType !== 'image') return;

    var media = app.media.get(payload.mediaId);
    if (!media) return;
    if (!media.filename.toLowerCase().endsWith('.png')) return;

    var meta;
    var rawJson;

    if (payload.isVirtual) {
        // バーチャル子: pngChunks から prompt チャンクを取得してパース
        if (!payload.pngChunks || !payload.pngChunks['prompt']) return;
        rawJson = payload.pngChunks['prompt'];
    } else {
        // 通常ファイル: ディスクから prompt チャンクを読む（コアの汎用 API）
        rawJson = app.aiMeta.readChunk(payload.mediaId, 'prompt');
    }
    meta = rawJson ? parseComfyuiJson(rawJson) : null;

    if (!meta) return;

    // ComfyUI の LoRA 名はパス + 拡張子付き（例: Illustrious\iris_v2.safetensors）
    // パスと拡張子を除いてファイル名のみにする
    if (meta.loraList) {
        var loras = JSON.parse(meta.loraList);
        loras = loras.map(function(l) {
            var basename = l.name.replace(/.*[/\\]/, '');
            return { name: basename.replace(/\.[^.]+$/, ''), weight: l.weight };
        });
        meta.loraList = JSON.stringify(loras);
    }

    // ポジティブ・ネガティブプロンプト内の embedding:name を抽出し、テキストからは除去する
    // <embedding:name> 形式と embedding:name 形式の両方に対応
    var embText = (meta.positivePrompt || '') + ' ' + (meta.negativePrompt || '');
    var embPattern = /(?:<embedding:|embedding:)([^\s,<>()\[\]]+)/gi;
    var seen = {};
    var embEntries = [];
    var em;
    while ((em = embPattern.exec(embText)) !== null) {
        var embName = em[1].replace(/[.,;]+$/, '');
        if (embName && !seen[embName]) {
            seen[embName] = true;
            embEntries.push({ name: embName });
        }
    }
    if (embEntries.length > 0) {
        meta.embeddingList = JSON.stringify(embEntries);
        meta.positivePrompt = normalizeEmbeddings(meta.positivePrompt);
        meta.negativePrompt = normalizeEmbeddings(meta.negativePrompt);
    }

    // Hires fix 情報を抽出してメタに追加
    var hires = extractHiresInfo(rawJson);
    if (hires.hiresUpscale   !== null) meta.hiresUpscale   = hires.hiresUpscale;
    if (hires.hiresUpscaler  !== null) meta.hiresUpscaler  = hires.hiresUpscaler;
    if (hires.hiresDenoising !== null) meta.hiresDenoising = hires.hiresDenoising;
    if (hires.hiresSteps     !== null) meta.hiresSteps     = hires.hiresSteps;

    // サイズ: Hires あり → 元サイズを逆算、なし → ファイル実寸
    var fileWidth  = media.width  || null;
    var fileHeight = media.height || null;
    if (fileWidth && fileHeight) {
        var upscale = hires.hiresUpscale || 1;
        meta.width  = Math.round(fileWidth  / upscale);
        meta.height = Math.round(fileHeight / upscale);
    }

    app.aiMeta.save(payload.mediaId, meta, 'comfyui');

    app.search.setPrompt(
        payload.mediaId,
        meta.positivePrompt || '',
        meta.negativePrompt || ''
    );

    // メタデータパネルへの表示は ext_panels（is_html）経由で自分自身が担う。
    // コア（MetadataPanel.vue）は AI プロンプト専用の UI/スキーマを一切持たない。
    // HTML は常に同じ構造（折りたたみ用の details も含む）で生成する。
    // 「長文プロンプトを折りたたみ表示」設定の on/off はコアが自動注入する
    // data-ext-setting-collapse_prompt 属性 + CSS だけで切り替わるため、
    // ここで設定値を読んで HTML を出し分ける必要はない（spec-08.md §8.3c 参照）。
    app.metadata.set(payload.mediaId, 'panel', buildAiPromptHtml(meta, 'ComfyUI'), { isHtml: true });

    console.log('[ai-meta-comfyui] 抽出完了: ' + media.filename
        + (meta.modelName ? ' (' + meta.modelName + ')' : ''));
});

// ─────────────────────────────────────────────────────────────
// メタデータパネル表示用 HTML 生成
// （旧: コア MetadataPanel.vue に直書きされていた UI をここに移植したもの。
//   ext_panels（app.metadata.set + isHtml:true）経由でコアの汎用機構に渡すだけで、
//   コア側は namespace・is_html を見て素通しするだけ。ai-meta-a1111 と同一実装
//   だが、Extension 間の共有モジュール機構が無いためそれぞれ独立に持つ）
// ─────────────────────────────────────────────────────────────

var PROMPT_COLLAPSE_THRESHOLD = 280;
var PROMPT_TAG_VISIBLE_COUNT = 10; // 折りたたみ時に常に表示するタグの個数（だいたい2行分の目安）

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

function fmtWeight(w) {
    return parseFloat(w.toFixed(3)).toString();
}

var COPY_ICON_SVG =
    '<svg class="icon-copy" width="13" height="13" viewBox="0 0 13 13" fill="none">' +
        '<rect x="4.5" y="1.5" width="7" height="9" rx="1" stroke="currentColor" stroke-width="1.2"/>' +
        '<path d="M4.5 3.5H2.5a1 1 0 00-1 1v7a1 1 0 001 1h7a1 1 0 001-1v-2" stroke="currentColor" stroke-width="1.2"/>' +
    '</svg>' +
    '<svg class="icon-check" width="13" height="13" viewBox="0 0 13 13" fill="none">' +
        '<path d="M2 7l3 3 6-6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

// data-copy-text を持つ要素のクリックはコア（MetadataPanel.vue の onExtHtmlClick）が
// 汎用的にクリップボードコピー + アイコン切替を処理する（Extension 側に navigator が無いため）
function copyButtonHtml(extraClass, text, tooltip) {
    return '<button class="ai-copy-btn ' + extraClass + '" data-copy-text="' + escapeHtml(text) +
        '" data-tooltip="' + escapeHtml(tooltip) + '" data-copied-tooltip="Copied!">' + COPY_ICON_SVG + '</button>';
}

function buildResourcesHtml(meta) {
    var items = [];
    if (meta.modelName) {
        items.push({ name: meta.modelName, type: 'CHECKPOINT', hash: meta.modelHash ? meta.modelHash.slice(0, 8) : null });
    }
    var loras = [];
    try { loras = meta.loraList ? JSON.parse(meta.loraList) : []; } catch (e) { loras = []; }
    for (var i = 0; i < loras.length; i++) {
        items.push({ name: loras[i].name, type: 'LORA', weight: loras[i].weight });
    }
    var embeddings = [];
    try { embeddings = meta.embeddingList ? JSON.parse(meta.embeddingList) : []; } catch (e) { embeddings = []; }
    for (var j = 0; j < embeddings.length; j++) {
        var e = embeddings[j];
        items.push({ name: typeof e === 'string' ? e : e.name, type: 'EMBEDDING' });
    }
    if (items.length === 0) return '';

    function rowHtml(res) {
        var typeClass = res.type === 'LORA' ? 'ai-resource-row__type--lora'
            : res.type === 'EMBEDDING' ? 'ai-resource-row__type--emb' : 'ai-resource-row__type--ckpt';
        var typeLabel = res.type === 'EMBEDDING' ? 'EMBED' : res.type;
        return '<li class="ai-resource-row">' +
            '<span class="ai-resource-row__name" title="' + escapeHtml(res.name) + '">' + escapeHtml(res.name) + '</span>' +
            '<span class="ai-resource-row__right">' +
                (res.hash ? '<span class="ai-resource-row__hash">' + escapeHtml(res.hash) + '</span>' : '') +
                '<span class="ai-resource-row__type ' + typeClass + '">' + typeLabel + '</span>' +
                (res.weight !== undefined ? '<span class="ai-resource-row__weight">' + fmtWeight(res.weight) + '</span>' : '') +
            '</span></li>';
    }

    var first = items.slice(0, 4).map(rowHtml).join('');
    var rest = items.slice(4);
    var html = '<div class="ai-resources"><p class="ai-block-title">Resources</p><ul class="ai-resource-list">' + first + '</ul>';
    if (rest.length > 0) {
        html += '<details class="ai-resource-collapse"><summary class="ai-show-toggle">' +
            '<span class="label-closed">Show more</span><span class="label-open">Show less</span>' +
            '</summary><ul class="ai-resource-list">' + rest.map(rowHtml).join('') + '</ul></details>';
    }
    return html + '</div>';
}

// カンマ区切りのプロンプトをタグ単位の配列に分解する（重み付け記法 (word:1.2) 等はタグ内にそのまま残す）
function splitPromptTags(text) {
    return text.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
}

var promptTagsToggleSeq = 0;

// tag 内の「エスケープされていない」( ) の個数を数える。
// "artoria pendragon \(lancer\) \(fate\)" のようにキャラクター名の一部として
// バックスラッシュでエスケープされた括弧は、A1111/ComfyUI の重み構文ではなくただの文字なので
// カウント対象から除外する（\ の直後の 1 文字は常にスキップする）
function countUnescapedParens(tag) {
    var opens = 0, closes = 0;
    for (var i = 0; i < tag.length; i++) {
        if (tag[i] === '\\') { i++; continue; }
        if (tag[i] === '(') opens++;
        else if (tag[i] === ')') closes++;
    }
    return { opens: opens, closes: closes };
}

// カンマ分割された括弧グループ（例: "(obese, boy, black hair)" → 3 タグに分かれる）を、
// 開き括弧から閉じ括弧までの深さを追跡してまとめて "weighted" 扱いにする。
// <lora:...> / <embedding:...> は単一タグ内で完結するため単純な indexOf 判定のままでよい。
// 実際の重み構文を含まず \( \) （エスケープされた括弧）だけを含むタグは "escaped" にする。
function buildTagClassList(tags) {
    var depth = 0;
    return tags.map(function (tag) {
        if (tag.indexOf('<') !== -1) return 'lora';
        var counts = countUnescapedParens(tag);
        var weighted = depth > 0 || counts.opens > 0;
        depth = Math.max(0, depth + counts.opens - counts.closes);
        if (weighted) return 'weighted';
        if (/\\[()]/.test(tag)) return 'escaped';
        return '';
    });
}

// () 重み構文・複数タグにまたがる括弧グループの括弧記号と重み数値（:1.4 等）を
// <span> でマークアップする。コア側 CSS が data-ext-setting-show_paren_weight="false" の
// ときにこれらの span を非表示にし、強調色も通常のバッジ色に戻す。
// \( \) のようにエスケープされた括弧はただの文字として素通しし、強調・マークアップの対象にしない。
// 括弧・重みが無いタグにも安全に使えるよう常にこの関数を通す。
function markupParenTag(tag) {
    var result = '';
    var i = 0;
    while (i < tag.length) {
        var ch = tag[i];
        if (ch === '\\' && (tag[i + 1] === '(' || tag[i + 1] === ')')) {
            result += escapeHtml(ch + tag[i + 1]);
            i += 2;
            continue;
        }
        if (ch === ':') {
            var m = tag.slice(i).match(/^:[\d.]+/);
            var afterWeight = m ? tag.slice(i + m[0].length) : null;
            // 直後が文字列終端、または非エスケープの ")" 列だけなら重み表記とみなす
            if (m && (afterWeight === '' || /^\)+$/.test(afterWeight))) {
                result += '<span class="ai-prompt-tag__weight">' + escapeHtml(m[0]) + '</span>';
                i += m[0].length;
                continue;
            }
        }
        if (ch === '(' || ch === ')') {
            result += '<span class="ai-prompt-tag__bracket">' + ch + '</span>';
            i++;
            continue;
        }
        result += escapeHtml(ch);
        i++;
    }
    return result;
}

// <lora:...:0.8> / <embedding:...> の末尾の重み（:0.8 等）だけを <span> でマークアップする。
// コア側 CSS が data-ext-setting-show_lora_weight="false" のときにこの span のみ非表示にする
// （< > 自体と強調色は維持する）
function markupLoraTag(tag) {
    var html = escapeHtml(tag);
    return html.replace(/(:[\d.]+)(&gt;)$/, function (_, weight, close) {
        return '<span class="ai-prompt-tag__weight">' + weight + '</span>' + close;
    });
}

// Structured Data タブ用: タグごとにバッジ化する。クリックでそのタグ単体をコピーできる
// （data-copy-text はコア側 onExtHtmlClick が汎用的に処理する）。
// 長文の場合は checkbox hack で「最初の PROMPT_TAG_VISIBLE_COUNT 個」→「残りのタグ」→
// 「Show more/Show less」の順に DOM を並べる。最初のタグ一覧・残りのタグの div・
// トグルラベルの 3 つを同じ checkbox の label にすることで、どこをクリックしても開閉でき、
// かつ Show less は常に一番下（DOM 順そのまま）に来る。
// max-height によるクランプはタグの行の途中で切れて次の行の上端が見切れてしまうため使わない。
// 折りたたみ表示の on/off はコアが自動注入する data-ext-setting-collapse_prompt 属性 + CSS で
// 切り替わる（HTML 構造は常に同じ。spec-08.md §8.3c）
function buildPromptTagsHtml(text) {
    if (!text) return '<div class="ai-prompt-tags"></div>';
    var tags = splitPromptTags(text);
    var classes = buildTagClassList(tags);
    function tagHtml(i) {
        var tag = tags[i];
        var clsName = classes[i];
        var cls = clsName === 'lora' ? ' ai-prompt-tag--lora'
            : clsName === 'weighted' ? ' ai-prompt-tag--weighted'
            : clsName === 'escaped' ? ' ai-prompt-tag--escaped' : '';
        var displayHtml = clsName === 'lora' ? markupLoraTag(tag)
            : clsName === 'weighted' ? markupParenTag(tag) : escapeHtml(tag);
        return '<span class="ai-prompt-tag' + cls + '" data-copy-text="' + escapeHtml(tag) +
            '" data-tooltip="Copy" data-copied-tooltip="Copied!">' + displayHtml + '</span>';
    }
    function renderRange(start, end) {
        var html = '';
        for (var i = start; i < end; i++) html += tagHtml(i);
        return html;
    }
    if (text.length > PROMPT_COLLAPSE_THRESHOLD && tags.length > PROMPT_TAG_VISIBLE_COUNT) {
        var uid = 'ai-prompt-tags-toggle-' + (promptTagsToggleSeq++);
        var first = renderRange(0, PROMPT_TAG_VISIBLE_COUNT);
        var rest = renderRange(PROMPT_TAG_VISIBLE_COUNT, tags.length);
        // タグ本体（data-copy-text）をクリックした場合はコア側 onExtHtmlClick が
        // preventDefault() するため、コピーのみ実行され開閉はキャンセルされる
        return '<input type="checkbox" class="ai-prompt-tags-toggle-cb" id="' + uid + '" hidden>' +
            '<label class="ai-prompt-tags" for="' + uid + '">' + first + '</label>' +
            '<div class="ai-prompt-tags ai-prompt-tags--rest">' + rest + '</div>' +
            '<label class="ai-prompt-tags-toggle" for="' + uid + '">' +
                '<span class="label-closed">Show more</span><span class="label-open">Show less</span>' +
            '</label>';
    }
    return '<div class="ai-prompt-tags">' + renderRange(0, tags.length) + '</div>';
}

// Source Text タブ用: 生テキストのまま表示。長文は details/summary で包んでおく（クランプの on/off は CSS 側）
function buildPromptSourceHtml(text) {
    if (!text) return '';
    return (text.length > PROMPT_COLLAPSE_THRESHOLD)
        ? '<details class="ai-prompt-collapse"><summary class="ai-prompt-block__text">' + escapeHtml(text) + '</summary></details>'
        : '<p class="ai-prompt-block__text">' + escapeHtml(text) + '</p>';
}

function buildPromptBlockHtml(title, text, bodyHtml) {
    if (!text) return '';
    return '<div class="ai-prompt-block">' +
        '<div class="ai-prompt-block__header">' +
            '<span class="ai-prompt-block__title">' + title + '</span>' +
            copyButtonHtml('ai-prompt-block__copy-btn', text, 'Copy') +
        '</div>' + bodyHtml + '</div>';
}

var promptTabsSeq = 0;

// Structured Data ⇔ Source Text の切替はパネル全体で共有する 1 組のタブとして持つ。
// checkbox hack（非表示 radio + label + CSS 兄弟セレクタ）で切り替える。
// QuickJS 側にはイベントリスナーを張れないため、コア側 CSS（MetadataPanel.vue 等）だけで完結させる。
function buildPromptTabsHtml(meta) {
    if (!meta.positivePrompt && !meta.negativePrompt) return '';
    var uid = 'ai-prompt-tabs-' + (promptTabsSeq++);
    var structId = uid + '-struct';
    var sourceId = uid + '-source';

    var structHtml =
        buildPromptBlockHtml('Prompt', meta.positivePrompt, buildPromptTagsHtml(meta.positivePrompt)) +
        buildPromptBlockHtml('Negative prompt', meta.negativePrompt, buildPromptTagsHtml(meta.negativePrompt));
    var sourceHtml =
        buildPromptBlockHtml('Prompt', meta.positivePrompt, buildPromptSourceHtml(meta.positivePrompt)) +
        buildPromptBlockHtml('Negative prompt', meta.negativePrompt, buildPromptSourceHtml(meta.negativePrompt));

    return '<div class="ai-prompt-tabs">' +
        '<input type="radio" name="' + uid + '" id="' + structId + '" class="ai-prompt-tab-radio ai-prompt-tab-radio--struct" checked hidden>' +
        '<input type="radio" name="' + uid + '" id="' + sourceId + '" class="ai-prompt-tab-radio ai-prompt-tab-radio--source" hidden>' +
        '<div class="ai-prompt-tabbar">' +
            '<label class="ai-prompt-tab ai-prompt-tab--struct" for="' + structId + '">Structured Data</label>' +
            '<label class="ai-prompt-tab ai-prompt-tab--source" for="' + sourceId + '">Source Text</label>' +
        '</div>' +
        '<div class="ai-prompt-tabpanel ai-prompt-tabpanel--struct">' + structHtml + '</div>' +
        '<div class="ai-prompt-tabpanel ai-prompt-tabpanel--source">' + sourceHtml + '</div>' +
    '</div>';
}

function buildCopyAllText(meta) {
    var parts = [];
    if (meta.positivePrompt) parts.push(meta.positivePrompt);
    if (meta.negativePrompt) parts.push('Negative prompt: ' + meta.negativePrompt);
    var params = [];
    if (meta.steps !== null && meta.steps !== undefined) params.push('Steps: ' + meta.steps);
    if (meta.cfgScale !== null && meta.cfgScale !== undefined) params.push('CFG scale: ' + meta.cfgScale);
    if (meta.sampler) params.push('Sampler: ' + meta.sampler);
    if (meta.seed !== null && meta.seed !== undefined) params.push('Seed: ' + meta.seed);
    if (meta.modelName) params.push('Model: ' + meta.modelName);
    if (meta.modelHash) params.push('Model hash: ' + meta.modelHash);
    if (meta.width !== null && meta.width !== undefined) params.push('width: ' + meta.width);
    if (meta.height !== null && meta.height !== undefined) params.push('height: ' + meta.height);
    if (meta.hiresUpscale !== null && meta.hiresUpscale !== undefined) params.push('Hires upscale: ' + meta.hiresUpscale);
    if (meta.hiresSteps !== null && meta.hiresSteps !== undefined) params.push('Hires steps: ' + meta.hiresSteps);
    if (meta.hiresUpscaler) params.push('Hires upscaler: ' + meta.hiresUpscaler);
    if (meta.hiresDenoising !== null && meta.hiresDenoising !== undefined) params.push('Denoising strength: ' + meta.hiresDenoising);
    if (meta.clipSkip !== null && meta.clipSkip !== undefined) params.push('Clip skip: ' + meta.clipSkip);
    if (params.length > 0) parts.push(params.join(', '));
    return parts.join('\n');
}

function buildAiPromptHtml(meta, generator) {
    // CSS は manifest の panelStyle（panel.css）でコアが描画時に当てる（T159）。HTML に <style> を埋め込むと
    // メディアごとに DB へ保存され、CSS を直しても再スキャンするまで古いままになるため
    var html = '<div class="meta-section__body--prompt">';
    html += '<div class="ai-generator"><span class="ai-generator__badge">' + escapeHtml(generator) + '</span>' +
        copyButtonHtml('ai-generator__copy-all', buildCopyAllText(meta), 'Copy all') + '</div>';
    html += buildResourcesHtml(meta);

    var badges = [];
    if (meta.width !== null && meta.width !== undefined && meta.height !== null && meta.height !== undefined) {
        badges.push(meta.width + ' × ' + meta.height);
    }
    if (meta.hiresUpscale !== null && meta.hiresUpscale !== undefined) badges.push('HIRES ×' + meta.hiresUpscale);
    if (meta.hiresSteps !== null && meta.hiresSteps !== undefined) badges.push('HIRES STEPS: ' + meta.hiresSteps);
    if (meta.hiresDenoising !== null && meta.hiresDenoising !== undefined) badges.push('DENOISING: ' + meta.hiresDenoising);
    if (meta.hiresUpscaler) badges.push(escapeHtml(meta.hiresUpscaler));
    if (meta.cfgScale !== null && meta.cfgScale !== undefined) badges.push('CFG SCALE: ' + meta.cfgScale);
    if (meta.steps !== null && meta.steps !== undefined) badges.push('STEPS: ' + meta.steps);
    if (meta.clipSkip !== null && meta.clipSkip !== undefined) badges.push('CLIP SKIP: ' + meta.clipSkip);
    if (meta.sampler) badges.push('SAMPLER: ' + escapeHtml(meta.sampler));
    if (meta.seed !== null && meta.seed !== undefined) badges.push('SEED: ' + meta.seed);
    if (badges.length > 0) {
        html += '<div class="ai-other-meta"><p class="ai-block-title">Metadata</p><div class="ai-other-meta__badges">' +
            badges.map(function (b) { return '<span class="ai-meta-pill">' + b + '</span>'; }).join('') +
            '</div></div>';
    }

    html += buildPromptTabsHtml(meta);
    return html + '</div>';
}
