// Retention (spec 6.6): by last activity; saved answers and to-dos are kept until the user deletes them.
// No mocks: an in-memory SQLite Repo.
import { describe, expect, test } from 'vitest';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import { pruneRetention } from '../../../src/main/store/retention';
import type { Ask, AskState, Session } from '../../../src/shared/types';

const DAY = 86_400_000;
const now = Date.UTC(2026, 10, 19);

function seed(repo: Repo, id: string, inactiveDays: number): void {
  const at = now - inactiveDays * DAY;
  const s: Session = { id, machine: 'local', name: id, cwd: '/w', transcriptPath: `/p/${id}.jsonl`, pid: null, status: 'ended', target: { kind: 'none' }, muted: false, lastActivity: at };
  repo.upsertSession(s);
  repo.addItems(['q', 'a', 'todo'].map((k, i) => ({ id: `${id}-${k}`, sessionId: id, kind: k === 'a' ? 'user' : 'agent', ts: at - 3 + i, text: `${id} ${k}` })));
  const ask = (n: string, state: AskState): Ask => ({
    id: `${id}-${n}`, sessionId: id, machine: 'local', kind: 'text', itemId: `${id}-q`, question: 'Which port, 1025 or 2525?', context: '', options: ['1025', '2525'],
    blocked: false, since: at - 3, state, answerItemId: state === 'open' ? null : `${id}-a`, closedAt: state === 'open' ? null : at - 2
  });
  repo.upsertAsk(ask('closed', 'answered'));
  repo.upsertAsk(ask('open', 'open'));
  repo.toggleTodo(`${id}-todo`, id, at);
  repo.saveAnswer({ id: `${id}-saved`, askId: `${id}-closed`, question: 'Which port, 1025 or 2525?', answer: '1025', sessionName: id, savedAt: at });
}

describe('pruneRetention', () => {
  test('a session inactive 400 days loses its items and closed asks, keeps its to-do and saved answer; one inactive 10 days keeps everything', () => {
    const repo = new Repo(openDb(':memory:'));
    seed(repo, 'old', 400);
    seed(repo, 'recent', 10);

    expect(pruneRetention(repo, 365, now)).toBe(3); // two items and one closed ask

    expect(repo.thread('old').map((i) => i.id)).toEqual(['old-todo']); // the to-do keeps its text
    expect(repo.asks().filter((a) => a.sessionId === 'old').map((a) => a.id)).toEqual(['old-open']);
    expect(repo.todos().map((t) => t.itemId).sort()).toEqual(['old-todo', 'recent-todo']);
    expect(repo.searchSaved('port').map((s) => s.id).sort()).toEqual(['old-saved', 'recent-saved']);
    expect(repo.listSessions().map((s) => s.id).sort()).toEqual(['old', 'recent']);

    expect(repo.thread('recent')).toHaveLength(3);
    expect(repo.asks().filter((a) => a.sessionId === 'recent')).toHaveLength(2);
  });

  test('a retention of 0 or less removes nothing', () => {
    const repo = new Repo(openDb(':memory:'));
    seed(repo, 'old', 400);
    expect(pruneRetention(repo, 0, now)).toBe(0);
    expect(repo.thread('old')).toHaveLength(3);
  });
});
