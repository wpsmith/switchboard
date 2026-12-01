// Stage 4 acceptance: spec 2 (stage 4), 3 (nothing installed on remotes), 6.3 (catch-up), 6.8, 6.9 (machine panels), 6.10.
// Written first and committed red (A4); T29 turns them green. Each test quotes the spec lines it proves.
// MOCK: the container's `claude` (tests/stubs/claude) and `lavish-axi` stand in for Claude Code and Lavish Editor (spec 7).
// The remote machine `testbox` is a Testcontainers container with real sshd and tmux (tests/integration/harness),
// reached through the harness's own ssh config and key. Local tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept({ remote: true }); });
test.afterEach(async () => { await acc?.close(); });

const group = (machine: string) => acc.window.locator('.side .grp', { hasText: machine });

// Click the session's own row in its machine group, after asserting it's listed there.
// The sidebar redraws with each Snapshot, so the row is found and its group read in one go in the page, until it
// holds: a row Playwright found a moment before may have been replaced since (0.68.0 and 0.74.0 gates: heading null).
async function openSession(name: string, machine = 'testbox') {
  const row = acc.window.locator('.side .item.compact', { hasText: name }).first();
  await expect(row, `session ${name} is listed`).toBeVisible({ timeout: 15_000 });
  const heading = () => acc.window.evaluate((name) => {
    const el = [...document.querySelectorAll('.side .item.compact')].find((b) => b.textContent?.includes(name));
    let p = el && (el.closest('.swipe') ?? el).previousElementSibling; // a machine-group row sits in its swipe wrapper (Task G5)
    while (p && !p.classList.contains('grp')) p = p.previousElementSibling;
    return p?.querySelector('span')?.textContent ?? null;
  }, name);
  await expect.poll(heading, { message: `session ${name} is under machine ${machine}`, timeout: 15_000 }).toBe(machine);
  await row.click();
}

async function panelWith(...texts: string[]) {
  for (const p of await acc.panels()) {
    const body = await p.locator('body').innerText().catch(() => '');
    if (texts.every((t) => body.includes(t))) return p;
  }
  return undefined;
}

// Lines of the open thread, for order and duplicate checks.
const threadText = async () => acc.window.locator('.msgs').innerText();
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

