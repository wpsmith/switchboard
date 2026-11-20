// Lavish reviews on one machine (spec 6.4, 6.7): listing, matching each to the session that ran
// `lavish-axi` on its file, review asks, relaying notes nobody received, relaunching and ending.
import net from 'node:net';
import path from 'node:path';
import type { Ask, CommandRunner, Review, SendResult, Session } from '../../shared/types';
import type { Repo } from '../store/repo';
import { resumeArgv } from '../launch/command';
import { lavishFiles, parseLine } from '../transcript/parse';
import { parseLavishList } from './list';
import { matchReview } from './match';

export interface ReviewsDeps {
  repo: Repo;
  /** The machine the reviews are on. */
  runner: CommandRunner;
  projectsDir: string;
  /** Sessions running on this machine now. */
  sessions(): Session[];
  /** Core's send: types the text into the session and records a receipt. */
  send(sessionId: string, text: string): Promise<SendResult>;
  now(): number;
  /** The served page's <title>, or null. */
  title(url: string): Promise<string | null>;
  /** On a remote machine: a local port forwarded to that machine's `remotePort` (openTunnel). */
  tunnel?(remotePort: number): Promise<Tunnel>;
  /** A review ask was raised (it's blocked: an agent is waiting). */
  onAsk?(a: Ask): void;
}

export interface Tunnel {
  localPort: number;
  close(): Promise<void>;
}

// Findings 3: --takeover does no harm with no listener, and the timeout keeps a poll with no notes from waiting forever.
const POLL_FLAGS = ['--takeover', '--timeout-ms', '5000'];
const RUN_MS = 15_000;
const GREP_MS = 120_000;
const held = (detail: string): SendResult => ({ ok: false, held: 'error', detail });
const askId = (id: string): string => `review-${id}`;
const cardId = (id: string): string => `review-${id}`;
const escRe = (s: string): string => s.replace(/[.[\]()*+?{}|^$\\]/g, '\\$&');

export class Reviews {
  /** Review id -> the live session ids when its transcripts were last searched. */
  private searched = new Map<string, Set<string>>();
  /** Notes collected from Lavish that couldn't be typed yet; the next relay sends them without polling. */
  private unsent = new Map<string, { n: number; text: string }>();

  /** Remote port -> its tunnel, opened on first use. */
  private tunnels = new Map<number, Promise<Tunnel>>();

  constructor(private readonly deps: ReviewsDeps) {}

  async poll(): Promise<Review[]> {
    const { repo, runner, now } = this.deps;
    const r = await runner.run(['lavish-axi'], { timeoutMs: RUN_MS });
    const old = new Map(repo.reviews().filter((x) => x.machine === runner.machine).map((x) => [x.id, x]));
    if (r.code !== 0) return [...old.values()];
    const listed = parseLavishList(r.stdout, runner.machine);
    const liveIds = new Set(this.deps.sessions().map((s) => s.id));

    // A new review, or one with no live session once a session it wasn't searched with is running (a relaunch).
    const toSearch = listed.filter((x) => {
      const seen = this.searched.get(x.id);
      const uuid = old.get(x.id)?.lastSessionUuid;
      return !seen || (!(uuid && liveIds.has(uuid)) && [...liveIds].some((id) => !seen.has(id)));
    });
    const found = await this.search(toSearch.map((x) => x.file));
    for (const x of toSearch) this.searched.set(x.id, liveIds);

    const out: Review[] = [];
    for (const x of listed) {
      const prev = old.get(x.id);
      const hit = found.get(x.file);
      const known = toSearch.includes(x) && !prev?.title ? await this.through(x.url).then((u) => this.deps.title(u), () => null) : null;
      const uuid = hit?.uuid ?? prev?.lastSessionUuid ?? null;
      const review: Review = {
        ...x,
        title: known || prev?.title || x.title, // a row stored before titles were kept has an empty one
        pendingNotes: x.pendingNotes + (this.unsent.get(x.id)?.n ?? 0),
        lastSessionUuid: uuid,
        lastSessionCwd: hit?.cwd ?? prev?.lastSessionCwd ?? null,
        sessionId: uuid && liveIds.has(uuid) ? uuid : null
      };
      repo.upsertReview(review);
      // The card sits where the agent opened the review (spec 6.7); stored once.
      if (hit) repo.addItems([{ id: cardId(x.id), sessionId: hit.uuid, kind: 'review', ts: hit.ts, text: review.title, reviewId: x.id }]);
      this.updateAsk(review, prev, now());
      out.push(review);
      old.delete(x.id);
    }
    // Gone from the listing: ended (findings 3).
    for (const gone of old.values()) this.drop(gone.id);
    return out;
  }

