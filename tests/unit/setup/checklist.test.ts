// Setup's checklist (setup spec 3.8): each row's state and its one action, from detection, sources and installers.
// MOCK: the runner answers version and gh calls from tests/fixtures/setup; a stub fetch serves the captured release
// files and a fake Ollama; LocalModels, the hook setup, the installers and gh's process are fakes. The tools on PATH
// are real files in a temp folder (never run), and managed.json is real.
import { afterEach, describe, expect, test } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Setup, type SetupDeps } from '../../../src/main/setup/checklist';
import { CLAUDE_MISSING, HERDR_TOO_OLD } from '../../../src/main/setup/detect';
import { FISH_LINE, PATH_LINE } from '../../../src/main/setup/folder';
import { hashOf, recordManaged } from '../../../src/main/setup/managed';
import { PINS } from '../../../src/main/setup/pins';
import type { CommandRunner, RunResult, SetupId, SetupRow } from '../../../src/shared/types';

const fixture = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../fixtures/setup', f), 'utf8');
const REMOTE: Record<string, () => string> = {
  'https://herdr.dev/latest.json': () => fixture('herdr-latest.json'),
  'https://api.github.com/repos/herdrdev/herdr/releases/tags/v0.9.5': () => fixture('herdr-release.json'),
  'https://api.github.com/repos/cli/cli/releases/latest': () => fixture('gh-release.json'),
  'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_checksums.txt': () => fixture('gh-checksums.txt'),
  'https://api.github.com/repos/ollama/ollama/releases/latest': () => fixture('ollama-release.json'),
  'https://github.com/ollama/ollama/releases/download/v0.40.19/sha256sum.txt': () => fixture('ollama-sha256sum.txt'),
  'https://downloads.claude.ai/claude-code-releases/latest': () => fixture('claude-latest.txt'),
  'https://registry.ollama.ai/v2/library/qwen3/manifests/latest': () => fixture('ollama-qwen3-manifest.json'),
  'https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst': () => fixture('aws-changelog.rst')
};
const AWS_PKG = 'https://awscli.amazonaws.com/AWSCLIV2-2.43.2.pkg';
const QWEN = '500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41'; // the manifest fixture's SHA-256
const OLLAMA = 'http://ollama.test';
const H = 3_600_000;

let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A fake gh process: stderr and stdin as streams, kill ends it as a signal would. */
function ghProcess() {
  const stdin = new PassThrough(), written: string[] = [];
  stdin.on('data', (b) => written.push(String(b)));
  const p = Object.assign(new EventEmitter(), { stdin, stdout: new PassThrough(), stderr: new PassThrough(), written, killed: false });
  Object.assign(p, { kill: () => ((p.killed = true), p.emit('close', null), true) });
  return p;
}

