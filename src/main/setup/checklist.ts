// Setup's checklist (setup spec 3.8): each row's state from detection, sources and installers, and its one action.
// Like LocalModels: view() is what Snapshot.setup shows, onChange tells Core. Nothing changes without act().
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandRunner, SetupId, SetupRow, SetupState, Settings } from '../../shared/types';
import { recommendedModel, sameModel } from '../../shared/defaults';
import { SCRIPT } from '../cli/install';
import type { HookSetup } from '../hooks/install-flow';
import type { LocalModels } from '../models/setup';
import { ollamaInstalled, OLLAMA_URL } from '../models/ollama';
import { appInstalled, openWindowCommand, pickApp } from '../notify/terminal';
import { CLAUDE_MISSING, detect, ghAuth, HERDR_TOO_OLD, newer, tooOld, which } from './detect';
import { accountShell, addPathLine, PATH_LINE, rcFile, toolDir } from './folder';
import { loginShell } from '../login-path';
import { awsHome, installAws, installGh, installHerdr, installOllama, installTmux, type InstallContext, type Installed, type OnProgress } from './install';
import { PROFILE, profiles } from '../aws/cli';
import { howTo, isManaged } from './managed';
import { PINS } from './pins';
import { awsSource, claudeLatest, ghSource, herdrSource, modelLatest, ollamaSource, tmuxSource, type Source, type SourceOptions } from './sources';

export const SETUP_IDS: readonly SetupId[] = ['path', 'claude', 'hook', 'tmux', 'herdr', 'gh', 'ghAuth', 'ollama', 'model', 'aws', 'awsAuth', 'cli'];

type Downloaded = 'tmux' | 'herdr' | 'gh' | 'ollama' | 'aws';
type Installer = (ctx: InstallContext, source: Source, signal: AbortSignal, onProgress: OnProgress) => Promise<Installed>;
export type Spawn = (cmd: string, args: string[]) => ChildProcessWithoutNullStreams;

const INSTALLERS: Record<Downloaded, Installer> = { tmux: installTmux, herdr: installHerdr, gh: installGh, ollama: installOllama, aws: installAws };
const SOURCES: Record<Downloaded, (o: SourceOptions) => Promise<Source>> = { tmux: async () => tmuxSource(), herdr: herdrSource, gh: ghSource, ollama: ollamaSource, aws: awsSource };
const LOOKUP_MS = 6 * 3_600_000;
const OLLAMA_MS = 2_000;
const RUN_MS = 15_000;
const CODE = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/;
const NEEDS_FOLDER = 'Needs the command folder first';
/** What each download is checked by, and its host, for the row's plan and Details (setup spec 4: shown before the click). */
const HOW: Record<Downloaded, { from: string; manifest?: string; checks: string; checked: string }> = {
  tmux: { from: 'github.com/tmux/tmux-builds', checks: 'Checks it against the SHA-256 built into Switchboard.', checked: 'The SHA-256 built into Switchboard. tmux builds are ad-hoc signed, so the checksum is the whole check.' },
  herdr: { from: 'herdr.dev and GitHub', manifest: 'https://herdr.dev/latest.json', checks: 'Checks its SHA-256, which herdr.dev and GitHub must agree on.', checked: "SHA-256 from herdr.dev's latest.json, which must match GitHub's. herdr is ad-hoc signed only, so the checksum is the whole check." },
  gh: { from: 'github.com/cli/cli', manifest: 'https://api.github.com/repos/cli/cli/releases/latest', checks: "Checks its SHA-256, GitHub's signature and Apple's notarization.", checked: 'SHA-256 from the release\'s checksums.txt; signed by GitHub (Team ID VEKTX9H2N7); notarized by Apple.' },
  aws: { from: 'awscli.amazonaws.com', manifest: 'https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst', checks: "Checks AWS's signature and Apple's notarization.", checked: 'pkgutil --check-signature: Developer ID Installer, Team ID 94KV3E626L, notarized; then spctl -t install. AWS publishes no checksum for the pkg.' },
  ollama: { from: 'github.com/ollama/ollama', manifest: 'https://api.github.com/repos/ollama/ollama/releases/latest', checks: "Checks its SHA-256, Ollama's signature and Apple's notarization.", checked: "SHA-256 from the release's sha256sum.txt; signed by Ollama (Team ID 3MU9H2V9Y9); notarized by Apple." }
};
// Claude Code's automatic update: at most 3 tries a version, waiting 1 h then 6 h after a failure; 10 min each at most.
const BACKOFF = [3_600_000, 6 * 3_600_000];
const AUTO_TRIES = 3;
const UPDATE_MS = 10 * 60_000;
const UPDATING = '(^|/)claude (update|install)( |$)'; // pgrep -f: one already running, ours or the user's
type AutoRecord = { ok?: boolean; said?: string; fails: number; next: number };
const lastLine = (t: string) => t.trim().split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';

