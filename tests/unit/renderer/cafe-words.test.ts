// The Café's text equivalent (spec 6.3 A6, plan Task T1.7). No Testcontainers: pure.
import { expect, test } from 'vitest';
import { cafeSentence } from '../../../src/renderer/cafe/words';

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