function world(o: { binDirs?: (tmp: string) => string[]; bundle?: string | null; macos?: number; shell?: string } = {}) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-checklist-'));
  const bin = path.join(tmp, 'bin'), dataDir = path.join(tmp, 'data');
  fs.mkdirSync(bin);
  const st = {
    versions: {} as Record<string, string>,
    auth: { status: 0, api: 0 },
    ollama: { up: true, installed: true, version: '0.40.19', tags: [{ name: 'qwen3:latest', digest: QWEN }] },
    remote: {} as Record<string, () => Response>,
    settings: { setup: { checkUpdates: true, autoUpdateClaude: false }, terminal: { app: 'terminal' as const }, classifier: { model: 'qwen3' as string | undefined } },
    plan: { needed: false, update: false, diff: '', settingsPath: '/fake/.claude/settings.json' },
    clock: 10 * H,
    /** dscl's UserShell, or '' when it answers nothing; and what a new login shell has (null: it didn't start). */
    account: '',
    login: { PATH: null as string | null, ZDOTDIR: '' },
    loginShells: [] as string[],
    /** `claude update`: what it exits with and prints, and the version it leaves; pgrep's exit (0: one is running). */
    claudeUpdate: { code: 0, stdout: '', stderr: '', to: '2.1.334' as string | null },
    pgrep: 1,
    cliNote: undefined as string | undefined,
    /** aws spec 4: the profiles in use, and what `aws configure list-profiles` lists (null: it fails). */
    awsUsed: [] as { profile: string; who: string }[],
    awsProfiles: [] as string[] | null
  };
  const calls: string[][] = [], fetched: string[] = [], logged: unknown[] = [], spawned: { cmd: string; args: string[]; p: ReturnType<typeof ghProcess> }[] = [];
  const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
  const runner: CommandRunner = {
    machine: 'local',
    run: async (argv) => {
      calls.push(argv);
      const [cmd, sub] = argv;
      if (cmd === 'pgrep') return { code: st.pgrep, stdout: '', stderr: '' };
      if (path.basename(cmd) === 'claude' && sub === 'update') {
        const u = st.claudeUpdate;
        if (u.code === 0 && u.to) st.versions.claude = `${u.to} (Claude Code)`;
        return { code: u.code, stdout: u.stdout, stderr: u.stderr };
      }
      if (cmd === 'dscl') return st.account ? ok(`UserShell: ${st.account}\n`) : { code: 1, stdout: '', stderr: '' };
      if (!cmd.startsWith(tmp)) return ok(); // osascript, open
      if (path.basename(cmd) === 'aws' && sub === 'configure') return st.awsProfiles ? ok(st.awsProfiles.join('\n')) : { code: 255, stdout: '', stderr: 'boom' };
      if (sub === 'auth') return { code: st.auth.status, stdout: '', stderr: '' };
      if (sub === 'api') return { code: st.auth.api, stdout: '', stderr: '' };
      const out = st.versions[path.basename(cmd)];
      return out ? ok(out) : { code: 1, stdout: '', stderr: 'no' };
    },
    stream: () => ({ stop: () => {}, done: new Promise(() => {}) })
  };
  const fetch = (async (url: string) => {
    fetched.push(url);
    if (url === `${OLLAMA}/api/version`) return st.ollama.up ? Response.json({ version: st.ollama.version }) : Promise.reject(new Error('refused'));
    if (url === `${OLLAMA}/api/tags`) return Response.json({ models: st.ollama.tags });
    if (url === AWS_PKG && !st.remote[url]) return new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-0/66123456' } });
    const r = st.remote[url] ?? REMOTE[url];
    return r ? (st.remote[url] ? r() : new Response(r() as string)) : new Response('not found', { status: 404 });
  }) as typeof globalThis.fetch;
  // LocalModels: pull waits until the test finishes it; view().pull shows its progress.
  const models = {
    listeners: [] as (() => void)[],
    pull: undefined as { model: string; done: number; total: number; error?: string } | undefined,
    pulled: [] as string[],
    opened: [] as string[],
    cancelled: 0,
    end: () => {},
    onChange(cb: () => void) { this.listeners.push(cb); },
    view() { return this.pull ? { state: 'no-model' as const, models: [], pull: this.pull } : undefined; },
    emit() { for (const cb of this.listeners) cb(); },
    async open(what: 'app' | 'download') { this.opened.push(what); },
    pullModel(model: string): Promise<void> {
      this.pulled.push(model);
      this.pull = { model, done: 0, total: 100 };
      this.emit();
      return new Promise((r) => (this.end = r));
    },
    progress(done: number) { this.pull = { ...this.pull!, done }; this.emit(); },
    finish(error?: string) { this.pull = error ? { ...this.pull!, error } : undefined; if (!error) st.ollama.tags.push({ name: 'qwen3:latest', digest: QWEN }); this.end(); },
    async cancel() { this.cancelled++; this.pull = undefined; this.end(); }
  };
  let applied = 0, cliInstalls = 0;
  const installs: { tool: string; version: string; dir: string | null; signal: AbortSignal; progress: (p: NonNullable<SetupRow['progress']>) => void; done: (e?: Error) => void }[] = [];
  const installer = (tool: string): NonNullable<SetupDeps['installers']>['tmux'] => (ctx, source, signal, progress) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      installs.push({ tool, version: source.version, dir: ctx.toolDir, signal, progress, done: (e) => (e ? reject(e) : resolve({ path: path.join(ctx.toolDir ?? '', tool), version: source.version, sha256: '' })) });
    });
  const env: NodeJS.ProcessEnv = { PATH: bin };
  const setup = new Setup({
    runner, dataDir, cacheDir: path.join(tmp, 'cache'), binDirs: o.binDirs?.(tmp) ?? [bin], home: tmp, shell: o.shell ?? '/bin/zsh', slug: 'owner/switchboard',
    macos: o.macos ?? 15, env, settings: () => st.settings,
    memory: () => 16 * 2 ** 30,
    models: { onChange: (cb) => models.onChange(cb), view: () => models.view(), pull: (m) => models.pullModel(m), cancel: () => models.cancel(), open: (w) => models.open(w) },
    hook: { hookPlan: async () => st.plan, hookApply: async () => (applied++, (st.plan = { ...st.plan, needed: false, update: false }), { backupPath: '' }) },
    cli: { bundle: o.bundle === undefined ? path.join(tmp, 'Switchboard.app') : o.bundle, install: async () => void cliInstalls++, note: () => st.cliNote },
    sources: { fetch }, ollamaUrl: OLLAMA, installed: () => st.ollama.installed,
    spawn: ((cmd: string, args: string[]) => {
      const p = ghProcess();
      spawned.push({ cmd, args, p });
      return p;
    }) as never,
    installers: { tmux: installer('tmux'), herdr: installer('herdr'), gh: installer('gh'), ollama: installer('ollama'), aws: installer('aws') },
    awsProfiles: () => st.awsUsed,
    now: () => st.clock, log: (e) => logged.push(e),
    loginEnv: async (shell) => (st.loginShells.push(shell), st.login.PATH === null ? null : { PATH: st.login.PATH, ZDOTDIR: st.login.ZDOTDIR })
  });
  /** An executable named `tool` on PATH whose version output is `out`. */
  const put = (tool: string, out: string, dir = bin): string => {
    const p = path.join(dir, tool);
    fs.writeFileSync(p, `#!/bin/sh\necho ${tool}\n`, { mode: 0o755 });
    st.versions[tool] = out;
    return p;
  };
  const manage = async (tool: string, p: string) => recordManaged(dataDir, tool, { path: p, version: '', sha256: await hashOf(p), at: 0 });
  const row = (id: SetupId) => setup.view()?.rows.find((r) => r.id === id);
  const remote = () => fetched.filter((u) => !u.startsWith(OLLAMA));
  /** The app is linked as `switchboard` on PATH. */
  const linkCli = () => {
    const script = path.join(tmp, 'Switchboard.app/Contents/Resources/bin/switchboard');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(script, path.join(bin, 'switchboard'));
  };
  /** Everything there and up to date with the fixtures. */
  const allThere = () => {
    put('claude', fixture('claude-version.txt'));
    put('tmux', 'tmux 3.8');
    put('herdr', 'herdr 0.9.5');
    put('gh', 'gh version 2.106.0 (2026-11-01)');
    put('aws', 'aws-cli/2.43.2 Python/3.13.9 Darwin/25.6.0 exe/arm64');
    linkCli();
  };
  /** Another Setup on the same data folder: the app started again. */
  const again = () => new Setup({ ...(setup as unknown as { deps: SetupDeps }).deps });
  return { again, setup, st, calls, fetched, remote, logged, spawned, models, installs, put, manage, row, env, bin, allThere, applied: () => applied, cliInstalls: () => cliInstalls };
}

