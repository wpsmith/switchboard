// Overlay unit tests: M4 (focus preservation), clocks (Option B), and Review Focus 3 (injection).
// No Testcontainers: uses happy-dom.
// @vitest-environment happy-dom
import { expect, test, vi, beforeEach } from 'vitest';
import { createOverlay } from '../../../src/renderer/cafe/overlay';
import type { CafeModel } from '../../../src/renderer/cafe/model';
import type { OverlayInfo } from '../../../src/renderer/cafe/overlay';
import type { Session, Ask, Snapshot } from '../../../src/shared/types';
import type { PointsSummary } from '../../../src/shared/points';

beforeEach(() => {
  document.body.innerHTML = '<div id="scene"></div>';
});

// A minimal Snapshot for OverlayInfo: the overlay reads only snap.settings.beta.cafePoints and snap.points (5.16). Points
// are off unless a test turns them on, so the other tests' names and tags are the pointless ones.
const points: PointsSummary = {
  today: { responses: 0, quick: 0 }, xp: 0, level: 1, toNext: { have: 0, need: 50 }, last7: [],
  badges: [{ id: 'regulars-favourite', scope: 'regular:corner-cafe:rosa', earnedAt: 0 }, { id: 'old-friends', scope: 'regular:other-theme:rosa', earnedAt: 0 }],
  bySession: { w1: { responses: 3, quick: 3, turns: 5 } }
};
const snap = (cafePoints = false): Snapshot => ({ settings: { beta: { cafePoints } }, points } as unknown as Snapshot);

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
    machine: (id: string) => id,
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
    snap: snap(),
    themeId: 'corner-cafe',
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
    machine: (id: string) => id,
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
    snap: snap(),
    themeId: 'corner-cafe',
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
    machine: (id: string) => id,
    kindWords: (a: Ask) => 'Question',
    moreInside: '+2 more inside',
    moreInLine: '+1 more in line',
    notes: [],
    snap: snap(),
    themeId: 'corner-cafe',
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

// ---------- T2.7: the wired overlay's order, roving stops, notes and no-op updates ----------

const chr = (id: string, state: CafeModel['characters'][number]['state'], extra: Partial<CafeModel['characters'][number]> = {}) =>
  ({ id, state, cell: { x: 1, z: 1 }, face: 'north', anim: 'idle', more: 0, blocked: false, offline: false, thinking: false, ...extra }) as CafeModel['characters'][number];
const modelOf = (characters: CafeModel['characters']): CafeModel =>
  ({ characters, line: [], quests: [], moreInLine: 0, chip: { inside: [], away: [] }, notes: [], counts: { working: 0, resting: 0, outside: 0 }, seats: new Map() });
const note = { id: 'k-devbox', kind: 'machine', machine: 'devbox', sessionId: null, blocked: true, since: 0, state: 'open' } as unknown as Ask;
const infoOf = (notes: Ask[] = []): OverlayInfo => ({
  session: (id) => ({ id, name: `${id}!`, machine: 'local' }) as Session,
  member: (id) => ({ id: 'rosa', name: 'Rosa', personality: '', voice: '', model: 'female-a', variant: {}, scale: 1 }),
  machineLabel: () => 'This Mac',
  machine: (id) => (id === 'devbox' ? 'devbox' : '?'),
  kindWords: () => 'Permission prompt',
  moreInside: '', moreInLine: '', notes, snap: snap(), themeId: 'corner-cafe'
});
const ids = () => [...document.querySelectorAll<HTMLElement>('.cafe-overlay > button')].map((b) => `${b.dataset.id}:${b.tabIndex}`);

test('A2: buttons are in the groups’ Tab order, one stop each, whatever order they arrive in', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  overlay.update(modelOf([chr('w1', 'working'), chr('o1', 'outside')]), infoOf([note]));
  overlay.update(modelOf([chr('w1', 'working'), chr('o1', 'outside'), chr('t1', 'atTable'), chr('q1', 'queued'), chr('q2', 'queued'), chr('r1', 'resting')]), infoOf([note]));
  expect(ids()).toEqual(['q1:0', 'q2:-1', 't1:0', 'w1:0', 'r1:-1', 'o1:0', 'note-k-devbox:0']);
  overlay.dispose();
});

test('A2: the arrow keys move the stop within a group and keep it there across updates', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  const m = modelOf([chr('q1', 'queued'), chr('q2', 'queued'), chr('q3', 'queued'), chr('w1', 'working')]);
  overlay.update(m, infoOf());
  const q = (id: string) => document.querySelector<HTMLButtonElement>(`[data-id="${id}"]`)!;
  q('q1').focus();
  q('q1').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(document.activeElement).toBe(q('q2'));
  q('q2').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  q('q3').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); // the end: it stays
  expect(document.activeElement).toBe(q('q3'));
  overlay.update(m, infoOf());
  expect(ids()).toEqual(['q1:-1', 'q2:-1', 'q3:0', 'w1:0']);
  overlay.dispose();
});

test('the note says the machine is signed out; tags name the agent by its session name, offline on the chip', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  overlay.update(modelOf([chr('w1', 'working', { offline: true })]), infoOf([note]));
  const n = document.querySelector<HTMLButtonElement>('[data-id="note-k-devbox"]')!;
  expect([n.textContent, n.getAttribute('aria-label')]).toEqual(['devbox is signed out', 'devbox is signed out']);
  const b = document.querySelector<HTMLButtonElement>('[data-id="w1"]')!;
  expect([b.querySelector('.an')!.textContent, b.querySelector('.mach')!.textContent, b.querySelector('.mk')!.textContent]).toEqual(['w1!', 'This Mac offline', 'offline']);
  expect(b.getAttribute('aria-label')).toBe('w1!, working, offline, on This Mac. Rosa');
  overlay.dispose();
});

