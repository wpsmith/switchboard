import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, CHANNELS } from '../../../src/shared/defaults';
import type { InboxApi } from '../../../src/shared/ipc';

describe('defaults', () => {
  test('defaults match spec 6.9 and 6.6', () => {
    expect(DEFAULT_SETTINGS.notify.delivery).toEqual({
      blocked: 'panel+sound',
      'went-ahead': 'panel',
      update: 'panel',
      reminder: 'panel',
      failed: 'panel+sound',
      machine: 'panel',
      'turn-finished': 'badge'
    });
    expect(DEFAULT_SETTINGS.notify.reminderEveryMin).toBe(30);
    expect(DEFAULT_SETTINGS.notify.reminderMax).toBe(3);
    expect(DEFAULT_SETTINGS.notify.quiet).toEqual({ on: false, from: '19:00', to: '08:00' });
    expect(DEFAULT_SETTINGS.retentionDays).toBe(365);
    expect(DEFAULT_SETTINGS.classifier.provider).toBe('bedrock');
    expect(DEFAULT_SETTINGS.launchAtLogin).toBe(true);
    expect(Object.keys(CHANNELS).every(k => CHANNELS[k as keyof InboxApi] === `inbox:${k}`)).toBe(true);
  });
});