test.describe('stage 4', () => {
  // Spec 2 (stage 4): "EC2 hosts over SSH, tmux and herdr there; machine status".
  // Spec 6.8: "Remote sessions work like local ones: list sessions, read transcripts, send to panes".
  // Spec 3 (goals): "Works the same for local and remote sessions, in tmux or herdr."
  // Prototype marker 7: "Machine heading: shows connected, signed out, unreachable or connecting".
  test('a remote session appears under its machine and can be answered', async () => {
    const s = await acc.addSession('rmt-ask', { machine: 'testbox' });
    await expect(group('testbox').locator('.mst'), 'testbox is connected').toHaveText('connected', { timeout: 20_000 });
    await openSession('rmt-ask');

    await s.say("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: 10_000 });
    const ask = acc.window.locator('.side .item', { hasText: 'rmt-ask', has: acc.window.locator('.snip') });
    await expect(ask.locator('.mlabel'), 'the remote ask carries its machine label').toHaveText('testbox');

    await expect.poll(async () => !!(await panelWith('rmt-ask', 'SMTP port')), { message: 'a panel for the remote ask', timeout: 10_000 }).toBe(true);
    const panel = (await panelWith('rmt-ask', 'SMTP port'))!;
    await panel.getByRole('button', { name: '1025', exact: true }).click();
    await expect.poll(() => s.received(), { message: 'the answer reached the remote pane', timeout: 10_000 }).toEqual(['1025']);
    await expect(acc.window.getByText('Waiting on you (0)')).toBeVisible();
  });

  // Spec 6.8: "Unreachable: a timeout, or the target isn't connected (for example, the instance is stopped)."
  // Spec 6.9: "Machine problem | panel".
  // Spec 6.3: "Byte offsets per file are stored, so a restart or reconnect continues where it left off. That is the
  //           catch-up after a machine was offline. A "Caught up on N messages" line marks the gap in the thread."
  // Prototype marker 8: "Catching up: after reconnecting, each session gets a "Caught up on N messages" line followed
  //           by what it wrote while the machine was offline. Nothing is lost".
  test('an unreachable machine is shown and catches up when it is back', async () => {
    test.setTimeout(300_000);
    const s = await acc.addSession('rmt-gap', { machine: 'testbox' });
    await s.say('Before the gap.');
    await expect(group('testbox').locator('.mst'), 'testbox is connected').toHaveText('connected', { timeout: 20_000 });
    await openSession('rmt-gap');
    await expect(acc.window.locator('.msgs').getByText('Before the gap.')).toBeVisible({ timeout: 10_000 });

    await acc.remote!.pause();
    await expect(group('testbox').locator('.mst'), 'testbox is unreachable within 30 s').toHaveText('unreachable', { timeout: 30_000 });
    await expect.poll(async () => !!(await panelWith('testbox')), { message: 'a machine panel for testbox', timeout: 10_000 }).toBe(true);
    await s.say('Offline line one.');
    await s.say('Offline line two.');
    await acc.remote!.unpause();

    await expect(acc.window.locator('.msgs').getByText(/Caught up on 2 messages/), 'the gap line').toBeVisible({ timeout: 120_000 });
    await expect(acc.window.locator('.msgs').getByText('Offline line two.')).toBeVisible({ timeout: 10_000 });
    await expect(group('testbox').locator('.mst')).toHaveText('connected');
    const text = await threadText();
    for (const line of ['Before the gap.', 'Offline line one.', 'Offline line two.']) expect(count(text, line), `${line} shows once`).toBe(1);
    const at = (t: string) => text.indexOf(t);
    expect(at('Before the gap.') < at('Caught up on 2 messages') && at('Caught up on 2 messages') < at('Offline line one.')
      && at('Offline line one.') < at('Offline line two.'), `the gap line comes before what was written offline:\n${text}`).toBe(true);
  });

  // Spec 2 (stage 4): "remote Lavish through a tunnel".
  // Spec 6.7: "Remote reviews go through an SSH tunnel to that machine's Lavish port".
  // Prototype marker 18: "A review on a remote machine is opened through an SSH tunnel to that machine's Lavish server."
  test('a remote review opens through a tunnel', async () => {
    await acc.addSession('rmt-rv', { machine: 'testbox' });
    const r = await acc.addReview({ file: 'remote-plan.html', sessionName: 'rmt-rv', listening: true, notes: [] });
    await openSession('rmt-rv');
    const open = acc.window.locator('.pins').getByRole('button', { name: 'Open review', exact: true });
    await expect(open, 'the pinned review ask offers Open review').toBeVisible({ timeout: 15_000 });
    await open.click();
    await expect(acc.window.locator('.tabs').getByRole('button', { name: `Review: ${r.title}`, exact: true })).toHaveClass(/\bon\b/);

    // The tunnel's local port is the builder's call, so match the page's path, then fetch it through the tunnel.
    const page = new URL(r.url).pathname;
    await expect.poll(async () => (await acc.webViews()).find((u) => u.startsWith('http://') && new URL(u).pathname === page) ?? '',
      { message: 'a web view shows the remote review page', timeout: 15_000 }).not.toBe('');
    const local = (await acc.webViews()).find((u) => new URL(u).pathname === page)!;
    expect(['127.0.0.1', 'localhost']).toContain(new URL(local).hostname);
    const body = await (await fetch(local)).text();
    expect(body, 'the page served in the container').toContain('<p>Served on testbox.</p>');
  });

  // Spec 2 (stage 4): "start sessions remotely".
  // Spec 6.10: "Remote commands are wrapped as ssh <host> "<command>"."
  // Prototype marker 20: "Machine: This Mac, or a host from your ~/.ssh/config"; "For a remote it's wrapped in ssh <host> "…"".
  test('a new session can be started on the remote', async () => {
    const dir = '/home/dev/.fake/work/remote-run';
    await acc.remote!.exec(['mkdir', '-p', dir]);
    await acc.window.locator('.newbtn') /* the sidebar's; the home pane has one too */.click();
    const machine = acc.window.getByLabel('Machine', { exact: true });
    await expect(machine.locator('option', { hasText: 'testbox' }), 'testbox is a machine choice').toHaveCount(1, { timeout: 15_000 });
    await machine.selectOption({ label: 'testbox' });
    await acc.window.getByLabel('Folder', { exact: true }).fill(dir);
    await acc.window.getByLabel('Session name', { exact: true }).fill('remote-run');
    await expect(acc.window.locator('#nscmd')).toHaveText(/^ssh testbox "tmux new-session/);
    await acc.window.getByRole('button', { name: 'Start session' }).click();

    await expect.poll(() => acc.remote!.tmux('list-sessions', '-F', '#{session_name}').catch(() => ''),
      { message: 'a tmux session on the container', timeout: 15_000 }).toContain('remote-run');
    expect((await acc.remote!.tmux('display-message', '-p', '-t', 'remote-run', '#{pane_current_path}')).trim()).toBe(dir);
  });

  // Spec 3 (anti-goal): "It needs anything installed on the remote machines."
  // Prototype marker 8: "one shared SSH connection per machine ... Nothing is installed on the remote."
  test('nothing was installed on the remote', async () => {
    const s = await acc.addSession('rmt-quiet', { machine: 'testbox' });
    await s.say('Ready when you are.');
    await expect(group('testbox').locator('.mst'), 'testbox is connected').toHaveText('connected', { timeout: 20_000 });
    await openSession('rmt-quiet');
    await expect(acc.window.locator('.msgs').getByText('Ready when you are.')).toBeVisible({ timeout: 10_000 });
    const box = acc.window.getByRole('textbox', { name: 'Message rmt-quiet' });
    await box.fill('carry on');
    await box.press('Enter');
    await expect.poll(() => s.received(), { timeout: 10_000 }).toEqual(['carry on']);
    await acc.window.waitForTimeout(5000);   // a few more polls of sessions, transcripts and reviews

    expect(await acc.remote!.changes(), 'the container differs from the image only under ~/.fake and /tmp').toEqual([]);
  });
});
