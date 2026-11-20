// Self-test of the acceptance harness's remote machine, launchAccept({ remote: true }) (tests/acceptance/harness.ts).
// MOCK: the container's `claude` (tests/stubs/claude) and `lavish-axi` stand in for the real ones (spec 7).
// sshd and tmux in the container are real; the ssh config and key are the harness's own, in temp folders.
// This must pass before stage 4 can fail for the right reason. Run: npm run test:accept -- --grep harness
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchAccept, type Accept } from './harness';

const run = promisify(execFile);
let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept({ remote: true }); });
test.afterEach(async () => { await acc?.close(); });

test.describe('harness remote', () => {
  test('testbox is reachable as the app reaches it, runs the stub in tmux, and the harness leaves no trace', async () => {
    const remote = acc.remote!;
    // What the app runs: ssh -F <SWITCHBOARD_SSH_CONFIG> testbox <command>, with BatchMode so nothing waits for input.
    const ssh = async (...cmd: string[]) =>
      (await run('ssh', ['-F', path.join(acc.root, 'ssh_config'), '-o', 'BatchMode=yes', 'testbox', ...cmd])).stdout;

    const s = await acc.addSession('rmt-self', { machine: 'testbox' });
    expect(JSON.parse(await ssh('claude', 'agents', '--json'))).toEqual([expect.objectContaining({
      pid: s.pid, sessionId: s.id, name: 'rmt-self', status: 'busy', cwd: '/home/dev/.fake/work/rmt-self' })]);
    expect(await ssh('tmux', 'list-panes', '-a', '-F', "'#{pane_pid} #{session_name}'")).toContain(`${s.pid} rmt-self\n`);

    // The transcript is where Claude Code keeps it, ~/.claude/projects/<encoded cwd>/<id>.jsonl.
    const transcript = `.claude/projects/-home-dev--fake-work-rmt-self/${s.id}.jsonl`;
    await s.say('Remote line one.');
    expect(JSON.parse(await ssh('cat', transcript)).message.content).toEqual([{ type: 'text', text: 'Remote line one.' }]);

    // Typed into the pane over ssh, it reaches received().
    await ssh('tmux', 'send-keys', '-t', 'rmt-self', '-l', "'use 2525'");
    await ssh('tmux', 'send-keys', '-t', 'rmt-self', 'Enter');
    await expect.poll(() => s.received()).toEqual(['use 2525']);

    // While paused, ssh can't get in, but the session still writes: appended in place, so a follower's offset holds.
    const inode = await remote.exec(['stat', '-L', '-c', '%i', transcript]);
    await remote.pause();
    await expect(run('ssh', ['-F', path.join(acc.root, 'ssh_config'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', 'testbox', 'true'], { timeout: 10_000 }),
      'a paused box does not answer').rejects.toThrow();
    await s.say('Written while paused.');
    await remote.unpause();
    expect(await remote.exec(['stat', '-L', '-c', '%i', transcript])).toBe(inode);
    expect((await ssh('cat', transcript)).trim().split('\n').map((l) => JSON.parse(l).message.content))
      .toEqual([[{ type: 'text', text: 'Remote line one.' }], 'use 2525', [{ type: 'text', text: 'Written while paused.' }]]);

    // A review of a remote session: served in the box on Lavish's port, and listed by its lavish-axi.
    const r = await acc.addReview({ file: 'remote-self.html', sessionName: 'rmt-self', listening: true, notes: [] });
    expect(r.file).toBe('/home/dev/.fake/work/rmt-self/.lavish/remote-self.html');
    expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:4387\/session\/[0-9a-f]{16}$/);
    expect(await ssh('lavish-axi')).toContain(`sessions[1]{file,status,url,pending_prompts,listener}:\n  ${r.file},open,"${r.url}",0,agent-listener\n`);
    expect(await ssh('python3', '-c', `'import urllib.request; print(urllib.request.urlopen("${r.url}").read().decode())'`))
      .toContain('<title>remote-self</title>');

    // None of the above counts as installing something: changes() is empty.
    expect(await remote.changes()).toEqual([]);
    await ssh('touch', '.installed-by-someone');
    expect(await remote.changes()).toEqual(['/home/dev', '/home/dev/.installed-by-someone']);   // and its folder
  });
});
