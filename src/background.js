importScripts('shared.js');

const MENU_SIMILAR = 'nf-filter-similar';
const MENU_ADD_WORD = 'nf-add-word';

const TOPIC_PROMPT = `You help a reader filter a news feed (Ukrainian, Russian and English tech news).
Given a headline, identify its main specific subject (a product, game, person, company event, etc.) that the reader wants to stop seeing.
Return:
- topic: a short name of that subject.
- patterns: 3 to 8 patterns that match other headlines about the same subject.
  Each pattern is a word or phrase matched case-insensitively as whole words; "*" matches any letters, use it for Ukrainian/Russian word endings (e.g. "Хуанг*").
  Include spelling variants, abbreviations and translations in Ukrainian, Russian and English (e.g. "GTA 6", "GTA VI", "Grand Theft Auto VI").
  Do not include generic words (e.g. "гра", "новини", "smartphone") or broad company names unless the subject is the company itself.
Respond ONLY with a JSON object, no markdown, no explanation:
{"topic": "...", "patterns": ["..."]}
Headline: `;

const BADGE_COLOR = '#64748b';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SIMILAR,
      title: 'Filter similar cards',
      contexts: ['page', 'link', 'image', 'selection'],
      documentUrlPatterns: NF.MATCH_PATTERNS
    });
    chrome.contextMenus.create({
      id: MENU_ADD_WORD,
      title: 'Add "%s" to filter words',
      contexts: ['selection'],
      documentUrlPatterns: NF.MATCH_PATTERNS
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.id === undefined) return;
  if (info.menuItemId === MENU_SIMILAR) {
    chrome.tabs.sendMessage(tab.id, { type: 'filterSimilar' }, { frameId: info.frameId || 0 });
  }
  if (info.menuItemId === MENU_ADD_WORD && info.selectionText) {
    NF.addWord(info.selectionText);
  }
});

const API_BASES = ['v1beta', 'v1'].map(version => `https://generativelanguage.googleapis.com/${version}`);
const DEFAULT_GENERATE_MODEL = 'gemini-2.5-flash';
const RETRY_DELAY_MS = 500;
const EMBED_RETRY_DELAYS = [1500, 4000];
const generateModelCache = new Map();

