import { describe, expect, it } from 'vitest';
import { replyMs, waitMs } from '../../../src/cli/reply-ms';
import { waitMs as appWaitMs } from '../../../src/main/commands/builtins';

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

  it('reads wait and timeout given through --json-args too, the last one given winning, as the app reads them', () => {
    expect(replyMs(['status', 'cutlass', '--json-args', '{"wait":true}'])).toBe(320_000);
    expect(replyMs(['status', 'cutlass', '--json-args', '{"wait":true,"timeout":60}'])).toBe(80_000);
    expect(replyMs(['status', 'cutlass', '--wait', '--json-args', '{"timeout":"60"}'])).toBe(80_000);
    expect(replyMs(['status', 'cutlass', '--json-args', '{"timeout":60}'])).toBe(40_000);
    expect(replyMs(['status', 'cutlass', '--json-args', 'not json'])).toBe(40_000); // the app says it's a usage error
  });
});

describe('waitMs: agent.askStatus\'s --timeout, as the terminal command reads it', () => {
  it('is the seconds given, 300 by default or for anything but a positive number, at most an hour', () => {
    expect(waitMs({ timeout: '20' })).toBe(20_000);
    expect(waitMs({ timeout: 20 })).toBe(20_000);
    expect(waitMs({})).toBe(300_000);
    expect(waitMs({ timeout: 'soon' })).toBe(300_000);
    expect(waitMs({ timeout: '-5' })).toBe(300_000);
    expect(waitMs({ timeout: '99999999' })).toBe(3_600_000);
  });

  it("is the app's rule too (builtins.ts keeps a copy, so the CLI bundle stays standalone)", () => {
    for (const timeout of [undefined, '20', 20, '0', '-5', 'soon', '', '1.5', '3600', '3601', '99999999', null, true]) expect(waitMs({ timeout }), String(timeout)).toBe(appWaitMs({ timeout }));
  });
});