const until = async (f: () => unknown, ms = 2000) => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const states = (w: ReturnType<typeof world>) => Object.fromEntries(w.setup.view()!.rows.map((r) => [r.id, r.state]));

describe('rows', () => {
  test('nothing until the first check; then every row, in order, all done when everything is there and current', async () => {
    const w = world();
    w.allThere();
    expect(w.setup.view()).toBeUndefined();
    await w.setup.check({ latest: true });
    const v = w.setup.view()!;
    expect(v.rows.map((r) => r.id)).toEqual(['claude', 'hook', 'tmux', 'herdr', 'gh', 'ghAuth', 'ollama', 'model', 'aws', 'cli']);
    expect(v.rows.every((r) => r.state === 'done' && !r.action)).toBe(true);
    expect(v).toMatchObject({ updates: 0, checkedAt: 10 * H });
    expect(w.row('gh')).toEqual({ id: 'gh', state: 'done', path: path.join(w.bin, 'gh'), managed: false, version: '2.106.0' });
    expect(w.row('ollama')).toMatchObject({ state: 'done', version: '0.40.19' });
    expect(w.row('model')).toMatchObject({ state: 'done', version: 'qwen3' });
    expect(w.row('cli')).toMatchObject({ state: 'done', path: path.join(w.bin, 'switchboard') });
    // gh's checks run the copy found; ghAuth also checks the updater's repo.
    expect(w.calls).toContainEqual([path.join(w.bin, 'gh'), 'auth', 'status', '--hostname', 'github.com']);
    expect(w.calls).toContainEqual([path.join(w.bin, 'gh'), 'api', 'repos/owner/switchboard', '--silent']);
  });

  test('missing: Install where Setup installs, Re-check for Claude Code, Sign in, and the chain of blocked rows', async () => {
    const w = world();
    w.st.auth.status = 1;
    w.st.ollama = { ...w.st.ollama, up: false, installed: false };
    await w.setup.check();
    expect(w.row('claude')).toEqual({ id: 'claude', ...CLAUDE_MISSING });
    for (const id of ['tmux', 'herdr', 'gh', 'ollama'] as const) expect(w.row(id)).toMatchObject({ id, state: 'missing', action: 'install' });
    expect(w.row('ghAuth')).toEqual({ id: 'ghAuth', state: 'blocked', note: 'Needs gh first' });
    expect(w.row('model')).toEqual({ id: 'model', state: 'blocked', note: 'Needs Ollama running' });
    w.put('gh', 'gh version 2.106.0');
    await w.setup.check();
    expect(w.row('ghAuth')).toEqual({ id: 'ghAuth', state: 'missing', action: 'login' });
    w.st.auth = { status: 0, api: 1 };
    await w.setup.check();
    expect(w.row('ghAuth')).toMatchObject({ state: 'you', note: expect.stringContaining("can't see the Switchboard repo") });
  });

  test('Ollama installed but not running: Open Ollama; running without the model: Download, of the recommended one when none is set', async () => {
    const w = world();
    w.st.ollama = { ...w.st.ollama, up: false };
    await w.setup.check();
    expect(w.row('ollama')).toEqual({ id: 'ollama', state: 'you', action: 'open', note: 'Installed, but not running.' });
    w.st.ollama = { ...w.st.ollama, up: true, tags: [] };
    await w.setup.check();
    expect(w.row('model')).toMatchObject({ state: 'missing', action: 'install', note: expect.stringContaining('qwen3') });
    w.st.settings.classifier.model = undefined;
    w.st.ollama.tags = [{ name: 'qwen3:latest', digest: QWEN }];
    await w.setup.check();
    expect(w.row('model')).toMatchObject({ state: 'missing', action: 'install' }); // none in force, though Ollama has one
  });

  test('no command folder: the path row first, with the line and the file; gh, herdr and tmux need it', async () => {
    const w = world({ binDirs: () => [] });
    await w.setup.check();
    const v = w.setup.view()!;
    expect(v.rows[0]).toMatchObject({ id: 'path', state: 'missing', action: 'install' });
    expect(v.rows[0].note).toContain(PATH_LINE);
    expect(v.rows[0].note).toContain(path.join(tmp, '.zshrc'));
    for (const id of ['tmux', 'herdr', 'gh'] as const) expect(w.row(id)).toEqual({ id, state: 'blocked', note: 'Needs the command folder first' });
    expect(w.row('ollama')?.state).not.toBe('blocked'); // Ollama.app goes in Applications
  });

  test('the shell comes from the account record, not the app\'s $SHELL: bash gets ~/.bash_profile', async () => {
    const w = world({ binDirs: () => [] });
    w.st.account = '/bin/bash';
    await w.setup.check();
    expect(w.setup.view()!.rows[0].note).toBe(`Adds \`${PATH_LINE}\` to ${path.join(tmp, '.bash_profile')}.`);
  });

  test('zsh with ZDOTDIR set by the login shell: its .zshrc', async () => {
    const w = world({ binDirs: () => [] });
    w.st.login = { PATH: '/usr/bin', ZDOTDIR: path.join(tmp, '.config/zsh') };
    await w.setup.check();
    expect(w.setup.view()!.rows[0].note).toContain(path.join(tmp, '.config/zsh/.zshrc'));
  });

  test('fish: its own conf.d file, with fish_add_path', async () => {
    const w = world({ binDirs: () => [], shell: '/opt/homebrew/bin/fish' });
    await w.setup.check();
    expect(w.setup.view()!.rows[0]).toMatchObject({ state: 'missing', action: 'install', note: `Adds \`${FISH_LINE}\` to ${path.join(tmp, '.config/fish/conf.d/switchboard.fish')}.` });
  });

  test('no command folder in a shell Setup can\'t edit: the line to add by hand, and no button', async () => {
    const w = world({ binDirs: () => [], shell: '/bin/tcsh' });
    await w.setup.check();
    const r = w.setup.view()!.rows[0];
    expect(r).toMatchObject({ id: 'path', state: 'you' });
    expect(r.action).toBeUndefined();
    expect(r.note).toContain(PATH_LINE);
  });

  test('Add ~/.local/bin: the line in ~/.zshrc, checked in a new login shell, then on main\'s PATH, and the tools can be installed', async () => {
    const w = world({ binDirs: (t) => [path.join(t, '.local/bin')] }); // what app-paths lists, not on PATH yet
    await w.setup.check();
    w.st.login.PATH = `${path.join(tmp, '.local/bin')}:/usr/bin`; // what the new line gives a new shell
    w.st.loginShells.length = 0;
    await w.setup.act('path');
    expect(w.st.loginShells).toEqual(['/bin/zsh']);
    expect(fs.readFileSync(path.join(tmp, '.zshrc'), 'utf8')).toContain(PATH_LINE);
    expect(w.env.PATH?.split(':')[0]).toBe(path.join(tmp, '.local/bin'));
    expect(w.row('path')).toBeUndefined();
    expect(w.row('gh')).toMatchObject({ id: 'gh', state: 'missing', action: 'install' });
  });

  test('the line added but a new login shell still lacks the folder: failed, saying so, and main\'s PATH unchanged', async () => {
    const w = world({ binDirs: (t) => [path.join(t, '.local/bin')] });
    await w.setup.check();
    w.st.login.PATH = '/usr/bin';
    await expect(w.setup.act('path')).rejects.toThrow(`Added the line to ${path.join(tmp, '.zshrc')}, but a new zsh still doesn't have ~/.local/bin on its PATH.`);
    expect(w.env.PATH).toBe(w.bin);
    expect(w.row('path')).toMatchObject({ state: 'failed' });
    w.st.login.PATH = null;
    await expect(w.setup.act('path')).rejects.toThrow(`Added the line to ${path.join(tmp, '.zshrc')}, but couldn't start zsh to check it.`);
  });

  test('below macOS 15 a missing tmux is blocked, whatever the folder', async () => {
    const w = world({ binDirs: () => [], macos: 14 });
    await w.setup.check();
    expect(w.row('tmux')).toEqual({ id: 'tmux', state: 'blocked', note: `Needs macOS ${PINS.tmux.minMacos}` });
    w.put('tmux', 'tmux 3.8');
    await w.setup.check();
    expect(w.row('tmux')?.state).toBe('done'); // one that's there is fine
  });

  test('hook: blocked while Claude Code is missing, whatever the plan says', async () => {
    const w = world();
    w.st.plan = { needed: true, update: false, diff: '+ switchboard-hook', settingsPath: '/fake/.claude/settings.json' };
    await w.setup.check();
    expect(w.row('hook')).toEqual({ id: 'hook', state: 'blocked', note: 'Needs Claude Code first' });
    await w.setup.act('hook');
    expect(w.applied()).toBe(0); // no action, so nothing to run
    w.put('claude', fixture('claude-version.txt'));
    await w.setup.check();
    expect(w.row('hook')).toMatchObject({ state: 'missing', action: 'install' });
  });

  test('hook: Install the hook when needed, Repair when it runs another command, with the change and the file', async () => {
    const w = world();
    w.put('claude', fixture('claude-version.txt'));
    w.st.plan = { needed: true, update: false, diff: '+ switchboard-hook', settingsPath: '/fake/.claude/settings.json' };
    await w.setup.check();
    expect(w.row('hook')).toEqual({ id: 'hook', state: 'missing', action: 'install', details: [['Settings', '/fake/.claude/settings.json'], ['Change', '+ switchboard-hook']] });
    w.st.plan.update = true;
    await w.setup.check();
    expect(w.row('hook')).toMatchObject({ state: 'update', action: 'repair' });
    await w.setup.act('hook');
    expect(w.applied()).toBe(1);
    expect(w.row('hook')?.state).toBe('done');
  });

  test('the command: blocked in a dev run', async () => {
    const w = world({ bundle: null });
    await w.setup.check();
    expect(w.row('cli')).toEqual({ id: 'cli', state: 'blocked', note: 'Only from Switchboard in Applications' });
  });

  test('the command: Install, with Core\'s note, through Core', async () => {
    const w = world();
    w.st.cliNote = '`switchboard` is already /usr/local/bin/switchboard';
    await w.setup.check();
    expect(w.row('cli')).toEqual({ id: 'cli', state: 'missing', action: 'install', note: w.st.cliNote });
    await w.setup.act('cli');
    expect(w.cliInstalls()).toBe(1);
  });
});

