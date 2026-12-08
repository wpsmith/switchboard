// Focus (home feed spec 5.9, the mockup's renderC, focusCard and allClear): one waiting item at a time, large,
// with its context and the answer area, the rest in a strip below, and All clear when nothing is waiting.
import type { Ask, Session, ThreadItem } from '../../shared/types';
import { clockStyle } from '../../shared/clock';
import { ago, clock, esc, hhmm, home as homePath, minsSince } from '../format';
import { renderInline, renderMarkdown, stripMarkdown } from '../markdown';
import { shownText, withImages } from '../images';
import { cantReply, machineOf, refresh, snapshot } from '../router';
import { cloudMark, dotClass, GLOBE, where } from '../views/sidebar';
import { todoBtn } from '../views/pins';
import { paint } from '../views/home';
import { ssoCommand } from '../views/signin-dialog';
import { btn, busy, failParts, feedGroups, homeHead, how, I, tm, isLong, kindOf, machine, nameBtn, openBtn, quick, sessionOf, sinceWord } from './cards';
import { focusQueue, openNeeds } from './order';
import { home, pending } from './state';

/** Context around the ask (plan "Values"): up to 3 items before it, and 10 items at most. */
const BEFORE = 3, MAX = 10;

/** Each ask's thread, fetched once (spec 5.8); 'loading' until it arrives. */
const threads = new Map<string, ThreadItem[] | 'loading'>();
/** The ask shown at the last redraw: when it leaves the queue, Focus moves on. */
let shown: string | null = null;
/** Drafts of the items stepped away from with Later or the strip, by ask id. */
const drafts = new Map<string, string>();

const label = (s: Session): string => machineOf(s)?.label ?? s.machine;
const nameOf = (a: Ask | undefined): string => {
  const s = sessionOf(a?.sessionId ?? null);
  return s?.name ?? (a ? machine(a.machine)?.label ?? a.machine : '');
};
const pane = (s: Session | undefined): string => (s && s.target.kind !== 'none' ? `${s.target.kind} pane ${s.target.label}` : '');
const tone = (a: Ask): 'l' | 'w' => (a.kind === 'failure' || clockStyle(minsSince(a.since)).tone === 'red' ? 'l' : 'w');

/** Open asks not answered this visit, blocked first then oldest. One being answered stays until its answer is back. */
function queue(): Ask[] {
  const snap = snapshot();
  const asks = snap.asks.map((a) => (pending.has(a.id) && a.state !== 'open' ? { ...a, state: 'open' as const } : a));
  return focusQueue(openNeeds(asks, snap.sessions).filter((a) => !home.visit.has(a.id)));
}

function thread(a: Ask): ThreadItem[] | undefined {
  const t = threads.get(a.id);
  if (t !== undefined) return t === 'loading' ? undefined : t;
  if (!a.sessionId || !a.itemId) return undefined;
  threads.set(a.id, 'loading');
  window.inbox.getThread(a.sessionId).then(
    (items) => (threads.set(a.id, items), refresh()),
    (err: unknown) => (threads.set(a.id, []), console.error(err))
  );
  return undefined;
}

function msg(i: ThreadItem): string {
  if (i.kind === 'tools' || i.kind === 'receipt' || i.kind === 'gap') return `<div class="tools">${esc(i.text)}</div>`;
  if (i.kind === 'review') return '';
  const me = i.kind === 'user', key = `c-${i.id}`, long = isLong(i.text), open = home.openLong.has(key);
  const body = me ? withImages(renderMarkdown(shownText(i)), i, sessionOf(i.sessionId)) : renderMarkdown(i.text);
  return `<div class="cm${me ? ' me' : ''}"><span class="meta">${me ? 'You' : 'Claude'} · ${hhmm(i.ts)}</span><div class="txt md${long && !open ? ' long' : ''}">${body}</div>${long ? btn('long', open ? 'Show less' : 'Show all', { id: key }, 'lnk t') : ''}</div>`;
}

