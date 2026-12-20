/* ==========================================================================
   Browser shell
   ------------------------------------------------------------------------ */

import { GAME_ORDER, GAMES } from './games.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const el = new Proxy({}, { get: (_target, key) => document.getElementById(String(key)) });

const ENGINES = {
  buffy: { label: 'Buffy Search', url: null, local: true },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://html.duckduckgo.com/html/?q=' },
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
  startpage: { label: 'Startpage', url: 'https://www.startpage.com/sp/search?query=' },
  wikipedia: { label: 'Wikipedia', url: 'https://en.wikipedia.org/w/index.php?search=' },
};

const DEFAULTS = {
  theme: 'system',
  engine: 'duckduckgo',
  homepage: 'start',
  blocker: true,
  hibernation: true,
  bookmarksBar: false,
  restore: true,
  zoom: 100,
};

const WORKSPACE_COLORS = ['#3b82f6', '#a855f7', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899'];
const SLEEP_AFTER = 10 * 60 * 1000;

const DEFAULT_DIALS = [
  { title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Main_Page' },
  { title: 'Hacker News', url: 'https://news.ycombinator.com/' },
  { title: 'GitHub', url: 'https://github.com/' },
  { title: 'DuckDuckGo', url: 'https://duckduckgo.com/' },
  { title: 'MDN', url: 'https://developer.mozilla.org/en-US/' },
  { title: 'YouTube', url: 'https://www.youtube.com/' },
];

const SHORTCUTS = [
  ['New tab', ['Ctrl', 'T']],
  ['Close tab', ['Ctrl', 'W']],
  ['Reopen closed tab', ['Ctrl', 'Shift', 'T']],
  ['Next / previous tab', ['Ctrl', 'Tab']],
  ['Jump to tab 1–9', ['Ctrl', '1…9']],
  ['Focus address bar', ['Ctrl', 'L']],
  ['Find in page', ['Ctrl', 'F']],
  ['Search open tabs', ['Ctrl', 'Shift', 'A']],
  ['Bookmark page', ['Ctrl', 'D']],
  ['Reload', ['Ctrl', 'R']],
  ['Zoom in / out / reset', ['Ctrl', '+/-/0']],
  ['Back / forward', ['Alt', '←/→']],
  ['Home', ['Alt', 'Home']],
  ['Reader mode', ['Ctrl', 'Shift', 'R']],
  ['Private workspace', ['Ctrl', 'Shift', 'N']],
];

/* ------------------------------------------------------------------ store */

const store = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore quota errors */
    }
  },
};

/* ------------------------------------------------------------------ state */

let settings = { ...DEFAULTS, ...store.get('browser.settings', {}) };
let workspaces = store.get('browser.workspaces', [{ id: 'w1', name: 'Personal', color: WORKSPACE_COLORS[0], private: false }]);
let activeWorkspaceId = store.get('browser.activeWorkspace', workspaces[0]?.id);
let bookmarks = store.get('browser.bookmarks', [
  { title: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Main_Page' },
  { title: 'Hacker News', url: 'https://news.ycombinator.com/' },
]);
let history = store.get('browser.history', []);
let notes = store.get('browser.notes', []);
let feeds = store.get('browser.feeds', [{ url: 'https://hnrss.org/frontpage', title: 'Hacker News' }]);
let downloads = store.get('browser.downloads', []);
let dials = store.get('browser.dials', DEFAULT_DIALS);
let zoomByHost = store.get('browser.zoomByHost', {});
let webPanelUrl = store.get('browser.webpanel', 'https://www.wikipedia.org/');

const tabs = [];
let activeId = null;
let restoringSession = false;
let closedStack = [];
let currentPanel = null;
let feedCache = new Map();
let findState = { query: '', total: 0, index: 0 };
let progressTimer = null;
let blockedCount = 0;
let activeGame = null;
let releasesState = null;
let releaseFilter = 'all';
let expandedReleaseGroups = new Set();
let sitePermissions = store.get('browser.permissions', {});
let securityState = { host: '', data: null, error: null };
let securityToken = 0;

/* ---------------------------------------------------------------- helpers */

const uid = () => Math.random().toString(36).slice(2, 10);
const hostOf = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url || '';
  }
};
const safeDecode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const avatarTheme = (host) => {
  const source = host || '?';
  const letter = (source.match(/[a-z0-9]/i) || ['?'])[0].toUpperCase();
  let hash = 0;
  for (const char of source) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return { letter, color: `hsl(${hash}, 42%, 40%)` };
};

function iconify(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

function faviconNode(url, className = 'tab-favicon') {
  const span = document.createElement('span');
  span.className = className;
  if (!url) {
    span.classList.add('is-empty');
    span.appendChild(iconify('globe'));
    return span;
  }
  const { letter, color } = avatarTheme(hostOf(url));
  span.style.background = color;
  span.textContent = letter;
  if (url) {
    const img = document.createElement('img');
    img.src = `/api/favicon?url=${encodeURIComponent(url)}`;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => img.remove());
    span.appendChild(img);
  }
  return span;
}

function toast(message, type = '') {
  el.toast.textContent = message;
  el.toast.className = 'toast' + (type === 'error' ? ' is-error' : '');
  el.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2600);
}

function isAddressInput(raw) {
  return (
    /^https?:\/\//i.test(raw) ||
    /^[\w-]+(\.[\w-]+)+(\:\d+)?([/?#].*)?$/.test(raw) ||
    /^localhost(:\d+)?([/?#].*)?$/i.test(raw) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/.test(raw)
  );
}

function normalizeInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[\w-]+(\.[\w-]+)+(\:\d+)?([/?#].*)?$/.test(raw)) return 'https://' + raw;
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(raw)) return 'http://' + raw;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/.test(raw)) return 'http://' + raw;
  const engine = ENGINES[settings.engine] || ENGINES.duckduckgo;
  // Dials and panels need a real URL, so a local engine falls back to
  // DuckDuckGo there; navigation uses resolveAddress() instead.
  return (engine.local ? ENGINES.duckduckgo : engine).url + encodeURIComponent(raw);
}

/** Turn an address-bar entry into either a URL or an in-app search query. */
function resolveAddress(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const engine = ENGINES[settings.engine] || ENGINES.duckduckgo;
  if (engine.local && !isAddressInput(raw)) return { query: raw };
  const url = normalizeInput(raw);
  return url ? { url } : null;
}

const proxyUrl = (url) => '/p/' + url;
const readerUrl = (url) => '/reader?url=' + encodeURIComponent(url);

function currentTarget(href) {
  try {
    const parsed = new URL(href, location.href);
    if (!parsed.pathname.startsWith('/p/')) return null;
    return safeDecode(parsed.pathname.slice(3) + parsed.search + parsed.hash);
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- settings */

function saveSettings() {
  store.set('browser.settings', settings);
}

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme;
}

async function applyBlocker() {
  try {
    await fetch('/api/blocker', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: settings.blocker }),
    });
  } catch {
    /* the shield hint is best effort */
  }
}

function safe(step, label) {
  try {
    step();
  } catch (error) {
    console.error(`[browser] ${label} failed:`, error);
  }
}

async function refreshStats() {
  try {
    const response = await fetch('/api/stats');
    const data = await response.json();
    blockedCount = data.blocked;
    el['status-blocked'].textContent = `Shield ${blockedCount}`;
    el['shield-stat'].textContent = `${data.blocked.toLocaleString()} requests blocked · ${data.trackers} tracker domains`;
  } catch {
    /* stats are decorative */
  }
}

/* -------------------------------------------------------------------- tabs */

function activeTab() {
  return tabs.find((tab) => tab.id === activeId) || null;
}

function workspacePrivate() {
  return Boolean(workspaces.find((space) => space.id === activeWorkspaceId)?.private);
}

function makeTab({ id = uid(), workspaceId = activeWorkspaceId, title = 'New tab', url = null } = {}) {
  const tab = {
    id,
    workspaceId,
    url: null,
    title,
    stack: [],
    index: -1,
    zoom: null,
    reading: false,
    game: null,
    insecureDismissed: false,
    sleeping: false,
    loading: false,
    lastActive: Date.now(),
  };

  const frame = document.createElement('iframe');
  frame.className = 'frame';
  frame.hidden = true;
  frame.setAttribute('referrerpolicy', 'no-referrer');
  // No top-level navigation and no escape hatch: a proxied page cannot take the
  // browser window somewhere else or break out of its frame.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads');
  // Lets embedded players (YouTube Shorts and friends) go fullscreen.
  frame.setAttribute('allowfullscreen', '');
  // Camera, microphone, location, notifications and clipboard reads are denied
  // until the user grants them per site in the Security Center.
  frame.setAttribute('allow', frameAllow(url ? hostOf(url) : ''));
  frame.addEventListener('load', () => onFrameLoad(tab));
  tab.frame = frame;
  el.frames.appendChild(frame);
  tabs.push(tab);

  if (url) {
    tab.url = url;
    tab.title = title === 'New tab' ? hostOf(url) : title;
    frame.src = proxyUrl(url);
  }
  return tab;
}

function createTab({ url = null, workspaceId = activeWorkspaceId } = {}) {
  const tab = makeTab({ workspaceId });
  setActive(tab);
  if (url) navigate(tab, url);
  return tab;
}

function setActive(tab) {
  if (!tab) return;
  activeId = tab.id;
  activeWorkspaceId = tab.workspaceId;
  for (const other of tabs) other.frame.hidden = other.id !== tab.id;
  if (tab.sleeping) wakeTab(tab);
  tab.lastActive = Date.now();
  if (tab.search) {
    stopGame();
    el['game-view'].hidden = true;
    tab.frame.hidden = true;
    el.start.hidden = true;
    el['search-view'].hidden = false;
    el['search-input'].value = tab.search;
    renderSearchPanel(tab);
    if (!tab.searchData && !tab.searchLoading && !tab.searchError) runSearch(tab, tab.search);
  } else if (tab.game) {
    tab.frame.hidden = true;
    el.start.hidden = true;
    el['search-view'].hidden = true;
    el['game-view'].hidden = false;
    showGame(tab.game);
  } else {
    stopGame();
    el['game-view'].hidden = true;
    el['search-view'].hidden = true;
    tab.frame.hidden = !tab.url;
    el.start.hidden = Boolean(tab.url);
  }
  renderTabs();
  renderWorkspaces();
  syncChrome();
  saveSession();
  if (!el.findbar.hidden) setTimeout(() => runFind(findState.query), 60);
}

function wakeTab(tab) {
  tab.sleeping = false;
  if (!tab.url) return;
  tab.frame.src = tab.reading ? readerUrl(tab.url) : proxyUrl(tab.url);
}

function closeTab(tab) {
  const index = tabs.indexOf(tab);
  if (index === -1) return;
  if (tab.game && tab.id === activeId) {
    stopGame();
    el['game-view'].hidden = true;
  }
  closedStack.push({ url: tab.url, title: tab.title, workspaceId: tab.workspaceId });

  const siblingsBefore = tabs.filter((item) => item.workspaceId === tab.workspaceId);
  const position = siblingsBefore.indexOf(tab);
  const wasActive = tab.id === activeId;

  tab.frame.remove();
  tabs.splice(index, 1);

  if (!tabs.length) {
    createTab();
    return;
  }

  if (wasActive) {
    const siblings = tabs.filter((item) => item.workspaceId === tab.workspaceId);
    if (siblings.length) {
      setActive(siblings[Math.min(position, siblings.length - 1)]);
    } else {
      const fallback = tabs[tabs.length - 1];
      activeWorkspaceId = fallback.workspaceId;
      setActive(fallback);
    }
  } else {
    renderTabs();
    saveSession();
  }
}

function renderTabs() {
  if (!el.tabs) return;
  el.tabs.replaceChildren();
  const visible = tabs.filter((tab) => tab.workspaceId === activeWorkspaceId);

  for (const tab of visible) {
    const node = document.createElement('div');
    node.className = 'tab' + (tab.id === activeId ? ' is-active' : '') + (tab.sleeping ? ' is-sleeping' : '');
    node.title = tab.url ? `${tab.title}\n${tab.url}` : tab.search ? tab.title : 'New tab';

    if (tab.search) {
      const mark = document.createElement('span');
      mark.className = 'tab-favicon is-buffy';
      mark.appendChild(iconify('buffy-mark'));
      node.appendChild(mark);
    } else {
      node.appendChild(faviconNode(tab.url));
    }
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.sleeping ? `${tab.title} · sleeping` : tab.title || 'New tab';
    node.appendChild(title);

    const close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.setAttribute('aria-label', 'Close tab');
    close.appendChild(iconify('close'));
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      closeTab(tab);
    });
    node.appendChild(close);

    node.addEventListener('click', () => setActive(tab));
    node.addEventListener('auxclick', (event) => {
      if (event.button === 1) closeTab(tab);
    });
    el.tabs.appendChild(node);
  }
}