describe('updates', () => {
  test('newer versions: Update for a copy Setup installed; the how-to note and no button for one it didn\'t', async () => {
    const w = world();
    await w.manage('gh', w.put('gh', 'gh version 2.96.0 (2026-07-02)'));
    w.put('herdr', 'herdr 0.9.1');
    w.put('tmux', 'tmux 3.5a');
    w.put('claude', '2.1.0 (Claude Code)');
    w.st.ollama.version = '0.40.18';
    w.st.ollama.tags = [{ name: 'qwen3:latest', digest: '0'.repeat(64) }];
    await w.setup.check({ latest: true });
    expect(w.row('gh')).toMatchObject({ state: 'update', action: 'update', managed: true, version: '2.96.0', latest: '2.106.0' });
    expect(w.row('gh')?.note).toBe(`Downloads gh 2.106.0, 14 MB, from github.com/cli/cli. Checks its SHA-256, GitHub's signature and Apple's notarization. Puts it in ~/bin.`);
    expect(w.row('herdr')).toEqual({ id: 'herdr', state: 'update', path: path.join(w.bin, 'herdr'), managed: false, version: '0.9.1', latest: '0.9.5', note: 'Run `herdr update`.' });
    expect(w.row('tmux')).toMatchObject({ state: 'update', latest: PINS.tmux.version, note: 'Update it the way you installed it.' });
    expect(w.row('tmux')?.action).toBeUndefined();
    expect(w.row('claude')).toMatchObject({ state: 'update', action: 'terminal', version: '2.1.0', latest: '2.1.334', note: 'Runs `claude update` in a Terminal window.' });
    expect(w.row('ollama')).toMatchObject({ state: 'update', action: 'open', latest: '0.40.19', note: 'Ollama updates itself: choose Restart to Update in its menu bar icon.' });
    expect(w.row('model')).toMatchObject({ state: 'update', action: 'update', version: 'qwen3', note: "Ollama's registry has a newer qwen3.", details: [['Yours', '0'.repeat(64)], ['Latest', QWEN]] });
    expect(w.setup.view()?.updates).toBe(4); // gh, claude, ollama, model: herdr and tmux have no button
  });

  test('before the click, a download says what it is, how it is checked and where it goes; the exact file once looked up', async () => {
    const w = world({ binDirs: (t) => [path.join(t, 'bin')] });
    w.st.ollama = { ...w.st.ollama, up: false, installed: false };
    await w.setup.check();
    // tmux is pinned, so its file is known without a lookup.
    expect(w.row('tmux')?.note).toBe(`Downloads tmux ${PINS.tmux.version}, 0.7 MB, from github.com/tmux/tmux-builds. Checks it against the SHA-256 built into Switchboard. Puts it in ~/bin.`);
    expect(w.row('tmux')?.details).toEqual([['File', PINS.tmux.url], ['SHA-256', PINS.tmux.sha256], ['Checked by', expect.stringContaining('built into Switchboard')], ['Goes to', '~/bin/tmux']]);
    expect(w.row('gh')?.note).toBe("Downloads the latest gh from github.com/cli/cli. Checks its SHA-256, GitHub's signature and Apple's notarization. Puts it in ~/bin.");
    expect(w.row('gh')?.details?.map(([k]) => k)).toEqual(['Release', 'Checked by', 'Goes to']);
    await w.setup.check({ latest: true });
    expect(w.row('herdr')?.details).toEqual([
      ['Release', 'https://herdr.dev/latest.json'],
      ['File', 'https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-macos-aarch64'],
      ['SHA-256', 'fb77c2232a05a8035421382c894392f4174e4e38a18e48af3dd0290157c3a7e2'],
      ['Checked by', expect.stringContaining('ad-hoc signed only')],
      ['Goes to', '~/bin/herdr']
    ]);
    expect(w.row('ollama')?.note).toContain('Downloads Ollama 0.40.19, 232 MB, from github.com/ollama/ollama.');
  });

  test('Update replaces the managed copy where it is, even when another folder now comes first; with the file the row showed', async () => {
    const w = world({ binDirs: (t) => [path.join(t, 'bin'), path.join(t, 'old')] });
    const old = path.join(tmp, 'old');
    fs.mkdirSync(old);
    w.env.PATH = `${w.bin}:${old}`;
    await w.manage('herdr', w.put('herdr', 'herdr 0.9.1', old));
    await w.setup.check({ latest: true });
    expect(w.row('herdr')).toMatchObject({ state: 'update', action: 'update', path: path.join(old, 'herdr') });
    const looked = w.remote().length;
    const act = w.setup.act('herdr');
    await until(() => w.installs.length);
    expect(w.installs[0]).toMatchObject({ tool: 'herdr', version: '0.9.5', dir: old });
    expect(w.remote().length).toBe(looked); // the source the lookup found, not a new one
    w.installs[0].done();
    await act;
  });

  test('tmux\'s latest is the pin, without any lookup', async () => {
    const w = world();
    w.put('tmux', 'tmux 3.5a');
    await w.setup.check();
    expect(w.row('tmux')).toMatchObject({ state: 'update', latest: PINS.tmux.version });
    expect(w.remote()).toEqual([]);
  });

  test('herdr older than Switchboard needs: an update even with no lookup; Update when managed', async () => {
    const w = world();
    await w.manage('herdr', w.put('herdr', 'herdr 0.9.0'));
    await w.setup.check();
    expect(w.row('herdr')).toMatchObject({ state: 'update', action: 'update', note: expect.stringMatching(new RegExp(`^${HERDR_TOO_OLD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} Downloads`)) });
  });

  test('setup.checkUpdates off: no lookups of the latest versions', async () => {
    const w = world();
    w.put('gh', 'gh version 2.96.0');
    w.st.settings.setup.checkUpdates = false;
    await w.setup.check();
    w.st.clock += 7 * H;
    await w.setup.check();
    expect(w.remote()).toEqual([]); // no resolver ran
    expect(w.row('gh')).toMatchObject({ state: 'done', version: '2.96.0' });
    expect(w.setup.view()?.checkedAt).toBeNull();
    // On: a lookup over 6 h old is done again by the next check.
    w.st.settings.setup.checkUpdates = true;
    await w.setup.check({ latest: true });
    const n = w.remote().length;
    expect(n).toBeGreaterThan(0);
    await w.setup.check();
    expect(w.remote().length).toBe(n); // fresh
    w.st.clock += 7 * H;
    await w.setup.check();
    expect(w.remote().length).toBe(2 * n);
    // Off again: the stale lookup isn't repeated.
    w.st.settings.setup.checkUpdates = false;
    w.st.clock += 7 * H;
    await w.setup.check();
    expect(w.remote().length).toBe(2 * n);
  });

  test('a failed lookup keeps the last latest, and is logged once', async () => {
    const w = world();
    w.put('gh', 'gh version 2.96.0');
    await w.setup.check({ latest: true });
    w.st.remote['https://api.github.com/repos/cli/cli/releases/latest'] = () => new Response('', { status: 500 });
    await w.setup.check({ latest: true });
    await w.setup.check({ latest: true });
    expect(w.row('gh')).toMatchObject({ state: 'update', latest: '2.106.0' });
    expect(w.logged).toHaveLength(1);
  });
});

