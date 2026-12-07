'use strict';
const {
  app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, globalShortcut, session, desktopCapturer, net, safeStorage, Notification,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');

const { ConfigStore } = require('./lib/config');
const C = require('./lib/content');
const steam = require('./lib/steam');
const xbox = require('./lib/xbox');
const apps = require('./lib/apps');
const music = require('./lib/music');
const playtime = require('./lib/playtime');
const uninstall = require('./lib/uninstall');
const { isSafeUrl } = require('./lib/safe');
const { Secrets } = require('./lib/secrets');
const { AssistantHub } = require('./lib/hub');
const proto = require('./lib/proto');
const assistantLib = require('./lib/assistant');
const llmLib = require('./lib/llm');

// ───────────────────────── Identité et dossiers ─────────────────────────
app.setName('GM');
if (process.env.GM_USER_DATA) app.setPath('userData', process.env.GM_USER_DATA);
else app.setPath('userData', path.join(app.getPath('appData'), 'GM')); // %APPDATA%\GM : emplacement fixe (utile à la désinstallation)

const IS_WIN = process.platform === 'win32';
const INDEX = path.join(__dirname, 'src', 'index.html');
const ICON = path.join(__dirname, 'build', 'icon.png');

let win = null;
let tray = null;
let store = null;
let isQuitting = false;
let uninstalling = false;
let registeredHotkey = null;
let games = { steam: [], xbox: [] };
let hub = null;
let secrets = null;

// Une seule instance : relancer GM ramène la fenêtre au premier plan
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.on('second-instance', () => showWindow());

// ───────────────────────── Utilitaires ─────────────────────────
function psEncoded(script, timeout = 60000) {
  return new Promise((resolve, reject) => {
    if (!IS_WIN) return reject(new Error('PowerShell indisponible'));
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', xbox.encodePs(script)],
      { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function trusted(e) {
  try { return e.senderFrame && e.senderFrame.url.startsWith('file://') && e.senderFrame.url.includes('index.html'); } catch { return false; }
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) throw new Error('expéditeur non autorisé');
    try { return await fn(...args); } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
}

// ───────────────────────── Fenêtre ─────────────────────────
function createWindow() {
  const cfg = store.get();
  win = new BrowserWindow({
    width: 1280, height: 780, minWidth: 900, minHeight: 600,
    show: false, frame: false, backgroundColor: '#080b1c', title: 'GM', icon: ICON,
    fullscreen: !!cfg.desk.fullscreen,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.on('close', (e) => { if (!isQuitting) { e.preventDefault(); win.hide(); } }); // la croix réduit dans la zone de notification
  win.on('enter-full-screen', () => send('win:state', { fullscreen: true }));
  win.on('leave-full-screen', () => send('win:state', { fullscreen: false }));
  win.loadFile(INDEX);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && win.isFocused()) win.hide(); else showWindow();
}

function createTray() {
  let img = nativeImage.createFromPath(ICON);
  if (!img.isEmpty()) img = img.resize({ width: 20, height: 20 });
  tray = new Tray(img);
  tray.setToolTip('GM');
  tray.on('click', () => showWindow());
  rebuildTrayMenu();
}
function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir GM', click: () => showWindow() },
    { label: 'Modifier le bureau', click: () => { showWindow(); send('cmd', { type: 'edit' }); } },
    { label: 'Paramètres', click: () => { showWindow(); send('cmd', { type: 'settings' }); } },
    { type: 'separator' },
    { label: 'Revenir au bureau Windows', click: () => returnToWindows() },
    { label: 'Quitter GM', click: () => app.quit() },
    { type: 'separator' },
    { label: 'Désinstaller GM…', click: () => requestUninstall() },
  ]));
}

// ───────────────────────── Réglages appliqués au système ─────────────────────────
function applyLoginItem() {
  if (!app.isPackaged || !IS_WIN) return; // jamais en mode développement : on n'enregistre pas electron.exe
  try {
    app.setLoginItemSettings({ openAtLogin: !!store.get().desk.startWithWindows, name: 'GM', path: process.execPath, args: [] });
  } catch { /* ignore */ }
}

function applyHotkey() {
  const want = store.get().desk.hotkey;
  if (registeredHotkey === want) return;
  try { if (registeredHotkey) globalShortcut.unregister(registeredHotkey); } catch { /* ignore */ }
  registeredHotkey = null;
  try { if (globalShortcut.register(want, toggleWindow)) registeredHotkey = want; } catch { /* raccourci déjà pris : on ignore */ }
}

function applyDesk(prev) {
  const d = store.get().desk;
  if (win && !win.isDestroyed() && prev && prev.fullscreen !== d.fullscreen) win.setFullScreen(!!d.fullscreen);
  if (!prev || prev.startWithWindows !== d.startWithWindows) applyLoginItem();
  if (!prev || prev.hotkey !== d.hotkey) applyHotkey();
}

/** « Revenir à mon bureau de base » : plus de lancement automatique, GM se range dans la zone de notification. */
function returnToWindows() {
  const prev = { ...store.get().desk };
  store.patch({ desk: { startWithWindows: false } });
  applyDesk(prev);
  if (win && !win.isDestroyed()) { win.setFullScreen(false); win.hide(); }
  send('config:changed', {});
  if (tray) tray.displayBalloon && IS_WIN && tray.displayBalloon({ title: 'GM', content: 'Bureau Windows rétabli. GM ne démarrera plus avec Windows. Clique sur l\u2019icône pour le rouvrir.' });
}

// ───────────────────────── Bibliothèque ─────────────────────────
async function readSteamRegistry() {
  if (!IS_WIN) return null;
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true, timeout: 8000 }, (err, out) => {
      if (err) return resolve(null);
      const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(String(out));
      resolve(m ? m[1].trim() : null);
    });
  });
}