const ENV_MARK = '@@switchboard-env@@'; // what comes before it is an rc file's greeting
const LOGIN_MS = 15_000;

/** What a new login shell of `shell` has: its PATH, and ZDOTDIR (where zsh's .zshrc is). Null when it doesn't answer. */
async function loginEnv(shell: string): Promise<{ PATH: string; ZDOTDIR?: string } | null> {
  const r = await loginShell(shell, `printf '\\n%s\\n%s\\n%s' ${ENV_MARK} "$ZDOTDIR" "$PATH"`, [], process.env, LOGIN_MS);
  const at = r?.code === 0 ? r.out.lastIndexOf(ENV_MARK) : -1;
  if (at < 0) return null;
  const [, zdotdir = '', PATH = ''] = r!.out.slice(at).split('\n');
  return { PATH, ...(zdotdir && { ZDOTDIR: zdotdir }) };
}

const mb = (n: number) => `${n >= 1e7 ? Math.round(n / 1e6) : (n / 1e6).toFixed(1)} MB`;

export interface SetupDeps {
  runner: CommandRunner;
  /** managed.json's folder (app-paths dataDir). */
  dataDir: string;
  cacheDir: string;
  /** app-paths cliBinDirs: where tools may go (folder.ts). */
  binDirs: string[];
  home: string;
  shell: string;
  /** The updater's repo, which ghAuth checks gh can see; null in a dev run. */
  slug: string | null;
  /** macOS's major version. */
  macos: number;
  settings(): Pick<Settings, 'setup' | 'terminal' | 'classifier'>;
  models: Pick<LocalModels, 'onChange' | 'view' | 'pull' | 'cancel' | 'open'>;
  hook: Pick<HookSetup, 'hookPlan' | 'hookApply'>;
  /** The running bundle (null in a dev run), Core's install of the command, and its note. */
  cli: { bundle: string | null; install(): Promise<void>; note?(): string | undefined };
  /** Main's environment: the Command folder row puts ~/.local/bin on its PATH. */
  env?: NodeJS.ProcessEnv;
  /** Tests: a stub fetch (also for Ollama), fixture bases and their origin. */
  sources?: SourceOptions;
  ollamaUrl?: string;
  installed?: () => boolean;
  appInstalled?: (app: 'iterm' | 'ghostty') => boolean;
  spawn?: Spawn;
  installers?: Partial<Record<Downloaded, Installer>>;
  now?: () => number;
  /** This Mac's memory in bytes, which picks the suggested model (default os.totalmem). */
  memory?: () => number;
  log?: (e: unknown) => void;
  /** The account whose login shell dscl reads (default: this process's user). */
  user?: string;
  /** The AWS profiles in use (aws spec 4): each enabled machine's and Bedrock's, with who uses it. */
  awsProfiles?: () => { profile: string; who: string }[];
  /** Tests: what a new login shell has, instead of starting one. */
  loginEnv?: (shell: string) => Promise<{ PATH: string; ZDOTDIR?: string } | null>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Setup {
  private checked: SetupRow[] | undefined;
  private checkedAt: number | null = null;
  /** Latest versions by tool, and `model:<name>` digests; tmux's is the pin, never looked up. */
  private latest: Record<string, string> = { tmux: PINS.tmux.version };
  /** The last lookup's sources, so a row can say exactly what Install would download. */
  private found: Partial<Record<Downloaded, Source>> = { tmux: tmuxSource() };
  private busy = new Map<SetupId, { ac: AbortController; row: SetupRow }>();
  private failed = new Map<SetupId, string>();
  private logged = new Set<string>();
  private listeners: (() => void)[] = [];
  private shown = '';
  /** The login shell and its ZDOTDIR, read once. ponytail: a shell changed while the app runs counts from its next start. */
  /** What the last automatic Claude Code update said: the sidebar's note, and the row's for the version it left. */
  private notice: string | undefined;
  private claudeSaid: { version: string; text: string } | undefined;
  private autoRunning = false;
  private shellInfo: Promise<{ shell: string; zdotdir?: string }> | undefined;
  /** The AWS profile the AWS sign-in row's Set up creates. */
  private awsMissing: string | undefined;

  constructor(private readonly deps: SetupDeps) {
    deps.models.onChange(() => {
      const p = deps.models.view()?.pull;
      if (this.busy.has('model') && p) this.set('model', { progress: { done: p.done, total: p.total, step: 'download' } });
    });
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  view(): SetupState | undefined {
    if (!this.checked) return undefined;
    const rows = this.checked.map((r) => {
      const err = this.failed.get(r.id);
      return this.busy.get(r.id)?.row ?? (err === undefined ? r : { ...r, state: 'failed' as const, error: err });
    });
    return { rows, updates: rows.filter((r) => r.state === 'update' && r.action).length, checkedAt: this.checkedAt, ...(this.notice && { notice: this.notice }) };
  }

  /** Every row's local check, in parallel; the latest versions too when asked, or when the last lookup is over 6 h old. */
  async check(o: { latest?: boolean } = {}): Promise<void> {
    const s = this.deps.settings(), now = (this.deps.now ?? Date.now)();
    const stale = this.checkedAt !== null && now - this.checkedAt >= LOOKUP_MS; // main makes the first lookup (index.ts)
    const lookup = o.latest === true || (s.setup.checkUpdates && stale) ? this.lookup(s.classifier.model, now) : Promise.resolve();
    const rows = await this.rows(lookup, s.classifier.model);
    for (const r of rows) if (r.state === 'done') this.failed.delete(r.id); // fixed meanwhile
    this.checked = rows;
    this.emit();
    void this.autoUpdate().catch((e) => this.report('claude update', e));
  }

  /** <dataDir>/setup/claude-auto.json: each version's tries, so a restart doesn't run `claude update` again for it. */
  private get autoFile(): string {
    return path.join(this.deps.dataDir, 'setup/claude-auto.json');
  }

  private autoRecords(): Record<string, AutoRecord> {
    try {
      return JSON.parse(fs.readFileSync(this.autoFile, 'utf8'));
    } catch {
      return {};
    }
  }

  /**
   * setup.autoUpdateClaude: Claude Code's own `claude update`, in the background, when the row says a newer one is
   * out. Once a version (exit 0 counts even when its channel keeps it older), backing off after a failure, never while
   * one is running already. The row and the sidebar's note say what it did.
   */
  private async autoUpdate(): Promise<void> {
    const d = this.deps, row = this.checked?.find((r) => r.id === 'claude');
    if (!d.settings().setup.autoUpdateClaude || row?.state !== 'update' || !row.latest || !row.path || this.autoRunning || this.busy.has('claude')) return;
    const v = row.latest, all = this.autoRecords(), rec = all[v] ?? { fails: 0, next: 0 }, now = (d.now ?? Date.now)();
    if (rec.ok || rec.fails >= AUTO_TRIES || now < rec.next) return;
    this.autoRunning = true;
    try {
      if ((await d.runner.run(['pgrep', '-f', UPDATING], { timeoutMs: 5_000 })).code === 0) return;
      this.busy.set('claude', { ac: new AbortController(), row: { ...row, state: 'busy', note: `Updating Claude Code to ${v}…` } });
      this.emit();
      const r = await d.runner.run([row.path, 'update'], { timeoutMs: UPDATE_MS });
      if (r.code === 0) {
        const said = lastLine(r.stdout) || lastLine(r.stderr), after = (await detect(d.runner, 'claude', this.env.PATH))?.version;
        all[v] = { ok: true, fails: rec.fails, next: 0, ...(said && { said }) };
        const text = after && !newer(after, v) ? `Updated Claude Code to ${after}.` : said || `Claude Code stayed at ${after ?? row.version}.`;
        if (after) this.claudeSaid = { version: after, text };
        this.notice = text;
      } else {
        const fails = rec.fails + 1;
        all[v] = { fails, next: now + (BACKOFF[fails - 1] ?? 0) };
        this.notice = `Couldn't update Claude Code to ${v}: ${lastLine(r.stderr) || lastLine(r.stdout) || `it exited with ${r.code}`}`;
        this.failed.set('claude', this.notice);
      }
      fs.mkdirSync(path.dirname(this.autoFile), { recursive: true });
      fs.writeFileSync(`${this.autoFile}.tmp`, JSON.stringify(all, null, 2));
      fs.renameSync(`${this.autoFile}.tmp`, this.autoFile);
      this.busy.delete('claude');
      this.autoRunning = false;
      await this.check(); // its new version; this record keeps the next check from running it again
    } finally {
      this.busy.delete('claude');
      this.autoRunning = false;
    }
  }

  /** The row's action, once at a time. Rejects with the reason the row shows; a cancel isn't a failure. */
  async act(id: SetupId): Promise<void> {
    const row = this.checked?.find((r) => r.id === valid(id));
    if (!row?.action || this.busy.has(id)) return;
    const ac = new AbortController();
    this.failed.delete(id);
    const { progress: _, error: __, ...rest } = row;
    this.busy.set(id, { ac, row: { ...rest, state: 'busy' } });
    this.emit();
    try {
      await this.run(row, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) return;
      this.failed.set(id, message(e));
      throw new Error(message(e));
    } finally {
      this.busy.delete(id);
      await this.check().catch((e) => this.report('check', e));
    }
  }

  /** Stops a download (the installer removes its scratch folder), gh's sign-in, or the model pull. */
  async cancel(id: SetupId): Promise<void> {
    this.busy.get(valid(id))?.ac.abort();
  }

  /** The account record's login shell (a GUI app's $SHELL can be stale), else deps.shell; and zsh's ZDOTDIR. */
  private shell(): Promise<{ shell: string; zdotdir?: string }> {
    return (this.shellInfo ??= (async () => {
      const d = this.deps;
      const shell = (await accountShell(d.runner, d.user ?? os.userInfo().username).catch(() => null)) ?? d.shell;
      const zdotdir = path.basename(shell) === 'zsh' ? (await (d.loginEnv ?? loginEnv)(shell).catch(() => null))?.ZDOTDIR : undefined;
      return { shell, ...(zdotdir && { zdotdir }) };
    })());
  }

  private get env(): NodeJS.ProcessEnv {
    return this.deps.env ?? process.env;
  }

  private async rows(lookup: Promise<void>, model: string | undefined): Promise<SetupRow[]> {
    const pathEnv = this.env.PATH ?? '', dir = toolDir(this.deps.binDirs, pathEnv);
    const [claude, hook, tmux, herdr, gh, ollama, aws] = await Promise.all([
      this.claude(pathEnv, lookup), this.hook(), this.tool('tmux', dir, pathEnv, lookup), this.tool('herdr', dir, pathEnv, lookup), this.tool('gh', dir, pathEnv, lookup), this.ollama(lookup),
      this.tool('aws', dir, pathEnv, lookup)
    ]);
    const auth: SetupRow = gh.path ? { id: 'ghAuth', ...(await ghAuth(this.deps.runner, this.deps.slug, gh.path)) } : { id: 'ghAuth', state: 'blocked', note: 'Needs gh first' };
    const sh = dir ? null : await this.shell(), rc = sh && rcFile(sh.shell, this.deps.home, sh.zdotdir);
    const pathRow: SetupRow[] = !sh
      ? []
      : [rc
          ? { id: 'path', state: 'missing', action: 'install', note: `Adds \`${rc.line}\` to ${rc.file}.` }
          : { id: 'path', state: 'you', note: `Add \`${PATH_LINE}\` to the file ${path.basename(sh.shell)} reads when it starts, then open a new Terminal window.` }];
    // The hook goes in Claude Code's settings: nothing reads it until Claude Code is installed.
    const hookRow: SetupRow = claude.state === 'missing' ? { id: 'hook', state: 'blocked', note: 'Needs Claude Code first' } : hook;
    return [...pathRow, claude, hookRow, tmux, herdr, gh, auth, ollama.row, await this.model(ollama, model, lookup), aws, ...(await this.awsAuth(aws)), this.cli(pathEnv)];
  }

  private async claude(pathEnv: string, lookup: Promise<void>): Promise<SetupRow> {
    const found = await detect(this.deps.runner, 'claude', pathEnv);
    if (!found) return { id: 'claude', ...CLAUDE_MISSING };
    await lookup;
    const row: SetupRow = { id: 'claude', state: 'done', path: found.path, ...(found.version && { version: found.version }) };
    const latest = this.latest.claude, said = this.claudeSaid?.version === found.version ? this.claudeSaid.text : undefined;
    if (!(found.version && latest && newer(found.version, latest))) return said ? { ...row, note: said } : row;
    const rec = this.autoRecords()[latest];
    // `claude update` exited 0 for this version and left it older: Claude Code's own channel says it's current.
    if (rec?.ok) return { ...row, note: said ?? rec.said ?? `Claude Code's own update keeps it at ${found.version}.` };
    return { ...row, state: 'update', latest, action: 'terminal', note: 'Runs `claude update` in a Terminal window.' };
  }

  private async hook(): Promise<SetupRow> {
    try {
      const p = await this.deps.hook.hookPlan();
      const details: [string, string][] = [['Settings', p.settingsPath], ...(p.needed ? [['Change', p.diff] as [string, string]] : [])];
      if (!p.needed) return { id: 'hook', state: 'done', details };
      return p.update ? { id: 'hook', state: 'update', action: 'repair', details } : { id: 'hook', state: 'missing', action: 'install', details };
    } catch (e) {
      return { id: 'hook', state: 'failed', error: message(e) }; // settings.json unreadable
    }
  }

  /**
   * AWS sign-in (aws spec 4.2), only while a machine or Bedrock names a profile: each must be in
   * `aws configure list-profiles`; Set up creates the first missing one. Nothing under ~/.aws is read here.
   */
  private async awsAuth(aws: SetupRow): Promise<SetupRow[]> {
    const used = (this.deps.awsProfiles?.() ?? []).filter((u) => PROFILE.test(u.profile));
    this.awsMissing = undefined;
    if (!used.length) return [];
    if (!aws.path) return [{ id: 'awsAuth', state: 'blocked', note: 'Needs the AWS CLI first' }];
    const have = await profiles(this.deps.runner, aws.path);
    if (!have) return [{ id: 'awsAuth', state: 'failed', error: "Couldn't list the AWS profiles: `aws configure list-profiles` failed." }];
    const miss = used.find((u) => !have.includes(u.profile));
    if (!miss) return [{ id: 'awsAuth', state: 'done', version: [...new Set(used.map((u) => u.profile))].join(', ') }];
    this.awsMissing = miss.profile;
    const cmd = `aws configure sso --profile ${miss.profile}`;
    return [{ id: 'awsAuth', state: 'missing', action: 'terminal', note: `${miss.who} uses the profile \`${miss.profile}\`, which doesn't exist yet. Set up opens Terminal running \`${cmd}\`.` }];
  }

  /** gh, herdr, tmux, aws: Install where Setup can put it; Update only for its own copy, else how the user updates theirs. */
  private async tool(tool: 'tmux' | 'herdr' | 'gh' | 'aws', dir: string | null, pathEnv: string, lookup: Promise<void>): Promise<SetupRow> {
    const found = await detect(this.deps.runner, tool, pathEnv);
    if (!found) {
      if (tool === 'tmux' && this.deps.macos < PINS.tmux.minMacos) return { id: tool, state: 'blocked', note: `Needs macOS ${PINS.tmux.minMacos}` };
      if (!dir) return { id: tool, state: 'blocked', note: NEEDS_FOLDER };
      await lookup; // its plan names the file a lookup found
      return { id: tool, state: 'missing', action: 'install', ...this.plan(tool, dir) };
    }
    const [managed] = await Promise.all([this.managed(tool, found.path), lookup]);
    const v = found.version, latest = this.latest[tool];
    const row: SetupRow = { id: tool, state: 'done', path: found.path, managed, ...(v && { version: v }) };
    const old = !!v && tooOld(tool, v), later = !!v && !!latest && newer(v, latest);
    if (!old && !later) return row;
    const why = old ? HERDR_TOO_OLD : undefined;
    if (!managed) return { ...row, state: 'update', ...(later && { latest }), note: [why, howTo(tool, found.path)].filter(Boolean).join(' ') };
    const plan = this.plan(tool, path.dirname(found.path));
    return { ...row, state: 'update', ...(later && { latest }), action: 'update', ...plan, note: [why, plan.note].filter(Boolean).join(' ') };
  }

  /** Setup's own copy: the file itself, or for the AWS CLI, a link into ~/.local/share/aws-cli (aws spec 4.1). */
  private async managed(tool: 'tmux' | 'herdr' | 'gh' | 'aws', found: string): Promise<boolean> {
    if (tool !== 'aws') return isManaged(this.deps.dataDir, tool, found);
    const real = path.join(awsHome(this.deps.home), 'aws'), resolve = (p: string) => fs.promises.realpath(p).catch(() => null);
    const [a, b] = await Promise.all([resolve(found), resolve(real)]);
    return !!a && a === b && isManaged(this.deps.dataDir, 'aws', real);
  }

  /** Ollama's own API: running (its version), installed but not running, or not there. Setup never starts it. */
  private async ollama(lookup: Promise<void>): Promise<{ row: SetupRow; tags: { name: string; digest?: string }[] | null }> {
    const get = async (p: string): Promise<any> => {
      const r = await (this.deps.sources?.fetch ?? fetch)(`${this.deps.ollamaUrl ?? OLLAMA_URL}${p}`, { signal: AbortSignal.timeout(OLLAMA_MS) });
      if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
      return r.json();
    };
    const v = await get('/api/version').catch(() => null);
    if (!v) {
      await lookup;
      const there = (this.deps.installed ?? (() => ollamaInstalled(this.env.PATH)))();
      return { row: there ? { id: 'ollama', state: 'you', action: 'open', note: 'Installed, but not running.' } : { id: 'ollama', state: 'missing', action: 'install', ...this.plan('ollama', null) }, tags: null };
    }
    const [tags] = await Promise.all([get('/api/tags').then((t) => (Array.isArray(t?.models) ? t.models : []), () => []), lookup]);
    const version = typeof v.version === 'string' ? v.version : undefined, latest = this.latest.ollama;
    const row: SetupRow = { id: 'ollama', state: 'done', ...(version && { version }) };
    return {
      row: version && latest && newer(version, latest) ? { ...row, state: 'update', latest, action: 'open', note: 'Ollama updates itself: choose Restart to Update in its menu bar icon.' } : row,
      tags
    };
  }

  /** The model in force: Download until Ollama has it; Update when the registry's digest differs (library models only). */
  private async model(ollama: { tags: { name: string; digest?: string }[] | null }, model: string | undefined, lookup: Promise<void>): Promise<SetupRow> {
    if (!ollama.tags) return { id: 'model', state: 'blocked', note: 'Needs Ollama running' };
    const tag = model ? ollama.tags.find((t) => typeof t?.name === 'string' && sameModel(t.name, model)) : undefined;
    if (!model || !tag) return { id: 'model', state: 'missing', action: 'install', note: `Downloads ${model ?? recommendedModel((this.deps.memory ?? os.totalmem)()).model}.` };
    await lookup;
    const latest = this.latest[`model:${model}`], row: SetupRow = { id: 'model', state: 'done', version: model };
    // A digest isn't a version: the note says so, and Details has both.
    return latest && tag.digest && latest !== tag.digest
      ? { ...row, state: 'update', action: 'update', note: `Ollama's registry has a newer ${model}.`, details: [['Yours', tag.digest], ['Latest', latest]] }
      : row;
  }

  /** The `switchboard` command: linked to this bundle, linked into an old one (Repair), or not there. */
  private cli(pathEnv: string): SetupRow {
    const { bundle } = this.deps.cli;
    if (!bundle) return { id: 'cli', state: 'blocked', note: 'Only from Switchboard in Applications' };
    const real = (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return null;
      }
    };
    const p = which('switchboard', pathEnv), to = p && real(p);
    if (p && to === real(path.join(bundle, SCRIPT))) return { id: 'cli', state: 'done', path: p };
    if (p && to?.endsWith(`.app/${SCRIPT}`)) return { id: 'cli', state: 'update', action: 'repair', path: p };
    const note = this.deps.cli.note?.();
    return { id: 'cli', state: 'missing', action: 'install', ...(note && { note }) };
  }

  /** The one-line plan and Details for a download: the exact file once a lookup found it, else where it'll come from. */
  private plan(tool: Downloaded, dir: string | null): Pick<SetupRow, 'note' | 'details'> {
    const how = HOW[tool], s = this.found[tool];
    const home = this.deps.home, tilde = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
    if (tool === 'aws') {
      const what = s ? `AWS CLI ${s.version}, ${mb(s.size)},` : 'the latest AWS CLI';
      return {
        note: `Downloads ${what} from ${how.from}. ${how.checks} Installs it for you only in \`~/.local/share/aws-cli\`, with \`aws\` in ${tilde(dir ?? '')}.`,
        details: [
          ['Latest', how.manifest as string], ...(s ? [['File', s.url] as [string, string]] : []), ['Checked by', how.checked],
          ['Runs', 'installer -pkg … -target CurrentUserHomeDirectory. No sudo.'], ['Goes to', `${tilde(awsHome(home))}, linked as ${tilde(dir ?? '')}/aws`]
        ]
      };
    }
    const to = tool === 'ollama' ? 'Applications' : tilde(dir ?? '');
    const name = tool === 'ollama' ? 'Ollama' : tool, what = s ? `${name} ${s.version}, ${mb(s.size)},` : `the latest ${name}`;
    const details: [string, string][] = [
      ...(how.manifest ? [['Release', how.manifest] as [string, string]] : []),
      ...(s ? [['File', s.url], ['SHA-256', s.sha256]] as [string, string][] : []),
      ['Checked by', how.checked],
      ['Goes to', tool === 'ollama' ? '/Applications/Ollama.app, or ~/Applications/Ollama.app when /Applications isn\'t writable' : `${to}/${tool}`]
    ];
    return { note: `Downloads ${what} from ${how.from}. ${how.checks} Puts ${tool === 'ollama' ? 'Ollama.app' : 'it'} in ${to}.`, details };
  }

  /** Each resolver on its own: a failure keeps the last `latest`, logged once. */
  private async lookup(model: string | undefined, now: number): Promise<void> {
    const o = this.deps.sources ?? {};
    const jobs: [string, () => Promise<string | null>][] = [
      ['herdr', async () => (this.found.herdr = await herdrSource(o)).version],
      ['gh', async () => (this.found.gh = await ghSource(o)).version],
      ['ollama', async () => (this.found.ollama = await ollamaSource(o)).version],
      ['aws', async () => (this.found.aws = await awsSource(o)).version],
      ['claude', () => claudeLatest(o)],
      ...(model ? [[`model:${model}`, () => modelLatest(model, o)] as [string, () => Promise<string | null>]] : [])
    ];
    await Promise.all(jobs.map(async ([k, f]) => {
      try {
        const v = await f();
        if (v) this.latest[k] = v;
      } catch (e) {
        this.report(k, e);
      }
    }));
    this.checkedAt = now;
  }

  private async run(row: SetupRow, signal: AbortSignal): Promise<void> {
    const d = this.deps;
    switch (row.id) {
      case 'path': {
        const { shell, zdotdir } = await this.shell(), name = path.basename(shell);
        const { file } = addPathLine({ home: d.home, shell, zdotdir, dataDir: d.dataDir });
        // Only what a new login shell sees counts: the edit may be in a file this shell never reads.
        const bin = path.join(d.home, '.local/bin'), seen = await (d.loginEnv ?? loginEnv)(shell).catch(() => null);
        if (!seen) throw new Error(`Added the line to ${file}, but couldn't start ${name} to check it.`);
        if (!seen.PATH.split(':').includes(bin)) throw new Error(`Added the line to ${file}, but a new ${name} still doesn't have ~/.local/bin on its PATH.`);
        const parts = (this.env.PATH ?? '').split(':').filter(Boolean);
        if (!parts.includes(bin)) this.env.PATH = [bin, ...parts].join(':');
        return;
      }
      case 'claude':
        if (row.action === 'terminal') await this.terminal(['claude', 'update']);
        return; // Re-check: the check after
      case 'hook':
        await d.hook.hookApply();
        return;
      case 'awsAuth':
        if (this.awsMissing) await this.terminal(['aws', 'configure', 'sso', '--profile', this.awsMissing]);
        return; // the check on window focus finds the new profile
      case 'ghAuth':
        return this.login(this.checked?.find((r) => r.id === 'gh')?.path ?? 'gh', signal);
      case 'model': {
        signal.addEventListener('abort', () => void d.models.cancel(), { once: true });
        await d.models.pull(d.settings().classifier.model ?? recommendedModel((d.memory ?? os.totalmem)()).model);
        // ponytail: LocalModels keeps a failed pull in view(), which is undefined while another provider is in force; then the check after shows it still missing.
        const err = d.models.view()?.pull?.error;
        if (err && !signal.aborted) throw new Error(err);
        return;
      }
      case 'cli':
        return d.cli.install();
      case 'ollama':
        if (row.action === 'open') return d.models.open('app'); // not running, or its update: Ollama does that itself
      // falls through: Install
      case 'tmux':
      case 'herdr':
      case 'gh':
      case 'aws': {
        const tool = row.id;
        // The file the row's Details showed, when a lookup found one.
        const source = this.found[tool] ?? (this.found[tool] = await SOURCES[tool](d.sources ?? {}));
        signal.throwIfAborted();
        // An update replaces Setup's copy where it is (isManaged checked it), not in whichever folder now comes first.
        const dir = row.action === 'update' && row.path ? path.dirname(row.path) : toolDir(d.binDirs, this.env.PATH);
        const ctx: InstallContext = { runner: d.runner, dataDir: d.dataDir, cacheDir: d.cacheDir, toolDir: dir, home: d.home, allow: d.sources?.allow, fetch: d.sources?.fetch };
        await (d.installers?.[tool] ?? INSTALLERS[tool])(ctx, source, signal, (p) => this.set(tool, { progress: p }));
        return;
      }
    }
  }

  /** `argv` in a new window of the user's terminal app, as Show in terminal opens one. */
  private async terminal(argv: string[]): Promise<void> {
    const app = pickApp(this.deps.settings().terminal.app, this.deps.appInstalled ?? appInstalled);
    const r = await this.deps.runner.run(openWindowCommand(app, argv), { timeoutMs: RUN_MS });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Opening ${app} failed.`);
  }

  /**
   * `gh auth login --web`: its one-time code goes on the row (state you), then a newline makes gh open GitHub's device
   * page. Resolves when gh exits 0; otherwise rejects with gh's last stderr line.
   */
  private login(gh: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = (this.deps.spawn ?? ((c, a) => nodeSpawn(c, a, { stdio: 'pipe' })))(gh, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web']);
      signal.addEventListener('abort', () => child.kill(), { once: true });
      let err = '', code: string | undefined;
      child.stdout.resume(); // unread, it could fill and stall gh
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (s: string) => {
        err += s;
        code ??= CODE.exec(err)?.[1];
        if (code && this.busy.get('ghAuth')?.row.code !== code) {
          this.set('ghAuth', { state: 'you', code, note: 'Enter this code on the GitHub page that opens.' });
          child.stdin.write('\n');
        }
      });
      child.on('error', reject);
      child.on('close', (exit: number | null) => (exit === 0 ? resolve() : reject(new Error(err.trim().split('\n').at(-1) || `gh exited with ${exit}`))));
    });
  }

  /** Changes a busy row (its progress, gh's code). */
  private set(id: SetupId, patch: Partial<SetupRow>): void {
    const b = this.busy.get(id);
    if (!b) return;
    b.row = { ...b.row, ...patch };
    this.emit();
  }

  private report(key: string, e: unknown): void {
    if (this.logged.has(key)) return;
    this.logged.add(key);
    (this.deps.log ?? ((x) => console.error('switchboard: setup:', x)))(e);
  }

  /** Only when what view() shows changed: the renderer checks every 5 s while a row waits. */
  private emit(): void {
    const v = JSON.stringify(this.view());
    if (v === this.shown) return;
    this.shown = v;
    for (const cb of this.listeners) cb();
  }
}

function valid(id: SetupId): SetupId {
  if (!SETUP_IDS.includes(id)) throw new Error(`There's no Setup row ${String(id)}.`);
  return id;
}
