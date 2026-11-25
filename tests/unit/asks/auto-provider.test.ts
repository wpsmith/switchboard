// Model settings' default (spec 6.4.1): with no classifier.provider in settings.json, the first that's available of
// Ollama (installed and answering), an OpenAI-compatible gateway (URL and model), Bedrock (a key or an AWS profile),
// else off. Pure: the caller probes.
import { describe, expect, it } from 'vitest';
import { pickProvider, withProvider } from '../../../src/main/asks/auto-provider';

const none = { using: 'none' } as const;
const gw = { baseUrl: 'https://gw.example.com/v1', gatewayModel: 'm' };

describe('pickProvider', () => {
  it('takes Ollama when it answers, saying when it has no model yet', () => {
    expect(pickProvider({ ollama: 'ready', cfg: gw, bedrock: { using: 'key' } })).toEqual({ provider: 'ollama', why: 'Ollama is installed' });
    expect(pickProvider({ ollama: 'no-model', cfg: {}, bedrock: none })).toEqual({ provider: 'ollama', why: 'Ollama is installed, with no model yet' });
  });

  it('then a gateway with a URL and a model, then Bedrock with a key or a profile, else off', () => {
    for (const ollama of [null, 'not-installed', 'not-running'] as const) {
      expect(pickProvider({ ollama, cfg: gw, bedrock: { using: 'key' } })).toEqual({ provider: 'gateway', why: 'an OpenAI-compatible gateway is set up' });
      expect(pickProvider({ ollama, cfg: { baseUrl: 'ftp://x', gatewayModel: 'm' }, bedrock: { using: 'key' } })).toEqual({ provider: 'bedrock', why: 'a Bedrock API key is saved' });
      expect(pickProvider({ ollama, cfg: { baseUrl: gw.baseUrl }, bedrock: { using: 'profile', profile: 'work', fromClaude: true } })).toEqual({
        provider: 'bedrock', why: "the AWS profile work is set in Claude Code's settings.json"
      });
      expect(pickProvider({ ollama, cfg: {}, bedrock: none })).toEqual({ provider: 'off', why: 'no model is set up' });
    }
  });
});

describe('withProvider', () => {
  it('fills in the picked provider only when none is set: an explicit choice always stands', () => {
    const pick = { provider: 'ollama' as const, why: 'Ollama is installed' };
    expect(withProvider({ model: 'q' }, pick)).toEqual({ model: 'q', provider: 'ollama' });
    expect(withProvider({ provider: 'off' }, pick)).toEqual({ provider: 'off' });
    expect(withProvider({ provider: 'bedrock' }, undefined)).toEqual({ provider: 'bedrock' });
  });
});
