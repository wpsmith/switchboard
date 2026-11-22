// Builds scan.ts with electron-vite's own main pipeline (its `?nodeWorker` plugin included) into a temp folder, and
// loads it: the only way to run runScan's real Worker before Task 7 puts scan.ts into out/main.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'electron-vite';

export async function buildScan(outDir: string): Promise<typeof import('../../src/main/claude-settings/scan')> {
  const root = resolve(__dirname, '../..');
  const config = join(outDir, 'electron.vite.config.mjs');
  const main = { build: { outDir: join(outDir, 'main'), rollupOptions: { input: { scan: join(root, 'src/main/claude-settings/scan.ts') } } } };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'package.json'), '{ "type": "module" }\n'); // the built files are ESM
  writeFileSync(config, `export default ${JSON.stringify({ main })};\n`);
  await build({ root, configFile: config, logLevel: 'error' });
  return import(/* @vite-ignore */ pathToFileURL(join(outDir, 'main', 'scan.js')).href);
}
