import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INSIGHTS_MAX_USES, InsightsRefiner, cacheKey, checkProposals, distinctUses, insightsClient, localOllamaUrl,
  parseRefinement, pickInsightsModel, refine, type DistinctUse, type RawProposal
} from '../../../src/main/claude-settings/model';
import { InsightsDb } from '../../../src/main/claude-settings/insights-db';
import { encodeFolder, scanProject, type ScanResult } from '../../../src/main/claude-settings/scan';
import type { ToolUseRecord } from '../../../src/main/claude-settings/rules';
import type { MessagesClient } from '../../../src/main/asks/classifier';
import { OLLAMA_URL } from '../../../src/main/models/ollama';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { Settings } from '../../../src/shared/types';

const P = '/Users/me/Projects/demo/api-7a';
const ctx = { project: P, home: '/Users/me' };
const RULE = new RegExp(
  JSON.parse(readFileSync(join(__dirname, '../../../resources/schemas/claude-code-settings.json'), 'utf8')).$defs.permissionRule.pattern,
  'u'
);

const bash = (command: string, more: Partial<ToolUseRecord> = {}): ToolUseRecord => ({ tool: 'Bash', command, outcome: 'ran', sessionId: 's0', ts: 1, ...more });
const times = (k: number, command: string) => Array.from({ length: k }, () => bash(command));
const settings = (o: { classifier?: Partial<Settings['classifier']>; model?: string } = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  classifier: { ...DEFAULT_SETTINGS.classifier, ...o.classifier },
  claude: { insights: o.model ? { model: o.model } : {} }
});

/** A stub client that records each request and answers with `reply` (or throws it). */
function stub(reply: string | Error | (() => Promise<string>)) {
  const seen: { params: any; options: any }[] = [];
  const client: MessagesClient = {
    messages: {
      async create(params, options) {
        seen.push({ params, options });
        if (reply instanceof Error) throw reply;
        const text = typeof reply === 'function' ? await reply() : reply;
        return { content: [{ type: 'text', text }] };
      }
    }
  };
  return { client, seen };
}

