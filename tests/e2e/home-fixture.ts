// The home feed's e2e fixture (plan Task 5): seven open asks, busy and idle agents, a remote and a muted one,
// and feed entries now, earlier today and yesterday. Times are relative to `now` and its local midnight, and squeeze
// to fit when `now` is just after midnight. Specs launch with launchHome, so the window and FakeCore share that `now`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { launchFake, type FakeApp } from './app';
import type { Ask, DeepPartial, FeedEntry, Machine, Review, SendResult, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';

const MIN = 60_000;

// One fixed afternoon for the fixture, the window's clock and FakeCore's, so results never depend on when the suite
// runs. SB_HOME_NOW=HH:MM pins another time that day (23:59, 00:01, ...) and SB_HOME_NOW=real uses the real clock.
const pin = process.env.SB_HOME_NOW;
const [h, m] = (pin && pin !== 'real' ? pin : '15:00').split(':').map(Number);
export const HOME_NOW = pin === 'real' ? Date.now() : new Date(2026, 10, 18, h!, m!).getTime();

/** FakeCore on a homeFixture at `now` (HOME_NOW by default), with the window's clock started at the same instant. */
export async function launchHome(o: Parameters<typeof homeFixture>[0] = {}): Promise<FakeApp> {
  const now = o.now ?? HOME_NOW;
  const f = await launchFake(homeFixture({ ...o, now }));
  await f.window.clock.install({ time: now });
  await f.window.reload();
  await f.window.locator('html[data-keys-ready]').waitFor({ state: 'attached' }); // as launchFake: shortcuts wait for the bindings
  return f;
}
const NAMES = ['api-7a', 'docs-91', 'eval-12', 'ingest-4c', 'infra-5e', 'song-7e', 'web-b8', 'old-3d'] as const;
type Name = (typeof NAMES)[number];

const TABLE = `Here's where the export stands.

| Table | Rows | Exported | Status |
|---|---|---|---|
| orders | 1,204,331 | 1,204,331 | done |
| customers | 88,120 | 88,120 | done |
| invoices | 402,990 | 310,004 | running |
| audit_log | 9,880,112 | 0 | waiting |

The invoices table is about three quarters through. The audit log is next; at this rate it takes about forty minutes. Nothing has failed so far, and the row counts match the source for every finished table.`;

export function homeFixture(o: { now?: number; settings?: DeepPartial<Settings>; sendResult?: SendResult; empty?: boolean; longApi?: boolean } = {}): string {
  const now = o.now ?? Date.now();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const d0 = midnight.getTime(), t = now - d0;
  const yesterday = new Date(d0);
  yesterday.setDate(yesterday.getDate() - 1);
  const y12 = yesterday.getTime() + 12 * 60 * MIN;
  // `fresh` is at most 100 minutes ago, so api-7a's update exchange always comes after its ask (112 minutes ago)
  // and never among the 3 items Focus shows before it. `step` spaces runs of entries: a minute, or less just after
  // midnight, so the eval runs stay before `seen` and the new entries before `now`.
  const seen = d0 + t / 2, fresh = now - Math.min(t / 4, 100 * MIN), early = d0 + t / 4, step = Math.min(MIN, t / 16);
  const ago = (m: number) => now - m * MIN;

  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'build-box', label: 'build-box', state: 'connected', since: ago(600), enabled: true },
    { id: 'gpu-box', label: 'gpu-box', state: 'signed-out', since: ago(50), enabled: true, cloud: 'aws', awsProfile: 'dev', awsRegion: 'eu-west-1' }
  ];
  const busy = new Set<Name>(['api-7a', 'docs-91', 'eval-12', 'old-3d']);
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(NAMES.map((n) => [n, []]));
  const item = (n: Name, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${n}-${threads[n].length}`, sessionId: n, kind, ts, text, ...extra };
    threads[n].push(it);
    return it;
  };

  // api-7a's ask, with 6 items before it and 3 after (Focus's context).
  item('api-7a', 'user', ago(130), 'Export the reporting tables to the new warehouse.', { source: 'app' });
  item('api-7a', 'agent', ago(128), 'Starting with the schema. I will copy each table, then check the row counts.');
  item('api-7a', 'tools', ago(126), 'Read 4 files, ran 2 commands');
  item('api-7a', 'agent', ago(120), 'The schema copied cleanly. Moving on to the data.');
  item('api-7a', 'tools', ago(116), 'Ran 3 commands');
  item('api-7a', 'agent', ago(114), 'Some rows in `orders` have a null `customer_id`.');
  const apiAsk = item('api-7a', 'agent', ago(112), 'Should I exclude the rows with a null customer, or include them? I will exclude them for now and carry on.', { askId: 'k-api' });
  // longApi: 800 messages after it, so the ask's message is past the thread's newest page (THREAD_PAGE)
  for (let n = 0; o.longApi && n < 800; n++) item('api-7a', 'agent', ago(112) + (n + 1) * 10, `Progress note ${n}`);
  item('api-7a', 'tools', ago(100), 'Ran 5 commands');
  item('api-7a', 'agent', ago(60), 'Orders and customers are done.');
  item('api-7a', 'tools', now - 2 * step, 'Exporting invoices');

  const askItem = (n: Name, m: number, text: string, askId: string) => item(n, 'agent', ago(m), text, { askId });
  const songAsk = askItem('song-7e', 22, 'Which key should the chorus use?', 'k-song');
  const docsRv = item('docs-91', 'review', ago(14), '', { reviewId: 'rv-docs' });
  const ingestAsk = askItem('ingest-4c', 9, 'API Error: 529 Overloaded', 'k-ingest');
  const infraAsk = askItem('infra-5e', 6, 'Which region should the new bucket go in? I will wait for you.', 'k-infra');
  const webAsk = askItem('web-b8', 3, 'Run `npm install` in /Users/me/Projects/demo/web?', 'k-web');

  // The feed: new (after homeSeenAt), earlier today and yesterday.
  const feed: FeedEntry[] = [];
  const asked = item('api-7a', 'user', fresh - step, 'Give me an update on the export.', { source: 'app' });
  feed.push({ item: item('api-7a', 'agent', fresh, TABLE, { mark: 'update' }), asked });
  const docsAsked = item('docs-91', 'user', fresh - 2 * step, 'How far along are the docs?', { source: 'terminal' });
  feed.push({ item: item('docs-91', 'agent', fresh + step, 'Two of the five pages are written; the API page is next.', { mark: 'update' }), asked: docsAsked });
  feed.push({ item: item('old-3d', 'agent', fresh + 2 * step, 'Cleaned up the old branches.', { mark: 'turn-end' }) });
  for (let i = 0; i < 3; i++) feed.push({ item: item('eval-12', 'agent', early + i * step, `Eval run ${i + 1} finished: ${90 + i}% pass.`, { mark: 'turn-end' }) });
  item('eval-12', 'tools', now - step, 'Running eval run 4');
  feed.push({ item: item('web-b8', 'agent', y12, 'The landing page builds again.', { mark: 'turn-end' }) });
  const yAsked = item('ingest-4c', 'user', y12 + 10 * MIN, 'Status?', { source: 'app' });
  feed.push({ item: item('ingest-4c', 'agent', y12 + 11 * MIN, 'The nightly import is at 60%.', { mark: 'update' }), asked: yAsked });
  for (const ts of Object.values(threads)) ts.sort((a, b) => a.ts - b.ts);
  feed.sort((a, b) => b.item.ts - a.item.ts);

  // Seen up to the last item, except eval-12 (2 unread) and the two agents whose updates are new.
  const unseen: Partial<Record<Name, number>> = { 'eval-12': early + step / 2, 'api-7a': seen, 'docs-91': seen };
  const last = (n: Name) => Math.max(...threads[n].map((i) => i.ts), ago(240));
  const sessions: Session[] = NAMES.map((n) => {
    const word = n.split('-')[0];
    const items = threads[n];
    const act = [...items].reverse().find((i) => i.kind === 'agent' || i.kind === 'tools');
    return {
      id: n,
      machine: n === 'eval-12' ? 'build-box' : 'local',
      name: n,
      cwd: `/Users/me/Projects/demo/${word}`,
      transcriptPath: `/Users/me/.claude/projects/-Users-me-Projects-demo-${word}/${n}.jsonl`,
      pid: 52000 + NAMES.indexOf(n),
      status: busy.has(n) ? 'busy' : 'idle',
      target: n === 'infra-5e' ? { kind: 'none' } : { kind: 'tmux', machine: n === 'eval-12' ? 'build-box' : 'local', pane: `%${NAMES.indexOf(n) + 1}`, label: `${word}:0` },
      muted: n === 'old-3d',
      lastActivity: last(n),
      seenAt: unseen[n] ?? last(n),
      ...(busy.has(n) && act ? { activity: { text: act.text, ts: act.ts } } : {})
    };
  });

  const ask = (id: string, a: Partial<Ask> & Pick<Ask, 'kind' | 'machine' | 'question' | 'blocked' | 'since'>): Ask =>
    ({ id, sessionId: null, itemId: null, context: '', options: [], state: 'open', answerItemId: null, closedAt: null, ...a });
  const asks: Ask[] = [
    ask('k-gpu', { kind: 'machine', machine: 'gpu-box', question: 'AWS sign-in expired. Sign in so the app can read and reply to sessions there again.', blocked: true, since: ago(50) }),
    ask('k-song', { kind: 'question-prompt', sessionId: 'song-7e', machine: 'local', itemId: songAsk.id, question: songAsk.text, options: ['C major', 'A minor', 'G major'], blocked: true, since: ago(22) }),
    ask('k-docs', { kind: 'review', sessionId: 'docs-91', machine: 'local', itemId: docsRv.id, question: 'Review "Docs outline: two layouts"', blocked: true, since: ago(14) }),
    ask('k-ingest', { kind: 'failure', sessionId: 'ingest-4c', machine: 'local', itemId: ingestAsk.id, question: 'The turn stopped with an error.', context: ingestAsk.text, blocked: true, since: ago(9) }),
    ask('k-infra', { kind: 'text', sessionId: 'infra-5e', machine: 'local', itemId: infraAsk.id, question: 'Which region should the new bucket go in?', context: infraAsk.text, blocked: true, since: ago(6) }),
    ask('k-web', { kind: 'permission', sessionId: 'web-b8', machine: 'local', itemId: webAsk.id, question: webAsk.text, options: ['Yes', "Yes, and don't ask again", 'No'], blocked: true, since: ago(3) }),
    ask('k-api', { kind: 'text', sessionId: 'api-7a', machine: 'local', itemId: apiAsk.id, question: 'Should I exclude the rows with a null customer, or include them?', context: apiAsk.text, options: ['Exclude them', 'Include them'], blocked: false, since: ago(112) })
  ];
  const reviews: Review[] = [{
    id: 'rv-docs', machine: 'local', file: '/Users/me/Projects/demo/docs/.lavish/outline.html', url: 'http://127.0.0.1:4387/session/0000000000000001',
    title: 'Docs outline: two layouts', status: 'open', pendingNotes: 0, listening: true, sessionId: 'docs-91', lastSessionUuid: 'docs-91', lastSessionCwd: '/Users/me/Projects/demo/docs'
  }];

  const s = o.settings ?? {};
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true, setupOffered: true, ...s, home: { ...DEFAULT_SETTINGS.home, ...s.home }, homeSeenAt: s.homeSeenAt ?? seen } as Settings;
  const snap: Snapshot & { threads: typeof threads; feed: FeedEntry[]; sendResult: SendResult; closeOnAnswer: boolean; now: number } = {
    version: '0.0.0-test',
    machines,
    sessions: o.empty ? [] : sessions,
    asks: o.empty ? [] : asks,
    todos: [],
    reviews: o.empty ? [] : reviews,
    settings,
    classifierStatus: 'model',
    configProblems: [],
    threads: o.empty ? {} : threads,
    feed: o.empty ? [] : feed,
    sendResult: o.sendResult ?? { ok: true, receipt: 'Typed "Exclude them" into tmux pane api:0 at 11:42' },
    closeOnAnswer: true,
    now
  };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-home-')), 'home.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}
