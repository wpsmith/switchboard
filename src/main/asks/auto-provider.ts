// Model settings' default (spec 6.4.1): until the user picks a provider (no classifier.provider in settings.json),
// it's the first available of Ollama (installed and answering), an OpenAI-compatible gateway (a URL and a model),
// Bedrock (a saved key or an AWS profile), else off. An explicit choice always stands. Pure: the caller probes.
import type { BedrockAuth, OllamaState, Settings } from '../../shared/types';
import { httpUrl } from '../../shared/defaults';

export type Picked = Exclude<Settings['classifier']['provider'], 'anthropic' | undefined>;
export interface AutoPick {
  provider: Picked;
  /** Why, for "Chosen automatically: …" under the dropdown. */
  why: string;
}

export function pickProvider(o: { ollama: OllamaState | null; cfg: Partial<Settings['classifier']>; bedrock: BedrockAuth }): AutoPick {
  if (o.ollama === 'ready') return { provider: 'ollama', why: 'Ollama is installed' };
  if (o.ollama === 'no-model') return { provider: 'ollama', why: 'Ollama is installed, with no model yet' };
  if (httpUrl(o.cfg.baseUrl) && o.cfg.gatewayModel) return { provider: 'gateway', why: 'an OpenAI-compatible gateway is set up' };
  const b = o.bedrock;
  if (b.using === 'key') return { provider: 'bedrock', why: 'a Bedrock API key is saved' };
  if (b.using === 'profile') return { provider: 'bedrock', why: `the AWS profile ${b.profile} is set${b.fromClaude ? " in Claude Code's settings.json" : ''}` };
  return { provider: 'off', why: 'no model is set up' };
}

/** The classifier settings in force: the user's provider, or else the picked one. */
export function withProvider<C extends Partial<Settings['classifier']>>(cfg: C, pick: AutoPick | undefined): C {
  return cfg.provider || !pick ? cfg : { ...cfg, provider: pick.provider };
}
