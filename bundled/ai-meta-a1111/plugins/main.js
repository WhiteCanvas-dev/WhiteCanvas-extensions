// embedding 名からパスと拡張子を除いてファイル名のみにする（例: style\lazyneg → lazyneg）
function normalizeEmbeddingName(name) {
    var basename = name.replace(/.*[/\\]/, '');
    return basename.replace(/\.[^.]+$/, '');
}

// embedding:name → <embedding:name> に統一（パス・拡張子も除去）
function normalizeEmbeddings(text) {
    if (!text) return text;
    var flat = text.replace(/<embedding:([^\s,<>()\[\]]+)>/gi, 'embedding:$1');
    return flat.replace(/embedding:([^\s,<>()\[\]]+)/gi, function(_, name) {
        return '<embedding:' + normalizeEmbeddingName(name) + '>';
    });
}

// media-indexed Hook を受けて PNG ファイルの A1111 メタデータを抽出・保存する
app.hooks.register('media-indexed', function (payload) {
    if (payload.mediaType !== 'image') return;

    var media = app.media.get(payload.mediaId);
    if (!media) return;
    if (!media.filename.toLowerCase().endsWith('.png')) return;

    var promptChunk, parametersChunk;

    if (payload.isVirtual) {
        // バーチャル子: thumb_queue が抽出済みの pngChunks を使う（ZIP 再オープンなし）
        if (!payload.pngChunks) return;
        promptChunk = payload.pngChunks['prompt'] || null;
        parametersChunk = payload.pngChunks['parameters'] || null;
    } else {
        // 通常ファイル: ディスクから読む
        promptChunk = app.aiMeta.readChunk(payload.mediaId, 'prompt');
        if (!promptChunk) {
            parametersChunk = app.aiMeta.readChunk(payload.mediaId, 'parameters');
        }
    }

    // ComfyUI 画像（prompt チャンクあり）はスキップ — ai-meta-comfyui が処理する
    if (promptChunk) return;

    var text = parametersChunk;
    if (!text) return;

    var meta = parseA1111(text);
    if (!meta) return;

    // 元の生成サイズを保存
    // Hires fix あり → ファイル実寸 ÷ hires_upscale で逆算、なし → そのまま使用
    var fileWidth  = media.width  || null;
    var fileHeight = media.height || null;
    if (fileWidth && fileHeight) {
        var hiresUpscale = meta._hiresUpscale || 1;
        meta.width  = Math.round(fileWidth  / hiresUpscale);
        meta.height = Math.round(fileHeight / hiresUpscale);
    }
    if (meta._hiresUpscale > 1) {
        meta.hiresUpscale = meta._hiresUpscale;
    }
    delete meta._hiresUpscale;

    // TI hashes が無い場合はプロンプトから embedding を抽出（フォールバック）
    if (!meta.embeddingList) {
        var embText = (meta.positivePrompt || '') + ' ' + (meta.negativePrompt || '');
        var embPattern = /(?:<embedding:|embedding:)([^\s,<>()\[\]]+)/gi;
        var seen = {};
        var embEntries = [];
        var em;
        while ((em = embPattern.exec(embText)) !== null) {
            var embName = normalizeEmbeddingName(em[1].replace(/[.,;]+$/, ''));
            if (embName && !seen[embName]) {
                seen[embName] = true;
                embEntries.push({ name: embName });
            }
        }
        if (embEntries.length > 0) {
            meta.embeddingList = JSON.stringify(embEntries);
        }
    }

    // プロンプト内の embedding:name を <embedding:name> 形式に統一
    meta.positivePrompt = normalizeEmbeddings(meta.positivePrompt);
    meta.negativePrompt = normalizeEmbeddings(meta.negativePrompt);

    app.aiMeta.save(payload.mediaId, meta, 'a1111');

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
    app.metadata.set(payload.mediaId, 'panel', buildAiPromptHtml(meta, 'A1111'), { isHtml: true });

    console.log('[ai-meta-a1111] 抽出完了: ' + media.filename
        + (meta.modelName ? ' (' + meta.modelName + ')' : ''));
});

// ─────────────────────────────────────────────────────────────
// A1111 テキスト解析
// ─────────────────────────────────────────────────────────────

