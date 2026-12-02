// Thread images: each chip's thumbnail, and the preview a chip opens. The preview fits the image to the window;
// Esc closes it, ← and → step through the message's images, and it has Copy image and Save as… (Open in Finder for
// an image too large to preview, in a session on this Mac). Images come over IPC as data: URLs (window.inbox.image):
// never a file:// or remote URL, so the CSP's img-src stays 'self' data:.
import type { ImageResult } from '../../shared/types';
import type { ImageAction } from '../../shared/ipc';
import { esc } from '../format';
import { altOf } from '../images';

/** The images fetched, by `<item>:<index>`, the newest last; at most CACHE. */
const cache = new Map<string, Promise<ImageResult>>();
const CACHE = 60;

function fetchImage(item: string, i: number): Promise<ImageResult> {
  const key = `${item}:${i}`;
  let p = cache.get(key);
  if (p) cache.delete(key); // to the newest end
  else p = window.inbox.image(item, i).catch((e: unknown) => ({ ok: false as const, why: `Couldn't load this image: ${(e as Error).message}` }));
  cache.set(key, p);
  while (cache.size > CACHE) cache.delete(cache.keys().next().value!);
  return p;
}

/** Turns a chip off, saying why (a remote machine offline, a fetch that failed, a transcript that changed). */
function off(b: HTMLElement, why: string): void {
  b.classList.add('off');
  b.setAttribute('aria-disabled', 'true');
  b.removeAttribute('aria-haspopup');
  b.setAttribute('aria-label', `${altOf(Number(b.dataset.imgN), b.dataset.imgFrom ?? '')}: ${why}`);
  b.dataset.tip = why;
  b.dataset.tipid = `img-${b.dataset.img}-${b.dataset.imgI}`;
  b.querySelector('[data-thumb]')?.remove();
}

/** Fills in each new chip's thumbnail. A redraw makes new chips; the cache answers those at once. */
function hydrate(): void {
  for (const img of document.querySelectorAll<HTMLImageElement>('img[data-thumb]:not([data-asked])')) {
    const b = img.closest<HTMLElement>('.imgchip');
    if (!b?.dataset.img) continue;
    img.dataset.asked = '';
    void fetchImage(b.dataset.img, Number(b.dataset.imgI)).then((r) => {
      if (r.ok) {
        img.src = r.url;
        img.hidden = false;
        b.classList.add('shown');
      } else if (r.tooLarge) b.classList.add('big'); // still opens: the preview says so, with Open in Finder
      else off(b, r.why);
    });
  }
}
new MutationObserver(hydrate).observe(document.body, { childList: true, subtree: true });

// --- the preview ---

type Shown = { item: string; list: { i: number; n: number }[]; at: number; from: string; local: boolean; opener: HTMLElement | null };
let shown: Shown | null = null;
let dlg: HTMLDialogElement | null = null;

const ARROW_L = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ARROW_R = ARROW_L.replace('M10 3.5 5.5 8l4.5 4.5', 'M6 3.5 10.5 8 6 12.5');
const CLOSE = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

/** Opens the preview on a chip's image, with the other images of its message to step to. */
export function openPreview(b: HTMLElement): void {
  const item = b.dataset.img!;
  // The message's images: its chips in this view, in order, each once.
  const seen = new Map<number, number>();
  for (const c of document.querySelectorAll<HTMLElement>(`.imgchip[data-img="${CSS.escape(item)}"]:not(.off)`)) seen.set(Number(c.dataset.imgI), Number(c.dataset.imgN));
  const list = [...seen].sort((x, y) => x[0] - y[0]).map(([i, n]) => ({ i, n }));
  const at = Math.max(0, list.findIndex((x) => x.i === Number(b.dataset.imgI)));
  shown = { item, list, at, from: b.dataset.imgFrom ?? '', local: b.dataset.imgLocal !== undefined, opener: b };
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'imgview';
    dlg.addEventListener('close', closed);
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('keydown', onKey);
    document.body.append(dlg);
  }
  paint();
  if (!dlg.open) dlg.showModal();
  dlg.querySelector<HTMLElement>('[data-iv="close"]')?.focus();
}

