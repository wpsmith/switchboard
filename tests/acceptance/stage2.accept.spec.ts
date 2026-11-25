// Stage 2 acceptance: spec 2 (stage 2), 6.2 (first launch), 6.6, prototype markers 6, 10, 14.
// Written first and committed red (A2); T24 turns them green. Each test quotes the spec lines it proves.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchAccept, STUB_READY_MS, type Accept, type SeedFile } from './harness';

let acc: Accept;
test.afterEach(async () => { await acc?.close(); });

// Assert the session is listed before clicking it, so a missing session fails as an assertion.
async function openSession(name: string) {
  const row = acc.window.locator('.side').getByText(name, { exact: true }).first();
  await expect(row, `session ${name} is listed`).toBeVisible({ timeout: 10_000 });
  await row.click();
}

const msg = (text: string) => acc.window.locator('.msgs .m', { hasText: text });

test.describe('stage 2', () => {
  // Spec 2 (stage 2): "The app's own message store (thread text only)".
  // Spec 6.6: "The store keeps: machines, sessions, thread items (text only, with the transcript uuid)".
  // Prototype marker 13: "That way threads, to-dos and saved answers survive Claude's 30-day cleanup."
  test('threads survive a restart and Claude deleting the transcript', async () => {
    acc = await launchAccept();
    const s = await acc.addSession('keep');
    await s.say('Pass 1 is done.');
    await s.say('Pass 2 is done.');
    await openSession('keep');
    await expect(msg('Pass 2 is done.')).toBeVisible({ timeout: 5000 });
    await acc.restart();
    const projects = path.join(acc.root, 'projects');
    const file = fs.readdirSync(projects, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${s.id}.jsonl`))!;
    fs.rmSync(path.join(projects, file));
    await acc.window.waitForTimeout(3000);         // give the follower time to notice the file is gone
    await openSession('keep');
    await expect(msg('Pass 1 is done.')).toBeVisible({ timeout: 5000 });
    await expect(msg('Pass 2 is done.')).toBeVisible();
  });

  // Spec 2 (stage 2): "to-dos; saved answers; links between asks and replies".
  // Spec 6.6: "Saved answers and to-dos are kept until the user deletes them."
  // Prototype marker 14: "Click it and it fills in teal with a check, and the item joins your To do list (marker 6)."
  // Prototype marker 10: "To save one, answer an ask, then click "Save answer" above your reply in the thread."
  //                      "Search matches the question, the answer and the session name."
  test('to-dos and saved answers persist and are searchable', async () => {
    acc = await launchAccept();
    const s = await acc.addSession('keeper');
    await s.say('Pass 3 is done.');
    await s.say('Which SMTP port should it use locally, 1025 or 2525?');
    await openSession('keeper');

    const td = msg('Pass 3 is done.').locator('.tdbtn');
    await expect(td).toHaveAttribute('aria-pressed', 'false', { timeout: 5000 });
    await td.click();
    await expect(td, 'the to-do icon is on').toHaveAttribute('aria-pressed', 'true');
    await expect(acc.window.locator('.side').getByText('To do (1)')).toBeVisible();

    await acc.window.locator('.pins').getByRole('button', { name: '1025', exact: true }).click();
    // The receipt says the sender is done: its checks, the paste and Enter, each a process of its own, which took over
    // 5 s at load 200. Then the stub, which forks per message, records it.
    await expect(acc.window.locator('.msgs .receipt', { hasText: /^Typed into tmux pane / })).toBeVisible({ timeout: STUB_READY_MS });
    await expect.poll(() => s.received(), { timeout: STUB_READY_MS }).toEqual(['1025']);
    await acc.window.locator('.msgs').getByRole('button', { name: 'Save answer' }).click();

    await acc.restart();
    await expect(acc.window.locator('.side').getByText('To do (1)')).toBeVisible({ timeout: 10_000 });
    await expect(acc.window.locator('.side .todo-row', { hasText: 'Pass 3 is done.' })).toBeVisible();
    await acc.window.locator('.side [data-saved]').click();
    await acc.window.getByRole('searchbox', { name: 'Search saved answers' }).fill('port');
    const found = acc.window.locator('.sv', { hasText: 'Which SMTP port should it use locally, 1025 or 2525?' });
    await expect(found).toBeVisible();
    await expect(found).toContainText('1025');
  });

  // Spec 6.2: "First launch: the app imports the thread text of every transcript still on disk ...
  //           Asks from the last 48 hours come in open. Older ones come in closed, so "Waiting on you" isn't flooded".
  // Spec 6.2: "A session that has ended stays in the app with its thread (from the store), shown as ended."
  test('first launch imports history; only asks from the last 48 hours open', async () => {
    const seed: SeedFile[] = [
      { name: 'old-upload', ageHours: 72, lines: ['Should the upload size limit be 10 MB or 25 MB?'] },
      { name: 'new-smtp', ageHours: 1, lines: ['Which SMTP port should it use locally, 1025 or 2525?'] },
    ];
    acc = await launchAccept({ seedProjects: seed });
    // The seed landed as an ended session leaves it: dated files, and no agents.json rows.
    const projects = path.join(acc.root, 'projects');
    const ages = fs.readdirSync(projects, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
      .map((f) => Math.round((Date.now() - fs.statSync(path.join(projects, f)).mtimeMs) / 3_600_000)).sort((x, y) => x - y);
    expect(ages, 'seeded transcripts are 1 h and 72 h old').toEqual([1, 72]);
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: 10_000 });
    await expect(acc.window.locator('.side .snip', { hasText: 'SMTP port' })).toBeVisible();
    await expect(acc.window.locator('.side .snip', { hasText: 'upload size limit' })).toHaveCount(0);
    await openSession('old-upload');
    const ask = msg('Should the upload size limit be 10 MB or 25 MB?');
    await expect(ask).toBeVisible({ timeout: 5000 });
    await expect(ask, 'the 72 h ask came in closed').toHaveClass(/\basked\b.*\bdone\b/);
  });
});
