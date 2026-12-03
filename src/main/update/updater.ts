import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, Snapshot } from '../../shared/types';
import { downloadUpdate, findRelease, type Arch, type Http } from './check';
import { runInstall } from './install';

export type InstallWhen = 'now' | 'quit' | 'later';

export interface UpdaterDeps {
  /** Runs ditto and plutil on the download. */
  runner: CommandRunner;
  slug: string;
  /** The running version, app.getVersion(). */
  current: string;
  dataDir: string;
  /** The running bundle, which the update replaces. */
  bundle: string;
  pid: number;
  /** Quits the app, for Restart now. */
  quit(): void;
  /** Which build to download (check.ts updateArch); arm64 by default. */
  arch?: Arch;
  /** GitHub's API and fetch; tests point them at a local server. */
  http?: Http;
}

/**
 * Checks for, downloads and installs updates from the public repo's GitHub releases over HTTPS, with no login or token (spec 6.12).
 * What it found is in state(), for the Snapshot; onChange fires when that changes.
 */
export class Updater {
  private ready: { version: string; app: string } | null = null;
  private hidden = false;
  private onQuit = false;
  private installed = false;
  private problem: string | undefined;
  private checking: Promise<void> | null = null;
  private listeners: (() => void)[] = [];

  constructor(private readonly deps: UpdaterDeps) {}

  state(): Pick<Snapshot, 'update' | 'updateProblem'> {
    return {
      ...(this.ready && !this.hidden && { update: { version: this.ready.version, state: this.onQuit ? ('on-quit' as const) : ('ready' as const) } }),
      ...(this.problem && { updateProblem: this.problem })
    };
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  /** One check at a time; a second call while one runs waits for it. Never rejects. */
  check(): Promise<void> {
    this.checking ??= this.run().finally(() => (this.checking = null));
    return this.checking;
  }

  install(when: InstallWhen): void {
    if (!this.ready || this.installed) return;
    if (when === 'later') this.hidden = true;
    else if (when === 'quit') this.onQuit = true;
    else if (when === 'now') {
      this.swap(true);
      this.deps.quit();
    } else return;
    this.changed();
  }

  /** From will-quit: installs an update the user chose to install when quitting. */
  installOnQuit(): void {
    if (this.ready && this.onQuit && !this.installed) this.swap(false);
  }

  private swap(reopen: boolean): void {
    this.installed = true;
    runInstall({ dataDir: this.deps.dataDir, pid: this.deps.pid, app: this.deps.bundle, next: this.ready!.app, reopen });
  }

  private async run(): Promise<void> {
    const { runner, slug, current, dataDir, arch, http } = this.deps;
    try {
      const found = await findRelease(slug, current, arch, http);
      if (found.kind === 'problem') return this.fail(found.problem);
      if (found.kind === 'newer' && found.version !== this.ready?.version) {
        const got = await downloadUpdate(runner, found.url, found.version, path.join(dataDir, 'updates', found.version), arch, http);
        if ('problem' in got) return this.fail(got.problem);
        this.ready = { version: found.version, app: got.app };
        this.onQuit = false;
      }
      this.problem = undefined;
      this.hidden = false; // Later lasts until the next check
      this.prune();
    } catch (e) {
      return this.fail(`Couldn't check for updates: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.changed();
  }

  /** Deletes downloaded versions other than the one on offer: older ones, and the one already installed. */
  private prune(): void {
    const dir = path.join(this.deps.dataDir, 'updates');
    for (const v of fs.existsSync(dir) ? fs.readdirSync(dir) : [])
      if (/^\d+\.\d+\.\d+$/.test(v) && v !== this.ready?.version) fs.rmSync(path.join(dir, v), { recursive: true, force: true });
  }

  private fail(problem: string): void {
    this.problem = problem;
    this.changed();
  }

  private changed(): void {
    for (const cb of this.listeners) cb();
  }
}
