// Overlay unit tests: M4 (focus preservation), clocks (Option B), and Review Focus 3 (injection).
// No Testcontainers: uses happy-dom.
// @vitest-environment happy-dom
import { expect, test, vi, beforeEach } from 'vitest';
import { createOverlay } from '../../../src/renderer/cafe/overlay';
import type { CafeModel } from '../../../src/renderer/cafe/model';
import type { OverlayInfo } from '../../../src/renderer/cafe/overlay';
import type { Session, Ask } from '../../../src/shared/types';

beforeEach(() => {
  document.body.innerHTML = '<div id="scene"></div>';
});

test('M4: a Snapshot that changes the overlay keeps focus on the focused button', () => {
  const el = document.getElementById('scene')!;
  const overlay = createOverlay(el, {
    onTalk: vi.fn(),
    onNote: vi.fn(),
    onOpen: vi.fn(),
  });

  const model: CafeModel = {
    characters: [
      {
        id: 'docs-91',
        state: 'working',
        cell: { x: 5, z: 3 },
        face: 'north',
        anim: 'work',
        more: 0,
        blocked: false,
        offline: false,
        thinking: false,
      },
    ],
    line: [],
    quests: [],
    moreInLine: 0,
    chip: { inside: [], away: [] },
    notes: [],
    counts: { working: 1, resting: 0, outside: 0 },
    seats: new Map(),
  };

  const info: OverlayInfo = {
    session: (id: string) => ({ id, name: id, status: 'busy', machine: { id: 'm1', label: 'This Mac' } } as Session),
    member: (id: string) => ({ id, name: 'Rosa', personality: 'test', voice: 'test', model: 'female-a', variant: {}, scale: 1 }),
    machineLabel: (s: Session) => s.machine?.label || '',
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
  };

  overlay.update(model, info);

  // Focus the button
  const btn = document.querySelector('.ch[data-id="docs-91"]') as HTMLButtonElement;
  expect(btn).toBeTruthy();
  btn.focus();
  expect(document.activeElement).toBe(btn);

  // Store reference
  const elBefore = btn;

  // Update with changed state
  model.characters[0].state = 'resting';
  overlay.update(model, info);

  // Same element should still be focused (M4: focus preservation)
  expect(document.activeElement).toBe(elBefore);
  expect(document.activeElement).toBe(btn);

  overlay.dispose();
});

test('clocks (Option B): tick() updates shown [data-since] text, only when differs, hidden bubbles untouched', () => {
  const el = document.getElementById('scene')!;
  const overlay = createOverlay(el, {
    onTalk: vi.fn(),
    onNote: vi.fn(),
    onOpen: vi.fn(),
  });

  const since1 = Date.now() - 125000; // 2m 5s ago
  const since2 = Date.now() - 65000; // 1m 5s ago

  const model: CafeModel = {
    characters: [
      {
        id: 'docs-91',
        state: 'queued',
        cell: { x: 5, z: 3 },
        face: 'north',
        anim: 'idle',
        queueIndex: 0,
        ask: {
          id: 'ask1',
          sessionId: 'docs-91',
          kind: 'question',
          state: 'open',
          since: since1,
          message: 'Test',
          blocked: false,
          wentAhead: false,
        },
        more: 0,
        blocked: false,
        offline: false,
        thinking: false,
      },
      {
        id: 'api-7a',
        state: 'queued',
        cell: { x: 5, z: 4 },
        face: 'north',
        anim: 'idle',
        queueIndex: 1,
        ask: {
          id: 'ask2',
          sessionId: 'api-7a',
          kind: 'permission',
          state: 'open',
          since: since2,
          message: 'Test 2',
          blocked: false,
          wentAhead: false,
        },
        more: 0,
        blocked: false,
        offline: false,
        thinking: false,
      },
    ],
    line: [],
    quests: [],
    moreInLine: 0,
    chip: { inside: [], away: [] },
    notes: [],
    counts: { working: 0, resting: 0, outside: 0 },
    seats: new Map(),
  };

  const info: OverlayInfo = {
    session: (id: string) => ({ id, name: id, status: 'busy', machine: { id: 'm1', label: 'This Mac' } } as Session),
    member: (id: string) => ({ id, name: 'Rosa', personality: 'test', voice: 'test', model: 'female-a', variant: {}, scale: 1 }),
    machineLabel: (s: Session) => s.machine?.label || '',
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
  };

  overlay.update(model, info);

  // Manually add [data-since] elements to simulate bubbles
  const btn1 = document.querySelector('.ch[data-id="docs-91"]') as HTMLButtonElement;
  const btn2 = document.querySelector('.ch[data-id="api-7a"]') as HTMLButtonElement;

  // Create bubbles with clocks
  const bubble1 = document.createElement('div');
  bubble1.className = 'bubble';
  const clock1 = document.createElement('span');
  clock1.setAttribute('data-since', since1.toString());
  clock1.textContent = 'initial';
  bubble1.appendChild(clock1);
  btn1.appendChild(bubble1);

  const bubble2 = document.createElement('div');
  bubble2.className = 'bubble';
  bubble2.hidden = true; // Hidden bubble
  const clock2 = document.createElement('span');
  clock2.setAttribute('data-since', since2.toString());
  clock2.textContent = 'initial';
  bubble2.appendChild(clock2);
  btn2.appendChild(bubble2);

  // Record initial text
  const initialText1 = clock1.textContent;
  const initialText2 = clock2.textContent;

  // Call tick
  overlay.tick();

  // Verify the text changed for shown clock only
  expect(clock1.textContent).not.toBe(initialText1);
  expect(clock1.textContent).toBe('2m'); // 125s / 60 = 2m

  // Hidden clock unchanged
  expect(clock2.textContent).toBe(initialText2);

  overlay.dispose();
});

