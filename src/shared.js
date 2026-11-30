const NF = (() => {
  const SITE_HOSTS = ['itc.ua', 'mezha.ua'];

  const MATCH_PATTERNS = SITE_HOSTS.flatMap(host => [`https://${host}/*`, `https://*.${host}/*`]);

  const EXCLUDED_SEGMENTS = new Set([
    'tag', 'tags', 'author', 'authors', 'category', 'categories', 'page', 'search',
    'feed', 'wp-content', 'wp-admin', 'about', 'contacts', 'advertising', 'privacy-policy'
  ]);

  const LANGUAGE_SEGMENTS = new Set(['ua', 'uk', 'ru', 'en']);

  const DEFAULT_SETTINGS = {
    enabled: true,
    words: [],
    threshold: 0.8,
    hideMode: 'panel'
  };

  const DEFAULT_LOCAL = {
    apiKey: '',
    model: '',
    resolvedModels: {},
    seeds: []
  };

  const EMBED_DIM = 768;
  const EMBED_BATCH = 100;
  const CACHE_PREFIX = 'emb:';
  const LETTER = '[\\p{L}\\p{N}]';

  function cleanText(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function cacheKey(text) {
    return CACHE_PREFIX + cleanText(text).toLowerCase();
  }

  function isSupportedHost(hostname) {
    return SITE_HOSTS.some(host => hostname === host || hostname.endsWith('.' + host));
  }

  function isArticleUrl(url) {
    if (!/^https?:$/.test(url.protocol) || !isSupportedHost(url.hostname)) return false;
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length && LANGUAGE_SEGMENTS.has(segments[0].toLowerCase())) segments.shift();
    if (segments.length < 2) return false;
    if (segments.some(segment => EXCLUDED_SEGMENTS.has(segment.toLowerCase()))) return false;
    const slug = segments[segments.length - 1];
    return slug.length >= 12 && slug.includes('-');
  }

  function articleKey(url) {
    return url.origin + url.pathname.replace(/\/+$/, '') + '/';
  }

  function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function compileWordRules(words) {
    return words
      .map(cleanText)
      .filter(word => /[\p{L}\p{N}]/u.test(word))
      .map(word => {
        const body = word
          .split(' ')
          .map(part => part.split('*').map(escapeRegex).join(LETTER + '*'))
          .join('\\s+');
        return { word, re: new RegExp(`(?<!${LETTER})${body}(?!${LETTER})`, 'iu') };
      });
  }

  function matchWords(text, rules) {
    const rule = rules.find(r => r.re.test(text));
    return rule ? rule.word : null;
  }

  function normalizeVector(values) {
    const norm = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0)) || 1;
    return values.map(v => Math.round((v / norm) * 1e5) / 1e5);
  }

  function dot(a, b) {
    let sum = 0;
    const length = Math.min(a.length, b.length);
    for (let i = 0; i < length; i++) sum += a[i] * b[i];
    return sum;
  }

  function loadSettings() {
    return chrome.storage.sync.get(DEFAULT_SETTINGS);
  }

  function loadLocal() {
    return chrome.storage.local.get(DEFAULT_LOCAL);
  }

  async function addWord(word) {
    const value = cleanText(word);
    if (!value) return;
    const { words } = await chrome.storage.sync.get({ words: [] });
    if (words.some(w => w.toLowerCase() === value.toLowerCase())) return;
    await chrome.storage.sync.set({ words: [...words, value] });
  }

  async function removeWord(word) {
    const { words } = await chrome.storage.sync.get({ words: [] });
    await chrome.storage.sync.set({ words: words.filter(w => w !== word) });
  }

  return {
    SITE_HOSTS,
    MATCH_PATTERNS,
    DEFAULT_SETTINGS,
    DEFAULT_LOCAL,
    EMBED_DIM,
    EMBED_BATCH,
    CACHE_PREFIX,
    cleanText,
    cacheKey,
    isSupportedHost,
    isArticleUrl,
    articleKey,
    compileWordRules,
    matchWords,
    normalizeVector,
    dot,
    loadSettings,
    loadLocal,
    addWord,
    removeWord
  };
})();
