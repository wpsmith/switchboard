// Final review Critical 3: the ask rules against 195 real agent messages from the user's transcripts (Claude Code
// 2.1.31x-2.1.329), scrubbed of paths, names, hosts and ids, each hand-labelled: isAsk is true when the message asks
// the user a question, asks them to do, approve or decide something, or says it is waiting on them. Optional offers
// ("I can do X if you want", "tell me if you want X") are labelled false: nothing waits on them.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectByRules } from '../../../src/main/asks/rules';
import { AskDetector } from '../../../src/main/asks/detector';

const corpus: { text: string; isAsk: boolean }[] = JSON.parse(
  readFileSync(join(__dirname, '../../fixtures/agent-messages-corpus.json'), 'utf-8')
);
const short = (t: string) => t.slice(0, 120).replace(/\s+/g, ' ');

describe('ask rules on the real-message corpus', () => {
  it('has about 200 messages, some of them asks', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(190);
    expect(corpus.filter((m) => m.isAsk).length).toBeGreaterThanOrEqual(20);
  });

  it('catches at least 95% of the labelled asks', () => {
    const asks = corpus.filter((m) => m.isAsk);
    const missed = asks.filter((m) => !detectByRules(m.text).isAsk).map((m) => short(m.text));
    expect((asks.length - missed.length) / asks.length, missed.join('\n')).toBeGreaterThanOrEqual(0.95);
  });

  it('flags at most 12% of all messages', () => {
    const flagged = corpus.filter((m) => detectByRules(m.text).isAsk);
    const wrong = flagged.filter((m) => !m.isAsk).map((m) => short(m.text));
    expect(flagged.length / corpus.length, wrong.join('\n')).toBeLessThanOrEqual(0.12);
  });

  it('never leaves a blocked ask at the end of a turn for a message that asks nothing', async () => {
    const blocked: string[] = [];
    for (const [i, m] of corpus.entries()) {
      if (m.isAsk) continue;
      let id = 0;
      const d = new AskDetector({ classify: null, minModelChars: 40, idGen: () => `ask${++id}` });
      const entry = { uuid: `c${i}`, parentUuid: null, type: 'assistant', ts: 1, sessionId: 's', cwd: '/', text: m.text, toolUses: [], isToolResult: false, toolResultIds: [], isSidechain: false, isCrossSession: false, isSystemOrigin: false };
      const asks = [
        ...(await d.handle({ type: 'entry', sessionId: 's', machine: 'local', entry, item: { id: entry.uuid, sessionId: 's', kind: 'agent', ts: 1, text: m.text } })),
        ...(await d.handle({ type: 'status', sessionId: 's', status: 'idle', at: 2 }))
      ];
      if (asks.some((a) => a.blocked)) blocked.push(short(m.text));
    }
    expect(blocked).toEqual([]);
  });
});
