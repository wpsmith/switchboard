// writeSettingsFile, backups and retention (spec 5.5, plan Task 3, Review Focus 1-3). Everything runs on a
// real temp folder; faults are injected by replacing single fs functions through `io`.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  backupName,
  hashText,
  listBackups,
  pruneBackups,
  readBackup,
  stableId,
  writeSettingsFile,
  KEEP_BACKUPS,
  KEEP_DAYS,
  type WriteIo
} from '../../../src/main/claude-settings/write';
import type { SettingsFileRef } from '../../../src/shared/claude-settings';

const RULE = /^((Agent|Artifact|Bash|Cd|Edit|EnterWorktree|ExitPlanMode|Glob|Grep|KillShell|LSP|Monitor|MultiEdit|NotebookEdit|PowerShell|Read|ShareOnboardingGuide|Skill|TaskCreate|TaskGet|TaskList|TaskOutput|TaskStop|TaskUpdate|TodoWrite|ToolSearch|WebFetch|WebSearch|Workflow|Write)(\([^)]+\))?|mcp__.*)$/;
const NOW = new Date('2026-11-21T14:03:07.123Z');
const ORIGINAL = '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n';
const NEXT = '{\n\t"permissions": { "allow": ["Bash(npm test)", "Bash(npm run build)"] }\n}'; // a tab, no final newline

type Ref = Pick<SettingsFileRef, 'path' | 'kind' | 'readOnly' | 'format'>;
const enoent = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const mode = (p: string) => fs.statSync(p).mode & 0o777;

let root: string; // realpath'd: os.tmpdir() is under a symlink on macOS
let backups: string;
let project: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cse-write-')));
  backups = path.join(root, 'data', 'backups');
  project = path.join(root, 'demo');
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const localRef = (): Ref => ({ path: path.join(project, '.claude/settings.local.json'), kind: 'claude-local', readOnly: false, format: 'json' });
const seed = (ref: Ref, text = ORIGINAL, m = 0o600) => {
  fs.writeFileSync(ref.path, text, { mode: m });
  fs.chmodSync(ref.path, m);
};
const opts = (o: { saveAnyway?: boolean; io?: Partial<WriteIo>; now?: () => Date } = {}) => ({ saveAnyway: false, backupsDir: backups, rulePattern: RULE, now: () => NOW, ...o });
const folderOf = (kind: string, real: string) => path.join(backups, kind, stableId(real));
const bakFiles = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.bak')) : []);
const tmpsIn = (dir: string) => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'));
/** Every file under backups/, so "nothing was written there" can be checked. */
const tree = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort() : []);

describe('backup names and ids', () => {
  it('backupName replaces the colons of the ISO time', () => {
    expect(backupName('settings.local.json', new Date('2026-11-21T14:03:07.123Z'))).toBe('settings.local.json.2026-11-21T14-03-07.123Z.bak');
  });

  it('stableId is 16 lowercase hex characters, the same for the same path', () => {
    const a = stableId('/Users/me/Projects/demo/.claude/settings.json');
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(stableId('/Users/me/Projects/demo/.claude/settings.json')).toBe(a);
    expect(stableId('/Users/me/Projects/other/.claude/settings.json')).not.toBe(a);
  });

  it('hashText is the SHA-256 hex of the UTF-8 bytes', () => {
    expect(hashText('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('after a save the folder is 0700, the .bak and path.txt are 0600, and path.txt names the real file; a 0644 original still gets a 0600 backup', async () => {
    const ref = localRef();
    seed(ref, ORIGINAL, 0o644);
    const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts());
    expect(r.ok).toBe(true);
    const folder = folderOf('claude-local', ref.path);
    expect(mode(folder)).toBe(0o700);
    expect(mode(path.join(backups, 'claude-local'))).toBe(0o700);
    expect(mode(path.join(folder, 'path.txt'))).toBe(0o600);
    expect(fs.readFileSync(path.join(folder, 'path.txt'), 'utf8')).toBe(ref.path);
    const bak = path.join(folder, 'settings.local.json.2026-11-21T14-03-07.123Z.bak');
    expect(r.ok && r.backup).toBe(bak);
    expect(mode(bak)).toBe(0o600);
    expect(fs.readFileSync(bak, 'utf8')).toBe(ORIGINAL);
    expect(mode(ref.path)).toBe(0o644); // the file itself keeps its mode
  });

  it('a backup folder that already exists with a looser mode is tightened to 0700', async () => {
    const ref = localRef();
    seed(ref);
    const folder = folderOf('claude-local', ref.path);
    fs.mkdirSync(folder, { recursive: true });
    fs.chmodSync(folder, 0o755);
    expect((await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts())).ok).toBe(true);
    expect(mode(folder)).toBe(0o700);
  });
});

