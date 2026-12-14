// The Café's controls (spec 6.3; D1): pills over the scene, as the design's .questbtn and .mute
// (docs/designs/cafe-view.html:165-167, :240-241). Quests is top-left; Whole café and Sounds sit bottom-right.
// Each button is drawn only when its handler is given: phase 2 passes onQuests, T3.8 onWhole, T4.2 onSounds.

export interface HeaderState { open: number; questsOpen: boolean; whole?: boolean; sounds?: boolean; tally?: string; level?: string; onYou?: () => void; youOpen?: boolean }
export interface Header { update(s: HeaderState): void }

const WHOLE_TITLE = 'Off: the camera follows you. On: it shows the whole café.';

export function createHeader(el: HTMLElement, o: { onQuests(): void; onWhole?(on: boolean): void; onSounds?(on: boolean): void }): Header {
  const pill = (cls: string, html: string, onClick: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.innerHTML = html;
    b.addEventListener('click', onClick);
    el.append(b);
    return b;
  };
  let s: HeaderState = { open: -1, questsOpen: false };
  const quests = pill('cafe-questbtn', 'Quests <b></b><kbd aria-hidden="true">Q</kbd>', () => o.onQuests());
  quests.setAttribute('aria-expanded', 'false');
  quests.setAttribute('aria-controls', 'cafe-quests');
  const count = quests.querySelector('b')!;
  // Points (5.16, D1): one pill next to Quests, "Today: … · Level N", that opens the You panel. Drawn while points are on.
  let tally: HTMLButtonElement | null = null;
  const whole = o.onWhole && pill('cafe-whole', 'Whole café', () => o.onWhole!(!s.whole));
  if (whole) whole.title = WHOLE_TITLE;
  const sounds = o.onSounds && pill('cafe-sounds', '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.5 6h2.5l3.5-3v10l-3.5-3H2.5z" fill="currentColor"/><path class="on" d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path class="off" d="M11 6l3.5 4M14.5 6L11 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>Sounds', () => o.onSounds!(!s.sounds));
  if (sounds) {
    sounds.setAttribute('aria-pressed', String(!!s.sounds));
    sounds.setAttribute('title', s.sounds ? 'Sounds on (click to mute)' : 'Sounds off');
  }

  const setText = (e: Element, v: string) => {
    if (e.textContent !== v) e.textContent = v;
  };
  const set = (b: Element, name: string, v: string) => {
    if (b.getAttribute(name) !== v) b.setAttribute(name, v);
  };
  return {
    update(next) {
      next = { ...s, ...next };
      if (next.open !== s.open) {
        count.textContent = String(next.open);
        quests.setAttribute('aria-label', `Quests (${next.open})`); // the copy; the pill shows the count as a badge
      }
      set(quests, 'aria-expanded', String(next.questsOpen));
      if (whole) set(whole, 'aria-pressed', String(!!next.whole));
      if (sounds) {
        set(sounds, 'aria-pressed', String(!!next.sounds));
        set(sounds, 'title', next.sounds ? 'Sounds on (click to mute)' : 'Sounds off');
      }
      if (next.tally && next.level && next.onYou) {
        if (!tally) {
          tally = pill('cafe-tally', '<span class="t"></span> · <span class="cafe-level"></span>', () => s.onYou?.());
          tally.setAttribute('aria-controls', 'cafe-you');
          quests.after(tally); // the Tab order follows: Quests, then the tally (ruling 17's pills)
        }
        setText(tally.querySelector('.t')!, next.tally);
        setText(tally.querySelector('.cafe-level')!, next.level);
        set(tally, 'aria-label', `You: ${next.tally} · ${next.level}`); // a disclosure for the You panel (WCAG 4.1.2)
        set(tally, 'aria-expanded', String(!!next.youOpen));
      } else if (tally) {
        tally.remove();
        tally = null;
      }
      s = next;
    }
  };
}
