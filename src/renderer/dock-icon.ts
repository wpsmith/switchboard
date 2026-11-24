// Dock icon follows the accent (colour palettes spec 5.7): recolour build/icon.svg live while the app runs.
import iconSvg from '../../build/icon.svg?raw';
import { appearanceOf, resolvePalette, PALETTES, type Palette } from '../shared/appearance';
import type { Settings } from '../shared/types';

/** Replaces #0E7C74 (Switchboard light teal) with `light` and #3DBDB0 (Switchboard dark teal) with `dark`, case-insensitively. */
export function dockIconSvg(svg: string, light: string, dark: string): string {
  return svg.replace(/#0E7C74|#3DBDB0/gi, (match) => (match.toUpperCase() === '#3DBDB0' ? dark : light));
}

/** The `"light|dark"` teals to draw, or `null` when there's nothing to do. */
export function dockIconKey(prev: string | null, a: Settings['appearance'], p: Palette): string | null {
  const switchboard = PALETTES[0];
  const key = a.markFollowsAccent ? `${p.light.teal}|${p.dark.teal}` : `${switchboard.light.teal}|${switchboard.dark.teal}`;

  // Nothing to do if the key would be the same as before
  if (key === prev) return null;

  // Nothing to do if it's the bundle icon (Switchboard teals) and we're starting fresh (prev is null)
  if (key === `${switchboard.light.teal}|${switchboard.dark.teal}` && prev === null) return null;

  return key;
}

let lastKey: string | null = null;

/** Syncs the Dock icon on every Snapshot; called from `take` in main.ts. */
export function syncDockIcon(s: Settings): void {
  // Main enforces the BACKGROUND guard, so no need to check process here (sandboxed renderer can't access it anyway)
  const a = appearanceOf(s);
  const p = resolvePalette(a);
  const key = dockIconKey(lastKey, a, p);

  if (key === null) return;
  lastKey = key;

  const [light, dark] = key.split('|');
  const recolouredSvg = dockIconSvg(iconSvg, light, dark);

  // Draw on a 1024×1024 canvas
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = new Image();
  const capturedKey = key;
  img.onload = () => {
    if (capturedKey !== lastKey) return;
    ctx.drawImage(img, 0, 0, 1024, 1024);
    const pngDataUrl = canvas.toDataURL('image/png');
    void window.inbox.setDockIcon(pngDataUrl);
  };
  img.onerror = () => {
    console.warn('Dock icon: failed to load recoloured SVG');
    lastKey = null; // reset so next Snapshot retries
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(recolouredSvg)}`;
}
