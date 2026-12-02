// The hook command the app writes into settings.json, and the plan/apply pair behind the hook-setup view.
// No mocks: the command runs under the real dev Electron (as Node) against a real Unix socket, and the
// settings edits run on temp copies of tests/fixtures/settings-hooks.json.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'vite';
import type { HookMessage } from '../../../src/shared/types';
import { startHookServer } from '../../../src/main/notify/hook-server';
import { hookCommand, hookScript, hookSetup } from '../../../src/main/hooks/install-flow';
import { planHookEdit } from '../../../src/main/hooks/settings-edit';

const REPO = path.resolve(import.meta.dirname, '../../..');
const FIXTURE = fs.readFileSync(path.join(REPO, 'tests/fixtures/settings-hooks.json'), 'utf8');
const ELECTRON = createRequire(import.meta.url)('electron') as string; // the dev Electron binary's path

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-flow-'));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

// The hook's own limits (200 ms to connect, 1 s for ps) are for Claude Code's sake; on a busy Mac ps alone can take
// longer, which made the tty null. The tests that run the hook give it longer, and allow a minute each.
const PATIENT_HOOK = { SWITCHBOARD_HOOK_TIMEOUT_MS: '10000' };
const SPAWN_TEST_MS = 60_000;

let built: Promise<string> | undefined;
/** The hook as the app build makes it (src/hook -> one ES module), built once into a temp folder. */
function builtHook(): Promise<string> {
  return (built ??= (async () => {
    const outDir = path.join(tmp, 'hook build');
    await build({
      configFile: false,
      logLevel: 'silent',
      build: { ssr: path.join(REPO, 'src/hook/switchboard-hook.ts'), outDir, rollupOptions: { output: { entryFileNames: 'switchboard-hook.js' } } }
    });
    fs.writeFileSync(path.join(outDir, 'package.json'), '{"type":"module"}\n');
    return outDir;
  })());
}

describe('hookScript', () => {
  it('packaged, is the copy unpacked beside app.asar, so Claude Code can run it', () => {
    expect(hookScript('/Applications/Switchboard.app/Contents/Resources/app.asar/out/main'))
      .toBe('/Applications/Switchboard.app/Contents/Resources/app.asar.unpacked/out/hook/switchboard-hook.js');
  });

  it('in a dev build, sits beside out/main', () => {
    expect(hookScript('/repo/out/main')).toBe('/repo/out/hook/switchboard-hook.js');
  });
});

describe('hookCommand', () => {
  it('runs the hook with the app itself as Node, each path double-quoted', () => {
    expect(
      hookCommand(
        '/Applications/Switchboard.app/Contents/MacOS/Switchboard',
        '/Applications/Switchboard.app/Contents/Resources/app/out/main/hook/switchboard-hook.js'
      )
    ).toBe(
      'ELECTRON_RUN_AS_NODE=1 "/Applications/Switchboard.app/Contents/MacOS/Switchboard" "/Applications/Switchboard.app/Contents/Resources/app/out/main/hook/switchboard-hook.js"'
    );
  });

  it('escapes quotes and backslashes inside a path', () => {
    expect(hookCommand('/a "b"\\c', '/h.js')).toBe('ELECTRON_RUN_AS_NODE=1 "/a \\"b\\"\\\\c" "/h.js"');
  });

  it('delivers a HookMessage when /bin/sh runs it with the built hook', async () => {
    const outDir = await builtHook();
    const sock = path.join(tmp, 'hook.sock');
    const got: HookMessage[] = [];
    const server = await startHookServer(sock, (m) => got.push(m));
    try {
      const input = JSON.stringify({ session_id: 's-1', hook_event_name: 'Stop', message: 'Done', cwd: '/tmp' });
      await new Promise<void>((resolve, reject) => {
        const child = execFile('/bin/sh', ['-c', `${hookCommand(ELECTRON, path.join(outDir, 'switchboard-hook.js'))} stop`], {
          env: { PATH: process.env.PATH, HOME: os.homedir(), ...PATIENT_HOOK, SWITCHBOARD_HOOK_SOCKET: sock, TMUX_PANE: '%7' }
        }, (err) => (err ? reject(err) : resolve()));
        child.stdin!.end(input);
      });
      await expect.poll(() => got.length, { timeout: 10_000 }).toBe(1);
      expect(got[0]).toMatchObject({ event: 'stop', sessionId: 's-1', message: 'Done', cwd: '/tmp', env: { TMUX_PANE: '%7' } });
    } finally {
      await server.close();
    }
  }, SPAWN_TEST_MS);
});