function parseA1111(text) {
    text = text.trim();

    var negIdx = text.indexOf('\nNegative prompt:');
    var stepsIdx = findParamsLine(text);

    var positiveSection, negativeRaw, paramsRaw;

    if (negIdx !== -1) {
        positiveSection = text.substring(0, negIdx).trim();
        if (stepsIdx !== -1 && stepsIdx > negIdx) {
            negativeRaw = text.substring(negIdx + '\nNegative prompt:'.length, stepsIdx).trim();
            paramsRaw = text.substring(stepsIdx).trim();
        } else {
            negativeRaw = text.substring(negIdx + '\nNegative prompt:'.length).trim();
            paramsRaw = null;
        }
    } else if (stepsIdx !== -1) {
        positiveSection = text.substring(0, stepsIdx).trim();
        negativeRaw = null;
        paramsRaw = text.substring(stepsIdx).trim();
    } else {
        return null;
    }

    if (!positiveSection) return null;

    var kv = paramsRaw ? splitKvSegments(paramsRaw) : {};

    var seed = null;
    if (kv['Seed'] !== undefined) {
        var s = parseInt(kv['Seed'], 10);
        if (!isNaN(s)) seed = s;
    }
    var steps = null;
    if (kv['Steps'] !== undefined) {
        var st = parseInt(kv['Steps'], 10);
        if (!isNaN(st)) steps = st;
    }
    var cfg = null;
    if (kv['CFG scale'] !== undefined) {
        var c = parseFloat(kv['CFG scale']);
        if (!isNaN(c)) cfg = c;
    }

    var loraList = parseLoraFromPrompt(positiveSection) || parseLoraHashes(kv['Lora hashes']);
    var embeddingList = parseTiHashes(kv['TI hashes']);

    var clipSkip = null;
    if (kv['Clip skip'] !== undefined) {
        var cs = parseInt(kv['Clip skip'], 10);
        if (!isNaN(cs)) clipSkip = cs;
    }

    // Hires upscale は呼び出し元でサイズ逆算に使うため一時フィールドとして返す
    var hiresUpscale = 1;
    if (kv['Hires upscale'] !== undefined) {
        var hu = parseFloat(kv['Hires upscale']);
        if (!isNaN(hu) && hu > 1) hiresUpscale = hu;
    }

    var hiresSteps = null;
    if (kv['Hires steps'] !== undefined) {
        var hs = parseInt(kv['Hires steps'], 10);
        if (!isNaN(hs)) hiresSteps = hs;
    }

    var hiresDenoising = null;
    if (kv['Denoising strength'] !== undefined) {
        var hd = parseFloat(kv['Denoising strength']);
        if (!isNaN(hd)) hiresDenoising = hd;
    }

    return {
        positivePrompt: positiveSection,
        negativePrompt: negativeRaw || null,
        modelName: kv['Model'] || null,
        modelHash: kv['Model hash'] || null,
        seed: seed,
        steps: steps,
        cfgScale: cfg,
        sampler: kv['Sampler'] || null,
        loraList: loraList,
        embeddingList: embeddingList,
        clipSkip: clipSkip,
        _hiresUpscale: hiresUpscale,
        hiresSteps: hiresSteps,
        hiresUpscaler: kv['Hires upscaler'] || null,
        hiresDenoising: hiresDenoising,
    };
}

// "Steps: 20, Sampler: ..." 形式の行の先頭インデックスを返す（なければ -1）
function findParamsLine(text) {
    var lines = text.split('\n');
    var offset = 0;
    for (var i = 0; i < lines.length; i++) {
        if (/^Steps:\s*\d+/.test(lines[i])) {
            return offset;
        }
        offset += lines[i].length + 1;
    }
    return -1;
}

// "Key: value, Key2: value2" を {Key: value, Key2: value2} に変換
function splitKvSegments(raw) {
    var result = {};
    var pattern = /([^,:"]+):\s*("(?:[^"\\]|\\.)*"|[^,]*)/g;
    var m;
    while ((m = pattern.exec(raw)) !== null) {
        var key = m[1].trim();
        var val = m[2].trim().replace(/^"|"$/g, '');
        if (key) result[key] = val;
    }
    return result;
}

// プロンプト内の <lora:name:weight> 記法から LoRA リストを生成（重み付き）
function parseLoraFromPrompt(promptText) {
    if (!promptText) return null;
    var entries = [];
    var pattern = /<lora:([^:>]+):([0-9.]+)>/g;
    var m;
    while ((m = pattern.exec(promptText)) !== null) {
        var name = normalizeLoraName(m[1].trim());
        var weight = parseFloat(m[2]);
        if (name && !isNaN(weight)) {
            entries.push({ name: name, weight: weight });
        }
    }
    return entries.length > 0 ? JSON.stringify(entries) : null;
}

// ComfyUI はパス + 拡張子付きで記録する（例: Illustrious\iris_v2.safetensors）
// パスと拡張子を除いてファイル名のみにする
function normalizeLoraName(name) {
    var basename = name.replace(/.*[/\\]/, '');
    return basename.replace(/\.[^.]+$/, '');
}

// "name: hash, name2: hash2" 形式の TI hashes を Embedding リスト JSON 配列文字列に変換
function parseTiHashes(raw) {
    if (!raw) return null;
    var entries = [];
    var parts = raw.split(',');
    for (var i = 0; i < parts.length; i++) {
        var pair = parts[i].trim();
        var colon = pair.indexOf(':');
        if (colon === -1) continue;
        var name = normalizeEmbeddingName(pair.substring(0, colon).trim());
        if (name) entries.push({ name: name });
    }
    return entries.length > 0 ? JSON.stringify(entries) : null;
}

// "name: hash, name2: hash2" 形式の Lora hashes を JSON 配列文字列に変換（フォールバック用）
function parseLoraHashes(raw) {
    if (!raw) return null;
    var entries = [];
    var parts = raw.split(',');
    for (var i = 0; i < parts.length; i++) {
        var pair = parts[i].trim();
        var colon = pair.indexOf(':');
        if (colon === -1) continue;
        var name = pair.substring(0, colon).trim();
        if (name) entries.push({ name: name, weight: 1.0 });
    }
    return entries.length > 0 ? JSON.stringify(entries) : null;
}

// ─────────────────────────────────────────────────────────────
// メタデータパネル表示用 HTML 生成
// （旧: コア MetadataPanel.vue に直書きされていた UI をここに移植したもの。
//   ext_panels（app.metadata.set + isHtml:true）経由でコアの汎用機構に渡すだけで、
//   コア側は namespace・is_html を見て素通しするだけ）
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
// バックスラッシュでエスケープされた括弧は、A1111 の重み構文ではなくただの文字なので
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
