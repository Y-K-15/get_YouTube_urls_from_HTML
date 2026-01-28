const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const htmlInput = document.getElementById('html-input');
const extractBtn = document.getElementById('extract-btn');
const clearBtn = document.getElementById('clear-btn');
const scopeMainOnly = document.getElementById('scope-main-only');
const output = document.getElementById('output');
const status = document.getElementById('status');
const copyBtn = document.getElementById('copy-btn');
const logicDisplay = document.getElementById('logic-display');
const logicExplanation = document.getElementById('logic-explanation');

// YouTube動画IDの抽出ロジック（誤検出を減らすため「動画URL/相対URL/videoId」に限定）
const ytRegexes = [
    // 通常URL: watch / embed / shorts / live など
    /(?:https?:\/\/)?(?:www\.)?(?:m\.)?(?:youtube\.com|youtube-nocookie\.com)\/(?:watch\?(?:[^\s"'<>]*?&)?v=|embed\/|v\/|shorts\/|live\/)([a-zA-Z0-9_-]{11})/g,
    // 短縮URL
    /(?:https?:\/\/)?(?:www\.)?youtu\.be\/([a-zA-Z0-9_-]{11})/g,
    // YouTubeページなどの相対URL
    /\/(?:watch\?(?:[^\s"'<>]*?&)?v=|embed\/|v\/|shorts\/|live\/)([a-zA-Z0-9_-]{11})/g,
    // YouTubeのJSONデータ（例: "videoId":"XXXXXXXXXXX"）
    /"videoId":"([a-zA-Z0-9_-]{11})"/g,
];

// 自然言語での説明
const explanationText = "YouTubeのHTMLは構造やデータの持ち方が変わりやすく、無限スクロール後の追加分が ytInitialData に載らないこともあります。そこで『DOMの動画リンクを最優先』し、DOMが取れない場合のみ scope内テキスト → ytInitialData → 全体テキストの順でフォールバックします。貼り付け/保存HTMLの差（&amp; や \\u0026 などのエスケープ）も正規化します。オプションで主要コンテンツだけ（main/role=main/ytd-app等）を対象にできます。見つかったIDは標準URL（watch?v=...）に統一して出力します。";

// UIにロジックと説明を表示
logicDisplay.textContent = [
    "抽出の優先順:",
    "1) DOM の a[href]（動画カード内）",
    "2) scope内テキスト（main/role=main/ytd-app等）",
    "3) ytInitialData(JSON) の videoId",
    "4) 全体テキスト（フォールバック）",
    "",
    "正規表現:",
    ...ytRegexes.map(r => `   ${r}`),
].join('\n');
logicExplanation.textContent = explanationText;

function normalizeInput(text) {
    if (!text) return "";
    return text
        // HTMLエンティティ
        .replace(/&amp;/gi, "&")
        .replace(/&#38;/g, "&")
        .replace(/&#x26;/gi, "&")
        // JSON/JSのUnicodeエスケープ（主にYouTubeのHTMLでよく出る）
        .replace(/\\\\u0026/gi, "&")
        .replace(/\\u0026/gi, "&")
        .replace(/\\\\u002F/gi, "/")
        .replace(/\\u002F/gi, "/")
        .replace(/\\\\u003F/gi, "?")
        .replace(/\\u003F/gi, "?")
        .replace(/\\\\u003D/gi, "=")
        .replace(/\\u003D/gi, "=")
        // \/ や \\/ のようなスラッシュエスケープ
        .replace(/\\\\\//g, "/")
        .replace(/\\\//g, "/");
}

function isValidVideoId(id) {
    return typeof id === "string" && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

function idsToUrls(ids) {
    return ids.map(id => `https://www.youtube.com/watch?v=${id}`);
}

function dedupeAndSort(ids) {
    return [...new Set(ids)].filter(isValidVideoId).sort();
}

function extractVideoIdsFromText(text) {
    if (!text) return [];

    const ids = [];
    for (const regex of ytRegexes) {
        regex.lastIndex = 0;
        for (const match of text.matchAll(regex)) {
            ids.push(match[1]);
        }
    }

    return dedupeAndSort(ids);
}

function extractBalancedJson(text, startIndex) {
    const openChar = text[startIndex];
    if (openChar !== "{" && openChar !== "[") return null;
    const stack = [];
    let inString = false;
    let stringQuote = "";
    let isEscaped = false;

    for (let i = startIndex; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (isEscaped) {
                isEscaped = false;
                continue;
            }
            if (ch === "\\") {
                isEscaped = true;
                continue;
            }
            if (ch === stringQuote) {
                inString = false;
                stringQuote = "";
            }
            continue;
        }

        if (ch === "\"" || ch === "'") {
            inString = true;
            stringQuote = ch;
            continue;
        }

        if (ch === "{" || ch === "[") {
            stack.push(ch);
            continue;
        }

        if (ch === "}" || ch === "]") {
            const open = stack.pop();
            const isPair = (open === "{" && ch === "}") || (open === "[" && ch === "]");
            if (!isPair) return null;
            if (stack.length === 0) return text.slice(startIndex, i + 1);
        }
    }

    return null;
}

function extractJsonAssignment(normalizedText, varNames) {
    const markers = varNames.flatMap(name => [
        `var ${name} =`,
        `let ${name} =`,
        `const ${name} =`,
        `${name} =`,
        `window.${name} =`,
        `window[\"${name}\"] =`,
        `window['${name}'] =`,
    ]);

    for (const marker of markers) {
        const index = normalizedText.indexOf(marker);
        if (index === -1) continue;
        let cursor = index + marker.length;
        while (cursor < normalizedText.length && /\s/.test(normalizedText[cursor])) cursor++;
        const startChar = normalizedText[cursor];
        if (startChar !== "{" && startChar !== "[") continue;
        const jsonText = extractBalancedJson(normalizedText, cursor);
        if (!jsonText) continue;
        return jsonText;
    }
    return null;
}

function collectVideoIdsRecursive(node, idsSet) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
        for (const item of node) collectVideoIdsRecursive(item, idsSet);
        return;
    }

    const videoId = node.videoId;
    if (isValidVideoId(videoId)) idsSet.add(videoId);

    for (const value of Object.values(node)) {
        collectVideoIdsRecursive(value, idsSet);
    }
}

function extractVideoIdsFromYtInitialData(text) {
    const jsonText = extractJsonAssignment(text, ["ytInitialData", "ytdInitialData"]);
    if (!jsonText) return [];
    try {
        const data = JSON.parse(jsonText);
        const idsSet = new Set();
        collectVideoIdsRecursive(data, idsSet);
        return [...idsSet].sort();
    } catch {
        return [];
    }
}

function getScopeRoot(doc) {
    if (!scopeMainOnly?.checked) {
        return { root: doc, scopeNote: "" };
    }

    const candidates = [
        { selector: "main", label: "main" },
        { selector: "[role=\"main\"]", label: "role=main" },
        { selector: "ytd-browse", label: "ytd-browse" },
        { selector: "ytd-app", label: "ytd-app" },
    ];

    for (const { selector, label } of candidates) {
        const el = doc.querySelector(selector);
        if (!el) continue;
        const html = el.innerHTML || "";
        if (html.trim().length === 0) continue;
        return { root: el, scopeNote: `（${label}のみ）` };
    }

    return { root: doc, scopeNote: "（主要要素が見つからないので全体）" };
}

function extractVideoIdsFromDom(root) {
    const selectors = [
        "ytd-rich-grid-media a#thumbnail[href]",
        "ytd-rich-grid-media a#video-title-link[href]",
        "ytd-video-renderer a#thumbnail[href]",
        "ytd-video-renderer a#video-title[href]",
        "ytd-grid-video-renderer a#thumbnail[href]",
        "ytd-grid-video-renderer a#video-title[href]",
    ];

    let anchors = root.querySelectorAll(selectors.join(","));
    if (anchors.length === 0) anchors = root.querySelectorAll("a[href]");

    const ids = [];
    for (const a of anchors) {
        if (a.closest("[hidden]")) continue;
        const style = (a.getAttribute("style") || "").toLowerCase();
        if (style.includes("display:none") || style.includes("visibility:hidden")) continue;

        const href = a.getAttribute("href") || "";
        if (!href) continue;
        if (!href.includes("watch") && !href.includes("youtu.be") && !href.includes("shorts") && !href.includes("embed") && !href.includes("live")) {
            continue;
        }
        ids.push(...extractVideoIdsFromText(href));
    }

    return dedupeAndSort(ids);
}

function extractFromHtml(htmlText) {
    const normalizedText = normalizeInput(htmlText);
    if (!normalizedText) {
        return { urls: [], sourceNote: "", method: "" };
    }

    const idsFromInitialData = extractVideoIdsFromYtInitialData(normalizedText);
    let scopeNote = "";
    let idsFromDom = [];
    let idsFromScopedText = [];
    let idsFromFallbackText = [];

    try {
        const doc = new DOMParser().parseFromString(normalizedText, "text/html");
        const scoped = getScopeRoot(doc);
        scopeNote = scoped.scopeNote;
        const root = scoped.root;
        idsFromDom = extractVideoIdsFromDom(root);

        const scopeHtml = root instanceof Document ? normalizedText : (root.outerHTML || root.innerHTML || "");
        idsFromScopedText = extractVideoIdsFromText(normalizeInput(scopeHtml));
    } catch {
        // DOMParserが使えない/壊れている場合でも、テキスト抽出で拾える範囲は拾う
        idsFromScopedText = extractVideoIdsFromText(normalizedText);
    }

    // DOMで拾えた場合はそれを最優先（無限スクロール後の実表示に一致しやすい）
    // DOMが無いときのみ scopeText / ytInitialData / フォールバックへ。
    let selectedIds = [];
    const sources = [];

    if (idsFromDom.length > 0) {
        selectedIds = idsFromDom;
        sources.push(`DOM:${idsFromDom.length}`);
        if (idsFromScopedText.length > 0) sources.push(`scopeText:${idsFromScopedText.length}（参考）`);
        if (idsFromInitialData.length > 0) sources.push(`ytInitialData:${idsFromInitialData.length}（未採用）`);
    } else if (idsFromScopedText.length > 0) {
        selectedIds = idsFromScopedText;
        sources.push(`scopeText:${idsFromScopedText.length}`);
        if (idsFromInitialData.length > 0) sources.push(`ytInitialData:${idsFromInitialData.length}（未採用）`);
    } else if (idsFromInitialData.length > 0) {
        selectedIds = idsFromInitialData;
        sources.push(`ytInitialData:${idsFromInitialData.length}`);
    } else {
        idsFromFallbackText = extractVideoIdsFromText(normalizedText);
        selectedIds = idsFromFallbackText;
        if (idsFromFallbackText.length > 0) sources.push(`allText:${idsFromFallbackText.length}`);
    }

    const sourceNote = sources.length > 0 ? `${scopeNote}（${sources.join(", ")}）` : scopeNote;
    return { urls: idsToUrls(selectedIds), sourceNote, method: sources.join("+") || "" };
}

function renderResult(urls, sourceLabel) {
    if (urls.length > 0) {
        output.value = urls.join('\n');
        status.textContent = `${sourceLabel} から ${urls.length}件のURLを抽出しました！`;
        copyBtn.disabled = false;
        return;
    }

    output.value = "";
    status.textContent = `${sourceLabel} からURLが見つかりませんでした。`;
    copyBtn.disabled = true;
}

function processText(text, sourceLabel) {
    const { urls, sourceNote } = extractFromHtml(text);
    renderResult(urls, `${sourceLabel}${sourceNote}`);
}

// ファイル処理のメイン関数
function processFile(file) {
    if (!file) return;

    status.textContent = `${file.name} を処理中...`;
    const reader = new FileReader();

    reader.onload = function(e) {
        const text = e.target.result;
        processText(text, file.name);
    };

    reader.onerror = function() {
        output.value = "";
        status.textContent = `${file.name} の読み込みに失敗しました。`;
        copyBtn.disabled = true;
    };

    reader.readAsText(file); // ファイルをテキストとして読み込む
}

// イベントリスナー：ファイル選択
fileInput.addEventListener('change', (e) => processFile(e.target.files[0]));

// イベントリスナー：貼り付け入力
function updateExtractButtonState() {
    extractBtn.disabled = htmlInput.value.trim().length === 0;
}
updateExtractButtonState();
htmlInput.addEventListener('input', updateExtractButtonState);
extractBtn.addEventListener('click', () => processText(htmlInput.value, "貼り付けたHTML"));
htmlInput.addEventListener('keydown', (e) => {
    const isShortcut = (e.ctrlKey || e.metaKey) && e.key === 'Enter';
    if (!isShortcut) return;
    if (extractBtn.disabled) return;
    processText(htmlInput.value, "貼り付けたHTML");
});
clearBtn.addEventListener('click', () => {
    htmlInput.value = "";
    updateExtractButtonState();
    htmlInput.focus();
});

// イベントリスナー：ドラッグ＆ドロップ
dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('is-dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-dragover'));
dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-dragover');
    const file = e.dataTransfer.files[0];
    processFile(file);
});

// イベントリスナー：コピー機能
copyBtn.addEventListener('click', () => {
    output.select();
    navigator.clipboard.writeText(output.value).then(() => {
        const originalText = copyBtn.textContent;
        copyBtn.textContent = 'コピーしました！';
        setTimeout(() => copyBtn.textContent = originalText, 2000);
    });
});
