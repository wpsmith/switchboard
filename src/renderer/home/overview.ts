// Overview (home feed spec 5.8, 5.9; the mockup's renderB): four tiles above Home's feed. Waiting on you opens
// Focus; the other three filter the feed, and pressing the pressed tile again (or Show everything) clears it.
import type { Ask, Session } from '../../shared/types';
import { clockStyle } from '../../shared/clock';
import { clock, esc, minsSince, plural } from '../format';
import { stripMarkdown } from '../markdown';
import { refresh, snapshot, STATE_WORD } from '../router';
import { paint, showHome } from '../views/home';
import { ASKI, askIcon } from '../views/status';
import { execute } from '../commands';
import { busy, count, feedGroups, feedHtml, homeHead, I, sinceWord, sortToggle } from './cards';
import { openNeeds, type FeedRow } from './order';
import { home } from './state';

type Filter = NonNullable<typeof home.filter>;

const line = (text: string): string => stripMarkdown(text).split('\n')[0]!.trim();
const li = (lead: string, name: string, text: string, cls = ''): string =>
  `<li>${lead}<b>${esc(name)}</b><span class="t ${cls}">${esc(text)}</span></li>`;
/** The tile's filter icon: part of the tile button (a button can't hold a button), with the app's tooltip. */
const go = (k: Filter, name: string): string =>
  `<span class="go fbtn${home.filter === k ? ' on' : ''}" data-tip="${home.filter === k ? 'Show everything' : `Show only ${esc(name)}`}" data-tipid="go-${k}">${I.filter}</span>`;
const big = (n: string, small: string): string => `<span class="big"><span>${n}</span>${small}</span>`;

function waitingTile(): string {
  const snap = snapshot(), open = openNeeds(snap.asks, snap.sessions);
  const red = open.filter((a) => clockStyle(minsSince(a.since)).tone === 'red').length;
  const oldest = Math.min(...open.map((a) => a.since));
  const label = (a: Ask): string =>
    snap.sessions.find((s) => s.id === a.sessionId)?.name ?? snap.machines.find((m) => m.id === a.machine)?.label ?? a.machine;
  const bar = `<span class="wbar" aria-hidden="true">${red ? `<i class="l" style="flex:${red}"></i>` : ''}${open.length - red ? `<i class="w" style="flex:${open.length - red}"></i>` : ''}</span>`;
  const split = `<li><span class="t">${red ? `<span class="bad">${red} over an hour</span> · ` : ''}${open.length - red} under</span></li>`;
  return `<button type="button" class="tile ${red ? 'hot' : ''}" data-tile="waiting" title="Answer them one by one in Focus (⌘3)">
    <span class="tl">Waiting on you<span class="go">Open in Focus →</span></span>
    ${big(String(open.length), open.length ? `<small>oldest</small>${clock(oldest)}` : '<small>nothing waiting</small>')}
    ${open.length ? bar : ''}
    <ul class="ls">${open.length ? split : ''}${[...open].sort((x, y) => x.since - y.since).slice(0, 2).map((a) => li('', label(a), line(a.question))).join('')}</ul></button>`;
}

/**
 * Running now (ask-for-status spec 5.5): a div, since it holds buttons. Its title's Show all button is the filter,
 * each row ends with the Ask for status icon, and the foot asks all running (Task 7's command).
 */
function runningTile(): string {
  const b = busy(), more = b.length - 3, on = home.filter === 'running';
  const filter = `<button type="button" class="go fbtn${on ? ' on' : ''}" data-tile="running" aria-pressed="${on}" aria-label="Show all" data-tip="${on ? 'Show everything' : 'Show only Running now'}" data-tipid="go-running">${I.filter}</button>`;
  const row = (s: Session): string =>
    `<li><span class="dot busy"></span><b>${esc(s.name)}</b><span class="t">${esc(s.activity ? line(s.activity.text) : '')}</span>${askIcon(s, 'mini', 'tile')}</li>`;
  return `<div class="tile run${on ? ' on' : ''}" role="group" aria-label="Running now">
    <span class="tl">Running now${filter}</span>
    ${big(String(b.length), `<small>${b.length === 1 ? 'agent' : 'agents'} busy</small>`)}
    <ul class="ls">${b.slice(0, 3).map(row).join('')}</ul>
    <span class="foot"><button type="button" class="lnk t" data-askall>${ASKI(13)}<span data-tip="Ask all running for status…" data-tip-trunc data-tipid="askall">Ask all running for status…</span></button>${more > 0 ? `<span class="more">+${more} more</span>` : ''}</span></div>`;
}

