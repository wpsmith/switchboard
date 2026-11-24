// Show in terminal's new window (spec 6.9): the command lines it types and the AppleScript that types them.
// Nothing here runs osascript or opens a window; the hostile-name tests run the generated line through /bin/sh
// with printf in place of the command, to prove each word comes back exactly as given and nothing executes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { LocalRunner } from '../../../src/main/exec/runner';
import { SshRunner } from '../../../src/main/exec/ssh';
import { shellLine } from '../../../src/main/exec/quote';
import { herdrAttachArgv, openWindowCommand, pickApp, tmuxAttachArgv } from '../../../src/main/notify/terminal';

// Each hostile test spawns sh; on a busy Mac one spawn can take seconds.
vi.setConfig({ testTimeout: 60_000 });

const HOSTILE = `it's; $(touch PWN1) \`touch PWN2\` "q" \\ & | > PWN3 \n touch PWN4`;
const local = new LocalRunner({ tmuxPrefix: ['-L', 'sock'] });
const remote = (host: string) => new SshRunner({ host, controlDir: '/tmp/sb-501/ssh' });

/** The words /bin/sh reads from the line: the command word swapped for printf, run in an empty folder. */
function words(line: string): { words: string[]; files: string[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-term-'));
  const cmd = line.slice(0, line.indexOf(' '));
  const out = execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${line.slice(cmd.length + 1)}`], { cwd: dir, encoding: 'utf8' });
  const files = fs.readdirSync(dir);
  fs.rmSync(dir, { recursive: true });
  return { words: [cmd, ...out.split('\0').slice(0, -1)], files };
}

describe('command lines', () => {
  test('local tmux: the app socket prefix, attach to the exact session, then its window and pane', () => {
    expect(shellLine(local.terminalArgv(tmuxAttachArgv('mailpit', '%12')))).toBe(
      "tmux '-L' 'sock' 'attach-session' '-t' '=mailpit' ';' 'select-window' '-t' '%12' ';' 'select-pane' '-t' '%12'"
    );
  });

  test('remote tmux: ssh -t with the shared connection options and no BatchMode; the remote line quoted again', () => {
    const argv = remote('devbox').terminalArgv(tmuxAttachArgv('mailpit', '%3'));
    expect(argv).toEqual([
      'ssh', '-t', '-o', 'ConnectTimeout=10', '-o', 'ControlMaster=auto', '-o', 'ControlPath=/tmp/sb-501/ssh/%C', '-o', 'ControlPersist=10m',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '--', 'devbox',
      "tmux 'attach-session' '-t' '=mailpit' ';' 'select-window' '-t' '%3' ';' 'select-pane' '-t' '%3'"
    ]);
    expect(shellLine(argv)).toBe(
      "ssh '-t' '-o' 'ConnectTimeout=10' '-o' 'ControlMaster=auto' '-o' 'ControlPath=/tmp/sb-501/ssh/%C' '-o' 'ControlPersist=10m' " +
        "'-o' 'ServerAliveInterval=15' '-o' 'ServerAliveCountMax=2' '--' 'devbox' " +
        `'tmux '\\''attach-session'\\'' '\\''-t'\\'' '\\''=mailpit'\\'' '\\'';'\\'' '\\''select-window'\\'' '\\''-t'\\'' '\\''%3'\\'' '\\'';'\\'' '\\''select-pane'\\'' '\\''-t'\\'' '\\''%3'\\'''`
    );
  });

  test('herdr: agent attach on the pane id, locally and over ssh', () => {
    expect(shellLine(local.terminalArgv(herdrAttachArgv('w5:p1')))).toBe("herdr 'agent' 'attach' 'w5:p1'");
    expect(remote('devbox').terminalArgv(herdrAttachArgv('w5:p1')).at(-1)).toBe("herdr 'agent' 'attach' 'w5:p1'");
  });
});

describe('hostile names never execute', () => {
  test('a hostile tmux session name and pane id: the exact line, and sh reads them back as single words', () => {
    const argv = local.terminalArgv(tmuxAttachArgv(HOSTILE, `%1'$(touch PWN5)`));
    const line = shellLine(argv);
    expect(line).toBe(
      "tmux '-L' 'sock' 'attach-session' '-t' '=it'\\''s; $(touch PWN1) `touch PWN2` \"q\" \\ & | > PWN3 \n touch PWN4' ';' " +
        "'select-window' '-t' '%1'\\''$(touch PWN5)' ';' 'select-pane' '-t' '%1'\\''$(touch PWN5)'"
    );
    expect(words(line)).toEqual({ words: argv, files: [] });
  });

  test('a hostile host and session over ssh: the local shell gets the ssh argv back, the remote shell the tmux argv', () => {
    const host = `dev$(touch PWN6)'box`;
    const argv = remote(host).terminalArgv(tmuxAttachArgv(HOSTILE, '%1'));
    expect(argv.slice(-2)).toEqual([host, shellLine(tmuxAttachArgv(HOSTILE, '%1'))]);
    const local = words(shellLine(argv));
    expect(local).toEqual({ words: argv, files: [] });
    expect(words(local.words.at(-1)!)).toEqual({ words: tmuxAttachArgv(HOSTILE, '%1'), files: [] });
  });

  test('a hostile herdr pane', () => {
    const argv = herdrAttachArgv(HOSTILE);
    expect(words(shellLine(argv))).toEqual({ words: argv, files: [] });
  });
});

describe('the AppleScript', () => {
  test('iTerm: a new window with the default profile, the line typed in as argv item 1, never in the script', () => {
    const line = shellLine(tmuxAttachArgv(HOSTILE, '%1'));
    const [cmd, e, script, arg] = openWindowCommand('iterm', tmuxAttachArgv(HOSTILE, '%1'));
    expect([cmd, e, arg]).toEqual(['osascript', '-e', line]);
    expect(script).toBe(`on run argv
  tell application "iTerm2"
    set w to (create window with default profile)
    tell current session of w to write text (item 1 of argv)
    activate
  end tell
end run`);
  });

  test('Ghostty: a new window whose initial input is argv item 1 and a newline, never in the script', () => {
    const cmd = openWindowCommand('ghostty', tmuxAttachArgv(HOSTILE, '%1'));
    expect(cmd).toEqual(['osascript', '-e', `on run argv
  tell application "Ghostty"
    set cfg to new surface configuration
    set initial input of cfg to (item 1 of argv) & linefeed
    new window with configuration cfg
    activate
  end tell
end run`, shellLine(tmuxAttachArgv(HOSTILE, '%1'))]);
  });

  test('Terminal: do script with argv item 1, then activate', () => {
    const cmd = openWindowCommand('terminal', herdrAttachArgv(HOSTILE));
    expect(cmd).toEqual(['osascript', '-e', `on run argv
  tell application "Terminal"
    do script (item 1 of argv)
    activate
  end tell
end run`, shellLine(herdrAttachArgv(HOSTILE))]);
  });
});

describe('pickApp', () => {
  test('auto is iTerm, then Ghostty, else Terminal; an explicit choice wins without checking', () => {
    expect(pickApp('auto', () => true)).toBe('iterm');
    expect(pickApp('auto', (app) => app === 'ghostty')).toBe('ghostty');
    expect(pickApp('auto', () => false)).toBe('terminal');
    const never = () => {
      throw new Error('checked');
    };
    expect(pickApp('iterm', never)).toBe('iterm');
    expect(pickApp('ghostty', never)).toBe('ghostty');
    expect(pickApp('terminal', never)).toBe('terminal');
  });
});
