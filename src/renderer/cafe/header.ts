// The Café's controls (spec 6.3; D1): pills over the scene, as the design's .questbtn and .mute
// (docs/designs/cafe-view.html:165-167, :240-241). Quests is top-left; Whole café and Sounds sit bottom-right.
// Each button is drawn only when its handler is given: phase 2 passes onQuests, T3.8 onWhole, T4.2 onSounds.

export interface HeaderState { open: number; questsOpen: boolean; whole?: boolean; sounds?: boolean; tally?: string; level?: string; onYou?: () => void }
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
  let tallyPill: HTMLButtonElement | null = null;
  let levelPill: HTMLButtonElement | null = null;
  const whole = o.onWhole && pill('cafe-whole', 'Whole café', () => o.onWhole!(!s.whole));
  if (whole) whole.title = WHOLE_TITLE;
  const sounds = o.onSounds && pill('cafe-sounds', 'Sounds', () => o.onSounds!(!s.sounds));
  if (sounds) {
    sounds.setAttribute('aria-pressed', 'true');
    sounds.setAttribute('title', 'Sounds on (click to mute)');
  }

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
      // Points: tally and level pills
      if (next.tally && next.level && next.onYou) {
        if (!tallyPill) {
          tallyPill = pill('cafe-tally', next.tally, () => next.onYou!());
        } else if (tallyPill.textContent !== next.tally) {
          tallyPill.textContent = next.tally;
        }
        if (!levelPill) {
          levelPill = pill('cafe-level', next.level, () => next.onYou!());
        } else if (levelPill.textContent !== next.level) {
          levelPill.textContent = next.level;
        }
      } else {
        tallyPill?.remove();
        tallyPill = null;
        levelPill?.remove();
        levelPill = null;
      }
      s = next;
    }
  };
}
