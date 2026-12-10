// The DOM overlay: buttons for each character, with marks, name tags and bubbles (spec 6.3 A1-A3).
// Pure placement and DOM updates, no three.js.
import type { CafeModel } from './model';
import type { Session, Ask } from '../../shared/types';
import type { CastMember, Rig } from './theme';
import { markHtml, stateWords, accessibleName } from './words';

export interface OverlayInfo {
  session(id: string): Session | undefined;
  member(id: string): CastMember;
  machineLabel(s: Session): string;
  kindWords(a: Ask): string;
  moreInside: string;
  moreInLine: string;
  notes: Ask[];
}

export interface Overlay {
  update(m: CafeModel, info: OverlayInfo): void;
  place(id: string, box: Rig['box'], head: Rig['head']): void;
  tick(): void;
  dispose(): void;
}

interface CharButton {
  el: HTMLButtonElement;
  id: string;
  group: string;
  lastBox?: { w: number; h: number };
}

export function createOverlay(
  el: HTMLElement,
  o: { onTalk(id: string): void; onNote(askId: string): void; onOpen(sessionId: string): void }
): Overlay {
  const root = document.createElement('div');
  root.className = 'cafe-overlay';
  el.appendChild(root);

  const buttons = new Map<string, CharButton>();

  function groupFor(state: string, isNote = false): string {
    if (isNote) return 'noticeboard';
    if (state === 'queued') return 'line';
    if (state === 'atTable') return 'table';
    if (state === 'outside') return 'outside';
    if (state === 'working' || state === 'resting') return 'room';
    return 'room';
  }

  function update(m: CafeModel, info: OverlayInfo): void {
    const seen = new Set<string>();

    // Update or create buttons for each character
    for (const c of m.characters) {
      seen.add(c.id);
      let btn = buttons.get(c.id);

      if (!btn) {
        const el = document.createElement('button');
        el.className = 'ch';
        el.dataset.id = c.id;
        el.tabIndex = -1;
        el.addEventListener('click', () => o.onTalk(c.id));
        root.appendChild(el);
        btn = { el, id: c.id, group: '' };
        buttons.set(c.id, btn);
      }

      // Update group
      const group = groupFor(c.state);
      btn.group = group;

      // Update data attributes
      btn.el.dataset.state = c.state;
      btn.el.dataset.cell = `${c.cell.x},${c.cell.z}`;

      // Get session and member info
      const session = info.session(c.id);
      const member = info.member(c.id);
      const machineLabel = session ? info.machineLabel(session) : '';

      // Build accessible name
      const words = stateWords(c, c.ask ? info.kindWords(c.ask) : undefined);
      const accName = accessibleName(c.id, words, machineLabel, member.name);
      btn.el.setAttribute('aria-label', accName);

      // Build mark and tag HTML (M4: update in place, preserving focus)
      const mark = markHtml(c, c.ask ? info.kindWords(c.ask) : undefined);
      const tagHtml = `
        <div class="tag">
          <span class="cn">${esc(member.name)}</span>
          <b>${esc(c.id)}</b>
          <span class="mach">${esc(machineLabel)}</span>
        </div>
      `.trim();

      const newContent = `<div class="over">${mark}${tagHtml}</div>`;
      if (btn.el.innerHTML !== newContent) {
        btn.el.innerHTML = newContent;
      }
    }

    // Add noticeboard buttons for machine notes
    for (const note of info.notes) {
      const noteId = `note-${note.id}`;
      seen.add(noteId);
      let btn = buttons.get(noteId);

      if (!btn) {
        const el = document.createElement('button');
        el.className = 'ch note';
        el.dataset.id = noteId;
        el.tabIndex = -1;
        el.addEventListener('click', () => o.onNote(note.id));
        root.appendChild(el);
        btn = { el, id: noteId, group: 'noticeboard' };
        buttons.set(noteId, btn);
      }

      btn.group = 'noticeboard';
      btn.el.setAttribute('aria-label', info.kindWords(note));
    }

    // Remove buttons for characters no longer present
    for (const [id, btn] of buttons) {
      if (!seen.has(id)) {
        btn.el.remove();
        buttons.delete(id);
      }
    }

    // Update tabindex for groups
    updateTabIndex();
  }

  function updateTabIndex(): void {
    const groups = new Map<string, CharButton[]>();

    for (const btn of buttons.values()) {
      if (!groups.has(btn.group)) groups.set(btn.group, []);
      groups.get(btn.group)!.push(btn);
    }

    // Set first in each group to tabindex 0, rest to -1
    for (const [group, btns] of groups) {
      btns.forEach((btn, i) => {
        btn.el.tabIndex = i === 0 ? 0 : -1;
      });
    }
  }

  function place(id: string, box: Rig['box'], head: Rig['head']): void {
    const btn = buttons.get(id);
    if (!btn) return;

    // Use transform for position (one transform, not 4 style writes)
    btn.el.style.transform = `translate(${box.x}px, ${box.y}px)`;

    // Set width/height only when changed
    if (!btn.lastBox || btn.lastBox.w !== box.w || btn.lastBox.h !== box.h) {
      btn.el.style.width = `${box.w}px`;
      btn.el.style.height = `${box.h}px`;
      btn.lastBox = { w: box.w, h: box.h };
    }
  }

  function tick(): void {
    // Update shown clocks (data-since elements): Option B, R19
    // Only rewrite text when it differs, hidden bubbles untouched
    const now = Date.now();

    for (const btn of buttons.values()) {
      const clockEls = btn.el.querySelectorAll('[data-since]');
      for (const el of clockEls) {
        // Skip if not visible (bubble closed)
        const bubble = el.closest('.bubble');
        if (bubble && (bubble as HTMLElement).hidden) continue;

        const since = parseInt((el as HTMLElement).dataset.since || '0', 10);
        const elapsed = Math.floor((now - since) / 1000);
        const newText = formatTime(elapsed);

        if (el.textContent !== newText) {
          el.textContent = newText;
        }
      }
    }
  }

  function formatTime(seconds: number): string {
    if (seconds < 60) return 'now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h`;
  }

  function dispose(): void {
    root.remove();
    buttons.clear();
  }

  return { update, place, tick, dispose };
}

function esc(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
