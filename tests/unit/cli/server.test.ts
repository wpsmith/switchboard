// cliHandler for `switchboard status` (ask-for-status spec 5.9): argv in, `{ exit, stdout, stderr }` out, no socket.
// MOCK: FakeCore (tests/fixtures/snapshot-core.json) stands in for Core behind the real registry and built-ins;
// nothing is typed anywhere, and with --wait it answers at once with no reply.
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FakeCore } from '../../../src/main/fake-core';
import { registerBuiltins } from '../../../src/main/commands/builtins';
import { SEND_OFF } from '../../../src/main/commands/registry';
import { cliHandler } from '../../../src/main/cli/server';

const FIXTURE = fs.readFileSync(path.resolve(__dirname, '../../fixtures/snapshot-core.json'), 'utf8');

describe('switchboard status', () => {
  let f: FakeCore, cli: (...argv: string[]) => ReturnType<ReturnType<typeof cliHandler>>;
  beforeEach(async () => {
    f = FakeCore.fromFile(FIXTURE);
    registerBuiltins(f.commands, f.api, { focusWindow: () => {}, toWindow: () => {} });
    const handle = cliHandler(f.commands, async () => (await f.api.getSnapshot()).settings, '1');
    cli = (...argv) => handle({ argv, cwd: '/' });
    await f.api.updateSettings({ cli: { allowSend: true } });
  });

  it('needs cli.allowSend: SEND_OFF, exit 1', async () => {
    await f.api.updateSettings({ cli: { allowSend: false } });
    expect(await cli('status', 'claymore-b8')).toEqual({ exit: 1, stdout: '', stderr: `${SEND_OFF}\n` });
  });

  it('sends: the receipt on stdout, exit 0; asked again, the why line on stderr and nothing on stdout while pending', async () => {
    const r = await cli('status', 'clay');
    expect(r.exit, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Asked for status at \d\d:\d\d\. Typed into tmux pane .+\n$/);
    expect(r.stderr).toBe('');
    const again = await cli('status', 'claymore-b8', '--wait');   // shown instead: --wait returns at once
    expect(again).toEqual({ exit: 0, stdout: '', stderr: expect.stringMatching(/^Asked at \d\d:\d\d, less than a minute ago; claymore-b8 hasn't replied yet\.\n$/) });
    expect((await cli('status', 'claymore-b8', '--fresh')).stdout).toMatch(/^Asked for status at \d\d:\d\d \(Ask anyway\)\./);
  });

  it('--wait with no reply in time: the receipt on stderr, exit 3', async () => {
    const r = await cli('status', 'cutlass', '--wait', '--timeout', '1');
    expect(r).toEqual({ exit: 3, stdout: '', stderr: expect.stringMatching(/^Asked for status at .+\nNo reply came in time \(it was still asked\)\.\n$/) });
  });

  it('--json prints the result object', async () => {
    const r = await cli('status', 'ae-d2', '--json');
    expect(r.exit).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ asked: true, receipt: expect.stringMatching(/^Asked for status/) });
  });

  it('none or several agents match: exit 2 with the names; a blocked agent: the reason, exit 1', async () => {
    const several = await cli('status', 'stretch');
    expect(several).toEqual({ exit: 2, stdout: '', stderr: 'Several agents match stretch: stretch-3f, stretch-81.\n' });
    const none = await cli('status', 'infra-tf-5e');
    expect(none.exit).toBe(2);
    expect(none.stderr).toMatch(/^There's no agent infra-tf-5e\. Agents: ae-d2, claymore-b8, cutlass, /);
    expect((await cli('status')).exit).toBe(2);
    expect(await cli('status', 'stretch-81')).toEqual({ exit: 1, stdout: '', stderr: "It isn't in tmux or herdr, so Switchboard can read it but can't type into it.\n" });
  });

  it('--help lists status with its arguments and the queued rule', async () => {
    const { stdout } = await cli('--help');
    expect(stdout).toContain('  status [agent] [--id x] [--fresh] [--wait] [--timeout x]\n      Agent: Ask for Status\n');
    expect(stdout).toContain('status --wait returns at once when it shows an update instead, as when its prompt is waiting to be typed ("Waiting to ask").\n');
  });
});
