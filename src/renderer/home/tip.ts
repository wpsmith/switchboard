// The app's own tooltip: one box under whatever `[data-tip]` the pointer or the keyboard is on, anywhere in the
// window; a `data-tip2` is its second line (Ask for status, spec 5.1). A `[data-tip-trunc]` element only gets one while
// its text is cut off. A redraw replaces the elements, so the
// box follows the one with the same `data-tipid` (syncTip, after each paint).

let box: HTMLDivElement | null = null;
let shownId: string | null = null;
let shownEl: HTMLElement | null = null;

function el(): HTMLDivElement {
  if (!box) {
    box = document.createElement('div');
    box.className = 'tipbox';
    box.setAttribute('role', 'tooltip');
    box.hidden = true;
    document.body.append(box);
  }
  return box;
}

const cut = (t: HTMLElement): boolean => t.scrollWidth > t.clientWidth + 1;

function show(t: HTMLElement): void {
  if (t.hasAttribute('data-tip-trunc') && !cut(t)) return hide();
  const b = el();
  const t2 = t.dataset.tip2;
  if (t2 === undefined) b.textContent = t.dataset.tip ?? '';
  else {
    const line = (cls: string, text: string): HTMLElement => Object.assign(document.createElement('span'), { className: cls, textContent: text });
    b.replaceChildren(line('t1', t.dataset.tip ?? ''), line('t2', t2));
  }
  b.hidden = false;
  shownId = t.dataset.tipid ?? null;
  shownEl = t;
  const r = t.getBoundingClientRect(), w = b.offsetWidth;
  b.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  b.style.top = `${r.bottom + 6}px`;
}

function hide(): void {
  if (box) box.hidden = true;
  shownId = shownEl = null;
}

/** The shown tooltip's element id, read before a redraw (removing a focused element can hide it). */
export const tipId = (): string | null => shownId;

/** After a redraw: the tooltip follows its element's replacement, with that element's text. */
export function syncTip(root: ParentNode, id: string | null): void {
  if (!id) return;
  const t = root.querySelector<HTMLElement>(`[data-tipid="${CSS.escape(id)}"]`);
  if (t) show(t);
  else hide();
}

const drawn = new WeakMap<HTMLElement, { html: string; first: ChildNode | null }>();

/**
 * redraw, unless `html` is what it last wrote into `root` and nothing has replaced it since. The sidebar redraws for
 * every Snapshot and feed fetch; rewriting the same HTML parsed, styled and laid out the whole list each time.
 */
export function redrawChanged(root: HTMLElement, html: string): void {
  const d = drawn.get(root);
  if (d && d.html === html && d.first === root.firstChild && d.first) return;
  redraw(root, html);
  drawn.set(root, { html, first: root.firstChild });
}

/** Something changed the DOM under `root` in place (a row being dragged): the next redrawChanged writes it again. */
export function stale(root: Element | null | undefined): void {
  if (root) drawn.delete(root as HTMLElement);
}

/**
 * Writes `html` into `root`. Focus on a button with a tooltip id (or inside an element with one) comes back on its
 * replacement, and the shown tooltip follows its element (Home's paint and the sidebar, which redraw on every Snapshot).
 */
export function redraw(root: HTMLElement, html: string): void {
  const ae = document.activeElement as HTMLElement | null, inside = !!ae && ae !== root && root.contains(ae);
  const focusId = inside ? (ae.closest<HTMLElement>('[data-tipid]') ?? ae.querySelector<HTMLElement>('[data-tipid]'))?.dataset.tipid : undefined;
  const tip = tipId();
  root.innerHTML = html;
  const t = focusId ? root.querySelector(`[data-tipid="${CSS.escape(focusId)}"]`)?.closest<HTMLElement>('button, [tabindex]') : null;
  if (t) {
    // A sidebar row's icon is hidden until its row has focus within, and a hidden element can't take focus: shown
    // just for the call, after which :focus-within keeps it shown.
    t.style.visibility = 'visible';
    t.focus();
    t.style.visibility = '';
  }
  syncTip(root, tip);
}

const target = (e: Event): HTMLElement | null => {
  const t = e.target as Element;
  if (!t.closest) return null;
  // A tile's filter icon is inside the tile button: focusing the tile shows the icon's tooltip (home only).
  return t.closest<HTMLElement>('[data-tip]') ?? (e.type === 'focusin' && t.closest('.hpane') ? t.querySelector<HTMLElement>('[data-tip]') : null);
};

/** Keyboard focus on an element with a tooltip (a mouse click focuses buttons too, and shouldn't pin one). */
const keyFocus = (): boolean => !!(document.activeElement as Element | null)?.matches?.(':focus-visible') && !!target({ target: document.activeElement, type: 'focusin' } as unknown as Event);

document.addEventListener('mouseover', (e) => {
  const t = target(e);
  if (t) show(t);
  else if (shownId && !keyFocus()) hide();
});
document.addEventListener('focusin', (e) => {
  const t = target(e);
  if (t && (e.target as Element).matches(':focus-visible')) show(t);
  else if (!t) hide();
});
document.addEventListener('focusout', hide);
document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
// Only a scroll that moves the element hides its tooltip (the sidebar scrolling a row into view doesn't).
document.addEventListener('scroll', (e) => shownEl && (e.target as Node).contains?.(shownEl) && hide(), true);

const slots = new WeakMap<Element, string>();

/**
 * Redraws a slot (the header, the status card, a pinned ask) only when its HTML changed, so focus, scroll and a text
 * selection inside it survive Snapshots. A redraw replaces its elements: each scrolled box keeps its place (matched by
 * its class and order), keyboard focus goes to the replacement with the same first data-* attribute, and a tooltip
 * showing follows its element.
 */
export function draw(el: HTMLElement, html: string): void {
  if (slots.get(el) === html) return;
  const a = document.activeElement, key = a && el.contains(a) ? [...a.attributes].find((x) => x.name.startsWith('data-')) : undefined;
  const tid = tipId();
  const tops = [...el.querySelectorAll<HTMLElement>('*')].filter((x) => x.scrollTop && x.className)
    .map((x) => [x.className, [...el.getElementsByClassName(x.className)].indexOf(x), x.scrollTop] as const);
  slots.set(el, html);
  el.innerHTML = html;
  for (const [c, i, top] of tops) {
    const n = el.getElementsByClassName(c)[i];
    if (n) n.scrollTop = top;
  }
  if (key) el.querySelector<HTMLElement>(`[${key.name}="${CSS.escape(key.value)}"]`)?.focus();
  syncTip(el, tid);
}
