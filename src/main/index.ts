import { app, BrowserWindow, ipcMain, Menu, nativeImage, Tray } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import type { CoreApi } from '../shared/ipc';
import type { CommandRunner, MachineId, Snapshot } from '../shared/types';
import { appPaths } from './app-paths';
import { createClassifier } from './asks/classifier';
import { AskDetector } from './asks/detector';
import { Core } from './core';
import { LocalRunner } from './exec/runner';
import { FakeCore } from './fake-core';
import { navigateTo, registerIpc } from './ipc-handlers';
import { startHookServer, type HookServer } from './notify/hook-server';
import { Sender } from './send/sender';
import { openDb } from './store/db';
import { Repo } from './store/repo';
import { trayMenu, trayTitle } from './tray';

const POLL_MS = 3_000;
const MIN_MODEL_CHARS = 40;

const paths = appPaths();
fs.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 }); // holds thread text and the hook socket
// Electron's own files and the single-instance lock follow the data folder, so test runs stay apart.
app.setPath('userData', paths.dataDir);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let stop: () => Promise<void> = async () => {};

function showWindow(): BrowserWindow {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    title: 'Switchboard',
    // The renderer draws the title bar (Brand logo, spec 6.11); the traffic lights sit in its 38 px.
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(join(__dirname, '../renderer/index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  return mainWindow;
}

/** The real Core, or a FakeCore from SWITCHBOARD_FAKE for e2e tests. */
async function startCore(): Promise<CoreApi> {
  const fake = process.env.SWITCHBOARD_FAKE;
  if (fake) {
    const f = FakeCore.fromFile(fs.readFileSync(fake, 'utf8'));
    ipcMain.handle('inbox:__calls', () => f.calls);
    return f.api;
  }
  const repo = new Repo(openDb(paths.dbPath));
  // Test-only: SWITCHBOARD_CLASSIFIER=off keeps acceptance runs off the real model (Ruling 11).
  const cfg = process.env.SWITCHBOARD_CLASSIFIER === 'off' ? { provider: 'off' as const } : repo.settings().classifier;
  const classifier = createClassifier(cfg);
  const runners = new Map<MachineId, CommandRunner>([['local', new LocalRunner({ tmuxPrefix: paths.tmuxArgs })]]);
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
    runners,
    sender,
    detector: new AskDetector({ classify: cfg.provider === 'off' ? null : classifier.classify, minModelChars: MIN_MODEL_CHARS, idGen: randomUUID }),
    classifier,
    pollMs: POLL_MS,
    now: Date.now,
    projectsDir: paths.projectsDir
  });
  // Only one instance runs (the lock below), so a socket file left here is stale from a crash.
  fs.rmSync(paths.hookSock, { force: true });
  const hooks: HookServer = await startHookServer(paths.hookSock, (m) => core.hookEvent(m));
  await core.start();
  stop = async () => {
    await core.stop();
    await hooks.close();
  };
  return core.api;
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
            const sessionId = s.asks.find((a) => a.id === id)?.sessionId;
            const win = showWindow();
            if (sessionId) navigateTo(win, { sessionId, askId: id });
          },
          open: () => void showWindow(),
          setSoundsOn: (on) => void api.updateSettings({ notify: { soundsOn: on } }),
          quit: () => app.quit()
        })
      )
    );
    // Only the installed app registers itself: a dev or test run would add the bare Electron binary.
    if (app.isPackaged && loginItem !== s.settings.launchAtLogin) {
      loginItem = s.settings.launchAtLogin;
      app.setLoginItemSettings({ openAtLogin: loginItem });
    }
  };
  api.onSnapshot(update);
  void api.getSnapshot().then(update);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  // Keep running with every window closed: the menu bar item and notifications carry on (spec 6.1).
  app.on('window-all-closed', () => {});
  app.on('activate', showWindow);

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    void stop()
      .catch((err) => console.error('switchboard: stopping failed:', err))
      .finally(() => app.quit());
  });

  void app
    .whenReady()
    .then(async () => {
      const api = await startCore();
      registerIpc(api);
      startTray(api);
      showWindow();
    })
    .catch((err) => {
      console.error('switchboard: failed to start:', err);
      app.exit(1);
    });
}
