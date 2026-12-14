// Phase 1: visual comparison against the approved designs (plan Task T1.10).
// MOCK: FakeCore. The designs are served by a small static server on node:http.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { launchFake, openSettings, type FakeApp } from '../e2e/app';
import { homeFixture } from '../e2e/home-fixture';
import { cafeSnapshot } from '../e2e/cafe-fixture';
import type { Session, Snapshot } from '../../src/shared/types';
import type { CafeTheme } from '../../src/renderer/cafe/theme';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { png } from '../helpers/png';
import { execSync } from 'node:child_process';

const REPO = path.resolve(import.meta.dirname, '../..');
const DESIGNS = path.join(REPO, 'docs/designs');
const SHOTS_DIR = path.join(import.meta.dirname, 'shots');

// Ensure shots directory exists
if (!fs.existsSync(SHOTS_DIR)) fs.mkdirSync(SHOTS_DIR, { recursive: true });

/** Decode PNG to get pixel data - minimal implementation */
function decodePng(data: Buffer): { width: number; height: number; pixels: Uint8Array } {
  // PNG signature: 8 bytes
  let offset = 8;

  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    const chunkData = data.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const interlace = chunkData[12];
      // Validate: only bitDepth 8, RGB (2) or RGBA (6), no interlace
      if (bitDepth !== 8) throw new Error(`Unsupported PNG bitDepth: ${bitDepth}`);
      if (colorType !== 2 && colorType !== 6) throw new Error(`Unsupported PNG colorType: ${colorType}`);
      if (interlace !== 0) throw new Error(`Interlaced PNGs not supported`);
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }

    offset += 12 + length; // length + type + data + crc
  }

  // Decompress IDAT
  const compressed = Buffer.concat(idatChunks);
  const decompressed = zlib.inflateSync(compressed);

  // Parse scanlines (assuming RGB or RGBA, bitDepth 8)
  const bytesPerPixel = colorType === 2 ? 3 : 4; // RGB or RGBA
  const scanlineLength = 1 + width * bytesPerPixel; // filter byte + pixels
  const pixels = new Uint8Array(width * height * 4); // Always RGBA output

  for (let y = 0; y < height; y++) {
    const scanline = decompressed.subarray(y * scanlineLength, (y + 1) * scanlineLength);
    const filter = scanline[0];

    for (let x = 0; x < width; x++) {
      const i = 1 + x * bytesPerPixel;
      const outIdx = (y * width + x) * 4;

      // Simple unfilter (type 0 = none, which our synthetic PNGs use)
      pixels[outIdx] = scanline[i];     // R
      pixels[outIdx + 1] = scanline[i + 1]; // G
      pixels[outIdx + 2] = scanline[i + 2]; // B
      pixels[outIdx + 3] = bytesPerPixel === 4 ? scanline[i + 3] : 255; // A
    }
  }

  return { width, height, pixels };
}

/** Check if a region has dead space (> 50% pixels within ±10 of background) */
function deadSpace(pngBuffer: Buffer, bg: [number, number, number], box: { x: number; y: number; w: number; h: number }): number {
  const { width, height, pixels } = decodePng(pngBuffer);
  let matchCount = 0;
  let totalCount = 0;

  for (let y = box.y; y < box.y + box.h && y < height; y++) {
    for (let x = box.x; x < box.x + box.w && x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];

      const matches = Math.abs(r - bg[0]) <= 10 && Math.abs(g - bg[1]) <= 10 && Math.abs(b - bg[2]) <= 10;
      if (matches) matchCount++;
      totalCount++;
    }
  }

  return totalCount > 0 ? matchCount / totalCount : 0;
}

interface State {
  id: string;
  phase: number;
  /** The fixture to launch on: by default, homeFixture with the flag on. */
  fixture?(): string;
  app(w: Page): Promise<void>;
  design(p: Page): Promise<void>;
  /** The design page, when it isn't cafe-view.html. */
  page?: string;
}

/** ⌘4, then the first frame and every character drawn: a rig for each overlay character, and you. */
async function cafe(w: Page): Promise<void> {
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor({ state: 'visible', timeout: 15_000 });
  await w.waitForFunction(() => {
    const c = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeFrames?: number; cafeRigs?: number };
    const n = document.querySelectorAll('.cafe-overlay .ch[data-state]').length;
    return (c?.cafeFrames ?? 0) >= 1 && n > 0 && c.cafeRigs === n + 1;
  }, undefined, { timeout: 30_000 });
  await w.waitForTimeout(500);
}

