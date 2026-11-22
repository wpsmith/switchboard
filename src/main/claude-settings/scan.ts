/// <reference types="electron-vite/node" />
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseLine } from '../transcript/parse';
import { toolUseRecord, type ToolUseRecord } from './rules';
import createWorker from './scan-worker?nodeWorker';

/** A project's tool uses read from Claude Code's transcripts (spec 5.7, plan Task 6). Never any transcript text. */
export interface ScanResult {
  uses: ToolUseRecord[];
  files: { path: string; size: number; mtimeMs: number }[];
  oldest: number | null;
  sessions: number;
}
export interface ScanOptions {
  projectsDir: string;
  folder: string;
  home: string;
}

/** Claude Code's folder name for a project under `~/.claude/projects`: every non [a-zA-Z0-9] becomes '-'. */
export function encodeFolder(p: string): string {
  return p.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * The transcript folders that can hold this project's lines: a name that is a prefix of its encoding (sessions started
 * in a parent folder), or has it as a prefix (worktrees and folders inside it). The encoding is lossy, so the `cwd`
 * check in `scanProject` decides.
 */
export async function candidateDirs(projectsDir: string, folder: string): Promise<string[]> {
  const enc = encodeFolder(folder);
  let entries;
  try {
    entries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((d) => d.isDirectory() && (enc.startsWith(d.name) || d.name.startsWith(enc)))
    .map((d) => path.join(projectsDir, d.name))
    .sort();
}

/** Only these lines can hold a tool use, a result or a mode: every other line is skipped before JSON.parse. */
const WORTH_PARSING = /"tool_use"|"tool_result"|"permissionMode"/;

export async function scanProject(o: ScanOptions): Promise<ScanResult> {
  const folder = o.folder.replace(/\/+$/, '') || '/';
  const inside = (cwd: string) => cwd === folder || cwd.startsWith(folder === '/' ? '/' : folder + '/');
  const uses: { id: string; record: ToolUseRecord }[] = [];
  const results = new Set<string>();
  const rejected = new Set<string>();
  const modes = new Map<string, string>(); // session -> the latest permissionMode
  const sessions = new Set<string>();
  const files: ScanResult['files'] = [];
  let oldest: number | null = null;

  for (const dir of await candidateDirs(o.projectsDir, folder)) {
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl')).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      let st;
      try {
        st = await stat(file);
      } catch {
        continue; // removed since the listing
      }
      if (!st.isFile()) continue;
      files.push({ path: file, size: st.size, mtimeMs: st.mtimeMs });
      const fallbackSession = name.slice(0, -'.jsonl'.length);
      const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
      try {
        for await (const line of lines) {
          if (!WORTH_PARSING.test(line)) continue;
          const e = parseLine(line);
          if (!e) continue;
          const session = e.sessionId || fallbackSession;
          // Results pair by id, wherever they're filed; the use they answer passed the cwd check or isn't kept.
          for (const id of e.toolResultIds) results.add(id);
          for (const id of e.rejectedIds) rejected.add(id);
          if (!inside(e.cwd)) continue;
          if (e.type === 'user' && e.permissionMode) modes.set(session, e.permissionMode);
          if (e.ts > 0 && (oldest === null || e.ts < oldest)) oldest = e.ts;
          sessions.add(session);
          for (const u of e.toolUses) {
            uses.push({ id: u.id, record: toolUseRecord(u, e.cwd, 'unknown', modes.get(session), session, e.ts) });
          }
        }
      } catch {
        // unreadable mid-way (removed or truncated): keep what was read
      } finally {
        lines.close();
      }
    }
  }

  for (const u of uses) {
    if (rejected.has(u.id)) u.record.outcome = 'rejected';
    else if (results.has(u.id)) u.record.outcome = 'ran';
  }
  return { uses: uses.map((u) => u.record), files, oldest, sessions: sessions.size };
}

let warned = false;

/**
 * `scanProject` in a worker thread, so a big history never blocks main. If the Worker can't start or dies, the scan
 * runs here instead.
 * ponytail: the fallback keeps a packaged app whose worker can't load from the asar working, at the cost of blocking
 * main during one scan.
 */
export async function runScan(o: ScanOptions): Promise<ScanResult> {
  try {
    return await new Promise<ScanResult>((resolve, reject) => {
      const w = createWorker({ workerData: { scan: { ...o } } });
      w.once('message', (m: { result?: ScanResult; error?: string }) => {
        void w.terminate();
        if (m.result) resolve(m.result);
        else reject(new Error(m.error ?? 'scan failed'));
      });
      w.once('error', reject);
      w.once('exit', (code) => reject(new Error(`scan worker exited with ${code}`)));
    });
  } catch {
    if (!warned) {
      warned = true;
      console.warn('claude-settings: scan worker unavailable; scanning in the main thread');
    }
    return scanProject(o);
  }
}
