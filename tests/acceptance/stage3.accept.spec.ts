// Stage 3 acceptance: spec 2 (stage 3), 6.4 (review asks), 6.7, prototype markers 9, 17-19.
// Written first and committed red (A3); the stage's last task turns them green. Each test quotes the spec lines it proves.
// MOCK: tests/stubs/claude stands in for Claude Code, and tests/stubs/lavish-axi for Lavish Editor (spec 7);
// the harness serves each review page on a local port. tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

// Click the session's own row (not its Waiting on you row), after asserting it's listed.
async function openSession(name: string) {
  const row = acc.window.locator('.side .item.compact', { hasText: name }).first();
  await expect(row, `session ${name} is listed`).toBeVisible({ timeout: 10_000 });
  await row.click();
}

const reviewTab = (title: string) => acc.window.locator('.tabs').getByRole('button', { name: `Review: ${title}`, exact: true });

test.describe('stage 3', () => {
  // Spec 2 (stage 3): "Reviews in their session's thread and in "Waiting on you"; open inside the app".
  // Spec 6.4: "Review | a Lavish review whose listener is active for this session | none; open the review";
  //           "reviews with a listener ... are always blocked".
  // Spec 6.7: "A review tab per review opens the review URL in an Electron web view."
  // Prototype marker 17: "a Thread tab, plus one tab per review"; marker 18: "a built-in web view on the review's live Lavish page".
  test('a review an agent waits on is an ask, and opens inside the app', async () => {
    await acc.addSession('rv-wait');
    const r = await acc.addReview({ file: 'filters-panel.html', sessionName: 'rv-wait', listening: true, notes: [] });
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: 10_000 });
    const ask = acc.window.locator('.side .item', { hasText: 'rv-wait', has: acc.window.locator('.snip') });
    await expect(ask, 'the review is in Waiting on you').toBeVisible();
    await expect(ask.locator('.clock'), 'with a waiting clock').toBeVisible();
    await expect(ask.locator('.snip')).toContainText(r.title);

    await openSession('rv-wait');
    const open = acc.window.locator('.pins').getByRole('button', { name: 'Open review', exact: true });
    await expect(open, 'the pinned review ask offers Open review').toBeVisible();
    await open.click();
    await expect(reviewTab(r.title), 'the review tab is open').toHaveClass(/\bon\b/);
    await expect.poll(() => acc.webViews(), { message: 'a web view shows the review page', timeout: 10_000 }).toContain(r.url);
  });

  // Spec 6.7: "for a review with queued notes but no listener, the app can collect the notes by acting as the listener
  //           (lavish-axi poll, with --takeover if it has to), then type them into the session as one message. ...
  //           The app asks the user before doing it."
  // Prototype marker 18: ""Send the N notes as a message" appears when notes are queued but no agent is listening;
  //           it types them into the session."
  test('unsent notes can be relayed to the session, after confirming', async () => {
    const s = await acc.addSession('rv-relay');
    const note = 'Put the permit reference column first.';
    const r = await acc.addReview({ file: 'columns.html', sessionName: 'rv-relay', listening: false, notes: [note] });
    await openSession('rv-relay');
    await expect(reviewTab(r.title), 'the session has a tab for its review').toBeVisible({ timeout: 10_000 });
    await reviewTab(r.title).click();
    const relay = acc.window.getByRole('button', { name: 'Send the 1 notes to rv-relay as a message', exact: true });
    await expect(relay).toBeVisible();
    await relay.click();

    const confirm = acc.window.getByRole('dialog');
    await expect(confirm, 'the app asks before relaying').toBeVisible();
    expect(await s.received(), 'nothing is typed before confirming').toEqual([]);
    await confirm.getByRole('button', { name: /^Send/ }).click();

    await expect.poll(() => s.received(), { timeout: 10_000 }).toHaveLength(1);
    const [msg] = await s.received();
    expect(msg.startsWith(`My 1 notes on the review "${r.title}"`), msg).toBe(true);
    expect(msg).toContain(note);
  });

  // Spec 6.7: "Relaunching the session: for a review whose session isn't running, run
  //           claude <flags> --resume <session-uuid> in a new tmux session in that session's folder."
  // Prototype marker 9: "Reviews with no session ... choose Relaunch the session that made it";
  //           "Relaunching resumes that conversation in tmux with claude --resume."
  test('a review whose session has ended can relaunch it', async () => {
    const uuid = '30efa232-db81-49e5-85fe-8e0605e18b8c';
    const r = await acc.addReview({ file: 'issue-506.html', sessionName: null, listening: false, notes: [], lastSessionUuid: uuid });
    const dir = path.dirname(path.dirname(r.file));   // the ended session's folder: <dir>/.lavish/<file>
    await expect(acc.window.locator('.side .grp', { hasText: 'Reviews with no session' })).toBeVisible({ timeout: 10_000 });
    const orphan = acc.window.locator('.side .item', { hasText: r.title });
    await expect(orphan, 'the review is listed').toBeVisible();
    await orphan.click();
    const relaunch = acc.window.getByRole('button', { name: 'Relaunch the session that made it', exact: true });
    await expect(relaunch).toBeVisible();
    await relaunch.click();

    const argvLog = path.join(acc.stubState, 'argv.log');
    await expect.poll(() => fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').trimEnd().split('\n').at(-1) : '',
      { message: 'claude was relaunched', timeout: 10_000 }).toContain(`--resume ${uuid}`);
    const argv = fs.readFileSync(argvLog, 'utf8').trimEnd().split('\n').at(-1)!.split(' ');
    expect(argv).toEqual(expect.arrayContaining(['--dangerously-skip-permissions', '--verbose', '--chrome']));
    await expect.poll(() => acc.tmux('list-panes', '-a', '-F', '#{pane_current_path}'), { message: 'in a tmux pane in its folder' })
      .toContain(dir);
  });
});
