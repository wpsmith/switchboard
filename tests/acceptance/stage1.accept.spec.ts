// Stage 1 acceptance: spec 1 (success), 2 (stage 1), 3 (anti-goals), 6.4, 6.5, 6.9, 6.10.
// Written first and committed red (A1); T22 turns them green. Each test quotes the spec lines it proves.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchAccept, STUB_READY_MS, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

// Assert the session is listed before clicking it, so a missing session fails as an assertion.
async function openSession(name: string) {
  const row = acc.window.getByText(name, { exact: true }).first();
  await expect(row, `session ${name} is listed`).toBeVisible({ timeout: 10_000 });
  await row.click();
}

// How long a new ask may take to show up. The spec sets no latency; discovery polls every 3 s, and on a busy Mac (load 20-80)
// discovery plus transcript reading has taken longer than the 5 s the plan first used (Ruling 40).
const DETECT_MS = 15_000;

async function panelsShowing(n: number, timeout = DETECT_MS) {
  await expect.poll(async () => (await acc.panels()).length, { message: `${n} panel(s) open`, timeout }).toBe(n);
  return acc.panels();
}

test.describe('stage 1', () => {
  // Spec 1: "Success: no ask goes unseen, ... and they can answer any session without hunting for its terminal."
  // Spec 6.4: "An ask went ahead if the session kept working after asking, as with "I'm going with 1025 for now and carrying on"."
  // Spec 6.9: "Asked and went ahead | panel"; "Each panel shows the session, what happened, up to two quick answers".
  // Spec 6.5: "Every sent message gets a receipt in the thread ("Typed into tmux pane claymore:1 at 09:18")."
  test('a went-ahead ask reaches the queue and a panel, and a panel answer types into the pane', async () => {
    const s = await acc.addSession('mailpit');
    await s.say("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: DETECT_MS });
    const [panel] = await panelsShowing(1);
    await panel.getByRole('button', { name: '1025', exact: true }).click();
    await expect.poll(() => s.received(), { timeout: STUB_READY_MS }).toEqual(['1025']);   // sender + stub: seconds under load
    await acc.window.getByText('mailpit', { exact: true }).first().click();
    await expect(acc.window.getByText(/^Typed into tmux pane .* at \d\d:\d\d$/)).toBeVisible();
    await expect(acc.window.getByText('Waiting on you (0)')).toBeVisible();
  });

  // Spec 6.4: "Wording like "waiting for you", "I'll wait" or "let me know before I continue" also counts as blocked".
  // Spec 6.9: "Blocked on you | panel and sound"; "blocked asks and failures stay until the user acts or dismisses them";
  //           "The menu bar count still holds everything."
  test('a blocked ask keeps its panel open', async () => {
    const s = await acc.addSession('schema');
    await s.say('Waiting for you to confirm the schema before I continue.');
    await s.setStatus('idle');
    const [panel] = await panelsShowing(1);
    // The body, not the title: the rules' title also quotes the question.
    await expect(panel.getByText('Waiting for you to confirm the schema before I continue.', { exact: true })).toBeVisible();
    await acc.window.waitForTimeout(10_000);
    expect(panel.isClosed(), 'the blocked panel is still open after 10 s').toBe(false);
    expect(await acc.panels()).toHaveLength(1);
    expect(await acc.trayTitle()).toBe('1');
  });

  // Spec 1: "an update they asked for is always findable".
  // Spec 6.9: "Update you asked for arrived, and you've moved on | panel"; "The user sent a message that asks for status
  //           ("update", "status", "where are you" and similar), and the next agent text reply arrives while they aren't
  //           looking at that session's thread."
  // Prototype marker 13: "This is where an update you asked for lands and stays".
  test('an update you asked for is findable after you move on', async () => {
    const a = await acc.addSession('export-a');
    await acc.addSession('export-b');
    await openSession('export-a');
    const box = acc.window.getByRole('textbox', { name: 'Message export-a' });
    await box.fill('give me an update');
    await box.press('Enter');
    await expect.poll(() => a.received(), { timeout: STUB_READY_MS }).toEqual(['give me an update']);
    await openSession('export-b');
    await a.say('Pass 3 is done.');
    await expect.poll(async () => {
      for (const p of await acc.panels()) {
        const text = await p.locator('body').innerText();
        if (text.includes('export-a') && text.includes('Pass 3 is done.')) return true;
      }
      return false;
    }, { message: "a panel for export-a with its update", timeout: 10_000 }).toBe(true);
    await openSession('export-a');
    await expect(acc.window.locator('.msgs').getByText('Pass 3 is done.')).toBeVisible();
  });

  // Spec 3 (anti-goal): "Text is typed into the wrong pane, or into a pane that isn't at Claude's input prompt."
  // Spec 6.5: "If Claude is showing a menu, ... don't type free text. The message isn't sent." It waits, and with
  // send.autoResend (default 1) it is resent once Claude's input box is back: exactly once, through the normal checks.
  test('a menu on screen holds the reply, which is typed exactly once when the input box is back', async () => {
    const a = await acc.addSession('menu-a');
    await a.setScreen('ask-menu');
    await openSession('menu-a');
    const box = acc.window.getByRole('textbox', { name: 'Message menu-a' });
    await box.fill('hello');
    await acc.window.locator('.compose').getByRole('button', { name: 'Send' }).click();
    await expect(acc.window.locator('.compose')).toContainText("Not sent yet — will resend when Claude's input box is back (1 of 1)");
    await acc.window.waitForTimeout(3000);
    expect(await a.received(), 'nothing is typed while the menu is up').toEqual([]);
    await a.setScreen('idle');                     // the menu goes away: the next screen read resends it
    await expect.poll(() => a.received(), { timeout: STUB_READY_MS }).toEqual(['hello']);
    await expect(acc.window.getByText(/^Typed into tmux pane .* at \d\d:\d\d$/)).toBeVisible();
    await expect(acc.window.locator('.compose .resends')).toBeHidden();
    await acc.window.waitForTimeout(11_000);       // two more screen reads: never a second time
    expect(await a.received()).toEqual(['hello']);
  });

  // send.autoResend 0: never sent on its own; it waits with Send again, which types it once.
  test('with resends off, a held reply waits for Send again', async () => {
    await acc.window.evaluate(() => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings({ send: { autoResend: 0 } }));
    const a = await acc.addSession('menu-b');
    await a.setScreen('ask-menu');
    await openSession('menu-b');
    const box = acc.window.getByRole('textbox', { name: 'Message menu-b' });
    await box.fill('hello');
    await box.press('Enter');
    const resends = acc.window.locator('.compose .resends');
    await expect(resends).toContainText('Still not sent — Claude is showing a menu. Send again?');
    await a.setScreen('idle');
    await acc.window.waitForTimeout(6000);         // a screen read with the box back: still not sent on its own
    expect(await a.received()).toEqual([]);
    await resends.getByRole('button', { name: 'Send again' }).click();
    await expect.poll(() => a.received(), { timeout: STUB_READY_MS }).toEqual(['hello']);
    await expect(resends).toBeHidden();
  });

  // Spec 4: "Sessions started outside tmux or herdr are read-only in the app."
  // Spec 6.2: "Each session is matched to the place replies go: ... or neither, which makes it read-only."
  // Prototype marker 16: "The thread stays readable, and the composer explains what to do."
  test('a session outside tmux is read-only', async () => {
    await acc.addSession('loose', { inTmux: false });
    await openSession('loose');
    await expect(acc.window.getByText("Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here.")).toBeVisible();
    // Spec 6.5 "The composer" (2026-11-20): "When a session can't take replies, the box is not shown at all."
    await expect(acc.window.locator('.compose textarea')).toHaveCount(0);
  });

  // Spec 6.4: "The user types a message into the session's terminal after the ask. This closes only the most recent
  //           open ask, marked "answered in terminal", and one click reopens it. Older open asks stay open."
  test('typing in the terminal closes only the newest ask', async () => {
    const a = await acc.addSession('asks-a');
    await a.say('Should the upload size limit be 10 MB or 25 MB?');
    await a.say('Which SMTP port should it use locally, 1025 or 2525?');
    await expect(acc.window.getByText('Waiting on you (2)')).toBeVisible({ timeout: DETECT_MS });
    await a.typeInTerminal('use 2525');
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible();
    await expect(acc.window.locator('.snip', { hasText: 'upload size limit' })).toBeVisible();
    await expect(acc.window.locator('.snip', { hasText: 'SMTP port' })).toHaveCount(0);
    await openSession('asks-a');
    await expect(acc.window.getByText('Answered in terminal')).toBeVisible();
  });

  // Spec 3 (anti-goal): "It is noisy: a notification every time a session finishes a turn."
  // Spec 6.9: "Session finished its turn | badge only; this replaces the Stop panels".
  // Prototype marker 7: "Right side: ... otherwise a count of unread messages".
  test('finished turns are badge only: no panel', async () => {
    const a = await acc.addSession('done-a');
    await acc.addSession('done-b');
    await openSession('done-b');
    await a.say('Done.');
    await a.setStatus('idle');
    await expect(acc.window.locator('.item', { hasText: 'done-a' }).locator('.unread')).toHaveText('1', { timeout: DETECT_MS });
    await acc.window.waitForTimeout(3000);
    expect(await acc.panels()).toEqual([]);
  });

  // Spec 2 (stage 1): "start a new local session".
  // Spec 4: "The user wants every interactive claude launch to run inside tmux or herdr with
  //         --dangerously-skip-permissions --verbose --chrome".
  // Spec 6.10: "folder ...; session name, made into a slug from the folder name; optional first message; tmux or herdr".
  test('a new session starts in tmux with the three flags', async () => {
    const dir = path.join(acc.root, 'work', 'accept-run-dir');
    fs.mkdirSync(dir, { recursive: true });
    const argvLog = path.join(acc.stubState, 'argv.log');
    const newBtn = acc.window.locator('.newbtn') /* the sidebar's; the home pane has one too */;
    await expect(newBtn).toBeVisible();
    await newBtn.click();
    await acc.window.getByLabel('Folder', { exact: true }).fill(dir);
    await acc.window.getByLabel('Session name', { exact: true }).fill('Accept Run');
    await acc.window.getByLabel('First message (optional)').fill('hello');
    await acc.window.getByRole('button', { name: 'Start session' }).click();
    await expect.poll(() => fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').trimEnd().split('\n').at(-1) : '')
      .toMatch(/--dangerously-skip-permissions --verbose --chrome hello$/);
    await expect.poll(() => acc.tmux('list-sessions', '-F', '#{session_name}')).toContain('accept-run');
    expect((await acc.tmux('display-message', '-p', '-t', 'accept-run', '#{pane_current_path}')).trim()).toBe(dir);
  });
});
