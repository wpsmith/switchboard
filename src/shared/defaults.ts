// Default settings for Switchboard

import type { SecretName, SetupId, SetupRow, Settings } from './types';
import { DEFAULT_STATUS_PROMPT } from './status';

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
      'turn-finished': 'panel',
      'not-sent': 'panel+sound',
      info: 'badge'
    },
    reminderEveryMin: 30,
    reminderMax: 3,
    quiet: { on: false, from: '19:00', to: '08:00', days: [], allow: [] },
    schedules: [],
    snoozes: [],
    agents: {},
    soundsOn: true,
    stackAfterSec: 60
  },
  retentionDays: 365,
  // Spec 6.4.1: no provider by default. Until the user picks one it's chosen by what's available: Ollama, then an
  // OpenAI-compatible gateway, then Bedrock, else off (asks/auto-provider.ts). Unset, any choice is written to the file.
  classifier: {},
  claude: { insights: {} },
  summary: {},
  hosts: {},
  launchAtLogin: true,
  cli: { aliases: {}, allowSend: false },
  home: { view: 'overview', sortOrder: 'oldest' },
  view: { default: 'last' },
  sidebar: { visible: true },
  send: { autoResend: 1 },
  terminal: { app: 'auto' },
  status: { prompt: DEFAULT_STATUS_PROMPT, reuseWithinMin: 5 },
  appearance: { palette: 'switchboard', mode: 'system', markFollowsAccent: true, customPalettes: [] },
  setup: { checkUpdates: true, autoUpdateClaude: true },
  beta: { cafe: false, cafeTheme: 'corner-cafe', cafeArchivedShown: 5, cafeSounds: false, cafePlayer: { model: '', colours: {}, accessories: [], wheelchair: false }, cafePoints: true }
};

/** Agent messages shorter than this aren't sent to the model (spec 6.4.1: the builder's cut-off). */
export const MIN_MODEL_CHARS = 40;

/**
 * The local model listed first in the picker (spec 6.4.1), by this Mac's memory (`os.totalmem()`; unknown means the
 * small one): the bake-off's suggestions, docs/spikes/2026-11-25-local-model-bakeoff.md. It is only suggested.
 */
export function recommendedModel(bytes?: number): { model: string; reason: string } {
  const gb = bytes === undefined ? 0 : Math.round(bytes / 2 ** 30);
  const [model, about] =
    gb >= 64
      ? ['qwen3.6:35b-a3b-q4_K_M', 'a 23 GB download, the most accurate model we measured, answering in under a second.']
      : gb >= 32
        ? ['gemma4:26b-a4b', 'a 16 GB download that answers in about half a second, with few false alarms.']
        : ['qwen3', 'a 5.2 GB download that answers in under a second, with few false alarms.'];
  return { model, reason: bytes === undefined ? about[0].toUpperCase() + about.slice(1) : `Picked for ${gb} GB of memory: ${about}` };
}

/** Ollama's model names: a bare name means `:latest`, and case doesn't matter. */
export function sameModel(a: string, b: string): boolean {
  const norm = (n: string) => (/:[^/]*$/.test(n) ? n : `${n}:latest`).toLowerCase();
  return norm(a) === norm(b);
}

/** The quantization the picker preselects: Q4_K_M when there is one (or a variant such as UD-Q4_K_M), else the first. */
export const defaultQuant = (quants: string[]): string | undefined =>
  quants.find((q) => q === 'Q4_K_M') ?? quants.find((q) => q.endsWith('-Q4_K_M')) ?? quants[0];

export const SECRET_NAMES: readonly SecretName[] = ['bedrock', 'gateway'];

/** An http or https URL, the only kind the OpenAI-compatible gateway takes (spec 6.4.1). */
export const httpUrl = (s: string | undefined): boolean => /^https?:$/.test(URL.parse(s?.trim() ?? '')?.protocol ?? '');

/** Setup rows Switchboard itself doesn't need (gh, for those who use it): Setup's summary and the gear's dot leave them out. */
export const SETUP_EXTRAS: readonly SetupId[] = ['gh', 'ghAuth'];

/** What the gear's dot counts: rows with an update and a button for it, extras aside. */
export const setupUpdates = (rows: SetupRow[]): number => rows.filter((r) => r.state === 'update' && r.action && !SETUP_EXTRAS.includes(r.id)).length;