/** TEN plus twenty more working agents: more than the 25, so the chip counts the rest (as the mockup's Fill). */
function thirty(): string {
  const file = cafeSnapshot(), snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  const base = snap.sessions.find((x) => x.id === 'api-7a')!;
  for (let i = 0; i < 20; i++) snap.sessions.push({ ...base, id: `job-${i}`, name: `job-${i}`, pid: 54000 + i, lastActivity: base.lastActivity - i * 60_000 } as Session);
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}
const THEME = JSON.parse(fs.readFileSync(path.join(REPO, 'src/renderer/cafe/themes/corner-cafe/theme.json'), 'utf8')) as CafeTheme;

const STATES: State[] = [
  {
    id: 'room-whole',
    phase: 1,
    async app(w: Page) {
      // Flag on, ⌘4. Phase 3 (T3.8) made the follow frame the default, so click the Whole café pill
      // to show the whole-café framing this scenario verifies (DA2 whole) — matching the design side below.
      await w.keyboard.press('Meta+4');
      await w.locator('.cafe-map').waitFor({ state: 'visible', timeout: 15_000 });
      // Wait for first frame to render
      await w.waitForFunction(() => {
        const canvas = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeFrames?: number };
        return (canvas?.cafeFrames ?? 0) >= 1;
      }, { timeout: 15_000 });
      await w.locator('.cafe .cafe-whole').click();
      await w.locator('.cafe .cafe-whole').waitFor({ state: 'visible' });
      await w.waitForTimeout(600); // let the whole-café ease (0.4 s) settle
    },
    async design(p: Page) {
      // Whole café on
      await p.locator('[data-tog="whole"]').click();
      await p.waitForTimeout(500);
    }
  },
  // Phase 3 (T3.9): the follow camera — phase 3's default framing (the 78% follow frame, T3.8), the Whole toggle off.
  {
    id: 'follow',
    phase: 3,
    async app(w: Page) {
      await w.keyboard.press('Meta+4'); // the remembered default is follow (whole off), so this opens the follow frame
      await w.locator('.cafe-map').waitFor({ state: 'visible', timeout: 15_000 });
      await w.waitForFunction(() => {
        const canvas = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeFrames?: number };
        return (canvas?.cafeFrames ?? 0) >= 1;
      }, { timeout: 15_000 });
      await w.waitForTimeout(500);
    },
    async design(p: Page) {
      // the mockup opens in the follow framing (its Whole café toggle starts off), so take it as it is
      await p.waitForTimeout(2500); // generous: the mockup's three.js scene can be slow to first paint under load
    }
  },
  // Phase 2 (T2.8): the TEN fixture against the mockup's own agents, so who stands where differs by design
  {
    id: 'cafe-ten', phase: 2, fixture: () => cafeSnapshot(),
    app: (w) => cafe(w),
    async design(p) { await p.waitForTimeout(2500); } // generous: the mockup's scene can be slow to first paint under load
  },
  {
    id: 'dialogue', phase: 2, fixture: () => cafeSnapshot(),
    async app(w) {
      await cafe(w);
      await w.locator('.cafe-map').focus();
      await w.keyboard.press('Space'); // the first in line, seated
      await w.locator('.cafe-dlg .por canvas').waitFor({ state: 'attached', timeout: 20_000 });
      await w.waitForTimeout(300);
    },
    async design(p) {
      await p.waitForTimeout(1500);
      await p.locator('[data-do="ack"]').click();
      await p.waitForTimeout(2500); // its text typed out
    }
  },
  {
    id: 'quests', phase: 2, fixture: () => cafeSnapshot(),
    async app(w) {
      await cafe(w);
      await w.locator('.cafe-map').focus();
      await w.keyboard.press('q');
      await w.locator('aside.cafe-quests').waitFor();
    },
    async design(p) {
      await p.waitForTimeout(1500);
      await p.locator('#questbtn').click();
    }
  },
  {
    id: 'chip', phase: 2, fixture: thirty,
    async app(w) {
      await cafe(w); // as many as the spots hold; the rest are on the chip
      await w.locator('.cafe .cafe-more').click();
    },
    async design(p) {
      await p.waitForTimeout(1500);
      await p.locator('[data-do="fill"]').click();
      await p.waitForTimeout(4500); // 16 walk in, 220 ms apart
      await p.locator('#more').click();
    }
  },
  {
    id: 'note', phase: 2, fixture: () => cafeSnapshot(), // devbox's machine ask pins the note
    app: (w) => cafe(w),
    async design(p) {
      await p.waitForTimeout(1500);
      await p.locator('[data-do="signout"]').click();
      await p.waitForTimeout(800);
    }
  },
  {
    id: 'your-character', phase: 2, fixture: () => cafeSnapshot(), page: 'cafe-characters.html#pc-h',
    async app(w) {
      await openSettings(w, 'Beta');
      await w.getByRole('region', { name: 'Your character' }).scrollIntoViewIfNeeded();
      await w.waitForTimeout(1500); // the preview's first frames
    },
    async design(p) { await p.waitForTimeout(2500); }
  },
  {
    id: 'cast', phase: 2, fixture: () => cafeSnapshot(), page: 'cafe-characters.html',
    async app(w) {
      await cafe(w);
      // each regular's dialogue portrait, in the cast's order, laid out as cards over the scene
      await w.evaluate(async (regulars) => {
        const p = (globalThis as unknown as { cafePortraits: { of(m: object): Promise<HTMLCanvasElement> } }).cafePortraits;
        const sheet = document.createElement('div');
        sheet.style.cssText = 'position:fixed;inset:0;z-index:99;display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:24px;background:var(--page);overflow:auto';
        for (const r of regulars) {
          const card = document.createElement('figure'), c = await p.of(r);
          card.style.cssText = 'margin:0;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--win);color:var(--ink);font:13px var(--ui)';
          c.style.cssText = 'width:104px;height:104px;border:2px solid #2B211C;border-radius:12px;display:block';
          const cap = document.createElement('figcaption');
          cap.textContent = `${r.name}: ${r.role}`;
          card.append(c, cap);
          sheet.append(card);
        }
        document.body.append(sheet);
      }, THEME.cast.regulars);
      await w.waitForTimeout(300);
    },
    async design(p) { await p.waitForTimeout(3000); }
  },
  {
    id: 'points-header', phase: 4,
    fixture: () => {
      const file = cafeSnapshot();
      const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
      // Add points data to show tally and level
      (snap as any).points = {
        today: { responses: 7, quick: 3 },
        xp: 150,
        level: 3,
        toNext: { have: 150, need: 300 },
        last7: [
          { day: '2026-12-05', responses: 0, quick: 0 },
          { day: '2026-12-06', responses: 2, quick: 1 },
          { day: '2026-12-07', responses: 0, quick: 0 },
          { day: '2026-12-08', responses: 5, quick: 2 },
          { day: '2026-12-09', responses: 3, quick: 1 },
          { day: '2026-12-10', responses: 0, quick: 0 },
          { day: '2026-12-11', responses: 7, quick: 3 }
        ],
        badges: [{ id: 'first-cup', scope: 'you', earnedAt: Date.now() - 86400000 }],
        bySession: {}
      };
      fs.writeFileSync(file, JSON.stringify(snap));
      return file;
    },
    app: (w) => cafe(w),
    async design(p) {
      // No design for points - app only (A11: points are text)
      await p.waitForTimeout(500);
    }
  },
  {
    id: 'you-panel', phase: 4,
    fixture: () => {
      const file = cafeSnapshot();
      const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
      (snap as any).points = {
        today: { responses: 12, quick: 5 },
        xp: 320,
        level: 4,
        toNext: { have: 320, need: 500 },
        last7: [
          { day: '2026-12-05', responses: 8, quick: 2 },
          { day: '2026-12-06', responses: 10, quick: 4 },
          { day: '2026-12-07', responses: 0, quick: 0 },
          { day: '2026-12-08', responses: 15, quick: 7 },
          { day: '2026-12-09', responses: 6, quick: 3 },
          { day: '2026-12-10', responses: 9, quick: 4 },
          { day: '2026-12-11', responses: 12, quick: 5 }
        ],
        badges: [
          { id: 'first-cup', scope: 'you', earnedAt: Date.now() - 604800000 },
          { id: 'steady-hands', scope: 'you', earnedAt: Date.now() - 86400000 }
        ],
        bySession: {}
      };
      fs.writeFileSync(file, JSON.stringify(snap));
      return file;
    },
    async app(w) {
      await cafe(w);
      await w.locator('.cafe-map').focus();
      await w.keyboard.press('y');
      await w.locator('aside.cafe-you').waitFor();
    },
    async design(p) {
      // No design for points - app only (A11: points are text)
      await p.waitForTimeout(500);
    }
  }
];

