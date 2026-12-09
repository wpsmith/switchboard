// Summarize (main spec, "Summarize"): the thread header's button and the dismissable panel above the pins. Main makes
// and keeps the summary (window.inbox.summarize); the window keeps only which panels are open and what each shows.
import type { Session, ThreadItem } from '../../shared/types';
import { MODEL_SETTINGS, summaryBlocked, type SummaryResult } from '../../shared/summary';
import { esc, hhmm } from '../format';
import { renderMarkdown } from '../markdown';
import { currentView, navigate, refresh, snapshot } from '../router';
import { execute } from '../commands';

/** Three lines of text, the last one short. */
const ICON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 4h10M3 7h10M3 10h10M3 13h6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';

const panels = new Map<string, { open: boolean; busy: boolean; result?: SummaryResult }>();

/** Why the model in force can't summarize, from the Snapshot: the button's tooltip and the panel's line. */
function blocked(): string | null {
  const snap = snapshot();
  return summaryBlocked(snap.settings.classifier, snap.modelSetup, snap.settings.summary?.model);
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The header button: busy while a summary runs; with no usable model, dimmed with the reason on hover. */
export function summaryBtn(s: Session): string {
  const busy = !!panels.get(s.id)?.busy, why = blocked();
  const tip = why ?? (busy ? 'Summarizing…' : 'Summarize this thread');
  return `<button type="button" class="hsum${busy ? ' busy' : ''}" data-summary="${esc(s.id)}"${why || busy ? ' aria-disabled="true"' : ''}${busy ? ' aria-busy="true"' : ''} aria-label="${esc(why ? `Summarize: ${why}` : tip)}" data-tip="${esc(tip)}" data-tipid="sum-${esc(s.id)}">${busy ? '<span class="spin"></span>' : ICON}</button>`;
}

/** The panel for the session, or '' when it's closed. `items`: the thread loaded, for "N new messages since". */
export function summaryPanel(s: Session, items: ThreadItem[]): string {
  const p = panels.get(s.id);
  if (!p?.open) return '';
  const id = esc(s.id), r = p.result;
  const head = `<div class="rh">${ICON}<b>Summary</b><span class="sp"></span><button type="button" class="x" data-sum-close="${id}" aria-label="Close the summary">×</button></div>`;
  const again = (label: string) => `<button type="button" class="chip" data-sum-refresh="${id}"${p.busy ? ' disabled' : ''}>${p.busy ? 'Summarizing…' : label}</button>`;
  if (!r) return `<section class="reuse sumcard" aria-label="Thread summary" aria-busy="true">${head}<div class="rmore" role="status">Summarizing…</div></section>`;
  if (!r.ok) {
    const link = r.reason.includes(MODEL_SETTINGS) || /Ollama/.test(r.reason) ? `<button type="button" class="chip" data-sum-settings>Model settings</button>` : '';
    return `<section class="reuse sumcard err" aria-label="Thread summary">${head}<div class="rwhy" role="alert">${esc(r.reason)}</div><div class="acts">${blocked() ? '' : again('Try again')}${link}</div></section>`;
  }
  const newer = items.filter((i) => (i.kind === 'user' || i.kind === 'agent') && i.ts > r.lastTs).length;
  const meta = [`Summarized ${hhmm(r.at)}, ${plural(r.count, 'message')}`, r.omitted ? `${plural(r.omitted, 'older message')} left out` : '', newer ? `${plural(newer, 'new message')} since` : '']
    .filter(Boolean).join(' · ');
  // Copy and Refresh beside the meta line, which stays in view: only the summary's text scrolls
  return `<section class="reuse sumcard" aria-label="Thread summary">${head}<div class="rmore sumbar"><span class="sumeta">${esc(meta)}</span><span class="sp"></span><button type="button" class="chip" data-sum-copy="${id}">Copy</button>${again('Refresh')}</div><div class="rbody md">${renderMarkdown(r.text)}</div></section>`;
}

/**
 * Opens the session's panel: its last summary (main keeps it), or a new one with `refresh`. Without a usable model it
 * says why at once. Run twice, the second waits for the first. agent.summarize (the palette, the agent menu) comes here too.
 */
export async function summarize(id: string, fresh = false): Promise<void> {
  const p = panels.get(id) ?? { open: true, busy: false };
  panels.set(id, { ...p, open: true });
  const v = currentView();
  if (v?.kind !== 'session' || v.id !== id || v.tab !== 'thread') navigate({ kind: 'session', id, tab: 'thread' });
  const why = blocked();
  if (why) return void (panels.set(id, { open: true, busy: false, result: { ok: false, reason: why } }), refresh());
  if (p.busy) return refresh();
  panels.set(id, { ...p, open: true, busy: true });
  refresh();
  const result = await window.inbox.summarize(id, fresh).catch((e: unknown): SummaryResult => ({ ok: false, reason: String((e as Error)?.message ?? e) }));
  panels.set(id, { ...panels.get(id)!, busy: false, result }); // a failed Refresh shows why, with Try again
  refresh();
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.main button');
  if (!b) return;
  const d = b.dataset;
  if (d.summary) {
    if (!panels.get(d.summary)?.busy) void summarize(d.summary);
  } else if (d.sumRefresh) void summarize(d.sumRefresh, true);
  else if (d.sumClose) {
    const p = panels.get(d.sumClose);
    if (p) panels.set(d.sumClose, { ...p, open: false });
    refresh();
  } else if (d.sumCopy) {
    const r = panels.get(d.sumCopy)?.result;
    if (r?.ok) void navigator.clipboard.writeText(r.text).then(() => {
      b.textContent = 'Copied';
      setTimeout(() => (b.textContent = 'Copy'), 1500);
    }, console.error);
  } else if (d.sumSettings !== undefined) void execute('settings.openModels');
});
