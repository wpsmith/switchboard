// Ollama through its REST API, no CLI needed (spec 6.4.1, Task G1): where it stands, and pulling a model.
// The app never installs or starts Ollama itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelSetup } from '../../shared/types';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
const CHECK_MS = 2_000;

/** Ollama.app in /Applications (or ~/Applications), or `ollama` on the PATH (the login shell's, in the installed app). */
export function ollamaInstalled(pathEnv = process.env.PATH ?? '', exists: (p: string) => boolean = fs.existsSync): boolean {
  const apps = ['/Applications/Ollama.app', path.join(os.homedir(), 'Applications/Ollama.app')];
  return apps.some(exists) || pathEnv.split(':').some((dir) => dir && exists(path.join(dir, 'ollama')));
}

/** Ollama's names: a bare name means `:latest`, and case doesn't matter. */
export function sameModel(a: string, b: string): boolean {
  const norm = (n: string) => (/:[^/]*$/.test(n) ? n : `${n}:latest`).toLowerCase();
  return norm(a) === norm(b);
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(CHECK_MS) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

/**
 * Not installed, not running (`GET /api/version` fails), running without `model` in `GET /api/tags`, or ready.
 * Running counts as installed, wherever it was installed.
 */
export async function ollamaSetup(
  model: string | undefined,
  o: { baseUrl?: string; installed?: () => boolean } = {}
): Promise<Omit<ModelSetup, 'pull'>> {
  const base = o.baseUrl ?? OLLAMA_URL;
  const up = await getJson(`${base}/api/version`).then(() => true, () => false);
  if (!up) return { state: (o.installed ?? ollamaInstalled)() ? 'not-running' : 'not-installed', models: [] };
  const tags = await getJson(`${base}/api/tags`).catch(() => null);
  const models: string[] = Array.isArray(tags?.models) ? tags.models.map((m: any) => m?.name).filter((n: unknown) => typeof n === 'string') : [];
  return { state: model && models.some((n) => sameModel(n, model)) ? 'ready' : 'no-model', models };
}

/**
 * `POST /api/pull {"model": name, "stream": true}`, reporting bytes done of total summed over the layers.
 * Resolves on "success"; rejects on an error line, a stream that ends early, or `signal` (Cancel).
 */
export async function pullModel(
  name: string,
  onProgress: (p: { done: number; total: number; status: string }) => void,
  o: { baseUrl?: string; signal?: AbortSignal } = {}
): Promise<void> {
  const res = await fetch(`${o.baseUrl ?? OLLAMA_URL}/api/pull`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name, stream: true }),
    signal: o.signal
  });
  if (!res.ok || !res.body) throw new Error(`Ollama answered ${res.status}`);
  const layers = new Map<string, { total: number; completed: number }>();
  const decoder = new TextDecoder();
  let buf = '';
  const line = (text: string): boolean => {
    if (!text.trim()) return false;
    const m = JSON.parse(text);
    if (m.error) throw new Error(String(m.error));
    if (typeof m.digest === 'string' && Number.isFinite(m.total)) layers.set(m.digest, { total: m.total, completed: Number(m.completed) || 0 });
    let done = 0, total = 0;
    for (const l of layers.values()) (done += l.completed), (total += l.total);
    onProgress({ done, total, status: String(m.status ?? '') });
    return m.status === 'success';
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const text = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line(text)) return;
    }
  }
  if (line(buf)) return;
  throw new Error('The download stopped before it finished');
}