/* ------------------------------------------------------------- workspaces */

function saveWorkspaces() {
  store.set('browser.workspaces', workspaces);
  store.set('browser.activeWorkspace', activeWorkspaceId);
}

function renderWorkspaces() {
  if (!el.workspaces) return;
  el.workspaces.replaceChildren();
  for (const space of workspaces) {
    const dot = document.createElement('button');
    dot.className = 'workspace-dot' + (space.id === activeWorkspaceId ? ' is-active' : '');
    dot.style.setProperty('--dot', space.color || WORKSPACE_COLORS[0]);
    const label = String(space.name || 'Workspace');
    dot.title = `${label}${space.private ? ' · private' : ''} — double-click to rename`;
    if (space.private) dot.appendChild(iconify('shield-off'));
    else dot.textContent = label.slice(0, 1).toUpperCase();
    dot.addEventListener('click', () => switchWorkspace(space.id));
    dot.addEventListener('dblclick', () => {
      const name = window.prompt('Workspace name', space.name);
      if (name && name.trim()) {
        space.name = name.trim();
        saveWorkspaces();
        renderWorkspaces();
        syncChrome();
      }
    });
    el.workspaces.appendChild(dot);
  }
}

function switchWorkspace(id) {
  activeWorkspaceId = id;
  saveWorkspaces();
  const existing = tabs.find((tab) => tab.workspaceId === id);
  if (existing) {
    setActive(existing);
  } else {
    const tab = makeTab({ workspaceId: id });
    setActive(tab);
    showStart(tab);
  }
  renderWorkspaces();
  syncChrome();
}

function newWorkspace(privateSpace = false) {
  const space = {
    id: uid(),
    name: privateSpace ? 'Private' : `Workspace ${workspaces.length + 1}`,
    color: privateSpace ? '#ef4444' : WORKSPACE_COLORS[workspaces.length % WORKSPACE_COLORS.length],
    private: privateSpace,
  };
  workspaces.push(space);
  saveWorkspaces();
  switchWorkspace(space.id);
  renderWorkspaces();
  toast(privateSpace ? 'Private workspace — history is not saved' : 'Workspace created');
}

/* -------------------------------------------------------------- navigation */

function saveSession() {
  if (!settings.restore || restoringSession) return;
  store.set(
    'browser.tabs',
    tabs.map((tab) => ({
      id: tab.id,
      workspaceId: tab.workspaceId,
      url: tab.url,
      title: tab.title,
      stack: tab.stack,
      index: tab.index,
      reading: tab.reading,
      game: tab.game,
      search: tab.search || null,
    }))
  );
  store.set('browser.activeTab', activeId);
  store.set('browser.activeWorkspace', activeWorkspaceId);
}

function restoreSession() {
  // Frame load events fire while the tabs are being rebuilt and would save a
  // half-restored session with no active tab; hold writes until the end.
  restoringSession = true;
  const wanted = store.get('browser.activeTab', null);
  const savedSpaces = store.get('browser.workspaces', null);
  if (settings.restore && Array.isArray(savedSpaces) && savedSpaces.length) {
    workspaces = savedSpaces;
    activeWorkspaceId = store.get('browser.activeWorkspace', workspaces[0].id);
  }
  if (!workspaces.length) {
    workspaces = [{ id: 'w1', name: 'Personal', color: WORKSPACE_COLORS[0], private: false }];
    activeWorkspaceId = workspaces[0].id;
  }

  const savedTabs = settings.restore ? store.get('browser.tabs', null) : null;
  if (Array.isArray(savedTabs) && savedTabs.length) {
    for (const saved of savedTabs) {
      const workspaceId = workspaces.some((space) => space.id === saved.workspaceId) ? saved.workspaceId : workspaces[0].id;
      const tab = makeTab({ id: saved.id || uid(), workspaceId, title: saved.title || 'New tab', url: saved.url || null });
      tab.stack = Array.isArray(saved.stack) ? saved.stack : tab.url ? [tab.url] : [];
      tab.index = typeof saved.index === 'number' ? saved.index : tab.stack.length - 1;
      if (saved.game && GAMES[saved.game]) {
        tab.game = saved.game;
        tab.title = GAMES[saved.game].title;
        tab.url = null;
        tab.frame.src = 'about:blank';
      } else if (saved.search) {
        tab.search = String(saved.search);
        tab.url = null;
        tab.title = saved.title || `${tab.search} — Buffy Search`;
        tab.frame.src = 'about:blank';
      } else {
        tab.reading = Boolean(saved.reading && tab.url);
        if (tab.url && tab.reading) tab.frame.src = readerUrl(tab.url);
      }
    }
  }

  restoringSession = false;
  if (!tabs.length) {
    createTab();
    return;
  }
  setActive(tabs.find((tab) => tab.id === wanted) || tabs[0]);
}

function showStart(tab = activeTab()) {
  if (!tab) return;
  tab.game = null;
  tab.search = null;
  stopGame();
  el['game-view'].hidden = true;
  el['search-view'].hidden = true;
  tab.url = null;
  tab.title = 'New tab';
  tab.stack = [];
  tab.index = -1;
  tab.reading = false;
  tab.loading = false;
  tab.frame.src = 'about:blank';
  tab.frame.hidden = true;
  el.start.hidden = false;
  renderTabs();
  syncChrome();
  saveSession();
}

/* -------------------------------------------------------------- buffy search */

const SEARCH_SOURCES = {
  web: { label: 'Web', color: '#8b5cf6' },
  wikipedia: { label: 'Wikipedia', color: '#94a3b8' },
  news: { label: 'Hacker News', color: '#f97316' },
  stack: { label: 'Stack Overflow', color: '#f59e0b' },
  github: { label: 'GitHub', color: '#22d3ee' },
  books: { label: 'Open Library', color: '#2dd4bf' },
};

const sourceMeta = (key) => SEARCH_SOURCES[key] || { label: String(key || 'Web'), color: '#8b5cf6' };

function searchHost(url) {
  try {
    let host = new URL(url).hostname.replace(/^www\./, '');
    // Drop a language subdomain so en.wikipedia.org still reads as Wikipedia.
    const labels = host.split('.');
    if (labels.length >= 3 && labels[0].length === 2) host = labels.slice(1).join('.');
    return host;
  } catch {
    return '';
  }
}

function searchMark(extra = '') {
  const mark = iconify('buffy-mark');
  mark.classList.add('search-mark');
  if (extra) mark.classList.add(extra);
  return mark;
}

function openSearch(tab, query, { push = true } = {}) {
  const q = String(query || '').trim();
  if (!tab || !q) return;
  tab.game = null;
  stopGame();
  el['game-view'].hidden = true;
  tab.search = q;
  tab.searchData = null;
  tab.searchError = null;
  tab.searchFilter = 'all';
  tab.url = null;
  tab.title = `${q} — Buffy Search`;
  if (push) {
    const entry = `buffy://search?q=${encodeURIComponent(q)}`;
    tab.stack = tab.stack.slice(0, tab.index + 1);
    if (tab.stack[tab.stack.length - 1] !== entry) tab.stack.push(entry);
    tab.index = tab.stack.length - 1;
  }
  tab.reading = false;
  tab.loading = false;
  tab.frame.src = 'about:blank';
  tab.frame.hidden = true;
  el.start.hidden = true;
  el['search-view'].hidden = false;
  el['search-input'].value = q;
  renderTabs();
  syncChrome();
  saveSession();
  runSearch(tab, q);
}

async function runSearch(tab, query) {
  if (!tab || !query) return;
  tab.searchLoading = true;
  tab.searchError = null;
  const token = (tab.searchToken || 0) + 1;
  tab.searchToken = token;
  if (tab.id === activeId) renderSearchPanel(tab);

  try {
    const response = await fetch('/api/search?q=' + encodeURIComponent(query));
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || 'Search failed');
    if (tab.searchToken !== token) return;
    tab.searchData = data;
  } catch (error) {
    if (tab.searchToken !== token) return;
    tab.searchError = error.message || 'Search failed';
  } finally {
    if (tab.searchToken === token) {
      tab.searchLoading = false;
      if (tab.id === activeId) renderSearchPanel(tab);
    }
  }
}

function searchResultNode(tab, item, index = 0) {
  const info = sourceMeta(item.source);
  const host = searchHost(item.url);

  const article = document.createElement('article');
  article.className = 'search-result';
  article.tabIndex = 0;
  article.setAttribute('role', 'link');
  article.setAttribute('aria-label', item.title || item.url);
  article.style.setProperty('--src-color', info.color);
  article.style.animationDelay = `${Math.min(index, 14) * 26}ms`;

  const tile = document.createElement('span');
  tile.className = 'search-domain';
  tile.textContent = (host.match(/[a-z0-9]/i) || ['?'])[0].toUpperCase();

  const main = document.createElement('div');
  main.className = 'search-result-main';
  const top = document.createElement('div');
  top.className = 'search-result-top';
  const title = document.createElement('span');
  title.className = 'search-result-title';
  title.textContent = item.title || item.url;
  const badge = document.createElement('span');
  badge.className = 'search-source';
  const dot = document.createElement('i');
  dot.className = 'dot';
  const badgeText = document.createElement('span');
  badgeText.textContent = info.label;
  badge.append(dot, badgeText);
  top.append(title, badge);

  const shownUrl = document.createElement('div');
  shownUrl.className = 'search-result-url';
  shownUrl.textContent = String(item.url).replace(/^https?:\/\//, '').replace(/\/$/, '');

  const snippet = document.createElement('p');
  snippet.className = 'search-result-snippet';
  snippet.textContent = item.snippet || '';

  main.append(top, shownUrl, snippet);

  const arrow = document.createElement('span');
  arrow.className = 'search-result-arrow';
  arrow.appendChild(iconify('external'));

  article.append(tile, main, arrow);
  const open = () => navigate(tab, item.url);
  article.addEventListener('click', open);
  article.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  });
  return article;
}

function searchSkeleton() {
  const card = document.createElement('div');
  card.className = 'search-result is-skeleton';
  const tile = document.createElement('span');
  tile.className = 'search-domain';
  tile.style.setProperty('--src-color', '#475569');
  const main = document.createElement('div');
  main.className = 'search-result-main';
  for (const width of ['58%', '34%', '92%']) {
    const line = document.createElement('div');
    line.className = 'search-skeleton-line';
    line.style.width = width;
    main.appendChild(line);
  }
  card.append(tile, main);
  return card;
}

