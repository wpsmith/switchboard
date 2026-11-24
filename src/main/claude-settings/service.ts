// The Claude settings editor's main side (plan Task 7), served over its own claude:* channels beside Core, so the
// real app and the e2e FakeCore run it on real files. It opens or writes only a path in the current file list,
// watches the open file for changes made outside it (Review Focus 1), and never logs a file's text.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../app-paths';
import type { SettingsFileRef } from '../../shared/claude-settings';
import type { ClaudeEvent, ClaudeFilesApi, OpenedFile } from '../../shared/ipc';
import type { Session } from '../../shared/types';
import { claudeCodeProvider, claudeDesktopProvider, listSettingsFiles } from './files';
import type { SchemaCache } from './schema-cache';
import { hashText, listBackups, readBackup, writeSettingsFile } from './write';

const DEBOUNCE_MS = 200;
/** fs.watch on a folder (FSEvents) goes live a moment after it returns, longer on a busy Mac; a change in that gap,
 * or between the open's read and the watch, is never reported. One check this long after arming catches it. */
const ARMED_CHECK_MS = 1_000;
const CLAUDE_SCHEMA = new Set<SettingsFileRef['kind']>(['managed', 'claude-user', 'claude-project', 'claude-local']);
const OTHER_SCHEMA = { 'claude-desktop': 'desktop-config', 'project-mcp': 'project-mcp', 'desktop-mcp': 'desktop-mcp' } as const;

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

  constructor(private readonly o: { paths: AppPaths; sessions: () => Promise<Session[]>; schemas: SchemaCache; emit: (e: ClaudeEvent) => void; now?: () => Date }) {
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

    this.api = {
      listSettingsFiles: list,
      openSettingsFile: async (p) => {
        const gen = ++this.gen; // a later open or close supersedes this one's watch
        const ref = await mustList(p);
        const text = await readText(ref.path);
        const hash = text === null ? null : hashText(text);
        if (gen === this.gen) this.watch(ref.path, hash);
        void schemas.refreshIfStale(); // never throws; the next open picks up a newer copy
        const opened: OpenedFile = { ref, text, hash, schema: null, schemaDate: null, rulePattern: null };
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
      }
    };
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
        if (name !== target.name) return;
        clearTimeout(timer);
        timer = setTimeout(check, DEBOUNCE_MS);
      });
    } catch (e) {
      console.warn('claude-settings: watching', p, code(e));
      return;
    }
    fw.on('error', (e) => console.warn('claude-settings: watching', p, code(e)));
    w.armed = true;
    timer = setTimeout(check, ARMED_CHECK_MS); // a watcher event before then replaces it with the debounced check
    w.stop = () => {
      clearTimeout(timer);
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
