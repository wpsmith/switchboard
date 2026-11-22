import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { ThreadItem } from '../../../src/shared/types';
import {
  parseLine,
  toThreadItems,
  summarizeTools,
  askUserQuestions,
  lavishFiles,
  REJECTED_TEXT,
  type TranscriptEntry,
} from '../../../src/main/transcript/parse';

const fixturesDir = join(__dirname, '../../fixtures');

function readFixture(name: string): string {
  return readFileSync(join(fixturesDir, name), 'utf-8');
}

function parseFixture(name: string): TranscriptEntry[] {
  return readFixture(name)
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => parseLine(line))
    .filter((e): e is TranscriptEntry => e !== null);
}

describe('parseLine', () => {
  it('returns null for invalid JSON', () => {
    expect(parseLine('not json')).toBeNull();
  });

  it('returns null for unknown type', () => {
    expect(parseLine('{"type":"weird"}')).toBeNull();
  });

  it('returns null for blank lines', () => {
    expect(parseLine('')).toBeNull();
    expect(parseLine('  ')).toBeNull();
  });

  it('detects system-originated user lines', () => {
    // Real line from transcript-basic.jsonl (a delivery notice)
    const line = '{"parentUuid":"e6d764a7-e949-4ce9-a360-915df46a2ec6","isSidechain":false,"promptId":"9a66f82d-e76b-432d-944e-7afb711b215b","type":"user","message":{"role":"user","content":"[Cross-session delivery notice] Your message to another session was held by that session (recipient: uds:/tmp/cc-socks/99053.sock; msg_id: 86037b37-69b7-4797-b67b-374b23dc08a1). NOT delivered: its Claude has not seen it. Do not report it as delivered, do not wait for a reply, and do not resend while held. The usual cause is that the two sessions run in different permission modes: a terminal session then asks its user to approve, but a Claude Desktop or non-interactive session cannot ask, so there the hold expires undelivered unless the modes come to match. A session can also be set to hold every message. Another notice follows on release, denial or expiry. Tell your user what is held and why, or choose another approach."},"isMeta":true,"uuid":"55c7240c-90db-4b41-9258-4faf443262d9","timestamp":"2026-11-19T23:48:41.789Z","permissionMode":"bypassPermissions","promptSource":"system","queueSkipSlashCommands":true,"turnOrigin":"system","turnPosition":{"promptIndex":4,"turnIndex":6},"queuePriority":"later","userType":"external","entrypoint":"cli","cwd":"/private/tmp/pa-fx","sessionId":"f9a80099-97b4-495e-8794-ab1e506e1351","version":"2.1.329","gitBranch":"HEAD"}';
    const entry = parseLine(line);
    expect(entry).not.toBeNull();
    expect(entry!.isSystemOrigin).toBe(true);
  });
});

describe('summarizeTools', () => {
  it('orders by count (highest first), then by first seen', () => {
    const result = summarizeTools(['Edit', 'Bash', 'Edit', 'Read', 'Bash', 'Edit']);
    expect(result).toBe('Ran 6 tools: Edit ×3, Bash ×2, Read');
  });

  it('shows no × for count of 1', () => {
    const result = summarizeTools(['Write', 'Read']);
    expect(result).toBe('Ran 2 tools: Write, Read');
  });

  it('handles single tool', () => {
    const result = summarizeTools(['Edit']);
    expect(result).toBe('Ran 1 tool: Edit');
  });

  it('handles empty array', () => {
    const result = summarizeTools([]);
    expect(result).toBe('Ran 0 tools');
  });
});

