const enabledInput = document.getElementById('enabled');
const statsEl = document.getElementById('stats');
const errorEl = document.getElementById('error');
const wordsEl = document.getElementById('words');
const wordInput = document.getElementById('wordInput');
const hiddenSection = document.getElementById('hiddenSection');
const hiddenList = document.getElementById('hiddenList');
const seedsInfo = document.getElementById('seedsInfo');

function renderWords(words) {
  wordsEl.replaceChildren(...words.map(word => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = word;
    const remove = document.createElement('button');
    remove.className = 'icon';
    remove.title = 'Remove';
    remove.textContent = '×';
    remove.addEventListener('click', () => NF.removeWord(word));
    chip.appendChild(remove);
    return chip;
  }));
}

function renderStats(stats) {
  if (!stats) return;
  statsEl.textContent = `${stats.cards} cards · ${stats.hiddenWord} hidden by words · ${stats.hiddenSimilar} hidden as similar`;
  errorEl.textContent = stats.error || '';
  hiddenSection.hidden = !stats.hidden.length;
  hiddenList.replaceChildren(...stats.hidden.map(item => {
    const li = document.createElement('li');
    const grow = document.createElement('div');
    grow.className = 'grow';
    const title = document.createElement('div');
    title.textContent = item.title;
    const reason = document.createElement('div');
    reason.className = 'muted';
    reason.textContent = item.reason;
    grow.append(title, reason);
    li.appendChild(grow);
    return li;
  }));
}

async function refresh() {
  const settings = await NF.loadSettings();
  const local = await NF.loadLocal();
  enabledInput.checked = settings.enabled;
  renderWords(settings.words);
  seedsInfo.textContent = `${local.seeds.length} similarity topic${local.seeds.length === 1 ? '' : 's'}${local.apiKey ? '' : ' · no API key'}`;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id !== undefined) {
    const stats = await chrome.tabs.sendMessage(tab.id, { type: 'stats' }).catch(() => null);
    renderStats(stats);
  }
}

enabledInput.addEventListener('change', () => chrome.storage.sync.set({ enabled: enabledInput.checked }));

document.getElementById('addWordForm').addEventListener('submit', event => {
  event.preventDefault();
  NF.addWord(wordInput.value);
  wordInput.value = '';
});

document.getElementById('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' || changes.seeds || changes.apiKey) setTimeout(refresh, 150);
});

refresh();