function extractErrorMessage(body) {
  const match = String(body).match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const clean = (match ? match[1].replace(/\\(.)/g, '$1') : String(body)).trim();
  return clean.length > 200 ? `${clean.slice(0, 200)}...` : clean;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function listModels(apiKey) {
  const response = await fetch(`${API_BASES[0]}/models?pageSize=1000`, { headers: { 'x-goog-api-key': apiKey } });
  if (!response.ok) {
    return { error: `Gemini model list failed (${response.status}): ${extractErrorMessage(await response.text())}` };
  }
  const data = await response.json();
  return { models: data.models || [] };
}

function modelNames(models, method) {
  return models
    .filter(model => (model.supportedGenerationMethods || []).includes(method))
    .map(model => model.name.replace(/^models\//, ''));
}

function generateModelRank(name, preferred) {
  const n = name.toLowerCase();
  if (n === preferred.toLowerCase()) return 0;
  if (!n.startsWith('gemini-')) return 3;
  if (/image|tts|embedding|aqa|robotics/.test(n)) return 3;
  if (n.endsWith('-latest')) return 2;
  return n.includes('flash') ? 1 : 2;
}

async function resolveGenerateModels(apiKey, requested) {
  const cacheKey = `${apiKey}:${requested}`;
  const cached = generateModelCache.get(cacheKey);
  if (cached) return { models: cached };

  const list = await listModels(apiKey);
  if (list.error) return list;
  const available = modelNames(list.models, 'generateContent');
  if (!available.length) return { error: 'No Gemini text-generation model available for this API key' };

  const models = [...new Set([requested, ...available])].sort(
    (a, b) => generateModelRank(a, requested) - generateModelRank(b, requested)
  );
  generateModelCache.set(cacheKey, models);
  return { models };
}

async function requestGenerate(apiKey, model, baseUrl, body) {
  const response = await fetch(`${baseUrl}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body)
  });
  if (!response.ok) return { ok: false, status: response.status, text: await response.text() };
  const data = await response.json();
  const candidate = data.candidates && data.candidates[0];
  const parts = candidate && candidate.content && candidate.content.parts ? candidate.content.parts : [];
  const content = parts
    .filter(part => part.thought !== true && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
  if (!content) return { ok: false, status: 200, text: 'empty candidates' };
  return { ok: true, content };
}

async function generateWithModel(apiKey, model, body) {
  let lastResult = null;
  for (const baseUrl of API_BASES) {
    const result = await requestGenerate(apiKey, model, baseUrl, body);
    if (result.ok || result.status !== 404) return result;
    lastResult = result;
  }
  return lastResult;
}

async function generateContent(apiKey, body) {
  const { model } = await chrome.storage.local.get({ model: '' });
  const requested = /^[a-zA-Z0-9._-]+$/.test(model) ? model : DEFAULT_GENERATE_MODEL;
  const resolved = await resolveGenerateModels(apiKey, requested);
  if (resolved.error) return resolved;
  let lastError = 'unknown';

  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) await sleep(RETRY_DELAY_MS);
    let sawServerError = false;
    for (const candidate of resolved.models) {
      const result = await generateWithModel(apiKey, candidate, body);
      if (result.ok) {
        generateModelCache.set(`${apiKey}:${requested}`, [candidate, ...resolved.models.filter(m => m !== candidate)]);
        const { resolvedModels } = await chrome.storage.local.get({ resolvedModels: {} });
        if (resolvedModels.generate !== candidate) {
          await chrome.storage.local.set({ resolvedModels: { ...resolvedModels, generate: candidate } });
        }
        return { content: result.content, model: candidate };
      }
      sawServerError = sawServerError || result.status >= 500;
      lastError = `${candidate} -> ${result.status}: ${extractErrorMessage(result.text)}`;
    }
    if (!sawServerError) break;
  }
  return { error: `Gemini failed: ${lastError}` };
}

function embedModelRank(name) {
  if (!name.startsWith('gemini-embedding')) return 2;
  return name.endsWith('-latest') ? 1 : 0;
}

async function resolveEmbedModel(apiKey) {
  const list = await listModels(apiKey);
  if (list.error) return list;
  const names = modelNames(list.models, 'embedContent').sort((a, b) => embedModelRank(a) - embedModelRank(b));
  if (!names.length) return { error: 'No Gemini embedding model available for this API key' };
  const model = names[0];
  const { resolvedModels } = await chrome.storage.local.get({ resolvedModels: {} });
  await chrome.storage.local.set({ resolvedModels: { ...resolvedModels, embed: model } });
  if (resolvedModels.embed && resolvedModels.embed !== model) {
    await clearCache();
    await reembedSeeds();
  }
  return { model };
}

async function getEmbedModel(apiKey, force) {
  const { resolvedModels } = await chrome.storage.local.get({ resolvedModels: {} });
  if (resolvedModels.embed && !force) return { model: resolvedModels.embed };
  return resolveEmbedModel(apiKey);
}

async function requestEmbeddings(apiKey, texts) {
  const current = await getEmbedModel(apiKey, false);
  if (current.error) return current;
  let result = await requestEmbeddingsWith(apiKey, current.model, texts);
  for (const delay of EMBED_RETRY_DELAYS) {
    if (!result.error || (result.status < 500 && result.status !== 429)) break;
    await sleep(delay);
    result = await requestEmbeddingsWith(apiKey, current.model, texts);
  }
  if (result.error && (result.status === 404 || /no longer available|not found/i.test(result.error))) {
    const next = await getEmbedModel(apiKey, true);
    if (next.error) return next;
    if (next.model !== current.model) result = await requestEmbeddingsWith(apiKey, next.model, texts);
  }
  return result;
}

async function requestEmbeddingsWith(apiKey, model, texts) {
  const response = await fetch(`${API_BASES[0]}/models/${model}:batchEmbedContents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      requests: texts.map(text => ({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        taskType: 'SEMANTIC_SIMILARITY',
        outputDimensionality: NF.EMBED_DIM
      }))
    })
  });
  if (!response.ok) {
    return { error: `Gemini ${model} ${response.status}: ${extractErrorMessage(await response.text())}`, status: response.status };
  }
  const data = await response.json();
  return { embeddings: data.embeddings.map(e => NF.normalizeVector(e.values)) };
}

async function reembedSeeds() {
  const { seeds } = await NF.loadLocal();
  if (!seeds.length) return;
  const result = await embedTexts(seeds.map(seed => seed.title));
  const next = seeds.map((seed, i) => ({ ...seed, embedding: result.embeddings ? result.embeddings[i] : null }));
  await chrome.storage.local.set({ seeds: next });
}

async function embedTexts(texts) {
  const { apiKey } = await NF.loadLocal();
  if (!apiKey) return { error: 'Gemini API key is not set. Open the extension options.' };

  const keys = texts.map(NF.cacheKey);
  const cached = await chrome.storage.local.get(keys);
  const missing = [...new Map(
    texts.map((text, i) => [keys[i], NF.cleanText(text)]).filter(([key]) => !cached[key])
  )];

  for (let i = 0; i < missing.length; i += NF.EMBED_BATCH) {
    const chunk = missing.slice(i, i + NF.EMBED_BATCH);
    const result = await requestEmbeddings(apiKey, chunk.map(([, text]) => text));
    if (result.error) return result;
    const toStore = {};
    chunk.forEach(([key], index) => {
      toStore[key] = result.embeddings[index];
      cached[key] = result.embeddings[index];
    });
    await chrome.storage.local.set(toStore);
  }

  return { embeddings: keys.map(key => cached[key]) };
}

