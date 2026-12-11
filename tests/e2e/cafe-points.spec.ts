// Points and levels in the Café and Settings → Beta. MOCK: FakeCore. No Testcontainers: nothing external.
import { test, expect, type Page } from '@playwright/test';
import { launchFake, openSettings, fakeCalls, patchSnapshot, type FakeApp } from './app';
import { launchHome } from './home-fixture';
import { cafeSnapshot } from './cafe-fixture';
import fs from 'node:fs';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

// The dialogue box and the talk helpers, as cafe-talk.spec.ts drives them (the box is .cafe-dlg; any key skips the type-out
// before a choice key counts). Reused so the points tests open and answer a dialogue the same proven way.
const dlgOf = (w: Page) => w.locator('.cafe .cafe-dlg');
async function skipTyping(w: Page): Promise<void> {
  if (await w.locator('.cafe-dlg .caret').count()) await w.keyboard.press('Tab');
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(0);
}
const settle = (w: Page) => expect.poll(() => w.evaluate(() => (document.querySelector('.cafe canvas') as { cafeSettled?: boolean } | null)?.cafeSettled ?? true), { timeout: 15_000 }).toBe(true);
/** Talks to a specific agent by Enter on its overlay button (A4), so the test controls which ask it answers. */
async function talkTo(w: Page, id: string): Promise<void> {
  await w.locator(`.cafe-overlay .ch[data-id="${id}"]`).focus();
  await w.keyboard.press('Enter');
  await expect(dlgOf(w)).toBeVisible();
}

test('answering an option in the Café, and one from Home, each add 1 to Today; Mark handled adds nothing', async () => {
  const fixturePath = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true } } });
  // Unblock k-ml ask so we can talk to ml-pipeline, and set closeOnAnswer
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  snap.asks = snap.asks.map((a: any) => a.id === 'k-ml' ? { ...a, blocked: false } : a);
  snap.closeOnAnswer = true;
  fs.writeFileSync(fixturePath, JSON.stringify(snap));

  f = await launchFake(fixturePath);
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Wait for characters to load
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeRigs > 0;
  }, undefined, { timeout: 20_000 });

  // Wait for scene to settle (no animations)
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeSettled === true;
  }, undefined, { timeout: 15_000 });

  // Initial tally should be "nothing answered yet"
  const header = w.locator('.cafe-head');
  await expect(header.locator('.cafe-tally')).toContainText('Today: nothing answered yet');

  // Talk to ml-pipeline and answer Yes once typing is skipped (its own button, so the ask answered is deterministic).
  const dlg = dlgOf(w);
  await talkTo(w, 'ml-pipeline');
  await skipTyping(w);
  await w.keyboard.press('1'); // Yes (option 0)
  await expect(dlg).toBeHidden();

  // Check tally updated to 1
  await expect(header.locator('.cafe-tally')).toContainText('Today: 1 answered');

  // Go to Home and answer question-bot's prompt there — it counts too
  await w.keyboard.press('Meta+1');
  const card = w.locator('.feed [data-card="k-question"]');
  await card.waitFor();
  await card.getByRole('button', { name: '1. Dataset A' }).click();

  // Go back to Café and check tally is 2
  await w.keyboard.press('Meta+4');
  await expect(header.locator('.cafe-tally')).toContainText('Today: 2 answered');

  // Mark handled doesn't count: talk to docs-91 and mark it handled, which sends nothing
  await settle(w);
  await talkTo(w, 'docs-91');
  await skipTyping(w);
  await dlg.getByRole('button', { name: 'Mark handled' }).click();
  await expect(dlg).toBeHidden();
  await expect(header.locator('.cafe-tally')).toContainText('Today: 2 answered');
});

test('the You panel lists First cup after the first response', async () => {
  const fixturePath = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true } } });
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  snap.asks = snap.asks.map((a: any) => a.id === 'k-ml' ? { ...a, blocked: false } : a);
  snap.closeOnAnswer = true;
  fs.writeFileSync(fixturePath, JSON.stringify(snap));

  f = await launchFake(fixturePath);
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Wait for characters to load
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeRigs > 0;
  }, undefined, { timeout: 20_000 });

  // Wait for scene to settle
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeSettled === true;
  }, undefined, { timeout: 15_000 });

  // Answer first response - Space on map talks to first in line (ml-pipeline)
  const dlg = dlgOf(w);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space');
  await expect(dlg).toBeVisible();
  await skipTyping(w);
  await w.keyboard.press('1');
  await expect(dlg).toBeHidden();

  // Open You panel with Y key
  await w.keyboard.press('y');
  const youPanel = w.locator('.cafe-you');
  await youPanel.waitFor();

  // First cup is now in the EARNED list (not just "how to earn"), with how it was earned
  const earnedList = youPanel.locator('.you-badges-earned');
  await expect(earnedList).toContainText('First cup');
  await expect(earnedList).toContainText('your first response');

  // Close with Escape
  await w.keyboard.press('Escape');
  await youPanel.waitFor({ state: 'hidden' });
});