function paint(): void {
  if (!shown || !dlg) return;
  const { list, at, from, local } = shown, cur = list[at]!, alt = altOf(cur.n, from), many = list.length > 1;
  dlg.setAttribute('aria-label', alt);
  const nav = many
    ? `<button type="button" class="ivb" data-iv="prev" aria-label="Previous image" title="Previous image (←)">${ARROW_L}</button><span class="ivpos" aria-live="polite">${at + 1} of ${list.length}</span><button type="button" class="ivb" data-iv="next" aria-label="Next image" title="Next image (→)">${ARROW_R}</button>`
    : '';
  dlg.innerHTML = `<div class="ivbar"><b class="ivttl">${esc(alt)}</b>${nav}<span class="sp"></span>
    <button type="button" class="chip" data-iv="copy">Copy image</button><button type="button" class="chip" data-iv="save">Save as…</button>${local ? '<button type="button" class="chip" data-iv="reveal" hidden>Open in Finder</button>' : ''}
    <button type="button" class="ivb" data-iv="close" aria-label="Close preview" title="Close (Esc)">${CLOSE}</button></div>
    <div class="ivstage" data-iv="stage"><span class="ivwhy">Loading…</span></div><div class="ivmsg" role="status"></div>`;
  const want = shown;
  void fetchImage(shown.item, cur.i).then((r) => {
    if (shown !== want || want.at !== at || !dlg) return; // stepped on, or closed
    const stage = dlg.querySelector<HTMLElement>('.ivstage')!;
    if (r.ok) {
      stage.innerHTML = `<img alt="${esc(alt)}">`;
      stage.querySelector('img')!.src = r.url;
      return;
    }
    stage.innerHTML = `<span class="ivwhy">${esc(r.why)}</span>`;
    dlg.querySelector<HTMLButtonElement>('[data-iv="copy"]')!.disabled = true;
    if (!r.tooLarge) dlg.querySelector<HTMLButtonElement>('[data-iv="save"]')!.disabled = true;
    const reveal = dlg.querySelector<HTMLButtonElement>('[data-iv="reveal"]');
    if (reveal && r.tooLarge) reveal.hidden = false;
  });
}

function step(d: number): void {
  if (!shown || shown.list.length < 2) return;
  shown.at = (shown.at + d + shown.list.length) % shown.list.length;
  const had = (document.activeElement as HTMLElement | null)?.dataset.iv;
  paint();
  dlg?.querySelector<HTMLElement>(`[data-iv="${had === 'prev' || had === 'next' ? had : 'close'}"]`)?.focus();
}

async function act(action: ImageAction, b: HTMLButtonElement): Promise<void> {
  if (!shown) return;
  const msg = dlg?.querySelector('.ivmsg');
  b.disabled = true;
  const why = await window.inbox.imageAction(shown.item, shown.list[shown.at]!.i, action).catch((e: unknown) => (e as Error).message);
  b.disabled = false;
  if (msg) msg.textContent = why ?? (action === 'copy' ? 'Copied' : '');
}

function onClick(e: MouseEvent): void {
  const t = e.target as HTMLElement;
  if (t === dlg || t.dataset.iv === 'stage') return dlg!.close(); // the backdrop, or around the image
  const b = t.closest<HTMLButtonElement>('[data-iv]');
  switch (b?.dataset.iv) {
    case 'close': return dlg!.close();
    case 'prev': return step(-1);
    case 'next': return step(1);
    case 'copy': case 'save': case 'reveal': return void act(b.dataset.iv as ImageAction, b);
  }
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    e.stopPropagation();
    step(e.key === 'ArrowLeft' ? -1 : 1);
  }
  // Esc is the dialog's own cancel; Tab stays inside it (showModal makes the rest inert).
}

function closed(): void {
  const s = shown;
  shown = null;
  dlg?.remove();
  dlg = null;
  if (!s) return;
  // Back to the chip it opened from, or the same chip redrawn since.
  const again = s.opener?.isConnected ? s.opener : document.querySelector<HTMLElement>(`.imgchip[data-img="${CSS.escape(s.item)}"][data-img-i="${s.list[s.at]?.i ?? 0}"]`);
  again?.focus();
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.imgchip');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation(); // a chip inside a clickable row opens only the preview
  if (!b.classList.contains('off')) openPreview(b);
}, true);
