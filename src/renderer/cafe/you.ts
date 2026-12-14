// The You panel: your level, today's tally, last 7 days, and badges (spec 5.16).
import type { PointsSummary, BadgeId } from '../../shared/points';
import { BADGES, levelStart } from '../../shared/points';
import { tallyText, levelText } from './words';
import { esc } from '../format';

export interface YouPanel {
  open(points: PointsSummary): void;
  /** Redraws an open panel with new points (a response from Home, say); nothing while it's closed. */
  update(points: PointsSummary): void;
  /** `refocus` false when points went off, so focus isn't pulled from wherever the switch was flipped. */
  close(refocus?: boolean): void;
  isOpen(): boolean;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Tue" for a 'YYYY-MM-DD' local day: read as local, not as UTC midnight (which is the day before west of Greenwich). */
const dayName = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return DAYS[new Date(y, m - 1, d).getDay()];
};

function render(points: PointsSummary): string {
  const earned = points.badges.filter((b) => BADGES[b.id].for === 'you');
  const earnedIds = new Set(earned.map((b) => b.id));
  const notEarned = (Object.keys(BADGES) as BadgeId[]).filter((id) => BADGES[id].for === 'you' && !earnedIds.has(id));
  // the bar runs from where this level starts to where the next does, with those numbers at its ends
  const { have, need } = points.toNext, from = levelStart(points.level);
  const pct = need > from ? Math.min(100, Math.max(0, ((have - from) / (need - from)) * 100)) : 0;
  return `
    <div class="you-level">
      <p>${esc(levelText({ level: points.level, xp: points.xp, toNext: points.toNext }))}</p>
      <div class="you-meter"><span>${from}</span><div class="you-bar" role="progressbar" aria-label="Experience to level ${points.level + 1}" aria-valuenow="${have}" aria-valuemin="${from}" aria-valuemax="${need}"><div class="you-bar-fill" style="width: ${pct}%"></div></div><span>${need}</span></div>
    </div>
    <div class="you-today"><p>${esc(tallyText(points.today))}</p></div>
    <div class="you-last7">
      <p><strong>Last 7 days</strong></p>
      <ul>${points.last7.map((d) => `<li>${esc(dayName(d.day))}: ${d.responses} answered, ${d.quick} quick</li>`).join('')}</ul>
    </div>
    <div class="you-badges-earned">
      <p><strong>Badges earned</strong></p>
      ${earned.length === 0 ? '<p class="dim">None yet</p>' : `<ul>${earned.map((b) => `<li><strong>${esc(BADGES[b.id].name)}</strong> (${esc(new Date(b.earnedAt).toLocaleDateString())}) — ${esc(BADGES[b.id].how)}</li>`).join('')}</ul>`}
    </div>
    <div class="you-badges-not-earned">
      <p><strong>How to earn</strong></p>
      <ul>${notEarned.map((id) => `<li><strong>${esc(BADGES[id].name)}</strong> — ${esc(BADGES[id].how)}</li>`).join('')}</ul>
    </div>`;
}

/** `onClose` puts focus back when what opened the panel is gone (the map, A4); `onToggle` tells the pill (aria-expanded). */
export function createYouPanel(root: HTMLElement, o: { onClose(): void; onToggle(open: boolean): void }): YouPanel {
  let aside: HTMLElement | null = null, body: HTMLElement | null = null, back: Element | null = null;
  let html = '';
  const panel: YouPanel = {
    open(points) {
      if (aside) return;
      back = document.activeElement; // the pill, or the map for Y: where focus goes back on close (WCAG 2.4.3)
      aside = document.createElement('aside');
      aside.className = 'cafe-you';
      aside.id = 'cafe-you'; // the pill's aria-controls
      aside.setAttribute('aria-label', 'You');
      aside.innerHTML = '<button type="button" class="you-close">Close</button><div class="you-body"></div>';
      body = aside.querySelector('.you-body')!;
      body.innerHTML = html = render(points);
      aside.querySelector('.you-close')!.addEventListener('click', () => panel.close());
      aside.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) panel.close();
      });
      root.append(aside);
      aside.tabIndex = -1;
      aside.focus(); // so Escape (its keydown handler) closes it when opened with Y from the map
      o.onToggle(true);
    },
    update(points) {
      const next = body && render(points);
      if (body && next !== html) body.innerHTML = html = next!; // only on a change (P5); the Close button stays
    },
    close(refocus = true) {
      if (!aside) return;
      const focusWasIn = aside.contains(document.activeElement);
      aside.remove();
      aside = body = null;
      o.onToggle(false);
      if (!refocus || (!focusWasIn && document.activeElement !== document.body)) return; // focus moved on: leave it
      if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
      else o.onClose();
    },
    isOpen: () => aside !== null
  };
  return panel;
}