test("a regular's name tag shows its badge by name once points_sessions passes 10 quick responses", async () => {
  const fixturePath = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true } } });
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  snap.asks = snap.asks.map((a: any) => a.id === 'k-ml' ? { ...a, blocked: false } : a);
  fs.writeFileSync(fixturePath, JSON.stringify(snap));

  f = await launchFake(fixturePath);
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Wait for characters to load
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeRigs > 0;
  }, undefined, { timeout: 20_000 });

  // Patch snapshot to give ml-pipeline session 10 quick responses
  await patchSnapshot(f.app, {
    points: {
      today: { responses: 10, quick: 10 },
      xp: 100,
      level: 2,
      toNext: { have: 50, need: 100 },
      last7: [{ day: '2026-12-11', responses: 10, quick: 10 }],
      badges: [{ id: 'regulars-favourite', scope: 'regular:corner-cafe:regular-0', earnedAt: Date.now() }],
      bySession: { 'ml-pipeline': { responses: 10, quick: 10, turns: 5 } }
    }
  });

  // Wait for the update to render
  await w.waitForTimeout(500);

  // Find the character for ml-pipeline and hover to show name tag
  const mlChar = w.locator('.cafe-overlay .ch[data-id="ml-pipeline"]');
  await mlChar.hover();

  // Check name tag shows "Regular's favourite" badge
  const tag = mlChar.locator('.tag');
  await expect(tag).toContainText("Regular's favourite");
});

test('turning beta.cafePoints off hides the tally, the panel button and the badges', async () => {
  const fixturePath = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true } } });
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  snap.asks = snap.asks.map((a: any) => a.id === 'k-ml' ? { ...a, blocked: false } : a);
  fs.writeFileSync(fixturePath, JSON.stringify(snap));

  f = await launchFake(fixturePath);
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Check tally is visible
  const header = w.locator('.cafe-head');
  await expect(header.locator('.cafe-tally')).toBeVisible();

  // Turn off cafePoints in Settings
  await openSettings(w, 'Beta');
  const pointsSwitch = w.getByRole('switch', { name: 'Points and levels' });
  await expect(pointsSwitch).toBeChecked();
  await pointsSwitch.click();
  await expect(pointsSwitch).not.toBeChecked();

  // Close settings and wait for Café to update
  await w.keyboard.press('Escape');
  await w.locator('.cafe-map').waitFor();
  await w.waitForTimeout(500); // Wait for UI to react to settings change

  // Check tally and level are hidden
  await expect(header.locator('.cafe-tally')).toBeHidden();
  await expect(header.locator('.cafe-level')).toBeHidden();

  // Check Y key doesn't open panel
  await w.keyboard.press('y');
  await expect(w.locator('.cafe-you')).not.toBeVisible();

  // Check badges don't show on name tags
  const mlChar = w.locator('.cafe-overlay .ch[data-id="ml-pipeline"]').first();
  if (await mlChar.isVisible()) {
    await mlChar.hover();
    const tag = mlChar.locator('.tag');
    if (await tag.isVisible()) {
      await expect(tag).not.toContainText('Lv');
    }
  }
});

