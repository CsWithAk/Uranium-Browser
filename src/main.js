const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, WebContentsView, ipcMain, shell, session, safeStorage, dialog, clipboard, Menu } = require('electron');

const { spawn } = require('node:child_process');
const BASE_USER_DATA = app.getPath('userData');
const PROFILE_ARG = process.argv.find(arg => arg.startsWith('--uranium-profile='));
const REQUESTED_PROFILE_ID = PROFILE_ARG ? PROFILE_ARG.split('=').slice(1).join('=') : 'personal';
const LAUNCH_PROFILE_ID = /^[a-z0-9-]{1,40}$/i.test(REQUESTED_PROFILE_ID) ? REQUESTED_PROFILE_ID : 'personal';
// Always use the same runtime directory for a given profile, including Personal.
// In v2.1.0 the first Personal window used Electron's default userData path while
// a subsequently opened Personal window used profile-runtime/personal, splitting cookies.
const PROFILE_RUNTIME_DIR = path.join(BASE_USER_DATA, 'profile-runtime', LAUNCH_PROFILE_ID);
try {
  fs.mkdirSync(PROFILE_RUNTIME_DIR, { recursive: true });
  app.setPath('userData', PROFILE_RUNTIME_DIR);
  // One-time compatibility migration for the original Personal persistent partitions.
  const oldPartitions = path.join(BASE_USER_DATA, 'Partitions');
  const newPartitions = path.join(PROFILE_RUNTIME_DIR, 'Partitions');
  if (LAUNCH_PROFILE_ID === 'personal' && fs.existsSync(oldPartitions) && !fs.existsSync(newPartitions)) {
    fs.cpSync(oldPartitions, newPartitions, { recursive: true, errorOnExist: false });
    console.info('[Uranium] Migrated existing Personal website sessions.');
  }
} catch (error) {
  console.warn('[Uranium] Could not initialize profile runtime directory:', error.message);
}