async function scanSteam() {
  const sp = steam.findSteamPath(process.env, await readSteamRegistry());
  games.steam = sp ? steam.listGames(sp) : [];
  return { ok: true, games: games.steam, found: !!sp };
}

async function scanXbox() {
  if (!IS_WIN) { games.xbox = []; return { ok: true, games: [], found: false }; }
  try {
    games.xbox = xbox.parseXboxOutput(await psEncoded(xbox.XBOX_PS_SCRIPT, 90000));
    return { ok: true, games: games.xbox, found: true };
  } catch (err) {
    games.xbox = [];
    return { ok: false, games: [], error: String(err.message || err) };
  }
}

function defaultFolders() {
  const out = [];
  for (const [key, id, name] of [['downloads', 'dir:downloads', 'Téléchargements'], ['documents', 'dir:documents', 'Documents'],
    ['pictures', 'dir:pictures', 'Images'], ['videos', 'dir:videos', 'Vidéos'], ['music', 'dir:music', 'Musique']]) {
    try { out.push({ id, name, type: 'folder', cat: 'apps', kind: 'folder', target: app.getPath(key), source: 'default', color: '#c9a227' }); } catch { /* dossier absent */ }
  }
  return out;
}

function libraryDefaults() {
  const detected = apps.detectKnownApps(process.env);
  const builtin = IS_WIN ? apps.BUILTIN_ITEMS : apps.BUILTIN_ITEMS.filter((i) => i.kind === 'url' && i.id.startsWith('web:'));
  const items = [...detected, ...builtin].map((i) => ({ type: 'app', source: 'default', ...i }));
  return [...items, ...defaultFolders()];
}

function resolveExe(target) {
  if (!IS_WIN || /[\\/]/.test(target)) return target;
  const root = process.env.SystemRoot || 'C:\\Windows';
  for (const p of [path.join(root, 'System32', target), path.join(root, target)]) if (fs.existsSync(p)) return p;
  return target;
}

