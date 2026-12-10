// MOCK: FakeCore. Sanity test for the café fixture: exact counts per state.
import { test, expect } from '@playwright/test';
import { TEN } from './cafe-fixture';

test('TEN exports exact session counts per state', () => {
  // Exact counts, not >= checks (ruling 21)
  expect(TEN.queued.length).toBe(3);
  expect(TEN.working.length).toBe(4);
  expect(TEN.resting.length).toBe(2);
  expect(TEN.archived.length).toBe(1);

  // Single agents
  expect(typeof TEN.away).toBe('string');
  expect(typeof TEN.pending).toBe('string');
  expect(typeof TEN.ended).toBe('string');
  expect(typeof TEN.trashed).toBe('string');

  // Specific IDs
  expect(TEN.queued).toEqual(['ml-pipeline', 'question-bot', 'docs-91']);
  expect(TEN.working).toEqual(['api-7a', 'eval-12', 'ingest-4c', 'web-b8']);
  expect(TEN.resting).toEqual(['old-3d', 'etl-nightly']);
  expect(TEN.archived).toEqual(['pdf-render']);
  expect(TEN.away).toBe('log-rotate');
  expect(TEN.pending).toBe('api-7a');
  expect(TEN.ended).toBe('backup-3f');
  expect(TEN.trashed).toBe('sync-7b');
});