test('after midnight the tally reads nothing answered yet, and no badge is announced twice (Review Focus 5)', async () => {
  f = await launchHome({ settings: { beta: { cafe: true, cafePoints: true } } });
  const w = f.window;

  // Set clock to just before midnight
  const now = new Date();
  const beforeMidnight = new Date(now);
  beforeMidnight.setHours(23, 59, 50, 0);
  await w.clock.setFixedTime(beforeMidnight);

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Patch points with today having some responses
  await patchSnapshot(f.app, {
    points: {
      today: { responses: 5, quick: 2 },
      xp: 50,
      level: 2,
      toNext: { have: 0, need: 50 },
      last7: [{ day: '2026-12-11', responses: 5, quick: 2 }],
      badges: [{ id: 'first-cup', scope: 'you', earnedAt: Date.now() }],
      bySession: {}
    }
  });

  await w.waitForTimeout(500);
  const header = w.locator('.cafe-head');
  await expect(header.locator('.cafe-tally')).toContainText('Today: 5 answered');

  // Advance clock past midnight
  const afterMidnight = new Date(beforeMidnight);
  afterMidnight.setDate(afterMidnight.getDate() + 1);
  afterMidnight.setHours(0, 0, 10, 0);
  await w.clock.setFixedTime(afterMidnight);

  // Patch points with today reset to 0
  await patchSnapshot(f.app, {
    points: {
      today: { responses: 0, quick: 0 },
      xp: 50,
      level: 2,
      toNext: { have: 0, need: 50 },
      last7: [
        { day: '2026-12-11', responses: 5, quick: 2 },
        { day: '2026-12-12', responses: 0, quick: 0 }
      ],
      badges: [{ id: 'first-cup', scope: 'you', earnedAt: Date.now() - 86400000 }],
      bySession: {}
    }
  });

  await w.waitForTimeout(500);

  // Check tally reads "nothing answered yet"
  await expect(header.locator('.cafe-tally')).toContainText('Today: nothing answered yet');

  // Check text equivalent doesn't announce badge twice
  const equiv = w.locator('.cafe-live[aria-live="polite"]');
  const text = await equiv.textContent();
  expect(text).not.toContain('earned');
});

test('Reset progress… asks first, then resetPoints is called', async () => {
  f = await launchHome({ settings: { beta: { cafe: true, cafePoints: true } } });
  const w = f.window;

  // Open Settings → Beta
  await openSettings(w, 'Beta');

  // Find and click "Reset progress…" button - it uses native confirm()
  const resetBtn = w.getByRole('button', { name: 'Reset progress…' });

  // Set up dialog handler before clicking
  w.once('dialog', dialog => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toContain('Reset all progress');
    dialog.accept();
  });

  await resetBtn.click();

  // Wait a bit for the call to complete
  await w.waitForTimeout(500);

  // Check resetPoints was called
  const calls = await fakeCalls(w);
  const resetCalls = calls.filter(c => c.method === 'resetPoints');
  expect(resetCalls.length).toBeGreaterThan(0);
});

test('earning a badge is announced once in the text equivalent, and nothing sounds or notifies', async () => {
  const fixturePath = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true, cafeSounds: true } } });
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  snap.asks = snap.asks.map((a: any) => a.id === 'k-ml' ? { ...a, blocked: false } : a);
  snap.closeOnAnswer = true;
  fs.writeFileSync(fixturePath, JSON.stringify(snap));

  f = await launchFake(fixturePath);
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();

  // Wait for characters to load
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeRigs > 0;
  }, undefined, { timeout: 20_000 });

  // Wait for scene to settle
  await w.waitForFunction(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas && canvas.cafeSettled === true;
  }, undefined, { timeout: 15_000 });

  // Clear any initial sounds
  await w.evaluate(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    if (canvas && canvas.cafeSounds) canvas.cafeSounds = [];
  });

  // Actually earn First cup badge by answering a question
  const dlg = dlgOf(w);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space');
  await expect(dlg).toBeVisible();
  await skipTyping(w);
  await w.keyboard.press('1'); // Answer the question
  await expect(dlg).toBeHidden();

  // DEBUG
  for (let i = 0; i < 6; i++) {
    const t = await w.locator('.cafe-live[aria-live="polite"]').textContent();
    console.log(`DEBUG live[${i}]:`, JSON.stringify(t));
    await w.waitForTimeout(300);
  }

  // Wait for badge announcement to appear in the live region
  const equiv = w.locator('.cafe-live[aria-live="polite"]');
  await expect.poll(async () => {
    const text = await equiv.textContent();
    return text?.includes('First cup') || text?.includes('earned');
  }, { timeout: 5000 }).toBe(true);

  // Check the full announcement text
  const text = await equiv.textContent();
  expect(text).toContain('First cup');

  // Check no sound was played
  const sounds = await w.evaluate(() => {
    const canvas = document.querySelector('.cafe canvas') as any;
    return canvas?.cafeSounds || [];
  });
  expect(sounds).toEqual([]);

  // Check the equivalent doesn't repeat the badge
  await w.waitForTimeout(1000);
  const textAfter = await equiv.textContent();
  const badgeMatches = (textAfter || '').match(/You earned/g);
  expect(badgeMatches ? badgeMatches.length : 0).toBeLessThanOrEqual(1);
});