  async relayNotes(id: string): Promise<SendResult> {
    const r = this.review(id);
    if (!r) return held('Unknown review');
    const s = this.live(r);
    // Checked before polling: the poll uses the notes up.
    if (!s) return held("The review's session isn't running");
    if (s.target.kind === 'none') return held('Its session is not in tmux or herdr');
    let kept = this.unsent.get(id);
    if (!kept) {
      const p = await this.deps.runner.run(['lavish-axi', 'poll', r.file, ...POLL_FLAGS], { timeoutMs: RUN_MS });
      if (p.code !== 0) return held(`lavish-axi poll failed: ${p.stderr.trim()}`);
      const notes = parsePollNotes(p.stdout);
      if (!notes.length) return held('No notes to send');
      kept = { n: notes.length, text: `My ${notes.length} notes on the review "${r.title}":\n${notes.map((n, i) => `${i + 1}. ${n}`).join('\n')}` };
    }
    const sent = await this.deps.send(s.id, kept.text);
    if (sent.ok) this.unsent.delete(id);
    else this.unsent.set(id, kept);
    return sent;
  }

  async relaunch(id: string): Promise<SendResult> {
    const r = this.review(id);
    if (!r) return held('Unknown review');
    if (this.live(r)) return held('Its session is still running');
    if (!r.lastSessionUuid || !r.lastSessionCwd) return held('No session found for this review');
    const short = r.lastSessionUuid.slice(0, 8);
    const name = `resume-${short}`;
    const res = await this.deps.runner.run(resumeArgv(name, r.lastSessionCwd, r.lastSessionUuid), { timeoutMs: RUN_MS });
    if (res.code !== 0) return held(`tmux failed: ${res.stderr.trim()}`);
    const at = new Date(this.deps.now()).toTimeString().slice(0, 5);
    return { ok: true, receipt: `Resumed session ${short} with claude --resume in tmux session ${name} at ${at}` };
  }

  async end(id: string): Promise<void> {
    const r = this.review(id);
    if (!r) return;
    const res = await this.deps.runner.run(['lavish-axi', 'end', r.file], { timeoutMs: RUN_MS });
    if (res.code !== 0) throw new Error(`lavish-axi end failed: ${res.stderr.trim()}`);
    this.drop(id);
  }

  async urlFor(id: string): Promise<string> {
    const r = this.review(id);
    if (!r) throw new Error('Unknown review');
    return this.through(r.url);
  }

  /** Closes the tunnels. */
  async close(): Promise<void> {
    const open = [...this.tunnels.values()];
    this.tunnels.clear();
    await Promise.all(open.map((t) => t.then((x) => x.close()).catch(() => {})));
  }

  /** The URL as this Mac reaches it: as is locally; on a remote, the same page on the local end of a tunnel (spec 6.7). */
  private async through(url: string): Promise<string> {
    const { tunnel } = this.deps;
    if (!tunnel) return url;
    const u = new URL(url);
    const port = Number(u.port) || 80;
    let t = this.tunnels.get(port);
    // A dropped connection takes the forward's local listener with it; open a new one.
    if (t && !(await t.then((x) => reachable(x.localPort), () => false))) {
      // Concurrent calls all see the same dead tunnel: only the first to get here closes and drops it,
      // the rest take whatever is in the map now (the first one's new tunnel), so none is opened and lost.
      if (this.tunnels.get(port) === t) {
        this.tunnels.delete(port);
        void t.then((x) => x.close()).catch(() => {});
      }
      t = this.tunnels.get(port);
    }
    if (!t) {
      t = tunnel(port);
      this.tunnels.set(port, t);
      t.catch(() => this.tunnels.get(port) === t && this.tunnels.delete(port));
    }
    u.hostname = '127.0.0.1';
    u.port = String((await t).localPort);
    return u.toString();
  }

  private review(id: string): Review | undefined {
    return this.deps.repo.reviews().find((x) => x.id === id && x.machine === this.deps.runner.machine);
  }

  private live(r: Review): Session | undefined {
    return this.deps.sessions().find((s) => s.id === r.lastSessionUuid);
  }

  /** Spec 6.4: a review with a listener, for a live session, is a blocked ask; it closes when the listener stops. */
  private updateAsk(r: Review, prev: Review | undefined, now: number): void {
    const { repo } = this.deps;
    const want = r.listening && r.sessionId !== null;
    const wanted = !!prev && prev.listening && prev.sessionId !== null;
    const a = repo.ask(askId(r.id));
    if (want && (!a || !wanted)) {
      if (a?.state === 'open') return;
      const ask: Ask = {
        id: askId(r.id), sessionId: r.sessionId, machine: r.machine, kind: 'review',
        itemId: repo.item(cardId(r.id)) ? cardId(r.id) : null,
        question: `Review ${r.title} in Lavish`, context: 'Waiting on your notes.', options: [],
        blocked: true, since: now, state: 'open', answerItemId: null, closedAt: null
      };
      repo.upsertAsk(ask);
      this.deps.onAsk?.(ask);
    } else if (!want && a?.state === 'open') repo.upsertAsk({ ...a, state: 'answered', closedAt: now });
  }