/** The messages before the ask, the ask, what it shows on screen, then what the agent did since. */
function context(a: Ask, s: Session | undefined): string {
  const items = thread(a), at = items && a.itemId ? items.findIndex((i) => i.id === a.itemId) : -1;
  const item = at >= 0 ? items![at]! : undefined;
  const before = item ? items!.slice(Math.max(0, at - BEFORE), at) : [];
  const after = item ? items!.slice(at + 1, at + 1 + MAX - before.length) : [];
  const typed = a.kind === 'text' || a.kind === 'question-prompt';
  // Not found (or still loading): the ask's own question and context.
  const [err, step] = a.kind === 'failure' ? failParts(a.context) : ['', ''];
  const text = err ? `<span class="bad">${esc(err)}</span>`
    : item && typed && item.text ? renderMarkdown(item.text)
    : (a.question.includes('\n') ? renderMarkdown(a.question) : renderInline(a.question)) + (typed && a.context && a.context !== a.question ? `<div class="ctx">${renderMarkdown(a.context)}</div>` : '');
  if (a.kind === 'machine') { // the mockup's sign-in card: what happened, then the command signing in runs
    const p = machine(a.machine)?.awsProfile;
    return `<div class="cm"><div class="txt">${renderInline(a.question)}</div></div>` +
      `<div class="cm"><span class="meta">Signing in runs</span><pre class="scr">${esc(ssoCommand(p))}</pre></div>`;
  }
  const who = s ? 'Claude' : esc(machine(a.machine)?.label ?? a.machine);
  let h = before.map(msg).join('') +
    `<div class="cm cq"><span class="meta">${who} · ${hhmm(a.since)} · ${a.kind === 'failure' ? 'the error' : 'the ask'}</span><div class="txt md">${text}</div></div>`;
  if (a.kind === 'permission' || a.kind === 'trust')
    h += `<div class="cm"><span class="meta">On screen${pane(s) ? ` in ${esc(pane(s))}` : ''}</span><pre class="scr">${esc([a.question, a.context].filter(Boolean).join('\n'))}</pre></div>`;
  else if (a.kind === 'review') {
    const r = snapshot().reviews.find((x) => x.sessionId === a.sessionId && x.listening);
    if (r) h += `<div class="cm"><span class="meta">Review</span><div class="txt mono">${esc(homePath(r.file))}</div></div>`;
  } else if (step) h += `<div class="cm"><div class="txt ctx">${esc(step)}</div></div>`;
  if (after.length) h += `<div class="since">Since it asked, ${ago(minsSince(a.since))} ago, it kept going</div>` + after.map(msg).join('');
  return h;
}

function focusCard(a: Ask): string {
  const s = sessionOf(a.sessionId), off = s ? cantReply(s) : null, p = pane(s), tn = tone(a);
  const [, words, why] = kindOf(a);
  const r1 = s
    ? `<div class="r1"><span class="dot ${dotClass(s)}"></span>${where(s, label(s))}${nameBtn(s, { msg: a.itemId, ask: a.id })}<span class="mlabel">${esc(label(s))}</span>${cloudMark(machineOf(s))}<span class="path" title="${esc(s.cwd)}">${esc(homePath(s.cwd))}</span><span class="end">${p ? `<span class="via">${esc(p)}</span>` : ''}${a.kind === 'failure' ? '' : clock(a.since)}</span></div>`
    : `<div class="r1"><span class="where remote" role="img" aria-label="Remote machine">${GLOBE}</span><b>${esc(nameOf(a))}</b>${cloudMark(machine(a.machine))}<span class="mlabel">machine</span><span class="path">${esc(how(machine(a.machine)))}</span><span class="end">${clock(a.since)}</span></div>`;
  const wentAhead = a.kind === 'text' && !a.blocked;
  const st = `<div class="st">${words}<span>${why} · ${a.kind === 'failure' ? 'stopped' : 'asked'} at ${hhmm(a.since)}${wentAhead ? ' · still working' : ''}</span></div>`;
  const typed = a.kind === 'text' || a.kind === 'failure';
  const hint = off && a.kind !== 'review' ? off
    : typed ? `Enter to send, Shift+Enter for a new line. It's typed into ${p}.`
    : a.kind === 'question-prompt' ? `A question prompt is a menu in the terminal, so each answer is a key press in ${p}.`
    : (a.kind === 'permission' || a.kind === 'trust') && a.options.length ? `Yes presses 1, No presses ${a.options.length} in ${p}. To say what to do instead, open the thread.`
    : '';
  const comp = typed
    ? `<div class="composer"><textarea data-for="${esc(a.id)}" rows="1" aria-label="Reply to ${esc(nameOf(a))}" placeholder="Or write your own answer to ${esc(nameOf(a))}"${off ? ' disabled' : ''}></textarea>${btn('send', 'Send', { ask: a.id }, 'send', !!off)}</div>`
    : '';
  const held = home.held.get(a.id);
  return `<article class="fcard${tn === 'l' ? ' lt' : ''}" data-card="${esc(a.id)}" aria-label="${esc(nameOf(a))}: ${words}"><div class="fh ${tn}">${r1}${st}</div>
    <div class="ctxs">${context(a, s)}</div>
    <div class="fans"><div class="big">${quick(a, !!off, true)}</div>${comp}${hint ? `<span class="chint">${esc(hint)}</span>` : ''}${held ? `<div class="held" role="status">Not sent: ${esc(held)}</div>` : ''}
      <div class="row">${s ? openBtn(s.id, 'Open thread', { msg: a.itemId, ask: a.id }) : ''}${btn('handled', 'Mark handled', { ask: a.id })}${btn('later', 'Later', { ask: a.id })}${a.itemId ? todoBtn(a.itemId) : ''}<span class="sp"></span>${wentAhead ? '<span class="chint">It went ahead with a guess; answering corrects it.</span>' : ''}</div></div></article>`;
}

