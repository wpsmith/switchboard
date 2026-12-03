import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, screen, session, shell, Tray, WebContentsView, type Rectangle, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { PANEL_CHANNEL, PANEL_STATE_CHANNEL, REVIEW_CHANNELS, type CoreApi, type PanelAction, type PanelView } from '../shared/ipc';
import type { CommandRunner, MachineId, Settings, Snapshot } from '../shared/types';
import type { RunCommand } from '../shared/commands';
import { appPaths } from './app-paths';
import { bedrockAuth, createClassifier } from './asks/classifier';
import { pickProvider, withProvider, type AutoPick } from './asks/auto-provider';
import { AskDetector } from './asks/detector';
import { BEDROCK_SIGNIN_TITLE, Core, type NotifyRequest, type Retitle } from './core';
import { panelMenu } from './menu';
import { LocalRunner } from './exec/runner';
import { ensureControlDir, SshRunner } from './exec/ssh';
import { installWakeHandler } from './machines/machine';
import { parseSshConfig } from './machines/sshconfig';
import { FakeCore, fakeFixture } from './fake-core';
import { hookCommand, hookScript, hookSetup, type HookFile } from './hooks/install-flow';
import { claudeCodeProvider } from './claude-settings/files';
import { navigateTo, registerClaudeIpc, registerIpc, runInWindow, sendClaudeEvent } from './ipc-handlers';
import { ClaudeSettingsService } from './claude-settings/service';
import { SchemaCache } from './claude-settings/schema-cache';
import { InsightsDb } from './claude-settings/insights-db';
import { InsightsRefiner, insightsClient, localOllamaUrl } from './claude-settings/model';
import { ollamaSetup } from './models/ollama';
import { registerBuiltins } from './commands/builtins';
import { cliHandler, startCliServer } from './cli/server';
import { startHookServer, type HookServer } from './notify/hook-server';
import { decisionFor, PANEL_WIDTH, PanelManager, type PanelWindow } from './notify/panels';
import { playSound } from './notify/sounds';
import { Sender } from './send/sender';
import { openDb } from './store/db';
import { Repo } from './store/repo';
import { BUILTIN_SETTINGS } from './config/schema';
import { movePreferences, SettingsStore, watchFile } from './config/settings-store';
import { loginPath, mergePath } from './login-path';
import { askTarget, loginItemChange, trayMenu, trayTitle } from './tray';
import { repoSlug, updateArch } from './update/check';
import { bundlePath } from './update/install';
import { Updater } from './update/updater';
import { DEFAULT_SETTINGS, MIN_MODEL_CHARS } from '../shared/defaults';
import { LocalModels } from './models/setup';
import { Setup } from './setup/checklist';
import { Secrets } from './config/secrets';
import { appMenu } from './menu';
import { startAppearance, windowBackground } from './appearance';
import { isBackground } from './background';

const POLL_MS = 3_000;
const STOP_MS = 3_000;
const OFF_BY_DEFAULT = ['ftp.example.com']; // spec 6.8
const FIRST_CHECK_MS = 60_000; // spec 6.12
const CHECK_EVERY_MS = 6 * 3_600_000;

const paths = appPaths();
// The files Settings → Claude Code hook scans for other notification hooks: the user's, and each known project's
// shared and local settings that exist (the Claude settings list, read only: managed files are left out).
const hookFiles = async (): Promise<HookFile[]> =>
  (await claudeCodeProvider({ paths, sessions: async () => (await coreApi?.getSnapshot())?.sessions ?? [] }).list('local'))
    .filter((r) => r.exists && !r.readOnly && (r.kind === 'claude-user' || r.kind === 'claude-project' || r.kind === 'claude-local'))
    .map((r) => ({ path: r.path, kind: r.kind, file: r.project ? `${r.project.name}: ${r.path.slice(r.project.cwd.length + 1)}` : r.subtitle }));
const settingsHooks = hookSetup(paths.claudeSettings, hookCommand(process.execPath, hookScript(__dirname)), paths.backupsDir, undefined, hookFiles);
fs.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 }); // holds thread text and the hook socket
// Electron's own files and the single-instance lock follow the data folder, so test runs stay apart.
app.setPath('userData', paths.dataDir);

