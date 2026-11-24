// settings.json (spec 5.4): only what the user changed, merged with defaults into the Settings tree.
// Read live; a broken file keeps the last good values with a notice. App writes re-read the file first
// and splice in just the keys they change, so a hand edit, comments and unknown keys all survive.

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ConfigProblem, DeepPartial, Settings } from '../../shared/types';
import { DEFAULT_SETTINGS } from '../../shared/defaults';
import { appState, deepMerge, type Repo } from '../store/repo';
import { parseJsonc, setTopLevelKey } from './jsonc';
import { configTextError, fits, fromFlat, valueAt, type SettingSpec } from './schema';

const DEBOUNCE_MS = 200;
const KEPT = 'Your last saved settings are still in use.';
const DEFAULTS = "Switchboard is using its default settings until it's fixed.";

type Parsed = { settings: Settings; problems: ConfigProblem[] } | { error: ConfigProblem };

export class SettingsStore {
  private settings: Settings;
  private issues: ConfigProblem[] = [];
  /** The text last read or written; null before the first read, or after one failed. */
  private text: string | null = null;
  /** Whether the file has ever read cleanly; until then a broken file means the defaults are in use. */
  private readGood = false;

  constructor(
    private readonly file: string,
    readonly specs: SettingSpec[],
    private readonly onChange: () => void
  ) {
    this.settings = fromFlat({}, specs).settings;
  }

  get(): Settings {
    return this.settings;
  }

  problems(): ConfigProblem[] {
    return this.issues;
  }

  /** Reads the file. False when its text is what was last read or written, so nothing changed. */
  load(): boolean {
    let text: string;
    try {
      text = this.read();
    } catch (e) {
      this.text = null;
      this.issues = [{ file: this.file, message: `${this.name()} can't be read: ${(e as Error).message}. ${this.kept()}` }];
      return true;
    }
    if (text === this.text) return false;
    this.apply(text, this.parse(text));
    return true;
  }

  /**
   * Writes the settings `patch` sets; app state in it is ignored. A value equal to its default, or null, removes the key.
   * A value of the wrong type is ignored for its key, as when reading: the patch comes over IPC unchecked.
   * Throws, without touching the file, when the file doesn't parse: problems() then says why.
   */
  update(patch: DeepPartial<Settings>): void {
    const touched = this.specs.filter((s) => {
      const v = valueAt(patch, s.id);
      return v === null || (v !== undefined && fits(s, v));
    });
    if (touched.length === 0) return;
    const text = this.read(); // fresh, so a hand edit since the last read is kept (Review Focus 1)
    const parsed = this.parse(text);
    if ('error' in parsed) {
      this.apply(text, parsed);
      throw new Error(parsed.error.message);
    }
    const next = deepMerge(parsed.settings, patch);
    let out = text;
    for (const s of touched) {
      const v = valueAt(next, s.id);
      out = setTopLevelKey(out, s.id, v === null || isDeepStrictEqual(v, s.default) ? undefined : v);
    }
    if (out !== text) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, out); // in place, not a rename: a symlinked settings.json stays a symlink
    }
    this.apply(out, this.parse(out));
  }

  /** The file's text as it is now; `{}` when there's none. */
  fileText(): string {
    return this.read() || '{\n}\n';
  }

  /**
   * Writes `text` as the whole file (All settings' JSON view), comments and all. Throws, writing nothing, when it
   * isn't JSONC holding an object; wrong types and unknown keys are written, and problems() warns about them.
   */
  write(text: string): void {
    const err = configTextError('settings', text);
    if (err) throw new Error(err);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, text); // in place, as update does
    this.apply(text, this.parse(text));
  }

  /** Reloads on outside changes and calls onChange; the app's own writes don't count. Returns a stop function. */
  watch(): () => void {
    return watchFile(this.file, () => {
      if (this.load()) this.onChange();
    });
  }

  private kept(): string {
    return this.readGood ? KEPT : DEFAULTS;
  }

  private name(): string {
    return path.basename(this.file);
  }

  /** The text, or '' when the file or its folder is missing: defaults apply, with no notice (Review Focus 2). */
  private read(): string {
    try {
      return fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw e;
    }
  }

  private parse(text: string): Parsed {
    const { value, errors } = parseJsonc(text);
    const [err] = errors;
    if (err) return { error: { file: this.file, line: err.line, message: `${this.name()} has an error on line ${err.line}: ${err.message}. ${this.kept()}` } };
    if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value)))
      return { error: { file: this.file, message: `${this.name()} should hold an object, such as { "notify.soundsOn": false }. ${this.kept()}` } };
    const { settings, warnings } = fromFlat((value ?? {}) as Record<string, unknown>, this.specs);
    return { settings, problems: warnings.map((w) => ({ file: this.file, message: `${this.name()}: ${w}` })) };
  }

  /** A broken file keeps the last good settings. */
  private apply(text: string, parsed: Parsed): void {
    this.text = text;
    if ('error' in parsed) {
      this.issues = [parsed.error];
    } else {
      this.settings = parsed.settings;
      this.readGood = true;
      this.issues = parsed.problems;
    }
  }
}

/** Calls `changed` DEBOUNCE_MS after the file (or its folder's view of it) changes. Returns a stop function. */
export function watchFile(file: string, changed: () => void): () => void {
  const dir = path.dirname(file);
  // ponytail: the folder is made here so it can be watched; if it's deleted while the app runs, changes go
  // unseen until the next start or app write. Watch the parent too if that matters.
  fs.mkdirSync(dir, { recursive: true });
  let timer: NodeJS.Timeout | undefined;
  const w = fs.watch(dir, (_event, name) => {
    if (name && name !== path.basename(file)) return;
    clearTimeout(timer);
    timer = setTimeout(changed, DEBOUNCE_MS);
  });
  w.on('error', () => {}); // the folder went away: see above
  return () => {
    clearTimeout(timer);
    w.close();
  };
}

/**
 * The one-time move of preferences from the database's settings row to settings.json (spec 5.4). The row is
 * backed up first, only values that differ from the defaults are written, and the row then keeps only app state.
 * If the write fails (it throws), the row is left as it was, so the next start tries again.
 */
export function movePreferences(repo: Repo, store: SettingsStore, backupFile: string): void {
  const blob = repo.settingsBlob();
  if (blob?.preferencesMoved) return;
  if (blob) {
    fs.writeFileSync(backupFile, JSON.stringify(blob, null, 2) + '\n', { mode: 0o600 });
    // Merged with the defaults as the old build read it, so a missing key means what it meant there.
    store.update(deepMerge(DEFAULT_SETTINGS, blob as DeepPartial<Settings>));
  }
  repo.setSettingsBlob({ ...appState(blob ?? {}), preferencesMoved: true });
}
