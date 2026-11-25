// Builds a main-process module with electron-vite's own main pipeline (its `?nodeWorker` plugin included) into a temp
// folder, and loads it: the only way to run a real Worker (runScan's, TranscriptSearch's) from a test.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'electron-vite';

const root = resolve(__dirname, '../..');

async function buildMain<T>(outDir: string, name: string, entry: string): Promise<T> {
  const config = join(outDir, 'electron.vite.config.mjs');
  const main = { build: { outDir: join(outDir, 'main'), rollupOptions: { input: { [name]: join(root, entry) } } } };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'package.json'), '{ "type": "module" }\n'); // the built files are ESM
  writeFileSync(config, `export default ${JSON.stringify({ main })};\n`);
  await build({ root, configFile: config, logLevel: 'error' });
  return import(/* @vite-ignore */ pathToFileURL(join(outDir, 'main', `${name}.js`)).href);
}

export const buildScan = (outDir: string) =>
  buildMain<typeof import('../../src/main/claude-settings/scan')>(outDir, 'scan', 'src/main/claude-settings/scan.ts');

export const buildTranscripts = (outDir: string) =>
  buildMain<typeof import('../../src/main/search/transcripts')>(outDir, 'transcripts', 'src/main/search/transcripts.ts');
