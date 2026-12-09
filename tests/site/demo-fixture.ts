// The browser demo's fixtures (npm run demo:web, docs/demo-web.md), as FakeCore fixture JSON. 'demo' is the site's
// invented morning (./fixture.ts) with more of everything, so every feature has something to show: more asks of each
// kind, a thread with code, answered and saved asks, to-dos, an archived and a removed agent, canned summaries, and a
// reply to every send. Invented, like the site's: no real names, hosts, paths or transcripts.
import { siteData } from './fixture';
import type { Ask, SavedAnswer, Session, ThreadItem } from '../../src/shared/types';

const MIN = 60_000;

const AUTH_DIFF = `The token refresh is the part that's failing. The old code compared expiry in seconds against \`Date.now()\` in milliseconds:

\`\`\`ts
// src/session.ts
export function needsRefresh(token: Token, now = Date.now()): boolean {
  return token.expiresAt * 1000 - now < REFRESH_MARGIN_MS;
}
\`\`\`

With that fixed, all 38 session tests pass. I'd like to write the change to \`src/session.ts\`.`;

const ICONS = `The button component is done in three sizes. Before I add icons:

| Set | Icons | Size (gzip) | Matches the type |
|---|---|---|---|
| Outline | 1,240 | 38 KB | yes |
| Filled | 1,240 | 41 KB | mostly |
| Duotone | 860 | 52 KB | no |

Which icon set should the buttons use?`;

