import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import type { Settings, ClassifyFn } from '../../shared/types';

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

function makeClient(cfg: Settings['classifier']): MessagesClient {
  if (cfg.provider === 'bedrock') {
    const awsRegion = cfg.region ?? process.env.AWS_REGION ?? 'us-west-2';
    return new AnthropicBedrockMantle({ awsRegion }) as any;
  }

  if (cfg.provider === 'gateway') {
    return new Anthropic({ baseURL: cfg.baseUrl }) as any;
  }

  return new Anthropic() as any;
}