describe('the hook\'s tty', () => {
  // Claude Code runs the hook through sh with the JSON on a pipe, so stdin is no terminal; the tty is the one
  // sh (the hook's parent) has. /usr/bin/script gives sh a real pseudo-terminal, as Terminal.app gives Claude.
  it('is the parent\'s controlling terminal, though stdin is the JSON', async () => {
    const outDir = await builtHook();
    const sock = path.join(tmp, 'tty.sock');
    const input = path.join(tmp, 'tty-input.json');
    fs.writeFileSync(input, JSON.stringify({ session_id: 's-tty', hook_event_name: 'Stop', message: 'Done', cwd: '/tmp' }));
    const got: HookMessage[] = [];
    const server = await startHookServer(sock, (m) => got.push(m));
    try {
      // `; true` keeps sh from exec-ing the hook, so sh stays its parent, as under Claude Code.
      const sh = `${hookCommand(ELECTRON, path.join(outDir, 'switchboard-hook.js'))} stop < '${input}'; true`;
      const ttyOfSh = await new Promise<string>((resolve, reject) => {
        // script needs a stdin it can ask for terminal settings: /dev/null, not a pipe.
        const child = spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/sh', '-c', `ps -o tty= -p $$; ${sh}`], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { PATH: process.env.PATH, HOME: os.homedir(), ...PATIENT_HOOK, SWITCHBOARD_HOOK_SOCKET: sock }
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve(out.replace(/\^D|[\b\r\n]/g, '').trim()) : reject(new Error(`script exited ${code}`))));
      });
      expect(ttyOfSh).toMatch(/^ttys\d+$/);
      await expect.poll(() => got.length, { timeout: 10_000 }).toBe(1);
      expect(got[0].tty).toBe(`/dev/${ttyOfSh}`);
    } finally {
      await server.close();
    }
  }, SPAWN_TEST_MS);
});

