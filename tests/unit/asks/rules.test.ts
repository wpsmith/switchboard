import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectByRules, isStatusRequest, keepAsked } from '../../../src/main/asks/rules';
import { splitQuestion } from '../../../src/main/asks/detector';

describe('detectByRules', () => {
  it('detects ask with went-ahead cue and options', () => {
    const r = detectByRules("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
    expect(r).toMatchObject({
      isAsk: true,
      wentAheadCue: true,
      blockedCue: false,
      options: ['1025', '2525'],
      question: 'Which SMTP port should it use locally, 1025 or 2525?'
    });
  });

  it('detects ask with went-ahead cue and "I need"', () => {
    expect(detectByRules('I need the staging URL; using the default for now').isAsk).toBe(true);
  });

  it('detects ask with blocked cue', () => {
    expect(detectByRules('Waiting for you to confirm the schema before I continue.')).toMatchObject({
      isAsk: true,
      blockedCue: true
    });
  });

  // A turn that ends asking for the user's OK was typed Finished: no "?" and "waiting on" isn't followed by "you".
  it("asks for the user's OK or approval as a blocked ask", () => {
    const text = "Two builds are left. I'm waiting on the CI run for the upload service, and on your OK to delete the stale preview branches.";
    expect(detectByRules(text)).toMatchObject({ isAsk: true, blockedCue: true });
    expect(detectByRules('The migration is staged. It needs your approval before it runs on prod.')).toMatchObject({ isAsk: true, blockedCue: true });
    expect(detectByRules('Merged the docs fix; the migration ran on staging.').isAsk).toBe(false);
  });

  it('extracts options from text after colon', () => {
    expect(detectByRules("Let me know which key to use: CUT or PCD.").options).toEqual(['CUT', 'PCD']);
  });

  it('does not flag non-ask text', () => {
    expect(detectByRules('Mail tests pass on 1025. Next is the upload size limit.').isAsk).toBe(false);
  });

  it('flags rhetorical questions as asks (lean towards flagging)', () => {
    expect(detectByRules('Should I keep going? (Rhetorical: yes.)').isAsk).toBe(true);
  });

  // Task 22b: whole-phrase options (ruling 29)
  it('extracts whole phrases with spaces as options', () => {
    expect(detectByRules('Should the limit be 10 MB or 25 MB?').options).toEqual(['10 MB', '25 MB']);
  });

  it('preserves single-word options from earlier tests', () => {
    expect(detectByRules('Which SMTP port should it use locally, 1025 or 2525?').options).toEqual(['1025', '2525']);
    expect(detectByRules('Let me know which key to use: CUT or PCD.').options).toEqual(['CUT', 'PCD']);
  });

  it('extracts three whole-phrase options', () => {
    expect(detectByRules('Should I use Postgres, MySQL or SQLite?').options).toEqual(['Postgres', 'MySQL', 'SQLite']);
  });
});

describe('isStatusRequest', () => {
  it('detects status requests', () => {
    for (const t of ['give me an update', 'Status?', 'where are you on the export']) {
      expect(isStatusRequest(t)).toBe(true);
    }
  });

  it('does not flag imperative uses as status requests', () => {
    expect(isStatusRequest('update the README')).toBe(false);
  });
});

// Final review Critical 3: the false positives it measured, and the asks that must still come through.
describe('detectByRules: noise', () => {
  it.each([
    ['"which" as a relative pronoun', 'I wrote `render.sh`, which renders any song with any engine.'],
    ['"which" mid-sentence', 'Staging is stamped 1.0.168, which includes #156.'],
    ['a "?" inside an inline code span', 'The router now matches `/items?page=2` before the catch-all.'],
    ['a "?" inside a code fence', 'Done:\n```\nconst x = a ? b : c;\n```\nAll tests pass.'],
    ['a "?" inside a URL', 'The report is at https://example.com/report?id=7 and it is green.'],
    ['a quoted question', 'Today the list answers "does it fit in our capacity?" one item at a time.'],
    ['waiting for something other than the user', "Build is reviewing the slice, and I'm waiting for its reply."],
    ['"before I continue" with no ask', 'The backup copy failed. Checking what happened before I continue with the tools:'],
    ['"I need to" narration', 'I need to check the logs first.'],
    ['a conditional offer', 'I left them alone; I can fix them if you want.'],
    // Optional offers from the corpus, labelled not asks: nothing waits on them.
    ['an offer led by "if you want"', 'If you want, I can check all 103 failed repos for GitHub copies and, once you approve, switch their remotes and pull again.'],
    ['"tell me if you want" an extra', 'Tell me if you want me to port them.'],
    ['an offer of either of two extras', "I didn't check Jira or the reasons behind each blocker; I can do either if you want."]
  ])('does not flag %s', (_, text) => {
    expect(detectByRules(text).isAsk).toBe(false);
  });

  it.each([
    ['a sentence-initial "Which"', 'Which do you want: A, B or C'],
    ['a command for the user to run', "I can't reach the box until you sign in to AWS again (`! aws sso login`)."],
    ['"please"', 'Your AWS session has expired. Please run the login again.'],
    ['missing information', "I set the footer to the team name because I don't know your department code."],
    ['"say when"', 'The next step is the build plan. Say when you want me to start it.'],
    // The ask the rules missed on the corpus (spec 6.4.1): a choice of actions, with no question.
    ['a choice of actions: "do X, or I can do Y"', 'The 3 uncommitted changes exist only on the old host. Commit and push them there, or I can copy them over as a patch.'],
    ['"..., or I could ..."', 'Rerun the migration with the new flag, or I could roll the schema back first.']
  ])('flags %s', (_, text) => {
    expect(detectByRules(text).isAsk).toBe(true);
  });

  it('takes the question from the prose, not from code', () => {
    expect(detectByRules('Ran `ls -d */?`. Should I delete the old folder?').question).toBe('Should I delete the old folder?');
  });
});

describe('detectByRules: the question keeps its inline code', () => {
  const MERMAID =
    "Mermaid needs its CLI to render the diagrams.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Dependencies:** Puppeteer, about 170 MB.\n- **Browser:** a headless Chromium.\n\nShould I go ahead with `brew install mermaid-cli`?";

  it('keeps a code span in the question', () => {
    expect(detectByRules(MERMAID).question).toBe('Should I go ahead with `brew install mermaid-cli`?');
  });

  it('keeps a code span holding a full stop', () => {
    expect(detectByRules('Done. Should I commit `package.json` too?').question).toBe('Should I commit `package.json` too?');
  });

  it('takes the question from its own line, not the list above it', () => {
    expect(detectByRules('The plan:\n- add the rule\n- add the test\n\nShould I run `npm test` now?').question).toBe('Should I run `npm test` now?');
  });

  it('still ignores a "?" inside code', () => {
    expect(detectByRules('I ran `ls *.ts?` and it found two. Should I delete them?').question).toBe('Should I delete them?');
  });
});

describe('detectByRules: options come from the question, not the body', () => {
  // Invented words, the shape of a long message whose card offered "sprockets", "the top shelf" and "side drawer"
  const LONG = [
    'The gizmo builds on both other platforms with no code changes.',
    '',
    '| Part | Plinth | Wobble |',
    '| --- | --- | --- |',
    '| **Open the lid** | works | `lid --open` |',
    '| Tray badge | works | needs a shim |',
    '',
    '**What differs:** sprockets, the top shelf or side drawer, start at boot.',
    '',
    '**What it costs:** one more build step per release.',
    '',
    'Should I wire that up, and also start the striped widget build now?'
  ].join('\n');

  it('a yes/no question after an "X, Y or Z" in the body has no options', () => {
    expect(detectByRules(LONG)).toMatchObject({ isAsk: true, question: 'Should I wire that up, and also start the striped widget build now?', options: [] });
  });

  it('a colon in the body is not the question', () => {
    expect(detectByRules('The plan: red or blue paint. Should I start?').options).toEqual([]);
  });

  it('the question still gives its own options, after a colon in it too', () => {
    expect(detectByRules(`${LONG.replace(/Should I.*$/, '')}Which build first: plinth or wobble?`).options).toEqual(['plinth', 'wobble']);
  });
});

describe('keepAsked: a model\'s options must be in the question', () => {
  it('drops options taken from the body', () => {
    const text = '**What differs:** sprockets, the top shelf or side drawer.\n\nShould I start the build now?';
    expect(keepAsked(['sprockets', 'the top shelf', 'side drawer'], text)).toEqual([]);
  });

  it('keeps options the question names, whatever their case', () => {
    expect(keepAsked(['Postgres', 'mysql'], 'The store is next. Should I use Postgres or MySQL?')).toEqual(['Postgres', 'mysql']);
    expect(keepAsked(['CUT', 'PCD'], 'Let me know which key to use: CUT or PCD.')).toEqual(['CUT', 'PCD']);
  });

  it('keeps options from the list right under the question, not a list above it', () => {
    const text = '- Tray badge: works\n- Lid: works\n\nWhich store should it use?\n\n1. **Postgres**, the usual\n2. **SQLite**, one file\n\nThe wobble build waits on it.';
    expect(keepAsked(['Postgres', 'SQLite', 'Tray badge'], text)).toEqual(['Postgres', 'SQLite']);
  });

  it('a list after a paragraph under the question is not its choice list', () => {
    expect(keepAsked(['Lid'], 'Should I start?\n\nThe build has two parts.\n- Lid\n- Tray')).toEqual([]);
  });
});

// 2026-12-08: a table's header cell "Full pass?" was taken for the question, and cut out of the card's context,
// leaving a lone "|" where the header row was, so the table didn't render.
describe('detectByRules: a table row is not a question', () => {
  const MSG = readFileSync(join(__dirname, '../../fixtures/messages/table-header-question.md'), 'utf-8');
  const HEADER = '| Group | Sample wrong | Full pass? |\n|---|---|---|';

  it('a "?" in a table cell asks nothing, and the message keeps its header row', () => {
    expect(detectByRules(MSG)).toMatchObject({ isAsk: false, question: '' });
    const { question, context } = splitQuestion(MSG);
    expect(`${question}\n${context}`).toContain(HEADER);
  });

  it('the question after a table is the question, and the context keeps the whole table', () => {
    const text = `${MSG}\n\nShould I start round 2 now?`;
    expect(detectByRules(text).question).toBe('Should I start round 2 now?');
    expect(splitQuestion(text).context).toContain(HEADER);
  });
});
