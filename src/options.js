const apiKeyInput = document.getElementById('apiKey');
const keyStatus = document.getElementById('keyStatus');
const modelInput = document.getElementById('model');
const wordsInput = document.getElementById('words');
const hideModeInput = document.getElementById('hideMode');
const thresholdInput = document.getElementById('threshold');
const thresholdValue = document.getElementById('thresholdValue');
const seedsList = document.getElementById('seeds');
const cacheInfo = document.getElementById('cacheInfo');

let wordsTimer = 0;

function setStatus(text, kind) {
  keyStatus.textContent = text;
  keyStatus.className = kind ? `status-${kind}` : 'muted';
}

function renderSeeds(seeds) {
  if (!seeds.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No topics yet.';
    seedsList.replaceChildren(empty);
    return;
  }
  seedsList.replaceChildren(...seeds.map(seed => {
    const li = document.createElement('li');
    const grow = document.createElement('div');
    grow.className = 'grow';
    const link = document.createElement('a');
    link.href = seed.url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = seed.title;
    const meta = document.createElement('div');
    meta.className = 'muted';
    const topic = seed.topic ? `Topic: ${seed.topic} · ` : '';
    meta.textContent = `${topic}${new URL(seed.url).hostname} · ${new Date(seed.createdAt).toLocaleString()}`;
    const patterns = document.createElement('input');
    patterns.type = 'text';
    patterns.className = 'seed-patterns';
    patterns.placeholder = 'patterns, comma-separated (empty = semantic similarity only)';
    patterns.value = (seed.patterns || []).join(', ');
    patterns.addEventListener('change', () => chrome.runtime.sendMessage({
      type: 'updateSeed',
      id: seed.id,
      topic: seed.topic || '',
      patterns: patterns.value.split(',')
    }));
    grow.append(link, meta, patterns);
    const regenerate = document.createElement('button');
    regenerate.className = 'icon accent';
    regenerate.title = 'Regenerate topic and patterns with Gemini';
    regenerate.textContent = '↻';
    regenerate.addEventListener('click', async () => {
      regenerate.disabled = true;
      meta.textContent = 'Regenerating…';
      const result = await chrome.runtime.sendMessage({ type: 'regenerateSeed', id: seed.id });
      regenerate.disabled = false;
      if (result.error) meta.textContent = result.error;
    });
    const remove = document.createElement('button');
    remove.className = 'icon';
    remove.title = 'Remove topic';
    remove.textContent = '×';
    remove.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'removeSeed', id: seed.id }));
    li.append(grow, regenerate, remove);
    return li;
  }));
}

async function renderCacheInfo() {
  const all = await chrome.storage.local.get(null);
  const count = Object.keys(all).filter(key => key.startsWith(NF.CACHE_PREFIX)).length;
  cacheInfo.textContent = `${count} cached title embedding${count === 1 ? '' : 's'}.`;
}

async function load() {
  const settings = await NF.loadSettings();
  const local = await NF.loadLocal();
  apiKeyInput.value = local.apiKey;
  modelInput.value = local.model;
  const resolved = local.resolvedModels || {};
  modelInput.placeholder = resolved.generate ? `gemini-2.5-flash (last used: ${resolved.generate})` : 'gemini-2.5-flash';
  if (document.activeElement !== wordsInput) wordsInput.value = settings.words.join('\n');
  hideModeInput.value = settings.hideMode;
  thresholdInput.value = settings.threshold;
  thresholdValue.textContent = Number(settings.threshold).toFixed(2);
  renderSeeds(local.seeds);
  renderCacheInfo();
}

apiKeyInput.addEventListener('change', () => {
  chrome.storage.local.set({ apiKey: apiKeyInput.value.trim() });
  setStatus('Saved.');
});

modelInput.addEventListener('change', () => {
  chrome.storage.local.set({ model: NF.cleanText(modelInput.value) });
});

document.getElementById('toggleKey').addEventListener('click', event => {
  const show = apiKeyInput.type === 'password';
  apiKeyInput.type = show ? 'text' : 'password';
  event.target.textContent = show ? 'Hide' : 'Show';
});

document.getElementById('testKey').addEventListener('click', async () => {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) {
    setStatus('Enter a key first.', 'error');
    return;
  }
  setStatus('Testing…');
  const result = await chrome.runtime.sendMessage({ type: 'testKey', apiKey });
  if (result.error) setStatus(result.error, 'error');
  else setStatus(`Key works. Models: ${result.generate} (topics), ${result.embed} (embeddings).`, 'ok');
});

wordsInput.addEventListener('input', () => {
  clearTimeout(wordsTimer);
  wordsTimer = setTimeout(() => {
    const words = [...new Set(wordsInput.value.split('\n').map(NF.cleanText).filter(Boolean))];
    chrome.storage.sync.set({ words });
  }, 500);
});

hideModeInput.addEventListener('change', () => chrome.storage.sync.set({ hideMode: hideModeInput.value }));

thresholdInput.addEventListener('input', () => {
  thresholdValue.textContent = Number(thresholdInput.value).toFixed(2);
});

thresholdInput.addEventListener('change', () => chrome.storage.sync.set({ threshold: Number(thresholdInput.value) }));

document.getElementById('clearSeeds').addEventListener('click', () => {
  if (confirm('Remove all similarity topics?')) chrome.storage.local.set({ seeds: [] });
});

document.getElementById('clearCache').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'clearCache' });
  renderCacheInfo();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' || changes.seeds || changes.apiKey || changes.model || changes.resolvedModels) load();
});

load();
