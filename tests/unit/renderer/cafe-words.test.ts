// The Café's text equivalent (spec 6.3 A6, plan Task T1.7). No Testcontainers: pure.
import { expect, test } from 'vitest';
import { cafeSentence, chipLabel, ordinalWord, stateWords, accessibleName, markFor, markHtml, thanksLine, tallyText, levelText } from '../../../src/renderer/cafe/words';

test('the sentence names the line in order, then the non-zero counts, then signed-out machines', () => {
  expect(cafeSentence({ line: ['ml-pipeline', 'question-bot', 'docs-91'], working: 4, relaxing: 2, outside: 1, signedOut: ['devbox'] }))
    .toBe('3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing, 1 outside. devbox is signed out.');
  expect(cafeSentence({ line: [], working: 0, relaxing: 1, outside: 0, signedOut: [] })).toBe('Nobody in line. 1 relaxing.');
  expect(cafeSentence({ line: ['api-7a'], working: 0, relaxing: 0, outside: 0, signedOut: [] })).toBe('1 waiting in line: api-7a.');
});

test('only the non-zero counts, in order, and one clause per signed-out machine', () => {
  expect(cafeSentence({ line: [], working: 2, relaxing: 0, outside: 3, signedOut: ['devbox', 'This Mac'] }))
    .toBe('Nobody in line. 2 working, 3 outside. devbox is signed out. This Mac is signed out.');
  expect(cafeSentence({ line: [], working: 0, relaxing: 0, outside: 0, signedOut: [] })).toBe('Nobody in line.');
});

// New tests for T2.4
test('ordinalWord: first through eighth, then numeric', () => {
  expect(ordinalWord(0)).toBe('first');
  expect(ordinalWord(1)).toBe('second');
  expect(ordinalWord(2)).toBe('third');
  expect(ordinalWord(7)).toBe('eighth');
  expect(ordinalWord(8)).toBe('9th');
  expect(ordinalWord(20)).toBe('21st');
});

test('state words (A3)', () => {
  const chr = (fields: any) => fields;
  expect(stateWords(chr({ state: 'queued', queueIndex: 0, blocked: true }), 'Permission prompt')).toBe('first in line, blocked on you, permission prompt');
  expect(stateWords(chr({ state: 'queued', queueIndex: 1 }), 'Question')).toBe('second in line, question');
  expect(stateWords(chr({ state: 'atTable' }))).toBe('at your table');
  expect(stateWords(chr({ state: 'working', offline: true }))).toBe('working, offline');
  expect(stateWords(chr({ state: 'resting' }))).toBe('relaxing');
  expect(stateWords(chr({ state: 'outside' }))).toBe('outside (archived)');
  expect(stateWords(chr({ state: 'working', waitingOn: { id: 'd', name: 'docs-91', onScreen: true, more: 0 } }))).toBe('working, waiting on docs-91');
  expect(stateWords(chr({ state: 'working', waitingOn: { id: 'd', name: 'docs-91', onScreen: false, more: 0 } }))).toBe('working, waiting on docs-91 (not in the café)');
  expect(stateWords(chr({ state: 'resting', waitingOn: 'each-other' }))).toBe('relaxing, waiting on each other');
});

test('T3.11: waiting on with "and n more"', () => {
  const chr = (fields: any) => fields;
  expect(stateWords(chr({ state: 'resting', waitingOn: { id: 'c2', name: 'eval-12', onScreen: true, more: 1 } }))).toBe('relaxing, waiting on eval-12 and 1 more');
  expect(stateWords(chr({ state: 'resting', waitingOn: { id: 'c2', name: 'eval-12', onScreen: true, more: 2 } }))).toBe('relaxing, waiting on eval-12 and 2 more');
  expect(stateWords(chr({ state: 'resting', waitingOn: { id: 'c2', name: 'eval-12', onScreen: false, more: 1 } }))).toBe('relaxing, waiting on eval-12 (not in the café) and 1 more');
});

test('the accessible name', () => {
  expect(accessibleName('docs-91', 'at your table', 'This Mac', 'Rosa')).toBe('docs-91, at your table, on This Mac. Rosa');
});

test('names with markup are returned as they are, for textContent (Review Focus 3)', () => {
  expect(accessibleName('<img src=x onerror=alert(1)>', 'working', 'This Mac', 'Rosa')).toBe('<img src=x onerror=alert(1)>, working, on This Mac. Rosa');
});

test('marks: ! for an ask, … working, z resting, thought while pending, link while waiting, away outside (D4), offline, thanks', () => {
  const chr = (fields: any) => fields;
  expect(markFor(chr({ state: 'queued', ask: {} }))).toBe('!');
  expect(markFor(chr({ state: 'atTable', ask: {} }))).toBe('!');
  expect(markFor(chr({ state: 'working', thinking: false, waitingOn: undefined }))).toBe('…');
  expect(markFor(chr({ state: 'resting', thinking: false, waitingOn: undefined }))).toBe('z');
  expect(markFor(chr({ state: 'working', thinking: true }))).toBe('thought');
  expect(markFor(chr({ state: 'working', waitingOn: { id: 'd', name: 'docs-91', onScreen: true, more: 0 } }))).toBe('link');
  expect(markFor(chr({ state: 'outside' }))).toBe('away');
  expect(markFor(chr({ state: 'away' }))).toBe(null);
  expect(markFor(chr({ state: 'working', offline: true }))).toBe('offline');
  expect(markFor(chr({ state: 'working', thanking: true }))).toBe('thanks');
});

