// The insights model against a real Ollama (spec 5.10, plan Task 11): ollama/ollama in Testcontainers, pinned to a
// release tag, with qwen3:0.6b pulled inside it. The models live in a named Docker volume, so only the first run
// downloads them. The uses are synthetic; no transcript or settings file is read.
// MOCK: when the pinned image isn't in Docker's cache (Docker Hub unreachable), a node:http stub on 127.0.0.1 stands in,
// serving Ollama's /api/version, /api/tags and Anthropic-style /v1/messages with a fixed reply that includes rules
// the checks must drop. It says so on the console. The real SDK still makes the HTTP calls.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import {
  InsightsRefiner, checkProposals, distinctUses, insightsClient, localOllamaUrl, refine
} from '../../src/main/claude-settings/model';
import { InsightsDb } from '../../src/main/claude-settings/insights-db';
import { ruleMatches, type ToolUseRecord } from '../../src/main/claude-settings/rules';
import type { ScanResult } from '../../src/main/claude-settings/scan';
import { ollamaSetup } from '../../src/main/models/ollama';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';

const IMAGE = 'ollama/ollama:0.40.17'; // the newest release on 2026-11-22; never `latest`
const MODEL = 'qwen3:0.6b';
const P = '/Users/me/Projects/demo/api-7a';
const ctx = { project: P, home: '/Users/me' };
const RULE = new RegExp(JSON.parse(readFileSync(join(__dirname, '../../resources/schemas/claude-code-settings.json'), 'utf8')).$defs.permissionRule.pattern, 'u');

const bash = (command: string, k: number): ToolUseRecord[] =>
  Array.from({ length: k }, (_, i) => ({ tool: 'Bash', command, outcome: 'ran' as const, sessionId: `s${i % 3}`, ts: 1 }));
// 20 that ran, and one rejected npm publish, so a too-wide Bash(npm:*) must be dropped.
const USES: ToolUseRecord[] = [
  ...bash('npm test', 8), ...bash('npm run lint', 5), ...bash('git status', 4), ...bash('ls -la', 3),
  { tool: 'Bash', command: 'npm publish', outcome: 'rejected', sessionId: 's0', ts: 1 }
];
const scan = (size: number): ScanResult => ({ uses: USES, files: [{ path: '/t/s1.jsonl', size, mtimeMs: 1 }], oldest: 1, sessions: 3 });
const checks = { managedDeny: [], rulePattern: RULE, ctx };

/** What the stub's "model" says: two good rules, one too wide, one never offered, one bad pattern, one false claim. */
const STUB_REPLY = JSON.stringify({
  proposals: [
    { rule: 'Bash(npm test:*)', covers: [0], risk: 'low', what: 'Runs the tests.' },
    { rule: 'Bash(git status)', covers: [2], risk: 'low', what: 'Shows the working tree.' },
    { rule: 'Bash(npm:*)', covers: [0, 1], risk: 'low', what: 'Any npm command.' },
    { rule: 'Bash(*)', covers: [0, 1, 2, 3], risk: 'low', what: 'Anything.' },
    { rule: 'Bash(echo $(date))', covers: [3], risk: 'low', what: 'x' },
    { rule: 'Bash(ls:*)', covers: [0], risk: 'low', what: 'Lists.' }
  ],
  summary: 'Mostly tests and lint.'
});

let c: StartedTestContainer | undefined, stub: http.Server | undefined, url: string, tmp: string, db: InsightsDb;

