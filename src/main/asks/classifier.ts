import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import fs from 'node:fs';
import type { Settings, ClassifyFn } from '../../shared/types';
import { appPaths } from '../app-paths';
import { OLLAMA_URL } from '../models/ollama';

export const CLASSIFIER_SYSTEM =
  'You classify agent messages to determine if they contain a question or request that needs human input. Return is_ask=true if the message asks for something, blocked=true if it says waiting, and extract any clear options like "X or Y".';

export interface MessagesClient {
  messages: {
    create(params: any, options?: { signal?: AbortSignal }): Promise<any>;
  };
}

/** Each request is aborted after this long; a timeout counts as an error (Ruling 22). */
const CLASSIFY_MS = 10_000;

/**
 * Ollama (checked live, 0.40.17) ignores `output_config.format`, so a local model is asked for JSON here, and
 * `parseVerdict` reads it leniently.
 */
const JSON_ONLY =
  ' Reply with only a JSON object, no other text: {"is_ask": true or false, "blocked": true or false, "options": ["..."]}.';

const SCHEMA = {
  type: 'object',
  properties: {
    is_ask: { type: 'boolean' },
    blocked: { type: 'boolean' },
    options: { type: 'array', items: { type: 'string' } },
  },
  required: ['is_ask', 'blocked', 'options'],
  additionalProperties: false, // structured outputs refuse an object schema without it (400, checked live on Bedrock)
};

type Verdict = NonNullable<Awaited<ReturnType<ClassifyFn>>>;

interface ClassifierResult {
  classify: ClassifyFn;
  status(): 'model' | 'rules-only';
}

/**
 * `cfg` may be a function, read on every call, so a provider or model chosen in Settings applies at once.
 * The status is rules-only while the provider is off, while a local model isn't chosen, and after a failed call,
 * until a call with the same setup succeeds (a new setup starts afresh).
 */
export function createClassifier(
  cfg: Settings['classifier'] | (() => Settings['classifier']),
  deps?: { client?: MessagesClient }
): ClassifierResult {
  const current = typeof cfg === 'function' ? cfg : () => cfg;
  const usable = (c: Settings['classifier']) => c.provider !== 'off' && (c.provider !== 'ollama' || !!c.model);
  const keyOf = (c: Settings['classifier']) => JSON.stringify([c.provider, c.baseUrl, c.region, c.profile, c.model]);
  let failedFor: string | null = null;
  let made: { key: string; client: MessagesClient } | undefined;
  const clientFor = (c: Settings['classifier']): MessagesClient => {
    if (deps?.client) return deps.client;
    const key = JSON.stringify([c.provider, c.baseUrl, c.region, c.profile]);
    if (made?.key !== key) made = { key, client: makeClient(c) };
    return made.client;
  };

  const classify: ClassifyFn = async (text: string) => {
    const c = current();
    if (!usable(c)) return null;
    const key = keyOf(c);
    try {
      const local = c.provider === 'ollama';
      const params: any = {
        model: local ? c.model : c.provider === 'bedrock' ? 'anthropic.claude-haiku-5-5' : 'claude-haiku-5-5',
        max_tokens: 256,
        messages: [{ role: 'user', content: text }],
        system: local ? CLASSIFIER_SYSTEM + JSON_ONLY : CLASSIFIER_SYSTEM,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      };
      if (local) params.thinking = { type: 'disabled' }; // qwen3 and other thinking models: fast, and no prose first

      const response = await withTimeout((signal) => clientFor(c).messages.create(params, { signal }));
      const textBlock = response.stop_reason === 'refusal' ? undefined : response.content.find((b: any) => b.type === 'text');
      const verdict = textBlock ? parseVerdict(textBlock.text) : null;
      if (failedFor === key && verdict) failedFor = null;
      if (!verdict) failedFor = key;
      return verdict;
    } catch {
      failedFor = key;
      return null;
    }
  };

  return {
    classify,
    status: () => {
      const c = current();
      return usable(c) && failedFor !== keyOf(c) ? 'model' : 'rules-only';
    },
  };
}

/**
 * The first JSON object in `text` with a boolean `is_ask` (skipping any `<think>` block, prose or code fence
 * around it); a missing `blocked` is false and `options` keeps only strings. Null when there is none.
 */
export function parseVerdict(text: string): Verdict | null {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  for (let start = t.indexOf('{'); start >= 0; start = t.indexOf('{', start + 1)) {
    const end = objectEnd(t, start);
    if (end < 0) continue;
    let v: any;
    try {
      v = JSON.parse(t.slice(start, end + 1));
    } catch {
      continue;
    }
    if (typeof v?.is_ask !== 'boolean') continue;
    return {
      isAsk: v.is_ask,
      blocked: v.blocked === true,
      options: Array.isArray(v.options) ? v.options.filter((o: unknown): o is string => typeof o === 'string') : [],
    };
  }
  return null;
}

/** Where the object opened at `start` closes, minding strings; -1 if it never does. */
function objectEnd(t: string, start: number): number {
  let depth = 0, str = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (str) {
      if (ch === '\\') i++;
      else if (ch === '"') str = false;
    } else if (ch === '"') str = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Our own timer rather than the SDK's `timeout`, which is retried and so can run several times as long. */
async function withTimeout<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Error(`classifier request timed out after ${CLASSIFY_MS} ms`));
    }, CLASSIFY_MS);
  });
  try {
    return await Promise.race([call(ac.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Spec 6.4.1: Bedrock with the AWS profile and region Claude Code uses, which is the `env` block of its
 * settings.json (the packaged app gets no AWS_PROFILE of its own). Then Settings.classifier, then us-west-2.
 * Only that file is read; credentials are the SDK's business, on the first request.
 */
export function bedrockAws(cfg: Settings['classifier'], settingsFile = appPaths().claudeSettings): { awsProfile?: string; awsRegion: string } {
  let env: Record<string, unknown> = {};
  try {
    env = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))?.env ?? {};
  } catch {
    // no settings file, or not JSON: nothing from Claude Code
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return { awsProfile: str(env.AWS_PROFILE) ?? cfg.profile, awsRegion: str(env.AWS_REGION) ?? cfg.region ?? 'us-west-2' };
}

export function makeClient(cfg: Settings['classifier']): MessagesClient {
  if (cfg.provider === 'bedrock') return new AnthropicBedrockMantle(bedrockAws(cfg)) as any;

  if (cfg.provider === 'gateway') {
    return new Anthropic({ baseURL: cfg.baseUrl }) as any;
  }

  // Ollama ≥0.14 serves the Anthropic Messages API; it needs no key, but the SDK wants one.
  if (cfg.provider === 'ollama') return new Anthropic({ baseURL: OLLAMA_URL, apiKey: 'ollama' }) as any;

  return new Anthropic() as any;
}
