# News Card Filter (Opera / Chromium extension)

Hides article cards on **itc.ua** and **mezha.ua**:

- **By words**: a list of words, phrases or wildcard prefixes (`трамп*`), matched case-insensitively against the card text.
- **By similarity**: right-click a card → **Filter similar cards**. Gemini (preferred `gemini-2.5-flash`; if it fails, the other models available to your key are tried in order: versioned Flash models, then `-latest` aliases, then the rest) extracts the headline's topic and match patterns (e.g. `GTA 6`, `GTA VI`, `Grand Theft Auto VI`). The patterns are matched locally on every page with no further API calls. As a fallback, cards whose title embedding (`gemini-embedding-001`) is close to the original headline (cosine ≥ threshold) are hidden too. You can edit the patterns in Options.

## Install in Opera

1. Open `opera://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.
4. Open the extension **Options** and paste a Gemini API key (get one free at https://aistudio.google.com/apikey). Click **Test**.

The same steps work in Chrome (`chrome://extensions`) and Edge.

## Usage

- **Right-click a card** → **Filter similar cards**. A toast shows how many cards were hidden, with **Undo**.
- **Select text** → right-click → **Add "…" to filter words**.
- **Popup**: turn filtering on or off, add or remove words, and see the list of hidden cards with the reason for each (`word: …` / `similar 0.83: …`).
- **Options**: set the API key, edit the word list, choose the similarity threshold, switch between hide and dim mode, and manage topics and the embedding cache.

Tip: switch to **Dim** mode while tuning the threshold. Filtered cards stay visible but faded, and you can hover over them to reveal them.

## How cards are detected

The detection doesn't depend on any one site's markup. For every link to an article (a URL path with at least 2 segments ending in a slug), the script walks up the DOM while the ancestor contains no links to *other* articles. The highest such ancestor is the card. A card is rejected if:

- its text is longer than 1200 characters, or
- it has no heading or image and the link text is short compared to the card text.

This skips links inside article bodies. New cards from infinite scroll or AJAX are picked up by a `MutationObserver`.

To add a site, add its host to `SITE_HOSTS` in `src/shared.js` and to the host lists in `manifest.json`.

## Privacy

Only card titles are sent to Google's Gemini API, and only when at least one similarity topic exists. Embeddings are cached in `chrome.storage.local` so each title is sent once. The API key is stored locally and is never synced.

## Files

- `manifest.json`: Manifest V3.
- `src/shared.js`: settings, URL rules, word matching, vector math.
- `src/background.js`: context menus, Gemini embedding calls and cache, topic storage.
- `src/content.js` / `content.css`: card detection, filtering, toasts.
- `src/popup.*`, `src/options.*`, `src/ui.css`: UI.
