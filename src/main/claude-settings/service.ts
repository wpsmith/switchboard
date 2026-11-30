// The Claude settings editor's main side (plan Task 7), served over its own claude:* channels beside Core, so the
// real app and the e2e FakeCore run it on real files. It opens or writes only a path in the current file list,
// watches the open file for changes made outside it (Review Focus 1), and never logs a file's text.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../app-paths';
import type { SettingsFileRef, WriteResult } from '../../shared/claude-settings';
import type { ClaudeEvent, ClaudeFilesApi, OpenedFile } from '../../shared/ipc';
import type { Session } from '../../shared/types';
import { editStringList } from '../config/jsonc';
import { claudeCodeProvider, claudeDesktopProvider, listSettingsFiles } from './files';
import { prefixGroup, ruleForm } from './grouping';
import type { InsightsDb } from './insights-db';
import { projectInsights, userInsights } from './insights';
import { valueOf, type InsightsRefiner } from './model';
import { listsOf, ruleMatches, ruleReaches } from './rules';
import { runScan, type ScanResult } from './scan';
import type { SchemaCache } from './schema-cache';
import { backupsFolder, hashText, listBackups, readBackup, writeSettingsFile } from './write';

const DEBOUNCE_MS = 200;
/** fs.watch on a folder (FSEvents) goes live a moment after it returns, and seconds later on a busy Mac; a change in
 * that gap, or between the open's read and the watch, is never reported. A check this often while the file is open
 * catches it, however late the watcher goes live. ponytail: one small read a second; drop it if FSEvents can say it's live. */
const POLL_MS = 1_000;
const CLAUDE_SCHEMA = new Set<SettingsFileRef['kind']>(['managed', 'claude-user', 'claude-project', 'claude-local']);
const OTHER_SCHEMA = { 'claude-desktop': 'desktop-config', 'project-mcp': 'project-mcp', 'desktop-mcp': 'desktop-mcp' } as const;
/** Insights are for these only: never managed settings, Claude Desktop, an MCP file or Switchboard's own (spec 5.6). */
const INSIGHT_KINDS = new Set<SettingsFileRef['kind']>(['claude-user', 'claude-project', 'claude-local']);
const PROJECT_KINDS = new Set<SettingsFileRef['kind']>(['claude-project', 'claude-local']);
export const EXAMPLES_MAX = 10;

const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

/** The file's text, or null when it doesn't exist. */
async function readText(p: string): Promise<string | null> {
  try {
    return await fsp.readFile(p, 'utf8');
  } catch (e) {
    if (code(e) === 'ENOENT') return null;
    throw e;
  }
}

