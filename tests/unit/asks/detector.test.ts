// Mocks: `classify` is a mock ClassifyFn (vi.fn) standing in for the T15 model classifier.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClassifyFn, ThreadItem } from '../../../src/shared/types';
import { parseLine, askUserQuestions, type TranscriptEntry } from '../../../src/main/transcript/parse';
import { AskDetector, FAILURE_QUESTION, type DetectorEvent } from '../../../src/main/asks/detector';

const fixtures = join(__dirname, '../../fixtures');
const screen = (name: string) => readFileSync(join(fixtures, 'screens', `${name}.txt`), 'utf-8');

const MAILPIT =
  "Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.";

let n = 0;
function entry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  n++;
  return {
    uuid: `u${n}`,
    parentUuid: null,
    type: 'assistant',
    ts: 1000 + n,
    sessionId: 's1',
    cwd: '/tmp',
    text: '',
    toolUses: [],
    isToolResult: false,
    isSidechain: false,
    isCrossSession: false,
    isApiError: false,
    images: [],
    ...over
  };
}

function agent(text: string, sessionId = 's1'): DetectorEvent {
  const e = entry({ text, sessionId });
  const item: ThreadItem = { id: e.uuid, sessionId, kind: 'agent', ts: e.ts, text };
  return { type: 'entry', sessionId, machine: 'local', entry: e, item };
}

function tool(sessionId = 's1'): DetectorEvent {
  const e = entry({ sessionId, toolUses: [{ name: 'Bash', input: { command: 'ls' }, id: 't1' }] });
  return { type: 'entry', sessionId, machine: 'local', entry: e, item: null };
}

const idle = (sessionId = 's1'): DetectorEvent => ({ type: 'status', sessionId, status: 'idle', at: 5000 });

function detector(classify: ClassifyFn | null = null, minModelChars = 40) {
  let id = 0;
  return new AskDetector({ classify, minModelChars, idGen: () => `ask${++id}` });
}

describe('AskDetector: text asks', () => {
  it('raises a went-ahead text ask with options from the Mailpit text', async () => {
    const asks = await detector().handle(agent(MAILPIT));
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      kind: 'text',
      blocked: false,
      options: ['1025', '2525'],
      state: 'open',
      sessionId: 's1',
      machine: 'local',
      question: 'Which SMTP port should it use locally, 1025 or 2525?',
      answerItemId: null
    });
  });

  it('flips to blocked when the session goes idle with nothing in between', async () => {
    const d = detector();
    const [ask] = await d.handle(agent(MAILPIT));
    const updated = await d.handle(idle());
    expect(updated).toEqual([{ ...ask, blocked: true }]);
  });

  it('stays went-ahead if another agent entry arrives before idle', async () => {
    const d = detector();
    await d.handle(agent(MAILPIT));
    await d.handle(agent('Mail tests pass on 1025. Next is the upload size limit.'));
    expect(await d.handle(idle())).toEqual([]);
  });

  it('stays went-ahead if a tool entry arrives before idle', async () => {
    const d = detector();
    await d.handle(agent(MAILPIT));
    await d.handle(tool());
    expect(await d.handle(idle())).toEqual([]);
  });

  it('only flips asks of the session that went idle', async () => {
    const d = detector();
    await d.handle(agent(MAILPIT, 's1'));
    expect(await d.handle(idle('s2'))).toEqual([]);
  });

  it('is blocked at once on a blocked cue', async () => {
    const [ask] = await detector().handle(agent('Waiting for you to confirm the schema before I continue.'));
    expect(ask).toMatchObject({ kind: 'text', blocked: true });
  });

  it('keeps the inline code in the question and the line breaks in the context', async () => {
    const text = "Mermaid needs its CLI.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Browser:** a headless Chromium.\n\nShould I go ahead with `brew install mermaid-cli`?";
    const [ask] = await detector().handle(agent(text));
    expect(ask).toMatchObject({
      question: 'Should I go ahead with `brew install mermaid-cli`?',
      context: 'Mermaid needs its CLI.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Browser:** a headless Chromium.'
    });
  });

  it('raises nothing for plain status text', async () => {
    expect(await detector().handle(agent('Mail tests pass on 1025. Next is the upload size limit.'))).toEqual([]);
  });
});

