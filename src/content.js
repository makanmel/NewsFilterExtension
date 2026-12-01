(() => {
  const CARD_SELECTOR = '[data-nf-card]';
  const STOP_TAGS = new Set(['BODY', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'SECTION', 'FORM']);
  const MAX_CARD_TEXT = 1200;
  const MIN_TITLE = 10;
  const PANEL_MIN_WIDTH = 150;
  const PANEL_MAX_WIDTH = 280;
  const PANEL_GAP = 16;
  const OWN_UI_SELECTOR = '.nf-panel, .nf-toast';

  const cardInfo = new WeakMap();
  const embeddings = new Map();

  let settings = { ...NF.DEFAULT_SETTINGS };
  let local = { ...NF.DEFAULT_LOCAL };
  let rules = [];
  let topicRules = [];
  let lastContextCard = null;
  let lastError = '';
  let scanTimer = 0;
  let runPromise = null;
  let rerun = false;
  let toastEl = null;
  let toastTimer = 0;
  let viewMode = 'hide';
  let panelEl = null;
  let panelSignature = '';
  let lastBadge = -1;
  let resizeTimer = 0;

  function sendMessage(msg) {
    return chrome.runtime.sendMessage(msg).catch(err => ({ error: String((err && err.message) || err) }));
  }

  function articleKeyOf(anchor) {
    if (!URL.canParse(anchor.href)) return null;
    const url = new URL(anchor.href);
    return NF.isArticleUrl(url) ? NF.articleKey(url) : null;
  }

  function collectArticleLinks() {
    const linkKeys = new Map();
    const selfKey = NF.isArticleUrl(location) ? NF.articleKey(location) : null;
    for (const anchor of document.body.querySelectorAll('a[href]')) {
      const key = articleKeyOf(anchor);
      if (key && key !== selfKey) linkKeys.set(anchor, key);
    }
    return linkKeys;
  }

  function hasOtherArticle(el, key, linkKeys) {
    for (const anchor of el.querySelectorAll('a[href]')) {
      const other = linkKeys.get(anchor);
      if (other && other !== key) return true;
    }
    return false;
  }

  function findCardRoot(anchor, key, linkKeys) {
    let el = anchor;
    while (el.parentElement && !STOP_TAGS.has(el.parentElement.tagName) && !hasOtherArticle(el.parentElement, key, linkKeys)) {
      el = el.parentElement;
    }
    return el;
  }

  function isValidCard(el, anchor) {
    const text = NF.cleanText(el.textContent);
    if (!text || text.length > MAX_CARD_TEXT) return false;
    if (el.matches('article') || el.querySelector('h1, h2, h3, h4, h5, h6, img, picture')) return true;
    const linkText = NF.cleanText(anchor.textContent);
    return linkText.length >= 15 && linkText.length / text.length >= 0.5;
  }

  function extractTitle(el, key, linkKeys) {
    const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
    const headingText = heading ? NF.cleanText(heading.textContent) : '';
    if (headingText.length >= MIN_TITLE) return headingText;

    const anchors = el.matches('a[href]') ? [el, ...el.querySelectorAll('a[href]')] : [...el.querySelectorAll('a[href]')];
    let best = '';
    for (const anchor of anchors) {
      if (linkKeys.get(anchor) !== key) continue;
      const image = anchor.querySelector('img[alt]');
      const text = NF.cleanText(anchor.textContent)
        || NF.cleanText(anchor.getAttribute('title'))
        || NF.cleanText(anchor.getAttribute('aria-label'))
        || (image ? NF.cleanText(image.getAttribute('alt')) : '');
      if (text.length > best.length) best = text;
    }
    return best;
  }

  function scan() {
    if (!document.body) return 0;
    for (const el of document.querySelectorAll(CARD_SELECTOR)) {
      if (cardInfo.has(el)) continue;
      clearCard(el);
      el.removeAttribute('data-nf-card');
    }
    const linkKeys = collectArticleLinks();
    let added = 0;
    for (const [anchor, key] of linkKeys) {
      if (anchor.closest(CARD_SELECTOR)) continue;
      const root = findCardRoot(anchor, key, linkKeys);
      if (root.closest(CARD_SELECTOR) || root.querySelector(CARD_SELECTOR)) continue;
      if (!isValidCard(root, anchor)) continue;
      const title = extractTitle(root, key, linkKeys);
      if (title.length < MIN_TITLE) continue;
      root.setAttribute('data-nf-card', key);
      cardInfo.set(root, { key, title, text: NF.cleanText(root.textContent) });
      added++;
    }
    return added;
  }

  function clearCard(el) {
    el.removeAttribute('data-nf-hidden');
    el.removeAttribute('data-nf-reason');
    el.removeAttribute('data-nf-seed');
  }

  function hideCard(el, reason, seedId) {
    el.setAttribute('data-nf-hidden', viewMode);
    el.setAttribute('data-nf-reason', reason);
    if (seedId) el.setAttribute('data-nf-seed', seedId);
    else el.removeAttribute('data-nf-seed');
  }

  function knownCards() {
    return [...document.querySelectorAll(CARD_SELECTOR)].filter(el => cardInfo.has(el));
  }

  function filteredCards() {
    return knownCards().filter(el => el.hasAttribute('data-nf-reason'));
  }

  function measurePanelWidth() {
    let left = Infinity;
    for (const el of knownCards()) {
      if (el.getAttribute('data-nf-hidden') === 'hide') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth) {
        left = Math.min(left, rect.left);
      }
    }
    return left === Infinity ? 0 : Math.min(PANEL_MAX_WIDTH, Math.floor(left - PANEL_GAP * 2));
  }

  function thumbnailOf(el) {
    const bg = el.querySelector('[data-bg]');
    if (bg) return bg.getAttribute('data-bg');
    const image = [...el.querySelectorAll('img')]
      .map(img => img.currentSrc || img.getAttribute('data-lazy-src') || img.getAttribute('data-src') || img.src)
      .find(src => src && !src.startsWith('data:') && !/\.svg(\?|$)/i.test(src));
    return image || '';
  }

  function renderPanel(cards, width) {
    if (!cards.length) {
      if (panelEl) panelEl.hidden = true;
      panelSignature = '';
      return;
    }
    if (!panelEl) {
      panelEl = document.createElement('aside');
      panelEl.className = 'nf-panel';
      panelEl.setAttribute('data-nf-site', location.hostname.replace(/^www\./, ''));
      document.documentElement.appendChild(panelEl);
    }
    panelEl.hidden = false;
    panelEl.style.setProperty('--nf-panel-width', `${width}px`);

    const unique = [...new Map(cards.map(el => [el.getAttribute('data-nf-card'), el])).values()];
    const signature = unique.map(el => `${el.getAttribute('data-nf-card')}|${el.getAttribute('data-nf-reason')}`).join('\n');
    if (signature === panelSignature) return;
    panelSignature = signature;

    const header = document.createElement('div');
    header.className = 'nf-panel-header';
    header.textContent = `Filtered · ${unique.length}`;
    const list = document.createElement('div');
    list.className = 'nf-panel-list';
    list.replaceChildren(...unique.map(el => {
      const info = cardInfo.get(el);
      const reason = el.getAttribute('data-nf-reason');
      const item = document.createElement('a');
      item.className = 'nf-panel-item';
      item.href = info.key;
      item.title = `${info.title}\n${reason}`;
      const thumb = thumbnailOf(el);
      if (thumb) {
        const img = document.createElement('img');
        img.className = 'nf-panel-thumb';
        img.src = thumb;
        img.alt = '';
        img.loading = 'lazy';
        item.appendChild(img);
      }
      const text = document.createElement('span');
      text.className = 'nf-panel-text';
      const title = document.createElement('span');
      title.className = 'nf-panel-title';
      title.textContent = info.title;
      const why = document.createElement('span');
      why.className = 'nf-panel-reason';
      why.textContent = reason;
      text.append(title, why);
      item.appendChild(text);
      return item;
    }));
    panelEl.replaceChildren(header, list);
  }

  function updateBadge(count) {
    if (count === lastBadge) return;
    lastBadge = count;
    sendMessage({ type: 'badge', count });
  }

  function isMainPage() {
    return /^\/?(?:ua|uk|ru|en)?\/?$/i.test(location.pathname);
  }

  function applyView() {
    const filtered = filteredCards();
    const width = settings.hideMode === 'panel' && isMainPage() ? measurePanelWidth() : 0;
    const usePanel = filtered.length > 0 && width >= PANEL_MIN_WIDTH;
    viewMode = settings.hideMode === 'dim' || (settings.hideMode === 'panel' && !usePanel) ? 'dim' : 'hide';
    filtered.forEach(el => el.setAttribute('data-nf-hidden', viewMode));
    renderPanel(usePanel ? filtered : [], width);
    updateBadge(new Set(filtered.map(el => el.getAttribute('data-nf-card'))).size);
  }

  function setSeeds(seeds) {
    local.seeds = seeds;
    topicRules = seeds.map(seed => ({ seed, rules: NF.compileWordRules(seed.patterns || []) }));
  }

  function matchTopic(text) {
    for (const { seed, rules: seedRules } of topicRules) {
      const pattern = NF.matchWords(text, seedRules);
      if (pattern) return { seed, pattern };
    }
    return null;
  }

  function bestSeed(vector) {
    let best = null;
    for (const seed of local.seeds) {
      if (!seed.embedding) continue;
      const score = NF.dot(vector, seed.embedding);
      if (!best || score > best.score) best = { seed, score };
    }
    return best;
  }

  async function evaluateOnce() {
    const cards = knownCards();
    if (!settings.enabled) {
      cards.forEach(clearCard);
      return;
    }

    const useEmbeddings = Boolean(local.apiKey) && local.seeds.some(seed => seed.embedding);
    const pending = [];
    for (const el of cards) {
      const { text } = cardInfo.get(el);
      const word = NF.matchWords(text, rules);
      const topic = word ? null : matchTopic(text);
      if (word) hideCard(el, `word: ${word}`);
      else if (topic) hideCard(el, `topic: ${topic.seed.topic || topic.seed.title} (${topic.pattern})`, topic.seed.id);
      else if (useEmbeddings) pending.push(el);
      else clearCard(el);
    }
    applyView();
    if (!pending.length) return;

    const missing = [...new Set(pending.map(el => cardInfo.get(el).title).filter(title => !embeddings.has(title)))];
    if (missing.length) {
      const response = await sendMessage({ type: 'embed', texts: missing });
      if (response.error) {
        if (response.error !== lastError) toast(response.error);
        lastError = response.error;
      } else {
        lastError = '';
        response.embeddings.forEach((vector, i) => embeddings.set(missing[i], vector));
      }
    }

    for (const el of pending) {
      const vector = embeddings.get(cardInfo.get(el).title);
      const match = vector ? bestSeed(vector) : null;
      if (match && match.score >= settings.threshold) {
        hideCard(el, `similar ${match.score.toFixed(2)}: ${match.seed.title}`, match.seed.id);
      } else if (vector) {
        clearCard(el);
      }
    }
  }

  function evaluateAll() {
    if (runPromise) {
      rerun = true;
      return runPromise;
    }
    runPromise = (async () => {
      do {
        rerun = false;
        await evaluateOnce();
        applyView();
      } while (rerun);
      runPromise = null;
    })();
    return runPromise;
  }

  async function loadState() {
    settings = await NF.loadSettings();
    local = await NF.loadLocal();
    setSeeds(local.seeds);
    rules = NF.compileWordRules(settings.words);
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      if (scan()) evaluateAll();
    }, 400);
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('nf-toast-visible');
  }

  function toast(text, actionLabel, onAction) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'nf-toast';
      document.documentElement.appendChild(toastEl);
    }
    const message = document.createElement('span');
    message.className = 'nf-toast-text';
    message.textContent = text;
    toastEl.replaceChildren(message);

    if (actionLabel) {
      const button = document.createElement('button');
      button.className = 'nf-toast-action';
      button.textContent = actionLabel;
      button.addEventListener('click', () => {
        hideToast();
        onAction();
      });
      toastEl.appendChild(button);
    }

    toastEl.classList.add('nf-toast-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 7000);
  }

  async function filterSimilar() {
    const el = lastContextCard;
    if (!el || !cardInfo.has(el)) {
      toast('Right-click on an article card to filter similar ones.');
      return;
    }
    if (!local.apiKey) {
      toast('Set your Gemini API key in the extension options.', 'Open options', () => sendMessage({ type: 'openOptions' }));
      return;
    }

    const info = cardInfo.get(el);
    toast(`Finding cards similar to “${info.title}”…`);
    const response = await sendMessage({ type: 'addSeed', title: info.title, url: info.key });
    if (response.error) {
      toast(response.error);
      return;
    }

    const { seed } = response;
    setSeeds(response.seeds);
    if (seed.embedding) embeddings.set(info.title, seed.embedding);
    await evaluateAll();
    const count = new Set([...document.querySelectorAll(`[data-nf-seed="${seed.id}"]`)].map(card => card.getAttribute('data-nf-card'))).size;
    const about = seed.topic ? ` about “${seed.topic}”` : '';
    const warning = response.warning ? ` (${response.warning})` : '';
    toast(`Hidden ${count} card${count === 1 ? '' : 's'}${about}.${warning}`, 'Undo', () => sendMessage({ type: 'removeSeed', id: seed.id }));
  }

  function stats() {
    const cards = knownCards();
    const hidden = cards.filter(el => el.hasAttribute('data-nf-hidden'));
    return {
      supported: true,
      cards: cards.length,
      hiddenWord: hidden.filter(el => !el.hasAttribute('data-nf-seed')).length,
      hiddenSimilar: hidden.filter(el => el.hasAttribute('data-nf-seed')).length,
      error: lastError,
      hidden: hidden.slice(0, 30).map(el => ({ title: cardInfo.get(el).title, reason: el.getAttribute('data-nf-reason') }))
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'filterSimilar') filterSimilar();
    if (msg.type === 'stats') sendResponse(stats());
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    const models = changes.resolvedModels;
    const embedChanged = area === 'local' && models && (models.oldValue || {}).embed !== (models.newValue || {}).embed;
    if (embedChanged) embeddings.clear();
    const relevant = area === 'sync' || (area === 'local' && (changes.apiKey || changes.seeds || embedChanged));
    if (relevant) loadState().then(evaluateAll);
  });

  document.addEventListener('contextmenu', event => {
    scan();
    const target = event.target instanceof Element ? event.target : null;
    lastContextCard = target ? target.closest(CARD_SELECTOR) : null;
  }, true);

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(applyView, 200);
  });

  new MutationObserver(mutations => {
    if (mutations.some(m => m.addedNodes.length && !m.target.closest(OWN_UI_SELECTOR))) scheduleScan();
  }).observe(document.body, { childList: true, subtree: true });

  loadState().then(() => {
    scan();
    evaluateAll();
  });
})();
