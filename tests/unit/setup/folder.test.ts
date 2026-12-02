// Where Setup puts commands, and the PATH line it adds when there's nowhere (setup spec 3.4). A temp HOME and temp
// bin folders; no mocks, and no real rc file is read or written.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addPathLine, PATH_LINE, rcFile, toolDir } from '../../../src/main/setup/folder';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-folder-')));
afterAll(() => {
  fs.chmodSync(path.join(tmp, 'ro'), 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
});
const mk = (name: string, mode = 0o755) => {
  const d = path.join(tmp, name);
  fs.mkdirSync(d, { recursive: true, mode });
  return d;
};

describe('toolDir', () => {
  const local = mk('home/.local/bin'), bin = mk('home/bin'), ro = mk('ro', 0o555);
  test('the first of the bin folders that is on PATH and writable', () => {
    expect(toolDir([local, bin], `/usr/bin:${bin}:${local}`)).toBe(local);
    expect(toolDir([local, bin], `/usr/bin:${bin}`)).toBe(bin);
    expect(toolDir([ro, bin], `${ro}:${bin}`)).toBe(bin);
  });

  test('never /opt/homebrew/bin, even first and on PATH: Homebrew manages it', () => {
    expect(toolDir(['/opt/homebrew/bin', bin], `/opt/homebrew/bin:${bin}`)).toBe(bin);
  });

  test('none: null', () => {
    expect(toolDir([local, bin], '/usr/bin:/bin')).toBeNull();
    expect(toolDir([path.join(tmp, 'gone')], path.join(tmp, 'gone'))).toBeNull();
    expect(toolDir([], '')).toBeNull();
  });
});

describe('rcFile', () => {
  test('zsh: $ZDOTDIR/.zshrc when set, else ~/.zshrc', () => {
    expect(rcFile('/bin/zsh', '/h', {})).toBe('/h/.zshrc');
    expect(rcFile('/bin/zsh', '/h', { ZDOTDIR: '/h/.config/zsh' })).toBe('/h/.config/zsh/.zshrc');
  });

  test('bash: the first of ~/.bash_profile, ~/.bash_login, ~/.profile that exists, as a login bash reads; else ~/.bash_profile', () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rc-'));
    try {
      expect(rcFile('/bin/bash', h, {})).toBe(path.join(h, '.bash_profile'));
      fs.writeFileSync(path.join(h, '.profile'), '');
      expect(rcFile('/opt/homebrew/bin/bash', h, {})).toBe(path.join(h, '.profile'));
      fs.writeFileSync(path.join(h, '.bash_login'), '');
      expect(rcFile('/bin/bash', h, {})).toBe(path.join(h, '.bash_login'));
    } finally {
      fs.rmSync(h, { recursive: true, force: true });
    }
  });

  test('any other shell: null, as Setup can\'t tell which file it reads', () => {
    expect(rcFile('/usr/local/bin/fish', '/h', {})).toBeNull();
  });
});

describe('addPathLine', () => {
  test('makes ~/.local/bin, backs the rc file up, appends the marked line once, and puts the folder on PATH', () => {
    const home = mk('h1'), data = mk('d1');
    fs.writeFileSync(path.join(home, '.zshrc'), 'alias ll="ls -l"'); // no newline at the end
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
    const r = addPathLine({ home, shell: '/bin/zsh', dataDir: data, env, now: () => 1234 });
    expect(r).toEqual({ file: path.join(home, '.zshrc'), line: PATH_LINE, added: true });
    expect(PATH_LINE).toBe('export PATH="$HOME/.local/bin:$PATH" # added by Switchboard');
    expect(fs.statSync(path.join(home, '.local/bin')).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(home, '.zshrc'), 'utf8')).toBe(`alias ll="ls -l"\n${PATH_LINE}\n`);
    expect(fs.readFileSync(path.join(data, 'setup/backups/.zshrc-1234'), 'utf8')).toBe('alias ll="ls -l"');
    expect(env.PATH).toBe(`${path.join(home, '.local/bin')}:/usr/bin:/bin`);

    // Again: nothing more added, no second backup, PATH not doubled.
    expect(addPathLine({ home, shell: '/bin/zsh', dataDir: data, env, now: () => 5678 }).added).toBe(false);
    expect(fs.readFileSync(path.join(home, '.zshrc'), 'utf8')).toBe(`alias ll="ls -l"\n${PATH_LINE}\n`);
    expect(fs.readdirSync(path.join(data, 'setup/backups'))).toEqual(['.zshrc-1234']);
    expect(env.PATH).toBe(`${path.join(home, '.local/bin')}:/usr/bin:/bin`);
  });

  test('any line already marked counts, even one the user edited', () => {
    const home = mk('h2'), data = mk('d2');
    const text = 'export PATH="$HOME/.local/bin:/x:$PATH" # added by Switchboard\n';
    fs.writeFileSync(path.join(home, '.zshrc'), text);
    expect(addPathLine({ home, shell: '/bin/zsh', dataDir: data, env: {} }).added).toBe(false);
    expect(fs.readFileSync(path.join(home, '.zshrc'), 'utf8')).toBe(text);
  });

  test('bash: ~/.bash_profile, made when there is none (and nothing to back up)', () => {
    const home = mk('h3'), data = mk('d3');
    const r = addPathLine({ home, shell: '/bin/bash', dataDir: data, env: {} });
    expect(r.file).toBe(path.join(home, '.bash_profile'));
    expect(fs.readFileSync(r.file, 'utf8')).toBe(`\n${PATH_LINE}\n`);
    expect(fs.existsSync(path.join(data, 'setup/backups'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.zshrc'))).toBe(false);
  });

  test('bash with only ~/.profile: the line goes there, backed up, and no ~/.bash_profile hides it', () => {
    const home = mk('h4'), data = mk('d4');
    fs.writeFileSync(path.join(home, '.profile'), 'export EDITOR=vi\n');
    const r = addPathLine({ home, shell: '/bin/bash', dataDir: data, env: {}, now: () => 7 });
    expect(r.file).toBe(path.join(home, '.profile'));
    expect(fs.readFileSync(r.file, 'utf8')).toBe(`export EDITOR=vi\n\n${PATH_LINE}\n`);
    expect(fs.readFileSync(path.join(data, 'setup/backups/.profile-7'), 'utf8')).toBe('export EDITOR=vi\n');
    expect(fs.existsSync(path.join(home, '.bash_profile'))).toBe(false);
  });

  test('zsh with $ZDOTDIR: its .zshrc', () => {
    const home = mk('h5'), data = mk('d5'), zdot = path.join(home, '.config/zsh');
    fs.mkdirSync(zdot, { recursive: true });
    expect(addPathLine({ home, shell: '/bin/zsh', dataDir: data, env: { ZDOTDIR: zdot } }).file).toBe(path.join(zdot, '.zshrc'));
    expect(fs.existsSync(path.join(home, '.zshrc'))).toBe(false);
  });

  test('another shell: refused, nothing written', () => {
    const home = mk('h6'), data = mk('d6');
    expect(() => addPathLine({ home, shell: '/usr/local/bin/fish', dataDir: data, env: {} })).toThrow(/fish/);
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