describe('AskDetector: question prompts', () => {
  it('raises a blocked question-prompt ask from AskUserQuestion with the fixture options', async () => {
    const entries = readFileSync(join(fixtures, 'transcript-askuserquestion.jsonl'), 'utf-8')
      .split('\n')
      .map(parseLine)
      .filter((e): e is TranscriptEntry => e !== null);
    const auq = entries.find((e) => askUserQuestions(e).length > 0)!;
    const asks = await detector().handle({ type: 'entry', sessionId: auq.sessionId, machine: 'local', entry: auq, item: null });
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      kind: 'question-prompt',
      blocked: true,
      question: 'Which color do you pick: red, green or blue?',
      options: ['Red', 'Green', 'Blue'],
      itemId: auq.uuid
    });
  });
});

describe('AskDetector: screens', () => {
  const ev = (state: 'permission' | 'trust' | 'input' | 'menu', text: string): DetectorEvent => ({
    type: 'screen',
    sessionId: 's1',
    machine: 'local',
    state,
    text,
    at: 9000
  });

  it('raises a blocked permission ask with the prompt options', async () => {
    const [ask] = await detector().handle(ev('permission', screen('permission')));
    expect(ask).toMatchObject({
      kind: 'permission',
      blocked: true,
      options: [
        'Yes',
        'Yes, and always allow access to /private/tmp/pa-fx-perm from this project',
        'Yes, and switch to auto mode · auto mode handles these prompts for you',
        'No'
      ],
      since: 9000,
      itemId: null
    });
  });

  it('raises a blocked trust ask with the prompt options', async () => {
    const [ask] = await detector().handle(ev('trust', screen('trust')));
    expect(ask).toMatchObject({ kind: 'trust', blocked: true, options: ['No, exit', 'Yes, I trust this folder'] });
  });

  it('does not add a second ask for a repeated identical screen', async () => {
    const d = detector();
    expect(await d.handle(ev('permission', screen('permission')))).toHaveLength(1);
    expect(await d.handle(ev('permission', screen('permission')))).toEqual([]);
  });

  // 2026-12-08: a subagent's prompt stayed up while output above it changed each poll; every read raised a new ask.
  it('does not add a second ask when only the output above the prompt changed', async () => {
    const d = detector();
    expect(await d.handle(ev('permission', screen('permission')))).toHaveLength(1);
    expect(await d.handle(ev('permission', screen('permission').replace('Waiting…', 'Waiting… 12s')))).toEqual([]);
  });

  it('raises again once the prompt left the screen and came back', async () => {
    const d = detector();
    await d.handle(ev('permission', screen('permission')));
    expect(await d.handle(ev('input', screen('idle')))).toEqual([]);
    expect(await d.handle(ev('permission', screen('permission')))).toHaveLength(1);
  });
});

// Final review Important 7: every permission prompt is an ask, with its command or file as context, and a
// Notification hook about permission is an ask when the screen can't show the prompt.
describe('AskDetector: other permission prompts', () => {
  const ev = (state: 'permission' | 'menu', name: string): DetectorEvent => ({
    type: 'screen', sessionId: 's1', machine: 'local', state, text: screen(name), at: 9000
  });
  const hook = (message: string): DetectorEvent => ({ type: 'notification', sessionId: 's1', machine: 'local', message, at: 9500 });

  it('puts the Bash command in the context', async () => {
    const [ask] = await detector().handle(ev('permission', 'permission'));
    expect(ask).toMatchObject({ question: 'Do you want to proceed?', context: 'Bash command\nCreate empty file x\ntouch x' });
  });

  it('raises an edit prompt with its own question, the file in the context', async () => {
    const [ask] = await detector().handle(ev('permission', 'permission-edit'));
    expect(ask).toMatchObject({ kind: 'permission', blocked: true, question: 'Do you want to make this edit to notes.txt?' });
    expect(ask.context).toContain('notes.txt');
  });

  it('raises a held message as a blocked permission ask', async () => {
    const [ask] = await detector().handle(ev('menu', 'held-message'));
    expect(ask).toMatchObject({
      kind: 'permission',
      blocked: true,
      question: 'Held message from another session',
      options: ['Deny — drop it and tell the sender it was declined', 'Deliver this message to Claude']
    });
  });

  it('raises nothing for a question prompt menu: the transcript gives that ask', async () => {
    expect(await detector().handle(ev('menu', 'ask-menu'))).toEqual([]);
  });

  it('raises a permission ask from a Notification hook message about permission', async () => {
    const [ask] = await detector().handle(hook('Claude needs your permission to use Bash'));
    expect(ask).toMatchObject({ kind: 'permission', blocked: true, question: 'Claude needs your permission to use Bash', since: 9500, itemId: null });
  });

  it('adds no second ask for a hook message once the prompt is on screen, or for a repeated message', async () => {
    const d = detector();
    await d.handle(ev('permission', 'permission'));
    expect(await d.handle(hook('Claude needs your permission to use Bash'))).toEqual([]);
    const d2 = detector();
    await d2.handle(hook('Claude needs your permission to use Bash'));
    expect(await d2.handle(hook('Claude needs your permission to use Bash'))).toEqual([]);
  });

  it('raises again for the next prompt once the session carried on', async () => {
    const d = detector();
    await d.handle(hook('Claude needs your permission to use Bash'));
    await d.handle(tool());
    expect(await d.handle(hook('Claude needs your permission to use Bash'))).toHaveLength(1);
    await d.handle(idle());
    expect(await d.handle(hook('Claude needs your permission to use Bash'))).toHaveLength(1);
  });

  it('raises nothing for a hook message that is not about permission', async () => {
    expect(await detector().handle(hook('Claude is waiting for your input'))).toEqual([]);
  });
});