function strip(rest: Ask[]): string {
  const qc = (a: Ask): string => {
    const s = sessionOf(a.sessionId);
    return `<button type="button" class="qc ${tone(a)}" data-h="pick" data-ask="${esc(a.id)}"><span class="top">${s ? where(s, label(s)) : GLOBE}<b>${esc(nameOf(a))}</b>${a.kind === 'failure' ? '<span class="clock l">failed</span>' : clock(a.since)}</span><span class="s">${esc(kindOf(a)[1])}: ${esc(stripMarkdown(a.question))}</span></button>`;
  };
  return `<div class="queue"><div class="qhd">Next · ${rest.length} · blocked first, then the ones that went ahead; oldest first in each</div><div class="qs">${rest.length ? rest.map(qc).join('') : "<span class=\"qempty\">Nothing else is waiting. Answer this one and you're clear.</span>"}</div></div>`;
}

function allClear(): string {
  const snap = snapshot(), seenAt = snap.settings.homeSeenAt, since = sinceWord(seenAt), b = busy();
  const by = (sid: string): string => {
    const s = sessionOf(sid);
    return `<b>${esc(s?.name ?? sid)}</b>${s ? where(s, label(s)) : ''}`;
  };
  const rows = [...home.visit].map(([id, receipt]) =>
    `<div class="fr ok">${I.check}<b>${esc(nameOf(snap.asks.find((a) => a.id === id)))}</b><span class="txt" title="${esc(receipt)}">${esc(receipt)}</span></div>`);
  for (const r of feedGroups().fresh) {
    for (const e of r.kind === 'turns' ? r.entries : r.kind === 'turn' || r.kind === 'update' ? [r.entry] : []) {
      const { item } = e;
      if (r.kind === 'update') {
        const open = home.openLong.has(item.id);
        rows.push(`<div class="fr">${I.update}${by(item.sessionId)}<span class="txt">Update: ${esc(stripMarkdown(item.text))}</span>${tm(item.ts)}${btn('long', open ? 'Hide' : 'Read', { id: item.id }, 'lnk t')}</div>${open ? `<div class="md more">${renderMarkdown(item.text)}</div>` : ''}`);
      } else rows.push(`<div class="fr">${I.done}${by(item.sessionId)}<span class="txt">Finished: ${esc(stripMarkdown(item.text).split('\n')[0]!)}</span>${tm(item.ts)}</div>`);
    }
  }
  const running = b.map((s) => {
    const act = s.activity ? stripMarkdown(s.activity.text).split('\n')[0]! : '';
    return `<div class="fr"><span class="dot busy"></span>${where(s, label(s))}<b>${esc(s.name)}</b><span class="txt" title="${esc(act)}">${esc(act)}</span>${openBtn(s.id, 'Open')}</div>`;
  });
  const n = home.visit.size;
  return `<div class="clear"><div class="hero"><span class="okbadge">${I.bigcheck}</span><div><h2>All clear</h2><p>Nothing is waiting on you.${n ? ` You answered or handled ${n} just now.` : ''} New asks come straight here.</p></div></div>
    <div class="cols"><section class="box"><h3>Since you last looked${seenAt ? ` at ${since}` : ''}</h3>${rows.length ? rows.join('') : `<div class="none">Nothing new since ${since}.</div>`}</section>
    <section class="box"><h3>Running now · ${b.length}</h3>${running.length ? running.join('') : '<div class="none">Nothing is running.</div>'}</section></div></div>`;
}

