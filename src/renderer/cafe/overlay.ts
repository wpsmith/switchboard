// The DOM overlay: buttons for each character, with marks, name tags and bubbles (spec 6.3 A1-A3).
// Pure placement and DOM updates, no three.js. Every write is skipped when its value is already there, so an
// unchanged model writes nothing (P5).
import './overlay.css';
import type { CafeModel, Character } from './model';
import type { Session, Ask, Snapshot } from '../../shared/types';
import type { CastMember, Rig } from './theme';
import { markHtml, stateWords, accessibleName } from './words';
import { sinceText } from './quest-rows';
import { agentLevel, BADGES } from '../../shared/points';

export interface OverlayInfo {
  session(id: string): Session | undefined;
  member(id: string): CastMember;
  machineLabel(s: Session): string;
  /** A machine's label by its id, for the noticeboard's notes. */
  machine(id: string): string;
  kindWords(a: Ask): string;
  /** kindOf's icon for the kind bubble (trusted markup). */
  kindIcon?(a: Ask): string;
  moreInside: string;
  moreInLine: string;
  notes: Ask[];
  snap: Snapshot;
  themeId: string;
}

export interface Overlay {
  update(m: CafeModel, info: OverlayInfo): void;
  place(id: string, box: Rig['box'], head: Rig['head']): void;
  /** The thanks mark over `id`'s head with `line` (a beat, 4.4), in place of its state mark; null puts that back. */
  thanks(id: string, line: string | null): void;
  /** The `.near` tag on the one character the player stands beside (5.14, A4); null clears it from all. */
  near(id: string | null): void;
  tick(): void;
  dispose(): void;
}

interface CharButton {
  el: HTMLButtonElement;
  id: string;
  group: string;
  /** Its place in the model's order (the notes after the characters), for the order within its group. */
  rank: number;
  html: string;
  at: string;
  size: string;
  /** Its z-index: the feet's screen y, so a nearer character stacks over a farther one (the DOM order is the Tab order). */
  z: string;
}

/** A2: the Tab order of the groups, each one Tab stop. */
const GROUPS = ['line', 'table', 'room', 'outside', 'noticeboard'];
/** DA3: an ask blocked this long is late. */
const LATE_MS = 10 * 60_000;

const setAttr = (el: Element, name: string, value: string) => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};

