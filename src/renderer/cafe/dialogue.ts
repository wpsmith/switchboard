// The dialogue box (spec 5.10; DA4, cafe-view.html .dlg; the flow of cafe-scene.js:695-746): real DOM over the scene.
// Its body is the real needCard(ask), written with paintInto inside the Café's .hpane, so the card listener and
// Enter-to-send (cards.ts) answer through answer() and handle() as Home's cards do; CSS reskins it. T3.5: typing.
import './dialogue.css';
import type { Ask, Session } from '../../shared/types';
import { esc } from '../format';
import { stripMarkdown } from '../markdown';
import { how, I, machine, nameBtn, needCard, openBtn } from '../home/cards';
import { machineOf, snapshot } from '../router';
import { paintInto } from '../views/home';
import { askStatus } from '../views/status';
import { openerFor } from './cast';
import type { CastMember } from './theme';
import { revealText } from './typing';
import { agentLevel, BADGES } from '../../shared/points';

export type Talk =
  | { kind: 'agent'; session: Session; member: CastMember; ask: Ask | null }
  | { kind: 'note'; ask: Ask }
  | { kind: 'more'; items: { id: string; name: string; sub: string }[] };
export type Why = 'bye' | 'escape' | 'closed';
export interface Dialogue {
  open(t: Talk): void;
  update(t: Talk): void;
  close(why: Why): void;
  /** Shows the typing text whole at once (the window hid, 5.12). */
  finishTyping(): void;
  talkingTo(): string | null;
}

const PLUG = I.plug.replace('width="13" height="13"', 'width="54" height="54"');
/** The box's choices, in order: the card's actions and Try again (not the to-do icon), then Bye. */
const CHOICES = '.body .acts button:not(.tdbtn), .body .held button, button.bye';