export function renderFocus(root: HTMLElement): void {
  if (!root.querySelector('.hpane.fview')) { // entering Focus: Later and the banner are per visit to it
    home.later.clear();
    home.focusId = home.banner = shown = null;
    home.slide = false;
    drafts.clear();
  }
  const q = queue();
  if (shown && !q.some((a) => a.id === shown)) {
    // Answered here: the receipt, and the next item slides in. Closed anywhere else: just the next item.
    const receipt = home.visit.get(shown);
    home.banner = receipt === undefined ? null : `${nameOf(snapshot().asks.find((a) => a.id === shown))}: ${receipt}`;
    home.slide = receipt !== undefined;
    drafts.delete(shown);
    home.focusId = null;
  }
  const cur = q.find((a) => a.id === home.focusId) ?? q.find((a) => !home.later.has(a.id)) ?? q[0];
  home.focusId = shown = cur?.id ?? null;
  const banner = home.banner ? `<div class="banner" role="status">${I.check}<span>${esc(home.banner)}</span></div>` : '';
  if (!cur) return paint(root, `<div class="hpane fview">${homeHead('Focus', '')}<div class="fwrap">${banner}${allClear()}</div></div>`);

  const same = root.querySelector('.fcard')?.getAttribute('data-card') === cur.id;
  const top = same ? root.querySelector('.ctxs')?.scrollTop ?? 0 : 0;
  paint(root, `<div class="hpane fview">${homeHead('Focus', `<span class="chint pos">${q.indexOf(cur) + 1} of ${q.length}</span>`)}<div class="fwrap focus">${banner}${focusCard(cur)}</div>${strip(q.filter((a) => a !== cur))}</div>`);
  const ctxs = root.querySelector('.ctxs');
  if (ctxs) ctxs.scrollTop = top; // a redraw keeps where the user scrolled the context to
  const box = root.querySelector<HTMLTextAreaElement>('.fcard .composer textarea');
  if (box && !box.value && drafts.has(cur.id)) box.value = drafts.get(cur.id)!;
  // The slide is put on the drawn card, not in its markup, so a later redraw doesn't replay it. A redraw while it
  // still runs (answering changes the Snapshot, and saved answers refresh after it) carries it on where it was.
  if (home.slide) slid = { id: cur.id, at: performance.now() };
  home.slide = false;
  const card = root.querySelector<HTMLElement>('.fcard'), t = slid?.id === cur.id ? performance.now() - slid.at : SLIDE_MS;
  if (card && t < SLIDE_MS) {
    card.classList.add('in');
    card.style.animationDelay = `-${Math.round(t)}ms`;
  }
}

const SLIDE_MS = 380; // .fcard.in's animation in styles.css
let slid: { id: string; at: number } | null = null;

// Later and the strip; every other button is cards.ts's.
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.hpane.fview [data-h="later"], .hpane.fview [data-h="pick"]');
  if (!b) return;
  const box = document.querySelector<HTMLTextAreaElement>('.fcard .composer textarea');
  if (box?.value && home.focusId) drafts.set(home.focusId, box.value);
  if (b.dataset.h === 'later') {
    home.later.add(b.dataset.ask!);
    home.focusId = null;
  } else home.focusId = b.dataset.ask!;
  home.banner = null;
  home.slide = true;
  refresh();
});