describe('pruneBackups', () => {
  const DAY = 86_400_000;
  let folder: string;
  const make = (ages: number[]) => {
    const names = ages.map((d) => backupName('settings.json', new Date(NOW.getTime() - d * DAY)));
    for (const n of names) fs.writeFileSync(path.join(folder, n), 'x');
    return names;
  };
  beforeEach(() => {
    folder = path.join(backups, 'claude-user', 'abcdef0123456789');
    fs.mkdirSync(folder, { recursive: true });
  });

  it('the constants are 50 and 30 days', () => {
    expect([KEEP_BACKUPS, KEEP_DAYS]).toEqual([50, 30]);
  });

  it('60 backups over 90 days: the 50 newest stay', async () => {
    const names = make(Array.from({ length: 60 }, (_, i) => i * 1.5)); // newest first, 0 to 88.5 days old
    const deleted = await pruneBackups(folder, 'settings.json', names[0], NOW);
    expect(deleted.sort()).toEqual(names.slice(50).sort());
    expect(bakFiles(folder).sort()).toEqual(names.slice(0, 50).sort());
  });

  it('every backup from the last 30 days stays, even past 50', async () => {
    const recent = make(Array.from({ length: 55 }, (_, i) => i * 0.5)); // 0 to 27 days
    const old = make([40, 50, 60, 70, 89]);
    const deleted = await pruneBackups(folder, 'settings.json', recent[0], NOW);
    expect(deleted.sort()).toEqual(old.sort());
    expect(bakFiles(folder)).toHaveLength(55);
  });

  it('never deletes keep, even when it would go', async () => {
    const names = make(Array.from({ length: 60 }, (_, i) => i * 1.5));
    const keep = names[59];
    const deleted = await pruneBackups(folder, 'settings.json', keep, NOW);
    expect(deleted).not.toContain(keep);
    expect(fs.existsSync(path.join(folder, keep))).toBe(true);
    expect(deleted).toHaveLength(9);
  });

  it('only touches its own name pattern, in its own folder', async () => {
    const names = make(Array.from({ length: 60 }, (_, i) => i * 1.5));
    const others = ['notes.txt', 'path.txt', 'settings.json.switchboard-backup-20261101T000000', backupName('settings.local.json', new Date('2026-01-01T00:00:00.000Z')), 'settings.json.2026-01-01T00-00-00.000Z.bak.orig'];
    for (const n of others) fs.writeFileSync(path.join(folder, n), 'x');
    const outside = path.join(path.dirname(folder), backupName('settings.json', new Date('2026-01-01T00:00:00.000Z')));
    fs.writeFileSync(outside, 'x');
    await pruneBackups(folder, 'settings.json', names[0], NOW);
    for (const n of others) expect(fs.existsSync(path.join(folder, n))).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
  });
});

