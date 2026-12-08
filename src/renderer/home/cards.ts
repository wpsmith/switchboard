// The home feed's markup (spec 5.3 to 5.6, the mockup's homeHead, feed, needCard and infoCard): the header,
// the groups, need cards, info cards and history rows, and the one listener for their buttons.
import type { Ask, FeedEntry, Machine, Session } from '../../shared/types';
import { clockStyle } from '../../shared/clock';
import { backgroundAgent } from '../../shared/outcome';
import { agoShort, clock, esc, hhmm, home as homePath, minsSince, when } from '../format';
import { renderInline, renderMarkdown, stripMarkdown } from '../markdown';
import { cantReply, machineOf, navigate, online, refresh, snapshot, STATE_WORD } from '../router';
import { cloudMark, dotClass, GLOBE, LAPTOP, where } from '../views/sidebar';
import { flashAsk, todoBtn } from '../views/pins';
import { flashAt } from '../views/thread';
import { ASKI, askIcon, pendingAsk, showsUpdate } from '../views/status';
import { ANYWAY_SENDS, cardAge, pendingHeading, pendingRow, showsLine } from '../../shared/status';
import { askMessage, askText, isLong } from './body';
import { groupFeed, openNeeds, type FeedGroups, type FeedRow } from './order';
import { answer, handle, home, homePrefs, pending } from './state';

