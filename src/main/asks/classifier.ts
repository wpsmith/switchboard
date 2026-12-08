import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { BedrockAuth, ClassifyFn, SecretName, Settings } from '../../shared/types';
import { httpUrl } from '../../shared/defaults';
import { appPaths } from '../app-paths';
import { OLLAMA_URL } from '../models/ollama';
import { openAiCompatible } from './openai-compatible';
import { signInNeeded } from '../aws/cli';
import { parseTitle, TITLE_SCHEMA, TITLE_SYSTEM, titlePrompt, type TitleInput, type TitleResult } from '../notify/titles';

export const CLASSIFIER_SYSTEM =
  'You classify agent messages to determine if they contain a question or request that needs human input. Return is_ask=true if the message asks for something, an OK or approval to go on included, blocked=true if it says waiting, on an OK too, and list options only when the question itself offers a choice ("X or Y?"). A yes/no question has no options, and a list of things elsewhere in the message is not a choice.';

export interface MessagesClient {
  messages: {
    create(params: any, options?: { signal?: AbortSignal }): Promise<any>;
  };
}

/** Each request is aborted after this long; a timeout counts as an error (Ruling 22). */
const CLASSIFY_MS = 10_000;

/**
 * A cold local model can take longer to load than a call may last (20.7 s for qwen3.6 q4), and a call cut off at
 * CLASSIFY_MS never let it finish. So the model is loaded first, with this long to do it in, and kept loaded between
 * bursts for `classifier.keepAlive`: docs/designs/2026-12-01-ask-model-final-say.md.
 */
const WARM_MS = 90_000;
const KEEP_ALIVE = '30m'; // not -1 (loaded for good): 24 GB held all day ran this Mac out of swap
/** Ollama's durations: a number of seconds, or with a unit. Not negative: that keeps the model loaded for good. */
const DURATION = /^\d+(?:\.\d+)?(?:ms|s|m|h)?$/;
const keepAlive = (c: Settings['classifier']): string => (DURATION.test(c.keepAlive?.trim() ?? '') ? c.keepAlive!.trim() : KEEP_ALIVE);

export class Timeout extends Error {}

/**
 * Ollama (checked live, 0.40.17) ignores `output_config.format`, so a local model is asked for JSON here, and
 * `parseVerdict` reads it leniently. A gateway is asked the same way, as not every one does structured output.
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
  /** A notification's title (notification rules spec 2), from the same model; null when there's none or it isn't grounded. */
  title(input: TitleInput): Promise<TitleResult | null>;
  status(): 'model' | 'rules-only';
  /** The model that last answered for the setup in force (Haiku 4.5 after a fallback); null before any answer. */
  model(): string | null;
  /** How Bedrock signs in, while it's the provider (spec 6.4.1); undefined for any other. */
  auth(): BedrockAuth | undefined;
  /** Loads the local model in the background, once per setup; a no-op for any other provider. */
  warm(): void;
  /** After an AWS sign-in (aws spec 3.4): a new client, and no failure or expiry held against the setup. */
  reset(): void;
  /**
   * Free text from the model in force (a thread's summary), or `model` in place of its own. Unlike classify it throws:
   * the error (a Timeout, the SDK's) is what the caller tells the user. Nothing is held against ask detection's setup.
   */
  generate(system: string, prompt: string, o: { maxTokens: number; timeoutMs: number; model?: string }): Promise<string>;
}

const RETRY_MS = 86_400_000; // after a fallback, Haiku 5.5 is tried again once a day

/** Haiku 5.5 on Bedrock, and Haiku 4.5 for accounts that don't have 5.5 yet (spec 6.4.1). */
const BEDROCK_MODELS = ['anthropic.claude-haiku-5-5', 'anthropic.claude-haiku-4-5'] as const;

/** The model a one-model provider (Ollama, a gateway) is asked for; undefined for Bedrock, which picks Haiku. */
const ownModel = (c: Settings['classifier']): string | undefined =>
  c.provider === 'ollama' ? c.model : c.provider === 'gateway' ? c.gatewayModel : undefined;

/** Whether `c` can be asked at all. The Anthropic API is listed as coming soon (spec 6.4.1), so it can't. */
function usable(c: Settings['classifier']): boolean {
  if (c.provider === 'bedrock') return true; // a key or a profile: makeClient says which is missing
  if (c.provider === 'gateway') return httpUrl(c.baseUrl) && !!c.gatewayModel;
  return c.provider === 'ollama' && !!c.model;
}