const imageCached = () => {
  try {
    execFileSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

async function startStub(): Promise<string> {
  stub = http.createServer((req, res) => {
    const json = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.url === '/api/version') return json({ version: '0.40.17' });
    if (req.url === '/api/tags') return json({ models: [{ name: MODEL }] });
    if (req.method === 'POST' && req.url?.startsWith('/v1/messages')) {
      req.resume();
      return req.on('end', () =>
        json({ id: 'msg_stub', type: 'message', role: 'assistant', model: MODEL, content: [{ type: 'text', text: STUB_REPLY }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
      );
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  let base: string;
  if (imageCached()) {
    c = await new GenericContainer(IMAGE)
      .withExposedPorts(11434)
      .withBindMounts([{ source: 'sb-insights-ollama-models', target: '/root/.ollama' }])
      .withWaitStrategy(Wait.forHttp('/api/version', 11434))
      .start();
    const pull = await c.exec(['ollama', 'pull', MODEL]);
    if (pull.exitCode !== 0) throw new Error(`ollama pull ${MODEL} failed: ${pull.output.slice(-500)}`);
    base = `http://127.0.0.1:${c.getMappedPort(11434)}`;
  } else {
    console.warn(`insights-ollama: ${IMAGE} is not in Docker's cache; using a stub HTTP server instead of Ollama (MOCK)`);
    base = await startStub();
  }
  url = localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: base });
  tmp = mkdtempSync(join(tmpdir(), 'sb-insights-ollama-'));
  db = new InsightsDb(join(tmp, 'insights.db'));
}, 600_000);

afterAll(async () => {
  db?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  await c?.stop().catch(() => {});
  if (stub?.listening) await new Promise((r) => stub!.close(r));
});

/** Ollama goes away: the container stops, or the stub closes. */
const stopServer = async () => {
  if (c) await c.stop();
  else {
    stub!.closeAllConnections();
    await new Promise((r) => stub!.close(r));
  }
};

test('refine and checkProposals on 20 uses give checked rules that match what they claim', async () => {
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const distinct = distinctUses(USES, ctx);
  const raw = await refine({ client: insightsClient(url), model: MODEL, distinct });
  const out = checkProposals(raw.proposals, { ...checks, distinct, uses: USES });
  const fromModel = out.filter((p) => p.risk !== undefined); // prefix-grouped fallbacks carry no risk
  console.log('insights-ollama: model rules', JSON.stringify(fromModel.map((p) => [p.rule, p.covers.length, p.risk])));
  const covered = new Set(out.flatMap((p) => p.covers));
  expect(covered.size).toBeGreaterThanOrEqual(10);
  for (const p of out) for (const i of p.covers) expect(ruleMatches(p.rule, USES[i], ctx), `${p.rule} on ${USES[i].command}`).toBe(true);
  // Never wider than what ran: npm publish was rejected.
  expect(out.map((p) => p.rule)).not.toContain('Bash(npm:*)');
  // The stub's fixed reply: only the two honest rules survive, and the floor lifts the wildcard to medium.
  if (stub) expect(fromModel.map((p) => [p.rule, p.risk])).toEqual([['Bash(npm test:*)', 'medium'], ['Bash(git status)', 'low']]);
}, 600_000);

test('the refiner caches, then degrades without throwing once Ollama is gone', async () => {
  const refined: string[] = [];
  const settings = { ...DEFAULT_SETTINGS, claude: { insights: { model: MODEL } } };
  const r = new InsightsRefiner({
    db,
    client: () => insightsClient(url),
    available: async () => (await ollamaSetup(undefined, { baseUrl: url })).models,
    settings: () => settings,
    onRefined: (p) => refined.push(p)
  });
  expect(await r.proposals(P, scan(100), checks)).toMatchObject({ model: MODEL, refining: true, proposals: null });
  // The tiny model may give nothing usable; either way the call finishes and the deterministic results stand.
  for (let t = Date.now(); (await r.proposals(P, scan(100), checks)).refining && Date.now() - t < 120_000; ) await new Promise((res) => setTimeout(res, 500));
  const cached = db.cached(P);

  await stopServer();

  const again = await r.proposals(P, scan(100), checks);
  if (cached) {
    expect(refined).toEqual([P]);
    expect(again.refining).toBe(false);
    expect(again.proposals).not.toBeNull();
  } else expect(again.refining).toBe(false);

  // A fresh key with no server: null proposals now, and no refining once the call has failed.
  const fresh = await r.proposals(P, scan(200), checks);
  expect(fresh.proposals).toBeNull();
  await new Promise((res) => setTimeout(res, 1_000));
  expect(await r.proposals(P, scan(200), checks)).toEqual({ model: MODEL, refining: false, proposals: null });
}, 600_000);
