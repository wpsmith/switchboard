// Main's side of the colour palettes (spec 5.3–5.6): the palette's CSS for every page, the mode, the window background.
import { app, BrowserWindow, ipcMain, nativeImage, nativeTheme } from 'electron';
import { appearanceOf, PALETTES, paletteCss, resolvePalette, type Palette } from '../shared/appearance';
import type { CoreApi } from '../shared/ipc';
import type { Settings } from '../shared/types';
import { isBackground } from './background';

/** `sendSync` on it answers the current CSS; main pushes new CSS on it. Spelled out in both preloads. */
export const APPEARANCE_CHANNEL = 'appearance:css';

let css = '';
let palette: Palette = PALETTES[0];
let mode: Settings['appearance']['mode'] | null = null;
// From module load (spec 5.4): a window opened before the first resolve (say, by 'activate' while Core starts)
// gets '' and paints in styles.css's palette 1, never blocks; the first apply then pushes it the palette.
ipcMain.on(APPEARANCE_CHANNEL, (e) => { e.returnValue = css; });

/** The window's colour before the page paints: the palette's --win for the mode in effect. */
export const windowBackground = (): string => (nativeTheme.shouldUseDarkColors ? palette.dark.win : palette.light.win);

function apply(settings: Settings, mainWindow: () => BrowserWindow | null): void {
  const a = appearanceOf(settings);
  // Only on a change of the setting: theme.spec.ts sets themeSource itself, as a stand-in for macOS.
  if (a.mode !== mode) {
    mode = a.mode;
    nativeTheme.themeSource = mode;
  }
  palette = resolvePalette(a);
  const next = paletteCss(palette, a.markFollowsAccent);
  if (next === css) return;
  css = next;
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(APPEARANCE_CHANNEL, css);
  mainWindow()?.setBackgroundColor(windowBackground());
}

/** Applies the first Snapshot's settings, then each later Snapshot's. */
export async function startAppearance(api: CoreApi, mainWindow: () => BrowserWindow | null): Promise<void> {
  apply((await api.getSnapshot()).settings, mainWindow);
  api.onSnapshot((s) => apply(s.settings, mainWindow));

  // Dock icon handler (spec 5.7): 'app:setDockIcon' is spelled out (preload can't share a chunk).
  ipcMain.handle('app:setDockIcon', (e, pngDataUrl: unknown) => {
    const win = mainWindow();
    // Validate: sender is the main window, a data:image/png;base64, string within the size cap, not a BACKGROUND/test run.
    if (!win || e.sender !== win.webContents) return;
    if (typeof pngDataUrl !== 'string' || !pngDataUrl.startsWith('data:image/png;base64,')) return;
    if (pngDataUrl.length > 8_000_000) return;
    if (isBackground()) return;

    app.dock?.setIcon(nativeImage.createFromDataURL(pngDataUrl));
  });
}
