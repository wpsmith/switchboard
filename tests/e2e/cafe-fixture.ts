// MOCK: FakeCore. The Café's e2e fixture: agents in every state, ten or thirty.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { launchFake, type FakeApp } from './app';
import type { Ask, DeepPartial, Machine, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import type { StatusFacts } from '../../src/shared/status';

const MIN = 60_000;
const NOW = Date.now();
const ago = (m: number) => NOW - m * MIN;

/** Session ids by state in the ten fixture. */
export const TEN = {
  queued: ['ml-pipeline', 'question-bot', 'docs-91'],
  working: ['api-7a', 'eval-12', 'ingest-4c', 'web-b8'],
  resting: ['old-3d', 'etl-nightly'],
  archived: ['pdf-render'], // shown outside
  away: 'log-rotate', // archived but past cafeArchivedShown limit
  pending: 'api-7a', // has a pending status ask
  ended: 'backup-3f',
  trashed: 'sync-7b'
} as const;

type TenName = typeof TEN.queued[number] | typeof TEN.working[number] | typeof TEN.resting[number] | typeof TEN.archived[number] | typeof TEN.away | typeof TEN.ended | typeof TEN.trashed;

/** Builds a Café fixture as a temp JSON file: ten or thirty agents, with the specified archived count and settings. */
export function cafeSnapshot(o: { agents?: 'ten' | 'thirty'; archived?: number; settings?: DeepPartial<Settings> } = {}): string {
  const agents = o.agents ?? 'ten';
  const archivedCount = o.archived ?? 1;

  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'devbox', label: 'devbox', state: 'signed-out', since: ago(50), enabled: true },
    { id: 'gpu-runner', label: 'gpu-runner', state: 'unreachable', since: ago(100), enabled: true }
  ];

  const threads: Record<string, ThreadItem[]> = {};
  const item = (n: TenName, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    if (!threads[n]) threads[n] = [];
    const it: ThreadItem = { id: `${n}-${threads[n].length}`, sessionId: n, kind, ts, text, ...extra };
    threads[n].push(it);
    return it;
  };

  // Queued agents
  const mlAsk = item('ml-pipeline', 'agent', ago(45), 'Run npm install in /Users/me/Projects/demo/ml-pipeline?', { askId: 'k-ml' });
  const questionAsk = item('question-bot', 'agent', ago(30), 'Which dataset should I use for training?', { askId: 'k-question' });
  const docsAsk = item('docs-91', 'agent', ago(20), 'Should I commit these changes now?', { askId: 'k-docs' });

  // Working agents
  item('api-7a', 'user', ago(100), 'Build the new API endpoint.', { source: 'app' });
  item('api-7a', 'agent', ago(98), 'Starting with the route handler.');
  item('api-7a', 'tools', ago(95), 'Read 3 files');
  item('api-7a', 'agent', ago(90), 'The endpoint is scaffolded. Working on the validation.');

  item('eval-12', 'user', ago(80), 'Run the eval suite.', { source: 'terminal' });
  item('eval-12', 'tools', ago(75), 'Running tests');

  item('ingest-4c', 'user', ago(60), 'Ingest the new data files.', { source: 'app' });
  item('ingest-4c', 'agent', ago(58), 'Processing batch 1 of 5.');
  item('ingest-4c', 'tools', ago(55), 'Ran 2 commands');

  item('web-b8', 'user', ago(40), 'Fix the navigation bug.', { source: 'terminal' });
  item('web-b8', 'agent', ago(38), 'Found the issue in the router.');
  item('web-b8', 'tools', ago(35), 'Read 2 files');

  // Resting agents
  item('old-3d', 'user', ago(200), 'Clean up old branches.', { source: 'terminal' });
  item('old-3d', 'agent', ago(198), 'Deleted 5 merged branches.', { mark: 'turn-end' });

  item('etl-nightly', 'user', ago(180), 'Run the nightly ETL job.', { source: 'app' });
  item('etl-nightly', 'agent', ago(175), 'ETL job completed successfully.', { mark: 'turn-end' });

  // Archived agents
  item('pdf-render', 'user', ago(300), 'Render the PDF report.', { source: 'terminal' });
  item('pdf-render', 'agent', ago(298), 'PDF generated at /Users/me/reports/output.pdf.', { mark: 'turn-end' });

  item('log-rotate', 'user', ago(350), 'Rotate the application logs.', { source: 'terminal' });
  item('log-rotate', 'agent', ago(348), 'Logs rotated and compressed.', { mark: 'turn-end' });

  // Ended agent
  item('backup-3f', 'user', ago(400), 'Backup the database.', { source: 'app' });
  item('backup-3f', 'agent', ago(398), 'Backup completed.', { mark: 'turn-end' });

  // Trashed agent
  item('sync-7b', 'user', ago(500), 'Sync files to S3.', { source: 'terminal' });
  item('sync-7b', 'agent', ago(498), 'Files synced successfully.', { mark: 'turn-end' });

  const sessions: Session[] = [
    // Queued
    { id: 'ml-pipeline', machine: 'local', name: 'ml-pipeline', cwd: '/Users/me/Projects/demo/ml', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-ml/ml-pipeline.jsonl', pid: 52001, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%1', label: 'ml:0' }, muted: false, lastActivity: ago(45), seenAt: ago(45) },
    { id: 'question-bot', machine: 'local', name: 'question-bot', cwd: '/Users/me/Projects/demo/bot', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-bot/question-bot.jsonl', pid: 52002, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%2', label: 'bot:0' }, muted: false, lastActivity: ago(30), seenAt: ago(30) },
    { id: 'docs-91', machine: 'local', name: 'docs-91', cwd: '/Users/me/Projects/demo/docs', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-docs/docs-91.jsonl', pid: 52003, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%3', label: 'docs:0' }, muted: false, lastActivity: ago(20), seenAt: ago(20) },
    // Working
    { id: 'api-7a', machine: 'local', name: 'api-7a', cwd: '/Users/me/Projects/demo/api', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-api/api-7a.jsonl', pid: 52004, status: 'busy', target: { kind: 'tmux', machine: 'local', pane: '%4', label: 'api:0' }, muted: false, lastActivity: ago(90), seenAt: ago(90), activity: { text: 'The endpoint is scaffolded. Working on the validation.', ts: ago(90) } },
    { id: 'eval-12', machine: 'local', name: 'eval-12', cwd: '/Users/me/Projects/demo/eval', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-eval/eval-12.jsonl', pid: 52005, status: 'busy', target: { kind: 'tmux', machine: 'local', pane: '%5', label: 'eval:0' }, muted: false, lastActivity: ago(75), seenAt: ago(75), activity: { text: 'Running tests', ts: ago(75) } },
    { id: 'ingest-4c', machine: 'local', name: 'ingest-4c', cwd: '/Users/me/Projects/demo/ingest', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-ingest/ingest-4c.jsonl', pid: 52006, status: 'busy', target: { kind: 'tmux', machine: 'local', pane: '%6', label: 'ingest:0' }, muted: false, lastActivity: ago(55), seenAt: ago(55), activity: { text: 'Ran 2 commands', ts: ago(55) } },
    // web-b8 on gpu-runner (unreachable = offline)
    { id: 'web-b8', machine: 'gpu-runner', name: 'web-b8', cwd: '/Users/me/Projects/demo/web', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-web/web-b8.jsonl', pid: 52007, status: 'busy', target: { kind: 'tmux', machine: 'gpu-runner', pane: '%7', label: 'web:0' }, muted: false, lastActivity: ago(35), seenAt: ago(35), activity: { text: 'Read 2 files', ts: ago(35) } },
    // Resting
    { id: 'old-3d', machine: 'local', name: 'old-3d', cwd: '/Users/me/Projects/demo/old', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-old/old-3d.jsonl', pid: 52008, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%8', label: 'old:0' }, muted: false, lastActivity: ago(198), seenAt: ago(198) },
    { id: 'etl-nightly', machine: 'local', name: 'etl-nightly', cwd: '/Users/me/Projects/demo/etl', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-etl/etl-nightly.jsonl', pid: 52009, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%9', label: 'etl:0' }, muted: false, lastActivity: ago(175), seenAt: ago(175) },
    // Archived (shown)
    { id: 'pdf-render', machine: 'local', name: 'pdf-render', cwd: '/Users/me/Projects/demo/pdf', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-pdf/pdf-render.jsonl', pid: null, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%10', label: 'pdf:0' }, muted: false, lastActivity: ago(298), seenAt: ago(298), archivedAt: ago(290) },
    // Archived (away - past the shown limit)
    { id: 'log-rotate', machine: 'local', name: 'log-rotate', cwd: '/Users/me/Projects/demo/logs', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-logs/log-rotate.jsonl', pid: null, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%11', label: 'logs:0' }, muted: false, lastActivity: ago(348), seenAt: ago(348), archivedAt: ago(340) },
    // Ended
    { id: 'backup-3f', machine: 'local', name: 'backup-3f', cwd: '/Users/me/Projects/demo/backup', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-backup/backup-3f.jsonl', pid: null, status: 'ended', target: { kind: 'none' }, muted: false, lastActivity: ago(398), seenAt: ago(398) },
    // Trashed
    { id: 'sync-7b', machine: 'local', name: 'sync-7b', cwd: '/Users/me/Projects/demo/sync', transcriptPath: '/Users/me/.claude/projects/-Users-me-Projects-demo-sync/sync-7b.jsonl', pid: null, status: 'ended', target: { kind: 'none' }, muted: false, lastActivity: ago(498), seenAt: ago(498), trashedAt: ago(490) }
  ];

  const ask = (id: string, a: Partial<Ask> & Pick<Ask, 'kind' | 'machine' | 'question' | 'blocked' | 'since'>): Ask =>
    ({ id, sessionId: null, itemId: null, context: '', options: [], state: 'open', answerItemId: null, closedAt: null, ...a });

  const asks: Ask[] = [
    // Machine asks
    ask('k-devbox', { kind: 'machine', machine: 'devbox', question: 'Sign in to devbox so the app can read and reply to sessions there.', blocked: true, since: ago(50) }),
    // Queued asks
    ask('k-ml', { kind: 'permission', sessionId: 'ml-pipeline', machine: 'local', itemId: mlAsk.id, question: mlAsk.text, options: ['Yes', "Yes, and don't ask again", 'No'], blocked: true, since: ago(45) }),
    ask('k-question', { kind: 'question-prompt', sessionId: 'question-bot', machine: 'local', itemId: questionAsk.id, question: questionAsk.text, options: ['Dataset A', 'Dataset B', 'Dataset C'], blocked: true, since: ago(30) }),
    ask('k-docs', { kind: 'text', sessionId: 'docs-91', machine: 'local', itemId: docsAsk.id, question: docsAsk.text, options: ['Commit now', 'Wait'], blocked: true, since: ago(20) })
  ];

  // Status facts: api-7a has a pending status ask
  const statusFacts: Record<string, StatusFacts> = {
    'api-7a': {
      pending: { ts: ago(5) },
      since: ago(100)
    }
  };

  const s = o.settings ?? {};
  const settings = {
    ...DEFAULT_SETTINGS,
    hooksOffered: true,
    setupOffered: true,
    ...s,
    beta: { ...DEFAULT_SETTINGS.beta, cafe: true, cafeArchivedShown: archivedCount, ...s.beta },
    home: { ...DEFAULT_SETTINGS.home, ...s.home }
  } as Settings;

  const snap: Snapshot & { threads: typeof threads; now: number } = {
    version: '0.0.0-test',
    machines,
    sessions,
    asks,
    todos: [],
    reviews: [],
    settings,
    classifierStatus: 'model',
    configProblems: [],
    statusFacts,
    threads,
    now: NOW
  };

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-cafe-')), 'cafe.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