// Test runs (see ./background): no Dock icon, no window on screen, and nothing calls focus — so automated runs
// never take the keyboard from, or cover, whatever app the user is using.
const BACKGROUND = isBackground();
// As early as possible: macOS activates a freshly launched app unless it is an accessory before it finishes launching.
if (BACKGROUND && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
  app.dock?.hide();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let stop: () => Promise<void> = async () => {};
let coreApi: CoreApi | null = null;
let updater: Updater | null = null;

// The window's colour before the page paints, so it has no flash: the palette's --win (colour palettes spec 5.3).
nativeTheme.on('updated', () => mainWindow?.setBackgroundColor(windowBackground()));

/** `hash` picks the first view of a new window ('setup'). */
function showWindow(hash?: string): BrowserWindow {
  if (mainWindow) {
    if (!BACKGROUND) {
      mainWindow.show();
      mainWindow.focus();
    }
    return mainWindow;
  }
  mainWindow = new BrowserWindow({
    show: !BACKGROUND,
    width: 1180,
    height: 760,
    title: 'Switchboard',
    backgroundColor: windowBackground(),
    // The renderer draws the title bar (Switchboard logo, spec 6.11); the traffic lights sit in its 38 px.
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: !BACKGROUND // an inactive test window must still run its timers at full speed
    }
  });
  lockPage(mainWindow.webContents);
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}${hash ? `#${hash}` : ''}`);
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash });
  mainWindow.on('focus', () => setBadge(0));
  mainWindow.on('closed', () => {
    mainWindow = null;
    review = null; // its web view went with the window
    void coreApi?.setViewing(null).catch(report); // no window, so no thread on screen
  });
  return mainWindow;
}

/** Opens the window if it's closed and brings the app forward: a command from the terminal acts on a window you can see. */
function focusWindow(): BrowserWindow {
  const win = showWindow();
  if (!BACKGROUND) app.focus({ steal: true });
  return win;
}

/**
 * Built-in commands; a window command opens the window first, so one run while it's closed still lands.
 * Starts the terminal command's socket (spec 5.6); returns its close.
 */
function wireCommands(src: Core | FakeCore): () => void {
  const toWindow = (c: RunCommand) => runInWindow(focusWindow(), c);
  registerBuiltins(src.commands, src.api, { focusWindow, toWindow });
  src.on('runCommand', toWindow);
  // Only one instance runs (the lock below), so a socket file already there is stale; startCliServer removes it.
  const version = app.getVersion() + (app.isPackaged ? '' : '-dev');
  return startCliServer(paths.cliSock, cliHandler(src.commands, async () => (await src.api.getSnapshot()).settings, version));
}

/**
 * The app's own pages (main window, panels) never leave their page or open windows (final review I5): a file
 * dropped on the window, or a link, would otherwise load there with the preload's full API. Main's own
 * loadFile/loadURL don't pass through will-navigate.
 */
function lockPage(wc: WebContents): void {
  wc.on('will-navigate', (e) => e.preventDefault());
  // A link in a message (target=_blank, see renderer/markdown.ts) opens in the default browser instead.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):$/.test(URL.parse(url)?.protocol ?? '')) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

// --- the review tab's web view (spec 6.7) ---

/**
 * Lavish pages are agent-written HTML (final review I6): they get an in-memory session of their own that
 * refuses every permission (clipboard, media, notifications…), and never the default session's approve-all.
 */
const REVIEW_PARTITION = 'lavish-reviews';
function reviewSession() {
  const ses = session.fromPartition(REVIEW_PARTITION);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  return ses;
}

let review: { view: WebContentsView; url: string } | null = null;
let reviewSeq = 0; // the latest show/hide call wins, though show waits for the URL

const isWeb = (url: string): boolean => /^https?:$/.test(URL.parse(url)?.protocol ?? '');

function closeReview(): void {
  if (!review) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(review.view);
  review.view.webContents.close(); // gone, not just hidden: the page stops running
  review = null;
}

/** One web view at a time, laid over the box the page gives; the page never picks the URL (Core does). */
function registerReviewIpc(api: CoreApi): void {
  ipcMain.handle(REVIEW_CHANNELS.showReview, async (e, id: string, b: Rectangle) => {
    const seq = ++reviewSeq;
    const win = mainWindow;
    if (!win || e.sender !== win.webContents) return;
    const url = await api.reviewUrl(id);
    if (seq !== reviewSeq || win.isDestroyed() || !isWeb(url)) return;
    if (review?.url !== url) {
      closeReview();
      // Sandboxed, no preload, no Node, its own session.
      const view = new WebContentsView({ webPreferences: { session: reviewSession(), sandbox: true, contextIsolation: true, nodeIntegration: false } });
      view.webContents.setWindowOpenHandler(({ url: to }) => {
        if (isWeb(to)) void shell.openExternal(to);
        return { action: 'deny' };
      });
      // Within the review's own origin it may move; any other web link opens in the browser instead.
      const origin = new URL(url).origin;
      view.webContents.on('will-navigate', (ev) => {
        if (URL.parse(ev.url)?.origin === origin) return;
        ev.preventDefault();
        if (isWeb(ev.url)) void shell.openExternal(ev.url);
      });
      win.contentView.addChildView(view);
      void view.webContents.loadURL(url).catch(report);
      review = { view, url };
    }
    const r = (n: unknown): number => Math.max(0, Math.round(Number(n) || 0));
    review.view.setBounds({ x: r(b?.x), y: r(b?.y), width: r(b?.width), height: r(b?.height) });
  });
  ipcMain.handle(REVIEW_CHANNELS.hideReview, () => {
    ++reviewSeq;
    closeReview();
  });
  ipcMain.handle(REVIEW_CHANNELS.openReviewInBrowser, async (_e, id: string) => {
    const url = await api.reviewUrl(id);
    if (isWeb(url)) await shell.openExternal(url);
  });
}

// --- floating panels (spec 6.9) ---

const panelIds = new Map<number, string>(); // panel webContents id -> PanelManager id
const panels = new PanelManager({
  open: openPanel,
  workArea: () => screen.getPrimaryDisplay().workArea,
  play: (name) => playSound(name),
  cursor: () => screen.getCursorScreenPoint()
});

function openPanel(id: string, n: NotifyRequest, closeMs: number | null): PanelWindow {
  const win = new BrowserWindow({
    width: PANEL_WIDTH,
    height: 140,
    type: 'panel',
    frame: false,
    transparent: true,
    hasShadow: false, // the page draws its own
    focusable: false, // until Reply is clicked
    acceptFirstMouse: true, // a click on a button acts at once, without activating the app first
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/panel.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: !BACKGROUND }
  });
  win.setAlwaysOnTop(true, 'status');
  // skipTransformProcessType: otherwise the Dock icon and the main window blink each time a panel opens.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  lockPage(win.webContents);
  const wcId = win.webContents.id;
  panelIds.set(wcId, id);
  win.on('closed', () => {
    panelIds.delete(wcId);
    panels.dismiss(id);
  });
  const view: PanelView = {
    event: n.event, sessionId: n.sessionId, askId: n.askId, title: n.title, body: n.body, options: n.options, closeMs,
    ...(n.heading && { heading: n.heading }), ...(n.subtitle && { subtitle: n.subtitle })
  };
  const query = { n: JSON.stringify(view) };
  if (process.env.VITE_DEV_SERVER_URL) void win.loadURL(`${process.env.VITE_DEV_SERVER_URL}/panel.html?${new URLSearchParams(query)}`);
  else void win.loadFile(join(__dirname, '../renderer/panel.html'), { query });
  if (!BACKGROUND) win.showInactive();
  return {
    setBounds: (b) => win.isDestroyed() || win.setBounds(b),
    close: () => win.isDestroyed() || win.close(),
    send: (msg) => win.isDestroyed() || win.webContents.send(PANEL_STATE_CHANNEL, msg),
    // Behind the deck's top card, or back in front; showInactive, as when it opened, so it never takes focus.
    setVisible: (on) => win.isDestroyed() || (on ? BACKGROUND || win.showInactive() : win.hide()) // test runs put none on screen
  };
}

// "Badge only" (spec 6.9): the Dock icon counts what came that way while the window was away; coming back clears it.
let badged = 0;
const setBadge = (n: number): void => app.dock?.setBadge((badged = n) ? String(n) : '');

/**
 * Blocked asks a snooze or schedule held (notification rules spec 5): by ask, the request and when the rule that held
 * it ends. Each gets its panel then, as a reminder, if it's still open and nothing else holds it.
 */
const held = new Map<string, { n: NotifyRequest; until: number }>();
const HELD_CHECK_MS = 60_000;

function onNotify(api: CoreApi, n: NotifyRequest): void {
  void api
    .getSnapshot()
    .then((s) => {
      const d = decisionFor(n, s, new Date());
      if (d.delivery === 'badge' && !mainWindow?.isFocused()) setBadge(badged + 1);
      if (n.askId && d.holdUntil !== undefined) held.set(n.askId, { n, until: d.holdUntil });
      panels.show(n, d.delivery, s.settings.notify.stackAfterSec);
    })
    .catch(report);
}

function releaseHeld(api: CoreApi): void {
  if (!held.size) return;
  void api
    .getSnapshot()
    .then((s) => {
      const open = new Set(s.asks.filter((a) => a.state === 'open').map((a) => a.id));
      for (const [id, h] of held) {
        if (!open.has(id)) held.delete(id);
        else if (h.until <= Date.now()) {
          held.delete(id);
          onNotify(api, { ...h.n, event: 'reminder', ref: undefined }); // held again if another rule covers it now
        }
      }
    })
    .catch(report);
}

/** What the user did on a panel; the sender says which panel, so a panel can only act on its own ask. */
function registerPanelIpc(api: CoreApi): void {
  ipcMain.handle(PANEL_CHANNEL, async (e, a: PanelAction) => {
    const id = panelIds.get(e.sender.id), n = id ? panels.get(id) : undefined;
    if (!id || !n) return;
    const win = BrowserWindow.fromWebContents(e.sender);
    switch (a?.kind) {
      case 'answer':
        if (!n.askId || !Number.isInteger(a.i)) return;
        panels.hold(id);
        return api.answerOption(n.askId, a.i);
      case 'send':
        if (!n.sessionId || typeof a.text !== 'string') return;
        panels.hold(id);
        return n.askId ? api.send(n.sessionId, a.text, n.askId) : api.send(n.sessionId, a.text);
      case 'reply':
        panels.hold(id);
        win?.setFocusable(true);
        if (!BACKGROUND) win?.focus();
        return;
      case 'open': {
        panels.dismiss(id);
        const main = showWindow();
        if (!BACKGROUND) app.focus({ steal: true });
        if (n.sessionId) return navigateTo(main, { sessionId: n.sessionId, askId: n.askId ?? undefined });
        // A machine panel names its machine by label (Core's NotifyRequest has no machine id); signed out, Open
        // is the Sign in to AWS confirmation (spec 6.8).
        const m = n.event === 'machine' ? (await api.getSnapshot()).machines.find((x) => x.label === n.title) : undefined;
        if (m?.state === 'signed-out') navigateTo(main, { signin: m.id });
        else if (n.event === 'machine' && n.title === BEDROCK_SIGNIN_TITLE) navigateTo(main, { view: 'asks' }); // Model settings: Sign in to AWS
        return;
      }
      case 'terminal':
        panels.dismiss(id);
        if (n.sessionId) await api.focusTerminal(n.sessionId);
        return;
      case 'dismiss':
        return panels.dismiss(id);
      case 'snooze': {
        // Notification rules spec 6: snooze its type or agent, or mute its session; the panel closes after a pick.
        const s = (await api.getSnapshot()).sessions.find((x) => x.id === n.sessionId);
        const run = (command: string, args?: Record<string, unknown>) => {
          panels.dismiss(id);
          void api.executeCommand(command, args ?? {}).then((r) => r.ok || report(r.error));
        };
        if (win) Menu.buildFromTemplate(panelMenu(n, s, run)).popup({ window: win });
        return;
      }
      case 'height':
        if (Number.isFinite(a.px) && a.px > 0) panels.resize(id, Math.ceil(a.px));
        return;
      case 'deck':
        return panels.openDeck(a.open === true);
    }
  });
}

/**
 * The real Core, or a FakeCore from SWITCHBOARD_FAKE for e2e tests. `started` settles when Core's start
 * (the first-launch import, then the first poll) is done; the window needn't wait for it (Ruling 33).
 */
/** `setup`: a Setup is behind it (FakeCore's stands in), so first run may open on it. */
async function startCore(): Promise<{ api: CoreApi; started: Promise<void>; afterWindow?: () => void; setup: boolean }> {
  const fake = fakeFixture(process.env, app.isPackaged); // the only branch that opens the inbox:__* test channels
  if (fake) {
    // The fake only edits a settings.json the test made; without one, nothing needs replacing.
    const f = FakeCore.fromFile(fs.readFileSync(fake, 'utf8'), process.env.SWITCHBOARD_CLAUDE_SETTINGS ? settingsHooks : undefined);
    ipcMain.handle('inbox:__calls', () => f.calls);
    ipcMain.on('inbox:__notify', (_e, n: NotifyRequest) => f.emitNotify(n)); // tests emit from main, never a page
    ipcMain.on('inbox:__patch', (_e, p: Partial<Snapshot>) => f.patch(p)); // likewise: a Snapshot change from Core
    ipcMain.on('inbox:__retitle', (_e, r: Retitle) => f.emitRetitle(r));
    f.on('notify', (n) => onNotify(f.api, n));
    f.on('retitle', (r) => panels.retitle(r));
    setInterval(() => releaseHeld(f.api), HELD_CHECK_MS).unref();
    f.on('navigate', (n) => {
      if (mainWindow) navigateTo(mainWindow, { sessionId: n.sessionId });
    });
    const closeCli = wireCommands(f);
    stop = async () => closeCli();
    return { api: f.api, started: Promise.resolve(), setup: true };
  }
  updater = startUpdater();
  const slug = updater ? repoSlug(packageJson().repository) : null; // the repo ghAuth checks gh can see
  const repo = new Repo(openDb(paths.dbPath));
  // A change to settings.json on disk applies at once (spec 5.4); core exists by the time the watcher fires.
  const settings = new SettingsStore(paths.settingsFile, BUILTIN_SETTINGS, () => core.settingsChanged());
  settings.load();
  // Before anything reads a preference: Core's constructor reads hosts, and the classifier reads its provider.
  try {
    movePreferences(repo, settings, join(paths.dataDir, 'settings-before-files.json'));
  } catch (e) {
    report(e); // settings.json didn't take them: the database still has them, and the next start tries again
  }
  const stopWatching = settings.watch();
  // Test-only: SWITCHBOARD_CLASSIFIER=off keeps acceptance runs off the real model (Ruling 11).
  // The settings are read on each call, so a provider or model chosen in Settings → Model settings applies at once.
  // Without a provider in settings.json, the first available is in force (spec 6.4.1); Ollama's state comes from models.
  const testOff = process.env.SWITCHBOARD_CLASSIFIER === 'off'; // acceptance runs: no model, and no probing this Mac's Ollama
  const autoPick = (): AutoPick | undefined => {
    const c = settings.get().classifier;
    return c.provider || testOff ? undefined : pickProvider({ ollama: models.probed(), cfg: c, bedrock: bedrockAuth(c, secrets.list().bedrock) });
  };
  const cfg = (): Settings['classifier'] => (testOff ? { provider: 'off' } : withProvider(settings.get().classifier, autoPick()));
  // API keys (spec 6.4.1): safeStorage encrypts with a key the macOS Keychain holds.
  const secrets = new Secrets(join(paths.dataDir, 'secrets.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (v) => safeStorage.encryptString(v),
    decrypt: (b) => safeStorage.decryptString(b)
  });
  const classifier = createClassifier(cfg, { secrets, onSignInNeeded: (p) => core.bedrockSignInNeeded(p) });
  const local = new LocalRunner({ tmuxPrefix: paths.tmuxArgs });
  const runners = new Map<MachineId, CommandRunner>([['local', local]]);
  const models: LocalModels = new LocalModels({ cfg, probeAlways: () => !testOff && !settings.get().classifier.provider, save: (model) => settings.update({ classifier: { model } }), run: (argv) => local.run(argv) });
  // Setup (setup spec 3.8). Not in a test run: its checks would read this Mac's real gh sign-in, and its rows install here.
  const setup = paths.test ? undefined : new Setup({
    runner: new LocalRunner(), dataDir: paths.dataDir, cacheDir: paths.cacheDir, binDirs: paths.cliBinDirs, home: app.getPath('home'), shell: paths.shell,
    slug, macos: Number(process.getSystemVersion().split('.')[0]), settings: () => settings.get(), models, hook: settingsHooks,
    // aws spec 4: the profiles each enabled machine and Bedrock sign in with, names only.
    awsProfiles: () => {
      const s = core.snapshot(), b = s.bedrockAuth;
      const used = s.machines.filter((m) => m.enabled && m.awsProfile).map((m) => ({ profile: m.awsProfile as string, who: m.label }));
      return b?.using === 'profile' ? [...used, { profile: b.profile, who: 'Bedrock' }] : used;
    },
    cli: {
      bundle: app.isPackaged ? bundlePath(app.getPath('exe')) : null,
      install: async () => {
        const r = await core.api.executeCommand('app.installCommand', {});
        if (!r.ok) throw new Error(r.error);
      },
      note: () => core.snapshot().cliNote?.text
    }
  });
  if (setup) {
    // The latest versions a minute after start, then every 6 hours, while setup.checkUpdates is on.
    const look = (): void => void (settings.get().setup.checkUpdates && setup.check({ latest: true }).catch(report));
    setTimeout(look, FIRST_CHECK_MS).unref();
    setInterval(look, CHECK_EVERY_MS).unref();
  }
  // Remote machines: the hosts in ~/.ssh/config, minus git hosts; Core connects the ones Settings leave on (spec 6.8).
  // ponytail: ~/.ssh/config is read once at start, so a host added to it shows up at the next launch.
  const sshText = fs.existsSync(paths.sshConfig) ? fs.readFileSync(paths.sshConfig, 'utf8') : '';
  const hosts = parseSshConfig(sshText);
  ensureControlDir(paths.sshDir);
  // -F only for a test's config: given -F, ssh skips /etc/ssh/ssh_config.
  const connect = (host: MachineId): CommandRunner =>
    new SshRunner({ host, controlDir: paths.sshDir, configFile: process.env.SWITCHBOARD_SSH_CONFIG ? paths.sshConfig : undefined });
  const sender = new Sender({
    runnerFor: (m) => {
      const r = runners.get(m);
      if (!r) throw new Error(`No connection to ${m}`);
      return r;
    },
    // The tmux prefix is already on the LocalRunner, so the Sender gets none (it would be doubled).
    machineState: (m) => core.snapshot().machines.find((x) => x.id === m)?.state ?? 'unreachable'
  });
  const core: Core = new Core({
    repo,
    settings,
    runners,
    sender,
    detector: new AskDetector({ classify: classifier.classify, minModelChars: MIN_MODEL_CHARS, idGen: randomUUID }),
    classifier,
    titles: classifier.title,
    secrets,
    classifierAuto: autoPick,
    pollMs: POLL_MS,
    now: Date.now,
    projectsDir: paths.projectsDir,
    claudeDir: dirname(paths.claudeSettings),
    keybindingsFile: paths.keybindingsFile,
    backupsDir: paths.backupsDir,
    attachmentsDir: join(paths.dataDir, 'attachments'),
    hookSetup: settingsHooks,
    version: app.getVersion() + (app.isPackaged ? '' : '-dev'),
    hosts,
    connect,
    copy: (text) => clipboard.writeText(text),
    imagesDir: join(paths.dataDir, 'images'),
    imageIo: {
      copy: async (buf) => {
        const img = nativeImage.createFromBuffer(buf); // GIF and WebP go on the clipboard as PNG
        if (img.isEmpty()) return false;
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })]);
        return true;
      },
      save: async (name, buf) => {
        const opts = { defaultPath: join(app.getPath('downloads'), name) };
        const r = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
        if (r.canceled || !r.filePath) return false;
        fs.writeFileSync(r.filePath, buf);
        return true;
      },
      reveal: (file) => shell.showItemInFolder(file)
    },
    openUrl: (url) => void (isWeb(url) && shell.openExternal(url)),
    menu: { window: () => mainWindow, build: (t) => Menu.buildFromTemplate(t) }, // the sidebar's right-click (ask-for-status 5.5)
    updates: updater ?? undefined,
    models,
    setup,
    // Only a packaged app has a bundle; ensureCli also needs it under /Applications (spec 5.5).
    cli: { bundle: app.isPackaged ? bundlePath(app.getPath('exe')) : null, binDirs: paths.cliBinDirs, shell: paths.shell }
  });
  installWakeHandler(core.monitors); // a wake from sleep probes every remote machine at once (Ruling 5)
  // Only one instance runs (the lock below), so a socket file left here is stale from a crash.
  fs.rmSync(paths.hookSock, { force: true });
  const hooks: HookServer = await startHookServer(paths.hookSock, (m) => core.hookEvent(m));
  core.on('notify', (n) => onNotify(core.api, n)); // before start: the first poll can raise asks
  core.on('retitle', (r) => panels.retitle(r)); // the model's title, after the panel opened with the rules'
  setInterval(() => releaseHeld(core.api), HELD_CHECK_MS).unref();
  core.on('navigate', (n) => {
    if (mainWindow) navigateTo(mainWindow, { sessionId: n.sessionId });
  });
  const closeCli = wireCommands(core);
  const stopKeys = watchFile(paths.keybindingsFile, () => core.keybindingsChanged()); // live, as settings.json is
  stop = async () => {
    closeCli();
    stopWatching();
    stopKeys();
    await core.stop();
    await hooks.close();
  };
  return { api: core.api, started: core.start(), afterWindow: () => void core.ensureCli(), setup: !!setup };
}

/**
 * The updater (spec 6.12), only in the installed app: running from a .app bundle, with a GitHub repo in
 * package.json. The dev build (`electron .`) never checks. Checks a minute after start, then every 6 hours.
 */
function startUpdater(): Updater | null {
  const bundle = bundlePath(app.getPath('exe'));
  if (!app.isPackaged || !bundle) return null;
  const slug = repoSlug(packageJson().repository);
  if (!slug) return null;
  const u = new Updater({ runner: new LocalRunner(), slug, current: app.getVersion(), dataDir: paths.dataDir, bundle, pid: process.pid, quit: () => app.quit(), arch: updateArch(process.arch, app.runningUnderARM64Translation) });
  setTimeout(() => void u.check(), FIRST_CHECK_MS).unref();
  setInterval(() => void u.check(), CHECK_EVERY_MS).unref();
  return u;
}

const packageJson = (): { repository?: unknown } => JSON.parse(fs.readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'));

/**
 * True if the window should open on Setup (setup spec 3.10): until setupOffered is set (Not now, or every Required
 * row done), and at any start when Switchboard's hook runs another command (the app moved, final review I9).
 */
async function offerSetup(api: CoreApi): Promise<boolean> {
  if (!(await api.getSnapshot()).settings.setupOffered) return true;
  const plan = await api.hookPlan().catch((e: unknown) => void report(e)); // unreadable settings.json: the hook row says why
  return plan?.update === true;
}

function startTray(api: CoreApi): void {
  // ponytail: a stock AppKit template glyph; a drawn Switchboard icon when there's a brand asset for it.
  const icon = nativeImage.createFromNamedImage('NSTouchBarComposeTemplate').resize({ height: 18 });
  icon.setTemplateImage(true); // follows the menu bar's light and dark appearance
  tray = new Tray(icon);
  tray.setToolTip('Switchboard');
  let loginItem: boolean | null = null;
  const update = (s: Snapshot): void => {
    tray?.setTitle(trayTitle(s));
    tray?.setContextMenu(
      Menu.buildFromTemplate(
        trayMenu(s, {
          openAsk: (id) => {
            const to = askTarget(s, id);
            const win = showWindow();
            if (to) navigateTo(win, to);
          },
          open: () => void showWindow(),
          setSoundsOn: (on) => void api.updateSettings({ notify: { soundsOn: on } }),
          checkForUpdates: () => void api.checkForUpdates().catch(report),
          installUpdate: (when) => void api.installUpdate(when).catch(report),
          runCommand: (id) => void api.executeCommand(id, {}).then((r) => r.ok || report(r.error)),
          quit: () => app.quit()
        })
      )
    );
    // Only the installed app registers itself: a dev or test run would add the bare Electron binary.
    const login = loginItemChange(s, loginItem);
    if (app.isPackaged && login !== null) app.setLoginItemSettings({ openAtLogin: (loginItem = login) });
  };
  api.onSnapshot(update);
  void api.getSnapshot().then(update);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  // Keep running with every window closed: the menu bar item and notifications carry on (spec 6.1).
  app.on('window-all-closed', () => {});
  app.on('activate', () => showWindow());

  // Quitting is bounded: Core and the hook server get STOP_MS to stop, then the app quits whatever is pending.
  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    void Promise.race([stop(), new Promise((r) => setTimeout(r, STOP_MS))])
      .catch((err) => console.error('switchboard: stopping failed:', err))
      .finally(() => app.quit());
  });
  // "Install when I quit": the swap starts once Core has stopped, and waits for this process to exit.
  app.on('will-quit', () => {
    SshRunner.closeAll(); // whatever stop() didn't reach in STOP_MS: no master, with its plugin, outlives the app
    updater?.installOnQuit();
  });

  const fail = (err: unknown): void => {
    console.error('switchboard: failed to start:', err);
    app.exit(1);
  };
  void app
    .whenReady()
    .then(async () => {
      if (BACKGROUND && process.platform === 'darwin') app.setActivationPolicy('accessory');
      // The packaged app gets its icon from the bundle; dev runs show the plain Electron one without this.
      if (!app.isPackaged && !BACKGROUND) app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'));
      // Opened from the Dock, the app gets launchd's minimal PATH, without tmux, claude, herdr, aws or lavish-axi.
      // Only the installed app: dev runs start from a shell, and test runs put their stubs first on PATH.
      if (app.isPackaged) process.env.PATH = mergePath(await loginPath(), process.env.PATH, app.getPath('home'));
      const { api, started, afterWindow, setup } = await startCore();
      started.catch(fail);
      coreApi = api;
      registerIpc(api);
      Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu('Switchboard', (id) => void api.executeCommand(id, {}).then((r) => r.ok || report(r.error)))));
      startClaudeSettings(api);
      registerPanelIpc(api);
      registerReviewIpc(api);
      await startAppearance(api, () => mainWindow); // before the window, so it opens in the palette (spec 5.4)
      api.onSnapshot((s) => panels.sync(new Set(s.asks.filter((a) => a.state === 'open').map((a) => a.id))));
      // The stack keeps to the primary display's work area: a display removed or added, or the Dock moved.
      const relayout = () => panels.layout();
      screen.on('display-added', relayout).on('display-removed', relayout).on('display-metrics-changed', relayout);
      startTray(api);
      // A test run's real Core has no Setup (acceptance): no screen of empty rows to open on.
      showWindow(setup && (await offerSetup(api)) ? 'setup' : undefined);
      afterWindow?.(); // the command's install check starts login shells: not before the window is up
    })
    .catch(fail);
}

/** The Claude settings editor's service, beside Core (or the FakeCore) rather than inside it; it stops on quit. */
function startClaudeSettings(api: CoreApi): void {
  // The bundled schema ships as Contents/Resources/schemas; dev and test runs read the repo's copy (out/main/../../).
  const bundledDir = app.isPackaged ? join(process.resourcesPath, 'schemas') : join(__dirname, '../../resources/schemas');
  const schemas = new SchemaCache({ dir: paths.schemasDir, bundledDir, url: paths.schemaUrl, catalogUrl: paths.schemaCatalogUrl });
  // Insights: the model is always local Ollama (localOllamaUrl), whatever ask detection uses.
  let settings: Settings = DEFAULT_SETTINGS;
  void api.getSnapshot().then((s) => (settings = s.settings), report);
  api.onSnapshot((s) => (settings = s.settings));
  const db = new InsightsDb(paths.insightsDb);
  const refiner = new InsightsRefiner({
    db,
    client: () => insightsClient(localOllamaUrl()),
    available: async () => (await ollamaSetup(undefined, { baseUrl: localOllamaUrl() })).models,
    settings: () => settings,
    onRefined: (project) => svc.refined(project)
  });
  const svc = new ClaudeSettingsService({ paths, sessions: async () => (await api.getSnapshot()).sessions, schemas, emit: sendClaudeEvent, insights: { db, refiner } });
  registerClaudeIpc(svc);
  const stopCore = stop;
  stop = async () => {
    svc.stop();
    db.close();
    await stopCore();
  };
}

function report(e: unknown): void {
  console.error('switchboard:', e);
}