test('DA3: an ask blocked 10 minutes or more is late; under 10 it is not', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  const ask = (min: number) => ({ id: `a${min}`, blocked: true, since: Date.now() - min * 60_000 }) as Ask;
  overlay.update(modelOf([chr('q1', 'queued', { queueIndex: 0, ask: ask(10) }), chr('q2', 'queued', { queueIndex: 1, ask: ask(9) })]), infoOf());
  expect([...document.querySelectorAll('.mk')].map((e) => e.className)).toEqual(['mk ask late lead', 'mk ask']); // q1 is queueIndex 0, so also the lead (T4.9)
  overlay.dispose();
});

test('P5: the same model again, and the same places, write nothing', async () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  const m = modelOf([chr('q1', 'queued', { queueIndex: 0, ask: { id: 'a', blocked: true, since: Date.now() } as Ask }), chr('w1', 'working')]);
  overlay.update(m, infoOf([note]));
  overlay.place('w1', { x: 10, y: 20, w: 30, h: 40 }, { x: 0, y: 0 });
  const records: MutationRecord[] = [];
  const mo = new MutationObserver((l) => records.push(...l));
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  overlay.update(m, infoOf([note]));
  overlay.place('w1', { x: 10, y: 20, w: 30, h: 40 }, { x: 0, y: 0 });
  await Promise.resolve();
  records.push(...mo.takeRecords());
  expect(records.length).toBe(0);
  overlay.place('w1', { x: 11, y: 20, w: 30, h: 40 }, { x: 0, y: 0 });
  expect(mo.takeRecords().length).toBe(1); // the one transform
  mo.disconnect();
  overlay.dispose();
});

test('A2: a reordered line reorders the DOM and the arrow keys, by the model’s order within each group (fix round 1)', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  overlay.update(modelOf([chr('q1', 'queued', { queueIndex: 0 }), chr('q2', 'queued', { queueIndex: 1 }), chr('w1', 'working')]), infoOf());
  expect(ids()).toEqual(['q1:0', 'q2:-1', 'w1:0']);
  // the sort order flips: q2 is first in line now
  overlay.update(modelOf([chr('q2', 'queued', { queueIndex: 0 }), chr('w1', 'working'), chr('q1', 'queued', { queueIndex: 1 })]), infoOf());
  expect(ids()).toEqual(['q2:0', 'q1:-1', 'w1:0']);
  const q = (id: string) => document.querySelector<HTMLButtonElement>(`[data-id="${id}"]`)!;
  q('q2').focus();
  q('q2').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(document.activeElement).toBe(q('q1'));
  expect(ids()).toEqual(['q2:-1', 'q1:0', 'w1:0']);
  overlay.dispose();
});

// ---------- T3.7: the thanks mark and the depth order of moving characters ----------

test('thanks(id, line) shows the thanks mark with that line over the head; thanks(id, null) puts the state mark back', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  overlay.update(modelOf([chr('w1', 'working')]), infoOf());
  const mk = () => document.querySelector('[data-id="w1"] .over .mk')!;
  expect(mk().className).toBe('mk busy');
  overlay.thanks('w1', 'Cheers, boss!');
  expect(mk().className).toBe('mk thanks');
  expect(mk().textContent).toBe('Cheers, boss!');
  overlay.update(modelOf([chr('w1', 'working')]), infoOf()); // a Snapshot mid-beat keeps it
  expect(mk().className).toBe('mk thanks');
  overlay.thanks('w1', null);
  expect(mk().className).toBe('mk busy');
  overlay.dispose();
});

test('depth: a character lower on screen (nearer) stacks over a farther one; the DOM order stays the Tab order', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  overlay.update(modelOf([chr('q1', 'queued', { queueIndex: 0 }), chr('w1', 'working')]), infoOf());
  const z = (id: string) => Number(document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.style.zIndex);
  overlay.place('q1', { x: 0, y: 100, w: 20, h: 40 }, { x: 0, y: 0 }); // feet at 140
  overlay.place('w1', { x: 0, y: 150, w: 20, h: 40 }, { x: 0, y: 0 }); // feet at 190: nearer
  expect(z('w1')).toBeGreaterThan(z('q1'));
  overlay.place('q1', { x: 0, y: 200, w: 20, h: 40 }, { x: 0, y: 0 }); // q1 walks past it, towards the camera
  expect(z('q1')).toBeGreaterThan(z('w1'));
  expect(ids()).toEqual(['q1:0', 'w1:0']);
  overlay.dispose();
});

test('5.16 (A11): with points on, the tag shows the agent’s "Lv N" and its regular’s badges by name, and as its description; off, neither', () => {
  const overlay = createOverlay(document.getElementById('scene')!, { onTalk: vi.fn(), onNote: vi.fn(), onOpen: vi.fn() });
  const btn = () => document.querySelector<HTMLButtonElement>('[data-id="w1"]')!;
  overlay.update(modelOf([chr('w1', 'working')]), { ...infoOf(), snap: snap(true) });
  // 5 turns is level 2; the other theme's badge for a same-named regular isn't this one's
  expect([...btn().querySelectorAll('.tag .lvl, .tag .badge')].map((e) => e.textContent)).toEqual(['Lv 2', "Regular's favourite"]);
  expect(btn().getAttribute('aria-description')).toBe("Lv 2, Regular's favourite"); // the label hides the tag's text
  expect(btn().getAttribute('aria-label')).not.toContain('Lv'); // A3's name as it was
  overlay.update(modelOf([chr('w1', 'working')]), infoOf());
  expect(btn().querySelector('.tag .lvl, .tag .badge')).toBeNull();
  expect(btn().hasAttribute('aria-description')).toBe(false);
  overlay.dispose();
});
