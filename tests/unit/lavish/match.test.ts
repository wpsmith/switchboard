import { describe, it, expect } from 'vitest';
import { matchReview } from '../../../src/main/lavish/match';

describe('matchReview', () => {
  it('picks the latest of two candidates', () => {
    const file = '/tmp/review.html';
    const candidates = [
      {
        sessionUuid: 'aaa',
        ts: 1000,
        files: [file],
        live: true,
        sessionId: 'session-1',
      },
      {
        sessionUuid: 'bbb',
        ts: 2000,
        files: [file],
        live: true,
        sessionId: 'session-2',
      },
    ];

    const result = matchReview(file, candidates);
    expect(result.sessionId).toBe('session-2');
    expect(result.lastSessionUuid).toBe('bbb');
  });

  it('returns null sessionId for dead latest candidate', () => {
    const file = '/tmp/review.html';
    const candidates = [
      {
        sessionUuid: 'aaa',
        ts: 1000,
        files: [file],
        live: false,
        sessionId: null,
      },
    ];

    const result = matchReview(file, candidates);
    expect(result.sessionId).toBeNull();
    expect(result.lastSessionUuid).toBe('aaa');
  });

  it('returns two nulls when no candidates', () => {
    const result = matchReview('/tmp/review.html', []);
    expect(result.sessionId).toBeNull();
    expect(result.lastSessionUuid).toBeNull();
  });

  it('matches file exactly', () => {
    const candidates = [
      {
        sessionUuid: 'aaa',
        ts: 1000,
        files: ['/tmp/other.html'],
        live: true,
        sessionId: 'session-1',
      },
      {
        sessionUuid: 'bbb',
        ts: 2000,
        files: ['/tmp/review.html'],
        live: true,
        sessionId: 'session-2',
      },
    ];

    const result = matchReview('/tmp/review.html', candidates);
    expect(result.sessionId).toBe('session-2');
    expect(result.lastSessionUuid).toBe('bbb');
  });

  it('returns null when no candidate matches the file', () => {
    const candidates = [
      {
        sessionUuid: 'aaa',
        ts: 1000,
        files: ['/tmp/other.html'],
        live: true,
        sessionId: 'session-1',
      },
    ];

    const result = matchReview('/tmp/review.html', candidates);
    expect(result.sessionId).toBeNull();
    expect(result.lastSessionUuid).toBeNull();
  });
});
