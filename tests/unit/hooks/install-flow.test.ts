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

  it('plans the notify.sh swap, applies it with a backup of the original bytes, then needs nothing', async () => {
    const file = path.join(tmp, 'settings.json');
    fs.writeFileSync(file, FIXTURE);
    const backups = path.join(tmp, 'data', 'backups');
    const flow = hookSetup(file, CMD, backups, () => new Date('2026-11-19T09:18:00.000Z'));

    const plan = await flow.hookPlan();
    expect(plan.needed).toBe(true);
    expect(plan.settingsPath).toBe(file);
    expect(plan.diff).toContain('notify.sh');
    expect(plan.diff).toContain('switchboard-hook');
    expect(fs.readFileSync(file, 'utf8')).toBe(FIXTURE); // planning never writes

    const { backupPath } = await flow.hookApply();
    expect(backupPath.startsWith(path.join(backups, 'claude-user') + path.sep)).toBe(true);
    expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(FIXTURE);
    expect(fs.readdirSync(tmp).filter((n) => n.includes('.switchboard-backup-'))).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(planHookEdit(FIXTURE, CMD).after);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: `${CMD} stop`, timeout: 5 }] }]);
    expect(after.hooks.Notification).toEqual([{ hooks: [{ type: 'command', command: `${CMD} notification`, timeout: 5 }] }]);

    expect((await flow.hookPlan()).needed).toBe(false);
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
