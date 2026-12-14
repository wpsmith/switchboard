// The You panel (spec 5.16, A11): every number and badge as text. No Testcontainers: happy-dom only.
// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest';
import { createYouPanel } from '../../../src/renderer/cafe/you';
import type { PointsSummary } from '../../../src/shared/points';

const week = (n: number[]) => n.map((r, i) => ({ day: `2026-12-${String(6 + i).padStart(2, '0')}`, responses: r, quick: r ? 1 : 0 })); // Sun 6th … Sat 12th
const points = (over: Partial<PointsSummary> = {}): PointsSummary => ({
  today: { responses: 3, quick: 1 }, xp: 320, level: 4, toNext: { have: 320, need: 500 },
  last7: week([2, 0, 0, 5, 0, 1, 3]), badges: [{ id: 'first-cup', scope: 'you', earnedAt: 0 }], bySession: {}, ...over
});

test('it shows the level, the bar with its numbers, today, the 7 days by local weekday (gaps as 0) and the badges', () => {
  const p = createYouPanel(document.body, { onClose: vi.fn(), onToggle: vi.fn() });
  p.open(points());
  const aside = document.querySelector('aside.cafe-you[aria-label="You"]')!;
  expect(aside.querySelector('.you-level p')!.textContent).toBe('Level 4 · 320 of 500 to level 5');
  expect([...aside.querySelectorAll('.you-meter > span')].map((e) => e.textContent)).toEqual(['300', '500']); // level 4 starts at 300
  expect((aside.querySelector('.you-bar-fill') as HTMLElement).style.width).toBe('10%'); // 20 of the 200 between
  expect(aside.querySelector('.you-today')!.textContent!.trim()).toBe('Today: 3 answered, 1 in under a minute');
  // 'YYYY-MM-DD' read as a local day: 2026-12-06 is a Sunday wherever this runs (as UTC midnight it'd be Saturday west of Greenwich)
  expect([...aside.querySelectorAll('.you-last7 li')].map((e) => e.textContent)).toEqual([
    'Sun: 2 answered, 1 quick', 'Mon: 0 answered, 0 quick', 'Tue: 0 answered, 0 quick', 'Wed: 5 answered, 1 quick',
    'Thu: 0 answered, 0 quick', 'Fri: 1 answered, 1 quick', 'Sat: 3 answered, 1 quick'
  ]);
  expect(aside.querySelector('.you-badges-earned')!.textContent).toContain('First cup');
  expect(aside.querySelector('.you-badges-not-earned')!.textContent).not.toContain('First cup');
  expect(aside.querySelector('.you-badges-not-earned')!.textContent).toContain('Century — 100 responses in all');
  p.close();
});

test('an open panel follows new points; Escape closes it and gives focus back; close(false) does not', () => {
  const onClose = vi.fn();
  const p = createYouPanel(document.body, { onClose, onToggle: vi.fn() });
  p.update(points()); // closed: nothing drawn
  expect(document.querySelector('.cafe-you')).toBeNull();
  p.open(points());
  p.update(points({ today: { responses: 4, quick: 1 } }));
  expect(document.querySelector('.you-today')!.textContent!.trim()).toBe('Today: 4 answered, 1 in under a minute');
  document.querySelector('.cafe-you')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(p.isOpen()).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
  p.open(points());
  p.close(false);
  expect(document.querySelector('.cafe-you')).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('its Close button closes it and focus goes back to what opened it; each open and close is told to the pill', () => {
  const pill = document.createElement('button');
  document.body.append(pill);
  pill.focus();
  const onClose = vi.fn(), onToggle = vi.fn();
  const p = createYouPanel(document.body, { onClose, onToggle });
  p.open(points());
  expect(document.querySelector('aside.cafe-you')!.id).toBe('cafe-you'); // the pill's aria-controls
  p.update(points({ today: { responses: 9, quick: 1 } }));
  const close = document.querySelector<HTMLButtonElement>('.cafe-you button.you-close')!; // kept by update
  expect(close.textContent).toBe('Close');
  close.focus();
  close.click();
  expect(p.isOpen()).toBe(false);
  expect(document.activeElement).toBe(pill); // back to the opener, not the map
  expect(onClose).not.toHaveBeenCalled();
  expect(onToggle.mock.calls).toEqual([[true], [false]]);
  pill.remove();
});
