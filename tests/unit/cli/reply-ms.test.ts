import { describe, expect, it } from 'vitest';
import { replyMs } from '../../../src/cli/reply-ms';

describe('replyMs: how long the terminal command waits for the app (ask-for-status spec 5.10)', () => {
  it('is 40 s, past the registry’s 30 s, without --wait', () => {
    expect(replyMs(['waiting'])).toBe(40_000);
    expect(replyMs(['status', 'cutlass', '--timeout', '60'])).toBe(40_000);
  });

  it('with --wait, past the command’s own limit (--timeout + 10 s): --timeout + 20 s, 300 s by default, at most an hour', () => {
    expect(replyMs(['status', 'cutlass', '--wait'])).toBe(320_000);
    expect(replyMs(['status', 'cutlass', '--timeout', '60', '--wait'])).toBe(80_000);
    expect(replyMs(['status', 'cutlass', '--wait', '--timeout', 'soon'])).toBe(320_000);
    expect(replyMs(['status', 'cutlass', '--wait', '--timeout', '99999999'])).toBe(3_620_000);
  });
});