describe('actions', () => {
  test('Install: busy with progress, then checked again; a second click meanwhile does nothing', async () => {
    const w = world();
    await w.setup.check();
    const act = w.setup.act('gh');
    void w.setup.act('gh');
    await until(() => w.installs.length);
    expect(w.installs).toHaveLength(1);
    expect(w.installs[0].version).toBe('2.106.0'); // from the source, resolved at the click
    w.installs[0].progress({ done: 50, total: 100, step: 'download' });
    expect(w.row('gh')).toMatchObject({ state: 'busy', progress: { done: 50, total: 100, step: 'download' } });
    w.put('gh', 'gh version 2.106.0');
    w.installs[0].done();
    await act;
    expect(w.row('gh')).toMatchObject({ state: 'done', version: '2.106.0' });
    expect(w.row('gh')?.progress).toBeUndefined();
  });

  test('a failed install: failed with the reason, which act rejects with; Try again acts again', async () => {
    const w = world();
    await w.setup.check();
    const act = w.setup.act('tmux');
    await until(() => w.installs.length);
    w.installs[0].done(new Error("The download's SHA-256 doesn't match. Nothing was installed."));
    await expect(act).rejects.toThrow("The download's SHA-256 doesn't match. Nothing was installed.");
    expect(w.row('tmux')).toMatchObject({ state: 'failed', action: 'install', error: "The download's SHA-256 doesn't match. Nothing was installed." });
    await w.setup.check(); // still not there: still failed
    expect(w.row('tmux')?.state).toBe('failed');
    const again = w.setup.act('tmux');
    await until(() => w.installs.length === 2);
    expect(w.row('tmux')?.state).toBe('busy');
    w.installs[1].done();
    await again;
  });

  test('cancel: the download stops and the row goes back to what it was', async () => {
    const w = world();
    await w.setup.check();
    const act = w.setup.act('herdr');
    await until(() => w.installs.length);
    await w.setup.cancel('herdr');
    await act; // not a failure
    expect(w.installs[0].signal.aborted).toBe(true);
    expect(w.row('herdr')).toMatchObject({ id: 'herdr', state: 'missing', action: 'install' });
    expect(w.row('herdr')?.progress).toBeUndefined();
  });

  test('Ollama: Install downloads it; Open Ollama and its update open the app', async () => {
    const w = world();
    w.st.ollama = { ...w.st.ollama, up: false, installed: false };
    await w.setup.check();
    const act = w.setup.act('ollama');
    await until(() => w.installs.length);
    expect(w.installs[0]).toMatchObject({ tool: 'ollama', version: '0.40.19' });
    w.st.ollama.installed = true;
    w.installs[0].done();
    await act;
    expect(w.row('ollama')?.action).toBe('open');
    await w.setup.act('ollama');
    expect(w.models.opened).toEqual(['app']);
  });

  test('Claude Code\'s update: `claude update` in the terminal app', async () => {
    const w = world();
    w.put('claude', '2.1.0 (Claude Code)');
    await w.setup.check({ latest: true });
    await w.setup.act('claude');
    expect(w.calls).toContainEqual(expect.arrayContaining(['osascript', "claude 'update'"]));
  });

  test('model: Download pulls through LocalModels, its progress shown; a failed pull fails the row; cancel stops it', async () => {
    const w = world();
    w.st.settings.classifier.model = undefined;
    await w.setup.check();
    let act = w.setup.act('model');
    await until(() => w.models.pulled.length);
    expect(w.models.pulled).toEqual(['qwen3']);
    w.models.progress(50);
    expect(w.row('model')).toMatchObject({ state: 'busy', progress: { done: 50, total: 100, step: 'download' } });
    w.models.finish('Ollama answered 500');
    await expect(act).rejects.toThrow('Ollama answered 500');
    expect(w.row('model')).toMatchObject({ state: 'failed', error: 'Ollama answered 500' });
    act = w.setup.act('model');
    await until(() => w.models.pulled.length === 2);
    await w.setup.cancel('model');
    await act;
    expect(w.models.cancelled).toBe(1);
    expect(w.row('model')).toMatchObject({ state: 'missing', action: 'install' });
  });

  test('ids from the window are checked', async () => {
    const w = world();
    await w.setup.check();
    await expect(w.setup.act('nope' as SetupId)).rejects.toThrow();
    await expect(w.setup.cancel('nope' as SetupId)).rejects.toThrow();
  });
});