test('DA3: an ask\'s mark is the rank, a bang and the short kind; went-ahead adds ahead; no wait time (D4)', () => {
  const chr = (fields: any) => fields;
  const ask = (fields: any) => ({ blocked: false, ...fields });
  const h = markHtml(chr({ state: 'queued', queueIndex: 1, ask: ask({ blocked: false }) }), 'Question');
  expect(h).toMatch(/class="mk ask ahead"/);
  expect(h).toContain('<i class="rk">2</i>');
  expect(h).toContain('<span class="bang">!</span>');
  expect(h).toContain('Question');
  expect(h).not.toMatch(/\d+m<|now/);
});

test('markHtml escapes names in kind words', () => {
  const chr = (fields: any) => fields;
  const h = markHtml(chr({ state: 'queued', queueIndex: 0, ask: { blocked: true } }), '<script>alert(1)</script>');
  expect(h).not.toContain('<script>');
  expect(h).toContain('&lt;script&gt;');
});

test('rank only for queued: atTable with ask has no rank, queued shows rank', () => {
  const chr = (fields: any) => fields;
  const ask = (fields: any) => ({ blocked: true, ...fields });

  // Guest at table with an ask: no rank
  const guestHtml = markHtml(chr({ state: 'atTable', queueIndex: undefined, ask: ask({}) }), 'Permission');
  expect(guestHtml).not.toContain('class="rk"');
  expect(guestHtml).toContain('<span class="bang">!</span>');
  expect(guestHtml).toContain('Permission');

  // Queued character: has rank
  const queuedHtml = markHtml(chr({ state: 'queued', queueIndex: 1, ask: ask({}) }), 'Question');
  expect(queuedHtml).toContain('<i class="rk">2</i>');
  expect(queuedHtml).toContain('<span class="bang">!</span>');
});

test('T4.9: queued ask mark wraps kind in .w span, adds lead class for first in line', () => {
  const chr = (fields: any) => fields;
  const ask = (fields: any) => ({ blocked: true, ...fields });

  // Non-lead queued agent (queueIndex > 0): kind wrapped in .w, no lead class
  const nonLeadHtml = markHtml(chr({ state: 'queued', queueIndex: 2, ask: ask({}) }), 'Question prompt');
  expect(nonLeadHtml).toContain('<span class="w">Question prompt</span>');
  expect(nonLeadHtml).toMatch(/class="mk ask(?!.*\blead\b)/); // has "mk ask" but NOT "lead"
  expect(nonLeadHtml).toContain('<i class="rk">3</i>'); // rank still shows
  expect(nonLeadHtml).toContain('<span class="bang">!</span>'); // bang still shows

  // First in line (queueIndex === 0): kind wrapped in .w, HAS lead class
  const leadHtml = markHtml(chr({ state: 'queued', queueIndex: 0, ask: ask({}) }), 'Review waiting for your notes');
  expect(leadHtml).toContain('<span class="w">Review waiting for your notes</span>');
  expect(leadHtml).toMatch(/class="[^"]*\blead\b/); // has "lead" class
  expect(leadHtml).toContain('<i class="rk">1</i>'); // rank shows
  expect(leadHtml).toContain('<span class="bang">!</span>'); // bang shows

  // Guest at table (not queued): kind wrapped in .w, no lead class
  const guestHtml = markHtml(chr({ state: 'atTable', queueIndex: undefined, ask: ask({}) }), 'Permission');
  expect(guestHtml).toContain('<span class="w">Permission</span>');
  expect(guestHtml).not.toMatch(/\blead\b/); // no lead class for atTable
});

test('the chip reads "+n more inside" only when n > 0, "m outside" for away ones alone, and both joined (T2.8 ruling)', () => {
  expect(chipLabel('+{n} more inside', 6, 0)).toBe('+6 more inside');
  expect(chipLabel('+{n} more inside', 0, 2)).toBe('2 outside');
  expect(chipLabel('+{n} more inside', 3, 1)).toBe('+3 more inside · 1 outside');
  expect(chipLabel('+{n} more inside', 0, 0)).toBe('');
});

test('thanksLine picks by member.id seed (C2, R1-M4: pinned)', () => {
  const lines = ['Cheers!', 'You\'re a star.'];
  expect(thanksLine('patron-1', lines)).toBe('You\'re a star.'); // R1-M4: pinned to exact line
  expect(thanksLine('patron-1', lines)).toBe(thanksLine('patron-1', lines)); // stable
  // different ids pick different lines
  const ids = Array.from({ length: 10 }, (_, i) => `patron-${i}`);
  const picks = new Set(ids.map(id => thanksLine(id, lines)));
  expect(picks.size).toBeGreaterThan(1); // at least 2 different picks from 10 ids
});

test('markHtml thanks uses thanksText parameter, escaped (C2)', () => {
  const chr = (fields: any) => fields;
  const h = markHtml(chr({ state: 'working', thanking: true }), undefined, false, 'Cheers!');
  expect(h).toContain('<div class="mk thanks">Cheers!</div>');

  const h2 = markHtml(chr({ state: 'working', thanking: true }), undefined, false, '<script>alert(1)</script>');
  expect(h2).not.toContain('<script>');
  expect(h2).toContain('&lt;script&gt;');
});

// T4.8: Points and levels text
test('the tally text', () => {
  expect(tallyText({ responses: 14, quick: 3 })).toBe('Today: 14 answered, 3 in under a minute');
  expect(tallyText({ responses: 0, quick: 0 })).toBe('Today: nothing answered yet');
});

test('the level text', () => {
  expect(levelText({ level: 4, xp: 320, toNext: { have: 320, need: 500 } })).toBe('Level 4 · 320 of 500 to level 5');
});
