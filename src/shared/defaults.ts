// Default settings for Switchboard

import type { Settings } from './types';

export { CHANNELS } from './ipc';

export const DEFAULT_SETTINGS: Settings = {
  notify: {
    delivery: {
      blocked: 'panel+sound',
      'went-ahead': 'panel',
      update: 'panel',
      reminder: 'panel',
      failed: 'panel+sound',
      machine: 'panel',
      'turn-finished': 'badge'
    },
    reminderEveryMin: 30,
    reminderMax: 3,
    quiet: { on: false, from: '19:00', to: '08:00' },
    soundsOn: true
  },
  retentionDays: 365,
  classifier: {
    provider: 'bedrock'
  },
  hosts: {},
  launchAtLogin: true
};