describe('toThreadItems', () => {
  const sessionId = 'f9a80099-97b4-495e-8794-ab1e506e1351';

  it('turns assistant text into agent items', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    const agentItems = items.filter((i) => i.kind === 'agent');
    expect(agentItems.length).toBeGreaterThan(0);
    expect(agentItems[0].text).toContain('The review session is open');
  });

  it('turns user text into user items', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    const userItems = items.filter((i) => i.kind === 'user');
    expect(userItems.length).toBeGreaterThan(0);
    // Find the human-typed message
    const humanMsg = userItems.find((i) => i.text.includes('Write a file notes.txt'));
    expect(humanMsg).toBeDefined();
    expect(humanMsg!.kind).toBe('user');
  });

  it('turns consecutive tool uses into one tools item', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    const toolItems = items.filter((i) => i.kind === 'tools');
    expect(toolItems.length).toBeGreaterThan(0);
    // Each tools item should match the pattern
    toolItems.forEach((item) => {
      expect(item.text).toMatch(/^Ran \d+ tools?:/);
    });
  });

  it('keeps each item id equal to the first line uuid', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    // The first agent message has uuid da6fbfad-32a0-43fa-ad09-329713495bb6
    const firstAgentItem = items.find((i) => i.kind === 'agent');
    expect(firstAgentItem?.id).toBe('da6fbfad-32a0-43fa-ad09-329713495bb6');
  });

  it('drops tool results', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    // Tool results should not become their own items
    // We expect agent messages, user messages, and tools summaries only
    items.forEach((item) => {
      expect(['agent', 'user', 'tools']).toContain(item.kind);
    });
  });

  it('drops sidechain lines', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    // Add a synthetic sidechain line
    const syntheticSidechain: TranscriptEntry = {
      uuid: 'synthetic-uuid',
      parentUuid: null,
      type: 'assistant',
      ts: Date.now(),
      sessionId,
      cwd: '/tmp',
      text: 'This is a sidechain message',
      toolUses: [],
      isToolResult: false,
      isSidechain: true,
      isCrossSession: false,
      isSystemOrigin: false,
    };
    const entriesWithSidechain = [...entries, syntheticSidechain];
    const items = toThreadItems(entriesWithSidechain, sessionId);
    // The synthetic sidechain should not appear
    expect(items.find((i) => i.text.includes('sidechain message'))).toBeUndefined();
  });

  it('prefixes cross-session messages with "From another session: "', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    const crossSessionItem = items.find((i) =>
      i.text.startsWith('From another session:')
    );
    expect(crossSessionItem).toBeDefined();
    expect(crossSessionItem!.kind).toBe('user');
    expect(crossSessionItem!.text).toContain('hello from pa-fx-perm');
  });

  it('skips system-originated user lines', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const items = toThreadItems(entries, sessionId);
    // Delivery notices (system-originated) should not appear as user items
    const deliveryNotice = items.find((i) =>
      i.text.includes('[Cross-session delivery notice]')
    );
    expect(deliveryNotice).toBeUndefined();
  });
});

describe('askUserQuestions', () => {
  it('extracts question and options from AskUserQuestion tool use', () => {
    const entries = parseFixture('transcript-askuserquestion.jsonl');
    // Find the entry with AskUserQuestion
    const askEntry = entries.find(
      (e) => e.toolUses.length > 0 && e.toolUses[0].name === 'AskUserQuestion'
    );
    expect(askEntry).toBeDefined();
    const questions = askUserQuestions(askEntry!);
    expect(questions.length).toBe(1);
    expect(questions[0].question).toBe('Which color do you pick: red, green or blue?');
    expect(questions[0].options).toEqual(['Red', 'Green', 'Blue']);
  });

  it('preserves option label casing', () => {
    const entries = parseFixture('transcript-askuserquestion.jsonl');
    const askEntry = entries.find(
      (e) => e.toolUses.length > 0 && e.toolUses[0].name === 'AskUserQuestion'
    );
    const questions = askUserQuestions(askEntry!);
    // Options should keep Red/Green/Blue casing, not red/green/blue
    expect(questions[0].options).toEqual(['Red', 'Green', 'Blue']);
  });

  it('returns empty array for non-AskUserQuestion entries', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const normalEntry = entries.find((e) => e.toolUses.length === 0);
    expect(normalEntry).toBeDefined();
    const questions = askUserQuestions(normalEntry!);
    expect(questions).toEqual([]);
  });
});

describe('lavishFiles', () => {
  it('extracts file path from lavish-axi command', () => {
    const entries = parseFixture('transcript-lavish.jsonl');
    // Find the entry with lavish-axi Bash call
    const lavishEntry = entries.find(
      (e) => e.toolUses.length > 0 && e.toolUses[0].name === 'Bash'
    );
    expect(lavishEntry).toBeDefined();
    const files = lavishFiles(lavishEntry!);
    expect(files).toEqual(['/private/tmp/pa-fx/review.html']);
  });

  it('handles lavish-axi with env variable prefix', () => {
    const entries = parseFixture('transcript-lavish.jsonl');
    const lavishEntry = entries.find(
      (e) => e.toolUses.length > 0 && e.toolUses[0].name === 'Bash'
    );
    expect(lavishEntry).toBeDefined();
    const files = lavishFiles(lavishEntry!);
    // Should still extract the file even with LAVISH_AXI_NO_OPEN=1 prefix
    expect(files).toEqual(['/private/tmp/pa-fx/review.html']);
  });

  it('returns empty array for non-lavish commands', () => {
    const entries = parseFixture('transcript-basic.jsonl');
    const bashEntry = entries.find(
      (e) =>
        e.toolUses.length > 0 &&
        e.toolUses[0].name === 'Bash' &&
        !e.toolUses[0].input.command?.includes('lavish-axi')
    );
    // If there's no lavish-axi Bash, just test with any entry
    const testEntry = bashEntry || entries[0];
    const files = lavishFiles(testEntry);
    expect(files).toEqual([]);
  });
});

