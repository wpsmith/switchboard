// A long thread opens on its newest messages, and older ones stay reachable a page at a time (spec 1, 3).
// MOCK: FakeCore stands in for the real Core (see ./app.ts); it pages its fixture thread like the store does.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const N = 1200; // newest page 700-1199, then 200-699, then 0-199
const thread = Array.from({ length: N }, (_, n) => ({ id: `long-${n}`, sessionId: CLAYMORE, kind: 'agent', ts: 1795000000000 + n * 1000, text: `Line ${n}` }));
const todo = { itemId: 'long-3', sessionId: CLAYMORE, done: false, createdAt: 1795100000000, text: 'Line 3' };
let f: FakeApp, dir: string;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-paging-'));
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, todos: [todo], threads: { ...BASE.threads, [CLAYMORE]: thread } }));
  f = await launchFake(file);
});
test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const top = (id: string) => f.window.locator(`#msg-${id}`).evaluate((el) => el.getBoundingClientRect().top);

test('a long thread shows its newest message, and Earlier messages loads older ones in place', async () => {
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'claymore-b8' }).click();
  await expect(f.window.locator('#msg-long-1199')).toBeInViewport();
  await expect(f.window.locator('#msg-long-699')).toHaveCount(0);
  const earlier = f.window.getByRole('button', { name: 'Earlier messages' });

  await f.window.locator('.msgs').evaluate((b) => (b.scrollTop = 0));
  await expect(earlier).toBeInViewport();
  const before = await top('long-700');
  await earlier.click();
  await expect(f.window.locator('#msg-long-200')).toBeAttached();
  expect(Math.abs((await top('long-700')) - before)).toBeLessThan(2);
  await expect(f.window.locator('#msg-long-199')).toHaveCount(0);

  await f.window.locator('.msgs').evaluate((b) => (b.scrollTop = 0));
  await earlier.click();
  await expect(f.window.locator('#msg-long-0')).toBeAttached();
  await expect(earlier).toHaveCount(0); // the session's first message is loaded
  await expect(f.window.locator('.msgs .m')).toHaveCount(N);
});

test("a to-do's old message pages back until the thread shows it, and flashes", async () => {
  await f.window.locator('.side .todo-row .item[data-msg="long-3"]').click();
  await expect(f.window.locator('#msg-long-3')).toHaveClass(/\bflash\b/);
  await expect(f.window.locator('#msg-long-3')).toBeInViewport();
});
