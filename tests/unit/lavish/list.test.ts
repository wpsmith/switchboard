import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseLavishList } from '../../../src/main/lavish/list';

describe('parseLavishList', () => {
  it('returns one review per row', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    expect(reviews).toHaveLength(1);
  });

  it('parses the real 12-row fixture correctly', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    expect(reviews).toHaveLength(12);
  });

  it('extracts id from URL path segment', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    const issue506 = reviews.find((r) => r.file.endsWith('issue-506-a11y-wcag-aa.html'));
    expect(issue506).toBeDefined();
    expect(issue506?.id).toBe('84a1e981699ae73d');
  });

  it('parses pendingNotes from pending_prompts', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    const issue506 = reviews.find((r) => r.file.endsWith('issue-506-a11y-wcag-aa.html'));
    expect(issue506?.pendingNotes).toBe(8);
  });

  it('sets listening to false when listener is none', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    const issue506 = reviews.find((r) => r.file.endsWith('issue-506-a11y-wcag-aa.html'));
    expect(issue506?.listening).toBe(false);
  });

  it('parses status correctly', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    const issue506 = reviews.find((r) => r.file.endsWith('issue-506-a11y-wcag-aa.html'));
    expect(issue506?.status).toBe('feedback');
  });

  it('initializes sessionId and lastSessionUuid to null', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'local');
    const issue506 = reviews.find((r) => r.file.endsWith('issue-506-a11y-wcag-aa.html'));
    expect(issue506?.sessionId).toBeNull();
    expect(issue506?.lastSessionUuid).toBeNull();
  });

  it('assigns the machine id to each review', () => {
    const stdout = readFileSync(join(__dirname, '../../fixtures/lavish-list-sample.txt'), 'utf-8');
    const reviews = parseLavishList(stdout, 'claymore');
    expect(reviews.every((r) => r.machine === 'claymore')).toBe(true);
  });
});