/** Launches on a Café fixture, switches to the Café view, and waits for the map to load. */
export async function launchCafe(o: Parameters<typeof cafeSnapshot>[0] & { args?: string[]; reducedMotion?: boolean } = {}): Promise<FakeApp> {
  const { args, reducedMotion, ...snapOpts } = o;
  const fixture = cafeSnapshot(snapOpts);
  const app = await launchFake(fixture, args ?? []);

  if (reducedMotion) {
    await app.window.emulateMedia({ reducedMotion: 'reduce' });
  }

  // Press ⌘4 to open the Café
  await app.window.keyboard.press('Meta+4');

  // Wait for the café map to appear
  await app.window.locator('.cafe-map').waitFor({ state: 'attached', timeout: 5000 });

  return app;
}

/** Reads character data from the overlay buttons: id, name, state, and cell. Until T2.4 implements overlay, returns empty. */
export async function chars(w: Page): Promise<{ id: string; name: string; state: string; cell: string }[]> {
  // ponytail: T2.4 will add overlay buttons with data-id, data-state, data-cell; until then, empty array
  const buttons = await w.locator('.cafe-overlay button[data-id][data-state][data-cell]').all();
  const result: { id: string; name: string; state: string; cell: string }[] = [];

  for (const btn of buttons) {
    const id = await btn.getAttribute('data-id');
    const state = await btn.getAttribute('data-state');
    const cell = await btn.getAttribute('data-cell');
    const name = await btn.textContent();

    if (id && state && cell && name) {
      result.push({ id, name: name.trim(), state, cell });
    }
  }

  return result;
}