export function demoData() {
  const d = siteData();
  // A browser-driving tool takes "Loading…" on screen for a page still loading, and waits for it to go.
  const etl = d.threads['data-etl']!.find((i) => i.text === 'Loading invoices')!;
  etl.text = 'Importing invoices';
  d.sessions.find((s) => s.id === 'data-etl')!.activity = { text: etl.text, ts: etl.ts };
  const ago = (m: number) => d.now - m * MIN;
  const item = (sessionId: string, kind: ThreadItem['kind'], m: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${sessionId}-d${(d.threads[sessionId] ??= []).length}`, sessionId, kind, ts: ago(m), text, ...extra };
    d.threads[sessionId]!.push(it);
    return it;
  };
  const session = (id: string, machine: string, extra: Partial<Session> = {}): void => {
    const ts = Math.max(...(d.threads[id] ?? []).map((i) => i.ts), ago(240));
    d.sessions.push({
      id, machine, name: id, cwd: machine === 'local' ? `/Users/dev/code/${id}` : `/home/dev/${id}`,
      transcriptPath: `/Users/dev/.claude/projects/-Users-dev-code-${id}/${id}.jsonl`, pid: 42000 + d.sessions.length, status: 'idle',
      target: { kind: 'tmux', machine, pane: `%${d.sessions.length + 1}`, label: `${id}:0` }, muted: false, lastActivity: ts, seenAt: ts, ...extra
    });
  };
  const ask = (id: string, a: Partial<Ask> & Pick<Ask, 'kind' | 'sessionId' | 'machine' | 'question' | 'since'>): Ask => {
    const it: Ask = { itemId: null, context: '', options: [], blocked: true, state: 'open', answerItemId: null, closedAt: null, ...a, id };
    d.asks.push(it);
    return it;
  };

  // auth-svc: a permission ask after a thread with code.
  item('auth-svc', 'user', 48, 'Sessions log people out after a minute. Find out why and fix it.', { source: 'terminal' });
  item('auth-svc', 'tools', 46, 'Read 9 files, ran 4 commands');
  item('auth-svc', 'agent', 30, AUTH_DIFF);
  const authAsk = item('auth-svc', 'agent', 7, 'Edit `src/session.ts`?', { askId: 'k-auth' });
  ask('k-auth', { kind: 'permission', sessionId: 'auth-svc', machine: 'local', itemId: authAsk.id, question: authAsk.text, options: ['Yes', "Yes, and don't ask again", 'No'], since: ago(7) });
  session('auth-svc', 'local');

  // design-system: a question prompt with options, after a table.
  item('design-system', 'user', 80, 'Build the button component: three sizes, primary and ghost.', { source: 'terminal' });
  item('design-system', 'tools', 60, 'Edit ×7, Bash ×2');
  const dsAsk = item('design-system', 'agent', 11, ICONS, { askId: 'k-ds' });
  ask('k-ds', { kind: 'question-prompt', sessionId: 'design-system', machine: 'local', itemId: dsAsk.id, question: 'Which icon set should the buttons use?', options: ['Outline', 'Filled', 'Duotone'], since: ago(11) });
  session('design-system', 'local');

  // search-index, on devbox: blocked on you, in words.
  item('search-index', 'user', 130, 'Rebuild the product search index with the new analyzer.', { source: 'terminal' });
  item('search-index', 'tools', 90, 'Ran 6 commands');
  const siAsk = item('search-index', 'agent', 14, 'The new index is built and serving 100% of queries. Should I drop the old index now, or keep it for a day in case we roll back? I will wait for you.', { askId: 'k-si' });
  ask('k-si', { kind: 'text', sessionId: 'search-index', machine: 'devbox', itemId: siAsk.id, question: 'Drop the old index now, or keep it for a day?', context: siAsk.text, since: ago(14) });
  session('search-index', 'devbox');

  // Answered asks, one of them saved.
  const apiQ = item('acme-api', 'agent', 99, 'Should the invoice ids be UUIDs like orders, or numbers?', { askId: 'k-api-ids' });
  const apiA = item('acme-api', 'user', 97, 'UUIDs, the same as orders.', { source: 'app' });
  ask('k-api-ids', { kind: 'text', sessionId: 'acme-api', machine: 'local', itemId: apiQ.id, question: 'UUIDs or numbers for invoice ids?', blocked: false, since: apiQ.ts, state: 'answered', answerItemId: apiA.id, closedAt: apiA.ts });
  const mlQ = item('ml-pipeline', 'agent', 150, 'Which GPU should the eval run use: the A100 or the two L4s?', { askId: 'k-ml-gpu' });
  const mlA = item('ml-pipeline', 'user', 148, 'The A100. Leave the L4s for the batch jobs.', { source: 'app' });
  ask('k-ml-gpu', { kind: 'text', sessionId: 'ml-pipeline', machine: 'gpu-runner', itemId: mlQ.id, question: 'The A100 or the two L4s for the eval run?', since: mlQ.ts, state: 'answered', answerItemId: mlA.id, closedAt: mlA.ts });
  const saved: SavedAnswer[] = [
    { id: 'k-api-ids', askId: 'k-api-ids', question: 'UUIDs or numbers for invoice ids?', answer: apiA.text, sessionName: 'acme-api', savedAt: ago(96) },
    { id: 'k-ml-gpu', askId: 'k-ml-gpu', question: 'The A100 or the two L4s for the eval run?', answer: mlA.text, sessionName: 'ml-pipeline', savedAt: ago(147) }
  ];

  // An archived agent and a removed one.
  item('old-prototype', 'agent', 600, 'The prototype is merged into web-app. Nothing left to do here.', { mark: 'turn-end' });
  session('old-prototype', 'local', { archivedAt: ago(500) });
  item('scratch', 'agent', 900, 'Tried both regex engines: the built-in one is fast enough.', { mark: 'turn-end' });
  session('scratch', 'local', { trashedAt: ago(800) });

  // To-dos: one open, one done.
  const todo = (i: ThreadItem, done: boolean, m: number) => d.todos.push({ itemId: i.id, sessionId: i.sessionId, done, createdAt: ago(m), text: i.text });
  todo(item('web-app', 'agent', 175, 'Follow-up: the sign-up form still needs a Spanish translation.'), false, 170);
  todo(item('infra-tf', 'agent', 200, 'Note: the staging certificate renews on the 1st; check it went through.'), true, 190);

  for (const ts of Object.values(d.threads)) ts.sort((a, b) => a.ts - b.ts);
  const summaries: Record<string, string> = {
    'acme-api': '**Doing**\n- Writing the docs for `GET /invoices` and `GET /invoices/:id`\n\n**Done**\n- Invoice model, migration and handlers, following the orders endpoint\n- 14 tests in `invoices.test.ts`, all passing\n- Cursor pagination\n\n**Blocked or waiting on you**\n- Nothing: it chose cursors and carried on\n\n**Next steps**\n- Open the PR once the docs are in',
    'data-etl': '**Doing**\n- Loading the invoices table, about three quarters through\n\n**Done**\n- orders and customers, row counts matching the source\n\n**Blocked or waiting on you**\n- Nothing\n\n**Next steps**\n- events, in about forty minutes',
    'auth-svc': '**Doing**\n- Waiting to write the fix to `src/session.ts`\n\n**Done**\n- Found the bug: expiry in seconds compared with a time in milliseconds\n- All 38 session tests pass with the fix\n\n**Blocked or waiting on you**\n- Permission to edit `src/session.ts`\n\n**Next steps**\n- Write the change and run the full suite'
  };
  // The rest: one from the thread, so no summary says what the fake model is.
  const firstLine = (t: string) => t.split('\n')[0]!.replace(/[:.]$/, '');
  for (const s of d.sessions) {
    const said = d.threads[s.id]?.filter((i) => i.kind === 'agent') ?? [], open = d.asks.find((a) => a.sessionId === s.id && a.state === 'open');
    if (summaries[s.id] || !said.length) continue;
    const done = said.slice(-3, -1).map((i) => `- ${firstLine(i.text)}`).join('\n') || '- Nothing yet';
    summaries[s.id] = `**Doing**\n- ${s.activity ? firstLine(s.activity.text) : open ? 'Waiting on you' : firstLine(said.at(-1)!.text)}\n\n**Done**\n${done}\n\n**Blocked or waiting on you**\n- ${open ? open.question : 'Nothing'}\n\n**Next steps**\n- ${open ? 'Carry on once you answer' : 'Carry on with the task'}`;
  }
  // Like the receipt Core's sender writes; one serves every send here, so it names no pane or time.
  const sendResult = { ok: true, receipt: 'Typed into its tmux pane' };
  return { ...d, saved, summaries, sendResult, echo: 'Got it. Carrying on with that now.' };
}