describe('AskDetector: model fallback', () => {
  const LONG = 'The staging deploy needs a database URL that is not in the repo anywhere.';

  it('a model no clears a rule flag', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: false, blocked: false, options: [] });
    expect(await detector(classify).handle(agent(MAILPIT))).toEqual([]);
    expect(classify).toHaveBeenCalledWith(MAILPIT);
  });

  it("a model yes on a rule flag takes the model's blocked and options, and the rules' question sentence", async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: true, options: ['2525'] });
    const [ask] = await detector(classify).handle(agent(MAILPIT));
    expect(ask).toMatchObject({ kind: 'text', blocked: true, options: ['2525'], question: 'Which SMTP port should it use locally, 1025 or 2525?' });
  });

  it("the rules' answer stands when the model returns null or throws", async () => {
    for (const classify of [vi.fn<ClassifyFn>().mockResolvedValue(null), vi.fn<ClassifyFn>().mockRejectedValue(new Error('timed out'))]) {
      const [ask] = await detector(classify).handle(agent(MAILPIT));
      expect(ask).toMatchObject({ kind: 'text', blocked: false, options: ['1025', '2525'] });
    }
  });

  it("a `! command` for the user isn't put to the model: the rules' ask stands", async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: false, blocked: false, options: [] });
    const asks = await detector(classify).handle(agent('Homebrew needs your password for this step. Run `! brew install tmux` and tell me.'));
    expect(asks).toMatchObject([{ kind: 'text' }]);
    expect(classify).not.toHaveBeenCalled();
  });

  it('a short rule-flagged message keeps the rules\' answer without the model', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: false, blocked: false, options: [] });
    expect(await detector(classify, 40).handle(agent('Staging or production?'))).toMatchObject([{ kind: 'text' }]);
    expect(classify).not.toHaveBeenCalled();
  });

  it('a model no leaves an AskUserQuestion menu alone', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: false, blocked: false, options: [] });
    const e = entry({ text: 'Two ways to go here; pick one in the menu below, please.', toolUses: [{ name: 'AskUserQuestion', id: 't9', input: { questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] } }] });
    const asks = await detector(classify).handle({ type: 'entry', sessionId: 's1', machine: 'local', entry: e, item: null });
    expect(asks).toMatchObject([{ kind: 'question-prompt', question: 'Which database?' }]);
  });

  it('never asks the model about a rules-only (imported) entry', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: false, blocked: false, options: [] });
    const ev = agent(MAILPIT) as Extract<DetectorEvent, { type: 'entry' }>;
    expect(await detector(classify).handle({ ...ev, rulesOnly: true })).toMatchObject([{ kind: 'text' }]);
    expect(classify).not.toHaveBeenCalled();
  });

  it('does not call the model for text shorter than minModelChars', async () => {
    const classify = vi.fn<ClassifyFn>();
    await detector(classify, 40).handle(agent('All done here.'));
    expect(classify).not.toHaveBeenCalled();
  });

  it('raises an ask on a model yes', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: true, options: [] });
    const asks = await detector(classify, 40).handle(agent(LONG));
    expect(classify).toHaveBeenCalledWith(LONG);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ kind: 'text', blocked: true, question: LONG });
  });

  it('raises nothing on a model null', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue(null);
    expect(await detector(classify, 40).handle(agent(LONG))).toEqual([]);
  });

  it('raises nothing when the model throws', async () => {
    const classify = vi.fn<ClassifyFn>().mockRejectedValue(new Error('offline'));
    expect(await detector(classify, 40).handle(agent(LONG))).toEqual([]);
  });

  // Invented words: a body that lists things, then a question that offers no choice
  const BODY_LIST = '**What differs:** sprockets, the top shelf or side drawer.\n\nShould I start the striped widget build now?';

  it("drops a model's options that come from the body, not the question", async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: true, options: ['sprockets', 'the top shelf', 'side drawer'] });
    const [ask] = await detector(classify).handle(agent(BODY_LIST));
    expect(ask).toMatchObject({ kind: 'text', question: 'Should I start the striped widget build now?', options: [] });
  });

  it("keeps a model's options from the list under the question", async () => {
    const text = 'The gizmo builds on plinth.\n\n- Tray badge: works\n\nWhich store should it use?\n\n1. **Postgres**, the usual\n2. **SQLite**, one file';
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: true, options: ['Postgres', 'SQLite', 'Tray badge'] });
    const [ask] = await detector(classify).handle(agent(text));
    expect(ask.options).toEqual(['Postgres', 'SQLite']);
  });

  it("modelYes drops a model's options the message never asks about", async () => {
    const text = 'The plinth build passed. What differs: sprockets, the top shelf or side drawer. The wobble build is next.';
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: true, options: ['sprockets', 'side drawer'] });
    const ask = await detector(classify).modelYes('s1', { id: 'i1', sessionId: 's1', kind: 'agent', ts: 1, text });
    expect(ask).toMatchObject({ kind: 'text', options: [] });
  });

  it('a went-ahead model ask flips to blocked on idle', async () => {
    const classify = vi.fn<ClassifyFn>().mockResolvedValue({ isAsk: true, blocked: false, options: [] });
    const d = detector(classify, 40);
    await d.handle(agent(LONG));
    expect(await d.handle(idle())).toMatchObject([{ blocked: true }]);
  });
});

