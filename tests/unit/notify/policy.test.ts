import { describe, it, expect } from 'vitest';
import { decide, soundFor, autoCloseMs } from '../../../src/main/notify/policy';
import type { NotifyEvent, Settings } from '../../../src/shared/types';

const defaultSettings: Settings = {
  notify: {
    delivery: {
      blocked: 'panel+sound',
      'went-ahead': 'panel',
      update: 'panel',
      reminder: 'panel',
      failed: 'panel+sound',
      machine: 'panel',
      'turn-finished': 'badge',
    },
    reminderEveryMin: 30,
    reminderMax: 3,
    quiet: { on: false, from: '19:00', to: '08:00' },
    soundsOn: true,
  },
  retentionDays: 30,
  classifier: { provider: 'off' },
  hosts: {},
  launchAtLogin: false,
};

describe('decide', () => {
  it('returns panel+sound for blocked with defaults', () => {
    const result = decide('blocked', {
      muted: false,
      settings: defaultSettings,
      now: new Date('2026-11-19T12:00:00'),
    });
    expect(result).toBe('panel+sound');
  });

  it('returns badge when muted is true', () => {
    const result = decide('blocked', {
      muted: true,
      settings: defaultSettings,
      now: new Date('2026-11-19T12:00:00'),
    });
    expect(result).toBe('badge');
  });

  it('keeps delivery off when configured as off even when muted', () => {
    const settings: Settings = {
      ...defaultSettings,
      notify: {
        ...defaultSettings.notify,
        delivery: {
          ...defaultSettings.notify.delivery,
          blocked: 'off',
        },
      },
    };
    const result = decide('blocked', {
      muted: true,
      settings,
      now: new Date('2026-11-19T12:00:00'),
    });
    expect(result).toBe('off');
  });

  it('returns badge during quiet hours at 23:00', () => {
    const settings: Settings = {
      ...defaultSettings,
      notify: {
        ...defaultSettings.notify,
        quiet: { on: true, from: '19:00', to: '08:00' },
      },
    };
    const result = decide('blocked', {
      muted: false,
      settings,
      now: new Date('2026-11-19T23:00:00'),
    });
    expect(result).toBe('badge');
  });

  it('returns badge during quiet hours at 07:59', () => {
    const settings: Settings = {
      ...defaultSettings,
      notify: {
        ...defaultSettings.notify,
        quiet: { on: true, from: '19:00', to: '08:00' },
      },
    };
    const result = decide('blocked', {
      muted: false,
      settings,
      now: new Date('2026-11-19T07:59:00'),
    });
    expect(result).toBe('badge');
  });

  it('returns panel+sound outside quiet hours at 12:00', () => {
    const settings: Settings = {
      ...defaultSettings,
      notify: {
        ...defaultSettings.notify,
        quiet: { on: true, from: '19:00', to: '08:00' },
      },
    };
    const result = decide('blocked', {
      muted: false,
      settings,
      now: new Date('2026-11-19T12:00:00'),
    });
    expect(result).toBe('panel+sound');
  });
});

describe('soundFor', () => {
  it('returns Sosumi for blocked', () => {
    expect(soundFor('blocked')).toBe('Sosumi');
  });

  it('returns Sosumi for failed', () => {
    expect(soundFor('failed')).toBe('Sosumi');
  });

  it('returns Glass for update', () => {
    expect(soundFor('update')).toBe('Glass');
  });

  it('returns Glass for turn-finished', () => {
    expect(soundFor('turn-finished')).toBe('Glass');
  });

  it('returns null for went-ahead', () => {
    expect(soundFor('went-ahead')).toBe(null);
  });
});

describe('autoCloseMs', () => {
  it('returns null for blocked', () => {
    expect(autoCloseMs('blocked')).toBe(null);
  });

  it('returns null for failed', () => {
    expect(autoCloseMs('failed')).toBe(null);
  });

  it('returns 15000 for turn-finished', () => {
    expect(autoCloseMs('turn-finished')).toBe(15000);
  });

  it('returns 9000 for went-ahead', () => {
    expect(autoCloseMs('went-ahead')).toBe(9000);
  });
});
