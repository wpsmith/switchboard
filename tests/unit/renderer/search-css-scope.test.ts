// Every search style is scoped to a search root (.srch), so no search rule can reach the sidebar, ⌘P or any other
// existing UI. Search blocks in styles.css run from a `/* Search … */` comment to `/* end search */`. Reads the real
// styles.css; no mocks.
import { expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/renderer/styles.css'), 'utf8');
const ROOT = /\.srch(?![\w-])/;

/** The text of each search block, comments stripped. */
function blocks(): string[] {
  return [...CSS.matchAll(/\/\* Search\b[\s\S]*?\*\/([\s\S]*?)\/\* end search \*\//g)].map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, ''));
}

/** Every selector in a block, descending into @media and skipping @keyframes. */
function selectors(css: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const prelude = css.slice(i, open).replace(/}/g, '').trim();
    if (prelude.startsWith('@media') || prelude.startsWith('@supports')) { i = open + 1; continue; }
    let end = open, depth = 0;
    do { if (css[end] === '{') depth++; else if (css[end] === '}') depth--; end++; } while (depth > 0 && end < css.length);
    if (!prelude.startsWith('@')) out.push(...prelude.split(',').map((s) => s.trim()));
    i = end;
  }
  return out;
}

test('styles.css has its search blocks, closed with /* end search */', () => {
  const n = blocks();
  expect(n.length).toBeGreaterThanOrEqual(2);
  expect((CSS.match(/\/\* end search \*\//g) ?? []).length).toBe(n.length);
});

test('every selector in a search block contains the search root .srch', () => {
  const all = blocks().flatMap(selectors);
  expect(all.length).toBeGreaterThan(50);
  expect(all.filter((s) => !ROOT.test(s))).toEqual([]);
});

test('every variable a search block uses is defined in :root', () => {
  const defined = new Set([...CSS.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = blocks().flatMap((b) => [...b.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  expect(used.filter((v) => !defined.has(v))).toEqual([]);
});
