import { describe, expect, test } from 'vitest';
import { markPlain, renderInline, renderMarkdown, stripMarkdown } from '../../../src/renderer/markdown';

/** Drops the newlines between block tags, so expectations read as one line. */
const md = (s: string): string => renderMarkdown(s).replace(/\n/g, '');

describe('renderMarkdown blocks', () => {
  test('headings one to four', () => {
    expect(md('# One\n## Two\n### Three\n#### Four')).toBe('<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4>');
  });

  test('paragraphs split on blank lines, single newlines are line breaks', () => {
    expect(md('first line\nsecond line\n\nnext para')).toBe('<p>first line<br>second line</p><p>next para</p>');
  });

  test('fenced code keeps its text literal and shows the language', () => {
    expect(renderMarkdown('```ts\nconst a = **b** <b>x</b>;\n  indented\n```')).toBe(
      '<div class="code"><div class="lang">ts</div><pre><code>const a = **b** &lt;b&gt;x&lt;/b&gt;;\n  indented</code></pre></div>'
    );
    expect(renderMarkdown('~~~\nplain\n~~~')).toBe('<div class="code"><pre><code>plain</code></pre></div>');
  });

  test('an unclosed fence runs to the end', () => {
    expect(renderMarkdown('```\na\nb')).toBe('<div class="code"><pre><code>a\nb</code></pre></div>');
  });

  test('bulleted and numbered lists', () => {
    expect(md('- one\n- two\n* three')).toBe('<ul><li>one</li><li>two</li><li>three</li></ul>');
    expect(md('1. one\n2. two')).toBe('<ol><li>one</li><li>two</li></ol>');
    expect(md('3. three\n4. four')).toBe('<ol start="3"><li>three</li><li>four</li></ol>');
  });

  test('nested lists with two-space indents', () => {
    expect(md('- a\n  - a1\n  - a2\n- b')).toBe('<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>');
  });

  test('nested lists with four-space indents, three deep, mixing kinds', () => {
    expect(md('1. a\n    - a1\n        - a1x\n2. b')).toBe(
      '<ol><li>a<ul><li>a1<ul><li>a1x</li></ul></li></ul></li><li>b</li></ol>'
    );
  });

  test('a blank line inside a list keeps the list going', () => {
    expect(md('- a\n\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  test('a list ends at a paragraph, and a paragraph can lead into a list', () => {
    expect(md('Steps:\n- a\n- b\n\nDone.')).toBe('<p>Steps:</p><ul><li>a</li><li>b</li></ul><p>Done.</p>');
  });

  test('task lists are disabled checkboxes', () => {
    expect(md('- [ ] todo\n- [x] done')).toBe(
      '<ul><li class="task"><input type="checkbox" disabled> todo</li><li class="task"><input type="checkbox" disabled checked> done</li></ul>'
    );
  });

  test('a table with header, alignment and inline formatting', () => {
    expect(md('| Name | Count | Note |\n|:-----|:-----:|-----:|\n| **a** | 1 | `x` |\n| b | 2 |')).toBe(
      '<div class="tbl"><table><thead><tr><th style="text-align:left">Name</th><th style="text-align:center">Count</th><th style="text-align:right">Note</th></tr></thead>' +
        '<tbody><tr><td style="text-align:left"><strong>a</strong></td><td style="text-align:center">1</td><td style="text-align:right"><code>x</code></td></tr>' +
        '<tr><td style="text-align:left">b</td><td style="text-align:center">2</td><td style="text-align:right"></td></tr></tbody></table></div>'
    );
  });

  test('a table without outer pipes, and an escaped pipe in a cell', () => {
    expect(md('a | b\n--- | ---\n1 \\| 2 | 3')).toBe(
      '<div class="tbl"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1 | 2</td><td>3</td></tr></tbody></table></div>'
    );
  });

  test('a pipe without an alignment row is just text', () => {
    expect(md('a | b\nc | d')).toBe('<p>a | b<br>c | d</p>');
  });

  test('blockquotes hold other blocks', () => {
    expect(md('> quoted **bold**\n> - item')).toBe('<blockquote><p>quoted <strong>bold</strong></p><ul><li>item</li></ul></blockquote>');
  });

  test('horizontal rules', () => {
    expect(md('a\n\n---\n\nb')).toBe('<p>a</p><hr><p>b</p>');
    expect(md('***')).toBe('<hr>');
  });
});

describe('renderMarkdown inline', () => {
  test('bold, italic and inline code', () => {
    expect(md('**bold** and *it* and _it2_ and `code`')).toBe(
      '<p><strong>bold</strong> and <em>it</em> and <em>it2</em> and <code>code</code></p>'
    );
  });

  test('snake_case and 2*3*4 stay as they are', () => {
    expect(md('my_var_name and 2 * 3 * 4')).toBe('<p>my_var_name and 2 * 3 * 4</p>');
  });

  test('inline code keeps ** and tags literal', () => {
    expect(md('`**x** <b>`')).toBe('<p><code>**x** &lt;b&gt;</code></p>');
  });

  test('backslash escapes', () => {
    expect(md('\\*not italic\\*')).toBe('<p>*not italic*</p>');
  });

  test('links and bare URLs open outside the app', () => {
    expect(md('[docs](https://example.com/a?b=1&c=2)')).toBe(
      '<p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs</a></p>'
    );
    expect(md('see https://example.com/x.')).toBe(
      '<p>see <a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>.</p>'
    );
    expect(md('[mail](mailto:a@example.com)')).toContain('href="mailto:a@example.com"');
    expect(md('[**b**](http://example.com)')).toContain('><strong>b</strong></a>');
  });
});

describe('renderMarkdown is safe on untrusted text', () => {
  test('raw HTML shows as text', () => {
    expect(md('<script>alert(1)</script>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(md('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(md('<iframe src="https://evil.example"></iframe>')).not.toContain('<iframe');
  });

  test('HTML entities show literally', () => {
    expect(md('&lt;script&gt; &amp; &#106;')).toBe('<p>&amp;lt;script&amp;gt; &amp;amp; &amp;#106;</p>');
  });

  test('only http, https and mailto links become links', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///etc/hosts', 'javascript&#58;alert(1)', '/relative']) {
      const html = renderMarkdown(`[x](${bad})`);
      expect(html, bad).not.toContain('<a');
      expect(html, bad).toContain('[x](');
    }
  });

  test('quotes cannot break out of the href', () => {
    const html = renderMarkdown('[x](https://example.com/"onmouseover="alert(1))');
    expect(html).not.toMatch(/href="[^"]*"onmouseover/);
    expect(html).not.toContain('" onmouseover');
  });

  test('markup in code blocks, tables, headings and lists is escaped', () => {
    const evil = '<img src=x onerror=alert(1)>';
    for (const s of [`\`\`\`${evil}\n${evil}\n\`\`\``, `| ${evil} |\n|---|\n| ${evil} |`, `# ${evil}`, `- ${evil}`, `> ${evil}`]) {
      expect(renderMarkdown(s), s).not.toContain('<img');
    }
  });
});

describe('inline-only and plain forms', () => {
  test('renderInline keeps bold, code and links, and drops block syntax', () => {
    expect(renderInline('## Heads up\n- use **this** `x` [y](https://e.com)')).toBe(
      'Heads up\nuse <strong>this</strong> <code>x</code> <a href="https://e.com" target="_blank" rel="noopener noreferrer">y</a>'
    );
    expect(renderInline('<script>x</script>')).toBe('&lt;script&gt;x&lt;/script&gt;');
  });

  test('stripMarkdown leaves plain words', () => {
    expect(stripMarkdown('**x** and _y_ and `z` and [link](https://e.com)')).toBe('x and y and z and link');
    expect(stripMarkdown('# Title\n- [ ] task\n> quote\n```ts\ncode\n```')).toBe('Title\ntask\nquote\ncode');
    expect(stripMarkdown('my_var_name')).toBe('my_var_name');
  });

  test('stripMarkdown drops a table\'s alignment row and gives each row as its cells\' text', () => {
    expect(stripMarkdown('Before\n| Table | Rows |\n|:--|--:|\n| **a** | `b` |\n| c \\| d |  |\nAfter')).toBe('Before\nTable · Rows\na · b\nc | d\nAfter');
    expect(stripMarkdown('Step | Owner\n--- | ---\nShip | me')).toBe('Step · Owner\nShip · me'); // no outer pipes
    expect(stripMarkdown('| 2 | rows |\n| 3 | more |')).toBe('2 · rows\n3 · more'); // a snippet that starts past the header
    expect(stripMarkdown('use a | b here')).toBe('use a | b here'); // a pipe in prose stays
  });

  test('markPlain marks the ranges in the stripped text, escaped', () => {
    const t = 'The **`GET /invoices`** route | <x>';
    const a = t.indexOf('invoices');
    expect(markPlain(t, [[a, a + 8]])).toBe('The GET /<mark>invoices</mark> route | &lt;x&gt;');
    const tbl = '| Name | Status |\n|---|---|\n| api | done |', d = tbl.indexOf('done');
    expect(markPlain(tbl, [[2, 6], [d, d + 4]])).toBe('<mark>Name</mark> · Status\napi · <mark>done</mark>');
    expect(markPlain('```ts\nx', [[3, 5]])).toBe('x'); // a range on a dropped line leaves no stray mark
    expect(markPlain('plain', [])).toBe('plain');
  });
});