/** The parsed value, or undefined when there's no text or it isn't JSON. */
function parsed(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Where a change to `p` shows up: the real folder and name, symlinks resolved. null when even the folder is missing. */
function watchTarget(p: string): { dir: string; name: string } | null {
  for (const get of [() => fs.realpathSync(p), () => path.join(fs.realpathSync(path.dirname(p)), path.basename(p))]) {
    try {
      const real = get();
      return { dir: path.dirname(real), name: path.basename(real) };
    } catch {
      // try the next
    }
  }
  return null;
}

export class ClaudeSettingsService {
  readonly api: Omit<ClaudeFilesApi, 'onClaudeEvent'>;
  /** `saving`: the hash a save in flight writes, which the watcher's check takes as known. */
  private gen = 0;
  private watched: { path: string; hash: string | null; saving: string | null; armed: boolean; stop: () => void } | null = null;
  /** The open file, and its project's scan: one per open, reused by every getInsights until the next open. */
  private opened: { path: string; cwd?: string; scan?: Promise<ScanResult> } | null = null;

  constructor(
    private readonly o: {
      paths: AppPaths;
      sessions: () => Promise<Session[]>;
      schemas: SchemaCache;
      emit: (e: ClaudeEvent) => void;
      now?: () => Date;
      /** Rule history and the model (plan Task 12); without them, insights group by prefix with no history. */
      insights?: { db: InsightsDb; refiner: InsightsRefiner };
    }
  ) {
    const providers = [claudeCodeProvider({ paths: o.paths, sessions: o.sessions }), claudeDesktopProvider({ paths: o.paths })];
    const list = () => listSettingsFiles(providers);
    /** The untrusted-path refusal: only a path in a fresh file list. */
    const listed = async (p: string): Promise<SettingsFileRef | undefined> => (await list()).find((r) => r.path === p);
    const mustList = async (p: string): Promise<SettingsFileRef> => {
      const ref = await listed(p);
      if (!ref) throw new Error('Not a listed settings file');
      return ref;
    };
    const { schemas, paths } = o;
    const home = path.dirname(path.dirname(paths.claudeSettings)); // ~, or the test home
    const scan = (cwd: string) => runScan({ projectsDir: paths.projectsDir, folder: cwd, home });
    /** Every listed project file with its text, for userInsights (which reads only their `permissions` lists). */
    const projectFilesOf = async (all: SettingsFileRef[]) =>
      (
        await Promise.all(
          all.filter((r) => PROJECT_KINDS.has(r.kind) && r.project).map(async (r) => {
            const t = await readText(r.path);
            return t === null ? [] : [{ path: r.path, project: r.project!.cwd, text: t, hash: hashText(t) }];
          })
        )
      ).flat();
    /** A settings file's `permissions` lists only: nothing else in it is looked at. */
    const listsAt = async (r: SettingsFileRef | undefined) => listsOf(r ? parsed(await readText(r.path)) : undefined);

    this.api = {
      listSettingsFiles: list,
      openSettingsFile: async (p) => {
        const gen = ++this.gen; // a later open or close supersedes this one's watch
        const ref = await mustList(p);
        const text = await readText(ref.path);
        const hash = text === null ? null : hashText(text);
        if (gen === this.gen) {
          this.watch(ref.path, hash);
          this.opened = { path: ref.path, cwd: ref.project?.cwd }; // a fresh scan for this open
        }
        void schemas.refreshIfStale(); // never throws; the next open picks up a newer copy
        const opened: OpenedFile = { ref, text, hash, schema: null, schemaDate: null, rulePattern: null, backupsFolder: await backupsFolder(ref, paths.backupsDir) };
        if (CLAUDE_SCHEMA.has(ref.kind)) {
          const c = schemas.current();
          opened.schema = c.schema;
          opened.schemaDate = c.fetchedAt;
          opened.rulePattern = schemas.rulePattern()?.source ?? null; // tool names only where Claude Code reads rules
        } else if (ref.kind in OTHER_SCHEMA) {
          opened.schema = schemas.other(OTHER_SCHEMA[ref.kind as keyof typeof OTHER_SCHEMA]);
        }
        return opened;
      },
      closeSettingsFile: async () => {
        this.gen++;
        this.unwatch();
        this.opened = null;
      },
      saveSettingsFile: async (p, text, baseHash, saveAnyway) => {
        const ref = await listed(p);
        if (!ref) return { ok: false, reason: 'not-listed', message: `${path.basename(p)} isn't one of the listed settings files.` };
        // The renderer is untrusted: fs.writeFile also takes an array or bytes, which checkText would see joined differently.
        if (typeof text !== 'string') return { ok: false, reason: 'write', message: 'The text to save must be a string.' };
        // The app's own save isn't a change on disk, even when the watcher's check runs before the save returns.
        const w = this.watched?.path === ref.path ? this.watched : null;
        if (w) w.saving = hashText(text);
        const r = await writeSettingsFile(ref, text, baseHash, { saveAnyway, backupsDir: paths.backupsDir, rulePattern: schemas.rulePattern(), now: o.now });
        if (w) w.saving = null;
        // A file the save just created in a new folder gets its watcher now.
        if (r.ok && w && this.watched === w) {
          if (w.armed) w.hash = r.hash;
          else this.watch(ref.path, r.hash);
        }
        return r;
      },
      listBackups: async (p) => listBackups(await mustList(p), paths.backupsDir),
      readBackup: async (p, file) => readBackup(await mustList(p), paths.backupsDir, file),
      refreshSchema: async () => {
        const r = await schemas.refresh();
        return { ok: r.ok, schemaDate: r.fetchedAt };
      },

      getInsights: async (p, text) => {
        const all = await list(); // one listing per call: this runs 300 ms after each edit
        const ref = all.find((r) => r.path === p);
        if (!ref) throw new Error('Not a listed settings file');
        if (!INSIGHT_KINDS.has(ref.kind) || typeof text !== 'string' || parsed(text) === undefined) return null;
        const mref = all.find((r) => r.kind === 'managed');
        const m = mref ? parsed(await readText(mref.path)) : undefined;
        const managed = m === undefined ? null : listsOf(m);
        const managedOnly = (m as { allowManagedPermissionRulesOnly?: unknown } | undefined)?.allowManagedPermissionRulesOnly === true;

        if (ref.kind === 'claude-user') {
          const projectFiles = await projectFilesOf(all);
          const now = userInsights({ text, projectFiles, managed, managedOnly });
          // Remove from N projects only for a rule the saved user file holds: never one only in the buffer.
          const disk = await readText(ref.path);
          const saved = parsed(disk) === undefined ? [] : userInsights({ text: disk!, projectFiles, managed, managedOnly }).suggestions;
          return { ...now, suggestions: [...now.suggestions.filter((s) => s.section !== 'covered'), ...saved.filter((s) => s.section === 'covered')] };
        }

        const cwd = ref.project!.cwd;
        const ctx = { project: cwd, home };
        const open = this.opened?.path === ref.path ? this.opened : (this.opened = { path: ref.path, cwd });
        const result = await (open.scan ??= scan(cwd));
        const own = listsOf(parsed(text));
        const sibling = all.find((r) => r.project?.cwd === cwd && PROJECT_KINDS.has(r.kind) && r.kind !== ref.kind);
        const other = await listsAt(sibling);
        const layers = {
          managed, managedOnly, user: await listsAt(all.find((r) => r.kind === 'claude-user')),
          project: ref.kind === 'claude-project' ? own : other, local: ref.kind === 'claude-local' ? own : other
        };
        // Each rule's latest use, for "unused in 90 days". Rules and dates only.
        const matched: Record<string, number> = {};
        for (const rule of new Set([...own.allow, ...own.deny, ...own.ask])) {
          for (const u of result.uses) if (u.ts > (matched[rule] ?? 0) && ruleReaches(rule, u, ctx)) matched[rule] = u.ts;
        }
        const db = o.insights?.db;
        db?.recordScan(ref.path, result.oldest, matched);
        const history = db?.history(ref.path) ?? { since: result.oldest, lastMatched: matched };
        const form = ruleForm(own);
        const r = o.insights
          ? await o.insights.refiner.proposals(cwd, result, { managedDeny: managed?.deny ?? [], rulePattern: schemas.rulePattern(), ctx, form })
          : { model: null, refining: false, proposals: null };
        const ran = result.uses.flatMap((u, i) => (u.outcome === 'rejected' ? [] : [i]));
        const proposals = r.proposals ?? prefixGroup(ran.map((i) => result.uses[i]), form, ctx).map((g) => ({ ...g, covers: g.covers.map((k) => ran[k]) }));
        return projectInsights({
          kind: ref.kind as 'claude-project' | 'claude-local', text, layers, uses: result.uses, proposals, history, ctx, now: Date.now(),
          ...(r.model ? { grouping: { by: 'model' as const, model: r.model, refining: r.refining } } : {}),
          ...(r.summary ? { summary: r.summary } : {})
        });
      },

      insightExamples: async (p, rule, outcome) => {
        const ref = await mustList(p);
        if (!PROJECT_KINDS.has(ref.kind) || !ref.project || typeof rule !== 'string' || (outcome !== 'ran' && outcome !== 'rejected')) return [];
        const ctx = { project: ref.project.cwd, home };
        const out = new Set<string>();
        for (const u of (await scan(ctx.project)).uses) { // live: never the open's scan, never cached
          if (out.size >= EXAMPLES_MAX) break;
          if (u.outcome === outcome && ruleMatches(rule, u, ctx)) out.add(valueOf(u, ctx));
        }
        return [...out];
      },

      removeRuleFromProjects: async (rule, l, targets) => {
        const ok = Array.isArray(targets) && targets.every((t) => typeof t?.path === 'string' && typeof t.hash === 'string' && typeof t.rule === 'string');
        if (typeof rule !== 'string' || !['allow', 'deny', 'ask'].includes(l) || !ok) throw new Error('Not a rule removal');
        const refs = await list();
        // Only the project lines main itself finds covered by the saved user rule: the renderer can't name others.
        const userRef = refs.find((r) => r.kind === 'claude-user');
        const userText = userRef ? await readText(userRef.path) : null;
        const covered = parsed(userText) === undefined ? []
          : userInsights({ text: userText!, projectFiles: await projectFilesOf(refs), managed: null, managedOnly: false })
            .suggestions.find((x) => x.section === 'covered' && x.list === l && x.rule === rule)?.targets ?? [];
        const allowed = new Set(covered.map((t) => `${t.path}\0${t.rule}`));
        // One edit, one write and one backup per file, however many of its lines go.
        const byFile = new Map<string, { hash: string; rules: string[] }>();
        for (const t of targets) {
          const g = byFile.get(t.path) ?? { hash: t.hash, rules: [] };
          byFile.set(t.path, g);
          if (g.hash !== t.hash) g.hash = ''; // two hashes for one file: one is stale
          if (allowed.has(`${t.path}\0${t.rule}`)) g.rules.push(t.rule);
        }
        const out: { path: string; result: WriteResult }[] = [];
        for (const [p, g] of byFile) {
          const name = path.basename(p);
          const ref = refs.find((r) => r.path === p && PROJECT_KINDS.has(r.kind));
          if (!ref) {
            out.push({ path: p, result: { ok: false, reason: 'not-listed', message: `${name} isn't one of the listed project settings files.` } });
            continue;
          }
          const text = await readText(ref.path);
          let next: string | null = null;
          try {
            if (text !== null && hashText(text) === g.hash) next = editStringList(text, ['permissions', l], { remove: g.rules });
          } catch {
            // a file that no longer parses has changed since its hash was taken
          }
          // Removing rules can't add one the pattern refuses, so the others in the file don't block it (saveAnyway).
          const result: WriteResult = next === null
            ? { ok: false, reason: 'conflict', message: `${name} changed on disk` }
            : next === text
              ? { ok: false, reason: 'unchanged', message: `${name} has none of those lines now` }
              : await writeSettingsFile(ref, next, g.hash, { saveAnyway: true, backupsDir: paths.backupsDir, rulePattern: schemas.rulePattern(), now: o.now });
          out.push({ path: p, result });
        }
        return out;
      }
    };
  }

  /** The refiner finished a project's grouping: the open file recomputes if it's that project's. */
  refined(project: string): void {
    if (this.opened?.cwd === project) this.o.emit({ kind: 'refined', path: this.opened.path });
  }

  /** fs.watch on the real folder, filtered to the file's name and debounced; emits when the hash moves off the known one. */
  private watch(p: string, hash: string | null): void {
    this.unwatch();
    const w = { path: p, hash, saving: null as string | null, armed: false, stop: () => {} };
    this.watched = w;
    const target = watchTarget(p);
    if (!target) return; // ponytail: a file whose folder is missing isn't watched until a save creates it
    let timer: NodeJS.Timeout | undefined;
    const check = () => {
      readText(p).then(
        (text) => {
          const h = text === null ? null : hashText(text);
          if (this.watched !== w || h === w.hash) return;
          w.hash = h;
          if (h === w.saving) return;
          this.o.emit({ kind: 'changed', path: p, hash: h });
        },
        (e) => console.warn('claude-settings: reading', p, code(e))
      );
    };
    let fw: fs.FSWatcher;
    try {
      fw = fs.watch(target.dir, (_event, name) => {
        if (name && name !== target.name) return; // no name: Node couldn't tell which file, so look
        clearTimeout(timer);
        timer = setTimeout(check, DEBOUNCE_MS);
      });
    } catch (e) {
      console.warn('claude-settings: watching', p, code(e));
      return;
    }
    fw.on('error', (e) => console.warn('claude-settings: watching', p, code(e)));
    w.armed = true;
    const poll = setInterval(check, POLL_MS);
    w.stop = () => {
      clearTimeout(timer);
      clearInterval(poll);
      fw.close();
    };
  }

  private unwatch(): void {
    this.watched?.stop();
    this.watched = null;
  }

  stop(): void {
    this.unwatch();
  }
}
