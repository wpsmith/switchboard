// A small Markdown renderer for agent messages: the common GitHub constructs, nothing more.
// Message text is untrusted. Every piece of it goes through esc(); the only HTML that comes out is the fixed set
// of tags built here, and links only for http:, https: and mailto:.
import { esc } from './format';

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?: +(.*)|$)/;
const ALIGN = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const TASK = /^\[([ xX])\]\s+/;

const CODE_SPAN = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g;
const LINK = /\[([^\]\n]*)\]\(\s*<?([^\s<>)]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const BARE_URL = /\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,:;!?)\]}*_~]/gi;
const BACKSLASH = /\\([!-/:-@[-`{-~])/g;
const EMPHASIS: [RegExp, string][] = [
  [/\*\*(?=\S)([\s\S]*?\S)\*\*/g, 'strong'],
  [/(?<!\w)__(?=\S)([\s\S]*?\S)__(?!\w)/g, 'strong'],
  [/\*(?=[^\s*])([^*]*?[^\s*])\*/g, 'em'],
  [/(?<!\w)_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, 'em'],
  [/~~(?=\S)([\s\S]*?\S)~~/g, 'del']
];

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const safeUrl = (url: string): boolean => SAFE_PROTOCOLS.has(URL.parse(url)?.protocol ?? '');
const anchor = (href: string, inner: string): string => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
const indent = (line: string): number => line.length - line.trimStart().length;

/** Bold, italic, strike, code, links and bare URLs. Code and links are set aside first so nothing reformats them. */
function inline(text: string, links = true): string {
  const kept: string[] = [];
  const keep = (html: string): string => `\u0000${kept.push(html) - 1}\u0000`;
  let s = text.replace(/\u0000/g, '');
  s = s.replace(CODE_SPAN, (_, _ticks: string, code: string) => keep(`<code>${esc(code)}</code>`));
  s = s.replace(BACKSLASH, (_, ch: string) => keep(esc(ch)));
  if (links) {
    s = s.replace(LINK, (whole, label: string, url: string) => (safeUrl(url) ? keep(anchor(url, inline(label, false))) : whole));
    s = s.replace(BARE_URL, (url) => keep(anchor(url, esc(url))));
  }
  s = esc(s);
  for (const [re, tag] of EMPHASIS) s = s.replace(re, `<${tag}>$1</${tag}>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, n: string) => kept[Number(n)]!);
}

/** A table row's cells, without the outer pipes; `\|` is a pipe inside a cell. */
function cells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

const isTable = (lines: string[], i: number): boolean =>
  lines[i]!.includes('|') && i + 1 < lines.length && ALIGN.test(lines[i + 1]!) && lines[i + 1]!.includes('|') && cells(lines[i + 1]!).length === cells(lines[i]!).length;

function table(lines: string[], i: number): [string, number] {
  const head = cells(lines[i]!);
  const align = cells(lines[i + 1]!).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : ''));
  const cell = (tag: string, text: string, k: number): string =>
    `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(text)}</${tag}>`;
  const rows: string[] = [];
  for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes('|'); i++) {
    const c = cells(lines[i]!);
    rows.push(`<tr>${head.map((_, k) => cell('td', c[k] ?? '', k)).join('')}</tr>`);
  }
  const thead = `<thead><tr>${head.map((h, k) => cell('th', h, k)).join('')}</tr></thead>`;
  return [`<div class="tbl"><table>${thead}${rows.length ? `<tbody>${rows.join('')}</tbody>` : ''}</table></div>`, i];
}

/**
 * A list starting at line i. A line indented two or more past the list's marker belongs to the item above
 * (a nested list, or more of its text); the item's lines are rendered again as Markdown.
 */
function list(lines: string[], i: number): [string, number] {
  const first = ITEM.exec(lines[i]!)!;
  const base = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const sibling = (m: RegExpExecArray | null, line: string): boolean => !!m && indent(line) < base + 2 && !HR.test(line) && /\d/.test(m[2]!) === ordered;
  const items: string[][] = [];
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const m = ITEM.exec(line);
    if (!line.trim()) {
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (next === undefined || !(indent(next) >= base + 2 || sibling(ITEM.exec(next), next))) break;
      items.at(-1)!.push('');
    } else if (sibling(m, line)) items.push([m![3] ?? '']);
    else if (indent(line) >= base + 2) items.at(-1)!.push(line);
    else break;
  }
  const lis = items.map(([head, ...rest]) => {
    const task = TASK.exec(head!);
    const pad = Math.min(...rest.filter((l) => l.trim()).map(indent));
    const body = [task ? head!.slice(task[0].length) : head!, ...rest.map((l) => l.slice(Math.min(pad, indent(l))))].join('\n');
    const html = renderMarkdown(body).replace(/^<p>([\s\S]*?)<\/p>\n?/, '$1'); // a tight list: no paragraph around the text
    const box = task ? `<input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ` : '';
    return `<li${task ? ' class="task"' : ''}>${box}${html.replace(/\n/g, '')}</li>`;
  });
  const start = Number.parseInt(first[2]!, 10);
  const tag = ordered ? `ol${start !== 1 ? ` start="${start}"` : ''}` : 'ul';
  return [`<${tag}>${lis.join('')}</${ordered ? 'ol' : 'ul'}>`, i];
}

