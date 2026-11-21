// Hugging Face GGUF models (spec 6.4.1, Task G1): the public model search and file list, no account needed.
import type { HfModel } from '../../shared/types';

export const HF_URL = 'https://huggingface.co';
const ID = /^[\w.-]+\/[\w.-]+$/;
const TIMEOUT_MS = 10_000;

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  return res.json();
}

/** `GET /api/models?search=<q>&filter=gguf&sort=downloads&limit=20`. */
export async function searchGguf(q: string, base = HF_URL): Promise<HfModel[]> {
  const params = new URLSearchParams({ search: q, filter: 'gguf', sort: 'downloads', limit: '20' });
  const found = await getJson(`${base}/api/models?${params}`);
  if (!Array.isArray(found)) return [];
  return found
    .filter((m) => typeof m?.id === 'string' && ID.test(m.id))
    .map((m) => ({ id: m.id, downloads: Number(m.downloads) || 0 }));
}

/**
 * The quantizations in GGUF file names, as Ollama's `hf.co/<id>:<quant>` takes them: `Qwen3-4B-Q4_K_M.gguf` is
 * Q4_K_M, `BF16/x-BF16-00001-of-00002.gguf` is BF16, unsloth's `x-UD-Q4_K_XL.gguf` is UD-Q4_K_XL. Projector, imatrix
 * and MTP files aren't models.
 */
export function quantsFromFiles(files: string[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const name = f.split('/').pop()!;
    if (!/\.gguf$/i.test(name) || /^(mmproj|imatrix|mtp)/i.test(name)) continue;
    const stem = name.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '');
    const q = stem.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d[A-Z0-9_]*|BF16|F16|F32))$/i)?.[1].toUpperCase();
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

/** `GET /api/models/<id>`: its quantizations, from the `.gguf` files it lists. */
export async function ggufQuants(id: string, base = HF_URL): Promise<string[]> {
  if (!ID.test(id)) throw new Error(`Not a Hugging Face model id: ${id}`);
  const m = await getJson(`${base}/api/models/${id}`);
  const files: unknown[] = Array.isArray(m?.siblings) ? m.siblings.map((s: any) => s?.rfilename) : [];
  return quantsFromFiles(files.filter((f): f is string => typeof f === 'string'));
}

/** Q4_K_M when there is one (or a variant such as UD-Q4_K_M), else the first. */
export const defaultQuant = (quants: string[]): string | undefined =>
  quants.find((q) => q === 'Q4_K_M') ?? quants.find((q) => q.endsWith('-Q4_K_M')) ?? quants[0];
