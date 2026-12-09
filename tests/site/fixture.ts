// The marketing site's FakeCore fixture (site/, npm run site:shots): invented sessions, folders, machines, messages
// and asks, so no screenshot ever shows a real transcript, host or name. Shaped like tests/e2e/home-fixture.ts; times
// are relative to `now`, which the shots pin, with the window's clock, to one fixed morning.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import type { Ask, DeepPartial, FeedEntry, Machine, Review, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';

const MIN = 60_000;
export const SITE_NOW = new Date(2026, 10, 18, 10, 40).getTime();

const NAMES = ['acme-api', 'docs-site', 'ml-pipeline', 'web-app', 'infra-tf', 'data-etl', 'mobile-app', 'billing-svc'] as const;
type Name = (typeof NAMES)[number];
const WHERE: Record<Name, 'local' | 'devbox' | 'gpu-runner'> = {
  'acme-api': 'local', 'docs-site': 'local', 'ml-pipeline': 'gpu-runner', 'web-app': 'local',
  'infra-tf': 'devbox', 'data-etl': 'devbox', 'mobile-app': 'local', 'billing-svc': 'local'
};
const BUSY = new Set<Name>(['acme-api', 'data-etl', 'mobile-app', 'docs-site']);

const ETL_TABLE = `Here's where the nightly import stands.

| Table | Rows | Loaded | Status |
|---|---|---|---|
| orders | 1,204,331 | 1,204,331 | done |
| customers | 88,120 | 88,120 | done |
| invoices | 402,990 | 310,004 | running |
| events | 9,880,112 | 0 | waiting |

Invoices are about three quarters through. Events are next, at about forty minutes. Row counts match the source for every finished table.`;

const API_PLAN = `The \`/invoices\` endpoint is in. Here's what changed:

- **\`GET /invoices\`** lists invoices for the signed-in account, newest first
- **\`GET /invoices/:id\`** returns one, with its line items
- Both are covered in \`invoices.test.ts\` (14 tests, all passing)

One thing left before I open the PR: how should the list paginate?`;

export type SiteData = Snapshot & { threads: Record<string, ThreadItem[]>; feed: FeedEntry[]; closeOnAnswer: boolean; now: number };

/** The fixture as a file, for SWITCHBOARD_FAKE. */
export function siteFixture(o: { now?: number; settings?: DeepPartial<Settings> } = {}): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-site-')), 'site.json');
  fs.writeFileSync(file, JSON.stringify(siteData(o)));
  return file;
}

