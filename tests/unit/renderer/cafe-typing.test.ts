// @vitest-environment happy-dom
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { typedChars, revealText } from '../../../src/renderer/cafe/typing';

describe('typedChars', () => {
  test('40 characters a second, whole after 4 s or under reduced motion', () => {
    expect(typedChars(0, 500, { reduced: false })).toBe(0);
    expect(typedChars(1000, 500, { reduced: false })).toBe(40);
    expect(typedChars(3999, 500, { reduced: false })).toBe(159);
    expect(typedChars(4000, 500, { reduced: false })).toBe(500);
    expect(typedChars(0, 500, { reduced: true })).toBe(500);
    expect(typedChars(1000, 20, { reduced: false })).toBe(20);
  });
});

describe('revealText', () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement('div');
    vi.useFakeTimers({ now: 1000 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function collectTypingText(el: Element): string {
    // Collect text from spans that are not .sr, .caret, or .skip (the typing spans)
    // After finish(), spans are unwrapped, so also collect from .say/.q/.md directly
    const target = el.querySelector('.say') || el.querySelector('.q') || el.querySelector('.md');
    if (!target) return '';
    const spans = target.querySelectorAll('span:not(.sr):not(.caret):not(.skip)');
    if (spans.length > 0) {
      return Array.from(spans).map((s) => s.textContent).join('');
    }
    // No spans = finished, text nodes restored
    return target.textContent?.replace(/any key to skip$/, '').trim() || '';
  }

  test('reveals text nodes progressively', () => {
    container.innerHTML = '<div class="say">This is a longer message that takes time to reveal</div>';
    const talking = vi.fn();

    const stop = revealText(container, '.say', { reduced: false, talking });

    expect(talking).toHaveBeenCalledWith(true);

    // Initially, typing text should be empty
    expect(collectTypingText(container)).toBe('');

    // After 500ms (~20 chars revealed)
    vi.advanceTimersByTime(500);
    const partial = collectTypingText(container);
    expect(partial.length).toBeGreaterThan(15);
    expect(partial.length).toBeLessThan(25);

    // After 4s, should be complete
    vi.advanceTimersByTime(3500);
    expect(collectTypingText(container)).toBe('This is a longer message that takes time to reveal');
    expect(talking).toHaveBeenCalledWith(false);

    stop();
  });

  test('creates sr copy with aria-describedby on choices', () => {
    container.innerHTML = '<div class="body"><div class="say">Test message</div><div class="acts"><button data-h="opt">Yes</button><button data-h="opt">No</button></div><button class="bye">Bye</button></div>';

    const stop = revealText(container, '.say', { reduced: false, talking: () => {} });

    const sr = container.querySelector('.sr');
    expect(sr).toBeTruthy();
    expect(sr?.textContent).toBe('Test message');
    expect(sr?.classList.contains('sr')).toBe(true);
    expect(sr?.hasAttribute('id')).toBe(true);

    const srId = sr!.getAttribute('id')!;
    const choices = container.querySelectorAll('.body .acts button, button.bye');
    choices.forEach((btn) => {
      const describedBy = btn.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(describedBy).toContain(srId);
    });

    stop();
  });

  test('any key or click skips to full text', () => {
    container.innerHTML = '<div class="say">Long message here</div>';
    const talking = vi.fn();

    const stop = revealText(container, '.say', { reduced: false, talking });

    vi.advanceTimersByTime(100);

    const partialLength = collectTypingText(container).length;
    expect(partialLength).toBeLessThan(17);

    // Press any key
    const event = new KeyboardEvent('keydown', { key: 'Enter' });
    container.dispatchEvent(event);

    // Should show full text immediately
    expect(collectTypingText(container)).toBe('Long message here');
    expect(talking).toHaveBeenCalledWith(false);

    stop();
  });

  test('reduced motion shows immediately', () => {
    container.innerHTML = '<div class="say">Instant text</div>';
    const talking = vi.fn();

    const stop = revealText(container, '.say', { reduced: true, talking });

    expect(talking).toHaveBeenCalledWith(true);

    expect(collectTypingText(container)).toBe('Instant text');

    expect(talking).toHaveBeenCalledWith(false);

    stop();
  });

  test('stops cleanly when called', () => {
    container.innerHTML = '<div class="say">Stop test</div>';
    const talking = vi.fn();

    const stop = revealText(container, '.say', { reduced: false, talking });

    vi.advanceTimersByTime(100);
    expect(talking).toHaveBeenCalledWith(true);
    stop();
    expect(talking).toHaveBeenLastCalledWith(false);

    const callCount = talking.mock.calls.length;

    // Advance more time - no additional calls
    vi.advanceTimersByTime(10000);
    expect(talking.mock.calls.length).toBe(callCount);

    // A stop after natural finish adds no call
    container.innerHTML = '<div class="say">Natural finish</div>';
    const talking2 = vi.fn();
    const stop2 = revealText(container, '.say', { reduced: false, talking: talking2 });
    vi.advanceTimersByTime(10000);
    expect(talking2).toHaveBeenLastCalledWith(false);
    const callCount2 = talking2.mock.calls.length;
    stop2();
    expect(talking2.mock.calls.length).toBe(callCount2);
  });
});
