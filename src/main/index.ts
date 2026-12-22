import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, session, shell, type MenuItemConstructorOptions,
} from 'electron';
import { API_METHODS, ENGINE_IDS, ENGINE_NAMES, type Api, type Attachment, type EngineId, type Events } from '@shared/types';
import { AntigravityEngine } from './engines/antigravity';
import { ClaudeEngine } from './engines/claude';
import { CodexEngine } from './engines/codex';
import type { Engine } from './engines/types';
import * as files from './files';
import * as git from './git';
import { SessionManager, type Notice } from './sessions';
import { Store } from './store';
import { Terminals } from './terminal';

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv',
};
const mimeOf = (path: string) => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

if (process.env.THE_BOSS_DATA) app.setPath('userData', process.env.THE_BOSS_DATA);
app.setName('The Boss');

let window: BrowserWindow | undefined;

function emit<K extends keyof Events>(channel: K, event: Events[K]): void {
  if (window && !window.isDestroyed()) window.webContents.send(channel, event);
}

const store = new Store(app.getPath('userData'));
const override = (id: EngineId) => () => store.settings.paths[id] || undefined;
const engines: Record<EngineId, Engine> = {
  claude: new ClaudeEngine(override('claude')),
  codex: new CodexEngine(override('codex')),
  antigravity: new AntigravityEngine(override('antigravity')),
};
const trash = (path: string) => shell.trashItem(path);
const sessions = new SessionManager({ store, engines, emit: (event) => emit('session', event), notify, trash });
const terminals = new Terminals((event) => emit('term', event));

function notify({ session: meta, kind, text }: Notice): void {
  app.setBadgeCount(sessions.waitingCount);
  if (window?.isFocused() || !store.settings.notifications || !Notification.isSupported()) return;
  const title = kind === 'done' ? meta.title : kind === 'input' ? `${meta.title} needs you` : `${meta.title} ran into a problem`;
  const notification = new Notification({ title, body: text });
  notification.on('click', () => {
    window?.show();
    window?.focus();
    emit('focusSession', { id: meta.id });
  });
  notification.show();
}

const attachmentsDir = join(app.getPath('userData'), 'attachments');

const api: Api = {
  getSettings: async () => store.settings,
  async saveSettings(patch) {
    const settings = await store.saveSettings(patch);
    nativeTheme.themeSource = settings.theme;
    return settings;
  },
  engines: (refresh = false) => Promise.all(ENGINE_IDS.map((id) => engines[id].status(refresh))),
  async usage() {
    const all = await Promise.allSettled(ENGINE_IDS.map((id) => engines[id].usage()));
    return all.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  },

  listSessions: async () => sessions.list(),
  openSession: async (id) => sessions.detail(id),
  createSession: (input) => sessions.create(input),
  send: (id, text, attachments) => sessions.send(id, text, attachments),
  steer: (id, queuedId) => sessions.sendNow(id, queuedId),
  unqueue: async (id, queuedId) => sessions.unqueue(id, queuedId),
  interrupt: (id) => sessions.interrupt(id),
  async answer(id, promptId, answer) {
    sessions.answer(id, promptId, answer);
    app.setBadgeCount(sessions.waitingCount);
  },
  configure: (id, patch) => sessions.configure(id, patch),
  updateSession: async (id, patch) => sessions.update(id, patch),
  deleteSession: (id) => sessions.delete(id),
  removeWorktree: (id, force) => sessions.removeWorktree(id, force),
  restoreCheckpoint: (id, itemId) => sessions.restoreCheckpoint(id, itemId),
  async nativeSessions(project) {
    const lists = await Promise.allSettled(ENGINE_IDS.map(async (id) => {
      const status = await engines[id].status(false);
      return status.installed ? engines[id].nativeSessions(project) : [];
    }));
    return lists.flatMap((list) => (list.status === 'fulfilled' ? list.value : [])).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  importSession: (native) => sessions.import(native),

  async pickFolder() {
    const { filePaths } = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] });
    return filePaths[0] ?? null;
  },
  async pickFiles() {
    const { filePaths } = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'] });
    return filePaths.map((path): Attachment => ({ name: basename(path), path, mime: mimeOf(path) }));
  },
  async saveAttachment(name, mime, data) {
    await mkdir(attachmentsDir, { recursive: true });
    const path = join(attachmentsDir, `${randomUUID().slice(0, 8)}-${basename(name).replace(/[^\w.-]+/g, '_')}`);
    await writeFile(path, Buffer.from(data));
    return { name, path, mime: mime || mimeOf(name) };
  },
  async readImage(path) {
    const mime = mimeOf(path);
    if (!mime.startsWith('image/')) return null;
    const info = await stat(path).catch(() => null);
    if (!info || info.size > 20_000_000) return null;
    return `data:${mime};base64,${(await readFile(path)).toString('base64')}`;
  },
  async openExternal(url) {
    if (/^(https?|mailto):/i.test(url)) await shell.openExternal(url);
  },
  reveal: async (path) => shell.showItemInFolder(path),

  gitStatus: git.status,
  gitDiff: git.diff,
  gitStage: git.stage,
  gitDiscard: (cwd, file) => git.discard(cwd, file, trash),
  gitCommit: git.commit,
  gitPush: git.push,
  gitInit: git.init,
  pullRequest: git.pullRequest,
  createPullRequest: git.createPullRequest,

  listDir: files.listDir,
  findFiles: files.findFiles,
  readFile: files.readText,
  writeFile: files.writeText,

  termOpen: (cwd, cols, rows, command) => terminals.start(cwd || app.getPath('home'), cols, rows, command),
  termWrite: async (id, data) => terminals.write(id, data),
  termResize: async (id, cols, rows) => terminals.resize(id, cols, rows),
  termClose: async (id) => terminals.close(id),
};