/** The fixture itself; the browser demo (scripts/demo-web.ts) builds on it. */
export function siteData(o: { now?: number; settings?: DeepPartial<Settings> } = {}): SiteData {
  const now = o.now ?? SITE_NOW;
  const ago = (m: number) => now - m * MIN;
  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'devbox', label: 'devbox', state: 'connected', since: ago(600), enabled: true },
    { id: 'gpu-runner', label: 'gpu-runner', state: 'connected', since: ago(400), enabled: true }
  ];
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(NAMES.map((n) => [n, []]));
  const item = (n: Name, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${n}-${threads[n].length}`, sessionId: n, kind, ts, text, ...extra };
    threads[n].push(it);
    return it;
  };

  // acme-api: the thread the reply shot opens.
  item('acme-api', 'user', ago(95), 'Add an invoices endpoint to the API, with tests. Follow the orders endpoint.', { source: 'terminal' });
  item('acme-api', 'agent', ago(93), 'Reading the orders endpoint first so the new one matches it.');
  item('acme-api', 'tools', ago(91), 'Read 6 files, ran 2 commands');
  item('acme-api', 'agent', ago(70), 'The model and the migration are done. Writing the handlers now.');
  item('acme-api', 'tools', ago(52), 'Edit ×4, Bash ×3');
  const apiAsk = item('acme-api', 'agent', ago(38), `${API_PLAN} Cursors or page numbers? I'll use cursors for now and carry on.`, { askId: 'k-api' });
  item('acme-api', 'tools', ago(20), 'Ran 3 commands');
  item('acme-api', 'agent', ago(6), 'Cursor pagination is in. Writing the docs for both routes.');

  const mlAsk = item('ml-pipeline', 'agent', ago(31), 'The eval set is ready. Which learning-rate schedule should the fine-tune run use?', { askId: 'k-ml' });
  const docsRv = item('docs-site', 'review', ago(17), '', { reviewId: 'rv-docs' });
  const infraAsk = item('infra-tf', 'agent', ago(12), 'The plan is ready. Which region should the staging cluster go in? I will wait for you.', { askId: 'k-infra' });
  const webAsk = item('web-app', 'agent', ago(4), 'Run `npm run db:migrate` in ~/code/web-app?', { askId: 'k-web' });
  const billAsk = item('billing-svc', 'agent', ago(9), 'API Error: 529 Overloaded', { askId: 'k-bill' });

  const feed: FeedEntry[] = [];
  const etlAsked = item('data-etl', 'user', ago(26), 'How far along is the import?', { source: 'app', mark: 'status' });
  feed.push({ item: item('data-etl', 'agent', ago(25), ETL_TABLE, { mark: 'update' }), asked: etlAsked });
  item('data-etl', 'tools', ago(2), 'Loading invoices');
  // "staging" in three sessions on three machines: the search shot's query.
  item('data-etl', 'agent', ago(60), 'The staging tables are truncated and ready for tonight\'s load.');
  item('ml-pipeline', 'agent', ago(120), 'Pushed checkpoint 3 to the staging bucket. Eval loss is down to 1.82.');
  item('web-app', 'agent', ago(170), 'Deployed the sign-up form to staging. The preview link is in the PR.');
  feed.push({ item: item('mobile-app', 'agent', ago(15), 'The iOS snapshot tests pass on every device size. Moving on to Android.', { mark: 'turn-end' }) });
  item('mobile-app', 'tools', ago(1), 'Running the Android snapshot tests');
  feed.push({ item: item('docs-site', 'agent', ago(18), 'Two layouts for the pricing page are up for review. The second one keeps the plan table above the fold.', { mark: 'turn-end' }) });
  feed.push({ item: item('ml-pipeline', 'agent', ago(140), 'Tokenised the new corpus: 2.1M examples, 4% held out for eval.', { mark: 'turn-end' }) });
  feed.push({ item: item('web-app', 'agent', ago(180), 'The sign-up form validates on blur now, and the error text is read out by screen readers.', { mark: 'turn-end' }) });
  for (const ts of Object.values(threads)) ts.sort((a, b) => a.ts - b.ts);
  feed.sort((a, b) => b.item.ts - a.item.ts);

  const seen = ago(30);
  const last = (n: Name) => Math.max(...threads[n].map((i) => i.ts), ago(240));
  const sessions: Session[] = NAMES.map((n, i) => {
    const m = WHERE[n];
    const act = [...threads[n]].reverse().find((x) => x.kind === 'agent' || x.kind === 'tools');
    return {
      id: n,
      machine: m,
      name: n,
      cwd: m === 'local' ? `/Users/dev/code/${n}` : `/home/dev/${n}`,
      transcriptPath: `/Users/dev/.claude/projects/-Users-dev-code-${n}/${n}.jsonl`,
      pid: 41000 + i,
      status: BUSY.has(n) ? 'busy' : 'idle',
      target: { kind: 'tmux', machine: m, pane: `%${i + 1}`, label: `${n}:0` },
      muted: false,
      lastActivity: last(n),
      seenAt: n === 'data-etl' || n === 'mobile-app' ? seen : last(n),
      ...(BUSY.has(n) && act ? { activity: { text: act.text, ts: act.ts } } : {})
    };
  });

  const ask = (id: string, a: Partial<Ask> & Pick<Ask, 'kind' | 'machine' | 'question' | 'blocked' | 'since'>): Ask =>
    ({ id, sessionId: null, itemId: null, context: '', options: [], state: 'open', answerItemId: null, closedAt: null, ...a });
  const asks: Ask[] = [
    ask('k-api', { kind: 'text', sessionId: 'acme-api', machine: 'local', itemId: apiAsk.id, question: 'Should the invoice list paginate with cursors or page numbers?', context: "I'll use cursors for now and carry on.", options: ['Cursors', 'Page numbers'], blocked: false, since: ago(38) }),
    ask('k-ml', { kind: 'question-prompt', sessionId: 'ml-pipeline', machine: 'gpu-runner', itemId: mlAsk.id, question: mlAsk.text, options: ['Cosine', 'Linear warmup', 'Constant'], blocked: true, since: ago(31) }),
    ask('k-docs', { kind: 'review', sessionId: 'docs-site', machine: 'local', itemId: docsRv.id, question: 'Review "Pricing page: two layouts"', blocked: true, since: ago(17) }),
    ask('k-infra', { kind: 'text', sessionId: 'infra-tf', machine: 'devbox', itemId: infraAsk.id, question: 'Which region should the staging cluster go in?', context: infraAsk.text, blocked: true, since: ago(12) }),
    ask('k-bill', { kind: 'failure', sessionId: 'billing-svc', machine: 'local', itemId: billAsk.id, question: 'The turn stopped with an error.', context: billAsk.text, blocked: true, since: ago(9) }),
    ask('k-web', { kind: 'permission', sessionId: 'web-app', machine: 'local', itemId: webAsk.id, question: webAsk.text, options: ['Yes', "Yes, and don't ask again", 'No'], blocked: true, since: ago(4) })
  ];
  const reviews: Review[] = [{
    id: 'rv-docs', machine: 'local', file: '/Users/dev/code/docs-site/.lavish/pricing.html', url: 'http://127.0.0.1:4387/session/0000000000000002',
    title: 'Pricing page: two layouts', status: 'open', pendingNotes: 0, listening: true, sessionId: 'docs-site', lastSessionUuid: 'docs-site', lastSessionCwd: '/Users/dev/code/docs-site'
  }];

  const s = o.settings ?? {};
  const settings = {
    ...DEFAULT_SETTINGS, hooksOffered: true, ...s,
    classifier: { provider: 'ollama', model: 'qwen3' },
    cli: { ...DEFAULT_SETTINGS.cli, installed: true },
    home: { ...DEFAULT_SETTINGS.home, ...s.home },
    appearance: { ...DEFAULT_SETTINGS.appearance, ...s.appearance },
    homeSeenAt: seen
  } as Settings;
  return {
    version: JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')).version,
    machines, sessions, asks, todos: [], reviews, settings,
    classifierStatus: 'model',
    modelSetup: { state: 'ready', models: ['qwen3', 'llama3.2:3b'] },
    configProblems: [], statusFacts: {},
    threads, feed, closeOnAnswer: true, now
  };
}