describe('AskDetector: failures', () => {
  const FX = readFileSync(join(fixtures, 'transcript-api-error.jsonl'), 'utf-8').split('\n').map(parseLine).filter((e): e is TranscriptEntry => e !== null);
  const events = (): DetectorEvent[] =>
    FX.map((e) => ({
      type: 'entry',
      sessionId: 's1',
      machine: 'local',
      entry: { ...e, sessionId: 's1' },
      item: e.type === 'assistant' && e.text ? { id: e.uuid, sessionId: 's1', kind: 'agent', ts: e.ts, text: e.text } : null
    }));
  async function feed(d: AskDetector): Promise<unknown[]> {
    const out: unknown[] = [];
    for (const ev of events()) out.push(...(await d.handle(ev)));
    return out;
  }

  it('an API error, then idle, raises one blocked failure ask with the error and the last step', async () => {
    const d = detector();
    expect(await feed(d)).toEqual([]); // the error line raises no text ask
    const asks = await d.handle(idle());
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ kind: 'failure', blocked: true, question: 'The turn stopped with an error.', itemId: FX[2].uuid, since: FX[2].ts, options: [] });
    expect(asks[0].question).toBe(FAILURE_QUESTION);
    expect(asks[0].context).toMatch(/^API Error: 529 overloaded/);
    expect(asks[0].context).toContain('Last step: Ran 1 tool: Bash');
  });

  it('two idle events in a row (the Stop hook, then agents --json) give one ask', async () => {
    const d = detector();
    await feed(d);
    expect(await d.handle(idle())).toHaveLength(1);
    expect(await d.handle(idle())).toEqual([]);
  });

  it('an assistant text entry after the error means it carried on: idle gives none', async () => {
    const d = detector();
    await feed(d);
    await d.handle(agent('Retried by hand; the backfill is running again.'));
    expect(await d.handle(idle())).toEqual([]);
  });
});
