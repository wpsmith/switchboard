import { describe, expect, test } from 'vitest';
import { askText, isLong } from '../../../src/renderer/home/body';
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