describe('hookSetup', () => {
  const CMD = hookCommand('/App/Switchboard', '/App/out/hook/switchboard-hook.js');

  it('plans the install, applies it with a backup of the original bytes, then needs nothing', async () => {
    const file = path.join(tmp, 'settings.json');
    fs.writeFileSync(file, FIXTURE);
    const backups = path.join(tmp, 'data', 'backups');
    const flow = hookSetup(file, CMD, backups, () => new Date('2026-11-19T09:18:00.000Z'));

    const plan = await flow.hookPlan();
    expect(plan.needed).toBe(true);
    expect(plan.settingsPath).toBe(file);
    expect(plan.diff).not.toContain('notify');
    expect(plan.diff).toContain('switchboard-hook');
    expect(fs.readFileSync(file, 'utf8')).toBe(FIXTURE); // planning never writes

    const { backupPath } = await flow.hookApply();
    expect(backupPath.startsWith(path.join(backups, 'claude-user') + path.sep)).toBe(true);
    expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(FIXTURE);
    expect(fs.readdirSync(tmp).filter((n) => n.includes('.switchboard-backup-'))).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(planHookEdit(FIXTURE, CMD).after);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    const fixture = JSON.parse(FIXTURE);
    expect(after.hooks.Stop).toEqual([...fixture.hooks.Stop, { hooks: [{ type: 'command', command: `${CMD} stop`, timeout: 5 }] }]); // the notify script stays: the scan offers it
    expect(after.hooks.Notification).toEqual([...fixture.hooks.Notification, { hooks: [{ type: 'command', command: `${CMD} notification`, timeout: 5 }] }]);

    expect((await flow.hookPlan()).needed).toBe(false);
  });

  it('removes the installed hook with a backup of the installed bytes, then plans the install again', async () => {
    const file = path.join(tmp, 'remove-settings.json');
    const original = JSON.stringify(JSON.parse(FIXTURE), null, 2) + '\n';
    const installed = planHookEdit(original, CMD).after;
    fs.writeFileSync(file, installed);
    const backups = path.join(tmp, 'remove-data', 'backups');
    const flow = hookSetup(file, CMD, backups, () => new Date('2026-12-01T09:00:00.000Z'));
    expect(await flow.hookPlan()).toMatchObject({ needed: false, installed: true });

    const { backupPath } = await flow.hookRemove();
    expect(backupPath.startsWith(path.join(backups, 'claude-user') + path.sep)).toBe(true);
    expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(installed);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(await flow.hookPlan()).toMatchObject({ needed: true, installed: false, update: false });

    await expect(flow.hookRemove()).rejects.toThrow("Switchboard's hook isn't in");
    expect(fs.readFileSync(file, 'utf8')).toBe(original); // nothing to take out: no write
  });

  // Spec 6.9: the other notification hooks, in the user's file and the projects', each replaced or removed on a click,
  // with a backup of every file changed. Temp files only: the user's real ~/.claude is never read.
  describe('the other notification hooks', () => {
    const at = () => new Date('2026-11-25T10:00:00.000Z');
    function world() {
      const dir = fs.mkdtempSync(path.join(tmp, 'scan-'));
      const user = path.join(dir, 'settings.json'), local = path.join(dir, 'proj', '.claude', 'settings.local.json');
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(user, FIXTURE); // notify.sh on Stop and Notification
      fs.writeFileSync(local, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'terminal-notifier -message done' }, { type: 'command', command: 'make lint' }] }] } }, null, 2));
      const backups = path.join(dir, 'backups');
      const files = async () => [
        { path: user, file: '~/.claude/settings.json', kind: 'claude-user' as const },
        { path: local, file: 'proj: .claude/settings.local.json', kind: 'claude-local' as const }
      ];
      return { user, local, backups, flow: hookSetup(user, CMD, backups, at, files) };
    }

    it('lists each, with the file, the event and what matched, and changes nothing', async () => {
      const { user, local, flow } = world();
      const found = await flow.hookScan();
      expect(found.map((h) => [h.file, h.event, h.matched])).toEqual([
        ['~/.claude/settings.json', 'Stop', 'a notify script'],
        ['~/.claude/settings.json', 'Notification', 'a notify script'],
        ['proj: .claude/settings.local.json', 'Stop', 'terminal-notifier']
      ]);
      expect(fs.readFileSync(user, 'utf8')).toBe(FIXTURE);
      expect(JSON.parse(fs.readFileSync(local, 'utf8')).hooks.Stop[0].hooks).toHaveLength(2);
    });

    it('Remove takes out that one hook, with a backup and a receipt; the hooks beside it stay', async () => {
      const { local, backups, flow } = world();
      const before = fs.readFileSync(local, 'utf8');
      const hook = (await flow.hookScan()).find((h) => h.path === local)!;
      const { receipts } = await flow.hookFix(hook.id, 'remove');
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ path: 'proj: .claude/settings.local.json', what: 'Removed the hook' });
      expect(receipts[0]!.backupPath.startsWith(path.join(backups, 'claude-local') + path.sep)).toBe(true);
      expect(fs.readFileSync(receipts[0]!.backupPath, 'utf8')).toBe(before);
      expect(JSON.parse(fs.readFileSync(local, 'utf8')).hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'make lint' }] }]);
      await expect(flow.hookFix(hook.id, 'remove')).rejects.toThrow(/changed/); // it's gone: the old id no longer matches
    });

    it("Replace in the user's file swaps it for Switchboard's hook in one write", async () => {
      const { user, flow } = world();
      const hook = (await flow.hookScan()).find((h) => h.path === user && h.event === 'Stop')!;
      const { receipts } = await flow.hookFix(hook.id, 'replace');
      expect(receipts.map((r) => r.what)).toEqual(["Replaced with Switchboard's hook"]);
      const after = JSON.parse(fs.readFileSync(user, 'utf8'));
      expect(after.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: `${CMD} stop`, timeout: 5 }] }]);
      expect(after.hooks.Notification.flatMap((g: { hooks: { command: string }[] }) => g.hooks.map((x) => x.command))).toContain(`${CMD} notification`);
    });

    it("Replace in a project's file removes it there and installs Switchboard's hook in the user's file", async () => {
      const { user, local, flow } = world();
      const hook = (await flow.hookScan()).find((h) => h.path === local)!;
      const { receipts } = await flow.hookFix(hook.id, 'replace');
      expect(receipts.map((r) => [r.path, r.what])).toEqual([['proj: .claude/settings.local.json', 'Removed the hook'], [path.join(path.dirname(user), 'settings.json').replace(os.homedir(), '~'), "Added Switchboard's hook"]]);
      expect((await flow.hookPlan()).needed).toBe(false);
    });

    it('refuses a file the scan does not read, and an action it does not know, writing nothing', async () => {
      const { flow } = world();
      const elsewhere = JSON.stringify(['/etc/hosts', 'Stop', 0, 0, 'x']);
      await expect(flow.hookFix(elsewhere, 'remove')).rejects.toThrow(/isn't one of Claude's settings files/);
      const hook = (await flow.hookScan())[0]!;
      await expect(flow.hookFix(hook.id, 'delete' as never)).rejects.toThrow();
    });
  });

  // A brand-new Mac: Claude Code hasn't written settings.json (or ~/.claude) yet. Setup's hook row plans and installs anyway.
  it('a missing settings.json is planned as {}, and Install creates it (and its folder), with no backup', async () => {
    fs.mkdirSync(path.join(tmp, 'fresh')); // the home folder, with no ~/.claude in it
    const file = path.join(tmp, 'fresh', '.claude', 'settings.json');
    const backups = path.join(tmp, 'fresh', 'backups');
    const flow = hookSetup(file, CMD, backups);
    expect(await flow.hookPlan()).toMatchObject({ needed: true, update: false, settingsPath: file });
    expect(fs.existsSync(file)).toBe(false); // planning never writes
    expect(await flow.hookApply()).toEqual({ backupPath: '' });
    expect(fs.readFileSync(file, 'utf8')).toBe(planHookEdit('{}', CMD).after);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(fs.existsSync(backups)).toBe(false); // nothing to back up
    expect((await flow.hookPlan()).needed).toBe(false);
  });

  it("Replace in a project's file installs Switchboard's hook in a user settings.json that isn't there yet", async () => {
    const project = path.join(tmp, 'proj-settings.json');
    fs.writeFileSync(project, FIXTURE);
    fs.mkdirSync(path.join(tmp, 'fresh2'));
    const file = path.join(tmp, 'fresh2', 'settings.json');
    const files = async () => [{ path: project, file: 'proj/.claude/settings.json', kind: 'claude-project' as const }];
    const flow = hookSetup(file, CMD, path.join(tmp, 'fresh2-backups'), undefined, files);
    const [hook] = await flow.hookScan();
    const { receipts } = await flow.hookFix(hook.id, 'replace');
    expect(receipts.map((r) => r.what)).toEqual(['Removed the hook', "Added Switchboard's hook"]);
    expect(receipts[1].backupPath).toBe('');
    expect(fs.readFileSync(file, 'utf8')).toBe(planHookEdit('{}', CMD).after);
  });

  it('an entry from an older app path is offered as an update, and applying it points at this app', async () => {
    const OLD = hookCommand('/Users/me/dist/Switchboard', '/Users/me/dist/out/hook/switchboard-hook.js');
    const file = path.join(tmp, 'stale.json');
    fs.writeFileSync(file, JSON.stringify({ hooks: {
      Stop: [{ hooks: [{ type: 'command', command: `${OLD} stop`, timeout: 5 }] }],
      Notification: [{ hooks: [{ type: 'command', command: `${OLD} notification`, timeout: 5 }] }]
    } }, null, 2));
    const flow = hookSetup(file, CMD, path.join(tmp, 'data', 'backups'));
    expect(await flow.hookPlan()).toMatchObject({ needed: true, update: true });
    await flow.hookApply();
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: `${CMD} stop`, timeout: 5 }] }]);
    expect(await flow.hookPlan()).toMatchObject({ needed: false, update: false });
  });

  // F5 item 4: the dev app and the packaged app each run the other's hook happily; neither offers to swap it.
  describe('the other build\'s hook', () => {
    const settingsWith = (name: string, cmd: string) => {
      const file = path.join(tmp, name);
      fs.writeFileSync(file, JSON.stringify({ hooks: {
        Stop: [{ hooks: [{ type: 'command', command: `${cmd} stop`, timeout: 5 }] }],
        Notification: [{ hooks: [{ type: 'command', command: `${cmd} notification`, timeout: 5 }] }]
      } }, null, 2) + '\n');
      return file;
    };

    it('is left alone while its script is on disk: no update, nothing needed', async () => {
      const script = path.join(tmp, 'Other "build"', 'out/hook/switchboard-hook.js');
      fs.mkdirSync(path.dirname(script), { recursive: true });
      fs.writeFileSync(script, '');
      const file = settingsWith('other-build.json', hookCommand(ELECTRON, script));
      const before = fs.readFileSync(file, 'utf8');
      expect(await hookSetup(file, CMD, path.join(tmp, 'data', 'backups')).hookPlan()).toMatchObject({ needed: false, update: false });
      await hookSetup(file, CMD, path.join(tmp, 'data', 'backups')).hookApply();
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
    });

    it('is offered as an update once its script is gone', async () => {
      const file = settingsWith('gone-build.json', hookCommand(ELECTRON, path.join(tmp, 'gone/out/hook/switchboard-hook.js')));
      expect(await hookSetup(file, CMD, path.join(tmp, 'data', 'backups')).hookPlan()).toMatchObject({ needed: true, update: true });
    });
  });
});