  private drop(id: string): void {
    const { repo, now } = this.deps;
    const a = repo.ask(askId(id));
    if (a?.state === 'open') repo.upsertAsk({ ...a, state: 'answered', closedAt: now() });
    repo.deleteReview(id);
    this.unsent.delete(id);
    this.searched.delete(id);
  }

  /**
   * One grep over every transcript for all the files: lines where `lavish-axi` is followed by the file's
   * name. lavishFiles then keeps the calls on the file itself, resolved against the session's folder,
   * and matchReview takes the latest (spec 6.7).
   */
  private async search(files: string[]): Promise<Map<string, { uuid: string; ts: number; cwd: string }>> {
    const out = new Map<string, { uuid: string; ts: number; cwd: string }>();
    if (!files.length) return out;
    const pats = [...new Set(files.map((f) => `lavish-axi [^"]*${escRe(path.basename(f))}`))].flatMap((p) => ['-e', p]);
    const { runner } = this.deps;
    // On a remote, its own ~/.claude/projects: the shell expands $HOME, which a quoted argument can't.
    const argv = runner.machine === 'local'
      ? ['grep', '-rhE', '--include=*.jsonl', ...pats, this.deps.projectsDir]
      : ['sh', '-c', `grep -rhE '--include=*.jsonl' "$@" "$HOME/.claude/projects"`, 'sh', ...pats];
    const g = await runner.run(argv, { timeoutMs: GREP_MS });
    const calls: { sessionUuid: string; ts: number; cwd: string; files: string[]; live: boolean; sessionId: string | null }[] = [];
    for (const line of g.stdout.split('\n')) {
      const e = line ? parseLine(line) : null;
      if (!e?.sessionId) continue;
      const opened = lavishFiles(e).map((f) => path.resolve(e.cwd || '/', f));
      if (opened.length) calls.push({ sessionUuid: e.sessionId, ts: e.ts, cwd: e.cwd, files: opened, live: false, sessionId: null });
    }
    for (const f of files) {
      const uuid = matchReview(f, calls).lastSessionUuid;
      const latest = calls.filter((c) => c.sessionUuid === uuid && c.files.includes(f)).sort((x, y) => y.ts - x.ts)[0];
      if (uuid && latest) out.set(f, { uuid, ts: latest.ts, cwd: latest.cwd });
    }
    return out;
  }
}

const reachable = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1');
    c.setTimeout(1_000);
    c.once('connect', () => (c.destroy(), resolve(true)));
    c.once('error', () => resolve(false));
    c.once('timeout', () => (c.destroy(), resolve(false)));
  });

/** The notes in `lavish-axi poll` output (findings 3): the `prompt` column of each `prompts[N]{...}:` row, in order. */
export function parsePollNotes(stdout: string): string[] {
  const lines = stdout.split('\n');
  const at = lines.findIndex((l) => /^prompts\[\d+\]\{[^}]*\}:$/.test(l));
  if (at < 0) return [];
  const col = lines[at]!.slice(lines[at]!.indexOf('{') + 1, lines[at]!.indexOf('}')).split(',').indexOf('prompt');
  const notes: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('  ')) break;
    const note = csvRow(l.trim())[col]?.trim();
    if (note) notes.push(note);
  }
  return notes;
}

/** One row: bare fields, or double-quoted ones with backslash escapes, as the poll output quotes them. */
function csvRow(row: string): string[] {
  const out: string[] = [];
  for (const m of row.matchAll(/("(?:[^"\\]|\\.)*"|[^,]*)(?:,|$)/g)) {
    if (m.index === row.length && out.length) break;
    out.push(unquote(m[1]!));
  }
  return out;
}

function unquote(f: string): string {
  try {
    return f.startsWith('"') ? (JSON.parse(f) as string) : f;
  } catch {
    return f;
  }
}

/** The page's <title>, as the review's name (A3); null when it has none or can't be fetched. */
export async function pageTitle(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return null;
    const m = /<title[^>]*>([^<]*)<\/title>/i.exec(await res.text());
    const t = m?.[1]!.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]!).trim();
    return t || null;
  } catch {
    return null;
  }
}
