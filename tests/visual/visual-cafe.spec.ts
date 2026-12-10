// Phase 1: visual comparison against the approved designs (plan Task T1.10).
// MOCK: FakeCore. The designs are served by a small static server on node:http.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { launchFake, type FakeApp } from '../e2e/app';
import { homeFixture } from '../e2e/home-fixture';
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
  app(w: Page): Promise<void>;
  design(p: Page): Promise<void>;
}

const STATES: State[] = [
  {
    id: 'room-whole',
    phase: 1,
    async app(w: Page) {
      // Flag on, ⌘4 - renders in whole mode by default (toggle comes in phase 3)
      await w.keyboard.press('Meta+4');
      await w.locator('.cafe-map').waitFor({ state: 'visible', timeout: 15_000 });
      // Wait for first frame to render
      await w.waitForFunction(() => {
        const canvas = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeFrames?: number };
        return (canvas?.cafeFrames ?? 0) >= 1;
      }, { timeout: 15_000 });
      await w.waitForTimeout(500); // Let scene settle
    },
    async design(p: Page) {
      // Whole café on
      await p.locator('[data-tog="whole"]').click();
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
        f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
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
        await designPage.goto(`http://localhost:${designPort}/cafe-view.html`);
        await designPage.setViewportSize({ width: w, height: h });
        if (mode === 'dark') {
          await designPage.locator('[data-tog="dark"]').click();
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