const startsBlock = (lines: string[], i: number): boolean => {
  const l = lines[i]!;
  return FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || ITEM.test(l) || isTable(lines, i);
};

/** Agent message text as HTML. */
export function renderMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if (!line.trim()) {
      i++;
    } else if ((m = FENCE.exec(line))) {
      const close = new RegExp(`^ {0,3}${m[1]![0]}{${m[1]!.length},}\\s*$`);
      const body: string[] = [];
      for (i++; i < lines.length && !close.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      out.push(`<div class="code">${m[2] ? `<div class="lang">${esc(m[2])}</div>` : ''}<pre><code>${esc(body.join('\n'))}</code></pre></div>`);
    } else if ((m = HEADING.exec(line))) {
      out.push(`<h${m[1]!.length}>${inline(m[2]!)}</h${m[1]!.length}>`);
      i++;
    } else if (HR.test(line)) {
      out.push('<hr>');
      i++;
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) body.push(lines[i]!.replace(QUOTE, ''));
      out.push(`<blockquote>${renderMarkdown(body.join('\n')).replace(/\n/g, '')}</blockquote>`);
    } else if (isTable(lines, i)) {
      const [html, next] = table(lines, i);
      out.push(html);
      i = next;
    } else if (ITEM.test(line)) {
      const [html, next] = list(lines, i);
      out.push(html);
      i = next;
    } else {
      const para = [line];
      for (i++; i < lines.length && lines[i]!.trim() && !startsBlock(lines, i); i++) para.push(lines[i]!);
      out.push(`<p>${inline(para.map((l) => l.trim()).join('\n')).replace(/\n/g, '<br>')}</p>`);
    }
  }
  return out.join('\n');
}

/**
 * The text with its block syntax (headings, quotes, list markers, fences, rules) taken off each line, and each table
 * row as its cells' text: a table's rows, and any line that starts with a pipe (a snippet may begin past the header).
 */
function withoutBlocks(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n'), out: string[] = [];
  let row = false; // in a table: its header and the rows under it
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    row = isTable(lines, i) || (row && !!l.trim() && l.includes('|'));
    if (FENCE.test(l) || ALIGN.test(l) || HR.test(l)) continue;
    out.push(row || /^\s*\|/.test(l) ? cells(l).filter(Boolean).join(' · ') : l.replace(/^\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)/, ''));
  }
  return out.join('\n');
}

/** Inline formatting only (bold, italic, code, links), for the small panels. */
export const renderInline = (text: string): string => inline(withoutBlocks(text));

/** Plain text with the Markdown symbols taken out, for one-line snippets. Not escaped. */
export function stripMarkdown(text: string): string {
  let s = withoutBlocks(text)
    .replace(CODE_SPAN, (_, _ticks: string, code: string) => code)
    .replace(LINK, '$1');
  for (const [re] of EMPHASIS) s = s.replace(re, '$1');
  return s.replace(BACKSLASH, '$1');
}

const [OPEN, CLOSE] = ['\uE000', '\uE001']; // private-use marks around the ranges, through stripMarkdown

/** A search snippet as HTML: stripMarkdown's text, with `ranges` (offsets into the raw text) as <mark>. */
export function markPlain(text: string, ranges: [number, number][]): string {
  let s = '', pos = 0, open = false;
  for (const [a, b] of ranges) (s += text.slice(pos, a) + OPEN + text.slice(a, b) + CLOSE), (pos = b);
  // A range on a line stripMarkdown drops loses a mark: each is kept only where it opens or closes one
  const html = esc(stripMarkdown(s + text.slice(pos))).replace(/[\uE000\uE001]/g, (c) => {
    if ((c === OPEN) === open) return '';
    open = !open;
    return open ? '<mark>' : '</mark>';
  });
  return open ? `${html}</mark>` : html;
}