describe('localOllamaUrl and insightsClient', () => {
  it('honours a loopback override only, and gives tests a dead port', () => {
    expect(localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://127.0.0.1:5555' })).toBe('http://127.0.0.1:5555');
    expect(localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://localhost:5555' })).toBe('http://localhost:5555');
    expect(localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://[::1]:5555' })).toBe('http://[::1]:5555');
    expect(localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://gpu-box:11434' })).toBe(OLLAMA_URL);
    expect(localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'not a url' })).toBe(OLLAMA_URL);
    expect(localOllamaUrl({ SWITCHBOARD_DATA_DIR: '/tmp/x' })).toBe('http://127.0.0.1:9');
    expect(localOllamaUrl({ SWITCHBOARD_DATA_DIR: '/tmp/x', SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://gpu-box:1' })).toBe('http://127.0.0.1:9');
    expect(localOllamaUrl({})).toBe(OLLAMA_URL);
  });

  it('is local only, whatever ask detection uses', () => {
    for (const provider of ['bedrock', 'gateway', 'anthropic'] as const) {
      const s = settings({ classifier: { provider, baseUrl: 'https://gateway.example.com', model: 'claude-haiku-5-5' } });
      expect(new URL((insightsClient() as any).baseURL).hostname).toBe('127.0.0.1');
      expect((insightsClient(OLLAMA_URL) as any).baseURL).toBe(OLLAMA_URL);
      expect(pickInsightsModel(s, ['qwen3:latest'])).toBe('qwen3');
    }
  });
});

describe('pickInsightsModel', () => {
  const local = { provider: 'ollama' as const, model: 'qwen3.6:35b-a3b-q4_K_M' };
  it('takes the setting, then the local ask-detection model, then qwen3, else none', () => {
    expect(pickInsightsModel(settings({ model: 'gemma3:4b', classifier: local }), ['qwen3:latest'])).toBe('gemma3:4b');
    expect(pickInsightsModel(settings({ classifier: local }), ['qwen3:latest', 'qwen3.6:35b-a3b-q4_K_M'])).toBe('qwen3.6:35b-a3b-q4_K_M');
    expect(pickInsightsModel(settings({ classifier: local }), ['qwen3:latest'])).toBe('qwen3');
    expect(pickInsightsModel(settings({ classifier: { provider: 'bedrock', model: 'qwen3.6:35b-a3b-q4_K_M' } }), ['qwen3.6:35b-a3b-q4_K_M'])).toBeNull();
    expect(pickInsightsModel(settings(), [])).toBeNull();
    expect(pickInsightsModel(settings({ model: '  ' }), [])).toBeNull();
  });
});

describe('distinctUses', () => {
  it('counts ran, prompt-worthy uses, most frequent first, at most 300', () => {
    const uses = Array.from({ length: 400 }, (_, i) => times(i % 7 === 0 ? 3 : 1, `cmd-${i}`)).flat();
    const d = distinctUses(uses, ctx);
    expect(d).toHaveLength(INSIGHTS_MAX_USES);
    expect(d[0]).toEqual({ tool: 'Bash', value: 'cmd-0', count: 3 });
    expect(d.slice(0, 58).every((x) => x.count === 3)).toBe(true);
    expect(d.slice(58).every((x) => x.count === 1)).toBe(true);
  });

  it('leaves out rejected, unknown and project reads; paths are relative inside the project', () => {
    const d = distinctUses(
      [
        bash('npm publish', { outcome: 'rejected' }),
        bash('make', { outcome: 'unknown' }),
        { tool: 'Read', path: `${P}/src/a.ts`, outcome: 'ran', sessionId: 's', ts: 1 },
        { tool: 'Read', path: '/etc/hosts', outcome: 'ran', sessionId: 's', ts: 1 },
        { tool: 'Edit', path: `${P}/src/a.ts`, outcome: 'ran', sessionId: 's', ts: 1 },
        { tool: 'WebFetch', domain: 'example.com', outcome: 'ran', sessionId: 's', ts: 1 }
      ],
      ctx
    );
    expect(d).toEqual([
      { tool: 'Read', value: '/etc/hosts', count: 1 },
      { tool: 'Edit', value: 'src/a.ts', count: 1 },
      { tool: 'WebFetch', value: 'example.com', count: 1 }
    ]);
  });
});

describe('parseRefinement', () => {
  it('reads a reply wrapped in <think> and a code fence', () => {
    const body = { proposals: [{ rule: 'Bash(npm test:*)', covers: [0], risk: 'medium', what: 'Runs tests.' }], summary: 'Mostly tests.' };
    const text = `<think>{"proposals": "not this"}</think>Here you go:\n\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\``;
    expect(parseRefinement(text)).toEqual(body);
  });
  it('gives null with no proposals list, and cuts the summary', () => {
    expect(parseRefinement('{"rules": []}')).toBeNull();
    expect(parseRefinement('no json')).toBeNull();
    expect(parseRefinement(JSON.stringify({ proposals: [null, 3], summary: 'x'.repeat(500) }))).toEqual({ proposals: [], summary: 'x'.repeat(140) });
  });
});

describe('parseRefinement, on what qwen3:0.6b really sends (seen on the int-model container)', () => {
  const r = (rule: string, i: number) => `{"rule":"${rule}","covers":[${i}],"risk":"low","what":"x"}`;
  it('an outer object that never closes: each whole rule object on its own', () => {
    const text = '```json\n{"proposals":[' + r('Bash(npm test:*)', 0) + ',\n' + r('Bash(git status)', 2) + ']\n```';
    expect(parseRefinement(text)?.proposals.map((p) => p.rule)).toEqual(['Bash(npm test:*)', 'Bash(git status)']);
  });
  it('a raw tab inside one string, or a stray character after one: the other rules still come through', () => {
    const tab = '{"proposals":[' + r('Bash(npm test:*)', 0) + ',{"rule":"Bash\tgit status","covers":[2],"risk":"low","what":"x"}],"summary":"s"}';
    expect(parseRefinement(tab)?.proposals.map((p) => p.rule)).toEqual(['Bash(npm test:*)']);
    const stray = '{"proposals":[' + r('Bash(npm test:*)', 0) + ',{"rule":"Bash(git status)","covers":[2],"risk":"low","what":"Exactly";"},' + r('Bash(ls -la)', 3) + '],"summary":"s"}';
    expect(parseRefinement(stray)?.proposals.map((p) => p.rule)).toEqual(['Bash(npm test:*)', 'Bash(ls -la)']);
  });
});

describe('checkProposals (Review Focus 5)', () => {
  // 0: npm test ×3, 1: npm run lint ×2, then a rejected npm publish
  const uses = [...times(3, 'npm test'), ...times(2, 'npm run lint'), bash('npm publish', { outcome: 'rejected' })];
  const distinct = distinctUses(uses, ctx);
  const check = (raw: Partial<RawProposal>[], managedDeny: string[] = []) =>
    checkProposals(raw.map((r) => ({ rule: undefined, covers: [], risk: undefined, what: undefined, ...r })), { distinct, uses, managedDeny, rulePattern: RULE, ctx });
  const model = (raw: Partial<RawProposal>[], managedDeny: string[] = []) => check(raw, managedDeny).filter((p) => p.what !== undefined && p.risk !== undefined);
  const rules = (raw: Partial<RawProposal>[], managedDeny?: string[]) => model(raw, managedDeny).map((p) => p.rule);

  it('has the distinct list it expects', () => {
    expect(distinct).toEqual([{ tool: 'Bash', value: 'npm test', count: 3 }, { tool: 'Bash', value: 'npm run lint', count: 2 }]);
  });
  it('drops a rule that matches a rejected use', () => {
    expect(rules([{ rule: 'Bash(npm:*)', covers: [0, 1] }])).toEqual([]);
  });
  it('drops rules on the never-suggested list', () => {
    expect(rules([{ rule: 'Bash(*)', covers: [0, 1] }, { rule: 'Bash', covers: [0] }, { rule: 'Bash( *)', covers: [0] }])).toEqual([]);
  });
  it('keeps only the claims a rule really matches', () => {
    const [p] = model([{ rule: 'Bash(npm test:*)', covers: [0, 1, 1, 99, -1, 'x', 0.5] }]);
    expect(p.rule).toBe('Bash(npm test:*)');
    expect(p.covers).toEqual([0, 1, 2]); // the three npm test uses, not npm run lint
  });
  it('drops a rule left with no claims', () => {
    expect(rules([{ rule: 'Bash(git push:*)', covers: [0] }, { rule: 'Bash(npm run lint)', covers: 'all' }])).toEqual([]);
  });
  it('drops a rule that fails the rule pattern, or is not a string or a rule', () => {
    expect(rules([{ rule: 'Bash(echo $(date))', covers: [0] }, { rule: 42, covers: [0] }, { rule: 'not a rule!', covers: [0] }])).toEqual([]);
  });
  it('still checks syntax with no schema', () => {
    const p = checkProposals([{ rule: 'Bash(npm test', covers: [0], risk: 'low', what: '' }], { distinct, uses, managedDeny: [], rulePattern: null, ctx });
    expect(p.map((x) => x.rule)).not.toContain('Bash(npm test');
  });
  it('raises a risk below the floor, and keeps one above it', () => {
    const u = [...times(2, 'curl https://example.com'), ...times(2, 'npm test')];
    const d = distinctUses(u, ctx);
    const out = checkProposals(
      [
        { rule: 'Bash(curl:*)', covers: [0], risk: 'low', what: 'Fetches.' },
        { rule: 'Bash(npm test:*)', covers: [1], risk: 'high', what: 'Tests.' },
        { rule: 'Bash(npm test)', covers: [1], risk: 'none', what: 'Tests.' }
      ],
      { distinct: d, uses: u, managedDeny: [], rulePattern: RULE, ctx }
    );
    expect(out.slice(0, 3).map((p) => [p.rule, p.risk])).toEqual([['Bash(curl:*)', 'high'], ['Bash(npm test:*)', 'high'], ['Bash(npm test)', 'low']]);
  });
  it('drops a rule overlapping a managed deny, either way', () => {
    expect(rules([{ rule: 'Bash(npm run:*)', covers: [1] }], ['Bash(npm:*)'])).toEqual([]);
    expect(rules([{ rule: 'Bash(npm run:*)', covers: [1] }], ['Bash(npm run lint --fix)'])).toEqual([]);
    expect(rules([{ rule: 'Bash(npm run:*)', covers: [1] }], ['Bash(git:*)'])).toEqual(['Bash(npm run:*)']);
  });
  it('drops a path rule overlapping a managed deny written for the project root', () => {
    const u: ToolUseRecord[] = [{ tool: 'Edit', path: `${P}/src/a.ts`, outcome: 'ran', sessionId: 's', ts: 1 }];
    const d = distinctUses(u, ctx);
    const out = checkProposals([{ rule: 'Edit(src/**)', covers: [0], risk: 'low', what: 'x' }], { distinct: d, uses: u, managedDeny: [`Edit(/${P}/src/**)`], rulePattern: RULE, ctx });
    expect(out.map((p) => p.what)).not.toContain('x');
    // Neither rule's text covers the other, but the deny reaches a use the rule takes.
    const any = checkProposals([{ rule: 'Edit(src/**)', covers: [0], risk: 'low', what: 'x' }], { distinct: d, uses: u, managedDeny: ['Edit(*.ts)'], rulePattern: RULE, ctx });
    expect(any.map((p) => p.what)).not.toContain('x');
    const other = checkProposals([{ rule: 'Edit(src/**)', covers: [0], risk: 'low', what: 'x' }], { distinct: d, uses: u, managedDeny: ['Edit(*.md)'], rulePattern: RULE, ctx });
    expect(other.map((p) => p.what)).toContain('x');
  });
  it('cuts what to 140 and passes markup through as text', () => {
    const [a] = model([{ rule: 'Bash(npm test:*)', covers: [0], what: 'w'.repeat(500) }]);
    expect(a.what).toBe('w'.repeat(140));
    const [b] = model([{ rule: 'Bash(npm test:*)', covers: [0], what: '<img src=x>' }]);
    expect(b.what).toBe('<img src=x>');
    const [c] = model([{ rule: 'Bash(npm test:*)', covers: [0], what: 7 }]);
    expect(c.what).toBe('Lets Claude run any command starting with npm test.');
  });
  it('prefix-groups what the model left out, and never the rejected use', () => {
    const out = check([{ rule: 'Bash(npm test:*)', covers: [0] }]);
    expect(out.map((p) => [p.rule, p.covers])).toEqual([['Bash(npm test:*)', [0, 1, 2]], ['Bash(npm run:*)', [3, 4]]]);
  });
  it('prefix-groups uses past the first 300 distinct ones', () => {
    const many = Array.from({ length: 301 }, (_, i) => bash(`tool-${i}`));
    const out = checkProposals([], { distinct: distinctUses(many, ctx), uses: many, managedDeny: [], rulePattern: RULE, ctx });
    expect(out.find((p) => p.rule === 'Bash(tool-300:*)')?.covers).toEqual([300]);
  });
});

describe('refine', () => {
  const distinct: DistinctUse[] = [{ tool: 'Bash', value: 'npm test', count: 3 }];
  it('sends only the distinct list, with thinking off, under a timer', async () => {
    const { client, seen } = stub('{"proposals":[]}');
    await expect(refine({ client, model: 'qwen3', distinct })).resolves.toEqual({ proposals: [] });
    expect(seen).toHaveLength(1);
    const p = seen[0].params;
    expect(p.model).toBe('qwen3');
    expect(p.max_tokens).toBe(4096);
    expect(p.thinking).toEqual({ type: 'disabled' });
    expect(p.temperature).toBe(0); // the same reply each time; Ollama's Anthropic endpoint takes no seed
    expect(p.messages).toHaveLength(1);
    expect(JSON.parse(p.messages[0].content)).toEqual(distinct);
    expect(p.system).toContain('Bash(npm:*)');
    expect(seen[0].options.signal).toBeInstanceOf(AbortSignal);
  });
  it('rejects a reply without proposals, and a failed call', async () => {
    await expect(refine({ client: stub('sorry').client, model: 'm', distinct })).rejects.toThrow();
    await expect(refine({ client: stub(new Error('down')).client, model: 'm', distinct })).rejects.toThrow('down');
  });
  it('asks once more when a reply does not parse, within the one timer', async () => {
    const replies = ['{"proposals":[{"rule":"Bash(x)",', '{"proposals":[{"rule":"Bash(npm test:*)","covers":[0]}]}'];
    const { client, seen } = stub(async () => replies.shift()!);
    await expect(refine({ client, model: 'm', distinct })).resolves.toEqual({ proposals: [{ rule: 'Bash(npm test:*)', covers: [0], risk: undefined, what: undefined }] });
    expect(seen).toHaveLength(2);
    expect(seen[1].options.signal).toBe(seen[0].options.signal);
    expect(seen[1].params.temperature).toBeGreaterThan(0); // at 0 the same input gives the same reply
  });
  it('two replies that do not parse: it rejects after the second', async () => {
    const { client, seen } = stub('sorry, no json');
    await expect(refine({ client, model: 'm', distinct })).rejects.toThrow('the model gave no proposals');
    expect(seen).toHaveLength(2);
  });
  it('stops on the caller signal', async () => {
    const ac = new AbortController();
    const p = refine({ client: stub(() => new Promise(() => {})).client, model: 'm', distinct, signal: ac.signal });
    ac.abort(new Error('closed'));
    await expect(p).rejects.toThrow('closed');
  });
});

describe('cacheKey', () => {
  it('changes with the model or any file, not their order', () => {
    const a = { path: '/t/a.jsonl', size: 10, mtimeMs: 1 }, b = { path: '/t/b.jsonl', size: 5, mtimeMs: 2 };
    expect(cacheKey('qwen3', [a, b])).toBe(cacheKey('qwen3', [b, a]));
    expect(cacheKey('qwen3', [a, b])).not.toBe(cacheKey('gemma3', [a, b]));
    expect(cacheKey('qwen3', [a, b])).not.toBe(cacheKey('qwen3', [a, { ...b, size: 6 }]));
    expect(cacheKey('qwen3', [a])).not.toBe(cacheKey('qwen3', [a, b]));
  });
});

describe('InsightsRefiner', () => {
  let tmp: string, db: InsightsDb;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'sb-model-'));
    db = new InsightsDb(join(tmp, 'insights.db'));
  });
  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const scan = (uses: ToolUseRecord[], size = 100): ScanResult => ({ uses, files: [{ path: '/t/s.jsonl', size, mtimeMs: 1 }], oldest: 1, sessions: 1 });
  const checks = { managedDeny: [], rulePattern: RULE, ctx };
  const REPLY = JSON.stringify({
    proposals: [
      { rule: 'Bash(npm test:*)', covers: [0], risk: 'low', what: 'Runs the tests.' },
      { rule: 'Bash(*)', covers: [0, 1], risk: 'low', what: 'Everything.' }
    ],
    summary: 'Mostly tests.'
  });
  const make = (client: MessagesClient, o: { available?: string[]; settings?: Settings; onRefined?: (p: string) => void } = {}) =>
    new InsightsRefiner({ db, client: () => client, available: async () => o.available ?? ['qwen3:latest'], settings: () => o.settings ?? settings(), onRefined: o.onRefined ?? (() => {}) });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('with no model, does nothing', async () => {
    const { client, seen } = stub(REPLY);
    const r = make(client, { available: [] });
    expect(await r.proposals(P, scan(times(2, 'npm test')), checks)).toEqual({ model: null, refining: false, proposals: null });
    const down = new InsightsRefiner({ db, client: () => client, available: () => Promise.reject(new Error('down')), settings: () => settings(), onRefined: () => {} });
    expect((await down.proposals(P, scan(times(2, 'npm test')), checks)).model).toBeNull();
    expect(seen).toHaveLength(0);
  });

  it('starts one refine for two quick calls, caches only rules, then serves the checked cache', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { client, seen } = stub(async () => (await gate, REPLY));
    const refined: string[] = [];
    const r = make(client, { onRefined: (p) => refined.push(p) });
    const s = scan([...times(3, 'npm test'), ...times(2, 'git status')]);
    expect(await r.proposals(P, s, checks)).toEqual({ model: 'qwen3', refining: true, proposals: null });
    expect(await r.proposals(P, s, checks)).toEqual({ model: 'qwen3', refining: true, proposals: null });
    release();
    await settle();
    await settle();
    expect(seen).toHaveLength(1);
    expect(refined).toEqual([P]);

    const cached = db.cached(P)!;
    expect(cached.key).toBe(cacheKey('qwen3', s.files));
    expect(cached.value).toEqual({ model: 'qwen3', rules: [{ rule: 'Bash(npm test:*)', list: 'allow', risk: 'medium', what: 'Runs the tests.' }], summary: 'Mostly tests.' });
    expect(JSON.stringify(cached)).not.toMatch(/"command"|git status/);

    const out = await r.proposals(P, s, checks);
    expect(out.model).toBe('qwen3');
    expect(out.refining).toBe(false);
    expect(out.summary).toBe('Mostly tests.');
    expect(out.proposals!.map((p) => [p.rule, p.covers, p.risk])).toEqual([['Bash(npm test:*)', [0, 1, 2], 'medium'], ['Bash(git status:*)', [3, 4], undefined]]);
    expect(seen).toHaveLength(1);
  });

  it('never trusts the cache: a cached rule that now matches a rejected use is dropped', async () => {
    const s = scan([...times(3, 'npm test'), bash('npm test --publish', { outcome: 'rejected' })]);
    db.setCached(P, cacheKey('qwen3', s.files), { model: 'qwen3', rules: [{ rule: 'Bash(npm test:*)', list: 'allow', risk: 'low', what: 'x' }] });
    const out = await make(stub(REPLY).client).proposals(P, s, checks);
    expect(out.proposals!.map((p) => p.what)).not.toContain('x');
  });

  it('re-checks the cached summary, not just the rules', async () => {
    const s = scan(times(3, 'npm test'));
    const key = cacheKey('qwen3', s.files);
    db.setCached(P, key, { model: 'qwen3', rules: [{ rule: 'Bash(npm test:*)', list: 'allow', risk: 'low', what: 'x' }], summary: 'y'.repeat(500) });
    expect((await make(stub(REPLY).client).proposals(P, s, checks)).summary).toBe('y'.repeat(140));
    db.setCached(P, key, { model: 'qwen3', rules: [], summary: 42 as unknown as string });
    expect(await make(stub(REPLY).client).proposals(P, s, checks)).not.toHaveProperty('summary');
  });

  it("doesn't hold the panel on a slow model list: no model at once, then one refined event when the list comes", async () => {
    let answer!: (l: string[]) => void;
    const list = new Promise<string[]>((r) => (answer = r));
    const refined: string[] = [];
    const r = new InsightsRefiner({ db, client: () => stub(REPLY).client, available: () => list, settings: () => settings(), onRefined: (p) => refined.push(p) });
    const s = scan(times(2, 'npm test'));
    const t = Date.now();
    expect(await r.proposals(P, s, checks)).toEqual({ model: null, refining: false, proposals: null });
    expect(await r.proposals(P, s, checks)).toEqual({ model: null, refining: false, proposals: null });
    expect(Date.now() - t).toBeLessThan(1_000);
    answer(['qwen3:latest']);
    await settle();
    await settle();
    expect(refined).toEqual([P]);
    expect(await r.proposals(P, s, checks)).toMatchObject({ model: 'qwen3', refining: true });
  });

  it('a model named in the settings never waits for the list', async () => {
    const r = new InsightsRefiner({ db, client: () => stub(REPLY).client, available: () => new Promise(() => {}), settings: () => settings({ model: 'gemma3:4b' }), onRefined: () => {} });
    const t = Date.now();
    expect(await r.proposals(P, scan(times(2, 'npm test')), checks)).toMatchObject({ model: 'gemma3:4b', refining: true });
    expect(Date.now() - t).toBeLessThan(100);
  });

  it('asks Ollama for its models once, not on every recompute', async () => {
    let asked = 0;
    const r = new InsightsRefiner({ db, client: () => stub(REPLY).client, available: async () => (asked++, ['qwen3:latest']), settings: () => settings(), onRefined: () => {} });
    await Promise.all([r.proposals(P, scan([]), checks), r.proposals(P, scan([]), checks)]);
    await r.proposals(P, scan([]), checks);
    expect(asked).toBe(1);
  });

  it('a throwing onRefined is not an unhandled rejection', async () => {
    const seen: unknown[] = [];
    const on = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', on);
    try {
      const r = make(stub(REPLY).client, { onRefined: () => { throw new Error('window gone'); } });
      await r.proposals(P, scan(times(2, 'npm test')), checks);
      await new Promise((res) => setTimeout(res, 20));
      expect(seen).toEqual([]);
      expect(db.cached(P)).not.toBeNull();
    } finally {
      process.off('unhandledRejection', on);
    }
  });

  it('a model that never gives parsable JSON: no throw, nothing cached, and the deterministic grouping stands', async () => {
    const { client, seen } = stub('```json\n{"proposals": oops');
    const r = make(client);
    const s = scan(times(2, 'npm test'));
    expect(await r.proposals(P, s, checks)).toEqual({ model: 'qwen3', refining: true, proposals: null });
    await settle();
    await settle();
    expect(seen).toHaveLength(2);
    expect(db.cached(P)).toBeNull();
    expect(await r.proposals(P, s, checks)).toEqual({ model: 'qwen3', refining: false, proposals: null }); // getInsights then prefix-groups
  });

  it('a stale key refines again', async () => {
    const { client, seen } = stub(REPLY);
    const r = make(client);
    db.setCached(P, cacheKey('qwen3', scan([], 50).files), { model: 'qwen3', rules: [] });
    expect((await r.proposals(P, scan(times(2, 'npm test')), checks)).refining).toBe(true);
    await settle();
    expect(seen).toHaveLength(1);
  });

  it('a rejecting client stores nothing, and is not asked again at once', async () => {
    const { client, seen } = stub(new Error('connection refused'));
    const refined: string[] = [];
    const r = make(client, { onRefined: (p) => refined.push(p) });
    const s = scan(times(2, 'npm test'));
    await r.proposals(P, s, checks);
    await settle();
    expect(db.cached(P)).toBeNull();
    expect(refined).toEqual([]);
    expect(await r.proposals(P, s, checks)).toEqual({ model: 'qwen3', refining: false, proposals: null });
    expect(seen).toHaveLength(1);
  });

  it('sends nothing from settings files or MCP configs', async () => {
    const project = join(tmp, 'api-7a');
    mkdirSync(join(project, '.claude'), { recursive: true });
    writeFileSync(join(project, '.claude', 'settings.local.json'), JSON.stringify({ env: { TOKEN: 's3cret' }, permissions: { allow: [] } }));
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'db-server', env: { KEY: 's3cret' } } } }));
    const dir = join(tmp, 'projects', encodeFolder(project));
    mkdirSync(dir, { recursive: true });
    const line = (o: object) => JSON.stringify({ sessionId: 's1', cwd: project, timestamp: '2026-11-20T12:00:00.000Z', ...o });
    writeFileSync(
      join(dir, 's1.jsonl'),
      [
        line({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
        line({ type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
      ].join('\n')
    );
    const s = await scanProject({ projectsDir: join(tmp, 'projects'), folder: project, home: tmp });
    expect(s.uses).toHaveLength(1);
    const { client, seen } = stub(REPLY);
    await make(client).proposals(project, s, { managedDeny: [], rulePattern: RULE, ctx: { project, home: tmp } });
    await settle();
    expect(seen).toHaveLength(1);
    const body = JSON.stringify(seen[0].params);
    expect(body).not.toContain('s3cret');
    expect(body).not.toContain('mcpServers');
    expect(JSON.parse(seen[0].params.messages[0].content)).toEqual([{ tool: 'Bash', value: 'npm test', count: 1 }]);
  });
});
