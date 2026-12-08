// The composer typeahead's rules: when `@` or `/` opens it, how names are filtered and what a pick types.
import { describe, expect, test } from 'vitest';
import { accept, filterMentions, matching, mentionText, triggerAt } from '../../../src/renderer/mentions';
import type { Mention } from '../../../src/shared/mentions';

const m = (kind: Mention['kind'], name: string, source: Mention['source'] = 'user'): Mention => ({ kind, name, source, description: '' });
const all = [m('agent', 'code-reviewer'), m('agent', 'api-designer'), m('agent', 'toolkit:reviewer', 'plugin'), m('skill', 'review-pr'), m('skill', 'superpowers:brainstorming', 'plugin'), m('command', 'deploy', 'project')];
const names = (l: Mention[]) => l.map((x) => x.name);

describe('triggerAt', () => {
  test('`@` or `/` at the start or after whitespace, up to the caret', () => {
    expect(triggerAt('@co', 3)).toEqual({ char: '@', start: 0, query: 'co' });
    expect(triggerAt('ask @co', 7)).toEqual({ char: '@', start: 4, query: 'co' });
    expect(triggerAt('/', 1)).toEqual({ char: '/', start: 0, query: '' });
    expect(triggerAt('then\n/sk', 8)).toEqual({ char: '/', start: 5, query: 'sk' });
    expect(triggerAt('x /plug:na', 10)).toEqual({ char: '/', start: 2, query: 'plug:na' });
  });

  test('not inside a word, a path, after a space, or with the caret elsewhere', () => {
    expect(triggerAt('me@co', 5)).toBeNull();
    expect(triggerAt('src/sk', 6)).toBeNull();
    expect(triggerAt('@co ', 4)).toBeNull();
    expect(triggerAt('@co and more', 12)).toBeNull();
    expect(triggerAt('@co and more', 3)).toEqual({ char: '@', start: 0, query: 'co' });
    expect(triggerAt('/a/b', 4)).toBeNull();
  });
});

describe('filterMentions', () => {
  test('`@` lists agents, `/` skills and commands; nothing typed: all, A to Z', () => {
    expect(names(matching(all, { char: '@', start: 0, query: '' }))).toEqual(['api-designer', 'code-reviewer', 'toolkit:reviewer']);
    expect(names(matching(all, { char: '/', start: 0, query: '' }))).toEqual(['deploy', 'review-pr', 'superpowers:brainstorming']);
  });

  test('prefix matches first (shortest first, a plugin one by its own part too), then fuzzy ones, best first', () => {
    expect(names(filterMentions(all.filter((x) => x.kind === 'agent'), 're'))).toEqual(['toolkit:reviewer', 'code-reviewer']);
    expect(names(filterMentions(all, 'brain'))).toEqual(['superpowers:brainstorming']);
    expect(names(filterMentions(all, 'cdrv'))).toEqual(['code-reviewer']);
    expect(filterMentions(all, 'zzz')).toEqual([]);
  });

  test('`@agent-` typed by hand matches as if it were just `@`', () => {
    expect(names(matching(all, { char: '@', start: 0, query: 'agent-code' }))).toEqual(['code-reviewer']);
  });
});

describe('accept', () => {
  test('agents as Claude Code types them, @agent-<name>; skills and commands as /<name>; then one space', () => {
    expect(mentionText(m('agent', 'toolkit:reviewer', 'plugin'))).toBe('@agent-toolkit:reviewer ');
    expect(mentionText(m('skill', 'review-pr'))).toBe('/review-pr ');
    const t = triggerAt('ask @co now', 7)!;
    expect(accept('ask @co now', 7, t, all[0]!)).toEqual({ text: 'ask @agent-code-reviewer now', caret: 25 });
    expect(accept('/de', 3, triggerAt('/de', 3)!, all[5]!)).toEqual({ text: '/deploy ', caret: 8 });
  });
});
