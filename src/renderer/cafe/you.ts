// The You panel: your level, today's tally, last 7 days, and badges (spec 5.16).
import type { PointsSummary, BadgeId } from '../../shared/points';
import { BADGES } from '../../shared/points';
import { tallyText, levelText } from './words';
import { esc } from '../format';

export interface YouPanel {
  open(points: PointsSummary): void;
  close(): void;
  isOpen(): boolean;
}

export function createYouPanel(root: HTMLElement, onClose: () => void): YouPanel {
  let aside: HTMLElement | null = null;

  return {
    open(points: PointsSummary) {
      if (aside) return;

      aside = document.createElement('aside');
      aside.className = 'cafe-you';
      aside.setAttribute('aria-label', 'You');

      const pct = points.toNext.have / points.toNext.need;
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

      // Build badges lists
      const earned = points.badges.filter(b => BADGES[b.id].for === 'you');
      const earnedIds = new Set(earned.map(b => b.id));
      const notEarned = (Object.keys(BADGES) as BadgeId[]).filter(id => BADGES[id].for === 'you' && !earnedIds.has(id));

      aside.innerHTML = `
        <div class="you-level">
          <p>${esc(levelText({ level: points.level, xp: points.xp, toNext: points.toNext }))}</p>
          <div class="you-bar" role="progressbar" aria-valuenow="${points.toNext.have}" aria-valuemin="0" aria-valuemax="${points.toNext.need}">
            <div class="you-bar-fill" style="width: ${pct * 100}%"></div>
            <span class="you-bar-start">${points.toNext.have}</span>
            <span class="you-bar-end">${points.toNext.need}</span>
          </div>
        </div>
        <div class="you-today">
          <p>${esc(tallyText(points.today))}</p>
        </div>
        <div class="you-last7">
          <p><strong>Last 7 days</strong></p>
          <ul>
            ${points.last7.map(d => {
              const date = new Date(d.day);
              const dayName = days[date.getDay()];
              return `<li>${esc(dayName)}: ${d.responses} answered, ${d.quick} quick</li>`;
            }).join('')}
          </ul>
        </div>
        <div class="you-badges-earned">
          <p><strong>Badges earned</strong></p>
          ${earned.length === 0 ? '<p class="dim">None yet</p>' : `<ul>
            ${earned.map(b => {
              const badge = BADGES[b.id];
              const date = new Date(b.earnedAt).toLocaleDateString();
              return `<li><strong>${esc(badge.name)}</strong> (${esc(date)}) — ${esc(badge.how)}</li>`;
            }).join('')}
          </ul>`}
        </div>
        <div class="you-badges-not-earned">
          <p><strong>How to earn</strong></p>
          <ul>
            ${notEarned.map(id => {
              const badge = BADGES[id];
              return `<li><strong>${esc(badge.name)}</strong> — ${esc(badge.how)}</li>`;
            }).join('')}
          </ul>
        </div>
      `;

      // Handle Escape key
      const handleKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
          this.close();
        }
      };
      aside.addEventListener('keydown', handleKey);

      root.append(aside);
      aside.tabIndex = -1;
      aside.focus(); // so Escape (its keydown handler) closes it when opened with Y from the map
    },

    close() {
      if (!aside) return;
      aside.remove();
      aside = null;
      onClose();
    },

    isOpen() {
      return aside !== null;
    }
  };
}
