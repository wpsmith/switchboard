import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import fs from 'node:fs';
import type { Settings, ClassifyFn } from '../../shared/types';
import { appPaths } from '../app-paths';

export const CLASSIFIER_SYSTEM =
  'You classify agent messages to determine if they contain a question or request that needs human input. Return is_ask=true if the message asks for something, blocked=true if it says waiting, and extract any clear options like "X or Y".';

export interface MessagesClient {
  messages: {
    create(params: any, options?: { signal?: AbortSignal }): Promise<any>;
  };
}

/** Each request is aborted after this long; a timeout counts as an error (Ruling 22). */
const CLASSIFY_MS = 10_000;

interface ClassifierResult {
  classify: ClassifyFn;
  status(): 'model' | 'rules-only';
}

export function createClassifier(
  cfg: Settings['classifier'],
  deps?: { client?: MessagesClient }
): ClassifierResult {
  let currentStatus: 'model' | 'rules-only' = cfg.provider === 'off' ? 'rules-only' : 'model';

  if (cfg.provider === 'off') {
    return {
      classify: async () => null,
      status: () => currentStatus,
    };
  }

  const client = deps?.client ?? makeClient(cfg);

  const classify: ClassifyFn = async (text: string) => {
    try {
      const model =
        cfg.provider === 'bedrock' ? 'anthropic.claude-haiku-5-5' : 'claude-haiku-5-5';

      const params: any = {
        model,
        max_tokens: 256,
        messages: [{ role: 'user', content: text }],
        system: CLASSIFIER_SYSTEM,
      };

      if (cfg.provider === 'bedrock') {
        params.output_config = {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: {
                is_ask: { type: 'boolean' },
                blocked: { type: 'boolean' },
                options: { type: 'array', items: { type: 'string' } },
              },
              required: ['is_ask', 'blocked', 'options'],
            },
          },
        };
      } else {
        params.output_config = {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: {
                is_ask: { type: 'boolean' },
                blocked: { type: 'boolean' },
                options: { type: 'array', items: { type: 'string' } },
              },
              required: ['is_ask', 'blocked', 'options'],
            },
          },
        };
      }

      const response = await withTimeout((signal) => client.messages.create(params, { signal }));

      if (response.stop_reason === 'refusal') {
        currentStatus = 'rules-only';
        return null;
      }

      const textBlock = response.content.find((b: any) => b.type === 'text');
      if (!textBlock) {
        currentStatus = 'rules-only';
        return null;
      }

      const parsed = JSON.parse(textBlock.text);
      currentStatus = 'model';

      return {
        isAsk: parsed.is_ask,
        blocked: parsed.blocked,
        options: parsed.options,
      };
    } catch (err) {
      currentStatus = 'rules-only';
      return null;
    }
  };

  return {
    classify,
    status: () => currentStatus,
  };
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

  return new Anthropic() as any;
}