function searchState({ title, body, action, onAction }) {
  const wrap = document.createElement('div');
  wrap.className = 'search-state';
  wrap.appendChild(searchMark('search-mark-lg'));
  const heading = document.createElement('h3');
  heading.textContent = title;
  const text = document.createElement('p');
  text.textContent = body;
  wrap.append(heading, text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button small';
    button.textContent = action;
    button.addEventListener('click', onAction);
    wrap.appendChild(button);
  }
  return wrap;
}

function renderSearchPanel(tab) {
  if (!tab || !tab.search) return;
  const meta = el['search-meta'];
  const chips = el['search-sources'];
  const list = el['search-results'];
  if (!meta || !chips || !list) return;

  chips.replaceChildren();
  list.replaceChildren();
  const data = tab.searchData;

  if (tab.searchLoading && !data) {
    meta.textContent = `Searching six sources for “${tab.search}”…`;
    for (let index = 0; index < 4; index += 1) list.appendChild(searchSkeleton());
    return;
  }

  if (tab.searchError) {
    meta.textContent = '';
    list.appendChild(
      searchState({
        title: "That search didn't land",
        body: tab.searchError,
        action: 'Try again',
        onAction: () => runSearch(tab, tab.search),
      })
    );
    return;
  }

  if (!data) {
    meta.textContent = '';
    return;
  }

  const count = data.results.length;
  const sourceCount = Object.keys(data.sources).length;
  meta.textContent = count
    ? `${count} result${count === 1 ? '' : 's'} · ${sourceCount} sources · ${(data.tookMs / 1000).toFixed(2)} s`
    : '';

  if (!count) {
    list.appendChild(
      searchState({
        title: `No hits for “${tab.search}”`,
        body: "Buffy's independent web index is small. Try fewer or different words, or hand this one to DuckDuckGo.",
        action: 'Search DuckDuckGo',
        onAction: () => navigate(tab, 'https://duckduckgo.com/?q=' + encodeURIComponent(tab.search)),
      })
    );
    return;
  }

  const filter = tab.searchFilter || 'all';
  const chip = (key, label, n, color) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-chip' + (filter === key ? ' is-active' : '');
    button.style.setProperty('--src-color', color);
    const dot = document.createElement('i');
    dot.className = 'dot';
    const text = document.createElement('span');
    text.textContent = label;
    const total = document.createElement('b');
    total.textContent = n;
    button.append(dot, text, total);
    button.addEventListener('click', () => {
      tab.searchFilter = key;
      renderSearchPanel(tab);
    });
    chips.appendChild(button);
  };
  chip('all', 'All', count, '#8b5cf6');
  for (const [key, n] of Object.entries(data.sources)) {
    const info = sourceMeta(key);
    chip(key, info.label, n, info.color);
  }

  const shown = filter === 'all' ? data.results : data.results.filter((item) => item.source === filter);
  if (!shown.length) {
    const empty = document.createElement('p');
    empty.className = 'search-empty';
    empty.textContent = 'Nothing in this source for that query.';
    list.appendChild(empty);
    return;
  }
  shown.forEach((item, index) => list.appendChild(searchResultNode(tab, item, index)));
}

function navigate(tab, input, { push = true } = {}) {
  if (!tab) return;
  const target = resolveAddress(input);
  if (!target) return;
  if (target.query) return openSearch(tab, target.query, { push });
  const url = target.url;

  tab.search = null;
  el['search-view'].hidden = true;
  tab.url = url;
  tab.title = hostOf(url);
  tab.reading = false;
  tab.sleeping = false;
  tab.insecureDismissed = false;
  securityState = { host: '', data: null, error: null };
  if (tab.game) {
    tab.game = null;
    stopGame();
    el['game-view'].hidden = true;
  }
  tab.zoom = zoomByHost[hostOf(url)] ?? tab.zoom;
  applyFramePermissions(tab);

  if (push) {
    tab.stack = tab.stack.slice(0, tab.index + 1);
    tab.stack.push(url);
    tab.index = tab.stack.length - 1;
  }

  startLoading(tab);
  tab.frame.src = proxyUrl(url);
  tab.frame.hidden = false;
  tab.frame.style.zoom = String((tab.zoom ?? settings.zoom) / 100);
  el.start.hidden = true;
  recordHistory(url, tab.title);
  renderTabs();
  if (tab.id === activeId) syncChrome();
  saveSession();
}

function recordHistory(url, title) {
  if (!url || workspacePrivate()) return;
  if (history[0]?.url === url) {
    if (title) history[0].title = title;
  } else {
    history.unshift({ url, title: title || hostOf(url), at: Date.now() });
    history = history.slice(0, 300);
    store.set('browser.history', history);
  }
  renderRecent();
  if (currentPanel === 'history') renderHistory();
}

function startLoading(tab) {
  tab.loading = true;
  tab.lastActive = Date.now();
  if (tab.id !== activeId) return;
  el.progress.classList.remove('is-done');
  el.progress.classList.add('is-loading');
  el['status-pill'].textContent = 'Loading';
  el['status-pill'].classList.remove('is-error');
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => finishLoading(tab), 12_000);
}

function finishLoading(tab) {
  clearTimeout(progressTimer);
  tab.loading = false;
  if (tab.id !== activeId) return;
  el.progress.classList.remove('is-loading');
  el.progress.classList.add('is-done');
  setTimeout(() => {
    if (!tab.loading) el.progress.classList.remove('is-done');
  }, 420);
}

function onFrameLoad(tab) {
  finishLoading(tab);

  let loaded = null;

  try {
    const href = tab.frame.contentWindow?.location?.href;
    if (href) loaded = currentTarget(href);
  } catch {
    /* the page may be isolated from us; keep the tab's own address */
  }
  if (loaded) {
    if (loaded !== tab.url) {
      tab.url = loaded;
      tab.reading = false;
      tab.stack = tab.stack.slice(0, tab.index + 1);
      tab.stack.push(loaded);
      tab.index = tab.stack.length - 1;
      recordHistory(loaded);
    }
    tab.sleeping = false;
  }

  try {
    const title = tab.frame.contentDocument?.title?.trim();
    if (title) tab.title = title;
    else if (loaded) tab.title = hostOf(loaded);
  } catch {
    if (loaded) tab.title = hostOf(loaded);
  }

  // Let browser shortcuts work while the page has focus.
  try {
    const doc = tab.frame.contentDocument;
    if (doc && !doc.__browserShortcuts) {
      doc.__browserShortcuts = true;
      doc.addEventListener('keydown', (event) => handleKey(event), true);
    }
  } catch {
    /* cross-origin pages cannot forward keys */
  }

  applyFramePermissions(tab);

  if (tab.id === activeId) {
    el.start.hidden = Boolean(tab.url) || Boolean(tab.game) || Boolean(tab.search);
    syncChrome();
    if (!el.findbar.hidden) setTimeout(() => runFind(findState.query), 80);
    if (currentPanel === 'security') setTimeout(loadSecurity, 150);
  }
  renderTabs();
  saveSession();
}

function go(delta) {
  const tab = activeTab();
  if (!tab) return;
  const next = tab.index + delta;
  if (next < 0 || next >= tab.stack.length) return;
  const entry = tab.stack[next];
  tab.index = next;
  if (entry.startsWith('buffy://search?q=')) {
    openSearch(tab, safeDecode(entry.slice('buffy://search?q='.length)), { push: false });
    return;
  }
  tab.url = entry;
  tab.title = hostOf(tab.url);
  tab.reading = false;
  startLoading(tab);
  tab.frame.src = proxyUrl(tab.url);
  renderTabs();
  syncChrome();
  saveSession();
}

function reload() {
  const tab = activeTab();
  if (!tab) return;
  if (tab.search) return runSearch(tab, tab.search);
  if (!tab.url) return;
  startLoading(tab);
  tab.frame.src = tab.reading ? readerUrl(tab.url) : proxyUrl(tab.url);
  syncChrome();
}

function goHome() {
  const tab = activeTab();
  if (!tab) return;
  if (settings.homepage && settings.homepage !== 'start') navigate(tab, settings.homepage);
  else showStart(tab);
}

/* ------------------------------------------------------------------ chrome */

function syncChrome() {
  const tab = activeTab();
  if (!tab) return;

  if (document.activeElement !== el.address) el.address.value = tab.game ? '' : tab.search || tab.url || '';
  const insecure = Boolean(tab.url) && tab.url.startsWith('http://');
  el['site-info'].classList.toggle('is-insecure', insecure);
  el['site-info'].title = tab.search
    ? 'Buffy Search — built in, no tracking'
    : !tab.url
      ? 'Site information'
      : insecure
        ? 'Not secure — this page uses plain HTTP'
        : 'Secure connection (HTTPS)';
  syncInsecureBanner(tab);

  el.back.disabled = tab.index <= 0;
  el.forward.disabled = tab.index >= tab.stack.length - 1;
  el.start.hidden = Boolean(tab.url) || Boolean(tab.game) || Boolean(tab.search);

  const isBookmarked = Boolean(tab.url && bookmarks.some((item) => item.url === tab.url));
  el.star.textContent = isBookmarked ? '★' : '☆';
  el.star.classList.toggle('is-on', isBookmarked);

  el.reader.classList.toggle('is-on', tab.reading);
  el.shield.classList.toggle('is-on', settings.blocker);
  el.shield.title = settings.blocker ? 'Shield on — ads and trackers blocked' : 'Shield off';

  const zoom = tab.zoom ?? settings.zoom;
  el['zoom-value'].textContent = `${zoom}%`;
  el['status-zoom'].textContent = `${zoom}%`;
  tab.frame.style.zoom = String(zoom / 100);

  const workspace = workspaces.find((space) => space.id === activeWorkspaceId);
  el['status-workspace'].textContent = workspace ? workspace.name : '';
  el['status-url'].textContent = tab.game ? GAMES[tab.game].title : tab.search ? `Search: ${tab.search}` : tab.url || 'New tab';
  el['status-blocked'].textContent = `Shield ${blockedCount}`;
  if (tab.game) {
    el['status-pill'].textContent = 'Game';
    el['status-pill'].className = 'pill';
  } else if (tab.search) {
    el['status-pill'].textContent = 'Buffy';
    el['status-pill'].className = 'pill is-search';
  } else if (workspace?.private) {
    el['status-pill'].textContent = 'Private';
    el['status-pill'].className = 'pill is-private';
  } else if (tab.reading) {
    el['status-pill'].textContent = 'Reader';
    el['status-pill'].className = 'pill';
  } else if (tab.loading) {
    el['status-pill'].textContent = 'Loading';
    el['status-pill'].className = 'pill';
  } else {
    el['status-pill'].textContent = tab.url ? 'Proxied' : 'Ready';
    el['status-pill'].className = 'pill';
  }
  document.title = `${tab.title || 'New tab'} — Browser`;
  const localEngine = Boolean((ENGINES[settings.engine] || {}).local);
  const placeholder = localEngine ? 'Search with Buffy Search or enter an address' : 'Search the web or enter an address';
  el.address.placeholder = placeholder;
  el['start-input'].placeholder = placeholder;
}

/* -------------------------------------------------------------------- find */

function clearFind(frame) {
  try {
    const doc = frame.contentDocument;
    if (!doc) return;
    for (const mark of doc.querySelectorAll('mark[data-find]')) {
      mark.replaceWith(doc.createTextNode(mark.textContent));
    }
    doc.body?.normalize();
  } catch {
    /* page changed */
  }
}

