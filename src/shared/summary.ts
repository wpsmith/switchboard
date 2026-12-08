// Summarize a thread (main spec, "Summarize"): the result main sends back, and why the provider in force can't summarize,
// which the header button says on hover before anything is sent.
import type { ModelSetup, Settings } from './types';
import { httpUrl } from './defaults';

export type SummaryResult =
  | {
      ok: true;
      /** Markdown, as the model wrote it. */
      text: string;
      /** When it was made. */
      at: number;
      /** The user and agent messages it read. */
      count: number;
      /** The older messages left out to fit the model's context. */
      omitted: number;
      /** The newest message it read: later ones are "new since". */
      lastTs: number;
    }
  | { ok: false; reason: string };

export const MODEL_SETTINGS = 'Settings > Model settings';

/**
 * Why the provider in force (`c`, the auto-picked one when settings.json names none) can't summarize, or null when it
 * can. `setup` is Ollama's state, when known; `model` is summary.model, which stands in for the provider's own model.
 */
export function summaryBlocked(c: Settings['classifier'], setup?: Pick<ModelSetup, 'state'>, model?: string): string | null {
  switch (c.provider) {
    case 'bedrock':
      return null; // a key or a profile: the call says which is missing
    case 'ollama':
      if (setup?.state === 'not-installed') return `Ollama isn't installed: ${MODEL_SETTINGS}`;
      if (setup?.state === 'not-running') return "Ollama isn't running";
      return model || c.model ? null : `No Ollama model is chosen: ${MODEL_SETTINGS}`;
    case 'gateway':
      return httpUrl(c.baseUrl) && (model || c.gatewayModel) ? null : `The gateway needs a URL and a model: ${MODEL_SETTINGS}`;
    case 'anthropic':
      return `The Anthropic API isn't available yet: ${MODEL_SETTINGS}`;
    default:
      return `No model is set up: ${MODEL_SETTINGS}`;
  }
}