function handleCalls(): void {
  ipcMain.handle('api', async (event, method: keyof Api, args: unknown[]) => {
    // Pages in the browser pane have no bridge, but check who is calling anyway.
    if (event.sender !== window?.webContents || !API_METHODS.includes(method)) throw new Error('Not allowed');
    try {
      return { ok: true, value: await (api[method] as (...values: unknown[]) => unknown)(...args) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

function createWindow(): void {
  const mac = process.platform === 'darwin';
  window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 520, show: false, title: 'The Boss',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5',
    titleBarStyle: mac ? 'hiddenInset' : 'default',
    trafficLightPosition: mac ? { x: 16, y: 16 } : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true, spellcheck: true,
    },
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => (window = undefined));

  const { webContents } = window;
  webContents.setWindowOpenHandler(({ url }) => {
    void api.openExternal(url);
    return { action: 'deny' };
  });
  webContents.on('will-navigate', (event, url) => {
    if (url === webContents.getURL()) return;
    event.preventDefault();
    void api.openExternal(url);
  });
  webContents.on('will-attach-webview', (event, preferences, params) => {
    delete preferences.preload;
    Object.assign(preferences, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    if (!/^(https?:|about:blank$)/i.test(params.src)) event.preventDefault();
  });
  webContents.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void guest.loadURL(url);
      return { action: 'deny' };
    });
  });

  const dev = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && dev) void window.loadURL(dev);
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

function buildMenu(): void {
  const mac = process.platform === 'darwin';
  const command = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({
    label, accelerator, registerAccelerator: false, click: () => emit('menu', { command: id }),
  });
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{
      label: app.name,
      submenu: [
        { role: 'about' }, { type: 'separator' }, command('Settings…', 'settings', 'Cmd+,'), { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    } satisfies MenuItemConstructorOptions] : []),
    {
      label: 'File',
      submenu: [
        command('New Session', 'new', 'CmdOrCtrl+N'), command('Open Folder…', 'folder', 'CmdOrCtrl+O'),
        ...(mac ? [] : [command('Settings', 'settings', 'Ctrl+,'), { type: 'separator' } as const, { role: 'quit' } as const]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        command('Changes', 'changes', 'CmdOrCtrl+Shift+D'), command('Terminal', 'terminal', 'Ctrl+`'),
        command('Files', 'files', 'CmdOrCtrl+Shift+F'), command('Browser', 'browser', 'CmdOrCtrl+Shift+B'),
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    window?.restore();
    window?.focus();
  });

  void app.whenReady().then(async () => {
    app.setAppUserModelId('com.maziluiosif.theboss');
    session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) => allow(permission === 'clipboard-sanitized-write'));
    session.fromPartition('persist:browser').setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
    sessions.load(await store.load());
    nativeTheme.themeSource = store.settings.theme;
    handleCalls();
    buildMenu();
    createWindow();
    for (const id of ENGINE_IDS) {
      void engines[id].status(false).catch((error) => console.error(`${ENGINE_NAMES[id]}:`, error));
    }
    app.on('activate', () => {
      if (!window) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  let saved = false;
  app.on('before-quit', (event) => {
    if (saved) return;
    event.preventDefault();
    void sessions.dispose().finally(() => {
      saved = true;
      terminals.dispose();
      for (const id of ENGINE_IDS) engines[id].dispose();
      app.quit();
    });
  });
}