function runFind(query) {
  const tab = activeTab();
  let doc = null;
  try {
    doc = tab?.frame?.contentDocument || null;
  } catch {
    doc = null;
  }
  if (!doc) return;

  findState.query = query || '';
  clearFind(tab.frame);
  findState.total = 0;
  findState.index = 0;

  if (!findState.query.trim()) {
    el['find-count'].textContent = '0/0';
    return;
  }

  if (!doc.body) return;

  const needle = findState.query.toLowerCase();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT|SELECT)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  for (const node of nodes) {
    const haystack = node.nodeValue.toLowerCase();
    let index = haystack.indexOf(needle);
    if (index === -1) continue;
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    while (index !== -1) {
      fragment.appendChild(doc.createTextNode(node.nodeValue.slice(cursor, index)));
      const mark = doc.createElement('mark');
      mark.dataset.find = '1';
      mark.textContent = node.nodeValue.slice(index, index + needle.length);
      mark.style.cssText = 'background:#ffd54a;color:#111;border-radius:2px;padding:0 1px;scroll-margin:80px';
      fragment.appendChild(mark);
      findState.total += 1;
      cursor = index + needle.length;
      index = haystack.indexOf(needle, cursor);
    }
    fragment.appendChild(doc.createTextNode(node.nodeValue.slice(cursor)));
    node.replaceWith(fragment);
  }

  if (findState.total) focusMatch(0);
  else el['find-count'].textContent = '0/0';
}

function focusMatch(index) {
  const tab = activeTab();
  if (!tab) return;
  let marks = [];
  try {
    marks = Array.from(tab.frame.contentDocument?.querySelectorAll('mark[data-find]') || []);
  } catch {
    marks = [];
  }
  if (!marks.length) {
    el['find-count'].textContent = '0/0';
    return;
  }
  findState.index = ((index % marks.length) + marks.length) % marks.length;
  marks.forEach((mark, position) => {
    mark.style.background = position === findState.index ? '#ff9f1a' : '#ffd54a';
  });
  marks[findState.index].scrollIntoView({ block: 'center', behavior: 'smooth' });
  el['find-count'].textContent = `${findState.index + 1}/${marks.length}`;
}

function toggleFind(force) {
  const show = force ?? el.findbar.hidden;
  el.findbar.hidden = !show;
  if (show) {
    el['find-input'].focus();
    el['find-input'].select();
    runFind(el['find-input'].value);
  } else {
    clearFind(activeTab()?.frame || document.createElement('iframe'));
    el['find-input'].value = '';
    el['find-count'].textContent = '0/0';
  }
}

/* ------------------------------------------------------------ misc actions */

function toggleReader() {
  const tab = activeTab();
  if (!tab?.url) return toast('Open a page first', 'error');
  tab.reading = !tab.reading;
  startLoading(tab);
  tab.frame.src = tab.reading ? readerUrl(tab.url) : proxyUrl(tab.url);
  syncChrome();
  toast(tab.reading ? 'Reader mode on' : 'Reader mode off');
  saveSession();
}

function setZoom(value) {
  const tab = activeTab();
  if (!tab) return;
  const next = Math.min(200, Math.max(50, value));
  tab.zoom = next;
  if (tab.url) zoomByHost[hostOf(tab.url)] = next;
  store.set('browser.zoomByHost', zoomByHost);
  syncChrome();
}

function popOutVideo() {
  const tab = activeTab();
  try {
    const doc = tab?.frame?.contentDocument;
    const videos = Array.from(doc?.querySelectorAll('video') || []).filter((video) => video.readyState > 0);
    if (!videos.length) return toast('No video found on this page', 'error');
    const video = videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (!video.requestPictureInPicture) return toast('Picture-in-picture is not supported here', 'error');
    video
      .requestPictureInPicture()
      .then(() => toast('Video popped out'))
      .catch(() => toast('This video will not pop out', 'error'));
  } catch {
    toast('No video found on this page', 'error');
  }
}

function savePage() {
  const tab = activeTab();
  if (!tab?.url) return toast('Nothing to save', 'error');
  const name = (tab.title || hostOf(tab.url)).replace(/[^\w\-. ]+/g, '').trim().slice(0, 60) || 'page';
  const anchor = document.createElement('a');
  anchor.href = `/api/download?url=${encodeURIComponent(tab.url)}`;
  anchor.download = `${name}.html`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  downloads.unshift({ name: `${name}.html`, url: tab.url, at: Date.now() });
  downloads = downloads.slice(0, 40);
  store.set('browser.downloads', downloads);
  renderDownloads();
  toast('Saving page…');
}

/* --------------------------------------------------------------- bookmarks */

function toggleBookmark(url = activeTab()?.url, title = activeTab()?.title) {
  if (!url) return toast('Open a page first', 'error');
  const index = bookmarks.findIndex((item) => item.url === url);
  if (index >= 0) bookmarks.splice(index, 1);
  else bookmarks.unshift({ title: title || hostOf(url), url });
  store.set('browser.bookmarks', bookmarks);
  renderBookmarks();
  renderBookmarksBar();
  syncChrome();
  toast(index >= 0 ? 'Bookmark removed' : 'Bookmarked');
}

function renderBookmarks() {
  el['bookmark-list'].replaceChildren();
  if (!bookmarks.length) {
    el['bookmark-list'].appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No bookmarks yet. Press Ctrl+D on any page.' }));
    return;
  }
  for (const item of bookmarks) {
    const row = document.createElement('button');
    row.className = 'row';
    row.type = 'button';
    row.appendChild(faviconNode(item.url));
    const text = document.createElement('div');
    text.className = 'row-text';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = item.title || hostOf(item.url);
    const url = document.createElement('div');
    url.className = 'row-url';
    url.textContent = hostOf(item.url);
    text.append(title, url);
    row.appendChild(text);
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = 'Remove bookmark';
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      bookmarks = bookmarks.filter((entry) => entry.url !== item.url);
      store.set('browser.bookmarks', bookmarks);
      renderBookmarks();
      renderBookmarksBar();
      syncChrome();
    });
    row.appendChild(remove);
    row.addEventListener('click', () => navigate(activeTab(), item.url));
    el['bookmark-list'].appendChild(row);
  }
}

function renderBookmarksBar() {
  el['bookmarks-bar'].hidden = !settings.bookmarksBar || !bookmarks.length;
  el['bookmarks-bar'].replaceChildren();
  if (el['bookmarks-bar'].hidden) return;
  for (const item of bookmarks) {
    const chip = document.createElement('button');
    chip.className = 'bookmark-chip';
    chip.type = 'button';
    chip.title = item.title;
    chip.appendChild(faviconNode(item.url));
    const label = document.createElement('span');
    label.textContent = item.title || hostOf(item.url);
    chip.appendChild(label);
    chip.addEventListener('click', () => navigate(activeTab(), item.url));
    el['bookmarks-bar'].appendChild(chip);
  }
}

/* ----------------------------------------------------------------- history */

function renderHistory() {
  if (!el['history-list']) return;
  const filter = el['history-filter'].value.trim().toLowerCase();
  el['history-list'].replaceChildren();
  const items = history.filter((item) => !filter || `${item.title} ${item.url}`.toLowerCase().includes(filter)).slice(0, 120);
  if (!items.length) {
    el['history-list'].appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: filter ? 'Nothing matches that search.' : 'Pages you visit appear here.' }));
    return;
  }
  for (const item of items) {
    const row = document.createElement('button');
    row.className = 'row';
    row.type = 'button';
    row.appendChild(faviconNode(item.url));
    const text = document.createElement('div');
    text.className = 'row-text';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = item.title || hostOf(item.url);
    const url = document.createElement('div');
    url.className = 'row-url';
    url.textContent = hostOf(item.url);
    text.append(title, url);
    row.appendChild(text);
    row.addEventListener('click', () => navigate(activeTab(), item.url));
    el['history-list'].appendChild(row);
  }
}

function renderRecent() {
  if (!el.recent) return;
  el.recent.replaceChildren();
  const recent = history.slice(0, 6);
  for (const item of recent) {
    const chip = document.createElement('button');
    chip.className = 'recent-chip';
    chip.type = 'button';
    chip.title = item.url;
    chip.appendChild(iconify('clock'));
    const label = document.createElement('span');
    label.textContent = item.title || hostOf(item.url);
    chip.appendChild(label);
    chip.addEventListener('click', () => navigate(activeTab(), item.url));
    el.recent.appendChild(chip);
  }
}

/* ------------------------------------------------------------------- notes */

function renderNotes() {
  el['note-list'].replaceChildren();
  if (!notes.length) {
    el['note-list'].appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Notes are saved in this browser.' }));
    return;
  }
  for (const note of notes) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('div');
    text.className = 'row-text';
    const body = document.createElement('div');
    body.className = 'row-title';
    body.style.whiteSpace = 'pre-wrap';
    body.textContent = note.text;
    const meta = document.createElement('div');
    meta.className = 'row-url';
    meta.textContent = new Date(note.at).toLocaleString();
    text.append(body, meta);
    row.appendChild(text);
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      notes = notes.filter((entry) => entry.id !== note.id);
      store.set('browser.notes', notes);
      renderNotes();
    });
    row.appendChild(remove);
    el['note-list'].appendChild(row);
  }
}

/* ------------------------------------------------------------------- feeds */

function renderFeeds() {
  el['feed-list'].replaceChildren();
  if (!feeds.length) {
    el['feed-list'].appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Add an RSS or Atom feed to follow a site.' }));
  }
  for (const feed of feeds) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('div');
    text.className = 'row-text';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = feed.title || hostOf(feed.url);
    const url = document.createElement('div');
    url.className = 'row-url';
    url.textContent = feed.url;
    text.append(title, url);
    row.appendChild(text);
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      feeds = feeds.filter((entry) => entry.url !== feed.url);
      store.set('browser.feeds', feeds);
      renderFeeds();
      loadFeeds();
    });
    row.appendChild(remove);
    row.addEventListener('click', () => loadFeeds());
    el['feed-list'].appendChild(row);
  }
}

async function loadFeeds() {
  const container = el['feed-items'];
  container.replaceChildren();
  if (!feeds.length) return;
  const loading = Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Loading feeds…' });
  container.appendChild(loading);

  const results = await Promise.all(
    feeds.map(async (feed) => {
      try {
        if (feedCache.has(feed.url)) return feedCache.get(feed.url);
        const response = await fetch(`/api/feed?url=${encodeURIComponent(feed.url)}`);
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        feedCache.set(feed.url, data);
        return data;
      } catch (error) {
        return { title: feed.title || feed.url, items: [], error: error.message };
      }
    })
  );

  container.replaceChildren();
  for (const feed of results) {
    const group = document.createElement('div');
    group.className = 'feed-group';
    const heading = document.createElement('h4');
    heading.textContent = feed.title || 'Feed';
    group.appendChild(heading);
    if (feed.error) {
      group.appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: feed.error }));
    }
    for (const item of (feed.items || []).slice(0, 12)) {
      const row = document.createElement('button');
      row.className = 'row';
      row.type = 'button';
      const text = document.createElement('div');
      text.className = 'row-text';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = item.title;
      const meta = document.createElement('div');
      meta.className = 'row-url';
      meta.textContent = item.date ? new Date(item.date).toLocaleDateString() : hostOf(item.link);
      text.append(title, meta);
      row.appendChild(text);
      row.title = item.summary || item.link;
      row.addEventListener('click', () => navigate(activeTab(), item.link));
      group.appendChild(row);
    }
    container.appendChild(group);
  }
}

/* --------------------------------------------------------------- downloads */

