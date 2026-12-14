// The Café's pills: the points pill (spec 5.16, D1). No Testcontainers: happy-dom only.
// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest';
import { createHeader } from '../../../src/renderer/cafe/header';

test('the points pill sits after Quests, follows the tally, opens with the latest handler, and goes when points do', () => {
  const el = document.createElement('div');
  const h = createHeader(el, { onQuests: vi.fn(), onWhole: vi.fn(), onSounds: vi.fn() });
  const order = () => [...el.querySelectorAll('button')].map((b) => b.className);
  const first = vi.fn(), latest = vi.fn();
  h.update({ open: 1, questsOpen: false, tally: 'Today: nothing answered yet', level: 'Level 1', onYou: first });
  expect(order()).toEqual(['cafe-questbtn', 'cafe-tally', 'cafe-whole', 'cafe-sounds']); // next to Quests, in Tab order too (D1)
  const pill = el.querySelector<HTMLButtonElement>('.cafe-tally')!;
  expect(pill.textContent).toBe('Today: nothing answered yet · Level 1');

  h.update({ open: 1, questsOpen: false, tally: 'Today: 1 answered', level: 'Level 2', onYou: latest });
  expect(el.querySelector('.cafe-tally')).toBe(pill); // the same button, updated in place
  expect(pill.textContent).toBe('Today: 1 answered · Level 2');
  // A disclosure for the You panel (WCAG 4.1.2): named You, controls the panel, its state follows youOpen
  expect(pill.getAttribute('aria-label')).toBe('You: Today: 1 answered · Level 2');
  expect(pill.getAttribute('aria-controls')).toBe('cafe-you');
  expect(pill.getAttribute('aria-expanded')).toBe('false');
  h.update({ youOpen: true } as never);
  expect(pill.getAttribute('aria-expanded')).toBe('true');
  pill.click();
  expect(latest).toHaveBeenCalledTimes(1); // not the first render's handler, holding the first render's points
  expect(first).not.toHaveBeenCalled();

  h.update({ open: 1, questsOpen: false, tally: undefined, level: undefined, onYou: undefined }); // points off
  expect(order()).toEqual(['cafe-questbtn', 'cafe-whole', 'cafe-sounds']);
});

test('the Sounds pill shows the speaker icon, with on/off paths switching by aria-pressed (DA7)', () => {
  const el = document.createElement('div');
  const h = createHeader(el, { onQuests: vi.fn(), onSounds: vi.fn() });
  h.update({ open: 0, questsOpen: false, sounds: true });

  const sounds = el.querySelector<HTMLButtonElement>('.cafe-sounds')!;
  const svg = sounds.querySelector('svg')!;
  const onPath = svg.querySelector('.on');
  const offPath = svg.querySelector('.off');

  expect(svg).toBeTruthy();
  expect(onPath).toBeTruthy(); // the sound wave arcs
  expect(offPath).toBeTruthy(); // the X
  expect(sounds.textContent).toContain('Sounds'); // the label is still there

  // sounds on (aria-pressed="false"): .on shows, .off hidden
  expect(sounds.getAttribute('aria-pressed')).toBe('true');
  // The CSS `.cafe-sounds .off, .cafe-sounds[aria-pressed="true"] .on { display: none; }` hides .on when pressed="true"
  // We're testing the class structure here; the visual hide is in CSS.

  h.update({ open: 0, questsOpen: false, sounds: false });
  expect(sounds.getAttribute('aria-pressed')).toBe('false');
  // When pressed="false", .off is hidden by `.cafe-sounds .off`, and .on shows.
});
