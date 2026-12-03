// A Snapshot that changes nothing on screen mustn't rewrite it. The sidebar and the home feed redrew their whole
// HTML for every Snapshot, and Core pushed one each poll round: on a real day (a hundred sessions, 73 open asks,
// a 500-entry feed) the renderer sat at 100% CPU for hours. MOCK: FakeCore (see app.ts).
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { HOME_NOW, homeFixture } from './home-fixture';
import type { Ask, FeedEntry, Review, Session } from '../../src/shared/types';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** homeFixture grown to a busy day: 119 sessions (108 ended), 73 open asks, 25 reviews and 500 feed entries. */
function busyDay(now: number): string {
  const fx = JSON.parse(fs.readFileSync(homeFixture({ now }), 'utf8'));
  const base = fx.sessions as Session[];
  const sessions = Array.from({ length: 119 }, (_, k): Session => {
    const s = base[k % base.length]!;
    return { ...s, id: `${s.id}-${k}`, name: `${s.name}-${k}`, machine: fx.machines[k % 2].id, status: k < 108 ? 'ended' : s.status };
  });
  const sessionAsks = (fx.asks as Ask[]).filter((a) => a.sessionId);
  const asks = Array.from({ length: 73 }, (_, k): Ask => ({ ...sessionAsks[k % sessionAsks.length]!, id: `ask-${k}`, sessionId: sessions[k]!.id }));
  const feed = Array.from({ length: 500 }, (_, k): FeedEntry => {
    const e = (fx.feed as FeedEntry[])[k % fx.feed.length]!;
    return { ...e, item: { ...e.item, id: `${e.item.id}-${k}`, sessionId: sessions[k % sessions.length]!.id, ts: e.item.ts - k * 1000 } };
  });
  const reviews = Array.from({ length: 25 }, (_, k): Review => ({ ...(fx.reviews as Review[])[0]!, id: `rv-${k}`, title: `Review ${k}`, sessionId: k % 2 ? sessions[k]!.id : null }));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-busy-')), 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...fx, sessions, asks, feed, reviews }));
  return file;
}

test('the same Snapshot again rewrites neither the sidebar nor the home feed', async () => {
  const now = HOME_NOW;
  f = await launchFake(busyDay(now));
  const w = f.window;
  await w.clock.install({ time: now });
  await w.clock.pauseAt(now + 1000); // no clock ticks: only Snapshots redraw
  await w.reload();
  await expect(w.locator('.feed .fc').first()).toBeVisible();
  await expect(w.locator('.side .item').first()).toBeVisible();

  await w.evaluate(() => {
    const g = window as unknown as { __muts: Record<string, number> };
    g.__muts = { side: 0, main: 0 };
    for (const [k, id] of [['side', 'side-list'], ['main', 'main']] as const)
      new MutationObserver((rs) => (g.__muts[k] += rs.length)).observe(document.getElementById(id)!, { childList: true, subtree: true, characterData: true });
  });
  for (let i = 0; i < 5; i++) await patchSnapshot(f.app, {});
  await w.clock.runFor(1500); // the feed is fetched again a second after a Snapshot
  await w.waitForTimeout(500); // and its answer arrives
  expect(await w.evaluate(() => (window as unknown as { __muts: Record<string, number> }).__muts)).toEqual({ side: 0, main: 0 });

  // A real change still shows.
  await patchSnapshot(f.app, { asks: [] });
  await expect(w.locator('.side .none', { hasText: 'Nothing is waiting on you.' })).toBeVisible();
});
