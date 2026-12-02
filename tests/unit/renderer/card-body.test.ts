import { describe, expect, test } from 'vitest';
import { askMessage, askText, isLong } from '../../../src/renderer/home/body';
import { renderMarkdown } from '../../../src/renderer/markdown';

// The context of the ask in the screenshot: a lead-in, a bullet list, then more text
const CONTEXT = 'Mermaid needs its CLI to render the diagrams.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Dependencies:** Puppeteer\n- **Browser:** a headless Chromium\n\nIt is a one-off install.';

describe('askText: an ask\'s message on a Home, Overview or Focus card', () => {
  test('a list is a list and the paragraphs stay paragraphs', () => {
    const html = askText(CONTEXT, false).replace(/\n/g, '');
    expect(html).toContain('<p>Mermaid needs its CLI to render the diagrams.</p><ul><li><strong>Package:</strong> <code>@mermaid-js/mermaid-cli</code></li><li><strong>Dependencies:</strong> Puppeteer</li><li><strong>Browser:</strong> a headless Chromium</li></ul><p>It is a one-off install.</p>');
    expect(html).not.toContain(' - ');
  });

  test('is the thread\'s Markdown, inside the card\'s context block', () => {
    expect(askText(CONTEXT, false)).toBe(`<div class="ctx md">${renderMarkdown(CONTEXT)}</div>`);
  });

  test('HTML in the agent\'s text is escaped as the thread escapes it, and unsafe links are not links', () => {
    const evil = 'Run this?\n\n<img src=x onerror=alert(1)>\n\n- <script>alert(1)</script>\n- [x](javascript:alert(1))';
    const html = askText(evil, false);
    expect(html).toBe(`<div class="ctx md">${renderMarkdown(evil)}</div>`);
    expect(html).not.toMatch(/<img|<script|href="javascript/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('a long message folds (the fade) until it is opened', () => {
    const long = Array.from({ length: 12 }, (_, i) => `- step ${i + 1}`).join('\n');
    expect(isLong(long)).toBe(true);
    expect(askText(long, false)).toMatch(/^<div class="ctx md long">/);
    expect(askText(long, true)).toMatch(/^<div class="ctx md">/);
    expect(askText('short', false)).toMatch(/^<div class="ctx md">/);
  });
});

// A long agent message in invented words, the shape of the one whose pinned card ran together: paragraphs, a table,
// bold-label paragraphs, then the question on its own line.
const LONG_QUESTION = 'Should I wire that up, and also start the striped widget build now?';
const LONG_CONTEXT = [
  'The gizmo builds on both other platforms with no code changes.',
  '',
  '| Part | Plinth | Wobble |',
  '| --- | --- | --- |',
  '| **Open the lid** | works | `lid --open` |',
  '| Tray badge | works | needs a shim |',
  '',
  '**What differs:** sprockets, the top shelf or side drawer, start at boot.',
  '',
  '**What it costs:** one more build step per release.'
].join('\n');

describe('askMessage: an ask on a pinned, Home, Overview or Focus card', () => {
  const html = askMessage({ question: LONG_QUESTION, context: LONG_CONTEXT }).replace(/\n/g, '');

  test('the question is the headline, and the context keeps its paragraphs and table', () => {
    expect(html).toMatch(/^<div class="q">Should I wire that up, and also start the striped widget build now\?<\/div><div class="ctx md">/);
    expect(html).toContain('<p>The gizmo builds on both other platforms with no code changes.</p>');
    expect(html).toContain('<table><thead><tr><th>Part</th><th>Plinth</th><th>Wobble</th></tr></thead>');
    expect(html).toContain('<td><strong>Open the lid</strong></td><td>works</td><td><code>lid --open</code></td>');
    expect(html).toContain('<p><strong>What differs:</strong> sprockets, the top shelf or side drawer, start at boot.</p>');
    expect(html).toContain('<p><strong>What it costs:</strong> one more build step per release.</p>');
    expect(html).not.toContain('| Part |');
  });

  test('a question of several lines is the whole message, as Markdown, with no headline', () => {
    const whole = `${LONG_CONTEXT}\n\n${LONG_QUESTION}`;
    expect(askMessage({ question: whole, context: '' })).toBe(askText(whole, true));
  });

  test('each part goes through the fold the card asks for', () => {
    expect(askMessage({ question: LONG_QUESTION, context: LONG_CONTEXT }, (t) => `[${t.length}]`)).toBe(`<div class="q">${LONG_QUESTION}</div>[${LONG_CONTEXT.length}]`);
  });
});