function renderDownloads() {
  el['download-list'].replaceChildren();
  if (!downloads.length) {
    el['download-list'].appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Use “Save page” from the menu to keep a copy of what you are reading.' }));
    return;
  }
  for (const item of downloads) {
    const row = document.createElement('div');
    row.className = 'row';
    row.appendChild(faviconNode(item.url));
    const text = document.createElement('div');
    text.className = 'row-text';
    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = item.name;
    const meta = document.createElement('div');
    meta.className = 'row-url';
    meta.textContent = new Date(item.at).toLocaleString();
    text.append(title, meta);
    row.appendChild(text);
    const again = document.createElement('button');
    again.className = 'remove';
    again.type = 'button';
    again.textContent = '↓';
    again.title = 'Download again';
    again.addEventListener('click', () => {
      const anchor = document.createElement('a');
      anchor.href = `/api/download?url=${encodeURIComponent(item.url)}`;
      anchor.download = item.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    });
    row.appendChild(again);
    el['download-list'].appendChild(row);
  }
}

/* ------------------------------------------------------------------ games */

function renderGames() {
  const grid = el['game-grid'];
  if (!grid) return;
  grid.replaceChildren();
  for (const key of GAME_ORDER) {
    const game = GAMES[key];
    if (!game) continue;
    const card = document.createElement('button');
    card.className = 'game-card';
    card.type = 'button';
    const emoji = document.createElement('span');
    emoji.className = 'emoji';
    emoji.textContent = game.emoji;
    const title = document.createElement('strong');
    title.textContent = game.title;
    const blurb = document.createElement('span');
    blurb.className = 'blurb';
    blurb.textContent = game.blurb;
    card.append(emoji, title, blurb);
    card.addEventListener('click', () => {
      openGame(key);
      closePanel();
    });
    grid.appendChild(card);
  }
}

function showGame(key) {
  const game = GAMES[key];
  if (!game) return;
  stopGame();
  el['game-title'].textContent = game.title;
  el['game-blurb'].textContent = game.blurb;
  el['game-stage'].replaceChildren();
  try {
    activeGame = game.mount(el['game-stage']) || null;
  } catch (error) {
    console.error('[browser] game failed:', error);
    toast('That game could not start', 'error');
  }
}

function stopGame() {
  if (typeof activeGame === 'function') {
    try {
      activeGame();
    } catch {
      /* cleanup is best effort */
    }
  }
  activeGame = null;
}

function openGame(key) {
  const tab = activeTab();
  const game = GAMES[key];
  if (!tab || !game) return;
  tab.game = key;
  tab.title = game.title;
  tab.frame.hidden = true;
  el.start.hidden = true;
  el['game-view'].hidden = false;
  showGame(key);
  renderTabs();
  syncChrome();
  saveSession();
}

function closeGame() {
  const tab = activeTab();
  if (!tab || !tab.game) return;
  tab.game = null;
  stopGame();
  el['game-view'].hidden = true;
  tab.title = tab.url ? hostOf(tab.url) : 'New tab';
  tab.frame.hidden = !tab.url;
  el.start.hidden = Boolean(tab.url);
  renderTabs();
  syncChrome();
  saveSession();
}

/* --------------------------------------------------------------- releases */

function dayLabel(iso) {
  const date = new Date(iso + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((date - today) / 86_400_000);
  const base = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  if (diff === 0) return `Today · ${base}`;
  if (diff === 1) return `Tomorrow · ${base}`;
  if (diff < 0) return `${base} · already out`;
  return base;
}

function releaseRank(label) {
  const text = String(label || '').toLowerCase();
  if (/tba|coming soon|to be announced|announced/.test(text)) return 999_999;
  const year = Number(/(\d{4})/.exec(text)?.[1] || 9998);
  const quarter = Number(/q([1-4])/.exec(text)?.[1] || 0);
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const month = months.findIndex((name) => text.includes(name));
  const offset = quarter ? quarter * 3 : month >= 0 ? month : 6;
  return year * 100 + offset;
}

async function loadReleases(force = false) {
  const list = el['release-list'];
  if (!force && releasesState && Date.now() - releasesState.at < 5 * 60 * 1000) {
    renderReleases();
    return;
  }
  list.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Loading releases from Steam, Epic Games and GOG…' }));
  try {
    const response = await fetch('/api/releases');
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    releasesState = { at: Date.now(), updated: data.updated, items: data.items || [], sources: data.sources || [] };
    if (releaseFilter !== 'all' && !releasesState.sources.some((source) => source.id === releaseFilter && source.ok)) {
      releaseFilter = 'all';
    }
    expandedReleaseGroups.clear();
    renderReleases();
  } catch (error) {
    list.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: error.message || 'Could not load releases.' }));
  }
}

const SOURCE_LABELS = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG' };
const sourceLabel = (id) => SOURCE_LABELS[id] || id || 'Store';

// Every launcher in the sheet opens a real storefront. Entries from a store we
// have a catalogue feed for open the exact product page; the rest open that
// launcher's search for the title.
const LAUNCHER_LINKS = [
  { id: 'steam', label: 'Steam', search: (q) => `https://store.steampowered.com/search/?term=${q}` },
  // Epic's storefront answers this network with a Cloudflare challenge, even
  // in a new tab, so Epic links go to the public catalogue instead.
  { id: 'epic', label: 'Epic Games', direct: true, search: (q) => `https://egdata.app/search?q=${q}` },
  { id: 'gog', label: 'GOG', search: (q) => `https://www.gog.com/en/games?query=${q}` },
  { id: 'psn', label: 'PlayStation Store', search: (q) => `https://store.playstation.com/en-us/search/${q}` },
  // Xbox's search is a single-page app that misroutes under a mirrored proxy
  // path, so it is opened straight from the real origin in a new tab.
  { id: 'xbox', label: 'Xbox / Microsoft', direct: true, search: (q) => `https://www.xbox.com/en-US/search/results?q=${q}` },
  { id: 'nintendo', label: 'Nintendo eShop', search: (q) => `https://www.nintendo.com/us/search/?q=${q}` },
  { id: 'itch', label: 'itch.io', search: (q) => `https://itch.io/search?q=${q}` },
];

function openDirect(url) {
  // An anchor keeps this out of popup blockers; unlike the proxied iframes it
  // loads on the store's real origin.
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function releaseMatches(item, filter) {
  if (filter === 'all') return true;
  return (item.sources || [item.source]).includes(filter);
}

function renderReleaseFilters() {
  const box = el['release-filters'];
  box.replaceChildren();
  if (!releasesState?.items.length) return;

  const chips = [{ id: 'all', label: 'All launchers', count: releasesState.items.length }];
  for (const source of releasesState.sources || []) {
    if (!source.ok) continue;
    chips.push({
      id: source.id,
      label: source.label,
      count: releasesState.items.filter((item) => releaseMatches(item, source.id)).length,
    });
  }

  for (const chip of chips) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'release-chip' + (releaseFilter === chip.id ? ' is-active' : '');
    button.textContent = `${chip.label} ${chip.count}`;
    button.addEventListener('click', () => {
      releaseFilter = chip.id;
      renderReleases();
    });
    box.appendChild(button);
  }
}

