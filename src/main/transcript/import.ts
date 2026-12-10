import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { Ask, Session } from '../../shared/types';
import type { Repo } from '../store/repo';
import type { AskDetector } from '../asks/detector';
import { closeOnToolResult, closeOnUserMessage, fromHistory } from '../asks/lifecycle';
import { firstEntrypoint } from '../sessions/registry';
import { nextItems, parseLine, extractAgentName, type TranscriptEntry } from './parse';
import { joinSourceLine } from './images';

const MACHINE = 'local';

/**
 * First launch (spec 6.2): reads each transcript in `<projectsDir>/<folder>/<id>.jsonl` from its stored
 * offset, storing thread text, asks (over 48 h old they come in handled) and an ended session, then sets
 * the offset to the end of its last complete line, the file's size, so followers carry on from there.
 * Line by line and rules-only, so memory stays bounded however big a transcript is (Review Focus 5).
 */
export async function importAll(
  projectsDir: string,
  repo: Repo,
  detector: AskDetector,
  now: number,
  onProgress?: (done: number, total: number) => void,
  agentNames?: Map<string, string>
): Promise<{ files: number; items: number }> {
  const files = transcripts(projectsDir);
  const sessions = new Map(repo.listSessions().map((s) => [s.id, s]));
  let items = 0;
  for (const [i, file] of files.entries()) {
    try {
      items += await repo.batch(() => importFile(file, repo, detector, now, sessions, agentNames));
    } catch (e) {
      // Gone since it was listed (Claude's cleanup) or unreadable: skip it, the rest still comes in.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('switchboard import:', file, e);
    }
    onProgress?.(i + 1, files.length);
  }
  return { files: files.length, items };
}

/** Top-level transcripts only (subagent folders are skipped), minus headless sdk runs. */
function transcripts(projectsDir: string): string[] {
  const list = (dir: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  return list(projectsDir)
    .filter((d) => d.isDirectory())
    .flatMap((d) => list(path.join(projectsDir, d.name)).filter((f) => f.isFile() && f.name.endsWith('.jsonl')).map((f) => path.join(projectsDir, d.name, f.name)))
    .filter((f) => !firstEntrypoint(f)?.startsWith('sdk'));
}

async function importFile(file: string, repo: Repo, detector: AskDetector, now: number, sessions: Map<string, Session>, agentNames?: Map<string, string>): Promise<number> {
  const id = path.basename(file, '.jsonl');
  const start = repo.offset(file, MACHINE);
  const size = fs.statSync(file).size;
  if (start >= size) return 0;

  const run: TranscriptEntry[] = [];
  const prompts = new Map<string, string>(); // AskUserQuestion tool use id -> the entry its asks came from
  let open: Ask[] = [];
  const close = (changed: Ask[]): void => {
    for (const a of changed) repo.upsertAsk(a);
    open = open.filter((a) => !changed.some((c) => c.id === a.id));
  };
  let offset = start, added = 0, last = 0, cwd = '';
  let title: string | undefined, agentName: string | undefined;

  const take = async (line: string): Promise<void> => {
    const entry = parseLine(line, offset);
    offset += Buffer.byteLength(line, 'utf8') + 1;
    if (!entry) return;
    if (entry.type === 'custom-title') title = JSON.parse(line).customTitle ?? title;
    if (entry.type === 'agent-name') {
      const name = extractAgentName(line);
      if (name) agentName = name;
      if (agentName && agentNames && !agentNames.has(id)) agentNames.set(id, agentName);
    }
    cwd ||= entry.cwd;
    if (!entry.isSidechain) for (const t of entry.toolUses) if (t.name === 'AskUserQuestion') prompts.set(t.id, entry.uuid);
    for (const t of entry.toolResultIds) {
      const itemId = prompts.get(t);
      if (itemId !== undefined) close(closeOnToolResult(open, id, itemId, now));
    }
    joinSourceLine(repo, entry, id); // its files, for the message it follows (thread images)
    const items = nextItems(run, entry, id);
    for (const it of items) if (it.kind === 'user' && !entry.isCrossSession) it.source = 'terminal';
    const n = items.length > 0 ? repo.addItems(items) : 0;
    if (items.length > 0 && n === 0) return; // already stored
    added += n;
    for (const it of items) last = Math.max(last, it.ts);
    const item = items.find((i) => i.id === entry.uuid && i.kind === 'agent') ?? null;
    for (const a of await detector.handle({ type: 'entry', sessionId: id, machine: MACHINE, entry, item, rulesOnly: true })) {
      const ask = fromHistory(a, now);
      repo.upsertAsk(ask);
      if (ask.state === 'open') open.push(ask);
    }
    for (const it of items) if (it.source === 'terminal') close(closeOnUserMessage(open, it, now));
  };

  // One line behind: the last line is taken only if a '\n' ended it; one still being written waits for the follower.
  let held: string | null = null;
  const lines = readline.createInterface({ input: fs.createReadStream(file, { start, end: size - 1 }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (held !== null) await take(held);
    held = line;
  }
  if (held !== null && offset + Buffer.byteLength(held, 'utf8') + 1 <= size) await take(held);
  repo.setOffset(file, MACHINE, offset);

  if (added > 0) {
    const old = sessions.get(id);
    const s: Session = old ?? {
      id,
      machine: MACHINE,
      name: title ?? agentName ?? (path.basename(cwd) || id.slice(0, 8)),
      cwd,
      transcriptPath: file,
      pid: null,
      status: 'ended', // discovery marks it live if `claude agents --json` lists it
      target: { kind: 'none' },
      muted: false,
      lastActivity: 0
    };
    const updated = { ...s, lastActivity: Math.max(s.lastActivity, last) };
    repo.upsertSession(updated);
    sessions.set(id, updated);
  }
  return added;
}
