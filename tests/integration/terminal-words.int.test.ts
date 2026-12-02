// Show in terminal's hostile names (spec 6.9), proven with the real /bin/sh: each generated line runs with printf in
// place of the command, in an empty folder, and must give back exactly the words it was built from, creating nothing.
// The exact lines are checked without a shell in tests/unit/notify/terminal.test.ts. This is in the int step because
// each check forks /bin/sh, and at load 100-400 one fork took over a minute in the unit step, which has no retry;
// nothing here waits on a clock, so the limit below only catches a hang.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { LocalRunner } from '../../src/main/exec/runner';
import { SshRunner } from '../../src/main/exec/ssh';
import { shellLine } from '../../src/main/exec/quote';
import { herdrAttachArgv, tmuxAttachArgv } from '../../src/main/notify/terminal';

vi.setConfig({ testTimeout: 300_000 });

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

describe('hostile names never execute', () => {
  test('a hostile tmux session name and pane id: sh reads them back as single words', () => {
    const argv = local.terminalArgv(tmuxAttachArgv(HOSTILE, `%1'$(touch PWN5)`));
    expect(words(shellLine(argv))).toEqual({ words: argv, files: [] });
  });

  test('a hostile host and session over ssh: the local shell gets the ssh argv back, the remote shell the tmux argv', () => {
    const host = `dev$(touch PWN6)'box`;
    const argv = remote(host).terminalArgv(tmuxAttachArgv(HOSTILE, '%1'));
    const local = words(shellLine(argv));
    expect(local).toEqual({ words: argv, files: [] });
    expect(words(local.words.at(-1)!)).toEqual({ words: tmuxAttachArgv(HOSTILE, '%1'), files: [] });
  });

  test('a hostile herdr pane', () => {
    const argv = herdrAttachArgv(HOSTILE);
    expect(words(shellLine(argv))).toEqual({ words: argv, files: [] });
  });
});
