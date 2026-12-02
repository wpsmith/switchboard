// Thread images in the renderer: the "[Image #N]" placeholders become chips (through the thread's Markdown too),
// images without one get chips after the text, and an image that can't show gets a chip that says why.
import { describe, expect, test } from 'vitest';
import { renderMarkdown } from '../../../src/renderer/markdown';
import { altOf, lineWithImages, shownText, withImages } from '../../../src/renderer/images';
import type { ThreadImage } from '../../../src/shared/types';

const S = { name: 'claymore-b8', machine: 'local' as const };
const item = (text: string, images: ThreadImage[]) => ({ id: 'u1', text, images });
const chips = (html: string) => [...html.matchAll(/<button type="button" class="imgchip[^"]*"([^>]*)>/g)].map((m) => m[1]);

describe('withImages', () => {
  test('each placeholder in the rendered Markdown becomes its chip, labelled Image #N, with the alt text', () => {
    const i = item('[Image #13] [Image #14] The verbiage here is not formatted properly.', [{ n: 13, sha: 'a' }, { n: 14, sha: 'b' }]);
    const html = withImages(renderMarkdown(i.text), i, S);
    expect(html).not.toContain('[Image #');
    expect(chips(html)).toHaveLength(2);
    expect(html).toContain('data-img="u1" data-img-i="0" data-img-n="13" data-img-from="claymore-b8" data-img-local');
    expect(html).toContain(`aria-label="${altOf(14, 'claymore-b8')}. Open the preview"`);
    expect(html).toContain('<span>Image #13</span>');
    expect(html).toContain('The verbiage here is not formatted properly.');
    expect(html).not.toContain('imgchips'); // nothing left over
  });

  test('images with no placeholder go after the text, in a row; a placeholder with no image stays text', () => {
    const i = item('look at [Image #9]', [{ n: 1 }, { n: 2 }]);
    const html = withImages(renderMarkdown(i.text), i, S);
    expect(html).toContain('[Image #9]');
    expect(html).toMatch(/<div class="imgchips">.*data-img-n="1".*data-img-n="2"/s);
  });

  test("an image that can't show is a disabled chip that says why", () => {
    const i = item('[Image #1]', [{ n: 1, problem: 'Not a PNG, JPEG, GIF or WebP image' }]);
    const html = withImages(renderMarkdown(i.text), i, S);
    expect(html).toContain('class="imgchip off"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('data-tip="Not a PNG, JPEG, GIF or WebP image"');
    expect(html).not.toContain('data-thumb');
  });

  test('a remote session has no Open in Finder flag, and names are escaped', () => {
    const html = withImages('[Image #1]', item('', [{ n: 1 }]), { name: '<b>"x"</b>', machine: 'api-7a' });
    expect(html).not.toContain('data-img-local');
    expect(html).toContain('data-img-from="&lt;b&gt;&quot;x&quot;&lt;/b&gt;"');
  });

  test('a message with no images is untouched', () => {
    expect(withImages('<p>[Image #1]</p>', { id: 'u1' }, S)).toBe('<p>[Image #1]</p>');
  });
});

describe('lineWithImages (a one-line feed row)', () => {
  test('escapes the text and puts the chips in line', () => {
    const html = lineWithImages('You sent. [Image #2] <hi>', { id: 'u1', images: [{ n: 2 }, { n: 3 }] }, S);
    expect(html).toContain('&lt;hi&gt;');
    expect(html).toMatch(/You sent\. <button[^>]*data-img-n="2"/);
    expect(html).toMatch(/ <span class="imgchips"><button[^>]*data-img-n="3"/);
  });
});

describe('shownText', () => {
  test('drops the "Read this image" lines of the images it has chips for', () => {
    const p = '/data/attachments/20261201-101500-1.png';
    expect(shownText({ text: `what is this?\nRead this image: ${p}`, images: [{ n: 1, path: p }] })).toBe('what is this?');
    expect(shownText({ text: `Read this image: ${p}`, images: [] })).toBe(`Read this image: ${p}`);
  });
});