const iconCache = new Map();
async function getIcon(target) {
  if (!target || typeof target !== 'string') return null;
  const p = resolveExe(target);
  if (iconCache.has(p)) return iconCache.get(p);
  let url = null;
  try {
    const img = await app.getFileIcon(p, { size: 'large' });
    if (img && !img.isEmpty()) url = img.toDataURL();
  } catch { /* pas d'icône */ }
  iconCache.set(p, url);
  return url;
}

// ───────────────────────── Lancement ─────────────────────────
function launch(raw) {
  const item = C.sanitizeItem({ type: 'app', ...raw }, 'launch');
  if (!item) return { ok: false, error: 'Élément invalide.' };
  try {
    if (item.kind === 'url') {
      if (!isSafeUrl(item.target)) return { ok: false, error: 'Lien refusé.' };
      shell.openExternal(item.target);
    } else if (item.kind === 'folder') {
      if (!fs.existsSync(item.target)) return { ok: false, error: `Dossier introuvable : ${item.target}` };
      shell.openPath(item.target);
    } else if (item.kind === 'xbox') {
      if (!/^[\w.-]+_[a-z0-9]+![\w.-]+$/i.test(item.target)) return { ok: false, error: 'Identifiant Xbox invalide.' };
      spawn('explorer.exe', [`shell:AppsFolder\\${item.target}`], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    } else { // exe
      const target = resolveExe(item.target);
      if (IS_WIN && /[\\/]/.test(target) && !fs.existsSync(target)) return { ok: false, error: `Fichier introuvable : ${target}` };
      if ((item.args && item.args.length) || item.cwd) {
        spawn(target, item.args || [], { cwd: item.cwd || undefined, detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      } else {
        shell.openPath(target).then((err) => { if (err) send('toast', { text: `Impossible de lancer ${item.name} : ${err}` }); });
      }
    }
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
  playtime.markLaunched(store.get().playtime, raw.id);
  store.touch();
  return { ok: true };
}

// ───────────────────────── Temps de jeu ─────────────────────────
let lastCpu = null;
function systemStats() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  for (const c of cpus) { for (const t of Object.values(c.times)) total += t; idle += c.times.idle; }
  let cpu = 0;
  if (lastCpu && total > lastCpu.total) cpu = Math.round((1 - (idle - lastCpu.idle) / (total - lastCpu.total)) * 100);
  lastCpu = { idle, total };
  const tot = os.totalmem(), free = os.freemem();
  return { ramUsed: tot - free, ramTotal: tot, cpu: Math.max(0, Math.min(100, cpu)) };
}

let pollBusy = false;
async function pollRunning() {
  if (pollBusy || !IS_WIN) return;
  const all = [...games.steam, ...games.xbox, ...store.get().library.items.filter((i) => i.type === 'game')];
  if (!all.length) return;
  pollBusy = true;
  try {
    const out = await psEncoded("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path } | ForEach-Object { $_.Path } | Sort-Object -Unique", 30000);
    const running = playtime.detectRunning(out.split(/\r?\n/).filter(Boolean), all);
    if (running.size) { playtime.tick(store.get().playtime, running, 45); store.touch(); }
  } catch { /* on réessaiera */ } finally { pollBusy = false; }
}

// ───────────────────────── Mises à jour ─────────────────────────
async function fetchText(url, maxBytes = 1024 * 1024, timeout = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const sep = url.includes('?') ? '&' : '?';
    const res = await net.fetch(`${url}${sep}t=${Date.now()}`, { signal: ctl.signal, headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new Error(`Serveur : HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error('Fichier de mise à jour trop gros.');
    const text = await res.text();
    if (text.length > maxBytes) throw new Error('Fichier de mise à jour trop gros.');
    return text;
  } finally { clearTimeout(t); }
}

function applyContentText(text, { force = false } = {}) {
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return { ok: false, error: 'Fichier de mise à jour illisible (JSON invalide).' }; }
  const v = C.validateManifest(raw, app.getVersion());
  if (!v.ok) return { ok: false, error: v.error };
  const r = C.applyManifest(store.get(), v.manifest, { force });
  if (r.changed) store.set(r.config);
  store.get().updates.lastCheck = Date.now();
  store.touch();
  return { ok: true, changed: r.changed, version: store.get().updates.contentVersion, notes: v.manifest.notes, summary: r.summary, warnings: v.warnings };
}

async function checkContent() {
  const url = store.get().updates.contentUrl;
  if (!url) return { ok: false, error: 'Aucune adresse de mise à jour n\u2019est configurée (Paramètres > Mises à jour).' };
  try { return applyContentText(await fetchText(url)); } catch (err) {
    return { ok: false, error: err.name === 'AbortError' ? 'Le serveur de mise à jour ne répond pas.' : `Vérification impossible : ${err.message || err}` };
  }
}

let autoUpdater = null;
function getUpdater() {
  if (autoUpdater) return autoUpdater;
  if (!app.isPackaged) return null;
  try {
    ({ autoUpdater } = require('electron-updater'));
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.on('download-progress', (p) => send('upd:progress', { percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (i) => send('upd:downloaded', { version: i.version }));
    autoUpdater.on('error', (e) => send('upd:error', { error: String((e && e.message) || e) }));
    return autoUpdater;
  } catch { autoUpdater = null; return null; }
}

async function checkApp() {
  const url = store.get().updates.appUrl;
  const u = getUpdater();
  if (!u) return { ok: false, error: 'Les mises à jour de l\u2019appli ne fonctionnent que dans la version installée.' };
  if (!url) return { ok: false, error: 'Aucune adresse n\u2019est configurée pour les mises à jour de l\u2019appli.' };
  try {
    u.setFeedURL({ provider: 'generic', url: url.replace(/\/+$/, '') });
    const r = await u.checkForUpdates();
    const info = r && r.updateInfo;
    const available = !!(info && C.compareVersions(info.version, app.getVersion()) > 0);
    return { ok: true, available, version: info ? info.version : app.getVersion(), current: app.getVersion() };
  } catch (err) { return { ok: false, error: `Vérification impossible : ${err.message || err}` }; }
}

// ───────────────────────── Désinstallation ─────────────────────────
async function requestUninstall() {
  if (uninstalling) return { ok: false, error: 'Désinstallation déjà en cours.' };
  const env = process.env;
  const base = { isPackaged: app.isPackaged, platform: process.platform, execPath: process.execPath, env, fsApi: fs, userDataDir: app.getPath('userData'), desktopDir: safePath('desktop') };

  const feasibility = uninstall.planUninstall({ ...base, removeData: false });
  if (!feasibility.ok) {
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'info', title: 'Désinstaller GM', message: 'Désinstallation impossible', detail: feasibility.message, buttons: ['OK'] });
    return { ok: false, error: feasibility.message };
  }

  showWindow();
  const answer = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
    type: 'warning', title: 'Désinstaller GM', message: 'Désinstaller GM de ce PC ?',
    detail: 'GM sera supprimé, ainsi que ses raccourcis et son démarrage automatique. Tes jeux, applis, musiques et fichiers ne sont pas touchés.',
    buttons: ['Désinstaller', 'Annuler'], defaultId: 1, cancelId: 1, noLink: true,
    checkboxLabel: 'Supprimer aussi mes réglages et ma disposition', checkboxChecked: false,
  });
  if (answer.response !== 0) return { ok: false, cancelled: true };

  const plan = uninstall.planUninstall({ ...base, removeData: !!answer.checkboxChecked });
  if (!plan.ok) {
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'error', title: 'Désinstaller GM', message: 'Désinstallation annulée', detail: plan.message, buttons: ['OK'] });
    return { ok: false, error: plan.message };
  }

  uninstalling = true;
  try {
    // Lancer d'abord le script : s'il échoue, GM reste ouvert et rien n'est cassé.
    uninstall.launchUninstall(plan, { writeFile: (f, c) => fs.writeFileSync(f, c, 'utf8'), spawn, tmpDir: os.tmpdir(), pid: process.pid });
  } catch (err) {
    uninstalling = false;
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'error', title: 'Désinstaller GM', message: 'Impossible de lancer la désinstallation', detail: String(err.message || err), buttons: ['OK'] });
    return { ok: false, error: String(err.message || err) };
  }

  // Préparer la fermeture propre : aucune écriture ne doit recréer des fichiers après la suppression
  try { if (hub) await Promise.race([hub.stopRemote(), new Promise((r) => setTimeout(r, 2500))]); } catch { /* ignore */ }
  if (plan.removeData) { store.freeze(); if (secrets) secrets.freeze(); } else store.flush();
  try { app.setLoginItemSettings({ openAtLogin: false, name: 'GM', path: process.execPath }); } catch { /* ignore */ }
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  if (tray) { try { tray.destroy(); } catch { /* ignore */ } tray = null; }
  isQuitting = true;
  setTimeout(() => app.quit(), 300);
  setTimeout(() => app.exit(0), 4000); // filet de sécurité si quit() est bloqué
  return { ok: true };
}

function safePath(name) { try { return app.getPath(name); } catch { return ''; } }


// ───────────────────────── Assistant (téléphone + IA) ─────────────────────────
function rjs(code, ms = 6000) {
  if (!win || win.isDestroyed()) return Promise.reject(new Error('fenêtre indisponible'));
  return Promise.race([win.webContents.executeJavaScript(code, true), new Promise((_, rej) => setTimeout(() => rej(new Error('délai')), ms))]);
}
function createHub() {
  secrets = new Secrets(path.join(app.getPath('userData'), 'secrets.json'), safeStorage);
  hub = new AssistantHub({
    getCfg: () => store.get(),
    patchCfg: (p) => store.patch(p),
    secrets,
    hostname: os.hostname(),
    ui: {
      launchByName: (n) => rjs(`window.GMAssist.launchByName(${JSON.stringify(String(n))})`).catch(() => ({ ok: false, text: 'GM n’a pas pu lancer cette appli.' })),
      setWaves: (on) => { rjs(`window.GMAssist.setWaves(${on ? 'true' : 'false'})`).catch(() => {}); },
      setLayout: (n) => rjs(`window.GMAssist.setLayout(${Number(n) | 0})`).catch(() => false),
      status: () => rjs('window.GMAssist.status()', 1500),
      appNames: () => rjs('window.GMAssist.appNames()', 1500),
      notify: (e) => {
        send('assist:event', e);
        if (e.danger) { try { if (Notification.isSupported()) new Notification({ title: 'GM', body: `${e.text}\nOuvre GM pour annuler, ou dis « annule l\u2019extinction » depuis ton téléphone.` }).show(); } catch { /* ignore */ } }
      },
    },
    sys: { execFile, psEncoded, platform: process.platform },
  });
}
async function remoteLink() {
  const info = hub.pairingInfo();
  const frag = hub.pairingFragment();
  const base = store.get().remote.phoneUrl;
  if (!frag || !base) return { ok: false, error: !base ? 'Renseigne d’abord l’adresse de l’application téléphone.' : 'Crée d’abord l’appairage.' };
  const link = base.replace(/\/+$/, '/') + frag;
  const QR = require('qrcode');
  const qr = await QR.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 360 });
  return { ok: true, link, qr, info };
}

// ───────────────────────── IPC ─────────────────────────
function registerIpc() {
  handle('cfg:get', () => store.get());
  handle('cfg:patch', (partial) => {
    const prevDesk = { ...store.get().desk };
    const next = store.patch(partial && typeof partial === 'object' ? partial : {});
    if (partial && partial.desk) applyDesk(prevDesk);
    return next;
  });
  handle('app:info', () => ({
    version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, electron: process.versions.electron,
    userData: app.getPath('userData'), home: os.homedir(),
  }));
  handle('lib:steam', scanSteam);
  handle('lib:xbox', scanXbox);
  handle('lib:defaults', () => libraryDefaults());
  handle('launch', (item) => launch(item));
  handle('icon', (target) => getIcon(target));
  handle('pick', async (kind) => {
    const props = kind === 'folder' ? ['openDirectory'] : ['openFile'];
    const filters = kind === 'image' ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
      : kind === 'json' ? [{ name: 'Pack GM (.json)', extensions: ['json'] }]
        : kind === 'exe' ? [{ name: 'Programmes et raccourcis', extensions: ['exe', 'lnk', 'bat', 'cmd', 'url'] }, { name: 'Tous les fichiers', extensions: ['*'] }] : undefined;
    const r = await dialog.showOpenDialog(win, { properties: props, filters });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('music:scan', (folders) => ({ ok: true, tracks: music.scanMusic(folders && folders.length ? folders : [safePath('music')].filter(Boolean)) }));
  handle('media', (key) => {
    const code = { playpause: 179, next: 176, prev: 177 }[key];
    if (!code || !IS_WIN) return { ok: false };
    psEncoded(`(New-Object -ComObject WScript.Shell).SendKeys([char]${code})`, 8000).catch(() => {});
    return { ok: true };
  });
  handle('assist:ask', async (text) => (hub ? hub.handleLocal(String(text || '')) : { ok: false, text: 'Assistant indisponible.', pending: [] }));
  handle('assist:run', async (act, confirmed) => (hub ? hub.runAction(act, { source: 'local', confirmed: confirmed === true }) : { ok: false, text: 'Assistant indisponible.' }));
  handle('assist:audio', (active) => { if (hub) hub.setAudioState(active); return true; });
  handle('assist:info', () => hub.pairingInfo());
  handle('assist:configure', async (o) => {
    const dbUrl = o && typeof o.dbUrl === 'string' ? o.dbUrl.trim() : '';
    const phoneUrl = o && typeof o.phoneUrl === 'string' ? o.phoneUrl.trim() : '';
    const anonKey = o && typeof o.anonKey === 'string' ? o.anonKey.trim() : '';
    if (dbUrl && !proto.validDbUrl(dbUrl)) return { ok: false, error: 'Adresse invalide : elle doit ressembler à https://xxxx.supabase.co' };
    if (dbUrl && proto.isSupabase(dbUrl) && !proto.validAnonKey(anonKey)) return { ok: false, error: 'Clé publique Supabase manquante ou invalide (Project Settings → API Keys : « anon » ou « publishable »).' };
    if (phoneUrl && !/^https:\/\/[^\s]+$/.test(phoneUrl)) return { ok: false, error: 'L’adresse de l’application téléphone doit commencer par https://' };
    store.patch({ remote: { dbUrl: dbUrl ? proto.cleanDbUrl(dbUrl) : '', anonKey: dbUrl && proto.isSupabase(dbUrl) ? anonKey : '', phoneUrl, name: String((o && o.name) || '').slice(0, 40) } });
    await hub.restartRemote();
    return { ok: true, info: hub.pairingInfo() };
  });
  handle('assist:pair', async (o) => {
    try {
      const dbUrl = (o && o.dbUrl) || store.get().remote.dbUrl;
      hub.createPairing(dbUrl, (o && o.name) || store.get().remote.name || os.hostname(), o && o.anonKey);
      if (o && typeof o.phoneUrl === 'string') store.patch({ remote: { phoneUrl: o.phoneUrl.trim() } });
      await hub.restartRemote();
      return await remoteLink();
    } catch (e) { return { ok: false, error: e.message }; }
  });
  handle('assist:link', () => remoteLink());
  handle('assist:remote', async (enabled) => { store.patch({ remote: { enabled: enabled === true } }); await hub.restartRemote(); return hub.pairingInfo(); });
  handle('assist:key', (o) => {
    const provider = o && llmLib.PROVIDERS[o.provider] ? o.provider : '';
    if (provider && typeof o.key === 'string' && o.key.trim()) secrets.set('llmKey', o.key.trim().slice(0, 300));
    if (!provider) secrets.set('llmKey', '');
    store.patch({ assistant: { provider, model: o && typeof o.model === 'string' ? o.model.trim() : '' } });
    return hub.pairingInfo();
  });
  handle('assist:test', async () => {
    const cfg = store.get();
    const key = secrets.get('llmKey');
    if (!cfg.assistant.provider || !key) return { ok: false, text: 'Aucune clé IA enregistrée.' };
    const r = await llmLib.ask({ provider: cfg.assistant.provider, apiKey: key, model: cfg.assistant.model, text: 'Dis bonjour en cinq mots.' });
    return r.ok ? { ok: true, text: r.reply } : { ok: false, text: r.error };
  });
  handle('stats', () => systemStats());
  handle('playtime', () => playtime.summary(store.get().playtime));
  handle('win', (action) => {
    if (!win || win.isDestroyed()) return { ok: false };
    if (action === 'hide') win.hide();
    else if (action === 'minimize') win.minimize();
    else if (action === 'quit') { isQuitting = true; app.quit(); }
    else if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    return { ok: true };
  });
  handle('desk:returnToWindows', () => { returnToWindows(); return { ok: true }; });
  handle('uninstall', () => requestUninstall());
  handle('upd:content', () => checkContent());
  handle('upd:app', () => checkApp());
  handle('upd:download', async () => { const u = getUpdater(); if (!u) return { ok: false, error: 'Indisponible en mode développement.' }; await u.downloadUpdate(); return { ok: true }; });
  handle('upd:install', () => { const u = getUpdater(); if (!u) return { ok: false }; isQuitting = true; store.flush(); u.quitAndInstall(true, true); return { ok: true }; });
  handle('upd:import', async (file) => {
    if (typeof file !== 'string') return { ok: false, error: 'Fichier invalide.' };
    const stat = fs.statSync(file);
    if (stat.size > 1024 * 1024) return { ok: false, error: 'Pack trop gros (1 Mo maximum).' };
    return applyContentText(fs.readFileSync(file, 'utf8'), { force: true });
  });
}

// ───────────────────────── Audio du PC (vagues) ─────────────────────────
function setupAudioCapture() {
  // Le rendu demande getDisplayMedia ; on répond avec la « boucle » audio du système (tout ce qu'on entend), sans fenêtre de choix.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      callback({ video: sources[0], audio: 'loopback' });
    } catch { callback({}); }
  }, { useSystemPicker: false });
  // Aucune autre autorisation (caméra, micro, localisation…) n'est accordée
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' || permission === 'display-capture'));
}

// ───────────────────────── Démarrage ─────────────────────────
app.whenReady().then(() => {
  store = new ConfigStore(path.join(app.getPath('userData'), 'config.json'));
  createHub();
  registerIpc();
  setupAudioCapture();
  createWindow();
  if (!process.env.GM_NO_TRAY) createTray();
  applyDesk(null);
  setTimeout(() => { hub.restartRemote().catch(() => {}); }, 4000);
  setInterval(pollRunning, 45000);
  setTimeout(pollRunning, 10000);
  if (store.get().updates.autoCheck) {
    setTimeout(async () => {
      if (store.get().updates.contentUrl) { const r = await checkContent(); if (r.ok && r.changed) send('config:changed', { notice: `Mise à jour du contenu (v${r.version}) installée.` }); }
      if (store.get().updates.appUrl) { const r = await checkApp(); if (r.ok && r.available) send('upd:available', { version: r.version }); }
    }, 8000);
  }
});

app.on('before-quit', () => { isQuitting = true; if (hub) hub.stopRemote().catch(() => {}); if (store && !uninstalling) store.flush(); });
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { /* ignore */ } });
app.on('window-all-closed', () => { /* GM reste dans la zone de notification */ });