// Final review Critical 1: only lines the user typed are their messages. The fixture holds one scrubbed line of each
// kind seen in real transcripts (Claude Code 2.1.322-2.1.329).
describe('user line kinds', () => {
  const entries = parseFixture('transcript-user-kinds.jsonl');
  const users = toThreadItems(entries, 'sess-kinds').filter((i) => i.kind === 'user');

  it('keeps typed and queued lines (turnOrigin "human", promptSource "typed"/"queued")', () => {
    expect(users.map((u) => u.text)).toEqual(['Ship the fix to staging please', 'and keep the old flag too']);
  });

  it.each([
    ['a task notification (turnOrigin "task_notification", promptSource "system")', '<task-notification>'],
    ['an isMeta system reminder', '<system-reminder>'],
    ['an isMeta image source line', '[Image: source:'],
    ['an isCompactSummary line, though its turnOrigin is "human"', 'This session is being continued'],
    ['bash output from ! mode, though its turnOrigin is "human"', '<bash-stdout>'],
    ['a teammate message with no origin', 'Another Claude session sent a message:']
  ])('skips %s', (_, start) => {
    expect(entries.some((e) => e.text.startsWith(start))).toBe(true);
    expect(users.find((u) => u.text.startsWith(start))).toBeUndefined();
  });

  it('keeps a plain line from a transcript older than the origin fields', () => {
    const line = JSON.stringify({ type: 'user', uuid: 'old1', message: { role: 'user', content: 'yes, go ahead' } });
    expect(parseLine(line)!.isSystemOrigin).toBe(false);
  });
});

describe('parseLine: rejections and permission modes', () => {
  const entries = parseFixture('transcript-permissions.jsonl');
  const resultOf = (id: string) => entries.find((e) => e.toolResultIds.includes(id))!;

  it('records the rejected use on its result line, and nothing on any other line', () => {
    expect(resultOf('toolu_perm_02').rejectedIds).toEqual(['toolu_perm_02']);
    for (const e of entries) if (e !== resultOf('toolu_perm_02')) expect(e.rejectedIds).toEqual([]);
  });

  it('records each line\'s permissionMode when it is a string', () => {
    const typed = entries.filter((e) => e.type === 'user' && !e.isToolResult);
    expect(typed.map((e) => e.permissionMode)).toEqual(['default', 'bypassPermissions']);
    expect(resultOf('toolu_perm_01').permissionMode).toBeUndefined();
    expect(parseLine(JSON.stringify({ type: 'user', uuid: 'm', permissionMode: 3, message: { content: 'x' } }))!.permissionMode).toBeUndefined();
  });

  it('keeps toolResultIds as before', () => {
    expect(entries.flatMap((e) => e.toolResultIds)).toEqual([
      'toolu_perm_01', 'toolu_perm_02', 'toolu_perm_03', 'toolu_perm_04', 'toolu_perm_05', 'toolu_perm_06'
    ]);
  });

  it('finds a rejection in text blocks too, and only for that block', () => {
    const line = JSON.stringify({
      type: 'user', uuid: 'r', message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'ok1', content: [{ type: 'text', text: 'fine' }] },
        { type: 'tool_result', tool_use_id: 'no1', content: [{ type: 'text', text: `The user ${REJECTED_TEXT}.` }] }
      ] }
    });
    const e = parseLine(line)!;
    expect(e.toolResultIds).toEqual(['ok1', 'no1']);
    expect(e.rejectedIds).toEqual(['no1']);
  });

  it('keeps no field holding the rejection text', () => {
    expect(JSON.stringify(entries)).not.toContain(REJECTED_TEXT);
    expect(JSON.stringify(entries)).not.toContain('STOP what you are doing');
  });
});

describe('API error lines', () => {
  it('flags the isApiErrorMessage line and no other', () => {
    const entries = parseFixture('transcript-api-error.jsonl');
    expect(entries.map((e) => e.isApiError)).toEqual([false, false, true]);
    expect(entries[2]).toMatchObject({ type: 'assistant', text: 'API Error: 529 overloaded. Retried 10 times, then stopped.' });
  });
});
