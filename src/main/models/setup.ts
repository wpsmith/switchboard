// The local model's setup (spec 6.4.1, Task G1): Ollama's state for the setup card and Settings → Model settings,
// the Hugging Face picker, and one pull at a time. Core serves it; Snapshot.modelSetup shows it.
import { totalmem } from 'node:os';
import type { HfModel, ModelSetup, RunResult, Settings } from '../../shared/types';
import { ggufQuants, HF_URL, searchGguf } from './hf';
import { recommendedModel } from '../../shared/defaults';
import { ollamaInstalled, ollamaSetup, OLLAMA_URL, pullModel } from './ollama';

const MODEL_NAME = /^[\w.\-/:]{1,200}$/;
const PROGRESS_MS = 250; // a pull streams many lines a second; the window needn't redraw for each
const DOWNLOAD_URL = 'https://ollama.com/download';

export interface LocalModelsDeps {
  /** The classifier settings in force. */
  cfg(): Settings['classifier'];
  /** True while the provider is chosen automatically: Ollama is checked whatever is in force, as it would be picked first. */
  probeAlways?: () => boolean;
  /** Makes `model` the classifier's model. */
  save(model: string): void;
  /** Runs a command on this Mac (`open`). */
  run(argv: string[]): Promise<RunResult>;
  ollamaUrl?: string;
  hfUrl?: string;
  installed?: () => boolean;
  /** This Mac's memory in bytes, for the suggested model. */
  memory?: () => number;
}

export class LocalModels {
  private setup: Omit<ModelSetup, 'pull'> | undefined;
  private pulling: ModelSetup['pull'];
  private abort: AbortController | undefined;
  private listeners: (() => void)[] = [];
  private shown = 0;

  constructor(private readonly deps: LocalModelsDeps) {}

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  /**
   * What Snapshot.modelSetup shows, once checked: for the local provider, and while the provider is chosen
   * automatically and nothing is available (off), so a first launch still says to set up Ollama and add a model.
   */
  view(): ModelSetup | undefined {
    const p = this.deps.cfg().provider, nothingYet = p === 'off' && !!this.deps.probeAlways?.();
    if ((p !== 'ollama' && !nothingYet) || !this.setup) return undefined;
    const recommended = recommendedModel((this.deps.memory ?? totalmem)());
    return { ...this.setup, recommended, ...(this.pulling && { pull: this.pulling }) };
  }

  /** Until a local model is ready, ask detection is rules only, and the app says so. */
  rulesOnly(): boolean {
    return this.deps.cfg().provider === 'ollama' && this.setup?.state !== 'ready';
  }

  /** What the last check found, whichever provider is in force; null before one ran (or while none was wanted). */
  probed(): ModelSetup['state'] | null {
    return this.setup?.state ?? null;
  }

  async check(): Promise<void> {
    const cfg = this.deps.cfg();
    const next = cfg.provider === 'ollama' || this.deps.probeAlways?.() ? await ollamaSetup(cfg.model, { baseUrl: this.deps.ollamaUrl, installed: this.deps.installed ?? (() => ollamaInstalled()) }) : undefined;
    if (JSON.stringify(next) === JSON.stringify(this.setup)) return;
    this.setup = next;
    this.emit();
  }

  /** Only ever on the user's click. */
  async open(what: 'app' | 'download'): Promise<void> {
    if (what !== 'app' && what !== 'download') throw new Error(`Can't open ${String(what)}`);
    const r = await this.deps.run(what === 'app' ? ['open', '-a', 'Ollama'] : ['open', DOWNLOAD_URL]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `open exited with ${r.code}`);
  }

  search(q: string): Promise<HfModel[]> {
    return searchGguf(String(q).trim(), this.deps.hfUrl ?? HF_URL);
  }

  quants(id: string): Promise<string[]> {
    return ggufQuants(String(id), this.deps.hfUrl ?? HF_URL);
  }

  /** Pulls `model`; when it finishes it becomes the model. A failed pull stays shown with its error; Cancel clears it. */
  async pull(model: string): Promise<void> {
    if (typeof model !== 'string' || !MODEL_NAME.test(model)) throw new Error('Not a model name');
    if (this.abort) throw new Error('A model is already downloading');
    const ac = (this.abort = new AbortController());
    this.pulling = { model, done: 0, total: 0 };
    this.emit();
    try {
      await pullModel(
        model,
        ({ done, total }) => {
          this.pulling = { model, done, total };
          if (Date.now() - this.shown >= PROGRESS_MS) this.emit();
        },
        { baseUrl: this.deps.ollamaUrl ?? OLLAMA_URL, signal: ac.signal }
      );
      this.pulling = undefined;
      this.deps.save(model);
    } catch (e) {
      this.pulling = ac.signal.aborted ? undefined : { model, done: this.pulling?.done ?? 0, total: this.pulling?.total ?? 0, error: e instanceof Error ? e.message : String(e) };
    } finally {
      this.abort = undefined;
      this.emit();
      await this.check().catch(() => {});
    }
  }

  async cancel(): Promise<void> {
    if (this.abort) this.abort.abort();
    else if (this.pulling) {
      this.pulling = undefined; // dismisses a failed pull
      this.emit();
    }
  }

  private emit(): void {
    this.shown = Date.now();
    for (const cb of this.listeners) cb();
  }
}