test('Review Focus 3: names with markup, quotes, and special chars show as text, no injection', () => {
  const el = document.getElementById('scene')!;
  const overlay = createOverlay(el, {
    onTalk: vi.fn(),
    onNote: vi.fn(),
    onOpen: vi.fn(),
  });

  const maliciousName = '<img src=x onerror=alert(1)>';
  const quotesName = '"quotes" & <b>bold</b>';

  const model: CafeModel = {
    characters: [
      {
        id: maliciousName,
        state: 'working',
        cell: { x: 5, z: 3 },
        face: 'north',
        anim: 'work',
        more: 0,
        blocked: false,
        offline: false,
        thinking: false,
      },
    ],
    line: [],
    quests: [],
    moreInLine: 0,
    chip: { inside: [], away: [] },
    notes: [],
    counts: { working: 1, resting: 0, outside: 0 },
    seats: new Map(),
  };

  const info: OverlayInfo = {
    session: (id: string) => ({
      id,
      name: id,
      status: 'busy',
      machine: { id: 'm1', label: quotesName },
    } as Session),
    member: (id: string) => ({
      id,
      name: quotesName,
      personality: 'test',
      voice: 'test',
      model: 'female-a',
      variant: {},
      scale: 1,
    }),
    machineLabel: (s: Session) => s.machine?.label || '',
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
  };

  overlay.update(model, info);

  const btn = document.querySelector('.ch') as HTMLButtonElement;
  expect(btn).toBeTruthy();

  // Check no img elements created
  const imgs = el.querySelectorAll('img');
  expect(imgs.length).toBe(0);

  // Check text shows literally
  const tagContent = btn.querySelector('.tag')?.textContent || '';
  expect(tagContent).toContain('<img src=x onerror=alert(1)>');
  expect(tagContent).toContain('"quotes" & <b>bold</b>');

  // Check aria-label
  const ariaLabel = btn.getAttribute('aria-label') || '';
  expect(ariaLabel).toContain(maliciousName);
  expect(ariaLabel).toContain(quotesName);

  // Check HTML is escaped
  const innerHTML = btn.innerHTML;
  expect(innerHTML).toContain('&lt;img');
  expect(innerHTML).toContain('&lt;b&gt;');
  expect(innerHTML).not.toContain('<img src=x onerror'); // No actual script tag
  expect(innerHTML).toMatch(/&lt;img src=x onerror=alert\(1\)&gt;/); // Escaped version is OK

  overlay.dispose();
});