export function createDialogue(
  el: HTMLElement,
  o: { portrait(m: CastMember): Promise<HTMLCanvasElement>; bye: string; onClose(why: Why): void; talking?: (on: boolean) => void; onPick?: (id: string) => void }
): Dialogue {
  const box = document.createElement('section');
  box.className = 'cafe-dlg';
  box.setAttribute('role', 'region');
  box.hidden = true;
  box.innerHTML = `<div class="por" aria-hidden="true"></div><div class="main">
  <div class="plate"><h2></h2><span class="who"></span><span class="cafe-voice" hidden></span></div>
  <div class="voice" aria-hidden="true"></div>
  <div class="body"></div>
  <div class="end"><button type="button" class="bye">${esc(o.bye)}</button></div>
</div>`;
  el.append(box);
  const q = <T extends HTMLElement>(s: string) => box.querySelector<T>(s)!;
  const por = q('.por'), h2 = q('h2'), who = q('.plate .who'), voice = q('.voice'), body = q('.body');
  let talk: Talk | null = null, face = '', whoHtml = '', lastHtml = '';
  let stopTyping: (() => void) | null = null;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const choices = () => [...box.querySelectorAll<HTMLButtonElement>(CHOICES)];
  const key = (b: HTMLElement) => `${b.className}|${b.dataset.h ?? ''}|${b.dataset.i ?? ''}|${b.dataset.c ?? ''}`;
  /** One choice is the box's Tab stop (a roving tabindex). */
  function rove(to: HTMLButtonElement | undefined): void {
    for (const b of choices()) {
      const t = b === to ? 0 : -1;
      if (b.tabIndex !== t) b.tabIndex = t;
    }
  }
  const first = () => choices().find((b) => !b.disabled);

  function render(t: Talk): void {
    const set = (e: HTMLElement, name: string, v: string | null) => {
      if (v === null) e.removeAttribute(name);
      else if (e.getAttribute(name) !== v) e.setAttribute(name, v);
    };
    const text = (e: HTMLElement, v: string) => {
      if (e.textContent !== v) e.textContent = v;
    };
    // the name plate: the portrait, the character's name, the agent as nameBtn and its machine chip
    let title: string, plate: string, line = '', voiceTitle: string | null = null, look: string;
    if (t.kind === 'agent') {
      const s = t.session, m = t.member;
      title = s.name;
      // Add level and badges if points are on (spec 5.16)
      let levelBadges = '';
      const snap = snapshot();
      if (snap.settings.beta?.cafePoints && snap.points) {
        const points = snap.points;
        const turns = points.bySession[s.id]?.turns ?? 0;
        const level = agentLevel(turns);
        levelBadges = ` <span class="lvl">Lv ${level}</span>`;
        // Show regular's badges (badges have scope like "regular:<themeId>:<regularId>")
        const regularBadges = points.badges.filter(b => {
          const parts = b.scope.split(':');
          return parts.length === 3 && parts[0] === 'regular' && parts[2] === m.id;
        });
        for (const badge of regularBadges) {
          const badgeInfo = BADGES[badge.id];
          levelBadges += ` <span class="badge" title="${esc(badgeInfo.name)}">${esc(badgeInfo.name)}</span>`;
        }
      }
      plate = `${nameBtn(s, t.ask ? { msg: t.ask.itemId, ask: t.ask.id } : {})}${levelBadges}<span class="mlabel">${esc(machineOf(s)?.label ?? s.machine)}</span>`;
      // the decorative line (R9, D12): the opener for the ask; with no ask, role · personality; titled with the voice
      line = t.ask ? (openerFor(m, t.ask) ?? '') : [m.role, m.personality].filter(Boolean).join(' · ');
      if (t.ask && line) line = `“${line}”`;
      voiceTitle = m.voice;
      look = `${m.id}|${JSON.stringify(m.variant)}|${m.model}`;
      text(h2, m.name);
    } else if (t.kind === 'note') {
      const mc = machine(t.ask.machine);
      title = mc?.label ?? t.ask.machine;
      plate = `<span class="mlabel">${esc(how(mc))}</span><span>a note on the door</span>`;
      look = 'note';
      text(h2, title);
    } else {
      // the "+N more inside" list, opened by walking to the noticeboard (5.5, 5.10): a button per overflow agent
      title = 'the noticeboard';
      plate = '';
      look = 'note';
      text(h2, 'Noticeboard');
    }
    set(box, 'aria-label', `Talking with ${title}`);
    if (plate !== whoHtml) who.innerHTML = whoHtml = plate;
    text(voice, line);
    set(voice, 'title', voiceTitle);
    if (voice.hidden !== !line) voice.hidden = !line;
    if (look !== face) {
      face = look;
      if (t.kind === 'agent') {
        por.textContent = t.member.name.slice(0, 1); // the design's initial, until the portrait is drawn
        const want = look;
        o.portrait(t.member).then((c) => face === want && por.replaceChildren(c), () => {}); // no WebGL: the initial stays
      } else por.innerHTML = PLUG;
    }

    // the body: the real card, or an agent's latest activity with Ask for status and Open thread
    const ae = document.activeElement as HTMLElement | null, inBody = !!ae && body.contains(ae), had = inBody && ae.matches(CHOICES) ? key(ae) : null;
    const stop = box.querySelector<HTMLElement>('[tabindex="0"]');
    const stopKey = stop?.matches(CHOICES) ? key(stop) : null;
    let html: string;
    if (t.kind === 'more')
      html = `<div class="acts">${t.items
        .map((i) => `<button type="button" class="chip" data-pick="${esc(i.id)}"><b>${esc(i.name)}</b><span class="s">${esc(i.sub)}</span></button>`)
        .join('')}</div>`;
    // the card's .who row (hidden behind the plate) holds its waiting clock: dropped, so the HTML doesn't change with the
    // time and the 30 s tick never rewrites the box (R19, P5). The row holds spans and buttons only, never a <div>.
    else if (t.kind === 'note' || t.ask) html = needCard(t.kind === 'note' ? t.ask : t.ask!).replace(/<div class="who">[\s\S]*?<\/div>/, '');
    else {
      const act = t.session.activity ? stripMarkdown(t.session.activity.text).split('\n')[0]!.trim() : '';
      html = `<div class="say">${esc(act)}</div><div class="acts"><button type="button" class="chip pri" data-c="status">Ask for status</button>${openBtn(t.session.id)}</div>`;
    }
    paintInto(body, html);

    // Start typing if content changed (T3.5)
    if (html !== lastHtml) {
      lastHtml = html;
      stopTyping?.();
      stopTyping = null;
      // Reveal message text: .say (activity), .q (question), or .md (markdown body)
      const target = body.querySelector('.q') || body.querySelector('.md') || body.querySelector('.say');
      if (target) {
        const selector = target.classList.contains('q') ? '.q' : target.classList.contains('md') ? '.md' : '.say';
        stopTyping = revealText(box, selector, {
          reduced,
          talking: o.talking
        });
      }
    }

    const list = choices();
    list.forEach((b, i) => {
      const n = String(i + 1);
      if (b.dataset.n !== n) b.dataset.n = n;
    });
    // the Tab stop, and focus, stay on the same choice across a rewrite; on the first that's on when it can't
    const same = (k: string | null) => (k ? list.find((b) => key(b) === k && !b.disabled) : undefined);
    const next = same(had) ?? same(stopKey) ?? first();
    rove(next);
    // focus in the body that the rewrite took (paintInto keeps a reply box's): back on the same choice, or the first on
    if (inBody && (!document.activeElement || document.activeElement === document.body)) next?.focus();
  }

  box.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const t = e.target as HTMLElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      return close('escape');
    }
    if (t.matches('textarea, input')) return; // typing: the arrows move the caret
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = choices().filter((b) => !b.disabled), i = list.indexOf(t as HTMLButtonElement);
      const next = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      e.preventDefault();
      rove(next);
      next?.focus();
    } else if (/^[1-9]$/.test(e.key) && talk && talk.kind !== 'more' && talk.ask?.kind === 'question-prompt') {
      const b = body.querySelector<HTMLButtonElement>(`.acts [data-h="opt"][data-i="${Number(e.key) - 1}"]`);
      if (b && !b.disabled) {
        e.preventDefault();
        b.click(); // the card listener answers it
      }
    }
  });
  box.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!b || b.disabled) return;
    if (b.classList.contains('bye')) return close('bye');
    if (b.dataset.pick) return o.onPick?.(b.dataset.pick); // the "+N more inside" list: start a talk with that agent
    if (b.dataset.c === 'status' && talk?.kind === 'agent') void askStatus(talk.session.id);
  });

  function close(why: Why): void {
    if (!talk) return;
    talk = null;
    stopTyping?.();
    stopTyping = null;
    lastHtml = '';
    o.onClose(why); // before hiding, so it can tell where focus was
    box.hidden = true;
  }

  return {
    open(t) {
      talk = t;
      box.hidden = false;
      render(t);
      first()?.focus();
    },
    update(t) {
      if (!talk) return;
      talk = t;
      render(t);
    },
    close,
    finishTyping() {
      stopTyping?.(); // puts the whole text back; lastHtml stays, so the same text doesn't type again
      stopTyping = null;
    },
    talkingTo: () => (!talk ? null : talk.kind === 'agent' ? talk.session.id : talk.kind === 'note' ? talk.ask.id : 'more')
  };
}