// Read .env reliably in development and from an external config location in packaged builds.
// Values already supplied by the operating system take precedence.
function loadProjectEnv() {
  const candidates = [
    path.resolve(__dirname, '..', '.env'),
    path.resolve(app.getAppPath(), '.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(path.dirname(process.execPath), '.env'),
    path.resolve(app.getPath('userData'), '.env')
  ];
  const checked = [...new Set(candidates)];
  let loadedFrom = null;
  for (const envPath of checked) {
    try {
      let source = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
      // Also tolerate UTF-16 LE files saved by some Windows editors.
      if (source.includes('\u0000')) source = fs.readFileSync(envPath, 'utf16le').replace(/^\uFEFF/, '');
      for (const rawLine of source.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!match) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        } else {
          value = value.replace(/\s+#.*$/, '').trim();
        }
        if (process.env[match[1]] === undefined) process.env[match[1]] = value;
      }
      loadedFrom = envPath;
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`[Uranium] Could not read env file ${envPath}:`, error.message);
    }
  }
  const clientId = (process.env.URANIUM_GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.URANIUM_GOOGLE_CLIENT_SECRET || '').trim();
  if (clientId) {
    process.env.URANIUM_GOOGLE_CLIENT_ID = clientId.replace(/^['"]|['"]$/g, '');
    if (clientSecret) process.env.URANIUM_GOOGLE_CLIENT_SECRET = clientSecret.replace(/^['"]|['"]$/g, '');
    console.info(`[Uranium] Google OAuth Client ID loaded${loadedFrom ? ` from ${loadedFrom}` : ' from process environment'}.`);
    console.info(`[Uranium] Google OAuth Client Secret ${clientSecret ? 'loaded' : 'not configured (will attempt PKCE without it)'}.`);
  } else {
    console.warn(`[Uranium] Google OAuth Client ID not found. Checked: ${checked.join(' | ')}`);
  }
}
loadProjectEnv();

const { pathToFileURL } = require('node:url');
const { createServer } = require('node:http');
const { randomBytes, createHash } = require('node:crypto');

const ROOT = __dirname;
const NEW_TAB_FILE = path.join(ROOT, 'newtab.html');
const CLASSIC_DASHBOARD_FILE = path.join(ROOT, 'classic-dashboard.html');
const APP_ICON = path.join(ROOT, 'assets', 'uranium-icon.ico');
const USER_DATA = () => BASE_USER_DATA;
const LEGACY_DATA_FILE = () => path.join(USER_DATA(), 'uranium-data.json');
const PROFILES_FILE = () => path.join(USER_DATA(), 'uranium-profiles.json');
const profileDataDir = id => path.join(USER_DATA(), 'profiles', String(id));
const privateWindows = new Map();
const configuredPrivateSessions = new Set();
const DATA_FILE = () => path.join(profileDataDir(activeProfileId), 'uranium-data.json');
const profilePartition = id => `persist:uranium-profile-${id}`;
let profiles = [];
const configuredProfileSessions = new Set();
let activeProfileId = 'personal';
function safeProfileId(value) { return /^[a-z0-9-]{1,40}$/i.test(String(value || '')) ? String(value) : null; }
function loadProfiles() {
  try { const parsed = JSON.parse(fs.readFileSync(PROFILES_FILE(), 'utf8')); profiles = Array.isArray(parsed.profiles) ? parsed.profiles.filter(p => p && safeProfileId(p.id)).map(p => ({ id: p.id, name: String(p.name || 'Profile').slice(0, 32), avatar: String(p.avatar || '👤').slice(0, 8), avatarImage: typeof p.avatarImage === 'string' && /^data:image\/(png|jpeg|webp);base64,/i.test(p.avatarImage) && p.avatarImage.length <= 3_000_000 ? p.avatarImage : '', color: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : '#16c7b5', createdAt: p.createdAt || new Date().toISOString() })) : []; activeProfileId = safeProfileId(LAUNCH_PROFILE_ID) || safeProfileId(parsed.activeProfileId) || 'personal'; } catch { profiles = []; }
  if (!profiles.length) {
    profiles = [{ id: 'personal', name: 'Personal', avatar: '👤', color: '#16c7b5', createdAt: new Date().toISOString() }];
    activeProfileId = 'personal';
    fs.mkdirSync(profileDataDir('personal'), { recursive: true });
    try { if (fs.existsSync(LEGACY_DATA_FILE())) fs.copyFileSync(LEGACY_DATA_FILE(), DATA_FILE()); } catch (error) { console.warn('[Uranium] Could not migrate legacy browser data:', error.message); }
    saveProfiles();
  }
  if (!profiles.some(p => p.id === activeProfileId)) activeProfileId = profiles[0].id;
}
function refreshProfileRegistry() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PROFILES_FILE(), 'utf8'));
    if (Array.isArray(parsed.profiles)) {
      profiles = parsed.profiles.filter(p => p && safeProfileId(p.id)).map(p => ({
        id: p.id, name: String(p.name || 'Profile').slice(0, 32),
        avatar: String(p.avatar || '👤').slice(0, 8),
        avatarImage: typeof p.avatarImage === 'string' && /^data:image\/(png|jpeg|webp);base64,/i.test(p.avatarImage) && p.avatarImage.length <= 3_000_000 ? p.avatarImage : '',
        color: /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : '#16c7b5',
        createdAt: p.createdAt || new Date().toISOString()
      }));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[Uranium] Could not refresh profile registry:', error.message);
  }
  return profiles;
}
function saveProfiles() {
  try {
    fs.mkdirSync(USER_DATA(), { recursive: true });
    const temp = `${PROFILES_FILE()}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ activeProfileId, profiles }, null, 2), 'utf8');
    fs.renameSync(temp, PROFILES_FILE());
  } catch (error) { console.error('[Uranium] Could not save profiles:', error); }
}
function activeSession() { return session.fromPartition(profilePartition(activeProfileId)); }
function publicProfiles() { return profiles.map(p => ({ id: p.id, name: p.name, avatar: p.avatar || '👤', avatarImage: p.avatarImage || '', color: p.color || '#16c7b5', active: p.id === activeProfileId, googleName: p.id === activeProfileId ? (store.profile?.name || '') : '' })); }

const SEARCH_ENGINES = {
  google: q => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  bing: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  duckduckgo: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  brave: q => `https://search.brave.com/search?q=${encodeURIComponent(q)}`
};
const defaults = { bookmarks: [], history: [], downloads: [], profile: null, googleToken: null, passwordVault: null, settings: { searchEngine: 'google', homepage: 'newtab', restoreLastSession: false, sitePermissions: [], mouseNavigation: true, adBlockEnabled: true, searchSuggestions: true, extensions: [] } };
const tabs = new Map();
const recentlyClosedTabs = [];
let mainWindow, activeTabId = null, nextTabId = 1;
let contentBounds = { x: 0, y: 108, width: 1200, height: 700 };
let siteInfoOverlayOpen = false;
let searchSuggestionsOpen = false;
const adBlockCounters = new Map();
const loadedExtensions = new Map();
const AD_TRACKER_HOSTS = new Set(['doubleclick.net','googlesyndication.com','googleadservices.com','adservice.google.com','pagead2.googlesyndication.com','adnxs.com','adsrvr.org','advertising.com','adform.net','adroll.com','criteo.com',' taboola.com'.trim(),'outbrain.com','zedo.com','scorecardresearch.com','quantserve.com','analytics.twitter.com','connect.facebook.net','pixel.facebook.com','bat.bing.com','clarity.ms','hotjar.com','segment.io','segment.com','mixpanel.com','amplitude.com','branch.io','appsfflyer.com','adjust.com','quantserve.com','googletagmanager.com','google-analytics.com','analytics.google.com','stats.g.doubleclick.net','ads.youtube.com','amazon-adsystem.com','s.amazon-adsystem.com','media.net',' pubmatic.com'.trim(),'openx.net','rubiconproject.com','smartadserver.com','yieldmo.com','sharethrough.com','teads.tv','taboola.com']);
function isAdOrTrackerRequest(rawUrl) { try { const u = new URL(rawUrl); if (!['http:','https:'].includes(u.protocol)) return false; const host=u.hostname.toLowerCase(); for (const domain of AD_TRACKER_HOSTS) if (host===domain || host.endsWith('.'+domain)) return true; return /\/(?:ads?|adserver|adservice|advert|tracking|track|pixel|beacon)(?:[\/_?.-]|$)/i.test(u.pathname) && /(?:doubleclick|adservice|adsystem|analytics|tracking|pixel|beacon)/i.test(host); } catch { return false; } }
let store = structuredClone(defaults);

function loadStore() {
  try {
    fs.mkdirSync(profileDataDir(activeProfileId), { recursive: true });
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE(), 'utf8'));
    store = { ...defaults, ...parsed, settings: { ...defaults.settings, ...(parsed.settings || {}) } };
    if (!Array.isArray(store.settings.sitePermissions)) store.settings.sitePermissions = [];
    for (const b of store.bookmarks) if (!b.folder) b.folder = 'General';
  } catch { store = structuredClone(defaults); }
}
function saveStore() {
  try { fs.mkdirSync(path.dirname(DATA_FILE()), { recursive: true }); fs.writeFileSync(DATA_FILE(), JSON.stringify(store, null, 2), 'utf8'); }
  catch (error) { console.error('Could not save Uranium data:', error); }
}
function safeWebURL(input) {
  const raw = String(input || '').trim(); if (!raw) return null;
  let candidate = raw;
  if (/^(localhost|[\w-]+\.[a-z]{2,})(:\d+)?([/?#].*)?$/i.test(candidate)) candidate = `https://${candidate}`;
  else if (!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(candidate)) candidate = (SEARCH_ENGINES[store.settings.searchEngine] || SEARCH_ENGINES.google)(candidate);
  try { const u = new URL(candidate); return ['http:', 'https:'].includes(u.protocol) ? u.href : null; } catch { return null; }
}
function publicTab(tab) {
  const wc = tab.view.webContents;
  return { id: tab.id, title: tab.title || wc.getTitle() || 'New Tab', url: tab.url || wc.getURL() || '', loading: wc.isLoading(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), zoomFactor: tab.zoomFactor || 1, pinned: !!tab.pinned, active: tab.id === activeTabId };
}
function publicState() {
  return { profiles: publicProfiles(), activeProfile: profiles.find(p => p.id === activeProfileId) || null, adBlock: { enabled: store.settings.adBlockEnabled !== false, blockedCount: adBlockCounters.get(activeProfileId) || 0 }, tabs: [...tabs.values()].map(publicTab), activeTabId, recentlyClosedCount: recentlyClosedTabs.length, bookmarks: store.bookmarks, history: store.history.slice(0, 1000), downloads: store.downloads.slice(0, 100), settings: store.settings, profile: store.profile || null, googleConfigured: Boolean(process.env.URANIUM_GOOGLE_CLIENT_ID) };
}
function sendState() { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('uranium:state', publicState()); }
function addHistory(url, title) {
  if (!/^https?:/i.test(url || '')) return;
  const now = new Date().toISOString(); const item = store.history.find(h => h.url === url);
  if (item) { item.title = title || item.title; item.visitedAt = now; item.visits = (item.visits || 1) + 1; }
  else store.history.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, url, title: title || url, visitedAt: now, visits: 1 });
  store.history.sort((a,b) => new Date(b.visitedAt) - new Date(a.visitedAt)); store.history = store.history.slice(0, 1000); saveStore(); sendState();
}
function applyBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  for (const tab of tabs.values()) {
    if (tab.id === activeTabId) {
      // WebContentsView is a native layer above the toolbar DOM; move it below
      // the actual open overlay instead of relying on CSS z-index or a fixed offset.
      const overlayBottom = (siteInfoOverlayOpen || searchSuggestionsOpen) ? Number(contentBounds.overlayBottom) || 0 : 0;
      const viewY = Math.max(100, contentBounds.y, overlayBottom ? overlayBottom + 10 : contentBounds.y);
      const lostHeight = Math.max(0, viewY - contentBounds.y);
      tab.view.setBounds({ x: 0, y: viewY, width: Math.max(320, contentBounds.width), height: Math.max(240, contentBounds.height - lostHeight) });
      tab.view.setVisible(true);
    } else tab.view.setVisible(false);
  }
}
function homepageURL() {
  const home = store.settings.homepage || 'newtab';
  if (home === 'newtab') return pathToFileURL(NEW_TAB_FILE).href;
  return safeWebURL(home) || pathToFileURL(NEW_TAB_FILE).href;
}
async function openPageSource(wc, pageTitle = 'Page') {
  try {
    // This displays the current live DOM markup (after scripts have run), not the original network response bytes.
    const source = await wc.executeJavaScript('document.documentElement.outerHTML');
    const sourceWindow = new BrowserWindow({ width: 1100, height: 780, title: `Page source — ${pageTitle}`, backgroundColor: '#10141d', autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    const escaped = String(source).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = `<!doctype html><meta charset="utf-8"><title>Page source</title><style>body{margin:0;background:#10141d;color:#d8e1ef}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:24px;font:13px/1.55 Consolas,monospace}</style><pre>${escaped}</pre>`;
    await sourceWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  } catch (error) { dialog.showErrorBox('View source failed', error.message); }
}

const autofillPrompted = new WeakMap();
async function offerSavedPasswordFill(wc) {
  try {
    const pageUrl = wc.getURL(); const pageOrigin = new URL(pageUrl).origin;
    if (!/^https?:$/.test(new URL(pageUrl).protocol) || autofillPrompted.get(wc) === pageOrigin) return;
    autofillPrompted.set(wc, pageOrigin);
    const entries = readPasswordVault().filter(item => { try { return new URL(item.url).origin === pageOrigin && item.username && item.password; } catch { return false; } });
    if (!entries.length || wc.isDestroyed()) return;
    const entry = entries[0];
    const answer = await dialog.showMessageBox(mainWindow, { type: 'question', buttons: ['Fill saved login', 'Not now'], defaultId: 1, cancelId: 1, noLink: true, title: 'Uranium Password Manager', message: `A saved login is available for ${new URL(pageUrl).hostname}.`, detail: `Username: ${entry.username}\nFill it into this page? Passwords are never filled without your confirmation.` });
    if (answer.response !== 0 || wc.isDestroyed() || wc.getURL() !== pageUrl) return;
    const payload = JSON.stringify({ username: entry.username, password: entry.password });
    const code = `(() => { const saved=${payload}; const visible=(el)=>!!(el&&el.getClientRects().length); const pass=[...document.querySelectorAll('input[type="password"]')].find(visible); if(!pass)return false; const user=[...document.querySelectorAll('input:not([type]),input[type="text"],input[type="email"],input[autocomplete="username"]')].find(el=>visible(el)&&!el.readOnly&&!el.disabled); const set=(el,value)=>{const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,value);else el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};if(user)set(user,saved.username);set(pass,saved.password);return true; })()`;
    await wc.executeJavaScriptInIsolatedWorld(999, [{ code }]);
  } catch (error) { console.warn('[Uranium] Password autofill was not available:', error.message); }
}

function attachViewEvents(tab) {
  const wc = tab.view.webContents;
  wc.on('dom-ready', () => { if (wc.getURL().startsWith('http')) offerSavedPasswordFill(wc); });
  wc.on('page-title-updated', (_e, title) => { tab.title = title; sendState(); });
  wc.on('did-navigate', (_e, url) => { tab.url = url; if (!url.startsWith('file:')) addHistory(url, wc.getTitle()); sendState(); });
  wc.on('did-navigate-in-page', (_e, url) => { tab.url = url; sendState(); });
  wc.on('did-start-loading', sendState); wc.on('did-stop-loading', sendState);
  wc.on('render-process-gone', () => { tab.title = 'Page crashed'; sendState(); });
  // Open legitimate target=_blank / window.open links as separate native popup windows.
  wc.setWindowOpenHandler(({ url }) => {
    let allowed = false;
    try { const parsed = new URL(url); allowed = ['http:', 'https:', 'about:'].includes(parsed.protocol) && (parsed.protocol !== 'about:' || parsed.href === 'about:blank'); } catch {}
    if (!allowed) return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: { width: 1040, height: 760, minWidth: 520, minHeight: 420, backgroundColor: '#0b1020', icon: APP_ICON, autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false } } };
  });
  wc.on('did-create-window', popup => {
    popup.setMenuBarVisibility(false);
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', (event, target) => { try { if (!['http:', 'https:', 'about:'].includes(new URL(target).protocol)) event.preventDefault(); } catch { event.preventDefault(); } });
    popup.webContents.on('will-redirect', (event, target) => { try { if (!['http:', 'https:', 'about:'].includes(new URL(target).protocol)) event.preventDefault(); } catch { event.preventDefault(); } });
  });
  // Chromium-style page context menu with practical browser actions.
  wc.on('context-menu', (_event, params) => {
    const pageUrl = wc.getURL();
    const pageTitle = wc.getTitle() || pageUrl;
    const safePage = /^https?:\/\//i.test(pageUrl);
    const menuItems = [
      { label: 'Back', accelerator: 'Alt+Left', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', accelerator: 'Alt+Right', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', accelerator: 'Ctrl+R', click: () => wc.reload() },
      { type: 'separator' },
      { label: 'Ask Gemini', click: () => shell.openExternal(`https://gemini.google.com/app?prompt=${encodeURIComponent(`Help me understand this page: ${pageUrl}`)}`) },
      { type: 'separator' },
      { label: 'Save as…', accelerator: 'Ctrl+S', enabled: safePage, click: async () => {
        const suggested = String(pageTitle).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 90) || 'webpage';
        const result = await dialog.showSaveDialog(mainWindow, { title: 'Save webpage', defaultPath: `${suggested}.html`, filters: [{ name: 'Webpage, complete', extensions: ['html'] }, { name: 'MHTML archive', extensions: ['mhtml'] }] });
        if (!result.canceled && result.filePath) wc.savePage(result.filePath, result.filePath.toLowerCase().endsWith('.mhtml') ? 'MHTML' : 'HTMLComplete', error => { if (error) dialog.showErrorBox('Save failed', error.message); });
      } },
      { label: 'Print…', accelerator: 'Ctrl+P', enabled: safePage, click: () => wc.print({ printBackground: true }) },
      { label: 'Cast…', enabled: false, toolTip: 'Casting is not supported by the current Electron build.' },
      { label: 'Search this tab with Google Lens', enabled: safePage, click: () => shell.openExternal(`https://lens.google.com/uploadbyurl?url=${encodeURIComponent(params.srcURL || pageUrl)}`) },
      { label: 'Open in reading mode', enabled: safePage, click: async () => {
        try {
          const article = await wc.executeJavaScript(`(() => { const root = document.querySelector('article, main') || document.body; return { title: document.title, text: (root.innerText || '').slice(0, 100000), url: location.href }; })()`);
          const escape = value => String(value || '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
          const paragraphs = article.text.split(/\n{2,}/).map(part => part.trim()).filter(Boolean).map(part => `<p>${escape(part).replace(/\n/g, '<br>')}</p>`).join('');
          const reader = new BrowserWindow({ width: 900, height: 760, minWidth: 560, minHeight: 420, title: `Reading mode — ${article.title}`, backgroundColor: '#f7f5ef', autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
          const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(article.title)}</title><style>body{max-width:760px;margin:56px auto;padding:0 28px;color:#252525;background:#f7f5ef;font:19px/1.8 Georgia,serif}h1{font:700 34px/1.2 Arial,sans-serif}a{color:#1769aa} .source{font:13px Arial,sans-serif;color:#777;overflow-wrap:anywhere;margin-bottom:32px}</style></head><body><h1>${escape(article.title)}</h1><div class="source">${escape(article.url)}</div>${paragraphs}</body></html>`;
          reader.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        } catch (error) { dialog.showErrorBox('Reading mode unavailable', error.message); }
      } },
      { type: 'separator' },
      { label: 'Send to your device', enabled: false, toolTip: 'Device sync is not configured yet.' },
      { label: 'Create QR Code for this page', enabled: safePage, click: async () => {
        const answer = await dialog.showMessageBox(mainWindow, { type: 'info', buttons: ['Create QR code', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Create QR code', message: 'The current page URL will be sent to QuickChart to generate a QR code.', detail: pageUrl });
        if (answer.response === 0) shell.openExternal(`https://quickchart.io/qr?size=320&margin=2&text=${encodeURIComponent(pageUrl)}`);
      } },
      { type: 'separator' },
      { label: 'Translate to English', enabled: safePage, click: () => shell.openExternal(`https://translate.google.com/translate?sl=auto&tl=en&u=${encodeURIComponent(pageUrl)}`) },
      { type: 'separator' },
      { label: 'View page source', accelerator: 'Ctrl+U', enabled: safePage, click: () => openPageSource(wc, pageTitle) },
      { label: 'Inspect', accelerator: 'Ctrl+Shift+I', click: () => wc.inspectElement(params.x, params.y) }
    ];
    if (params.linkURL) menuItems.splice(3, 0, { label: 'Open link in new tab', click: () => createTab(params.linkURL) }, { label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) }, { type: 'separator' });
    if (params.selectionText) menuItems.splice(4, 0, { label: `Search Google for “${params.selectionText.slice(0, 48)}”`, click: () => createTab(SEARCH_ENGINES[store.settings.searchEngine](params.selectionText)) }, { label: 'Copy selection', click: () => clipboard.writeText(params.selectionText) }, { type: 'separator' });
    if (params.isEditable) menuItems.splice(0, 0, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' });
    Menu.buildFromTemplate(menuItems).popup({ window: mainWindow });
  });
  // Clicking the page dismisses an open browser side panel; normal page interaction remains intact.
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'mouseDown' && input.button === 'left' && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('uranium:dismiss-overlays');
    if (input.type === 'mouseDown' && store.settings.mouseNavigation !== false) {
      if (input.button === 'back' && wc.navigationHistory.canGoBack()) { event.preventDefault(); wc.navigationHistory.goBack(); return; }
      if (input.button === 'forward' && wc.navigationHistory.canGoForward()) { event.preventDefault(); wc.navigationHistory.goForward(); return; }
    }
    // Chromium-style page zoom shortcuts work even while the website view has focus.
    const mod = input.control || input.meta;
    if (input.type === 'mouseWheel' && mod) { event.preventDefault(); changeZoom(tab, input.deltaY < 0 ? 1 : -1); return; }
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (mod && (key === '+' || key === '=' || key === 'add')) { event.preventDefault(); changeZoom(tab, 1); }
    else if (mod && (key === '-' || key === '_' || key === 'subtract')) { event.preventDefault(); changeZoom(tab, -1); }
    else if (mod && key === '0') { event.preventDefault(); changeZoom(tab, 0); }
    else if (mod && input.shift && key === 'n') { event.preventDefault(); createPrivateWindow(); }
    else if (mod && input.shift && key === 't') { event.preventDefault(); createTab(recentlyClosedTabs.shift() || 'newtab'); }
    else if (mod && key === 't') { event.preventDefault(); createTab('newtab'); }
    else if (mod && key === 'w') { event.preventDefault(); closeTab(tab.id); }
    else if (mod && key === 'r') { event.preventDefault(); wc.reload(); }
    else if (mod && input.shift && (key === 'i' || key === 'j')) { event.preventDefault(); wc.openDevTools({ mode: 'detach' }); }
    else if (key === 'f12') { event.preventDefault(); wc.openDevTools({ mode: 'detach' }); }
    else if (mod && key === 'p') { event.preventDefault(); wc.print({ printBackground: true }); }
    else if (mod && key === 's') { event.preventDefault(); const suggested = (wc.getTitle() || 'webpage').replace(/[<>:"/\\|?*]/g, '_').slice(0, 90) + '.html'; dialog.showSaveDialog(mainWindow, { defaultPath: suggested, filters: [{ name: 'Webpage', extensions: ['html'] }] }).then(result => { if (!result.canceled && result.filePath) wc.savePage(result.filePath, 'HTMLComplete', error => { if (error) dialog.showErrorBox('Save failed', error.message); }); }); }
    else if (mod && key === 'u') { event.preventDefault(); openPageSource(wc, wc.getTitle() || 'Page'); }
    else if (mod && key === 'l') { event.preventDefault(); mainWindow?.webContents.send('uranium:focus-address'); }
    else if (mod && key === 'd') { event.preventDefault(); const u=wc.getURL(); if(/^https?:/i.test(u)){const n=new URL(u);n.hash='';if(!store.bookmarks.some(b=>b.url===n.href))store.bookmarks.unshift({id:`${Date.now()}`,url:n.href,title:wc.getTitle()||u,folder:'General',createdAt:new Date().toISOString()});saveStore();sendState();} }
    else if (mod && key === 'tab') { event.preventDefault(); const ids=[...tabs.keys()]; const i=ids.indexOf(activeTabId); const next=ids[(i+(input.shift?ids.length-1:1))%ids.length]; if(next){activeTabId=next;applyBounds();sendState();} }
    else if (mod && /^[1-8]$/.test(key)) { event.preventDefault(); const target=[...tabs.keys()][Number(key)-1]; if(target){activeTabId=target;applyBounds();sendState();} }
    else if (mod && key === '9') { event.preventDefault(); const target=[...tabs.keys()].at(-1); if(target){activeTabId=target;applyBounds();sendState();} }
    else if (input.alt && key === 'arrowleft' && wc.navigationHistory.canGoBack()) { event.preventDefault(); wc.navigationHistory.goBack(); }
    else if (input.alt && key === 'arrowright' && wc.navigationHistory.canGoForward()) { event.preventDefault(); wc.navigationHistory.goForward(); }
    else if (key === 'f5') { event.preventDefault(); wc.reload(); }
    else if (key === 'escape' && mainWindow) mainWindow.webContents.send('uranium:dismiss-overlays');
  });
  wc.on('will-navigate', (event, url) => {
    if (url.startsWith('file://')) { if (![pathToFileURL(NEW_TAB_FILE).href, pathToFileURL(CLASSIC_DASHBOARD_FILE).href].includes(new URL(url).href)) event.preventDefault(); return; }
    try { if (!['http:', 'https:'].includes(new URL(url).protocol)) event.preventDefault(); } catch { event.preventDefault(); }
  });
  wc.on('will-redirect', (event, url) => { try { if (!['http:', 'https:', 'file:'].includes(new URL(url).protocol)) event.preventDefault(); } catch { event.preventDefault(); } });
}
function changeZoom(tab, direction) {
  if (!tab || tab.view.webContents.isDestroyed()) return 1;
  const next = direction === 0 ? 1 : Math.min(2, Math.max(0.5, Math.round(((tab.zoomFactor || 1) + direction * 0.1) * 100) / 100));
  tab.zoomFactor = next; tab.view.webContents.setZoomFactor(next); sendState(); return next;
}
function createTab(target = 'newtab', options = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const id = nextTabId++;
  const destination = target === 'newtab' ? homepageURL() : target === 'classic-dashboard' ? pathToFileURL(CLASSIC_DASHBOARD_FILE).href : safeWebURL(target);
  const isTrustedDashboard = [pathToFileURL(NEW_TAB_FILE).href, pathToFileURL(CLASSIC_DASHBOARD_FILE).href].includes(destination);
  const view = new WebContentsView({ webPreferences: { partition: profilePartition(activeProfileId), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false, ...(isTrustedDashboard ? { preload: path.join(ROOT, 'preload.js') } : {}) } });
  const tab = { id, view, title: 'New Tab', url: '', zoomFactor: 1, pinned: !!options.pinned }; tabs.set(id, tab); mainWindow.contentView.addChildView(view); attachViewEvents(tab); activeTabId = id; applyBounds();
  if (destination) view.webContents.loadURL(destination); sendState(); return id;
}
function closeTab(id) {
  const tab = tabs.get(Number(id)); if (!tab) return;
  const closedUrl = tab.view.webContents.getURL(); if (closedUrl && !closedUrl.startsWith('file:')) recentlyClosedTabs.unshift(closedUrl);
  if (recentlyClosedTabs.length > 10) recentlyClosedTabs.length = 10;
  const ids = [...tabs.keys()], index = ids.indexOf(tab.id);
  mainWindow.contentView.removeChildView(tab.view); tab.view.webContents.close(); tabs.delete(tab.id);
  if (activeTabId === tab.id) { const remaining = [...tabs.keys()]; activeTabId = remaining[Math.max(0,index-1)] ?? remaining[0] ?? null; }
  if (!tabs.size) createTab('newtab'); applyBounds(); sendState();
}
function activeTab() { return tabs.get(activeTabId); }
function createPrivateWindow(targetUrl = 'https://www.google.com/', sharedPartition = null) {
  const partition = sharedPartition || `uranium-private-${randomBytes(12).toString('hex')}`;
  const privateSession = session.fromPartition(partition);
  const win = new BrowserWindow({ width: 1180, height: 820, minWidth: 760, minHeight: 520, title: 'Uranium — Private Browsing', icon: APP_ICON, backgroundColor: '#0b1020', autoHideMenuBar: true, webPreferences: { preload: path.join(ROOT, 'private-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const view = new WebContentsView({ webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false } });
  win.contentView.addChildView(view);
  const record = { win, view, partition, privateSession };
  privateWindows.set(win.id, record);
  const updateBounds = () => { if (win.isDestroyed() || view.webContents.isDestroyed()) return; const [width, height] = win.getContentSize(); view.setBounds({ x: 0, y: 66, width: Math.max(320, width), height: Math.max(240, height - 66) }); view.setVisible(true); };
  const sendPrivateState = () => { if (!win.isDestroyed() && !view.webContents.isDestroyed()) win.webContents.send('uranium:private-state', { url: view.webContents.getURL(), title: view.webContents.getTitle() || 'Private tab', canGoBack: view.webContents.navigationHistory.canGoBack(), canGoForward: view.webContents.navigationHistory.canGoForward(), loading: view.webContents.isLoading() }); };
  for (const eventName of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) view.webContents.on(eventName, sendPrivateState);
  view.webContents.setWindowOpenHandler(({ url }) => { try { const parsed = new URL(url); if (['http:', 'https:'].includes(parsed.protocol)) createPrivateWindow(url, partition); } catch {} return { action: 'deny' }; });
  view.webContents.on('will-navigate', (event, url) => { try { if (!['http:', 'https:'].includes(new URL(url).protocol)) event.preventDefault(); } catch { event.preventDefault(); } });
  win.on('resize', updateBounds);
  win.webContents.once('did-finish-load', () => { updateBounds(); win.webContents.send('uranium:private-state', { url: '', title: 'Private browsing', canGoBack: false, canGoForward: false, loading: false }); });
  win.on('closed', async () => {
    privateWindows.delete(win.id);
    const sessionStillInUse = [...privateWindows.values()].some(item => item.partition === partition);
    if (!sessionStillInUse) { try { await privateSession.clearStorageData(); await privateSession.clearCache(); await privateSession.flushStorageData(); } catch (error) { console.warn('[Uranium] Private session cleanup:', error.message); } configuredPrivateSessions.delete(privateSession); }
    try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch {}
  });
  if (!configuredPrivateSessions.has(privateSession)) {
    configuredPrivateSessions.add(privateSession);
    privateSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => callback(isAdOrTrackerRequest(details.url) ? { cancel: true } : {}));
    privateSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    privateSession.on('will-download', async (_event, item, downloadWebContents) => {
      item.pause();
      const ownerWindow = BrowserWindow.fromWebContents(downloadWebContents) || win;
      const suggested = item.getFilename() || 'download';
      const result = await dialog.showSaveDialog(ownerWindow, { title: 'Save private download', defaultPath: suggested });
      if (result.canceled || !result.filePath) { item.cancel(); return; }
      item.setSavePath(result.filePath); item.resume();
    });
  }
  win.loadFile(path.join(ROOT, 'private.html')).catch(error => console.error('[Uranium] Could not open private window:', error));
  view.webContents.loadURL(targetUrl);
  win.show();
  return win;
}
function privateRecord(sender) { const win = BrowserWindow.fromWebContents(sender); return win ? privateWindows.get(win.id) : null; }


function openProfileInWindow(profileId) {
  const id = safeProfileId(profileId);
  refreshProfileRegistry();
  if (!id || !profiles.some(profile => profile.id === id)) return Promise.resolve({ ok: false, error: 'Profile not found.' });
  if (id === activeProfileId) { mainWindow?.show(); mainWindow?.focus(); return Promise.resolve({ ok: true, alreadyOpen: true }); }
  const args = app.isPackaged ? [`--uranium-profile=${id}`] : [app.getAppPath(), `--uranium-profile=${id}`];
  return new Promise(resolve => {
    let settled = false;
    try {
      const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
      child.once('spawn', () => {
        if (!settled) { settled = true; child.unref(); resolve({ ok: true, openedInNewWindow: true }); }
      });
      child.once('error', error => {
        if (!settled) { settled = true; resolve({ ok: false, error: `Could not open profile window: ${error.message}` }); }
      });
    } catch (error) {
      resolve({ ok: false, error: `Could not open profile window: ${error.message}` });
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({ width: 1440, height: 920, minWidth: 900, minHeight: 620, frame: false, icon: APP_ICON, backgroundColor: '#0b1020', title: `Uranium Browser — ${profiles.find(p => p.id === activeProfileId)?.name || 'Personal'}`, autoHideMenuBar: true, webPreferences: { preload: path.join(ROOT,'chrome-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  mainWindow.loadFile(path.join(ROOT,'browser.html')); mainWindow.webContents.once('did-finish-load', () => { const restore=store.settings.restoreLastSession&&Array.isArray(store.lastSession)?store.lastSession:[]; if(restore.length){restore.slice(0,20).forEach((url)=>createTab(url==='newtab'||url===pathToFileURL(NEW_TAB_FILE).href||url===pathToFileURL(CLASSIC_DASHBOARD_FILE).href?'newtab':url));}else createTab('newtab'); });
  mainWindow.on('resize', () => mainWindow.webContents.send('uranium:request-bounds')); mainWindow.on('closed', () => { mainWindow = null; });
}

ipcMain.handle('uranium:create-tab', (_e,url) => createTab(url || 'newtab'));
ipcMain.handle('uranium:open-private-window', () => { createPrivateWindow(); return { ok: true }; });
ipcMain.handle('uranium:private-navigate', (e, input) => { const record=privateRecord(e.sender); if(!record)return {ok:false,error:'Private window is no longer available.'}; const raw=String(input||'').trim(); if(!raw)return {ok:false,error:'Enter a website address or search term.'}; let url=raw; if(/^(localhost|[\w-]+\.[a-z]{2,})(:\d+)?([/?#].*)?$/i.test(url))url=`https://${url}`; else if(!/^[a-z][a-z0-9+.-]*:/i.test(url))url=`https://www.google.com/search?q=${encodeURIComponent(url)}`; try{const parsed=new URL(url);if(!['http:','https:'].includes(parsed.protocol))throw new Error();record.view.webContents.loadURL(parsed.href);return {ok:true};}catch{return {ok:false,error:'Only HTTP and HTTPS websites are supported.'};} });
ipcMain.handle('uranium:private-action', (e, action) => { const record=privateRecord(e.sender); if(!record)return; const wc=record.view.webContents; if(action==='back'&&wc.navigationHistory.canGoBack())wc.navigationHistory.goBack(); else if(action==='forward'&&wc.navigationHistory.canGoForward())wc.navigationHistory.goForward(); else if(action==='reload')wc.reload(); else if(action==='home')wc.loadURL('https://www.google.com/'); else if(action==='close')record.win.close(); });
ipcMain.handle('uranium:switch-tab', (_e,id) => { if (tabs.has(Number(id))) { activeTabId=Number(id); applyBounds(); sendState(); } });
ipcMain.handle('uranium:close-tab', (_e,id) => closeTab(id));
ipcMain.handle('uranium:navigate', (_e,input) => { const tab=activeTab(), url=safeWebURL(input); if(!tab||!url)return {ok:false,error:'Enter a valid website address or search term.'}; tab.view.webContents.loadURL(url); return {ok:true}; });
ipcMain.handle('uranium:back',()=>{const wc=activeTab()?.view.webContents;if(wc?.navigationHistory.canGoBack())wc.navigationHistory.goBack();});
ipcMain.handle('uranium:forward',()=>{const wc=activeTab()?.view.webContents;if(wc?.navigationHistory.canGoForward())wc.navigationHistory.goForward();});
ipcMain.handle('uranium:reload',()=>activeTab()?.view.webContents.reload());
ipcMain.handle('uranium:home',()=>activeTab()?.view.webContents.loadURL(homepageURL()));
ipcMain.handle('uranium:bounds',(_e,b)=>{if(!b||![b.x,b.y,b.width,b.height].every(Number.isFinite))return;contentBounds=b;applyBounds();});
ipcMain.handle('uranium:site-info-open',(_e,open)=>{siteInfoOverlayOpen=!!open;applyBounds();return {ok:true};});
ipcMain.handle('uranium:search-suggestions-open',(_e,open)=>{searchSuggestionsOpen=!!open;applyBounds();return {ok:true};});
ipcMain.handle('uranium:window-control',(e,action)=>{const w=BrowserWindow.fromWebContents(e.sender);if(!w)return;if(action==='minimize')w.minimize();if(action==='maximize')w.isMaximized()?w.unmaximize():w.maximize();if(action==='close')w.close();});
ipcMain.handle('uranium:zoom',(_e,action)=>changeZoom(activeTab(),action==='in'?1:action==='out'?-1:0));
ipcMain.handle('uranium:is-maximized', e => BrowserWindow.fromWebContents(e.sender)?.isMaximized() || false);
ipcMain.handle('uranium:add-bookmark',(_e,item)=>{const url=safeWebURL(item?.url);if(!url)return{ok:false,error:'Only regular websites can be bookmarked.'};if(!store.bookmarks.some(b=>b.url===url))store.bookmarks.unshift({id:Date.now().toString(),url,title:String(item.title||url).slice(0,180),folder:String(item.folder||'General').slice(0,40),createdAt:new Date().toISOString()});saveStore();sendState();return{ok:true};});
ipcMain.handle('uranium:toggle-bookmark',()=>{const tab=activeTab();const url=tab?.view.webContents.getURL();if(!url||!/^https?:\/\//i.test(url))return{ok:false,error:'Open a website before saving a bookmark.'};const normalizedUrl = new URL(url); normalizedUrl.hash = ''; const bookmarkUrl = normalizedUrl.href; const existing=store.bookmarks.find(b=>{try{const saved=new URL(b.url);saved.hash='';return saved.href===bookmarkUrl;}catch{return b.url===url;}});if(existing){store.bookmarks=store.bookmarks.filter(b=>b.id!==existing.id);saveStore();sendState();return{ok:true,saved:false};}store.bookmarks.unshift({id:`${Date.now()}-${Math.random().toString(36).slice(2,7)}`,url:bookmarkUrl,title:String(tab.view.webContents.getTitle()||url).slice(0,180),folder:'General',createdAt:new Date().toISOString()});saveStore();sendState();return{ok:true,saved:true};});
ipcMain.handle('uranium:tab-action',(_e,action,id)=>{const tab=tabs.get(Number(id));if(action==='reopen'){const url=recentlyClosedTabs.shift();if(url)createTab(url);return;}if(!tab)return;if(action==='pin'){tab.pinned=!tab.pinned;sendState();return;}if(action==='duplicate'){createTab(tab.view.webContents.getURL()||'newtab',{pinned:false});return;}if(action==='close-others'){for(const other of [...tabs.values()])if(other.id!==tab.id&&!other.pinned)closeTab(other.id);return;}if(action==='close')closeTab(tab.id);});
ipcMain.handle('uranium:remove-bookmark',(_e,id)=>{store.bookmarks=store.bookmarks.filter(b=>b.id!==String(id));saveStore();sendState();});
ipcMain.handle('uranium:open-bookmark',(_e,url)=>{const safe=safeWebURL(url);if(safe)activeTab()?.view.webContents.loadURL(safe);});
ipcMain.handle('uranium:clear-history',()=>{store.history=[];saveStore();sendState();});
ipcMain.handle('uranium:clear-downloads',()=>{store.downloads=[];saveStore();sendState();});
ipcMain.handle('uranium:clear-bookmarks',()=>{store.bookmarks=[];saveStore();sendState();});
ipcMain.handle('uranium:clear-data',async(_e,options={})=>{try{if(options.history)store.history=[];if(options.downloads)store.downloads=[];if(options.bookmarks)store.bookmarks=[];if(options.cookies||options.cache){const tasks=[];if(options.cookies)tasks.push(activeSession().clearStorageData({storages:['cookies','localstorage','indexdb','serviceworkers','cachestorage']}));if(options.cache)tasks.push(activeSession().clearCache());await Promise.all(tasks);}saveStore();sendState();return{ok:true};}catch(error){console.error('[Uranium] Clear browsing data failed:',error);return{ok:false,error:error.message||'Could not clear browsing data.'};}});
ipcMain.handle('uranium:update-settings',(_e,settings)=>{const next={...store.settings};if(['google','bing','duckduckgo','brave'].includes(settings?.searchEngine))next.searchEngine=settings.searchEngine;if(typeof settings?.homepage==='string'){const value=settings.homepage.trim();next.homepage=value==='newtab'?'newtab':(safeWebURL(value)||'newtab');}if(typeof settings?.restoreLastSession==='boolean')next.restoreLastSession=settings.restoreLastSession;if(typeof settings?.mouseNavigation==='boolean')next.mouseNavigation=settings.mouseNavigation;if(typeof settings?.adBlockEnabled==='boolean')next.adBlockEnabled=settings.adBlockEnabled;if(typeof settings?.searchSuggestions==='boolean')next.searchSuggestions=settings.searchSuggestions;store.settings=next;saveStore();sendState();return{ok:true,settings:store.settings};});
ipcMain.handle('uranium:reset-settings', () => {
  const extensions = Array.isArray(store.settings.extensions) ? store.settings.extensions : [];
  store.settings = { ...structuredClone(defaults.settings), extensions };
  saveStore(); sendState();
  return { ok: true, settings: store.settings };
});
ipcMain.handle('uranium:run-diagnostics', () => {
  let storageBytes = 0;
  const walk = dir => {
    try { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) walk(file); else { try { storageBytes += fs.statSync(file).size; } catch {} } } } catch {}
  };
  walk(profileDataDir(activeProfileId));
  return {
    ok: true,
    report: {
      appVersion: app.getVersion(), electronVersion: process.versions.electron,
      chromiumVersion: process.versions.chrome, nodeVersion: process.versions.node,
      profileId: activeProfileId, profileName: profiles.find(p => p.id === activeProfileId)?.name || 'Profile',
      profileWindow: app.getPath('userData'), tabsOpen: tabs.size,
      bookmarks: store.bookmarks.length, historyEntries: store.history.length,
      downloads: store.downloads.length, extensions: (store.settings.extensions || []).length,
      adBlockEnabled: store.settings.adBlockEnabled !== false,
      searchSuggestionsEnabled: store.settings.searchSuggestions !== false,
      googleOAuthConfigured: Boolean(process.env.URANIUM_GOOGLE_CLIENT_ID),
      profileDataSizeBytes: storageBytes, checkedAt: new Date().toISOString()
    }
  };
});

ipcMain.handle('uranium:open-download',(_e,id)=>{const item=store.downloads.find(d=>d.id===String(id)&&d.state==='completed');if(item&&item.path)shell.openPath(item.path);});
ipcMain.handle('uranium:show-download',(_e,id)=>{const item=store.downloads.find(d=>d.id===String(id));if(item&&item.path)shell.showItemInFolder(item.path);});
ipcMain.handle('uranium:open-google-app',(_e,url)=>{const safe=safeWebURL(url);if(safe)activeTab()?.view.webContents.loadURL(safe);return {ok:!!safe};});
ipcMain.handle('uranium:open-panel',(_e,type)=>{if(['bookmarks','history','downloads','settings','passwords'].includes(type)&&mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('uranium:open-panel',type);});
async function runHomepageAction(method){const tab=activeTab();if(!tab||tab.view.webContents.isDestroyed())return{ok:false,error:'No active tab is available.'};const wc=tab.view.webContents;const dashboardUrls=[pathToFileURL(NEW_TAB_FILE).href,pathToFileURL(CLASSIC_DASHBOARD_FILE).href];try{if(!dashboardUrls.includes(wc.getURL())){await wc.loadURL(pathToFileURL(NEW_TAB_FILE).href);}const result=await wc.executeJavaScript(`(async()=>{const fn=window[${JSON.stringify(method)}];if(typeof fn!=='function')return false;fn();return true;})()`);if(!result)return{ok:false,error:'The homepage customization feature is unavailable on this dashboard.'};return{ok:true};}catch(error){return{ok:false,error:error.message||'Could not open homepage tools.'};}}
ipcMain.handle('uranium:open-home-designs',()=>runHomepageAction('openUraniumHomeDesigns'));
ipcMain.handle('uranium:open-homepage-customize',()=>runHomepageAction('openUraniumHomepageSettings'));
ipcMain.handle('uranium:google-sign-in', async () => {
  const clientId = process.env.URANIUM_GOOGLE_CLIENT_ID;
  if (!clientId) return { ok: false, error: 'Google sign-in is not configured. Add URANIUM_GOOGLE_CLIENT_ID to the project-root .env file. Use a Google OAuth Client ID of type Desktop app. A client_secret is not required for this PKCE flow.' };
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('hex');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const redirectUri = `http://127.0.0.1:${port}/oauth2/callback`;
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  Object.entries({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'online', prompt: 'select_account' }).forEach(([k,v]) => authUrl.searchParams.set(k,v));
  const callback = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { server.close(); reject(new Error('Google sign-in timed out. Please try again.')); }, 180000);
    server.on('request', async (req, res) => {
      const u = new URL(req.url, redirectUri);
      if (u.pathname !== '/oauth2/callback') { res.writeHead(404).end(); return; }
      clearTimeout(timeout);
      if (u.searchParams.get('state') !== state || !u.searchParams.get('code')) {
        res.writeHead(400, { 'Content-Type': 'text/html' }).end('<h2>Google sign-in failed. You can close this tab.</h2>');
        server.close(); reject(new Error(u.searchParams.get('error') || 'Invalid OAuth response.')); return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><body style="font-family:Arial;background:#101729;color:white;padding:48px"><h2>Uranium Browser</h2><p>Google sign-in complete. You can return to Uranium.</p></body></html>');
      server.close(); resolve(u.searchParams.get('code'));
    });
  });
  await shell.openExternal(authUrl.href);
  try {
    const code = await callback;
    const tokenParams = { client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' };
    // Google may require the Desktop OAuth client's generated secret at token exchange.
    // Desktop secrets are not confidential credentials; PKCE remains the security control.
    if (process.env.URANIUM_GOOGLE_CLIENT_SECRET) tokenParams.client_secret = process.env.URANIUM_GOOGLE_CLIENT_SECRET;
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(tokenParams) });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok || !tokens.access_token) throw new Error(tokens.error_description || 'Google token exchange failed.');
    const userResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    const user = await userResponse.json();
    if (!userResponse.ok) throw new Error('Could not retrieve Google profile.');
    store.profile = { name: user.name || user.email || 'Google user', email: user.email || '', picture: user.picture || '', sub: user.sub || '' };
    if (tokens.refresh_token && safeStorage.isEncryptionAvailable()) store.googleToken = safeStorage.encryptString(tokens.refresh_token).toString('base64');
    saveStore(); sendState(); return { ok: true, profile: store.profile };
  } catch (error) { return { ok: false, error: error.message || 'Google sign-in failed.' }; }
});
ipcMain.handle('uranium:google-sign-out', () => { store.profile = null; store.googleToken = null; saveStore(); sendState(); return { ok: true }; });
ipcMain.handle('uranium:get-site-permissions', () => store.settings.sitePermissions || []);
ipcMain.handle('uranium:get-site-data', async () => {
  try {
    const cookies = await activeSession().cookies.get({});
    const bySite = new Map();
    for (const cookie of cookies) {
      const host = String(cookie.domain || '').replace(/^\./, '');
      if (!host) continue;
      const origin = `https://${host}`;
      if (!bySite.has(origin)) bySite.set(origin, { origin, cookies: 0, cookieNames: [], permissions: [] });
      const item = bySite.get(origin); item.cookies += 1;
      if (item.cookieNames.length < 8) item.cookieNames.push(cookie.name);
    }
    for (const permission of (store.settings.sitePermissions || [])) {
      if (!bySite.has(permission.origin)) bySite.set(permission.origin, { origin: permission.origin, cookies: 0, cookieNames: [], permissions: [] });
      bySite.get(permission.origin).permissions.push({ id: permission.id, permission: permission.permission, decision: permission.decision, updatedAt: permission.updatedAt });
    }
    return { ok: true, sites: [...bySite.values()].sort((a,b)=>a.origin.localeCompare(b.origin)) };
  } catch (error) { return { ok: false, error: error.message, sites: [] }; }
});
ipcMain.handle('uranium:clear-site-data', async (_e, originInput) => {
  try {
    const origin = new URL(String(originInput || '')).origin;
    if (!/^https?:\/\//i.test(origin)) return { ok: false, error: 'Invalid website origin.' };
    await activeSession().clearStorageData({ origin, storages: ['cookies','localstorage','indexdb','serviceworkers','cachestorage','websql'] });
    store.settings.sitePermissions = (store.settings.sitePermissions || []).filter(item => item.origin !== origin);
    saveStore(); sendState(); return { ok: true };
  } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:get-search-suggestions', async (_e, queryInput) => {
  const query = String(queryInput || '').trim().slice(0, 160);
  if (!query || store.settings.searchSuggestions === false) return { ok: true, suggestions: [] };
  try {
    const endpoint = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query)}`;
    const response = await fetch(endpoint, { headers: { 'User-Agent': 'Uranium Browser' }, signal: AbortSignal.timeout(3500) });
    if (!response.ok) return { ok: true, suggestions: [] };
    const payload = await response.json();
    return { ok: true, suggestions: Array.isArray(payload?.[1]) ? payload[1].slice(0, 8).map(x => String(x).slice(0, 180)) : [] };
  } catch { return { ok: true, suggestions: [] }; }
});

ipcMain.handle('uranium:set-site-permission', (_e, originInput, permissionInput, decisionInput) => {
  let origin; try { origin = new URL(String(originInput || '')).origin; } catch { return { ok: false, error: 'Invalid website origin.' }; }
  const permission = String(permissionInput || ''), decision = String(decisionInput || '');
  if (!/^https?:\/\//i.test(origin) || !['geolocation', 'media', 'notifications'].includes(permission) || !['allow', 'block', 'ask'].includes(decision)) return { ok: false, error: 'Invalid site permission setting.' };
  const records = store.settings.sitePermissions || [];
  store.settings.sitePermissions = records.filter(item => !(item.origin === origin && item.permission === permission));
  if (decision !== 'ask') store.settings.sitePermissions.push({ id: `${Date.now()}-${randomBytes(4).toString('hex')}`, origin, permission, decision, updatedAt: new Date().toISOString() });
  saveStore(); sendState(); return { ok: true };
});
// Passwords are encrypted with the operating-system-backed Electron safeStorage API.
function readPasswordVault() {
  if (!store.passwordVault) return [];
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure password storage is unavailable on this device.');
  try { return JSON.parse(safeStorage.decryptString(Buffer.from(store.passwordVault, 'base64'))); }
  catch { throw new Error('Password vault could not be decrypted. Your Windows account or encryption key may have changed.'); }
}
ipcMain.handle('uranium:password-list', () => {
  try { return { ok: true, entries: readPasswordVault().map(({ password, ...item }) => ({ ...item, hasPassword: !!password })) }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:password-copy', (_e, id) => {
  try { const item = readPasswordVault().find(x => x.id === String(id)); if (!item) return { ok: false, error: 'Password entry not found.' }; clipboard.writeText(item.password); return { ok: true }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:password-reveal', (_e, id) => {
  try { const item = readPasswordVault().find(x => x.id === String(id)); return item ? { ok: true, password: item.password } : { ok: false, error: 'Password entry not found.' }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:password-save', (_e, input = {}) => {
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'Secure password storage is unavailable on this device.' };
  const title = String(input.title || '').trim().slice(0, 100), username = String(input.username || '').trim().slice(0, 200), password = String(input.password || '').slice(0, 1000), url = safeWebURL(input.url || '');
  if (!title || !username || !password) return { ok: false, error: 'Website, username and password are required.' };
  let entries; try { entries = readPasswordVault(); } catch (error) { return { ok: false, error: error.message }; }
  const id = input.id ? String(input.id) : `${Date.now()}-${randomBytes(5).toString('hex')}`;
  const existing = entries.findIndex(x => x.id === id);
  const record = { id, title, username, password, url: url || '', updatedAt: new Date().toISOString() };
  if (existing >= 0) entries[existing] = record; else entries.unshift(record);
  try { store.passwordVault = safeStorage.encryptString(JSON.stringify(entries)).toString('base64'); saveStore(); return { ok: true, id }; }
  catch (error) { return { ok: false, error: `Could not encrypt password vault: ${error.message}` }; }
});
ipcMain.handle('uranium:password-delete', (_e, id) => {
  try { const entries = readPasswordVault().filter(x => x.id !== String(id)); store.passwordVault = safeStorage.encryptString(JSON.stringify(entries)).toString('base64'); saveStore(); return { ok: true }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:revoke-site-permission', (_e, id) => { store.settings.sitePermissions = (store.settings.sitePermissions || []).filter(item => item.id !== String(id)); saveStore(); return { ok: true }; });
ipcMain.handle('uranium:get-profiles', () => { refreshProfileRegistry(); return { profiles: publicProfiles(), activeProfileId }; });
ipcMain.handle('uranium:create-profile', async (_e, input = {}) => {
  const name = String(input.name || '').trim().slice(0, 32); if (!name) return { ok: false, error: 'Enter a profile name.' };
  if (profiles.length >= 12) return { ok: false, error: 'You can create up to 12 browser profiles.' };
  const id = `p-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const profile = { id, name, avatar: String(input.avatar || '👤').slice(0, 8), color: String(input.color || '#16c7b5').slice(0, 20), createdAt: new Date().toISOString() };
  profiles.push(profile); fs.mkdirSync(profileDataDir(id), { recursive: true });
  const previousId = activeProfileId; const previousStore = store;
  activeProfileId = id; store = structuredClone(defaults); saveStore(); activeProfileId = previousId; store = previousStore; saveProfiles();
  const opened = openProfileInWindow(id); return opened.ok ? { ok: true, profile: { ...profile }, openedInNewWindow: true } : opened;
});
ipcMain.handle('uranium:switch-profile', async (_e, idInput) => {
  const id = safeProfileId(idInput);
  if (!id || !profiles.some(p => p.id === id)) return { ok: false, error: 'Profile not found.' };
  if (id === activeProfileId) { mainWindow?.focus(); return { ok: true, alreadyOpen: true }; }
  return openProfileInWindow(id);
});
ipcMain.handle('uranium:choose-profile-image', async () => { const result=await dialog.showOpenDialog(mainWindow,{title:'Choose profile picture',properties:['openFile'],filters:[{name:'Images',extensions:['png','jpg','jpeg','webp']}]}); if(result.canceled||!result.filePaths?.[0])return {ok:false,canceled:true}; const file=result.filePaths[0]; const stat=fs.statSync(file); if(stat.size>2*1024*1024)return {ok:false,error:'Choose an image smaller than 2 MB.'}; const ext=path.extname(file).toLowerCase(); const mime=ext==='.png'?'image/png':ext==='.webp'?'image/webp':'image/jpeg'; const data=fs.readFileSync(file).toString('base64'); return {ok:true,dataUrl:`data:${mime};base64,${data}`}; });
ipcMain.handle('uranium:update-profile', (_e, input = {}) => {
  const profile = profiles.find(p => p.id === activeProfileId); if (!profile) return { ok: false, error: 'Active profile not found.' };
  if (typeof input.name === 'string' && input.name.trim()) profile.name = input.name.trim().slice(0, 32);
  if (typeof input.avatar === 'string') profile.avatar = input.avatar.slice(0, 8);
  if (typeof input.avatarImage === 'string' && input.avatarImage.length <= 3_000_000 && /^data:image\/(png|jpeg|webp);base64,/i.test(input.avatarImage)) profile.avatarImage = input.avatarImage;
  if (input.clearAvatarImage === true) profile.avatarImage = ''; 
  if (typeof input.color === 'string') profile.color = input.color.slice(0, 20);
  saveProfiles(); sendState(); return { ok: true, profile };
});
ipcMain.handle('uranium:delete-profile', async (_e, idInput) => {
  const id = safeProfileId(idInput); if (!id || id === 'personal' || id === activeProfileId) return { ok: false, error: 'Switch to another profile before deleting this one. The original Personal profile is protected.' };
  if (profiles.length <= 1 || !profiles.some(p => p.id === id)) return { ok: false, error: 'Profile cannot be deleted.' };
  const runtimeDir = path.join(BASE_USER_DATA, 'profile-runtime', id);
  const pidFile = path.join(runtimeDir, 'uranium-profile.pid');
  try {
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); return { ok: false, error: 'Close this profile window before deleting the profile.' }; }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') return { ok: false, error: `Could not verify profile state: ${error.message}` }; }
  profiles = profiles.filter(p => p.id !== id);
  try { fs.rmSync(profileDataDir(id), { recursive: true, force: true }); fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch (error) { console.warn('[Uranium] Profile cleanup will be retried later:', error.message); }
  saveProfiles(); sendState(); return { ok: true };
});
ipcMain.handle('uranium:choose-extension-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Select an unpacked Chromium extension folder', properties: ['openDirectory'] });
  return result.canceled || !result.filePaths?.[0] ? { ok: false, canceled: true } : { ok: true, folder: result.filePaths[0] };
});
ipcMain.handle('uranium:get-extensions', () => ({ ok: true, extensions: (store.settings.extensions || []).map(x => ({ ...x, loaded: !!loadedExtensions.get(activeProfileId)?.has(x.id) })) }));
ipcMain.handle('uranium:install-extension', async (_e, folderInput) => {
  try {
    const folder = path.resolve(String(folderInput || ''));
    const manifestPath = path.join(folder, 'manifest.json');
    if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) return { ok: false, error: 'Selected folder does not contain manifest.json.' };
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest.name || !manifest.version || !manifest.manifest_version) return { ok: false, error: 'The extension manifest is incomplete.' };
    const ses = activeSession();
    const loaded = await ses.loadExtension(folder, { allowFileAccess: false });
    const list = store.settings.extensions || [];
    if (!list.some(x => x.id === loaded.id)) list.push({ id: loaded.id, name: String(loaded.name || manifest.name).slice(0, 100), version: String(loaded.version || manifest.version).slice(0, 30), path: folder, enabled: true });
    store.settings.extensions = list; saveStore();
    if (!loadedExtensions.has(activeProfileId)) loadedExtensions.set(activeProfileId, new Set());
    loadedExtensions.get(activeProfileId).add(loaded.id); sendState();
    return { ok: true, extension: { id: loaded.id, name: loaded.name, version: loaded.version } };
  } catch (error) { return { ok: false, error: error.message || 'Could not load extension.' }; }
});
ipcMain.handle('uranium:remove-extension', async (_e, id) => {
  const entry = (store.settings.extensions || []).find(x => x.id === String(id)); if (!entry) return { ok: false, error: 'Extension not found.' };
  try { activeSession().removeExtension(entry.id); } catch {}
  store.settings.extensions = store.settings.extensions.filter(x => x.id !== entry.id); loadedExtensions.get(activeProfileId)?.delete(entry.id); saveStore(); return { ok: true };
});
ipcMain.handle('uranium:toggle-extension', async (_e, id, enabled) => {
  const entry = (store.settings.extensions || []).find(x => x.id === String(id)); if (!entry) return { ok: false, error: 'Extension not found.' };
  try { if (enabled) { const loaded = await activeSession().loadExtension(entry.path, { allowFileAccess: false }); entry.id = loaded.id; loadedExtensions.get(activeProfileId)?.add(loaded.id); } else { activeSession().removeExtension(entry.id); loadedExtensions.get(activeProfileId)?.delete(entry.id); } entry.enabled = !!enabled; saveStore(); return { ok: true }; } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:export-browser-data', async () => {
  const result = await dialog.showSaveDialog(mainWindow, { title: 'Export Uranium browser data', defaultPath: 'uranium-browser-export.json', filters: [{ name: 'JSON backup', extensions: ['json'] }] });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try { const payload = { format: 'uranium-browser-backup', version: 1, exportedAt: new Date().toISOString(), bookmarks: store.bookmarks, history: store.history, settings: { searchEngine: store.settings.searchEngine, homepage: store.settings.homepage, restoreLastSession: store.settings.restoreLastSession, mouseNavigation: store.settings.mouseNavigation, adBlockEnabled: store.settings.adBlockEnabled } }; fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf8'); return { ok: true, path: result.filePath }; } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('uranium:import-browser-data', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Import Uranium browser backup', properties: ['openFile'], filters: [{ name: 'JSON backup', extensions: ['json'] }] });
  if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true };
  try {
    const payload = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
    if (payload.format !== 'uranium-browser-backup' || !Array.isArray(payload.bookmarks)) return { ok: false, error: 'This is not a supported Uranium backup.' };
    const beforeBookmarks = store.bookmarks.length, beforeHistory = store.history.length;
    const byUrl = new Map(store.bookmarks.map(item => [item.url, item]));
    for (const item of payload.bookmarks.slice(0, 5000)) {
      if (typeof item.url !== 'string' || !/^https?:\/\//i.test(item.url)) continue;
      if (!byUrl.has(item.url)) byUrl.set(item.url, { id: `${Date.now()}-${randomBytes(3).toString('hex')}`, url: item.url, title: String(item.title || item.url).slice(0, 180), folder: String(item.folder || 'Imported').slice(0, 40), createdAt: item.createdAt || new Date().toISOString() });
    }
    store.bookmarks = [...byUrl.values()];
    const historyByUrl = new Map(store.history.map(item => [item.url, item]));
    for (const item of (Array.isArray(payload.history) ? payload.history : []).slice(0, 1000)) {
      if (typeof item.url !== 'string' || !/^https?:\/\//i.test(item.url) || historyByUrl.has(item.url)) continue;
      historyByUrl.set(item.url, { id: `${Date.now()}-${randomBytes(3).toString('hex')}`, url: item.url, title: String(item.title || item.url).slice(0, 180), visitedAt: item.visitedAt || new Date().toISOString(), visits: Math.max(1, Number(item.visits) || 1) });
    }
    store.history = [...historyByUrl.values()].sort((a,b) => new Date(b.visitedAt) - new Date(a.visitedAt)).slice(0, 1000);
    const importedSettings = payload.settings || {};
    if (['google','bing','duckduckgo','brave'].includes(importedSettings.searchEngine)) store.settings.searchEngine = importedSettings.searchEngine;
    if (typeof importedSettings.homepage === 'string') store.settings.homepage = importedSettings.homepage === 'newtab' ? 'newtab' : (safeWebURL(importedSettings.homepage) || store.settings.homepage);
    for (const key of ['restoreLastSession','mouseNavigation','adBlockEnabled','searchSuggestions']) if (typeof importedSettings[key] === 'boolean') store.settings[key] = importedSettings[key];
    saveStore(); sendState();
    return { ok: true, importedBookmarks: store.bookmarks.length - beforeBookmarks, importedHistory: store.history.length - beforeHistory, settingsImported: Object.keys(importedSettings).length > 0 };
  } catch (error) { return { ok: false, error: error.message || 'Could not import backup.' }; }
});
ipcMain.handle('uranium:get-state',()=>{ refreshProfileRegistry(); return publicState(); });

const hasProfileInstanceLock = app.requestSingleInstanceLock();
let focusOnReady = false;
if (!hasProfileInstanceLock) app.quit();
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
  } else focusOnReady = true;
});
app.whenReady().then(()=>{
  if (!hasProfileInstanceLock) return;
  // Keep Chromium disk/GPU caches inside Uranium's own writable user-data directory.
  try { const cacheDir = path.join(app.getPath('userData'), 'UraniumCache'); fs.mkdirSync(cacheDir, { recursive: true }); app.setPath('cache', cacheDir); app.commandLine.appendSwitch('disk-cache-dir', cacheDir); } catch (error) { console.warn('[Uranium] Could not configure dedicated cache directory:', error.message); }
  app.setAppUserModelId('com.uranium.browser');loadProfiles();loadStore();
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'uranium-profile.pid'), String(process.pid), 'utf8'); } catch (error) { console.warn('[Uranium] Could not write profile process marker:', error.message); }
  attachProfileSessionHandlers();
  let profileRegistrySnapshot = JSON.stringify(profiles);
  const profileRegistryTimer = setInterval(() => {
    const before = profileRegistrySnapshot;
    refreshProfileRegistry();
    profileRegistrySnapshot = JSON.stringify(profiles);
    if (profileRegistrySnapshot !== before) sendState();
  }, 2500);
  app.on('before-quit', () => clearInterval(profileRegistryTimer));
  createWindow(); if (focusOnReady) { mainWindow.show(); mainWindow.focus(); } app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)createWindow();});
});
function attachProfileSessionHandlers() {
  if (configuredProfileSessions.has(activeProfileId)) return;
  configuredProfileSessions.add(activeProfileId);
  const ses = activeSession();
  if (!loadedExtensions.has(activeProfileId)) loadedExtensions.set(activeProfileId, new Set());
  for (const ext of (store.settings.extensions || []).filter(x => x.enabled !== false)) { ses.loadExtension(ext.path, { allowFileAccess: false }).then(loaded => loadedExtensions.get(activeProfileId)?.add(loaded.id)).catch(error => console.warn('[Uranium] Extension could not be restored:', ext.name, error.message)); }
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    if (store.settings.adBlockEnabled === false || !isAdOrTrackerRequest(details.url)) { callback({}); return; }
    const count = (adBlockCounters.get(activeProfileId) || 0) + 1; adBlockCounters.set(activeProfileId, count);
    if (count === 1 || count % 20 === 0) sendState();
    callback({ cancel: true });
  });
  const permissionLabels = { geolocation: 'your location', media: 'your camera or microphone', notifications: 'desktop notifications' };
  ses.setPermissionRequestHandler(async (webContents, permission, callback, details = {}) => {
    const label = permissionLabels[permission]; if (!label) { callback(false); return; }
    let origin = ''; try { origin = new URL(details.requestingUrl || webContents.getURL()).origin; } catch { callback(false); return; }
    if (!/^https?:\/\//i.test(origin)) { callback(false); return; }
    const records = store.settings.sitePermissions || [], existing = records.find(item => item.origin === origin && item.permission === permission);
    if (existing) { callback(existing.decision === 'allow'); return; }
    let answer = { response: 1 };
    const wasAlwaysOnTop = mainWindow?.isAlwaysOnTop?.() || false;
    try {
      // Focus the owning browser window before showing the native modal above its WebContentsView.
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
      }
      answer = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
        type: 'question', buttons: ['Allow', 'Block'], defaultId: 1, cancelId: 1, noLink: true,
        title: 'Website permission request',
        message: `${new URL(origin).hostname} wants to access ${label}.`,
        detail: 'You can change this decision later in Settings → Site permissions.'
      });
    } catch (error) {
      console.warn('[Uranium] Could not display website permission prompt:', error.message);
    } finally {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setAlwaysOnTop(wasAlwaysOnTop);
        mainWindow.focus();
      }
    }
    const decision = answer.response === 0 ? 'allow' : 'block';
    store.settings.sitePermissions = [...records.filter(item => !(item.origin === origin && item.permission === permission)), { id: `${Date.now()}-${Math.random().toString(36).slice(2,7)}`, origin, permission, decision, updatedAt: new Date().toISOString() }];
    saveStore(); callback(decision === 'allow');
  });
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => permissionLabels[permission] ? (store.settings.sitePermissions || []).some(item => item.origin === requestingOrigin && item.permission === permission && item.decision === 'allow') : false);
  ses.on('will-download', (_event, item) => {
    const record = { id: `${Date.now()}-${Math.random().toString(36).slice(2,6)}`, filename: item.getFilename(), path: item.getSavePath(), receivedBytes: 0, totalBytes: item.getTotalBytes(), state: 'progressing', startedAt: new Date().toISOString() };
    store.downloads.unshift(record); saveStore(); sendState();
    item.on('updated', (_e, state) => { record.receivedBytes = item.getReceivedBytes(); record.totalBytes = item.getTotalBytes(); record.path = item.getSavePath(); if (state === 'interrupted') record.state = 'interrupted'; saveStore(); sendState(); });
    item.once('done', (_e, state) => { record.state = state; record.path = item.getSavePath(); record.completedAt = new Date().toISOString(); record.receivedBytes = item.getReceivedBytes(); record.totalBytes = item.getTotalBytes(); saveStore(); sendState(); });
  });
}
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
app.on('before-quit',()=>{try{fs.rmSync(path.join(app.getPath('userData'),'uranium-profile.pid'),{force:true});}catch{}for(const record of privateWindows.values()){try{record.win.close();}catch{}}store.lastSession=[...tabs.values()].map(t=>t.view.webContents.getURL()).filter(u=>(u===pathToFileURL(NEW_TAB_FILE).href||u===pathToFileURL(CLASSIC_DASHBOARD_FILE).href)||/^https?:/i.test(u)).slice(0,20);saveStore();for(const tab of tabs.values())tab.view.webContents.close();tabs.clear();});
