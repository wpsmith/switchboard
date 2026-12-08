// The composer's typeaheads (spec: composer typeahead): `@` lists agents, `/` skills and commands, as in Claude Code.
// The box keeps its textbox role (a combobox can't be multi-line); it owns the list through aria-controls and points at
// the chosen row with aria-activedescendant, as the palette's field does. ↑/↓ move, Enter or Tab picks, Esc closes.
import type { Mention } from '../../shared/mentions';
import { esc } from '../format';
import { keyOf } from '../keys';
import { accept, matching, triggerAt, type Trigger } from '../mentions';

const MAX_ROWS = 50;
const KIND: Record<Mention['kind'], string> = { agent: 'agent', skill: 'skill', command: 'command' };

/**
 * Wires the typeahead to the composer's box. `list` is its listbox, `live` a status line for screen readers.
 * Its keydown listener goes on first and marks the keys it uses as handled, so the composer's Enter doesn't send.
 */
export function attachTypeahead(input: HTMLTextAreaElement, list: HTMLElement, live: HTMLElement, sessionId: string): void {
  let all: Mention[] = [], items: Mention[] = [], sel = 0, trig: Trigger | null = null, dismissed: number | null = null;

  const load = (): void => {
    window.inbox.listMentions(sessionId).then((l) => {
      all = l;
      if (trig) update();
    }, console.error);
  };

  const close = (): void => {
    trig = null;
    items = [];
    list.hidden = true;
    list.innerHTML = '';
    input.removeAttribute('aria-activedescendant');
    live.textContent = '';
  };

  const select = (i: number): void => {
    const rows = list.querySelectorAll<HTMLElement>('[role=option]');
    if (!rows.length) return;
    sel = (i + rows.length) % rows.length;
    rows.forEach((r, n) => r.setAttribute('aria-selected', String(n === sel)));
    rows[sel]!.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', rows[sel]!.id);
  };

  const update = (): void => {
    const t = input.selectionStart === input.selectionEnd ? triggerAt(input.value, input.selectionStart) : null;
    if (!t || t.start !== dismissed) dismissed = null;
    if (!t || dismissed !== null) return close();
    const opening = !trig || trig.start !== t.start || trig.char !== t.char;
    if (opening) load(); // a fresh list for the next keystroke; main serves its cache meanwhile
    trig = t;
    items = matching(all, t).slice(0, MAX_ROWS);
    if (!items.length) {
      list.hidden = true;
      list.innerHTML = '';
      input.removeAttribute('aria-activedescendant');
      live.textContent = all.length ? 'No matches' : '';
      return;
    }
    list.setAttribute('aria-label', t.char === '@' ? 'Agents' : 'Skills and commands');
    list.innerHTML = items
      .map((m, i) => {
        const shown = m.kind === 'agent' ? `@${m.name}` : `/${m.name}`;
        const src = m.source === 'plugin' ? `plugin${m.plugin ? ` · ${m.plugin}` : ''}` : m.source;
        return `<div class="mrow" role="option" id="cment-${i}" data-i="${i}" aria-selected="false"><span class="mname">${esc(shown)}</span><span class="msrc">${esc(t.char === '/' ? `${KIND[m.kind]} · ${src}` : src)}</span>${m.description ? `<span class="mdesc">${esc(m.description)}</span>` : ''}</div>`;
      })
      .join('');
    list.hidden = false;
    select(0);
    live.textContent = `${items.length} ${items.length === 1 ? 'suggestion' : 'suggestions'}`;
  };

  const pick = (i: number): void => {
    const m = items[i];
    if (!trig || !m) return;
    const r = accept(input.value, input.selectionStart, trig, m);
    close();
    input.value = r.text;
    input.setSelectionRange(r.caret, r.caret);
    input.dispatchEvent(new Event('input', { bubbles: true })); // the draft and the box's height follow
    input.focus();
  };

  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-haspopup', 'listbox');
  input.setAttribute('aria-controls', list.id);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || !trig || !items.length) return;
    const k = keyOf(e);
    if (k === 'down' || k === 'up') select(sel + (k === 'down' ? 1 : -1));
    else if (k === 'enter' || k === 'tab') pick(sel);
    else if (k === 'escape') {
      dismissed = trig.start; // stays shut until the caret leaves this word
      close();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') update();
  });
  input.addEventListener('blur', () => close());
  list.addEventListener('mousedown', (e) => e.preventDefault()); // the box keeps focus
  list.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('[data-i]');
    if (row) pick(Number(row.dataset.i));
  });
  load(); // ready before the first `@` or `/`
}