function renderReleases() {
  const list = el['release-list'];
  list.replaceChildren();
  renderReleaseFilters();

  if (!releasesState?.items.length) {
    list.appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No upcoming releases found.' }));
    return;
  }

  const items = releasesState.items.filter((item) => releaseMatches(item, releaseFilter));
  const failed = (releasesState.sources || []).filter((source) => !source.ok).map((source) => source.label);
  const stamp = releasesState.updated || releasesState.at;
  el['releases-updated'].textContent = `Updated ${new Date(stamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${items.length} releases${failed.length ? ` · ${failed.join(', ')} unavailable` : ''}`;
  el['releases-updated'].title = 'Steam, Epic Games and GOG feeds are merged; the chips filter by launcher.';

  if (!items.length) {
    list.appendChild(Object.assign(document.createElement('p'), { className: 'empty', textContent: 'No releases match this launcher right now.' }));
    return;
  }

  const groups = new Map();
  for (const item of items) {
    const key = item.iso ? `day:${item.iso}` : `when:${item.date || 'TBA'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const days = [...groups.keys()].filter((key) => key.startsWith('day:')).sort().slice(0, 45);
  const windows = [...groups.keys()]
    .filter((key) => key.startsWith('when:'))
    .sort((a, b) => releaseRank(a.slice(5)) - releaseRank(b.slice(5)) || a.localeCompare(b))
    .slice(0, 6);

  for (const key of [...days, ...windows]) {
    const entries = groups.get(key);
    const heading = document.createElement('div');
    heading.className = 'release-date';
    if (key.startsWith('day:')) {
      heading.textContent = `${dayLabel(key.slice(4))} · ${entries.length}`;
    } else {
      const label = key.slice(5);
      heading.textContent = /^tba?$/i.test(label) ? 'Date to be announced' : `Expected ${label} · ${entries.length}`;
    }
    list.appendChild(heading);

    const expanded = expandedReleaseGroups.has(key);
    for (const item of expanded ? entries : entries.slice(0, 18)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'release-row';
      row.title = `${item.title} — ${(item.sources || [item.source]).map(sourceLabel).join(', ')}`;
      if (item.image) {
        const image = document.createElement('img');
        image.className = 'release-thumb';
        image.src = item.image;
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('error', () => image.remove());
        row.appendChild(image);
      }
      const text = document.createElement('span');
      text.className = 'release-text';
      const title = document.createElement('span');
      title.className = 'release-title';
      title.textContent = item.title;
      const meta = document.createElement('span');
      meta.className = 'release-meta';
      const own = sourceLabel(item.source);
      const others = (item.sources || [item.source]).map(sourceLabel).filter((label) => label !== own);
      meta.textContent = item.iso ? (others.length ? `Also on ${others.join(' · ')}` : '') : item.date || 'TBA';
      text.append(title);
      if (meta.textContent) text.appendChild(meta);

      const badge = document.createElement('span');
      badge.className = 'release-badge';
      badge.textContent = own;

      row.append(text, badge);
      row.addEventListener('click', () => openReleaseSheet(item));
      list.appendChild(row);
    }

    if (entries.length > 18) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'release-more';
      more.textContent = expanded ? 'Show fewer' : `Show all ${entries.length} releases`;
      more.addEventListener('click', () => {
        if (expanded) expandedReleaseGroups.delete(key);
        else expandedReleaseGroups.add(key);
        renderReleases();
      });
      list.appendChild(more);
    }
  }
}

function openReleaseSheet(item) {
  el['release-sheet-title'].textContent = item.title;
  const parts = [];
  if (item.iso) parts.push(dayLabel(item.iso));
  else if (item.date) parts.push(item.date);
  parts.push((item.sources || [item.source]).map(sourceLabel).join(' · '));
  el['release-sheet-meta'].textContent = parts.join(' · ');

  const cover = el['release-sheet-cover'];
  cover.hidden = !item.image;
  if (item.image) cover.src = item.image;
  else cover.removeAttribute('src');

  const box = el['release-launchers'];
  box.replaceChildren();
  const query = encodeURIComponent(item.title);
  for (const launcher of LAUNCHER_LINKS) {
    const isOwn = launcher.id === item.source;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'launcher-button' + (isOwn ? ' is-own' : '');
    const name = document.createElement('span');
    name.className = 'launcher-name';
    name.textContent = launcher.label;
    const direct = Boolean(launcher.direct) || (isOwn && item.source === 'epic');
    const hint = document.createElement('span');
    hint.className = 'launcher-hint';
    if (isOwn) hint.textContent = item.source === 'epic' ? 'Catalogue page, new tab' : 'Exact release page';
    else if (direct) hint.textContent = launcher.id === 'epic' ? 'Catalogue, new tab (Epic blocks proxy)' : 'New tab';
    else hint.textContent = 'Search this title';
    button.append(name, hint);
    button.addEventListener('click', () => {
      const url = isOwn ? item.url : launcher.search(query);
      closeReleaseSheet();
      closePanel();
      if (direct) openDirect(url);
      else navigate(activeTab(), url);
    });
    box.appendChild(button);
  }

  el['release-sheet'].hidden = false;
}

function closeReleaseSheet() {
  el['release-sheet'].hidden = true;
}

/* --------------------------------------------------------------- security */

const PERMISSIONS = [
  { key: 'camera', label: 'Camera', note: 'Video calls and scanning.' },
  { key: 'microphone', label: 'Microphone', note: 'Voice input and calls.' },
  { key: 'geolocation', label: 'Precise location', note: 'GPS or network location.' },
  { key: 'notifications', label: 'Notifications', note: 'System notifications from this site.' },
  { key: 'clipboard-read', label: 'Read clipboard', note: 'See what you copied elsewhere.' },
];

// Features that are safe to grant without asking. Everything else is opt-in.
const BASE_FEATURES = ['fullscreen', 'autoplay', 'picture-in-picture', 'clipboard-write'];

function grantedPermissions(host) {
  const list = sitePermissions[host];
  return Array.isArray(list) ? list : [];
}

function frameAllow(host) {
  const granted = grantedPermissions(host)
    .map((key) => PERMISSIONS.find((permission) => permission.key === key)?.key)
    .filter(Boolean);
  return [...BASE_FEATURES, ...granted].join('; ');
}

function applyFramePermissions(tab) {
  if (!tab?.frame) return;
  tab.frame.setAttribute('allow', frameAllow(tab.url ? hostOf(tab.url) : ''));
}

function setSitePermission(host, key, enabled) {
  if (!host) return;
  const current = new Set(grantedPermissions(host));
  if (enabled) current.add(key);
  else current.delete(key);
  sitePermissions = { ...sitePermissions, [host]: [...current] };
  store.set('browser.permissions', sitePermissions);
  for (const tab of tabs) {
    if (tab.url && hostOf(tab.url) === host) applyFramePermissions(tab);
  }
  renderSecurity();
}

function syncInsecureBanner(tab) {
  const banner = el['insecure-banner'];
  if (!banner) return;
  const show = Boolean(tab?.url && tab.url.startsWith('http://') && !tab.insecureDismissed && !tab.game && !tab.reading);
  banner.hidden = !show;
  if (show) el['insecure-host'].textContent = hostOf(tab.url);
}

function secRow(label, value) {
  const row = document.createElement('div');
  row.className = 'sec-row';
  const key = document.createElement('span');
  key.className = 'sec-key';
  key.textContent = label;
  const val = document.createElement('span');
  val.className = 'sec-val';
  val.textContent = value;
  row.append(key, val);
  return row;
}

function renderPermissions(host) {
  const box = el['sec-perms'];
  box.replaceChildren();
  if (!host) {
    box.appendChild(Object.assign(document.createElement('p'), { className: 'hint small', textContent: 'Open a site to manage its permissions.' }));
    return;
  }
  const granted = new Set(grantedPermissions(host));
  for (const permission of PERMISSIONS) {
    const row = document.createElement('label');
    row.className = 'setting row-setting sec-perm';
    const text = document.createElement('div');
    const title = document.createElement('span');
    title.className = 'setting-label';
    title.textContent = permission.label;
    const note = document.createElement('p');
    note.className = 'hint small';
    note.textContent = permission.note;
    text.append(title, note);

    const toggle = document.createElement('label');
    toggle.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = granted.has(permission.key);
    input.addEventListener('change', () => setSitePermission(host, permission.key, input.checked));
    const track = document.createElement('span');
    toggle.append(input, track);

    row.append(text, toggle);
    box.appendChild(row);
  }
}

function renderSecurity() {
  const tab = activeTab();
  const host = tab?.url ? hostOf(tab.url) : '';
  const data = securityState.host === host ? securityState.data : null;
  const insecure = Boolean(tab?.url && tab.url.startsWith('http://'));
  const failed = securityState.host === host && securityState.error;

  const dot = el['sec-dot'];
  dot.className = 'sec-dot';

  if (!tab?.url) {
    dot.classList.add('is-idle');
    el['sec-state'].textContent = 'No site loaded';
    el['sec-host'].textContent = 'Open a page to run the checks.';
  } else if (insecure) {
    dot.classList.add('is-bad');
    el['sec-state'].textContent = 'Not secure';
    el['sec-host'].textContent = `${host} — plain HTTP, nothing is encrypted.`;
  } else if (failed && !data) {
    dot.classList.add('is-warn');
    el['sec-state'].textContent = 'Check failed';
    el['sec-host'].textContent = securityState.error;
  } else if (!data) {
    dot.classList.add('is-idle');
    el['sec-state'].textContent = 'Checking…';
    el['sec-host'].textContent = host;
  } else if (data.tls?.authorized) {
    dot.classList.add('is-good');
    el['sec-state'].textContent = 'Secure connection';
    el['sec-host'].textContent = `${host} — certificate verified.`;
  } else if (data.https) {
    dot.classList.add('is-bad');
    el['sec-state'].textContent = 'Certificate problem';
    el['sec-host'].textContent = `${host} — the certificate could not be verified.`;
  } else {
    dot.classList.add('is-warn');
    el['sec-state'].textContent = 'Unknown';
    el['sec-host'].textContent = host;
  }

  const tlsBox = el['sec-tls'];
  tlsBox.replaceChildren();
  if (!tab?.url) {
    tlsBox.appendChild(secRow('Status', 'No page loaded'));
  } else if (insecure) {
    tlsBox.append(
      secRow('Scheme', 'HTTP — not encrypted'),
      secRow('Risk', 'Anyone on the network can read or change this page'),
      secRow('Fix', 'Use the HTTPS address if the site offers one')
    );
  } else if (data?.tls?.ok) {
    tlsBox.append(
      secRow('Issued to', data.tls.subject || data.host),
      secRow('Issued by', data.tls.issuer || 'Unknown authority'),
      secRow(
        'Valid until',
        data.tls.validTo ? `${data.tls.validTo}${data.tls.daysLeft == null ? '' : ` · ${data.tls.daysLeft} days left`}` : 'Unknown'
      ),
      secRow('Protocol', [data.tls.protocol, data.tls.cipher].filter(Boolean).join(' · ') || 'Unknown'),
      secRow('Certificate', data.tls.authorized ? 'Trusted' : `Not trusted — ${data.tls.authorizationError || 'unknown reason'}`)
    );
  } else if (data?.tls?.error) {
    tlsBox.appendChild(secRow('TLS check', data.tls.error));
  } else if (failed) {
    tlsBox.appendChild(secRow('Status', securityState.error));
  } else {
    tlsBox.appendChild(secRow('Status', tab?.url ? 'Waiting for the page…' : 'No page loaded'));
  }

  const checks = el['sec-checks'];
  checks.replaceChildren();
  const addCheck = (ok, label, note) => {
    const item = document.createElement('li');
    item.className = 'sec-check ' + (ok === 'warn' ? 'is-warn' : ok ? 'is-good' : 'is-bad');
    const mark = document.createElement('span');
    mark.className = 'sec-mark';
    mark.textContent = ok === 'warn' ? '!' : ok ? '✓' : '×';
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = label;
    const detail = document.createElement('p');
    detail.className = 'hint small';
    detail.textContent = note;
    text.append(title, detail);
    item.append(mark, text);
    checks.appendChild(item);
  };

  if (!tab?.url) {
    addCheck('warn', 'Nothing to check', 'Open a page first.');
  } else if (!data) {
    addCheck('warn', 'Waiting for the page', failed ? securityState.error : 'Running the checks…');
  } else {
    addCheck(data.https, 'HTTPS', data.https ? 'The connection is encrypted.' : 'Plain HTTP — no encryption at all.');
    const tls = data.tls;
    addCheck(
      Boolean(tls?.ok && tls.authorized && (tls.daysLeft ?? 0) > 7),
      'Certificate',
      !tls
        ? 'No TLS on this page.'
        : !tls.ok
          ? `Handshake failed: ${tls.error}`
          : !tls.authorized
            ? `Not trusted: ${tls.authorizationError || 'unknown reason'}`
            : `Trusted certificate, ${tls.daysLeft} days left.`
    );
    addCheck(Boolean(data.headers.hsts), 'HSTS', data.headers.hsts ? 'Always upgrade this site to HTTPS.' : 'Site does not ask for HTTPS-only connections.');
    addCheck(
      Boolean(data.headers.csp),
      'Content Security Policy',
      data.headers.csp ? 'Restricts where scripts and content may load from.' : 'No CSP — injected scripts face fewer obstacles.'
    );
    addCheck(
      /nosniff/i.test(data.headers.xcto || ''),
      'No MIME sniffing',
      data.headers.xcto ? `X-Content-Type-Options: ${data.headers.xcto}` : 'Missing X-Content-Type-Options.'
    );
    if (data.isPunycode) {
      addCheck('warn', 'Punycode domain', `Shows as “${data.unicodeHost}” — lookalike letters can imitate another site.`);
    }
    if (data.mixedScript) {
      addCheck('warn', 'Mixed-script domain', 'Mixes alphabets, a common phishing trick.');
    }
    if (data.ipLiteral) {
      addCheck('warn', 'Raw IP address', 'Real sites normally use a domain name.');
    }
    if (data.redirected) {
      addCheck(true, 'Redirected', `Ends at ${data.finalUrl}`);
    }
  }

  renderPermissions(host);
  el['sec-shield'].textContent = `Shield is ${settings.blocker ? 'on' : 'off'} · ${blockedCount} requests blocked since the server started.`;
}

async function loadSecurity() {
  const tab = activeTab();
  if (!tab?.url || tab.game || tab.reading) {
    securityState = { host: '', data: null, error: null };
    renderSecurity();
    return;
  }
  const host = hostOf(tab.url);
  const requestId = ++securityToken;
  securityState = { host, data: null, error: null };
  renderSecurity();
  try {
    const response = await fetch(`/api/site-security?url=${encodeURIComponent(tab.url)}`);
    const payload = await response.json();
    if (requestId !== securityToken) return;
    if (!response.ok) throw new Error(payload.error || 'The check could not be completed');
    securityState = { host, data: payload, error: null };
  } catch (error) {
    if (requestId !== securityToken) return;
    securityState = { host, data: null, error: error.message || 'The check failed' };
  }
  renderSecurity();
}

/* ------------------------------------------------------------------ dials */

function renderDials() {
  el.dials.replaceChildren();
  for (const dial of dials) {
    const button = document.createElement('button');
    button.className = 'dial';
    button.type = 'button';
    button.title = dial.url;

    const favicon = document.createElement('span');
    favicon.className = 'dial-favicon';
    const { letter, color } = avatarTheme(hostOf(dial.url));
    favicon.style.background = color;
    favicon.textContent = letter;
    const img = document.createElement('img');
    img.src = `/api/favicon?url=${encodeURIComponent(dial.url)}`;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => img.remove());
    favicon.appendChild(img);

    const title = document.createElement('span');
    title.className = 'dial-title';
    title.textContent = dial.title || hostOf(dial.url);

    const remove = document.createElement('button');
    remove.className = 'dial-remove';
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = 'Remove from Speed Dial';
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      dials = dials.filter((entry) => entry.url !== dial.url);
      store.set('browser.dials', dials);
      renderDials();
    });

    button.append(favicon, title, remove);
    button.addEventListener('click', () => navigate(activeTab(), dial.url));
    el.dials.appendChild(button);
  }

  const add = document.createElement('button');
  add.className = 'dial';
  add.type = 'button';
  add.style.opacity = '0.6';
  const plus = document.createElement('span');
  plus.className = 'dial-favicon';
  plus.style.background = 'var(--chrome-2)';
  plus.appendChild(iconify('plus'));
  const label = document.createElement('span');
  label.className = 'dial-title';
  label.textContent = 'Add site';
  add.append(plus, label);
  add.addEventListener('click', () => {
    el['dial-form'].hidden = false;
    el['dial-title'].focus();
  });
  el.dials.appendChild(add);
}

/* ----------------------------------------------------------------- panels */

const PANEL_TITLES = {
  bookmarks: 'Bookmarks',
  history: 'History',
  notes: 'Notes',
  feeds: 'RSS feeds',
  webpanel: 'Web panel',
  games: 'Games',
  releases: 'Game releases',
  security: 'Security center',
  downloads: 'Downloads',
  settings: 'Settings',
};

function openPanel(view) {
  if (!view) return closePanel();
  if (currentPanel === view && !el['side-panel'].hidden) return closePanel();
  currentPanel = view;
  el['side-panel'].hidden = false;
  el['panel-title'].textContent = PANEL_TITLES[view] || view;
  for (const panel of $$('.panel-view')) panel.hidden = panel.dataset.view !== view;
  for (const button of $$('.rail-button')) button.classList.toggle('is-active', button.dataset.panel === view);

  if (view === 'bookmarks') renderBookmarks();
  if (view === 'history') renderHistory();
  if (view === 'notes') renderNotes();
  if (view === 'feeds') {
    renderFeeds();
    loadFeeds();
  }
  if (view === 'games') renderGames();
  if (view === 'releases') loadReleases();
  if (view === 'security') {
    renderSecurity();
    loadSecurity();
  }
  if (view === 'downloads') renderDownloads();
  if (view === 'settings') refreshStats();
  if (view === 'webpanel') {
    if (!el['webpanel-frame'].getAttribute('src')) {
      el['webpanel-frame'].src = proxyUrl(webPanelUrl);
      el['webpanel-frame'].hidden = false;
      el['webpanel-empty'].hidden = true;
    }
    el['webpanel-input'].value = webPanelUrl;
  }
}

function closePanel() {
  currentPanel = null;
  el['side-panel'].hidden = true;
  for (const button of $$('.rail-button')) button.classList.remove('is-active');
}

/* --------------------------------------------------------------- tab search */

let tabSearchIndex = 0;
let tabSearchResults = [];

function openTabSearch() {
  el['tab-search-overlay'].hidden = false;
  el['tab-search-input'].value = '';
  el['tab-search-input'].focus();
  renderTabSearch('');
}

function closeTabSearch() {
  el['tab-search-overlay'].hidden = true;
}

function renderTabSearch(query) {
  const needle = query.trim().toLowerCase();
  tabSearchResults = [];
  for (const tab of tabs) {
    if (needle && !`${tab.title} ${tab.url}`.toLowerCase().includes(needle)) continue;
    tabSearchResults.push({ kind: 'Tab', title: tab.title, url: tab.url || 'New tab', action: () => setActive(tab) });
  }
  for (const bookmark of bookmarks) {
    if (needle && !`${bookmark.title} ${bookmark.url}`.toLowerCase().includes(needle)) continue;
    tabSearchResults.push({ kind: 'Bookmark', title: bookmark.title, url: bookmark.url, action: () => navigate(activeTab(), bookmark.url) });
  }
  for (const item of history.slice(0, 60)) {
    if (needle && !`${item.title} ${item.url}`.toLowerCase().includes(needle)) continue;
    tabSearchResults.push({ kind: 'History', title: item.title, url: item.url, action: () => navigate(activeTab(), item.url) });
  }
  tabSearchResults = tabSearchResults.slice(0, 30);
  tabSearchIndex = 0;

  el['tab-search-results'].replaceChildren();
  if (!tabSearchResults.length) {
    el['tab-search-results'].appendChild(Object.assign(document.createElement('p'), { className: 'result-empty', textContent: 'Nothing found.' }));
    return;
  }
  tabSearchResults.forEach((result, index) => {
    const row = document.createElement('button');
    row.className = 'result' + (index === tabSearchIndex ? ' is-selected' : '');
    row.type = 'button';
    row.appendChild(faviconNode(result.url === 'New tab' ? '' : result.url));
    const text = document.createElement('div');
    text.className = 'result-text';
    const title = document.createElement('div');
    title.className = 'result-title';
    title.textContent = result.title;
    const url = document.createElement('div');
    url.className = 'result-url';
    url.textContent = result.url;
    text.append(title, url);
    row.appendChild(text);
    const kind = document.createElement('span');
    kind.className = 'result-kind';
    kind.textContent = result.kind;
    row.appendChild(kind);
    row.addEventListener('click', () => {
      result.action();
      closeTabSearch();
    });
    el['tab-search-results'].appendChild(row);
  });
}

/* --------------------------------------------------------------- shortcuts */

function renderShortcuts() {
  const grid = el['shortcut-grid'];
  grid.replaceChildren();
  for (const [label, keys] of SHORTCUTS) {
    const row = document.createElement('div');
    row.className = 'shortcut-row';
    const name = document.createElement('span');
    name.textContent = label;
    const wrap = document.createElement('span');
    wrap.className = 'keys';
    for (const key of keys) {
      const badge = document.createElement('kbd');
      badge.textContent = key;
      wrap.appendChild(badge);
    }
    row.append(name, wrap);
    grid.appendChild(row);
  }
}

/* ---------------------------------------------------------------- settings */

function hydrateSettings() {
  el['set-theme'].value = settings.theme;
  el['set-engine'].value = settings.engine;
  el['set-homepage'].value = settings.homepage;
  el['set-blocker'].checked = settings.blocker;
  el['set-hibernation'].checked = settings.hibernation;
  el['set-bookmarks-bar'].checked = settings.bookmarksBar;
  el['set-restore'].checked = settings.restore;
  el['set-zoom'].value = String(settings.zoom);
  el['start-engine'].value = settings.engine;
}

function bindSettings() {
  el['set-theme'].addEventListener('change', (event) => {
    settings.theme = event.target.value;
    applyTheme();
    saveSettings();
  });
  el['set-engine'].addEventListener('change', (event) => {
    settings.engine = event.target.value;
    el['start-engine'].value = settings.engine;
    saveSettings();
    syncChrome();
  });
  el['set-homepage'].addEventListener('change', (event) => {
    settings.homepage = event.target.value.trim() || 'start';
    saveSettings();
  });
  el['set-blocker'].addEventListener('change', (event) => {
    settings.blocker = event.target.checked;
    applyBlocker();
    saveSettings();
    syncChrome();
    refreshStats();
    toast(settings.blocker ? 'Shield is on' : 'Shield is off');
    if (activeTab()?.url) reload();
  });
  el['set-hibernation'].addEventListener('change', (event) => {
    settings.hibernation = event.target.checked;
    saveSettings();
  });
  el['set-bookmarks-bar'].addEventListener('change', (event) => {
    settings.bookmarksBar = event.target.checked;
    saveSettings();
    renderBookmarksBar();
  });
  el['set-restore'].addEventListener('change', (event) => {
    settings.restore = event.target.checked;
    saveSettings();
    if (settings.restore) saveSession();
  });
  el['set-zoom'].addEventListener('change', (event) => {
    settings.zoom = Number(event.target.value);
    saveSettings();
    const tab = activeTab();
    if (tab) {
      tab.zoom = null;
      syncChrome();
    }
  });
  el['start-engine'].addEventListener('change', (event) => {
    settings.engine = event.target.value;
    el['set-engine'].value = settings.engine;
    saveSettings();
    syncChrome();
  });
  el['clear-data'].addEventListener('click', () => {
    localStorage.clear();
    location.reload();
  });
}

/* --------------------------------------------------------------- page wire */

function wire() {
  el['nav-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    navigate(activeTab() || createTab(), el.address.value);
    el.address.blur();
  });
  el.address.addEventListener('focus', () => el.address.select());
  el.address.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      el.address.value = activeTab()?.url || '';
      el.address.blur();
    }
  });

  el.back.addEventListener('click', () => go(-1));
  el.forward.addEventListener('click', () => go(1));
  el.reload.addEventListener('click', reload);
  el.home.addEventListener('click', goHome);
  el.star.addEventListener('click', () => toggleBookmark());

  el['new-tab'].addEventListener('click', () => {
    createTab();
    el.address.focus();
  });
  el['new-tab'].addEventListener('auxclick', (event) => {
    if (event.button === 1) newWorkspace(true);
  });

  el['tab-search'].addEventListener('click', openTabSearch);
  el['tab-search-input'].addEventListener('input', (event) => renderTabSearch(event.target.value));
  el['tab-search-input'].addEventListener('keydown', (event) => {
    const rows = $$('#tab-search-results .result');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      tabSearchIndex = (tabSearchIndex + (event.key === 'ArrowDown' ? 1 : -1) + tabSearchResults.length) % Math.max(1, tabSearchResults.length);
      rows.forEach((row, index) => row.classList.toggle('is-selected', index === tabSearchIndex));
      rows[tabSearchIndex]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      tabSearchResults[tabSearchIndex]?.action();
      closeTabSearch();
    } else if (event.key === 'Escape') {
      closeTabSearch();
    }
  });
  el['tab-search-overlay'].addEventListener('click', (event) => {
    if (event.target === el['tab-search-overlay']) closeTabSearch();
  });

  el.shield.addEventListener('click', () => {
    settings.blocker = !settings.blocker;
    applyBlocker();
    saveSettings();
    hydrateSettings();
    syncChrome();
    refreshStats();
    toast(settings.blocker ? 'Shield is on' : 'Shield is off');
    if (activeTab()?.url) reload();
  });

  el.reader.addEventListener('click', toggleReader);
  el['zoom-in'].addEventListener('click', () => setZoom((activeTab()?.zoom ?? settings.zoom) + 10));
  el['zoom-out'].addEventListener('click', () => setZoom((activeTab()?.zoom ?? settings.zoom) - 10));
  el['zoom-value'].addEventListener('click', () => {
    const tab = activeTab();
    if (!tab) return;
    tab.zoom = settings.zoom;
    if (tab.url) delete zoomByHost[hostOf(tab.url)];
    store.set('browser.zoomByHost', zoomByHost);
    syncChrome();
  });

  el.menu.addEventListener('click', (event) => {
    event.stopPropagation();
    el['menu-popover'].hidden = !el['menu-popover'].hidden;
  });
  document.addEventListener('click', (event) => {
    if (!el['site-popover'].hidden && !el['site-popover'].contains(event.target) && event.target !== el['site-info']) {
      el['site-popover'].hidden = true;
    }
    if (!el['menu-popover'].hidden && !el['menu-popover'].contains(event.target) && event.target !== el.menu) {
      el['menu-popover'].hidden = true;
    }
  });

  el['menu-popover'].addEventListener('click', (event) => {
    const item = event.target.closest('.menu-item');
    if (!item) return;
    const action = item.dataset.action;
    el['menu-popover'].hidden = true;
    if (action === 'new-tab') {
      createTab();
      el.address.focus();
    } else if (action === 'new-private') newWorkspace(true);
    else if (action === 'reader') toggleReader();
    else if (action === 'find') toggleFind(true);
    else if (action === 'pip') popOutVideo();
    else if (action === 'save') savePage();
    else if (action === 'panel-bookmarks') openPanel('bookmarks');
    else if (action === 'panel-history') openPanel('history');
    else if (action === 'panel-downloads') openPanel('downloads');
    else if (action === 'shortcuts') {
      renderShortcuts();
      el['shortcuts-overlay'].hidden = false;
    } else if (action === 'settings') openPanel('settings');
  });

  el['shortcuts-close'].addEventListener('click', () => {
    el['shortcuts-overlay'].hidden = true;
  });
  el['shortcuts-overlay'].addEventListener('click', (event) => {
    if (event.target === el['shortcuts-overlay']) el['shortcuts-overlay'].hidden = true;
  });

  el['site-info'].addEventListener('click', (event) => {
    event.stopPropagation();
    const tab = activeTab();
    if (!tab?.url) return toast('Nothing loaded', 'error');
    const host = hostOf(tab.url);
    el['site-popover-host'].textContent = host;
    el['site-popover-url'].textContent = tab.url;
    el['site-direct'].href = tab.url;

    // Cheap local anti-phishing hints: no network call needed.
    let warning = '';
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.startsWith('[')) {
      warning = 'This is a raw IP address. Real sites normally use a domain name.';
    } else if (/(^|\.)xn--/i.test(host)) {
      warning = 'This domain uses punycode and could imitate another site.';
    } else if (tab.url.startsWith('http://')) {
      warning = 'Loaded over plain HTTP — anyone on the network can read or change it.';
    }
    el['site-warning'].textContent = warning;
    el['site-warning'].hidden = !warning;

    el['site-popover'].hidden = !el['site-popover'].hidden;
  });
  el['site-copy'].addEventListener('click', async () => {
    const tab = activeTab();
    if (!tab?.url) return;
    try {
      await navigator.clipboard.writeText(tab.url);
      toast('Link copied');
    } catch {
      toast('Copy blocked by the browser', 'error');
    }
  });

  for (const button of $$('.rail-button')) {
    button.addEventListener('click', () => {
      if (button.dataset.action === 'home') {
        closePanel();
        showStart(activeTab());
        return;
      }
      if (button.dataset.panel) openPanel(button.dataset.panel);
    });
  }
  el['side-panel-close'].addEventListener('click', closePanel);
  el['new-workspace'].addEventListener('click', () => newWorkspace(false));
  el['sidebar-toggle'].addEventListener('click', () => {
    el.app.classList.toggle('is-sidebar-hidden');
    store.set('browser.sidebarHidden', el.app.classList.contains('is-sidebar-hidden'));
    if (el.app.classList.contains('is-sidebar-hidden')) closePanel();
  });

  el['game-close'].addEventListener('click', closeGame);
  el['releases-refresh'].addEventListener('click', () => loadReleases(true));
  el['release-sheet-close'].addEventListener('click', closeReleaseSheet);
  el['release-sheet'].addEventListener('click', (event) => {
    if (event.target === el['release-sheet']) closeReleaseSheet();
  });
  el['release-sheet-cover'].addEventListener('error', () => {
    el['release-sheet-cover'].hidden = true;
  });
  el['sec-refresh'].addEventListener('click', loadSecurity);
  el['insecure-details'].addEventListener('click', () => openPanel('security'));
  el['insecure-close'].addEventListener('click', () => {
    const tab = activeTab();
    if (tab) tab.insecureDismissed = true;
    syncChrome();
  });

  el['bookmark-current'].addEventListener('click', () => toggleBookmark());
  el['history-filter'].addEventListener('input', renderHistory);
  el['clear-history'].addEventListener('click', () => {
    history = [];
    store.set('browser.history', history);
    renderHistory();
    renderRecent();
    toast('History cleared');
  });

  el['note-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    const text = el['note-input'].value.trim();
    if (!text) return;
    notes.unshift({ id: uid(), text, at: Date.now() });
    store.set('browser.notes', notes);
    el['note-input'].value = '';
    renderNotes();
    toast('Note saved');
  });

  el['feed-form'].addEventListener('submit', async (event) => {
    event.preventDefault();
    let url = normalizeInput(el['feed-input'].value);
    if (!url) return;
    if (!/^https?:\/\//.test(url)) return toast('Enter a feed address', 'error');
    try {
      const response = await fetch(`/api/feed?url=${encodeURIComponent(url)}`);
      const data = await response.json();
      if (data.error) throw new Error(data.error);
      if (!feeds.some((feed) => feed.url === url)) feeds.unshift({ url, title: data.title });
      store.set('browser.feeds', feeds);
      feedCache.set(url, data);
      el['feed-input'].value = '';
      renderFeeds();
      loadFeeds();
      toast(`Added ${data.title}`);
    } catch (error) {
      toast(error.message || 'Could not load that feed', 'error');
    }
  });

  el['webpanel-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    const url = normalizeInput(el['webpanel-input'].value);
    if (!url) return;
    webPanelUrl = url;
    store.set('browser.webpanel', url);
    el['webpanel-frame'].src = proxyUrl(url);
    el['webpanel-frame'].hidden = false;
    el['webpanel-empty'].hidden = true;
  });

  el['start-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    navigate(activeTab(), el['start-input'].value);
    el['start-input'].value = '';
  });

  el['search-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    const tab = activeTab();
    const query = el['search-input'].value.trim();
    if (tab && query) openSearch(tab, query);
  });

  el['add-dial'].addEventListener('click', () => {
    el['dial-form'].hidden = false;
    el['dial-title'].focus();
  });
  el['dial-cancel'].addEventListener('click', () => {
    el['dial-form'].hidden = true;
    el['dial-title'].value = '';
    el['dial-url'].value = '';
  });
  el['dial-form'].addEventListener('submit', (event) => {
    event.preventDefault();
    const url = normalizeInput(el['dial-url'].value);
    if (!url) return;
    const title = el['dial-title'].value.trim() || hostOf(url);
    dials = dials.filter((dial) => dial.url !== url);
    dials.unshift({ title, url });
    store.set('browser.dials', dials);
    el['dial-form'].hidden = true;
    el['dial-title'].value = '';
    el['dial-url'].value = '';
    renderDials();
  });

  el['find-input'].addEventListener('input', (event) => runFind(event.target.value));
  el['find-input'].addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      focusMatch(findState.index + (event.shiftKey ? -1 : 1));
    } else if (event.key === 'Escape') {
      toggleFind(false);
    }
  });
  el['find-next'].addEventListener('click', () => focusMatch(findState.index + 1));
  el['find-prev'].addEventListener('click', () => focusMatch(findState.index - 1));
  el['find-close'].addEventListener('click', () => toggleFind(false));

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    handleKey(event);
  });

  window.addEventListener('beforeunload', saveSession);
}

/* ---------------------------------------------------------------- shortcuts */

function handleKey(event) {
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const overlayOpen = !el['tab-search-overlay'].hidden || !el['shortcuts-overlay'].hidden;

  if (mod && key === 'l') {
    event.preventDefault();
    el.address.focus();
    return true;
  }
  if (mod && !event.shiftKey && key === 't') {
    event.preventDefault();
    createTab();
    el.address.focus();
    return true;
  }
  if (mod && event.shiftKey && key === 't') {
    event.preventDefault();
    const last = closedStack.pop();
    if (last?.url) navigate(activeTab() || createTab(), last.url);
    return true;
  }
  if (mod && key === 'w') {
    event.preventDefault();
    const tab = activeTab();
    if (tab) closeTab(tab);
    return true;
  }
  if (mod && key === 'r' && !event.shiftKey) {
    event.preventDefault();
    reload();
    return true;
  }
  if (mod && event.shiftKey && key === 'r') {
    event.preventDefault();
    toggleReader();
    return true;
  }
  if (mod && key === 'f') {
    event.preventDefault();
    toggleFind(true);
    return true;
  }
  if (mod && event.shiftKey && key === 'a') {
    event.preventDefault();
    openTabSearch();
    return true;
  }
  if (mod && event.shiftKey && key === 'n') {
    event.preventDefault();
    newWorkspace(true);
    return true;
  }
  if (mod && key === 'd') {
    event.preventDefault();
    toggleBookmark();
    return true;
  }
  if (mod && (key === '=' || key === '+')) {
    event.preventDefault();
    setZoom((activeTab()?.zoom ?? settings.zoom) + 10);
    return true;
  }
  if (mod && key === '-') {
    event.preventDefault();
    setZoom((activeTab()?.zoom ?? settings.zoom) - 10);
    return true;
  }
  if (mod && key === '0') {
    event.preventDefault();
    const tab = activeTab();
    if (tab) {
      tab.zoom = settings.zoom;
      if (tab.url) delete zoomByHost[hostOf(tab.url)];
      store.set('browser.zoomByHost', zoomByHost);
      syncChrome();
    }
    return true;
  }
  if (mod && key === 'tab') {
    event.preventDefault();
    const visible = tabs.filter((tab) => tab.workspaceId === activeWorkspaceId);
    if (visible.length > 1) {
      const index = visible.findIndex((tab) => tab.id === activeId);
      const next = (index + (event.shiftKey ? -1 : 1) + visible.length) % visible.length;
      setActive(visible[next]);
    }
    return true;
  }
  if (mod && /^[1-9]$/.test(key)) {
    const visible = tabs.filter((tab) => tab.workspaceId === activeWorkspaceId);
    const tab = visible[Number(key) - 1];
    if (tab) {
      event.preventDefault();
      setActive(tab);
      return true;
    }
  }
  if (event.altKey && key === 'arrowleft') {
    event.preventDefault();
    go(-1);
    return true;
  }
  if (event.altKey && key === 'arrowright') {
    event.preventDefault();
    go(1);
    return true;
  }
  if (event.altKey && key === 'home') {
    event.preventDefault();
    goHome();
    return true;
  }
  if (event.key === 'Escape') {
    if (!el['menu-popover'].hidden) el['menu-popover'].hidden = true;
    else if (!el['site-popover'].hidden) el['site-popover'].hidden = true;
    else if (!el['findbar'].hidden) toggleFind(false);
    else if (overlayOpen) {
      closeTabSearch();
      el['shortcuts-overlay'].hidden = true;
    }     else if (!el['side-panel'].hidden) closePanel();
    else if (!el['release-sheet'].hidden) closeReleaseSheet();
    else if (activeTab()?.game) closeGame();
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------- life */

function tickClock() {
  const now = new Date();
  el['clock-time'].textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  el['clock-date'].textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const hour = now.getHours();
  el.greeting.textContent = hour < 5 ? 'Still up?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

function snoozeTabs() {
  if (!settings.hibernation) return;
  const now = Date.now();
  let changed = false;
  for (const tab of tabs) {
    if (tab.id === activeId || !tab.url || tab.sleeping) continue;
    if (now - tab.lastActive > SLEEP_AFTER) {
      tab.sleeping = true;
      tab.frame.src = 'about:blank';
      changed = true;
    }
  }
  if (changed) renderTabs();
}

function boot() {
  safe(applyTheme, 'theme');
  safe(applyBlocker, 'shield state');
  safe(() => {
    hydrateSettings();
    bindSettings();
  }, 'settings');

  // Wire the controls before anything that can fail: a bad saved session or a
  // sandboxed frame must never leave the whole shell unresponsive.
  safe(wire, 'controls');

  safe(() => {
    el.app.classList.toggle('is-sidebar-hidden', Boolean(store.get('browser.sidebarHidden')));
    renderShortcuts();
    renderGames();
    renderDials();
    renderBookmarks();
    renderBookmarksBar();
    renderNotes();
    renderFeeds();
    renderDownloads();
    renderRecent();
  }, 'collections');

  try {
    restoreSession();
  } catch (error) {
    console.error('[browser] session restore failed:', error);
    for (const tab of tabs.splice(0)) tab.frame.remove();
    activeId = null;
    restoringSession = false;
  }
  if (!tabs.length) safe(() => createTab(), 'new tab');

  safe(renderWorkspaces, 'workspaces');
  safe(syncChrome, 'chrome');
  safe(tickClock, 'clock');
  safe(refreshStats, 'shield stats');

  setInterval(tickClock, 15_000);
  setInterval(snoozeTabs, 60_000);
  setInterval(refreshStats, 30_000);
}

boot();