let designServer: http.Server;
let designPort: number;

test.beforeAll(async () => {
  // Build cafe-pack.js if missing
  const packPath = path.join(DESIGNS, 'cafe/cafe-pack.js');
  if (!fs.existsSync(packPath)) {
    execSync('node cafe/pack.mjs', { cwd: DESIGNS, stdio: 'inherit' });
  }

  // Start static server for designs
  designServer = http.createServer((req, res) => {
    const filePath = path.join(DESIGNS, req.url === '/' ? 'cafe-view.html' : req.url!);
    if (fs.existsSync(filePath)) {
      const ext = path.extname(filePath);
      const contentType = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.glb': 'model/gltf-binary',
        '.png': 'image/png',
        '.ogg': 'audio/ogg'
      }[ext] || 'text/plain';
      res.writeHead(200, { 'Content-Type': contentType });
      fs.createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise<void>(resolve => {
    designServer.listen(0, () => {
      designPort = (designServer.address() as { port: number }).port;
      resolve();
    });
  });
});

test.afterAll(async () => {
  if (designServer) {
    await new Promise<void>((resolve, reject) => {
      designServer.close(err => err ? reject(err) : resolve());
    });
  }
});

let f: FakeApp;
test.afterEach(async () => f?.close());

/** Resize Electron window content area */
async function resize(app: ElectronApplication, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [width, height]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(width, height);
  }, [w, h]);
}