describe('writeSettingsFile', () => {
  describe('Review Focus 1: the file changed on disk', () => {
    it('a baseHash that no longer matches is a conflict, and nothing is written', async () => {
      const ref = localRef();
      seed(ref);
      const r = await writeSettingsFile(ref, NEXT, hashText('{"what the buffer loaded": 1}'), opts());
      expect(r).toMatchObject({ ok: false, reason: 'conflict', message: 'settings.local.json changed on disk' });
      expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
      expect(tree(backups)).toEqual([]);
    });

    it('baseHash null (a new file) when the file now exists is a conflict', async () => {
      const ref = localRef();
      seed(ref);
      expect(await writeSettingsFile(ref, NEXT, null, opts())).toMatchObject({ ok: false, reason: 'conflict' });
      expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
      expect(tree(backups)).toEqual([]);
    });

    it('a write by someone else after the backup, just before the rename, is a conflict: theirs stays, no *.tmp', async () => {
      const ref = localRef();
      seed(ref);
      const theirs = '{"permissions":{"allow":["Bash(ls)"]}}';
      let opened = false;
      const io: Partial<WriteIo> = {
        open: (async (p: string, ...rest: unknown[]) => {
          const fh = await (fsp.open as (...a: unknown[]) => Promise<fsp.FileHandle>)(p, ...rest);
          if (!opened && p.endsWith('.tmp')) {
            opened = true;
            fs.writeFileSync(ref.path, theirs); // Claude Code's "don't ask again", mid-save
          }
          return fh;
        }) as WriteIo['open']
      };
      expect(await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }))).toMatchObject({ ok: false, reason: 'conflict' });
      expect(fs.readFileSync(ref.path, 'utf8')).toBe(theirs);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
    });

    it('a file deleted after the backup, just before the rename, is a conflict and is not recreated', async () => {
      const ref = localRef();
      seed(ref);
      const io: Partial<WriteIo> = {
        stat: (async (p: string) => {
          const st = await fsp.stat(p);
          fs.rmSync(ref.path);
          return st;
        }) as WriteIo['stat']
      };
      expect(await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }))).toMatchObject({ ok: false, reason: 'conflict' });
      expect(fs.existsSync(ref.path)).toBe(false);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
    });

    it('a baseHash for a file that has since been deleted is a conflict too', async () => {
      const ref = localRef();
      expect(await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts())).toMatchObject({ ok: false, reason: 'conflict' });
      expect(fs.existsSync(ref.path)).toBe(false);
    });
  });

  describe('Review Focus 2: a write that fails half-way', () => {
    it('a backup write that fails with ENOSPC is a backup refusal: the original stays, no temp file, no partial backup', async () => {
      const ref = localRef();
      seed(ref);
      const io: Partial<WriteIo> = {
        writeFile: (async (file: unknown, data: unknown, o: unknown) => {
          if (typeof file === 'string' && file.endsWith('.bak')) {
            await fsp.writeFile(file, String(data).slice(0, 5), o as fs.WriteFileOptions); // half-written, then the disk fills
            throw enoent();
          }
          return fsp.writeFile(file as string, data as string, o as fs.WriteFileOptions);
        }) as WriteIo['writeFile']
      };
      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }));
      expect(r).toMatchObject({ ok: false, reason: 'backup' });
      expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
      expect(bakFiles(folderOf('claude-local', ref.path))).toEqual([]);
    });

    it('a backup that reads back different is a backup refusal, and nothing is written', async () => {
      const ref = localRef();
      seed(ref);
      const io: Partial<WriteIo> = {
        readFile: (async (file: unknown, o: unknown) =>
          typeof file === 'string' && file.endsWith('.bak') ? Buffer.from('garbled') : fsp.readFile(file as string, o as undefined)) as WriteIo['readFile']
      };
      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }));
      expect(r).toMatchObject({ ok: false, reason: 'backup' });
      expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
      expect(bakFiles(folderOf('claude-local', ref.path))).toEqual([]); // the bad copy isn't left to be restored later
    });

    it('a temp write that writes half the bytes, then hits ENOSPC, is a write refusal: the original byte for byte, no *.tmp, one backup', async () => {
      const ref = localRef();
      seed(ref);
      const before = fs.readFileSync(ref.path);
      let tempWrites = 0;
      const io: Partial<WriteIo> = {
        writeFile: (async (file: unknown, data: unknown, o: unknown) => {
          if (typeof file !== 'string') {
            // the temp file, through its handle
            tempWrites++;
            const fh = file as fsp.FileHandle;
            await fh.write(String(data).slice(0, Math.floor(String(data).length / 2)));
            throw enoent();
          }
          return fsp.writeFile(file, data as string, o as fs.WriteFileOptions);
        }) as WriteIo['writeFile']
      };
      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }));
      expect(tempWrites).toBe(1);
      expect(r).toMatchObject({ ok: false, reason: 'write' });
      expect(fs.readFileSync(ref.path).equals(before)).toBe(true);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
      expect(bakFiles(folderOf('claude-local', ref.path))).toHaveLength(1);
    });

    it('a rename that throws leaves the original byte for byte and no *.tmp', async () => {
      const ref = localRef();
      seed(ref);
      const before = fs.readFileSync(ref.path);
      const io: Partial<WriteIo> = { rename: async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); } };
      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }));
      expect(r).toMatchObject({ ok: false, reason: 'write' });
      expect(fs.readFileSync(ref.path).equals(before)).toBe(true);
      expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
    });

    it('a read-back that differs is a write refusal (the backup is already there)', async () => {
      const ref = localRef();
      seed(ref);
      let reads = 0;
      const io: Partial<WriteIo> = {
        readFile: (async (file: unknown, o: unknown) => {
          if (file === ref.path && ++reads === 3) return Buffer.from('{"not": "what was written"}'); // after the hash and the pre-rename look
          return fsp.readFile(file as string, o as undefined);
        }) as WriteIo['readFile']
      };
      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts({ io }));
      expect(r).toMatchObject({ ok: false, reason: 'write' });
      expect(bakFiles(folderOf('claude-local', ref.path))).toHaveLength(1);
    });
  });

  describe('Review Focus 3: symlinks', () => {
    it('a symlinked settings.json stays a link, its target gets the text, and the backup id comes from the target', async () => {
      const home = path.join(root, 'home');
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.mkdirSync(path.join(home, 'dotfiles'));
      const target = path.join(home, 'dotfiles/claude-settings.json');
      fs.writeFileSync(target, ORIGINAL, { mode: 0o600 });
      const link = path.join(home, '.claude/settings.json');
      fs.symlinkSync('../dotfiles/claude-settings.json', link);
      const ref: Ref = { path: link, kind: 'claude-user', readOnly: false, format: 'json' };

      const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts());
      expect(r.ok).toBe(true);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(link)).toBe('../dotfiles/claude-settings.json');
      expect(fs.readFileSync(target, 'utf8')).toBe(NEXT);
      const folder = folderOf('claude-user', target);
      expect(bakFiles(folder)).toHaveLength(1);
      expect(fs.readFileSync(path.join(folder, 'path.txt'), 'utf8')).toBe(target);
      expect(tmpsIn(path.dirname(target))).toEqual([]);
      expect(tmpsIn(path.dirname(link))).toEqual([]);
    });

    it('a new file under a symlinked .claude/ folder lands in the real folder', async () => {
      const real = path.join(root, 'shared-claude');
      fs.mkdirSync(real);
      const proj = path.join(root, 'linked');
      fs.mkdirSync(proj);
      fs.symlinkSync(real, path.join(proj, '.claude'));
      const ref: Ref = { path: path.join(proj, '.claude/settings.local.json'), kind: 'claude-local', readOnly: false, format: 'json' };
      const r = await writeSettingsFile(ref, NEXT, null, opts());
      expect(r).toMatchObject({ ok: true, created: true, createdDir: false, backup: null });
      expect(fs.lstatSync(path.join(proj, '.claude')).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(path.join(real, 'settings.local.json'), 'utf8')).toBe(NEXT);
    });

    it('a dangling symlink is refused rather than replaced by a regular file', async () => {
      const ref = localRef();
      fs.symlinkSync(path.join(root, 'gone.json'), ref.path);
      const r = await writeSettingsFile(ref, NEXT, null, opts());
      expect(r).toMatchObject({ ok: false, reason: 'write' });
      expect(fs.lstatSync(ref.path).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(root, 'gone.json'))).toBe(false);
    });
  });

  it('a read-only file is refused', async () => {
    const ref = { ...localRef(), kind: 'managed' as const, readOnly: true };
    seed(ref);
    expect(await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts())).toMatchObject({ ok: false, reason: 'read-only' });
    expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
  });

  it('a trailing comma in a json file is a syntax refusal even with saveAnyway; in a jsonc file it writes', async () => {
    const ref = localRef();
    seed(ref);
    expect(await writeSettingsFile(ref, '{"a":1,}', hashText(ORIGINAL), opts({ saveAnyway: true }))).toMatchObject({ ok: false, reason: 'syntax', line: 1 });
    expect(fs.readFileSync(ref.path, 'utf8')).toBe(ORIGINAL);
    const sb: Ref = { path: path.join(root, 'settings.json'), kind: 'switchboard', readOnly: false, format: 'jsonc' };
    expect(await writeSettingsFile(sb, '{"a":1,}', null, opts())).toMatchObject({ ok: true });
    expect(fs.readFileSync(sb.path, 'utf8')).toBe('{"a":1,}');
  });

  it('[] is a shape refusal in a Claude file, and writes in keybindings.json', async () => {
    const ref = localRef();
    seed(ref);
    expect(await writeSettingsFile(ref, '[]', hashText(ORIGINAL), opts())).toMatchObject({ ok: false, reason: 'shape' });
    const keys: Ref = { path: path.join(root, 'keybindings.json'), kind: 'switchboard', readOnly: false, format: 'jsonc' };
    expect(await writeSettingsFile(keys, '[]', null, opts())).toMatchObject({ ok: true });
  });

  it('a rule that fails the pattern is refused with the rule, and saveAnyway writes it after the backup', async () => {
    const ref = localRef();
    seed(ref);
    const text = '{"permissions":{"allow":["Bash(echo $(date))"]}}';
    expect(await writeSettingsFile(ref, text, hashText(ORIGINAL), opts())).toMatchObject({ ok: false, reason: 'rule', rules: ['Bash(echo $(date))'] });
    expect(tree(backups)).toEqual([]);
    const r = await writeSettingsFile(ref, text, hashText(ORIGINAL), opts({ saveAnyway: true }));
    expect(r.ok).toBe(true);
    expect(fs.readFileSync(ref.path, 'utf8')).toBe(text);
    expect(fs.readFileSync(r.ok ? r.backup! : '', 'utf8')).toBe(ORIGINAL);
  });

  describe('new files', () => {
    it('.claude/settings.local.json in a project with no .claude/ is 0600, and creates the folder', async () => {
      const proj = path.join(root, 'fresh');
      fs.mkdirSync(proj);
      const ref: Ref = { path: path.join(proj, '.claude/settings.local.json'), kind: 'claude-local', readOnly: false, format: 'json' };
      const r = await writeSettingsFile(ref, '{}', null, opts());
      expect(r).toMatchObject({ ok: true, created: true, createdDir: true, mode: 0o600, backup: null, at: NOW.getTime() });
      expect(mode(ref.path)).toBe(0o600);
      expect(tree(backups)).toEqual([]);
    });

    it('the user settings.json with no ~/.claude/ creates the folder, mode 0700', async () => {
      const home = path.join(root, 'home');
      fs.mkdirSync(home);
      const ref: Ref = { path: path.join(home, '.claude/settings.json'), kind: 'claude-user', readOnly: false, format: 'json' };
      const r = await writeSettingsFile(ref, '{}', null, opts());
      expect(r).toMatchObject({ ok: true, created: true, createdDir: true, mode: 0o600, backup: null });
      expect(mode(path.dirname(ref.path))).toBe(0o700);
      expect(fs.readFileSync(ref.path, 'utf8')).toBe('{}');
    });

    it('never creates the project folder itself', async () => {
      const ref: Ref = { path: path.join(root, 'no-such-project/.claude/settings.local.json'), kind: 'claude-local', readOnly: false, format: 'json' };
      expect(await writeSettingsFile(ref, '{}', null, opts())).toMatchObject({ ok: false, reason: 'write' });
      expect(fs.existsSync(path.join(root, 'no-such-project'))).toBe(false);
    });

    it(".claude/settings.json and .mcp.json are 0644, since they're usually checked in", async () => {
      const shared: Ref = { path: path.join(project, '.claude/settings.json'), kind: 'claude-project', readOnly: false, format: 'json' };
      const mcp: Ref = { path: path.join(project, '.mcp.json'), kind: 'project-mcp', readOnly: false, format: 'json' };
      expect(await writeSettingsFile(shared, '{}', null, opts())).toMatchObject({ ok: true, mode: 0o644, createdDir: false });
      expect(await writeSettingsFile(mcp, '{}', null, opts())).toMatchObject({ ok: true, mode: 0o644 });
      expect(mode(shared.path)).toBe(0o644);
      expect(mode(mcp.path)).toBe(0o644);
    });
  });

  it('a new 0644 file is 0644 even under a 077 umask', async () => {
    const old = process.umask(0o077);
    try {
      const shared: Ref = { path: path.join(project, '.claude/settings.json'), kind: 'claude-project', readOnly: false, format: 'json' };
      expect(await writeSettingsFile(shared, '{}', null, opts())).toMatchObject({ ok: true, mode: 0o644 });
      expect(mode(shared.path)).toBe(0o644);
    } finally {
      process.umask(old);
    }
  });

  it('an existing 0640 file keeps 0640', async () => {
    const ref = localRef();
    seed(ref, ORIGINAL, 0o640);
    expect(await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts())).toMatchObject({ ok: true, mode: 0o640, created: false });
    expect(mode(ref.path)).toBe(0o640);
  });

  it('writes the text byte for byte, and returns the hash of what is on disk', async () => {
    const ref = localRef();
    seed(ref);
    const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts());
    expect(fs.readFileSync(ref.path, 'utf8')).toBe(NEXT);
    expect(r.ok && r.hash).toBe(hashText(fs.readFileSync(ref.path, 'utf8')));
    expect(tmpsIn(path.dirname(ref.path))).toEqual([]);
    // the next save from that buffer uses the returned hash
    expect(await writeSettingsFile(ref, ORIGINAL, r.ok ? r.hash : '', opts({ now: () => new Date(NOW.getTime() + 1000) }))).toMatchObject({ ok: true });
  });

  it('prunes old backups after a save', async () => {
    const ref = localRef();
    seed(ref);
    const folder = folderOf('claude-local', ref.path);
    fs.mkdirSync(folder, { recursive: true });
    const old = Array.from({ length: 55 }, (_, i) => backupName('settings.local.json', new Date(NOW.getTime() - (40 + i) * 86_400_000)));
    for (const n of old) fs.writeFileSync(path.join(folder, n), 'x');
    const r = await writeSettingsFile(ref, NEXT, hashText(ORIGINAL), opts());
    expect(r.ok).toBe(true);
    expect(bakFiles(folder)).toHaveLength(50);
    expect(fs.existsSync(r.ok ? r.backup! : '')).toBe(true);
  });
});

