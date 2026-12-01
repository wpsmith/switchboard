// Ask for status acceptance: spec docs/specs/2026-11-25-ask-for-status-design.md, 5.2 and 5.4.
// Written first and committed red (A1); the renderer UI (W2) turns them green.
// MOCK: tests/stubs/claude stands in for Claude Code (main spec 7). tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import type { FeedEntry, Snapshot } from '../../src/shared/types';
import { launchAccept, type Accept } from './harness';

interface Inbox { getFeed(since: number): Promise<FeedEntry[]>; getSnapshot(): Promise<Snapshot> }

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

const DETECT_MS = 15_000;
/** A held prompt is resent on Core's next screen check (SCREEN_MS, 5 s): the receipt can take longer than that. */
const RECEIPT_MS = 15_000;

const feed = () => acc.window.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getFeed(0));
const snapshot = () => acc.window.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getSnapshot());

// Spec 5.2: "Otherwise it **sends** `status.prompt` ... and writes the receipt:
//   `Asked for status at 14:05[ (Ask anyway)]. Typed into tmux pane sw-dispatch:0[, over SSH].`"
// Spec 5.2: "**In the thread**, a `status` user item shows a "Status request" tag."
// Spec 5.2: "An `update` agent item gets a teal left edge and "Update you asked for · you asked at 13:52""
// Spec 5.2: "**The reply** arrives as an update card in Home ("New since you last looked")"
test('the header icon asks, the reply is marked', async () => {
  const s = await acc.addSession('infra-tf-5e');
  await s.setStatus('idle');

  // Wait for session to be discovered
  await expect.poll(async () => (await snapshot()).sessions.find((x) => x.name === 'infra-tf-5e')?.status,
    { message: 'infra-tf-5e is idle', timeout: DETECT_MS }).toBe('idle');

  // Open thread
  const row = acc.window.locator('.side').getByText('infra-tf-5e', { exact: true }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();

  // Wait for thread to open, then click the ask icon
  const askIcon = acc.window.locator('.head .aski');
  await askIcon.waitFor({ state: 'visible', timeout: 5000 });
  await askIcon.click();

  // Check for receipt
  const receipt = acc.window.locator('.receipt', { hasText: 'Asked for status at' });
  await expect(receipt).toBeVisible({ timeout: RECEIPT_MS });

  // Check for status request user message with tag
  const statusMsg = acc.window.locator('.m.me', { hasText: 'Status request' });
  await expect(statusMsg).toBeVisible();

  // Make the stub reply
  await s.say('All infrastructure is up. Terraform state is clean. No pending changes.');

  // Check reply shows "Update you asked for"
  const updateMsg = acc.window.locator('.msgs', { hasText: 'Update you asked for' });
  await expect(updateMsg).toBeVisible({ timeout: DETECT_MS });

  // Check Home shows it as an update card
  await expect.poll(async () => {
    const entries = await feed();
    return entries.some((e) => e.item.mark === 'update' &&
      e.item.text === 'All infrastructure is up. Terraform state is clean. No pending changes.');
  }, { message: 'update appears in home feed', timeout: DETECT_MS }).toBe(true);
});

// Spec 5.4: "**Recent:** title "Recent status", chip "From 14:02 · 3 min old".
//   Why: "Showing the status from 14:02, which you got 3 minutes ago."
//   More: "Updates under 5 minutes old are shown instead of asking again."
// Spec 5.4: "Both: ... **Ask anyway** (primary) ... "Nothing was typed into tmux pane x.""
test('asking again within 5 minutes shows the update', async () => {
  const s = await acc.addSession('docs-91');
  await s.setStatus('idle');

  await expect.poll(async () => (await snapshot()).sessions.find((x) => x.name === 'docs-91')?.status,
    { message: 'docs-91 is idle', timeout: DETECT_MS }).toBe('idle');

  const row = acc.window.locator('.side').getByText('docs-91', { exact: true }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();

  // Wait for thread to open, then first ask
  const askIcon = acc.window.locator('.head .aski');
  await askIcon.waitFor({ state: 'visible', timeout: 5000 });
  await askIcon.click();

  await expect(acc.window.locator('.receipt', { hasText: 'Asked for status at' })).toBeVisible({ timeout: RECEIPT_MS });
  // As test 1: Claude replies only after it has read the prompt (its echo in the transcript)
  await expect(acc.window.locator('.m.me', { hasText: 'Status request' })).toBeVisible();

  await s.say('Documentation review is 80% complete. Found 12 outdated sections.');

  await expect(acc.window.locator('.msgs', { hasText: 'Update you asked for' })).toBeVisible({ timeout: DETECT_MS });

  // Ask again - should show reuse card
  await askIcon.click();

  const reuseCard = acc.window.locator('.pins .reuse');
  await expect(reuseCard).toBeVisible({ timeout: 2000 });
  await expect(reuseCard).toContainText('Recent status');
  await expect(reuseCard).toContainText('which you got');

  // Check no second receipt (before Ask anyway)
  const receipts = await acc.window.locator('.receipt', { hasText: 'Asked for status at' }).count();
  expect(receipts).toBe(1);

  // Click Ask anyway
  const askAnyway = acc.window.locator('[data-ask-anyway]');
  await askAnyway.click();

  // Now there should be a second receipt with "(Ask anyway)"
  await expect(acc.window.locator('.receipt', { hasText: '(Ask anyway)' })).toBeVisible({ timeout: RECEIPT_MS });
});

// Spec 5.9: "| `agent.askStatus` | Agent: Ask for Status | `agentOpen` | ⇧⌘U (`cmd+shift+u`) |"
test('⇧⌘U does the same as the icon', async () => {
  const s = await acc.addSession('claymore-b8');
  await s.setStatus('idle');

  await expect.poll(async () => (await snapshot()).sessions.find((x) => x.name === 'claymore-b8')?.status,
    { message: 'claymore-b8 is idle', timeout: DETECT_MS }).toBe('idle');

  const row = acc.window.locator('.side').getByText('claymore-b8', { exact: true }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();

  // Wait for thread to open (agentOpen context must be true for the binding)
  const askIcon = acc.window.locator('.head .aski');
  await askIcon.waitFor({ state: 'visible', timeout: 5000 });

  // Press ⇧⌘U
  await acc.window.keyboard.press('Meta+Shift+U');

  // Check for receipt
  const receipt = acc.window.locator('.receipt', { hasText: 'Asked for status at' });
  await expect(receipt).toBeVisible({ timeout: RECEIPT_MS });
});
