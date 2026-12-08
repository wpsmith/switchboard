// The composer typeahead's scan (MENTIONS_SH) against real temp trees through the real LocalRunner (no mocks):
// ~/.claude, a project's .claude and a plugin install laid out as Claude Code lays them out.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../../src/main/exec/runner';
import { MENTIONS_SH, MentionCache, frontmatter, parseMentions, scanMentions } from '../../../src/main/mentions/scan';
import type { CommandRunner } from '../../../src/shared/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mentions-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function put(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const md = (fm: Record<string, string>, body = 'The body, never read.\n') =>
  `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;

const claude = path.join(root, 'home', '.claude'), project = path.join(root, 'proj'), other = path.join(root, 'elsewhere');
const pluginDir = path.join(claude, 'plugins', 'cache', 'market', 'toolkit', '1.2.0');
const offDir = path.join(claude, 'plugins', 'cache', 'market', 'switched-off', '0.1.0');
const projDir = path.join(claude, 'plugins', 'cache', 'market', 'proj-only', '2.0.0');

// ~/.claude
put(path.join(claude, 'agents', 'reviewer.md'), md({ name: 'code-reviewer', description: 'Reviews code for quality', tools: 'Read, Grep' }));
put(path.join(claude, 'agents', 'nested', 'deep.md'), md({ name: 'deep-diver', description: '"Quoted: with a colon"' }));
put(path.join(claude, 'agents', 'README.md'), '# Not an agent\nNo frontmatter here.\n');
put(path.join(claude, 'skills', 'brainstorm', 'SKILL.md'), md({ name: 'brainstorming', description: '|\n  Explore ideas\n  before building' }));
put(path.join(claude, 'skills', 'unnamed', 'SKILL.md'), md({ description: 'Its folder names it' }));
put(path.join(claude, 'skills', 'unnamed', 'notes.md'), md({ name: 'not-a-skill', description: 'only SKILL.md counts' }));
put(path.join(claude, 'commands', 'deploy.md'), md({ description: 'Ship it' }));
put(path.join(claude, 'commands', 'frontend', 'component.md'), md({ description: 'A component' }));
put(path.join(claude, 'settings.json'), JSON.stringify({ env: { TOKEN: 'never-printed@secret' }, enabledPlugins: { 'toolkit@market': true, 'switched-off@market': false } }, null, 2));
put(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({
  version: 2,
  plugins: {
    'toolkit@market': [{ scope: 'user', installPath: pluginDir, version: '1.2.0' }],
    'switched-off@market': [{ scope: 'user', installPath: offDir, version: '0.1.0' }],
    'proj-only@market': [{ scope: 'project', projectPath: project, installPath: projDir, version: '2.0.0' }]
  }
}, null, 2));
// Plugins
put(path.join(pluginDir, '.claude-plugin', 'plugin.json'), '{"name":"toolkit"}');
put(path.join(pluginDir, 'agents', 'helper.md'), md({ name: 'helper', description: 'Helps' }));
put(path.join(pluginDir, 'agents', 'review', 'security.md'), md({ name: 'security', description: 'Security review' }));
put(path.join(pluginDir, 'skills', 'lint', 'SKILL.md'), md({ name: 'lint', description: 'Lints' }));
put(path.join(pluginDir, 'commands', 'release.md'), md({ description: 'Cuts a release' }));
put(path.join(offDir, 'skills', 'hidden', 'SKILL.md'), md({ name: 'hidden', description: 'Disabled plugin' }));
put(path.join(projDir, 'skills', 'local-tool', 'SKILL.md'), md({ name: 'local-tool', description: 'Only in its project' }));
// The project: its agent wins over the user one of the same name; its settings turn proj-only on.
put(path.join(project, '.claude', 'agents', 'reviewer.md'), md({ name: 'code-reviewer', description: 'The project reviewer' }));
put(path.join(project, '.claude', 'commands', 'test.md'), md({ description: 'Runs the tests' }));
put(path.join(project, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'proj-only@market': true } }, null, 2));
put(path.join(other, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'proj-only@market': true } }, null, 2));

const local = new LocalRunner();

// A loaded Mac takes seconds over these few files.
describe('scanMentions', { timeout: 60_000 }, () => {
  test('lists user, project and enabled plugin agents, skills and commands with their sources and descriptions', async () => {
    const list = await scanMentions(local, project, claude);
    const by = (n: string) => list.find((m) => m.name === n);
    expect(by('code-reviewer')).toEqual({ kind: 'agent', name: 'code-reviewer', source: 'project', description: 'The project reviewer' });
    expect(by('deep-diver')).toMatchObject({ kind: 'agent', source: 'user', description: 'Quoted: with a colon' });
    expect(by('brainstorming')).toMatchObject({ kind: 'skill', source: 'user', description: 'Explore ideas before building' });
    expect(by('unnamed')).toMatchObject({ kind: 'skill', source: 'user', description: 'Its folder names it' });
    expect(by('deploy')).toMatchObject({ kind: 'command', source: 'user', description: 'Ship it' });
    expect(by('frontend:component')).toMatchObject({ kind: 'command', source: 'user' });
    expect(by('test')).toMatchObject({ kind: 'command', source: 'project', description: 'Runs the tests' });
    expect(by('toolkit:helper')).toEqual({ kind: 'agent', name: 'toolkit:helper', source: 'plugin', plugin: 'toolkit', description: 'Helps' });
    expect(by('toolkit:review:security')).toMatchObject({ kind: 'agent', source: 'plugin' });
    expect(by('toolkit:lint')).toMatchObject({ kind: 'skill', source: 'plugin', plugin: 'toolkit' });
    expect(by('toolkit:release')).toMatchObject({ kind: 'command', source: 'plugin' });
    expect(by('proj-only:local-tool')).toMatchObject({ kind: 'skill', source: 'plugin' });
    // No agent without a name, no file but SKILL.md as a skill, nothing from a disabled plugin.
    for (const n of ['README', 'not-a-skill', 'switched-off:hidden', 'hidden']) expect(by(n)).toBeUndefined();
    expect(list.filter((m) => m.name === 'code-reviewer')).toHaveLength(1);
  });

  test("a project-scoped plugin install counts only in its own project, even where it's enabled", async () => {
    const list = await scanMentions(local, other, claude);
    expect(list.find((m) => m.name === 'proj-only:local-tool')).toBeUndefined();
    expect(list.find((m) => m.name === 'code-reviewer')).toMatchObject({ source: 'user', description: 'Reviews code for quality' });
  });

  test('prints frontmatter only: no body and nothing from settings.json but its enabledPlugins pairs', async () => {
    const r = await local.run(['sh', '-c', MENTIONS_SH, 'sh', claude, project]);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('never read');
    expect(r.stdout).not.toContain('never-printed');
    expect(r.stdout).toContain('|"toolkit@market": true');
  });

  test('missing folders are no error: an empty list', async () => {
    expect(await scanMentions(local, path.join(root, 'nope'), path.join(root, 'no-claude'))).toEqual([]);
  });
});

describe('frontmatter', () => {
  test('reads name and description in their YAML forms, ignoring other keys', () => {
    expect(frontmatter(['name: a', 'description: plain text', 'tools: x'])).toEqual({ name: 'a', description: 'plain text' });
    expect(frontmatter(["name: 'it''s'", 'description: >-', '  folded', '  lines', 'model: x'])).toEqual({ name: "it's", description: 'folded lines' });
  });

  test('a long description is cut at a word to one line', () => {
    const [m] = parseMentions(`@@USER /c\n@@F /c/agents/a.md\n|name: a\n|description: ${'word '.repeat(80)}\n`, '/p');
    expect(m!.description.length).toBeLessThanOrEqual(201);
    expect(m!.description.endsWith('word…')).toBe(true);
  });
});

describe('MentionCache', () => {
  test('one scan per machine and folder until it goes stale, then the old list while the new one is read', async () => {
    let now = 0, runs = 0;
    const runner: CommandRunner = {
      machine: 'box',
      run: async () => {
        runs++;
        return { code: 0, stderr: '', stdout: `@@USER /h/.claude\n@@F /h/.claude/agents/a.md\n|name: agent-${runs}\n` };
      },
      stream: () => ({ stop() {}, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) })
    } as unknown as CommandRunner;
    const cache = new MentionCache({ runner: (m) => (m === 'box' ? runner : undefined), now: () => now });
    const [a, b] = await Promise.all([cache.list('box', '/w'), cache.list('box', '/w')]);
    expect(runs).toBe(1);
    expect(a).toEqual(b);
    expect(a[0]!.name).toBe('agent-1');
    now = 200_000; // stale
    expect((await cache.list('box', '/w'))[0]!.name).toBe('agent-1');
    await new Promise((r) => setTimeout(r, 0));
    expect((await cache.list('box', '/w'))[0]!.name).toBe('agent-2');
    expect(await cache.list('gone', '/w')).toEqual([]);
  });
});