export function createOverlay(
  el: HTMLElement,
  o: { onTalk(id: string): void; onNote(askId: string): void; onOpen(sessionId: string): void }
): Overlay {
  const root = document.createElement('div');
  root.className = 'cafe-overlay';
  el.appendChild(root);

  const buttons = new Map<string, CharButton>();
  /** Each group's roving Tab stop (A2), by button id. */
  const current = new Map<string, string>();
  /** The thanks lines over heads, by id, and the last update's input, to redraw them with. */
  const thanking = new Map<string, string>();
  let last: { m: CafeModel; info: OverlayInfo } | null = null;

  function groupFor(state: string): string {
    if (state === 'queued') return 'line';
    if (state === 'atTable') return 'table';
    if (state === 'outside') return 'outside';
    return 'room';
  }

  function button(id: string, cls: string, onClick: () => void): CharButton {
    let btn = buttons.get(id);
    if (!btn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.dataset.id = id;
      b.tabIndex = -1;
      b.addEventListener('click', onClick);
      // the kind bubble (5.2) shows on hover and focus, its clock drawn fresh when it opens (R19)
      for (const ev of ['mouseenter', 'focus']) b.addEventListener(ev, () => bubble(b, true));
      for (const ev of ['mouseleave', 'blur']) b.addEventListener(ev, () => bubble(b, false));
      root.appendChild(b);
      btn = { el: b, id, group: '', rank: 0, html: '', at: '', size: '', z: '' };
      buttons.set(id, btn);
    }
    return btn;
  }

  function update(m: CafeModel, info: OverlayInfo): void {
    const seen = new Set<string>(), now = Date.now();
    last = { m, info };

    for (const [i, c] of m.characters.entries()) {
      seen.add(c.id);
      const btn = button(c.id, 'ch', () => o.onTalk(c.id));
      btn.group = groupFor(c.state);
      btn.rank = i;
      setAttr(btn.el, 'data-state', c.state);
      setAttr(btn.el, 'data-cell', `${c.cell.x},${c.cell.z}`);

      const session = info.session(c.id), member = info.member(c.id);
      const name = session?.name ?? c.id, label = session ? info.machineLabel(session) : '';
      const kind = c.ask ? info.kindWords(c.ask) : undefined;
      setAttr(btn.el, 'aria-label', accessibleName(name, stateWords(c, kind), label, member.name));

      // The mark, then the name tag: the character, the agent, the machine chip ("devbox offline" when it's off)
      // Add level and badges if points are on (spec 5.16)
      let levelBadges = '';
      if (session && info.snap.settings.beta?.cafePoints && info.snap.points) {
        const points = info.snap.points;
        const turns = points.bySession[session.id]?.turns ?? 0;
        const level = agentLevel(turns);
        levelBadges = ` <span class="lvl">Lv ${level}</span>`;
        // Show regular's badges
        const regularBadges = points.badges.filter(b => b.scope.startsWith(`regular:${info.themeId}:`) && b.scope.endsWith(`:${member.id}`));
        for (const badge of regularBadges) {
          const badgeInfo = BADGES[badge.id];
          levelBadges += ` <span class="badge" title="${esc(badgeInfo.name)}">${esc(badgeInfo.name)}</span>`;
        }
      }
      const late = !!c.ask?.blocked && now - c.ask.since >= LATE_MS;
      // the bubble's clock is empty here, so the HTML doesn't change with the time; bubble() fills it when it opens
      const bub = c.ask && kind ? `<div class="bubble" hidden>${info.kindIcon?.(c.ask) ?? ''}${esc(kind)}${c.more ? ` +${c.more}` : ''} · <span data-since="${c.ask.since}"></span></div>` : '';
      const line = thanking.get(c.id), mark = line ? markHtml({ ...c, thanking: true } as Character, kind, late, line) : markHtml(c, kind, late);
      const html = `<div class="over">${bub}${mark}<div class="tag"><span class="cn">${esc(member.name)}</span>${levelBadges}<span class="an">${esc(name)}</span><span class="mach">${esc(c.offline ? `${label} offline` : label)}</span></div></div>`;
      if (btn.html !== html) {
        btn.el.innerHTML = btn.html = html; // in place, so a focused button keeps focus (M4)
        if (btn.el.matches(':hover, :focus')) bubble(btn.el, true);
      }
    }

    // The noticeboard's notes: "devbox is signed out" (5.2)
    for (const [i, note] of info.notes.entries()) {
      const id = `note-${note.id}`;
      seen.add(id);
      const btn = button(id, 'ch note', () => o.onNote(note.id));
      btn.group = 'noticeboard';
      btn.rank = m.characters.length + i;
      const machine = info.machine(note.machine);
      setAttr(btn.el, 'aria-label', `${machine} is signed out`);
      const html = `<strong>${esc(machine)}</strong> is signed out`;
      if (btn.html !== html) btn.el.innerHTML = btn.html = html;
    }

    for (const [id, btn] of buttons) {
      if (!seen.has(id)) {
        btn.el.remove();
        buttons.delete(id);
      }
    }
    order();
    updateTabIndex();
  }

  /** The DOM order is the Tab order: the groups in A2's order, each in the model's order (the line by rank). Moved only when it differs. */
  function order(): void {
    const want = [...buttons.values()].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.rank - b.rank).map((b) => b.el);
    const have = [...root.children];
    if (want.length === have.length && want.every((e, i) => have[i] === e)) return;
    const focused = document.activeElement as HTMLElement | null;
    root.append(...want);
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }

  function groupOf(group: string): CharButton[] {
    return [...root.children].map((e) => buttons.get((e as HTMLElement).dataset.id!)!).filter((b) => b.group === group);
  }

  function updateTabIndex(): void {
    for (const group of GROUPS) {
      const list = groupOf(group);
      const stop = list.find((b) => b.id === current.get(group)) ?? list[0];
      for (const b of list) if (b.el.tabIndex !== (b === stop ? 0 : -1)) b.el.tabIndex = b === stop ? 0 : -1;
    }
  }

  // A2: the arrow keys move within a group, and the stop moves with them
  root.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const btn = step && buttons.get((e.target as HTMLElement).dataset?.id ?? '');
    if (!step || !btn) return;
    e.preventDefault();
    const list = groupOf(btn.group), next = list[Math.max(0, Math.min(list.length - 1, list.indexOf(btn) + step))]!;
    current.set(btn.group, next.id);
    updateTabIndex();
    next.el.focus();
  });

  /** Opens or closes a button's kind bubble; a closed one's clock isn't touched, and opening draws it fresh. */
  function bubble(b: HTMLElement, on: boolean): void {
    const el = b.querySelector<HTMLElement>(':scope > .over > .bubble');
    if (!el) return;
    if (!on && b.matches(':hover, :focus')) return; // still hovered or focused
    if (on) for (const c of el.querySelectorAll<HTMLElement>('[data-since]')) c.textContent = sinceText(Number(c.dataset.since));
    if (el.hidden === on) el.hidden = !on;
  }

  function place(id: string, box: Rig['box'], _head: Rig['head']): void {
    const btn = buttons.get(id);
    if (!btn) return;
    // one transform, and the size only when it changed; nothing when neither did
    const at = `translate(${box.x}px, ${box.y}px)`, size = `${box.w}x${box.h}`;
    const z = String(Math.round(box.y + box.h));
    if (btn.at !== at) btn.el.style.transform = btn.at = at;
    if (btn.z !== z) btn.el.style.zIndex = btn.z = z;
    if (btn.group !== 'noticeboard' && btn.size !== size) { // a note sizes to its text
      btn.size = size;
      btn.el.style.width = `${box.w}px`;
      btn.el.style.height = `${box.h}px`;
    }
  }

  function thanks(id: string, line: string | null): void {
    if ((thanking.get(id) ?? null) === line) return;
    if (line) thanking.set(id, line);
    else thanking.delete(id);
    if (last) update(last.m, last.info);
  }

  function near(id: string | null): void {
    for (const [bid, btn] of buttons) btn.el.classList.toggle('near', bid === id);
  }

  function tick(): void {
    // Update shown clocks (data-since elements): Option B, R19
    // Only rewrite text when it differs, hidden bubbles untouched

    for (const btn of buttons.values()) {
      const clockEls = btn.el.querySelectorAll('[data-since]');
      for (const el of clockEls) {
        // Skip if not visible (bubble closed)
        const bubble = el.closest('.bubble');
        if (bubble && (bubble as HTMLElement).hidden) continue;

        const newText = sinceText(parseInt((el as HTMLElement).dataset.since || '0', 10));

        if (el.textContent !== newText) {
          el.textContent = newText;
        }
      }
    }
  }

  function dispose(): void {
    root.remove();
    buttons.clear();
    thanking.clear();
    last = null;
  }

  return { update, place, thanks, near, tick, dispose };
}

function esc(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
