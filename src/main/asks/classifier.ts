import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import type { Settings, ClassifyFn } from '../../shared/types';

export const CLASSIFIER_SYSTEM =
  'You classify agent messages to determine if they contain a question or request that needs human input. Return is_ask=true if the message asks for something, blocked=true if it says waiting, and extract any clear options like "X or Y".';

export interface MessagesClient {
  messages: {
    create(params: any): Promise<any>;
  };
}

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

      const response = await client.messages.create(params);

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