describe('listBackups and readBackup', () => {
  it('a claude-user file lists its data-folder backups and the older one beside it, newest first', async () => {
    const dir = path.join(root, 'home/.claude');
    fs.mkdirSync(dir, { recursive: true });
    const ref: Ref = { path: path.join(dir, 'settings.json'), kind: 'claude-user', readOnly: false, format: 'json' };
    seed(ref, '{"v":0}');
    const older = path.join(dir, 'settings.json.switchboard-backup-20261121T151716');
    fs.writeFileSync(older, '{"v":"older"}');
    fs.utimesSync(older, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    let base = hashText('{"v":0}');
    for (const [i, at] of ['2026-11-20T10:00:00.000Z', '2026-11-21T10:00:00.000Z'].entries()) {
      const r = await writeSettingsFile(ref, `{"v":${i + 1}}`, base, opts({ now: () => new Date(at) }));
      base = r.ok ? r.hash : '';
    }
    const list = await listBackups(ref, backups);
    const folder = folderOf('claude-user', ref.path);
    expect(list).toEqual([
      { file: path.join(folder, 'settings.json.2026-11-21T10-00-00.000Z.bak'), at: Date.parse('2026-11-21T10:00:00.000Z'), size: 7, older: false },
      { file: path.join(folder, 'settings.json.2026-11-20T10-00-00.000Z.bak'), at: Date.parse('2026-11-20T10:00:00.000Z'), size: 7, older: false },
      { file: older, at: Date.parse('2026-11-01T00:00:00Z'), size: 13, older: true }
    ]);
    expect(await readBackup(ref, backups, list[1].file)).toBe('{"v":0}');
    expect(await readBackup(ref, backups, older)).toBe('{"v":"older"}');
    await expect(readBackup(ref, backups, ref.path)).rejects.toThrow();
    await expect(readBackup(ref, backups, path.join(folder, 'path.txt'))).rejects.toThrow();
  });

  it('only claude-user files get the older backups beside them', async () => {
    const ref = localRef();
    seed(ref);
    fs.writeFileSync(`${ref.path}.switchboard-backup-20261121T151716`, 'x');
    expect(await listBackups(ref, backups)).toEqual([]);
  });
});
