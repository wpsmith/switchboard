// Builds build/icon.icns and build/icon.png from build/icon.svg and build/icon-small.svg.
// Run: node scripts/make-icon.mjs [iconset-dir]. Needs Playwright's Chromium and macOS iconutil.
// CHROMIUM=/path/to/chrome-headless-shell uses another Chromium when Playwright's own build isn't downloaded.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const build = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'build');
const iconset = process.argv[2] ?? path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-icon-')), 'icon.iconset');
fs.mkdirSync(iconset, { recursive: true });
const svg = (name) => fs.readFileSync(path.join(build, name), 'utf8');
const master = svg('icon.svg');
const small = svg('icon-small.svg');

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const page = await browser.newPage();
async function render(source, px, out) {
  await page.setViewportSize({ width: px, height: px });
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${px}px;height:${px}px}</style>${source}`);
  await page.screenshot({ path: out, omitBackground: true });
}
for (const size of [16, 32, 128, 256, 512]) {
  const source = size <= 32 ? small : master;
  await render(source, size, path.join(iconset, `icon_${size}x${size}.png`));
  await render(source, size * 2, path.join(iconset, `icon_${size}x${size}@2x.png`));
}
await render(master, 512, path.join(build, 'icon.png'));
await browser.close();

execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(build, 'icon.icns')]);
console.log(`iconset: ${iconset}\nwrote build/icon.icns, build/icon.png`);