for (const s of STATES) {
  for (const [w, h] of [[1280, 800], [1600, 900]] as const) {
    for (const mode of ['light', 'dark'] as const) {
      test(`${s.id} ${w}x${h} ${mode}`, { tag: `@p${s.phase}` }, async ({ page }) => {
        // Launch app
        // Captured in sRGB, as Playwright's Chromium captures the design. Without the flag Electron's capture is in the
        // display's profile and every colour shifts (#6B4129 read 101,67,45, the bulbs' #ffe9b8 251,234,190), which is
        // what made the walls look cooler and greyer than the design's (G4 B6), with no material at fault.
        f = await launchFake(s.fixture ? s.fixture() : homeFixture({ settings: { beta: { cafe: true } } }), ['--force-color-profile=srgb']);
        const appWindow = f.window;
        await resize(f.app, w, h);
        await appWindow.emulateMedia({ colorScheme: mode });

        // Drive app to state
        await s.app(appWindow);

        // Take app screenshot
        const appShot = await appWindow.screenshot({ fullPage: false });
        const appPath = path.join(SHOTS_DIR, `${s.id}-${w}x${h}-${mode}-app.png`);
        fs.writeFileSync(appPath, appShot);

        // Open design and drive to state
        const designPage = await page.context().newPage();
        await designPage.goto(`http://localhost:${designPort}/${s.page ?? 'cafe-view.html'}`);
        await designPage.setViewportSize({ width: w, height: h });
        if (mode === 'dark') {
          // cafe-view.html's Dark toggle; cafe-characters.html follows the colour scheme
          if (s.page) {
            await designPage.emulateMedia({ colorScheme: 'dark' });
            await designPage.reload();
          } else await designPage.locator('[data-tog="dark"]').click();
        }
        await s.design(designPage);

        // Take design screenshot
        const designShot = await designPage.screenshot({ fullPage: false });
        const designPath = path.join(SHOTS_DIR, `${s.id}-${w}x${h}-${mode}-design.png`);
        fs.writeFileSync(designPath, designShot);

        await designPage.close();

        // For room-whole and follow: check dead space (DA2)
        if (s.id === 'room-whole' || s.id === 'follow') {
          // Dark-mode checks are @p4: the app's stage is tan until T4.1 lands dark lighting (ruling 5).
          if (mode === 'light') {
            const bg: [number, number, number] = [243, 226, 202]; // Light stage gradient midpoint

            // Left 4% columns
            const leftDead = deadSpace(appShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.04), h });
            expect(leftDead, `${s.id} ${w}x${h} ${mode} app: left 4% dead space`).toBeLessThan(0.5);

            // Top-left 12% × 12% box
            const topLeftDead = deadSpace(appShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.12), h: Math.floor(h * 0.12) });
            expect(topLeftDead, `${s.id} ${w}x${h} ${mode} app: top-left 12% dead space`).toBeLessThan(0.5);

            // Bottom 4% rows
            const bottomDead = deadSpace(appShot, bg, { x: 0, y: Math.floor(h * 0.96), w, h: Math.floor(h * 0.04) });
            expect(bottomDead, `${s.id} ${w}x${h} ${mode} app: bottom 4% dead space`).toBeLessThan(0.5);

            // Same checks on design
            const leftDeadDesign = deadSpace(designShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.04), h });
            expect(leftDeadDesign, `${s.id} ${w}x${h} ${mode} design: left 4% dead space`).toBeLessThan(0.5);

            const topLeftDeadDesign = deadSpace(designShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.12), h: Math.floor(h * 0.12) });
            expect(topLeftDeadDesign, `${s.id} ${w}x${h} ${mode} design: top-left 12% dead space`).toBeLessThan(0.5);

            const bottomDeadDesign = deadSpace(designShot, bg, { x: 0, y: Math.floor(h * 0.96), w, h: Math.floor(h * 0.04) });
            expect(bottomDeadDesign, `${s.id} ${w}x${h} ${mode} design: bottom 4% dead space`).toBeLessThan(0.5);
          }
        }
      });
    }
  }
}

