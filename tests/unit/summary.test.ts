// Summarize (main spec, "Summarize"): the prompt and its trimming, which provider setups can summarize, the per-session
// cache and the one-line reasons. MOCK: a stub `generate` stands in for the model (the model boundary); the real Ollama
// path is tests/integration/summary-ollama.int.test.ts.
import { describe, expect, it, vi } from 'vitest';
import { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import type { Settings, ThreadItem } from '../../src/shared/types';
import { summaryBlocked } from '../../src/shared/summary';
import { Summaries, summaryError, summaryPrompt, SUMMARY_SYSTEM } from '../../src/main/summary';
import { createClassifier, Timeout } from '../../src/main/asks/classifier';

let n = 0;
const item = (kind: ThreadItem['kind'], text: string, ts = ++n): ThreadItem => ({ id: `i${ts}`, sessionId: 's1', kind, ts, text });

describe('summaryPrompt', () => {
  it('has user and agent messages and tool names, oldest first, and no receipts, gaps or reviews', () => {
    const items = [item('user', 'Fix the login bug'), item('tools', 'Ran 2 tools: Read, Edit'), item('receipt', 'Typed into tmux'), item('gap', '…'), item('agent', 'Fixed it.')];
    const p = summaryPrompt(items, 2, 10_000);
    expect(p.prompt).toBe('The transcript, oldest first:\n\nUser: Fix the login bug\n\nTools: Ran 2 tools: Read, Edit\n\nAgent: Fixed it.');
    expect(p).toMatchObject({ count: 2, omitted: 0, lastTs: items[4]!.ts });
  });

  it('keeps the newest messages that fit the budget, and says how many older ones are left out', () => {
    const items = Array.from({ length: 10 }, (_, i) => item(i % 2 ? 'agent' : 'user', `message ${i} ${'x'.repeat(80)}`));
    const p = summaryPrompt(items, 25, 300); // 15 more messages are older than the items read
    expect(p.count).toBe(3);
    expect(p.omitted).toBe(22);
    expect(p.prompt.startsWith('The 22 older messages are left out.')).toBe(true);
    expect(p.prompt).toContain('message 9');
    expect(p.prompt).not.toContain('message 6');
    expect(p.prompt.indexOf('message 7')).toBeLessThan(p.prompt.indexOf('message 9'));
  });

  it('cuts one long message short rather than sending nothing, and the newest always goes', () => {
    const p = summaryPrompt([item('user', 'old'), item('agent', 'y'.repeat(5_000))], 2, 100);
    expect(p.count).toBe(1);
    expect(p.prompt).toContain('…[cut]');
    expect(p.prompt).not.toContain('y'.repeat(2_001));
  });

  it('counts no messages in a thread of tool lines alone', () => {
    expect(summaryPrompt([item('tools', 'Ran 1 tool: Bash')], 0, 1_000).count).toBe(0);
  });
});

describe('summaryBlocked', () => {
  const c = (o: Settings['classifier']) => o;
  it('is null for a usable setup', () => {
    expect(summaryBlocked(c({ provider: 'bedrock' }))).toBeNull();
    expect(summaryBlocked(c({ provider: 'ollama', model: 'qwen3' }), { state: 'ready' })).toBeNull();
    expect(summaryBlocked(c({ provider: 'gateway', baseUrl: 'https://gw.example/v1', gatewayModel: 'm' }))).toBeNull();
  });
  it('says why, and where to set it up', () => {
    expect(summaryBlocked(c({}))).toBe('No model is set up: Settings > Model settings');
    expect(summaryBlocked(c({ provider: 'off' }))).toBe('No model is set up: Settings > Model settings');
    expect(summaryBlocked(c({ provider: 'anthropic' }))).toMatch(/Anthropic API isn't available yet/);
    expect(summaryBlocked(c({ provider: 'ollama' }))).toBe('No Ollama model is chosen: Settings > Model settings');
    expect(summaryBlocked(c({ provider: 'ollama', model: 'qwen3' }), { state: 'not-running' })).toBe("Ollama isn't running");
    expect(summaryBlocked(c({ provider: 'ollama', model: 'qwen3' }), { state: 'not-installed' })).toMatch(/Ollama isn't installed/);
    expect(summaryBlocked(c({ provider: 'gateway', gatewayModel: 'm' }))).toMatch(/gateway needs a URL and a model/);
  });
  it('takes summary.model in place of the provider model', () => {
    expect(summaryBlocked(c({ provider: 'ollama' }), undefined, 'llama3')).toBeNull();
    expect(summaryBlocked(c({ provider: 'gateway', baseUrl: 'https://gw.example' }), undefined, 'm')).toBeNull();
  });
});

describe('Summaries', () => {
  const items = [item('user', 'Add dark mode'), item('agent', 'Added it; tests pass.')];
  const make = (cfg: Settings['classifier'], generate = vi.fn(async () => '**Doing**\n- dark mode'), model?: string) =>
    ({ s: new Summaries({ thread: () => ({ items, total: 2 }), cfg: () => cfg, model: () => model, generate, now: () => 1_000 }), generate });

  it('asks the model with the system prompt and the transcript, and keeps the result per session', async () => {
    const { s, generate } = make({ provider: 'bedrock' });
    const r = await s.summarize('s1');
    expect(r).toEqual({ ok: true, text: '**Doing**\n- dark mode', at: 1_000, count: 2, omitted: 0, lastTs: items[1]!.ts });
    expect(generate).toHaveBeenCalledWith(SUMMARY_SYSTEM, expect.stringContaining('User: Add dark mode'), { maxTokens: 700, timeoutMs: 60_000, model: undefined });
    expect(await s.summarize('s1')).toBe(r); // the cache
    expect(generate).toHaveBeenCalledTimes(1);
    await s.summarize('s1', true); // Refresh
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('runs once for two calls at the same time', async () => {
    let done!: (t: string) => void;
    const { s, generate } = make({ provider: 'bedrock' }, vi.fn(() => new Promise<string>((r) => (done = r))));
    const a = s.summarize('s1', true), b = s.summarize('s1', true);
    done('ok');
    expect(await a).toEqual(await b);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("doesn't call the model when no provider can, and says why", async () => {
    const { s, generate } = make({ provider: 'off' });
    expect(await s.summarize('s1')).toEqual({ ok: false, reason: 'No model is set up: Settings > Model settings' });
    expect(generate).not.toHaveBeenCalled();
  });

  it('gives Ollama longer, and asks summary.model when set', async () => {
    const { s, generate } = make({ provider: 'ollama', model: 'qwen3' }, undefined, 'llama3');
    await s.summarize('s1');
    expect(generate).toHaveBeenCalledWith(SUMMARY_SYSTEM, expect.any(String), { maxTokens: 700, timeoutMs: 120_000, model: 'llama3' });
  });

  it("turns a failure into one line, and doesn't keep it", async () => {
    const generate = vi.fn().mockRejectedValueOnce(new Timeout('The model took longer than 60 s')).mockResolvedValue('fine');
    const { s } = make({ provider: 'bedrock' }, generate);
    expect(await s.summarize('s1')).toEqual({ ok: false, reason: 'The model took longer than 60 s: try Refresh, or a faster model in Settings > Model settings' });
    expect(await s.summarize('s1')).toMatchObject({ ok: true, text: 'fine' });
  });
});

describe('summaryError', () => {
  it("says Ollama isn't running when it can't be reached", () => {
    expect(summaryError(new APIConnectionError({ message: 'Connection error.' }), { provider: 'ollama', model: 'qwen3' }, undefined)).toBe("Ollama isn't running");
  });
  it('names a model the provider does not have', () => {
    const e = APIError.generate(404, { error: { type: 'not_found_error', message: 'model "nope" not found' } }, undefined, new Headers());
    expect(summaryError(e, { provider: 'ollama', model: 'nope' }, undefined)).toBe("The model nope isn't available: Settings > Model settings");
  });
  it('keeps only the first line of anything else, cut to 160 characters', () => {
    const r = summaryError(new Error(`${'z'.repeat(300)}\nsecond line`), { provider: 'gateway' }, undefined);
    expect(r).toHaveLength(158);
    expect(r).not.toContain('second');
  });
});

describe("the classifier's generate: which model it asks", () => {
  const reply = { content: [{ type: 'text', text: '<think>hmm</think> **Doing** it' }], stop_reason: 'end_turn' };
  const o = { maxTokens: 700, timeoutMs: 5_000 };

  it("asks Ollama's model with thinking off and keep_alive, and drops a <think> block", async () => {
    const create = vi.fn().mockResolvedValue(reply);
    const k = createClassifier({ provider: 'ollama', model: 'qwen3', keepAlive: '2h' }, { client: { messages: { create } }, log: () => {} });
    expect(await k.generate('sys', 'prompt', o)).toBe('**Doing** it');
    expect(create.mock.calls[0]![0]).toEqual({
      model: 'qwen3', max_tokens: 700, system: 'sys', messages: [{ role: 'user', content: 'prompt' }], thinking: { type: 'disabled' }, keep_alive: '2h'
    });
  });

  it("asks the gateway's model, or summary.model in its place", async () => {
    const create = vi.fn().mockResolvedValue(reply);
    const k = createClassifier({ provider: 'gateway', baseUrl: 'https://gw.example/v1', gatewayModel: 'gw-m' }, { client: { messages: { create } }, log: () => {} });
    await k.generate('sys', 'p', o);
    await k.generate('sys', 'p', { ...o, model: 'other' });
    expect(create.mock.calls.map((c) => c[0].model)).toEqual(['gw-m', 'other']);
    expect(create.mock.calls[0]![0].thinking).toBeUndefined();
  });

  it('asks Haiku 5.5 on Bedrock, and Haiku 4.5 when the account has no 5.5', async () => {
    const missing = APIError.generate(404, { error: { type: 'not_found_error', message: 'model does not exist' } }, undefined, new Headers());
    const create = vi.fn().mockRejectedValueOnce(missing).mockResolvedValue(reply);
    const k = createClassifier({ provider: 'bedrock' }, { client: { messages: { create } }, log: () => {} });
    await k.generate('sys', 'p', o);
    expect(create.mock.calls.map((c) => c[0].model)).toEqual(['anthropic.claude-haiku-5-5', 'anthropic.claude-haiku-4-5']);
  });

  it('throws on a refusal, an empty reply, and a timeout, and holds none of it against ask detection', async () => {
    const create = vi.fn()
      .mockResolvedValueOnce({ content: [], stop_reason: 'refusal' })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: '  ' }], stop_reason: 'end_turn' })
      .mockReturnValueOnce(new Promise(() => {}));
    const k = createClassifier({ provider: 'bedrock' }, { client: { messages: { create } }, log: () => {} });
    await expect(k.generate('s', 'p', o)).rejects.toThrow('declined');
    await expect(k.generate('s', 'p', o)).rejects.toThrow('no text');
    await expect(k.generate('s', 'p', { ...o, timeoutMs: 20 })).rejects.toBeInstanceOf(Timeout);
    expect(k.status()).toBe('model');
  });
});
