// Notification titles (notification rules spec 2): rules titles, the grounding check, and reading the model's reply.
import { describe, expect, it } from 'vitest';
import { cut, grounded, parseTitle, rulesTitle, titlePrompt, type TitleInput } from '../../../src/main/notify/titles';
import { jsonObjects } from '../../../src/main/asks/classifier';

const FINISHED = 'Split the router into routes/, handlers/ and middleware/. All 214 tests pass and typecheck is clean.';
const stop: TitleInput = { name: 'api-refactor', event: 'turn-finished', text: FINISHED };
const parse = (reply: string, i: TitleInput = stop) => parseTitle(reply, i, jsonObjects);

describe('rulesTitle', () => {
  it('names what happened, from the ask or the event', () => {
    expect(rulesTitle({ event: 'blocked', name: 'infra-plan', kind: 'permission', question: 'Do you want to run terraform apply?' })).toBe('infra-plan needs permission: Do you want to run terraform apply?');
    expect(rulesTitle({ event: 'blocked', name: 'infra-plan', kind: 'trust', question: 'Is this a project you trust?' })).toBe('infra-plan asks you to trust this folder');
    expect(rulesTitle({ event: 'blocked', name: 'docs-site', kind: 'question-prompt', question: 'Which theme?' })).toBe('docs-site asks: Which theme?');
    expect(rulesTitle({ event: 'blocked', name: 'docs-site', kind: 'text', question: '' })).toBe('docs-site is waiting on you');
    expect(rulesTitle({ event: 'reminder', name: 'docs-site', kind: 'text', question: 'Which theme?' })).toBe('Still waiting: docs-site asks: Which theme?');
    expect(rulesTitle({ event: 'went-ahead', name: 'billing-api', kind: 'text', question: 'USD or EUR?' })).toBe('billing-api asked and carried on');
    expect(rulesTitle({ event: 'failed', name: 'etl', kind: 'failure', question: 'The turn stopped with an error.' })).toBe('etl stopped with an error');
    expect(rulesTitle({ event: 'turn-finished', name: 'api-refactor' })).toBe('api-refactor finished');
    expect(rulesTitle({ event: 'update', name: 'search-index' })).toBe('search-index sent the update you asked for');
    expect(rulesTitle({ event: 'info', name: 'x', question: 'Claude needs your attention' })).toBe('x: Claude needs your attention');
  });

  it('cuts a long question at a word, on one line', () => {
    const q = 'Should the permit export include the cancelled works as well as the ones that are\nstill open?';
    const t = rulesTitle({ event: 'blocked', name: 'stretch', kind: 'text', question: q });
    expect(t).toBe('stretch asks: Should the permit export include the cancelled works as…');
    expect(cut('a '.repeat(50), 20).length).toBeLessThanOrEqual(20);
  });
});

describe('grounded', () => {
  it('passes words from the message, by their first five letters, and the frame words', () => {
    expect(grounded('api-refactor finished: all 214 tests pass', FINISHED, 'api-refactor')).toBe(true);
    expect(grounded('api-refactor finished splitting the router', FINISHED, 'api-refactor')).toBe(true);
  });

  it('fails a word or a number the message does not have', () => {
    expect(grounded('api-refactor finished: deployed to production', FINISHED, 'api-refactor')).toBe(false);
    expect(grounded('api-refactor finished: all 212 tests pass', FINISHED, 'api-refactor')).toBe(false);
  });
});

describe('parseTitle', () => {
  it("reads the model's title, subtitle and type", () => {
    expect(parse('{"type": "finished", "title": "api-refactor finished: all 214 tests pass", "subtitle": "Split the router into routes, handlers and middleware"}')).toEqual({
      title: 'api-refactor finished: all 214 tests pass', subtitle: 'Split the router into routes, handlers and middleware'
    });
    expect(parse('<think>hm</think> ```json\n{"type": "info", "title": "api-refactor: typecheck is clean", "subtitle": ""}\n```')).toEqual({ title: 'api-refactor: typecheck is clean', event: 'info' });
    expect(parse('{"type": "failed", "title": "api-refactor: tests", "subtitle": ""}')).toEqual({ title: 'api-refactor: tests', event: 'failed' });
  });

  it('a title not grounded in the message is null; a subtitle that is not is dropped', () => {
    expect(parse('{"type": "finished", "title": "api-refactor shipped the release", "subtitle": ""}')).toBeNull();
    expect(parse('{"type": "finished", "title": "api-refactor finished: tests pass", "subtitle": "Deployed to staging"}')).toEqual({ title: 'api-refactor finished: tests pass' });
  });

  it("puts the name in front when the model left it out, and the type only counts for a finished turn", () => {
    const ask: TitleInput = { name: 'docs-site', event: 'blocked', text: 'Which theme should the new docs site use: Paper or Slate?' };
    expect(parse('{"type": "info", "title": "Asks which theme to use", "subtitle": "Paper or Slate"}', ask)).toEqual({ title: 'docs-site: Asks which theme to use', subtitle: 'Paper or Slate' });
  });

  it('junk, no title, or an empty one is null', () => {
    expect(parse('I think it finished.')).toBeNull();
    expect(parse('{"type": "finished"}')).toBeNull();
    expect(parse('{"type": "finished", "title": "  "}')).toBeNull();
  });

  it('the prompt names the agent and the event, and cuts the message', () => {
    const p = titlePrompt({ ...stop, text: 'x'.repeat(5000) });
    expect(p.startsWith('Agent: api-refactor\nEvent: it finished its turn\nMessage:\n')).toBe(true);
    expect(p.length).toBeLessThan(2100);
  });
});