/**
 * The provider says the model doesn't exist or this account can't use it: a 404 (Bedrock Mantle's "model does not
 * exist", checked live), or a 400 or 403 whose message is about the model. Expired credentials, throttling and the
 * rest are not. The errors are @anthropic-ai/sdk's APIError, which the Bedrock Mantle client also throws.
 */
export function modelUnavailable(e: unknown): boolean {
  const { status, type, message } = (e ?? {}) as { status?: unknown; type?: unknown; message?: unknown };
  if (status === 404 || type === 'not_found_error') return true;
  const m = typeof message === 'string' ? message : '';
  return (status === 400 || status === 403) && /\bmodel\b/i.test(m) && /invalid|not (?:found|available)|does ?n[o']t exist|n[o']t have access|access denied|not authori[sz]ed/i.test(m);
}

/**
 * `cfg` may be a function, read on every call, so a provider or model chosen in Settings applies at once.
 * The status is rules-only while the provider is off, while a local model isn't chosen, and after a failed call,
 * until a call with the same setup succeeds (a new setup starts afresh).
 */
export function createClassifier(
  cfg: Settings['classifier'] | (() => Settings['classifier']),
  deps?: {
    client?: MessagesClient;
    now?: () => number;
    log?: (msg: string) => void;
    secrets?: { get(name: SecretName): string | undefined };
    timeoutMs?: number;
    /** Ollama's own API, for the warm-up. */
    ollamaUrl?: string;
    warmMs?: number;
    /** Bedrock's AWS sign-in expired, once per outage (aws spec 3.4). */
    onSignInNeeded?: (profile: string) => void;
  }
): ClassifierResult {
  const now = deps?.now ?? Date.now;
  const log = deps?.log ?? ((msg: string) => console.log(msg));
  const current = typeof cfg === 'function' ? cfg : () => cfg;
  const secret = (c: Settings['classifier']) => (c.provider === 'bedrock' || c.provider === 'gateway' ? deps?.secrets?.get(c.provider) : undefined);
  // A saved key is part of the setup, as a hash: a new or cleared key makes a new client and starts afresh.
  const keyHash = (c: Settings['classifier']) => {
    const k = secret(c);
    return k ? createHash('sha256').update(k).digest('hex') : '';
  };
  const clientKey = (c: Settings['classifier']) => JSON.stringify([c.provider, c.baseUrl, c.region, c.profile, keyHash(c)]);
  const keyOf = (c: Settings['classifier']) => JSON.stringify([clientKey(c), ownModel(c)]);
  let failedFor: string | null = null;
  let expiredFor: string | null = null; // clientKey of the Bedrock setup whose AWS sign-in ran out
  let made: { key: string; client: MessagesClient } | undefined;
  // In memory only: a new run, or a new setup, starts on Haiku 5.5 again.
  let fellBack: { key: string; at: number } | null = null; // when 5.5 last proved unavailable for this setup
  let answered: { key: string; model: string } | null = null;
  let logged: string | null = null;
  // The setup last warmed, and whether its warm-up has finished. While it hasn't, calls fall to the rules.
  let warmed: { key: string; done: boolean } | null = null;
  const warming = (key: string) => warmed?.key === key && !warmed.done;
  const warmUp = (c: Settings['classifier'], key: string): void => {
    const w: { key: string; done: boolean } = { key, done: false };
    warmed = w;
    // No prompt: Ollama only loads the model, and keeps it for keep_alive.
    void fetch(`${deps?.ollamaUrl ?? OLLAMA_URL}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: c.model, keep_alive: keepAlive(c) }),
      signal: AbortSignal.timeout(deps?.warmMs ?? WARM_MS)
    })
      .then(async (r) => {
        await r.text();
        if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
        if (failedFor === key) failedFor = null;
      })
      .catch(() => void (failedFor = key)) // not there, or too slow: calls carry on as before, and the rules answer if they fail
      .finally(() => void (w.done = true));
  };
  const clientFor = (c: Settings['classifier']): MessagesClient => {
    if (deps?.client) return deps.client;
    const key = clientKey(c);
    if (made?.key !== key) made = { key, client: makeClient(c, secret(c)) };
    return made.client;
  };

  /**
   * One call to the model in force: its reply's text, or null when there's no usable model, it's warming, or the call
   * fails (which counts against the setup until a call succeeds). `system` gets the JSON instruction for a model of
   * the user's own, which may not do structured output.
   */
  const call = async (prompt: string, p: { system: string; json: string; schema: object; maxTokens: number }): Promise<{ key: string; text: string | null } | null> => {
    const c = current();
    if (!usable(c)) return null;
    const key = keyOf(c);
    if (warming(key)) return null; // still loading: the rules' answer, rather than another call that would time out
    try {
      const own = ownModel(c), local = c.provider === 'ollama';
      const ask = (model: string) => {
        const params: any = {
          model,
          max_tokens: p.maxTokens,
          messages: [{ role: 'user', content: prompt }],
          system: own ? p.system + p.json : p.system,
          // Haiku 4.5 refuses `effort` (checked live, Task G1).
          output_config: { ...(model.includes('haiku-4-5') ? {} : { effort: 'low' }), format: { type: 'json_schema', schema: p.schema } },
        };
        if (local) params.thinking = { type: 'disabled' }; // qwen3 and other thinking models: fast, and no prose first
        // A model of the user's own, at its default temperature, can break the JSON (the insights refiner saw it too).
        // Not Bedrock: Haiku 5.5 refuses a temperature other than its default, as API version 2026-10-21 does for all.
        if (own) params.temperature = 0;
        if (local) params.keep_alive = keepAlive(c); // Ollama keeps the model loaded this long after the call
        return withTimeout((signal) => clientFor(c).messages.create(params, { signal }), deps?.timeoutMs);
      };

      let model: string, response: any;
      if (own) response = await ask((model = own));
      else {
        const [best, backup] = BEDROCK_MODELS;
        const ck = clientKey(c);
        const onBackup = fellBack?.key === ck && now() - fellBack.at < RETRY_MS;
        try {
          response = await ask((model = onBackup ? backup : best));
          if (!onBackup) fellBack = null;
        } catch (e) {
          if (onBackup || !modelUnavailable(e)) throw e;
          fellBack = { key: ck, at: now() };
          response = await ask((model = backup));
        }
      }
      answered = { key, model };
      if (logged !== model) log(`switchboard: ask classifier using ${(logged = model)}`);
      if (expiredFor === clientKey(c)) expiredFor = null;
      const textBlock = response.stop_reason === 'refusal' ? undefined : response.content.find((b: any) => b.type === 'text');
      return { key, text: textBlock ? textBlock.text : null };
    } catch (e) {
      failedFor = key;
      if (e instanceof Timeout && c.provider === 'ollama') warmUp(c, key); // the model unloaded, or is still loading
      const auth = c.provider === 'bedrock' ? bedrockAuth(c, !!secret(c)) : undefined;
      if (auth?.using === 'profile' && expiredFor !== clientKey(c) && signInNeeded(String((e as Error)?.message ?? e))) {
        expiredFor = clientKey(c);
        deps?.onSignInNeeded?.(auth.profile);
      }
      return null;
    }
  };

  const classify: ClassifyFn = async (text: string) => {
    const r = await call(text, { system: CLASSIFIER_SYSTEM, json: JSON_ONLY, schema: SCHEMA, maxTokens: 256 });
    if (!r) return null;
    const verdict = r.text === null ? null : parseVerdict(r.text);
    failedFor = verdict ? (failedFor === r.key ? null : failedFor) : r.key; // no verdict counts as an error
    return verdict;
  };

  // An unreadable title isn't held against the setup: ask detection is what its health is about.
  const title = async (input: TitleInput): Promise<TitleResult | null> => {
    const r = await call(titlePrompt(input), { system: TITLE_SYSTEM, json: '', schema: TITLE_SCHEMA, maxTokens: 160 });
    if (r?.text && failedFor === r.key) failedFor = null;
    return r?.text ? parseTitle(r.text, input, jsonObjects) : null;
  };

  const generate: ClassifierResult['generate'] = async (system, prompt, o) => {
    const c = current();
    const own = o.model || ownModel(c), local = c.provider === 'ollama';
    const ask = (model: string) =>
      withTimeout((signal) => clientFor(c).messages.create({
        model, max_tokens: o.maxTokens, system, messages: [{ role: 'user', content: prompt }],
        ...(local && { thinking: { type: 'disabled' }, keep_alive: keepAlive(c) })
      }, { signal }), o.timeoutMs);
    let response: any;
    if (own) response = await ask(own);
    else {
      try {
        response = await ask(BEDROCK_MODELS[0]);
      } catch (e) {
        if (!modelUnavailable(e)) throw e;
        response = await ask(BEDROCK_MODELS[1]);
      }
    }
    if (response.stop_reason === 'refusal') throw new Error('The model declined to summarize this thread.');
    const text = response.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!text) throw new Error('The model sent back no text.');
    return text;
  };

  return {
    classify,
    title,
    generate,
    status: () => {
      const c = current();
      return usable(c) && failedFor !== keyOf(c) && !warming(keyOf(c)) ? 'model' : 'rules-only';
    },
    model: () => (answered?.key === keyOf(current()) ? answered.model : null),
    auth: () => {
      const c = current();
      if (c.provider !== 'bedrock') return undefined;
      const a = bedrockAuth(c, !!secret(c));
      return a.using === 'profile' && expiredFor === clientKey(c) ? { ...a, expired: true } : a;
    },
    reset: () => {
      made = undefined;
      failedFor = null;
      expiredFor = null;
    },
    warm: () => {
      const c = current();
      if (c.provider === 'ollama' && usable(c) && warmed?.key !== keyOf(c)) warmUp(c, keyOf(c));
    }
  };
}

/**
 * The first JSON object in `text` with a boolean `is_ask` (skipping any `<think>` block, prose or code fence
 * around it); a missing `blocked` is false and `options` keeps only strings. Null when there is none.
 */
export function parseVerdict(text: string): Verdict | null {
  for (const v of jsonObjects(text)) {
    const o = v as { is_ask?: unknown; blocked?: unknown; options?: unknown };
    if (typeof o.is_ask !== 'boolean') continue;
    return {
      isAsk: o.is_ask,
      blocked: o.blocked === true,
      options: Array.isArray(o.options) ? o.options.filter((x: unknown): x is string => typeof x === 'string') : [],
    };
  }
  return null;
}

/** Every JSON object in `text` that parses, in order, after dropping `<think>` blocks; braces inside strings don't count. */
export function* jsonObjects(text: string): Generator<unknown> {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  for (let start = t.indexOf('{'); start >= 0; start = t.indexOf('{', start + 1)) {
    const end = objectEnd(t, start);
    if (end < 0) continue;
    try {
      yield JSON.parse(t.slice(start, end + 1));
    } catch {
      // not JSON from here: try the next brace
    }
  }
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
async function withTimeout<T>(call: (signal: AbortSignal) => Promise<T>, ms = CLASSIFY_MS): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Timeout(`The model took longer than ${Math.round(ms / 1000)} s`));
    }, ms);
  });
  try {
    return await Promise.race([call(ac.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The `env` block of Claude Code's settings.json; nothing else in it is read. */
function claudeEnv(settingsFile: string): Record<string, unknown> {
  try {
    const env = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))?.env;
    return env && typeof env === 'object' ? env : {};
  } catch {
    return {}; // no settings file, or not JSON: nothing from Claude Code
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * Spec 6.4.1: Bedrock with the AWS profile and region Claude Code uses, which is the `env` block of its
 * settings.json (the packaged app gets no AWS_PROFILE of its own). Then Settings.classifier, then us-west-2.
 * Only that file is read; credentials are the SDK's business, on the first request.
 */
export function bedrockAws(cfg: Settings['classifier'], settingsFile = appPaths().claudeSettings): { awsProfile?: string; awsRegion: string } {
  const env = claudeEnv(settingsFile);
  return { awsProfile: str(env.AWS_PROFILE) ?? cfg.profile, awsRegion: str(env.AWS_REGION) ?? cfg.region ?? 'us-west-2' };
}

/** How Bedrock signs in: a saved Bedrock API key first, then the AWS profile (and where it's set), else neither. */
export function bedrockAuth(cfg: Settings['classifier'], hasKey: boolean, settingsFile = appPaths().claudeSettings): BedrockAuth {
  if (hasKey) return { using: 'key' };
  const fromClaude = str(claudeEnv(settingsFile).AWS_PROFILE), profile = fromClaude ?? cfg.profile;
  return profile ? { using: 'profile', profile, fromClaude: !!fromClaude } : { using: 'none' };
}

/** `key`: the saved API key for the provider (spec 6.4.1), from Secrets. */
export function makeClient(cfg: Settings['classifier'], key?: string): MessagesClient {
  if (cfg.provider === 'bedrock') {
    const { awsProfile, awsRegion } = bedrockAws(cfg);
    // A Bedrock API key goes as the client's apiKey, which it sends as a bearer token (AWS_BEARER_TOKEN_BEDROCK's role).
    if (key) return new AnthropicBedrockMantle({ apiKey: key, awsRegion }) as any;
    if (awsProfile) return new AnthropicBedrockMantle({ awsProfile, awsRegion }) as any;
    throw new Error('Add a Bedrock API key or an AWS profile in Model settings.');
  }

  if (cfg.provider === 'gateway' && httpUrl(cfg.baseUrl)) return openAiCompatible(cfg.baseUrl!, key);

  // Ollama ≥0.14 serves the Anthropic Messages API; it needs no key, but the SDK wants one.
  if (cfg.provider === 'ollama') return new Anthropic({ baseURL: OLLAMA_URL, apiKey: 'ollama' }) as any;

  throw new Error(`There's no model client for ${cfg.provider}.`);
}
