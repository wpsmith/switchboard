// Thread images: a user message's images as chips labelled "Image #N", in place of its "[Image #N]" placeholders
// (any without one go after the text). Each chip's thumbnail and the preview (views/image-preview.ts) come from
// window.inbox.image; nothing here holds an image's data.
import type { Session, ThreadImage, ThreadItem } from '../shared/types';
import { esc } from './format';

const PLACEHOLDER = /\[Image #(\d+)\]/g;
/** The line Switchboard sends for each image sent with a reply (main/transcript/images.ts SENT). */
const SENT = /^Read this image: (\/.*\/\d{8}-\d{6}-\d+\.png)[ \t]*$/;

const PIC = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="6" cy="6.5" r="1.2" fill="currentColor"/><path d="M2.6 12l3.6-3.4 2.4 2.2 2-1.8 2.8 2.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

/** The preview's title and its image's alt text. */
export const altOf = (n: number, from: string): string => `Image #${n} from ${from}`;

/** One image's chip: a button that opens the preview, or, when it can't show (`problem`), says why and does nothing. */
export function chip(item: Pick<ThreadItem, 'id'>, i: number, img: ThreadImage, s: Pick<Session, 'name' | 'machine'> | undefined): string {
  const from = s?.name ?? 'this session', alt = altOf(img.n, from);
  const data = `data-img="${esc(item.id)}" data-img-i="${i}" data-img-n="${img.n}" data-img-from="${esc(from)}"${s?.machine === 'local' ? ' data-img-local' : ''}`;
  if (img.problem)
    return `<button type="button" class="imgchip off" ${data} aria-disabled="true" aria-label="${esc(`${alt}: ${img.problem}`)}" data-tip="${esc(img.problem)}" data-tipid="img-${esc(item.id)}-${i}"><span class="ipic">${PIC}</span><span>Image #${img.n}</span></button>`;
  return `<button type="button" class="imgchip" ${data} aria-haspopup="dialog" aria-label="${esc(`${alt}. Open the preview`)}"><span class="ipic">${PIC}</span><img class="ithumb" alt="" data-thumb hidden><span>Image #${img.n}</span></button>`;
}

/** A user message's text as shown: without the "Read this image: <path>" lines of the images it has chips for. */
export function shownText(i: Pick<ThreadItem, 'text' | 'images'>): string {
  const paths = new Set((i.images ?? []).flatMap((x) => (x.path ? [x.path] : [])));
  if (!paths.size) return i.text;
  return i.text.split('\n').filter((l) => !paths.has(SENT.exec(l)?.[1] ?? '')).join('\n').replace(/\n+$/, '');
}

/**
 * Puts the chips into a user message's rendered (escaped) HTML: each "[Image #N]" with an image numbered N becomes its
 * chip, once; the images left over go after it, in a row (`inline`: in the same line, for one-line rows).
 */
export function withImages(html: string, i: Pick<ThreadItem, 'id' | 'images'>, s: Pick<Session, 'name' | 'machine'> | undefined, inline = false): string {
  const imgs = i.images ?? [];
  if (!imgs.length) return html;
  const used = new Set<number>();
  const out = html.replace(PLACEHOLDER, (m, d: string) => {
    const at = imgs.findIndex((x, k) => x.n === Number(d) && !used.has(k));
    if (at < 0) return m;
    used.add(at);
    return chip(i, at, imgs[at]!, s);
  });
  const rest = imgs.flatMap((x, k) => (used.has(k) ? [] : [chip(i, k, x, s)])).join('');
  if (!rest) return out;
  return inline ? `${out} <span class="imgchips">${rest}</span>` : `${out}<div class="imgchips">${rest}</div>`;
}

/** A one-line row's text with its chips: the text escaped, the placeholders chips. */
export const lineWithImages = (text: string, i: Pick<ThreadItem, 'id' | 'images'>, s: Pick<Session, 'name' | 'machine'> | undefined): string =>
  withImages(esc(text), i, s, true);