export const I = {
  check: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bigcheck: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2 8.8-9.4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ask: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  key: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="3" y="7" width="10" height="6.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 7V5a2.7 2.7 0 0 1 5.4 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  review: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 6h6M5 8.5h6M5 11h3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  fail: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8v3.8M8 10.8v.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  update: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 13V4M4.5 7.2L8 3.7l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  done: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.3 8.2l1.9 1.9 3.6-3.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plug: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 13V3.5M4.5 7L8 3.5 11.5 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  seen: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.6 8.6l2.7 2.7 5.4-6M7.4 10.9l.4.4 5.4-6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  filter: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2.5 3.2h11L9.3 8.3v4.2l-2.6 1.3V8.3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  down: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 3v9.5M4.5 9L8 12.5 11.5 9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};

/** Kind words and reasons (plan "Exact copy"). */
export function kindOf(a: Ask): [icon: string, words: string, why: string] {
  switch (a.kind) {
    case 'text': return a.blocked ? [I.ask, 'Blocked on you', 'the agent stopped and is waiting'] : [I.ask, 'Asked and carried on', 'it went ahead with a guess'];
    case 'question-prompt': return [I.ask, 'Question prompt', 'blocked until you pick'];
    case 'permission': case 'trust': return [I.key, 'Permission prompt', 'blocked until you choose'];
    case 'review': return [I.review, 'Review waiting for your notes', 'the agent is listening'];
    case 'machine': return [I.plug, 'Machine signed out', "its agents can't be read"];
    case 'failure': return [I.fail, 'Turn failed', 'the agent is idle'];
  }
}

export const sessionOf = (id: string | null): Session | undefined => (id ? snapshot().sessions.find((s) => s.id === id) : undefined);
export const machine = (id: string): Machine | undefined => snapshot().machines.find((m) => m.id === id);
export const how = (m: Machine | undefined): string => (m?.id === 'local' ? 'On this Mac' : m?.awsProfile ? `EC2 over AWS SSM, profile ${m.awsProfile}` : 'SSH');
export const tm = (ts: number): string => `<span class="tm" title="${hhmm(ts)}">${when(ts)}</span>`;
export const btn = (h: string, label: string, data: Record<string, string | number> = {}, cls = 'lnk', off = false): string =>
  `<button type="button" class="${cls}" data-h="${h}"${Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}${off ? ' disabled' : ''}>${label}</button>`;
/** Where a card's agent name and Open thread go: its message (`msg`), else its pinned ask (`ask`), else the thread's bottom. */
export type OpenAt = { msg?: string | null; ask?: string };
const openData = (sid: string, to: OpenAt): Record<string, string> => ({ sid, ...(to.msg ? { msg: to.msg } : to.ask ? { ask: to.ask } : {}) });
export const openBtn = (sessionId: string, label = 'Open thread', to: OpenAt = {}): string => btn('open', label, openData(sessionId, to));
/** The agent's name as a button that opens its thread at the card's message, flashed (openAt); its title is its description. */
export const nameBtn = (s: Session, to: OpenAt = {}): string => {
  const tip = to.msg ? 'Open this message in the thread' : 'Open thread';
  const data = Object.entries(openData(s.id, to)).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');
  return `<button type="button" class="nm" data-h="open"${data} title="${tip}"><b>${esc(s.name)}</b></button>`;
};
/** Opens the session's thread with `msg` scrolled into view and flashed, paging back to it (flashAt); else the pinned ask. */
function openAt(sid: string, msg: string | undefined, askId: string): void {
  if (msg) flashAt({ sessionId: sid, id: msg });
  else if (askId) flashAsk(askId);
  run('agent.open', { id: sid });
}
export const sinceWord = (seenAt: number | undefined): string => (seenAt ? hhmm(seenAt) : 'yesterday');
/** The Ask for status icon for a card's agent (ask-for-status spec 5.5), or '' when it's gone; `key`: the card's item. */
const askFor = (sessionId: string, key: string): string => {
  const s = sessionOf(sessionId);
  return s && !s.trashedAt ? askIcon(s, 'mini', key) : '';
};
/** Before today: "yesterday 16:00", as the feed's other rows; today: the time and its age. */
const updateTime = (ts: number): string =>
  `<span class="tm" title="${hhmm(ts)}">${ts < new Date().setHours(0, 0, 0, 0) ? when(ts) : esc(cardAge(ts, Date.now()))}</span>`;

/** The card's first line: dot, local or remote, name, machine tag, folder, then `end`. A machine ask's is the machine. */
function who(sessionId: string | null, machineId: string, end: string, to: OpenAt = {}): string {
  const s = sessionOf(sessionId);
  if (!s) {
    const m = machine(machineId);
    return `<div class="who"><span class="where remote" role="img" aria-label="Remote machine">${GLOBE}</span><b>${esc(m?.label ?? machineId)}</b>${cloudMark(m)}<span class="mlabel">machine</span><span class="path">${esc(how(m))}</span><span class="end">${end}</span></div>`;
  }
  const label = machineOf(s)?.label ?? s.machine;
  return `<div class="who"><span class="dot ${dotClass(s)}"></span>${where(s, label)}${nameBtn(s, to)}<span class="mlabel">${esc(label)}</span>${cloudMark(machineOf(s))}<span class="path" title="${esc(s.cwd)}">${esc(homePath(s.cwd))}</span><span class="end">${end}</span></div>`;
}

/** The current Snapshot and feed, grouped. Asks being answered stay cards until the answer comes back. */
export function feedGroups(): FeedGroups {
  const snap = snapshot();
  const asks = pending.size ? snap.asks.map((a) => (pending.has(a.id) && a.state !== 'open' ? { ...a, state: 'open' as const } : a)) : snap.asks;
  return groupFeed({ asks, entries: home.entries, sessions: snap.sessions, now: Date.now(), homeSeenAt: snap.settings.homeSeenAt, sortOrder: homePrefs(snap.settings).sortOrder, visit: home.visit });
}

export const busy = (): Session[] => snapshot().sessions.filter((s) => !s.trashedAt && s.status === 'busy' && online(s));
export const count = (rows: FeedRow[]): number => rows.reduce((n, r) => n + (r.kind === 'turns' ? r.entries.length : 1), 0);

/** Until when Mark all as seen shows that it worked: a teal fill and "Marked" in its tooltip. */
let markedUntil = 0;
const MARKED_MS = 1500;

/** Mark all as seen, as an icon button with the app's tooltip. */
function markAllBtn(): string {
  const on = Date.now() < markedUntil;
  return `<button type="button" class="ibtn seen${on ? ' on' : ''}" data-h="allseen" aria-label="Mark all as seen" data-tip="${on ? 'Marked' : 'Mark all as seen'}" data-tipid="allseen">${on ? I.check : I.seen}</button>`;
}

/** The view's name, the counts line (the full line in a tooltip when it's cut off), then `extra` (the sort toggle) and Mark all as seen. */
export function homeHead(title: string, extra: string): string {
  const snap = snapshot(), open = openNeeds(snap.asks, snap.sessions), late = open.filter((a) => minsSince(a.since) >= 60).length;
  const fresh = count(feedGroups().fresh), since = sinceWord(snap.settings.homeSeenAt);
  const agents = snap.sessions.filter((s) => !s.trashedAt).length;
  const sum = `${open.length ? `<b>${open.length} waiting on you</b>${late ? ` · <span class="lt">${late} over an hour</span>` : ''}` : '<b>Nothing waiting</b>'}` +
    ` · ${fresh ? `${fresh} new` : 'nothing new'} since ${since} · ${busy().length} running · ${agents} agents on ${snap.machines.length} machines`;
  const full = sum.replace(/<[^>]+>/g, '');
  return `<div class="head hhead"><div class="ttl"><span class="name">${title}</span><span class="sum" tabindex="0" data-tip="${esc(full)}" data-tip-trunc data-tipid="sum">${sum}</span></div><span class="end">${extra}${markAllBtn()}</span></div>`;
}

export function sortToggle(): string {
  const o = homePrefs(snapshot().settings).sortOrder;
  return `<span class="sortseg" role="group" aria-label="Sort the feed">
    <button type="button" data-h="sort" data-v="oldest" aria-pressed="${o === 'oldest'}" title="by Oldest: the longest wait at the top of each group">${I.up}by Oldest</button>
    <button type="button" data-h="sort" data-v="newest" aria-pressed="${o === 'newest'}" title="by Newest: the latest at the top of each group. Blocked asks still lead Needs you.">${I.down}by Newest</button></span>`;
}

/**
 * Quick answers for each kind (spec 5.4's table); `off` disables the ones that type into the agent. `big` is
 * Focus's: large buttons, and no Reply… toggle, because Focus's composer always shows.
 */
export function quick(a: Ask, off: boolean, big: boolean): string {
  const chip = big ? 'chip big' : 'chip';
  const opt = (i: number, label: string, pri: boolean) => btn('opt', label, { ask: a.id, i }, `${chip} ${pri ? 'pri' : ''}`, off);
  const reply = big ? '' : btn('reply', home.openReply.has(a.id) ? 'Close reply' : 'Reply…', { ask: a.id }, 'chip ghost', off);
  switch (a.kind) {
    case 'text': return a.options.map((o, i) => opt(i, esc(o), i === 0)).join('') + reply;
    case 'question-prompt': return a.options.map((o, i) => opt(i, `${i + 1}. ${esc(o)}`, i === 0)).join('');
    case 'permission': case 'trust': return a.options.length ? opt(0, 'Yes', true) + opt(a.options.length - 1, 'No', false) : '';
    case 'review': return btn('review', 'Open review', { sid: a.sessionId ?? '' }, `${chip} pri`);
    case 'machine': return btn('signin', 'Sign in to AWS', { m: a.machine }, `${chip} pri`) + btn('signedin', "I've signed in", { m: a.machine }, chip);
    case 'failure': return btn('continue', 'Tell it to continue', { ask: a.id }, `${chip} pri`, off) + btn('term', 'Show in terminal', { sid: a.sessionId ?? '' }, chip) + reply;
  }
}

/** A failure's context (detector.ts): the error, then "Last step: …" when it had tools. */
export function failParts(context: string): [err: string, step: string] {
  const i = context.indexOf('\n\nLast step: ');
  return i < 0 ? [context, ''] : [context.slice(0, i), context.slice(i + 2)];
}

/** The message's Markdown, then Show all or Show less when it folds. */
function folded(a: Ask, text: string): string {
  const open = home.openLong.has(a.id);
  return askText(text, open) + (isLong(text) ? `<div class="showall">${btn('long', open ? 'Show less' : 'Show all', { id: a.id }, 'lnk t')}</div>` : '');
}

/**
 * An open ask's card: who, the kind line, the question, the actions, then why it can't or didn't send. A question
 * of several lines is the whole message (a model's ask), so it shows as the message, not as a headline.
 */
export function needCard(a: Ask, big = false): string {
  const s = sessionOf(a.sessionId), off = s ? cantReply(s) : null;
  const [icon, words, why] = kindOf(a);
  const tone = a.kind === 'failure' || clockStyle(minsSince(a.since)).tone === 'red' ? 'l' : 'w';
  const end = a.kind === 'failure' ? `<span class="tm">${agoShort(minsSince(a.since))} ago</span>` : clock(a.since);
  let body = a.kind === 'failure' || a.kind === 'review' ? `<div class="q">${renderInline(a.question)}</div>` : askMessage(a, (t) => folded(a, t));
  if (a.kind === 'failure') {
    const [err, step] = failParts(a.context);
    body += (err ? `<div class="err">${esc(err)}</div>` : '') + (step ? `<div class="ctx">${esc(step)}</div>` : '');
  }
  else if (a.kind === 'review') {
    const r = snapshot().reviews.find((x) => x.sessionId === a.sessionId && x.listening);
    if (r || a.context) body += `<div class="ctx">${a.context ? `${renderInline(a.context)} ` : ''}${r ? `<span class="mono">${esc(homePath(r.file))}</span>` : ''}</div>`;
  }
  const agent = a.kind === 'failure' || a.kind === 'review' ? null : backgroundAgent(a.context);
  if (agent) body += `<div class="ctx">Asked by the ${esc(agent)} agent, a background agent of this session</div>`;
  const held = home.held.get(a.id), wait = home.waiting.get(a.id);
  const reply = home.openReply.has(a.id) && !off
    ? `<div class="reply"><textarea data-for="${esc(a.id)}" rows="1" aria-label="Reply to ${esc(s?.name)}" placeholder="Reply to ${esc(s?.name)}. Enter to send, Shift+Enter for a new line"></textarea>${btn('send', 'Send', { ask: a.id }, 'send')}</div>`
    : '';
  return `<article class="fc ${tone}" data-card="${esc(a.id)}">${who(a.sessionId, a.machine, end, { msg: a.itemId, ask: a.id })}
    <div class="kind">${icon}${words}<span class="why">· ${why}</span></div>${body}
    <div class="acts">${quick(a, !!off, big)}<span class="sp"></span>${s ? openBtn(s.id, 'Open thread', { msg: a.itemId, ask: a.id }) : ''}${btn('handled', 'Mark handled', { ask: a.id })}${a.itemId ? todoBtn(a.itemId) : ''}</div>
    ${off && a.kind !== 'review' ? `<div class="off">${esc(off)}</div>` : ''}${held ? `<div class="held" role="status">Not sent: ${esc(held)}</div>` : ''}${wait ? `<div class="held" role="status">${esc(wait.text)} ${btn('opt', 'Try again', { ask: a.id, i: wait.option }, 'chip ghost', !!off)}</div>` : ''}${reply}</article>`;
}

export { isLong };

function turnCard(e: FeedEntry): string {
  const { item } = e, text = stripMarkdown(item.text).split('\n')[0]!.trim();
  return `<article class="fc mini">${who(item.sessionId, '', tm(item.ts), { msg: item.id })}
    <div class="line">${I.done}<span class="lbl">Finished its turn${text ? ':' : ''}</span>${text ? `<span class="txt" title="${esc(text)}">${esc(text)}</span>` : '<span class="txt"></span>'}${openBtn(item.sessionId, 'Open', { msg: item.id })}${todoBtn(item.id)}${askFor(item.sessionId, item.id)}</div></article>`;
}

const HISTORY: Record<'handled' | 'terminal', string> = { handled: 'You marked handled', terminal: 'Answered in the terminal' };

/** Every row but an open ask's card. */
export function rowHtml(r: FeedRow): string {
  switch (r.kind) {
    case 'need': return needCard(r.ask);
    case 'done': {
      const s = sessionOf(r.ask.sessionId), name = s?.name ?? machine(r.ask.machine)?.label ?? r.ask.machine;
      return `<div class="fr rc" role="status">${I.check}<b>${esc(name)}</b><span class="txt">${esc(r.receipt)}</span>${s ? openBtn(s.id) : ''}</div>`;
    }
    case 'update': {
      const { item, asked } = r.entry, long = isLong(item.text), open = home.openLong.has(item.id);
      // When Ask for status would show this very card, the card says so and Ask anyway takes the icon's place (spec 5.5).
      const s = sessionOf(item.sessionId), shows = s && !s.trashedAt ? showsUpdate(s, item.id) : null;
      const why = shows && s ? showsLine(s.name, shows, Date.now()) : '';
      const ask = shows ? `<button type="button" class="chip" data-ask-anyway="${esc(item.sessionId)}" data-tip="${esc(`${why} ${ANYWAY_SENDS}`)}" data-tipid="anyway-${esc(item.id)}">${ASKI(13)}Ask anyway</button>` : askFor(item.sessionId, item.id);
      return `<article class="fc t">${who(item.sessionId, '', updateTime(item.ts), { msg: item.id })}
        <div class="kind">${I.update}Update you asked for${r.isNew ? '<span class="tag new">New</span>' : ''}</div>
        ${asked ? `<div class="asked">You asked “${esc(stripMarkdown(asked.text))}” at ${hhmm(asked.ts)}</div>` : ''}
        <div class="md ${long && !open ? 'long' : ''}">${renderMarkdown(item.text)}</div>
        ${why ? `<div class="rwhy small">${esc(why)}</div>` : ''}
        <div class="acts">${long ? btn('long', open ? 'Show less' : 'Show all', { id: item.id }, 'chip ghost') : ''}<span class="sp"></span>${openBtn(item.sessionId, 'Open thread', { msg: item.id })}${r.isNew ? btn('seen', 'Mark read', { sid: item.sessionId, ts: item.ts }) : ''}${todoBtn(item.id)}${ask}</div></article>`;
    }
    case 'turn': return turnCard(r.entry);
    case 'turns': {
      const key = r.entries[0]!.item.id, open = home.openFolds.has(key), s = sessionOf(r.sessionId);
      const ts = r.entries.map((e) => e.item.ts), lastTs = Math.max(...ts);
      const head = `<button type="button" class="fr fold" data-h="fold" data-id="${esc(key)}" aria-expanded="${open}">${I.done}<b>${esc(s?.name ?? r.sessionId)}</b>${s ? where(s, machineOf(s)?.label ?? s.machine) : ''}<span class="txt">Finished ${r.entries.length} turns</span>${tm(lastTs)}</button>`;
      return head + (open ? r.entries.map(turnCard).join('') : '');
    }
    case 'history': {
      const s = sessionOf(r.sessionId), q = r.ask ? `“${stripMarkdown(r.ask.question)}”` : '';
      const text = r.what === 'answered' ? (r.item ? `You answered. ${r.item.text}` : `You answered ${q}`)
        : r.what === 'sent' ? `You sent. ${r.item?.text ?? ''}`
        : r.what === 'gap' ? (r.item?.text ?? '')
        : `${HISTORY[r.what]}: ${q}`;
      const icon = r.what === 'gap' ? I.plug : I.check;
      return `<div class="fr">${icon}<b>${esc(s?.name ?? r.sessionId ?? '')}</b>${s ? where(s, machineOf(s)?.label ?? s.machine) : ''}<span class="txt" title="${esc(text)}">${esc(text)}</span>${tm(r.ts)}${s ? openBtn(s.id, 'Open') : ''}</div>`;
    }
  }
}

const grp = (label: string, n?: number): string => `<div class="fgrp">${label}${n === undefined ? '' : `<span class="cnt">${n}</span>`}</div>`;
const section = (label: string, body: string): string => `<section aria-label="${label}">${grp(label)}${body}</section>`;
const calm = (b: string, s: string): string => `<div class="calm"><span class="okbadge">${I.bigcheck}</span><div><b>${b}</b>${s}</div></div>`;
const running = (n: number): string => `${n} agent${n === 1 ? ' is' : 's are'} running.`;

/** Under Now, one dashed row per agent asked for status and not replied yet, queued prompts too (ask-for-status spec 5.5). */
function pendingRows(): string {
  const now = Date.now();
  const rows = snapshot().sessions.flatMap((s) => {
    const c = s.trashedAt ? null : pendingAsk(s);
    return c ? [`<div class="fr pend">${ASKI(14)}<b>${esc(s.name)}</b><span class="txt">${esc(pendingRow(c, s.status === 'busy', now))}</span>${openBtn(s.id, 'Open')}</div>`] : [];
  });
  return rows.length ? `<div class="fsub">${pendingHeading(rows.length)}</div>${rows.join('')}` : '';
}

/** The groups (spec 5.3), or one of Overview's filters (`only`, plan Task 7). */
export function feedHtml(g: FeedGroups, only?: 'finished' | 'running' | 'machines'): string {
  const snap = snapshot(), seenAt = snap.settings.homeSeenAt, since = sinceWord(seenAt);
  if (only === 'finished')
    return g.fresh.length ? grp(`Since you last looked${seenAt ? ` at ${since}` : ''}`, count(g.fresh)) + g.fresh.map(rowHtml).join('')
      : calm(`Nothing new since ${since}.`, 'Finished turns and updates you asked for show here.');
  if (only === 'running') {
    const b = busy();
    return grp('Running now', b.length) + (b.length ? b.map((s) => {
      const act = s.activity ? stripMarkdown(s.activity.text).split('\n')[0]! : '';
      return `<article class="fc mini">${who(s.id, s.machine, tm(s.activity?.ts ?? s.lastActivity))}<div class="line"><span class="dot busy"></span><span class="txt">${esc(act)}</span>${askIcon(s, 'mini', 'run')}${openBtn(s.id, 'Open')}</div></article>`;
    }).join('') : calm('Nothing is running.', ''));
  }
  if (only === 'machines') {
    const rows = snap.machines.map((m) => {
      const n = snap.sessions.filter((s) => s.machine === m.id && !s.trashedAt).length, ok = m.state === 'connected';
      return `<div class="fr"><span class="dot ${ok ? 'busy' : 'off'}"></span>${m.id === 'local' ? LAPTOP : GLOBE}<b>${esc(m.label)}</b>${cloudMark(m)}<span class="mst ${ok ? 'ok' : 'bad'}">${STATE_WORD[m.state][0]!.toUpperCase()}${STATE_WORD[m.state].slice(1)}</span><span class="txt">${esc(how(m))} · ${n} agent${n === 1 ? '' : 's'}</span></div>`;
    });
    const signIns = g.needs.filter((r) => r.kind === 'need' && r.ask.kind === 'machine');
    const gaps = g.earlier.filter((r) => r.kind === 'history' && r.what === 'gap');
    return grp('Machines', snap.machines.length) + signIns.map(rowHtml).join('') + rows.join('') + gaps.map(rowHtml).join('');
  }
  const open = g.needs.filter((r) => r.kind === 'need').length, order = homePrefs(snap.settings).sortOrder;
  let now = '';
  if (g.needs.length) now += `<div class="fsub">Needs you · ${open} · blocked first, then the ones that went ahead; ${order} first in each</div>` + g.needs.map(rowHtml).join('');
  now += pendingRows();
  if (g.fresh.length) now += `<div class="fsub">New since you last looked${seenAt ? ` at ${since}` : ''} · ${count(g.fresh)}</div>` + g.fresh.map(rowHtml).join('');
  if (!g.needs.length && !g.fresh.length) now += calm('Nothing needs you.', `Nothing new since ${since}. ${running(busy().length)}`);
  else if (!open) now += `<div class="fsub">${I.check} Nothing else is waiting on you.</div>`;
  return section('Now', now) +
    (g.earlier.length ? section('Earlier today', g.earlier.map(rowHtml).join('')) : '') +
    (g.yesterday.length ? section('Yesterday', g.yesterday.map(rowHtml).join('')) : '');
}

const askOf = (id: string | undefined): Ask | undefined => snapshot().asks.find((a) => a.id === id);
const run = (id: string, args: Record<string, unknown>): void =>
  void window.inbox.executeCommand(id, args).then((r) => r.ok || console.error(`switchboard: ${id}: ${r.error}`), console.error);
const toggle = (set: Set<string>, id: string): void => void (set.delete(id) || set.add(id));

/** Grows a reply box with its text until max-height (8 lines) makes it scroll. */
export function grow(t: HTMLTextAreaElement): void {
  t.style.height = 'auto';
  t.style.height = `${t.scrollHeight + 2}px`;
}

function send(askId: string): void {
  const a = askOf(askId), box = document.querySelector<HTMLTextAreaElement>(`.hpane textarea[data-for="${CSS.escape(askId)}"]`);
  const text = box?.value ?? '';
  if (!a || !text.trim()) return void box?.focus();
  void answer(a, { text });
}

// One listener for every card button; the to-do icon is thread.ts's (`.main [data-todo]`).
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.hpane [data-h]');
  if (!b || b.disabled) return;
  const { h, ask: askId = '', sid = '', id = '', m = '' } = b.dataset;
  const a = askOf(askId);
  switch (h) {
    case 'opt': if (a) void answer(a, { option: Number(b.dataset.i) }); return;
    case 'continue': if (a) void answer(a, { text: 'continue' }); return;
    case 'send': return send(askId);
    case 'reply':
      toggle(home.openReply, askId);
      refresh();
      document.querySelector<HTMLTextAreaElement>(`.hpane textarea[data-for="${CSS.escape(askId)}"]`)?.focus();
      return;
    case 'handled': return void handle(askId);
    case 'open': return openAt(sid, b.dataset.msg, askId);
    case 'term': return run('agent.showInTerminal', { id: sid });
    case 'review': {
      const r = snapshot().reviews.find((x) => x.sessionId === sid && x.listening);
      return navigate({ kind: 'session', id: sid, tab: r?.id ?? 'thread' });
    }
    case 'signin': return navigate({ kind: 'signin', machine: m });
    case 'signedin': return void window.inbox.checkMachine(m).catch(console.error);
    case 'long': toggle(home.openLong, id); return refresh();
    case 'fold': toggle(home.openFolds, id); return refresh();
    case 'seen': return void window.inbox.markSeen(sid, Number(b.dataset.ts)).catch(console.error);
    case 'allseen':
      markedUntil = Date.now() + MARKED_MS;
      setTimeout(refresh, MARKED_MS + 50);
      run('home.markAllSeen', {});
      return refresh();
    case 'sort': if (b.dataset.v !== homePrefs(snapshot().settings).sortOrder) run('home.toggleSort', {}); return;
  }
});

// In a reply box, Enter sends and Shift+Enter adds a line (Ruling 28).
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (!t.matches?.('.hpane textarea[data-for]') || e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  send(t.dataset.for!);
});
document.addEventListener('input', (e) => {
  if ((e.target as Element).matches?.('.hpane textarea[data-for]')) grow(e.target as HTMLTextAreaElement);
});
