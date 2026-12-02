// Show in terminal's new window (spec 6.9): the command lines it types and the AppleScript that types them.
// Nothing here runs a process: osascript, a window, or the shell. Running the hostile lines through /bin/sh is
// tests/integration/terminal-words.int.test.ts.
import { describe, expect, test } from 'vitest';
import { LocalRunner } from '../../../src/main/exec/runner';
import { SshRunner } from '../../../src/main/exec/ssh';
import { shellLine } from '../../../src/main/exec/quote';
import { herdrAttachArgv, openWindowCommand, pickApp, tmuxAttachArgv } from '../../../src/main/notify/terminal';


const HOSTILE = `it's; $(touch PWN1) \`touch PWN2\` "q" \\ & | > PWN3 \n touch PWN4`;
const local = new LocalRunner({ tmuxPrefix: ['-L', 'sock'] });
const remote = (host: string) => new SshRunner({ host, controlDir: '/tmp/sb-501/ssh' });

describe('command lines', () => {
  test('local tmux: the app socket prefix, attach to the exact session, then its window and pane', () => {
    expect(shellLine(local.terminalArgv(tmuxAttachArgv('mailpit', '%12')))).toBe(
      "tmux '-L' 'sock' 'attach-session' '-t' '=mailpit' ';' 'select-window' '-t' '%12' ';' 'select-pane' '-t' '%12'"
    );
  });

  test('remote tmux: ssh -t with the shared connection options and no BatchMode; the remote line quoted again', () => {
    const argv = remote('devbox').terminalArgv(tmuxAttachArgv('mailpit', '%3'));
    expect(argv).toEqual([
      'ssh', '-t', '-o', 'ConnectTimeout=10', '-o', 'ControlMaster=no', '-o', 'ControlPath=/tmp/sb-501/ssh/%C',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '--', 'devbox',
      "tmux 'attach-session' '-t' '=mailpit' ';' 'select-window' '-t' '%3' ';' 'select-pane' '-t' '%3'"
    ]);
    expect(shellLine(argv)).toBe(
      "ssh '-t' '-o' 'ConnectTimeout=10' '-o' 'ControlMaster=no' '-o' 'ControlPath=/tmp/sb-501/ssh/%C' " +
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
  // The exact lines; tests/integration/terminal-words.int.test.ts runs them through /bin/sh to prove each word comes
  // back as given and nothing executes.
  test('a hostile tmux session name and pane id: the exact line', () => {
    const argv = local.terminalArgv(tmuxAttachArgv(HOSTILE, `%1'$(touch PWN5)`));
    expect(shellLine(argv)).toBe(
      "tmux '-L' 'sock' 'attach-session' '-t' '=it'\\''s; $(touch PWN1) `touch PWN2` \"q\" \\ & | > PWN3 \n touch PWN4' ';' " +
        "'select-window' '-t' '%1'\\''$(touch PWN5)' ';' 'select-pane' '-t' '%1'\\''$(touch PWN5)'"
    );
  });

  test('a hostile host and session over ssh: ssh gets the host, then the remote line as one argument', () => {
    const host = `dev$(touch PWN6)'box`;
    expect(remote(host).terminalArgv(tmuxAttachArgv(HOSTILE, '%1')).slice(-2)).toEqual([host, shellLine(tmuxAttachArgv(HOSTILE, '%1'))]);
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