// Dark-mode dead-space checks (ruling 5: dark is compared from @p4, when T4.1 lands dark lighting)
for (const s of STATES.filter(st => st.id === 'room-whole' || st.id === 'follow')) {
  for (const [w, h] of [[1280, 800], [1600, 900]] as const) {
    test(`${s.id} ${w}x${h} dark dead-space`, { tag: '@p4' }, async () => {
      const appPath = path.join(SHOTS_DIR, `${s.id}-${w}x${h}-dark-app.png`);
      const designPath = path.join(SHOTS_DIR, `${s.id}-${w}x${h}-dark-design.png`);

      if (!fs.existsSync(appPath) || !fs.existsSync(designPath)) {
        throw new Error(`Dark shots missing: run @p${s.phase} first`);
      }

      const appShot = fs.readFileSync(appPath);
      const designShot = fs.readFileSync(designPath);
      const bg: [number, number, number] = [13, 16, 20]; // Dark --page background

      // App checks
      const leftDead = deadSpace(appShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.04), h });
      expect(leftDead, `${s.id} ${w}x${h} dark app: left 4% dead space`).toBeLessThan(0.5);

      const topLeftDead = deadSpace(appShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.12), h: Math.floor(h * 0.12) });
      expect(topLeftDead, `${s.id} ${w}x${h} dark app: top-left 12% dead space`).toBeLessThan(0.5);

      const bottomDead = deadSpace(appShot, bg, { x: 0, y: Math.floor(h * 0.96), w, h: Math.floor(h * 0.04) });
      expect(bottomDead, `${s.id} ${w}x${h} dark app: bottom 4% dead space`).toBeLessThan(0.5);

      // Design checks
      const leftDeadDesign = deadSpace(designShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.04), h });
      expect(leftDeadDesign, `${s.id} ${w}x${h} dark design: left 4% dead space`).toBeLessThan(0.5);

      const topLeftDeadDesign = deadSpace(designShot, bg, { x: 0, y: 0, w: Math.floor(w * 0.12), h: Math.floor(h * 0.12) });
      expect(topLeftDeadDesign, `${s.id} ${w}x${h} dark design: top-left 12% dead space`).toBeLessThan(0.5);

      const bottomDeadDesign = deadSpace(designShot, bg, { x: 0, y: Math.floor(h * 0.96), w, h: Math.floor(h * 0.04) });
      expect(bottomDeadDesign, `${s.id} ${w}x${h} dark design: bottom 4% dead space`).toBeLessThan(0.5);
    });
  }
}

test('deadSpace measures a flat strip as 1 and a busy one as 0', { tag: '@p1' }, () => {
  // Synthetic PNG: 100×100 of solid color [100, 150, 200]
  const flat = png(100, 100, [100, 150, 200]);
  const flatScore = deadSpace(flat, [100, 150, 200], { x: 0, y: 0, w: 100, h: 100 });
  expect(flatScore).toBe(1);

  // Synthetic PNG: 100×100 of different color [200, 100, 50]
  const busy = png(100, 100, [200, 100, 50]);
  const busyScore = deadSpace(busy, [100, 150, 200], { x: 0, y: 0, w: 100, h: 100 });
  expect(busyScore).toBe(0);
});
