import { describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, CHANNELS, recommendedModel } from '../../../src/shared/defaults';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import { BUILTIN_SETTINGS } from '../../../src/main/config/schema';
import { movePreferences, SettingsStore } from '../../../src/main/config/settings-store';

describe('defaults', () => {
  test('defaults match spec 6.9 and 6.6', () => {
    expect(DEFAULT_SETTINGS.notify.delivery).toEqual({
      blocked: 'panel+sound',
      'went-ahead': 'panel',
      update: 'panel',
      reminder: 'panel',
      failed: 'panel+sound',
      machine: 'panel',
      'turn-finished': 'panel', // notification rules spec 1: progress-only turns are info now
      'not-sent': 'panel+sound',
      info: 'badge'
    });
    expect(DEFAULT_SETTINGS.send.autoResend).toBe(1);
    expect(DEFAULT_SETTINGS.notify.reminderEveryMin).toBe(30);
    expect(DEFAULT_SETTINGS.notify.reminderMax).toBe(3);
    expect(DEFAULT_SETTINGS.notify.quiet).toEqual({ on: false, from: '19:00', to: '08:00', days: [], allow: [] });
    expect(DEFAULT_SETTINGS.retentionDays).toBe(365);
    expect(DEFAULT_SETTINGS.classifier).toEqual({}); // spec 6.4.1: no provider until one is picked; the first available is in force
    expect(DEFAULT_SETTINGS.launchAtLogin).toBe(true);
    // Every channel is inbox:<method>, but the search push, which the search spec names inbox:searchEvent (5.9).
    expect(Object.keys(CHANNELS).every(k => CHANNELS[k as keyof typeof CHANNELS] === (k === 'onSearchEvent' ? 'inbox:searchEvent' : `inbox:${k}`))).toBe(true);
  });

  // Spec 6.4.1: a new install names no provider (one is chosen by what's available); an existing install keeps its provider through the move to settings.json.
  test('a new install, with no settings yet, names no provider; an existing one keeps its provider', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-defaults-'));
    try {
      const store = (name: string): SettingsStore => {
        const s = new SettingsStore(join(dir, name, 'settings.json'), BUILTIN_SETTINGS, () => {});
        s.load();
        return s;
      };
      const fresh = store('new');
      movePreferences(new Repo(openDb(join(dir, 'new.db'))), fresh, join(dir, 'new-backup.json'));
      expect(fresh.get().classifier).toEqual({});

      const db = openDb(join(dir, 'old.db'));
      // What an earlier version wrote: every write stores the whole merged settings, its default provider included.
      db.prepare('INSERT INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify({ ...DEFAULT_SETTINGS, classifier: { provider: 'bedrock' }, imported: true }));
      const old = store('old');
      movePreferences(new Repo(db), old, join(dir, 'old-backup.json'));
      expect(old.get().classifier).toEqual({ provider: 'bedrock' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // docs/designs/2026-12-01-ask-model-final-say.md: 64 GB and up, 32 GB and up, else qwen3.
  test("the recommended local model is picked by the Mac's memory, and says so in one line", () => {
    const GB = 2 ** 30;
    const pick = (gb: number) => recommendedModel(gb * GB);
    expect([128, 64].map((g) => pick(g).model)).toEqual(['qwen3.6:35b-a3b-q4_K_M', 'qwen3.6:35b-a3b-q4_K_M']);
    expect([48, 32].map((g) => pick(g).model)).toEqual(['gemma4:26b-a4b', 'gemma4:26b-a4b']);
    expect([24, 16, 8].map((g) => pick(g).model)).toEqual(['qwen3', 'qwen3', 'qwen3']);
    expect(pick(64).reason).toMatch(/^Picked for 64 GB of memory\b/);
    expect(pick(16).reason).toMatch(/^Picked for 16 GB of memory\b/);
    for (const g of [128, 32, 8]) expect(pick(g).reason).not.toMatch(/\n/);
    expect(recommendedModel().model).toBe('qwen3'); // memory unknown: the small one, with no claim about memory
    expect(recommendedModel().reason).not.toMatch(/GB of memory/);
  });
});