describe('Claude Code updates itself', () => {
  const updates = (w: ReturnType<typeof world>) => w.calls.filter((c) => path.basename(c[0]) === 'claude' && c[1] === 'update').length;
  const auto = () => {
    const w = world();
    w.st.settings.setup.autoUpdateClaude = true;
    w.put('claude', '2.1.0 (Claude Code)');
    return w;
  };

  test('a newer Claude Code: `claude update` runs by itself, in the background, once; the row and a note say so', async () => {
    const w = auto();
    await w.setup.check({ latest: true });
    await until(() => w.row('claude')?.state === 'done');
    expect(w.calls).toContainEqual([path.join(w.bin, 'claude'), 'update']);
    expect(w.row('claude')).toMatchObject({ version: '2.1.334', note: 'Updated Claude Code to 2.1.334.' });
    expect(w.setup.view()?.notice).toBe('Updated Claude Code to 2.1.334.');
    await w.setup.check({ latest: true });
    expect(updates(w)).toBe(1);
  });

  test('setup.autoUpdateClaude off: never by itself; the Update button stays', async () => {
    const w = auto();
    w.st.settings.setup.autoUpdateClaude = false;
    await w.setup.check({ latest: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates(w)).toBe(0);
    expect(w.row('claude')).toMatchObject({ state: 'update', action: 'terminal' });
  });

  test('not while a `claude update` or install is already running', async () => {
    const w = auto();
    w.st.pgrep = 0;
    await w.setup.check({ latest: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(w.calls).toContainEqual(['pgrep', '-f', '(^|/)claude (update|install)( |$)']);
    expect(updates(w)).toBe(0);
  });

  test('a failure: the row and the note show its output; tried again only after a back-off, and at most 3 times a version', async () => {
    const w = auto();
    w.st.claudeUpdate = { code: 1, stdout: 'Checking for updates\n', stderr: 'Error: network down\n', to: null };
    await w.setup.check({ latest: true });
    await until(() => w.row('claude')?.state === 'failed');
    expect(w.row('claude')?.error).toBe("Couldn't update Claude Code to 2.1.334: Error: network down");
    expect(w.setup.view()?.notice).toBe("Couldn't update Claude Code to 2.1.334: Error: network down");
    await w.setup.check({ latest: true });
    expect(updates(w)).toBe(1); // backing off
    for (const [n, wait] of [[2, 1], [3, 6], [3, 48]] as const) {
      w.st.clock += wait * H;
      await w.setup.check({ latest: true });
      await until(() => updates(w) === n);
    }
    expect(updates(w)).toBe(3);
  });

  test('once a version across restarts: exit 0 that leaves it older (its own channel) counts, and says what claude said', async () => {
    const w = auto();
    w.st.claudeUpdate = { code: 0, stdout: 'Claude Code is up to date (2.1.0)\n', stderr: '', to: null };
    await w.setup.check({ latest: true });
    await until(() => w.row('claude')?.note === 'Claude Code is up to date (2.1.0)');
    expect(w.row('claude')).toMatchObject({ state: 'done', version: '2.1.0' });
    const next = w.again();
    await next.check({ latest: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates(w)).toBe(1);
    expect(next.view()?.rows.find((r) => r.id === 'claude')).toMatchObject({ state: 'done', note: 'Claude Code is up to date (2.1.0)' });
  });
});

describe('gh sign-in', () => {
  const signedOut = async () => {
    const w = world();
    w.put('gh', 'gh version 2.106.0');
    w.st.auth.status = 1;
    await w.setup.check();
    return w;
  };

  test('the one-time code from gh\'s stderr, a newline so gh opens the browser, then checked again when it exits 0', async () => {
    const w = await signedOut();
    const act = w.setup.act('ghAuth');
    await until(() => w.spawned.length);
    const { cmd, args, p } = w.spawned[0];
    expect([cmd, ...args]).toEqual([path.join(w.bin, 'gh'), 'auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web']);
    expect(w.row('ghAuth')?.state).toBe('busy');
    p.stderr.write('! First copy your one-time code: AB12-CD34\n');
    await until(() => w.row('ghAuth')?.code);
    expect(w.row('ghAuth')).toMatchObject({ state: 'you', code: 'AB12-CD34' });
    await until(() => p.written.length);
    expect(p.written).toEqual(['\n']);
    w.st.auth.status = 0;
    p.emit('close', 0);
    await act;
    expect(w.row('ghAuth')).toEqual({ id: 'ghAuth', state: 'done' });
  });

  test('a non-zero exit: failed, with gh\'s last stderr line', async () => {
    const w = await signedOut();
    const act = w.setup.act('ghAuth');
    await until(() => w.spawned.length);
    const { p } = w.spawned[0];
    p.stderr.write('! First copy your one-time code: AB12-CD34\nOpening github.com/login/device in your browser.\n');
    p.stderr.write('error: authentication timed out\n');
    await new Promise((r) => setTimeout(r, 10));
    p.emit('close', 1);
    await expect(act).rejects.toThrow('error: authentication timed out');
    expect(w.row('ghAuth')).toMatchObject({ state: 'failed', error: 'error: authentication timed out', action: 'login' });
    expect(w.row('ghAuth')?.code).toBeUndefined();
  });

  test('cancel kills gh, and the row goes back', async () => {
    const w = await signedOut();
    const act = w.setup.act('ghAuth');
    await until(() => w.spawned.length);
    await w.setup.cancel('ghAuth');
    await act;
    expect(w.spawned[0].p.killed).toBe(true);
    expect(w.row('ghAuth')).toEqual({ id: 'ghAuth', state: 'missing', action: 'login' });
  });
});

// aws spec 4: the AWS CLI and the AWS profiles in use. The AWS CLI on PATH is a temp file the runner answers for.
describe('AWS', () => {
  test('the AWS CLI missing: Install, saying what it downloads, how it is checked and where it goes', async () => {
    const w = world();
    await w.setup.check({ latest: true });
    expect(w.row('aws')).toEqual({
      id: 'aws', state: 'missing', action: 'install',
      note: "Downloads AWS CLI 2.43.2, 66 MB, from awscli.amazonaws.com. Checks AWS's signature and Apple's notarization. Installs it for you only in `~/.local/share/aws-cli`, with `aws` in ~/bin.",
      details: [
        ['Latest', 'https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst'],
        ['File', AWS_PKG],
        ['Checked by', 'pkgutil --check-signature: Developer ID Installer, Team ID 94KV3E626L, notarized; then spctl -t install. AWS publishes no checksum for the pkg.'],
        ['Runs', 'installer -pkg … -target CurrentUserHomeDirectory. No sudo.'],
        ['Goes to', '~/.local/share/aws-cli, linked as ~/bin/aws']
      ]
    });
    expect(w.row('awsAuth')).toBeUndefined(); // no machine or Bedrock names a profile
    void w.setup.act('aws');
    await until(() => w.installs.length);
    expect(w.installs[0]).toMatchObject({ tool: 'aws', version: '2.43.2', dir: w.bin });
  });

  test("Setup's copy is a link into ~/.local/share/aws-cli: done, from Switchboard, and Update replaces it; Homebrew's gets brew's how-to", async () => {
    const w = world();
    const real = path.join(tmp, '.local/share/aws-cli/aws');
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(real, path.join(w.bin, 'aws'));
    w.st.versions.aws = 'aws-cli/2.31.4 Python/3.13.9';
    await w.manage('aws', real);
    await w.setup.check({ latest: true });
    expect(w.row('aws')).toMatchObject({ state: 'update', managed: true, version: '2.31.4', latest: '2.43.2', action: 'update' });
    fs.rmSync(path.join(w.bin, 'aws'));
    w.put('aws', 'aws-cli/2.31.4 Python/3.13.9'); // not ours: a plain file
    await w.setup.check();
    expect(w.row('aws')).toMatchObject({ state: 'update', managed: false, note: 'Update it the way you installed it.' });
    expect(w.row('aws')?.action).toBeUndefined();
  });

  test('AWS sign-in: blocked without the CLI, Set up for a missing profile in Terminal, done listing the profiles', async () => {
    const w = world();
    w.st.awsUsed = [{ profile: 'stretch', who: 'stretch-dev' }, { profile: 'bedrock', who: 'Bedrock' }, { profile: 'stretch', who: 'stretch-gpu' }];
    await w.setup.check();
    expect(w.row('awsAuth')).toEqual({ id: 'awsAuth', state: 'blocked', note: 'Needs the AWS CLI first' });
    w.put('aws', 'aws-cli/2.43.2 Python/3.13.9');
    w.st.awsProfiles = ['bedrock'];
    await w.setup.check();
    expect(w.row('awsAuth')).toEqual({
      id: 'awsAuth', state: 'missing', action: 'terminal',
      note: "stretch-dev uses the profile `stretch`, which doesn't exist yet. Set up opens Terminal running `aws configure sso --profile stretch`."
    });
    expect(w.calls).toContainEqual([path.join(w.bin, 'aws'), 'configure', 'list-profiles']);
    await w.setup.act('awsAuth');
    expect(w.calls.find((c) => c[0] === 'osascript')?.at(-1)).toBe("aws 'configure' 'sso' '--profile' 'stretch'");
    w.st.awsProfiles = ['bedrock', 'stretch'];
    await w.setup.check();
    expect(w.row('awsAuth')).toEqual({ id: 'awsAuth', state: 'done', version: 'stretch, bedrock' });
    w.st.awsProfiles = null;
    await w.setup.check();
    expect(w.row('awsAuth')).toMatchObject({ state: 'failed', error: "Couldn't list the AWS profiles: `aws configure list-profiles` failed." });
  });
});
