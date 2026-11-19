import { describe, test, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

describe('smoke tests', () => {
  test('node:sqlite is available to main-process code', () => {
    const db = new DatabaseSync(':memory:');
    expect(db.prepare('select 1 as x').get()).toEqual({ x: 1 });
  });
});