function finishedRow(r: FeedRow): string {
  const name = (id: string) => snapshot().sessions.find((s) => s.id === id)?.name ?? id;
  switch (r.kind) {
    case 'update': return li(I.update, name(r.entry.item.sessionId), line(r.entry.item.text));
    case 'turn': return li(I.done, name(r.entry.item.sessionId), line(r.entry.item.text));
    case 'turns': return li(I.done, name(r.sessionId), `Finished ${r.entries.length} turns`);
    default: return '';
  }
}

function finishedTile(fresh: FeedRow[], title: string): string {
  const updates = fresh.filter((r) => r.kind === 'update').length;
  const ts = (r: FeedRow): number => (r.kind === 'turns' ? Math.max(...r.entries.map((e) => e.item.ts)) : 'entry' in r ? r.entry.item.ts : 0);
  const newest = [...fresh].sort((x, y) => ts(y) - ts(x)); // the latest first, whatever the sort toggle says
  return `<button type="button" class="tile" data-tile="finished" aria-pressed="${home.filter === 'finished'}">
    <span class="tl">${title}${go('finished', title)}</span>
    ${big(String(count(fresh)), `<small>${plural(updates, 'update')} you asked for</small>`)}
    <ul class="ls">${newest.slice(0, 3).map(finishedRow).join('')}</ul></button>`;
}

function machinesTile(): string {
  const snap = snapshot(), ok = snap.machines.filter((m) => m.state === 'connected').length;
  const rows = snap.machines.map((m) => {
    const n = snap.sessions.filter((s) => s.machine === m.id && !s.trashedAt).length, up = m.state === 'connected', word = STATE_WORD[m.state];
    return li(`<span class="dot ${up ? 'busy' : 'off'}"></span>`, m.label, up ? plural(n, 'agent') : word[0]!.toUpperCase() + word.slice(1), up ? '' : 'bad');
  });
  return `<button type="button" class="tile ${ok < snap.machines.length ? 'hot' : ''}" data-tile="machines" aria-pressed="${home.filter === 'machines'}">
    <span class="tl">Machines${go('machines', 'Machines')}</span>
    ${big(`${ok}/${snap.machines.length}`, '<small>connected</small>')}
    <ul class="ls">${rows.join('')}</ul></button>`;
}

export function renderOverview(root: HTMLElement): void {
  if (!root.querySelector('.tiles')) home.filter = null; // coming from Home, Focus or another pane: no filter
  const g = feedGroups(), f = home.filter;
  const finished = `Finished since ${sinceWord(snapshot().settings.homeSeenAt)}`;
  const names: Record<Filter, string> = { running: 'Running now', finished, machines: 'Machines' };
  const tiles = `<div class="tiles">${waitingTile()}${runningTile()}${finishedTile(g.fresh, finished)}${machinesTile()}</div>`;
  const filt = f ? `<div class="filt">Showing <b>${names[f]}</b><button type="button" class="lnk t" data-tile="${f}">Show everything</button></div>` : '<div class="filt"></div>';
  const head = homeHead('Overview', f === 'running' || f === 'machines' ? '' : sortToggle());
  paint(root, `<div class="hpane">${head}${tiles}${filt}<div class="feed">${feedHtml(g, f ?? undefined)}</div></div>`);
}

document.addEventListener('click', (e) => {
  if ((e.target as Element).closest('.hpane [data-askall]')) return void execute('agents.askStatusAll');
  const t = (e.target as Element).closest<HTMLElement>('.hpane [data-tile]');
  if (!t) return;
  const k = t.dataset.tile as Filter | 'waiting';
  if (k === 'waiting') return showHome('focus');
  home.filter = home.filter === k ? null : k;
  refresh();
});
