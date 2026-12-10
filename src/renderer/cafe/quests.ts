// The quest log (spec 5.11; DA5, cafe-view.html .quests): a toggleable panel over the scene, in the line's and Home's
// order. Closed, it isn't touched; opening it draws every clock fresh; open, the 30 s tick rewrites only the clocks (R19).
import './quests.css';
import { questsHtml, sinceText, type QuestRow } from './quest-rows';

export interface Quests {
  update(rows: QuestRow[], toggle: string): void;
  tick(): void;
  open(on: boolean): void;
  isOpen(): boolean;
}

export function createQuests(el: HTMLElement, o: { onChoose(askId: string): void }): Quests {
  const log = document.createElement('aside');
  log.className = 'cafe-quests';
  log.id = 'cafe-quests';
  log.setAttribute('aria-label', 'Quests');
  log.hidden = true;
  el.append(log);
  let rows: QuestRow[] = [], toggle = '', want = '', written = '';

  /** Writes the log; focus on a quest or a toggle button comes back on its redrawn one. */
  function write(): void {
    const ae = document.activeElement as HTMLElement | null, d = ae && log.contains(ae) ? ae.dataset : null;
    const back = d?.quest ? `[data-quest="${CSS.escape(d.quest)}"]` : d?.v ? `[data-h="sort"][data-v="${CSS.escape(d.v)}"]` : null;
    log.innerHTML = questsHtml(rows, toggle);
    written = want;
    if (back) log.querySelector<HTMLElement>(back)?.focus();
  }

  log.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-quest]');
    if (b) o.onChoose(b.dataset.quest!);
  });

  return {
    update(r, t) {
      rows = r;
      toggle = t;
      want = JSON.stringify([r, t]); // the same quests and toggle: the same HTML, but for the clocks, which tick() keeps
      if (!log.hidden && want !== written) write();
    },
    tick() {
      if (log.hidden) return;
      for (const c of log.querySelectorAll<HTMLElement>('[data-since]')) {
        const text = sinceText(Number(c.dataset.since));
        if (c.textContent !== text) c.textContent = text;
      }
    },
    open(on) {
      if (on === !log.hidden) return;
      log.hidden = !on;
      if (on) write(); // every clock computed fresh
    },
    isOpen: () => !log.hidden
  };
}