function extractJsonObjects(text) {
  const objects = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0) objects.push(text.slice(start, i + 1));
    }
  }
  return objects;
}

async function extractTopic(apiKey, title) {
  const result = await generateContent(apiKey, {
    contents: [{ role: 'user', parts: [{ text: TOPIC_PROMPT + title }] }],
    generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
  });
  if (result.error) return result;
  const objects = extractJsonObjects(result.content.replace(/```(?:json)?/gi, ''));
  const json = objects.reverse().find(object => /"patterns"\s*:/.test(object));
  if (!json) return { error: `Gemini ${result.model} returned no topic` };
  const parsed = JSON.parse(json);
  return {
    model: result.model,
    topic: NF.cleanText(parsed.topic),
    patterns: [...new Set((parsed.patterns || []).map(NF.cleanText).filter(Boolean))]
  };
}

async function addSeed({ title, url }) {
  const local = await NF.loadLocal();
  if (!local.apiKey) return { error: 'Gemini API key is not set. Open the extension options.' };
  const [embedResult, topicResult] = await Promise.all([
    embedTexts([title]),
    extractTopic(local.apiKey, title)
  ]);
  if (embedResult.error && topicResult.error) return { error: topicResult.error };
  const seed = {
    id: crypto.randomUUID(),
    title,
    url,
    topic: topicResult.topic || '',
    patterns: topicResult.patterns || [],
    embedding: embedResult.embeddings ? embedResult.embeddings[0] : null,
    createdAt: Date.now()
  };
  const { seeds } = await NF.loadLocal();
  const next = [...seeds.filter(s => s.url !== url), seed];
  await chrome.storage.local.set({ seeds: next });
  const warning = topicResult.error
    ? `Topic patterns were not generated: ${topicResult.error}. Use ↻ in Options to retry`
    : embedResult.error || '';
  return { seed, seeds: next, warning };
}

async function updateSeed({ id, topic, patterns }) {
  const { seeds } = await NF.loadLocal();
  const next = seeds.map(seed => (seed.id === id
    ? { ...seed, topic: NF.cleanText(topic), patterns: [...new Set(patterns.map(NF.cleanText).filter(Boolean))] }
    : seed));
  await chrome.storage.local.set({ seeds: next });
  return { ok: true };
}

async function regenerateSeed(id) {
  const { apiKey, seeds } = await NF.loadLocal();
  const seed = seeds.find(s => s.id === id);
  if (!seed) return { error: 'Topic not found.' };
  const result = await extractTopic(apiKey, seed.title);
  if (result.error) return result;
  await updateSeed({ id, topic: result.topic, patterns: result.patterns });
  return { ok: true, model: result.model };
}

async function removeSeed(id) {
  const { seeds } = await NF.loadLocal();
  await chrome.storage.local.set({ seeds: seeds.filter(s => s.id !== id) });
  return { ok: true };
}

async function clearCache() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(key => key.startsWith(NF.CACHE_PREFIX));
  await chrome.storage.local.remove(keys);
  return { removed: keys.length };
}

async function testKey(apiKey) {
  const topic = await extractTopic(apiKey, 'GTA 6 released on PC');
  if (topic.error) return topic;
  const embed = await requestEmbeddings(apiKey, ['test']);
  if (embed.error) return embed;
  const { resolvedModels } = await chrome.storage.local.get({ resolvedModels: {} });
  return { ok: true, generate: topic.model, embed: resolvedModels.embed };
}

async function setBadge(tab, count) {
  if (!tab || tab.id === undefined) return { ok: false };
  await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: BADGE_COLOR });
  await chrome.action.setBadgeText({ tabId: tab.id, text: count ? String(count) : '' });
  return { ok: true };
}

const handlers = {
  embed: msg => embedTexts(msg.texts),
  addSeed: msg => addSeed(msg),
  removeSeed: msg => removeSeed(msg.id),
  updateSeed: msg => updateSeed(msg),
  regenerateSeed: msg => regenerateSeed(msg.id),
  clearCache: () => clearCache(),
  testKey: msg => testKey(msg.apiKey),
  openOptions: () => chrome.runtime.openOptionsPage().then(() => ({ ok: true })),
  badge: (msg, sender) => setBadge(sender.tab, msg.count)
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg && msg.type];
  if (!handler) return false;
  handler(msg, sender).then(sendResponse, err => sendResponse({ error: String((err && err.message) || err) }));
  return true;
});
