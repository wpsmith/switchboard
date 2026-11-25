// linePartsOf (search spec 5.3): a transcript line split into searchable parts, each with a role. Synthetic fixtures.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { linePartsOf } from '../../../src/main/search/parts';

const FILE = path.join(__dirname, '../../fixtures/search/5e1d0c2a-7a00-4000-8000-00000000a001.jsonl');
const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
const SID = '5e1d0c2a-7a00-4000-8000-00000000a001';
const roles = (n: number) => linePartsOf(lines[n])!.parts.map((p) => p.role);

describe('linePartsOf', () => {
  test('a typed user line is one `you` part, with the line uuid, session and time', () => {
    expect(linePartsOf(lines[0])).toEqual({
      uuid: 'a0000000-0000-4000-8000-000000000001',
      sessionId: SID,
      ts: Date.parse('2026-11-20T10:00:01.000Z'),
      parts: [{ role: 'you', text: 'The api-7a deploy hits a timeout on the health check', i: 0 }]
    });
  });

  test('a thinking block is `thinking`, from block.thinking', () => {
    expect(linePartsOf(lines[1])!.parts).toEqual([
      { role: 'thinking', text: 'The timeout is probably the readiness probe waiting on the cache.', i: 0 }
    ]);
  });

  test('a line with text and a tool_use gives two parts: `claude`, then `tool-call` as name + JSON input', () => {
    expect(linePartsOf(lines[2])!.parts).toEqual([
      { role: 'claude', text: 'I will raise the timeout and rerun the check.', i: 0 },
      { role: 'tool-call', text: 'Bash {"command":"npm run check -- --timeout 120","description":"Rerun the health check"}', i: 1 }
    ]);
  });

  test('a tool_result gives `tool-output` only, with its text blocks', () => {
    expect(linePartsOf(lines[3])!.parts).toEqual([{ role: 'tool-output', text: 'Error: timeout after 30s waiting for /health', i: 0 }]);
    const str = JSON.stringify({ type: 'user', uuid: 'u', sessionId: 's', message: { content: [{ type: 'tool_result', content: 'plain result' }] } });
    expect(linePartsOf(str)!.parts).toEqual([{ role: 'tool-output', text: 'plain result', i: 0 }]);
  });

  test('a <bash-stdout> user line and a system line are `other`', () => {
    expect(roles(4)).toEqual(['other']);
    expect(linePartsOf(lines[5])!.parts).toEqual([{ role: 'other', text: 'Hook notify hit its timeout', i: 0 }]);
  });

  test('a sidechain line is `subagent`', () => {
    expect(roles(6)).toEqual(['subagent']);
    const user = JSON.stringify({ type: 'user', uuid: 'u', sessionId: 's', isSidechain: true, message: { content: 'Find the timeout' } });
    expect(linePartsOf(user)!.parts.map((p) => p.role)).toEqual(['subagent']);
  });

  test('empty text, like a redacted thinking block, gives no part', () => {
    const l = JSON.stringify({ type: 'assistant', uuid: 'u', sessionId: 's', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'ok' }] } });
    expect(linePartsOf(l)!.parts).toEqual([{ role: 'claude', text: 'ok', i: 0 }]);
  });

  test('broken JSON, an unknown type, or a line type with no text is null', () => {
    expect(linePartsOf('{"type":"assistant","message":{"content":[')).toBeNull();
    expect(linePartsOf('{"type":"mystery","uuid":"u"}')).toBeNull();
    expect(linePartsOf(lines[7])).toBeNull(); // file-history-snapshot
    expect(linePartsOf('')).toBeNull();
  });

  test('a line that makes parsing throw is null (transcripts are untrusted)', () => {
    expect(linePartsOf('{"type":"assistant","message":{"content":[null]}}')).toBeNull();
    expect(linePartsOf('{"type":"user","message":{"content":[null]}}')).toBeNull();
  });
});
