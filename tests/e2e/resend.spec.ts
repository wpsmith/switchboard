// Held messages that resend on their own (send.autoResend), in the composer: waiting, sent, or given up with Send again.
// MOCK: FakeCore stands in for Core. Its send returns the fixture's held result and lists it in Snapshot.resends, as Core
// does; the tests patch that list the way Core changes it. tests/unit/core.test.ts covers Core's side.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, fakeCalls, launchFake, openAgent, patchSnapshot, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const WAITING = "Not sent yet — will resend when Claude's input box is back (1 of 1)";
let f: FakeApp, dir: string;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  const file = path.join(dir, 'snapshot.json');
  const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...base, sendResult: { ok: false, held: 'menu-showing', detail: WAITING, resend: 'r1' } }));
  f = await launchFake(file);
  await openAgent(f.window, 'claymore-b8');
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('hello there');
  await box.press('Enter');
});

test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const resends = () => f.window.locator('.compose .resends');
const box = () => f.window.getByRole('textbox', { name: 'Message claymore-b8' });

test('held: it waits above the box, says it will resend, and goes away once it is sent', async () => {
  await expect(resends()).toContainText('hello there');
  await expect(resends()).toContainText(WAITING);
  await expect(box()).toHaveValue(''); // it left the box: it waits above it, not in it
  await expect(f.window.locator('.compose > .held')).toBeHidden();
  await patchSnapshot(f.app, { resends: [] }); // Core resent it: its receipt is in the thread
  await expect(resends()).toBeHidden();
});

test('retries used up: Still not sent, Send again sends it', async () => {
  await expect(resends()).toContainText(WAITING);
  await patchSnapshot(f.app, {
    resends: [{ id: 'r1', sessionId: CLAYMORE, text: 'hello there', tries: 1, of: 1, state: 'gave-up', detail: "Claude's input box isn't showing" }]
  });
  await expect(resends()).toContainText("Still not sent — Claude's input box isn't showing. Send again?");
  await resends().getByRole('button', { name: 'Send again' }).click();
  await expect.poll(() => fakeCalls(f.window)).toContainEqual({ method: 'sendAgain', args: ['r1'] });
  await expect(resends()).toBeHidden();
});

test('Edit takes it off the list and puts it back in the box; Delete just takes it off', async () => {
  await resends().getByRole('button', { name: 'Edit' }).click();
  await expect(box()).toHaveValue('hello there');
  await expect(resends()).toBeHidden();
  await expect.poll(() => fakeCalls(f.window)).toContainEqual({ method: 'cancelResend', args: ['r1'] });
  await box().press('Enter');
  await expect(resends()).toContainText(WAITING);
  await resends().getByRole('button', { name: 'Delete' }).click();
  await expect(resends()).toBeHidden();
  await expect(box()).toHaveValue('');
});
