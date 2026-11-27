// Real names (people, hosts, projects, domains, employers) that must not appear in tracked files or release notes.
// personal-names.sha256 holds only sha256 hashes of the lowercased names, so the list itself names nobody: each line
// is a hash, then optionally the files where that name is allowed. A name is one word, or up to 3 words joined by
// - / . or _ (acme-corp, projects/acme), hashed with - between them.
//   node scripts/personal-names.mjs --hash < .private/personal-names.txt > personal-names.sha256
//     hashes a plain list (same format, a name instead of a hash; # comments) kept out of git
//   ... | node scripts/personal-names.mjs --drop
//     passes on only the stdin lines that name nobody (ship.sh's release notes)
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '../personal-names.sha256');
export const sha = (s) => createHash('sha256').update(s).digest('hex');

/** hash -> the files where that name is allowed. A missing list bans nothing. */
export function readList(file = LIST) {
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const [hash, ...allowed] = line.trim().split(/\s+/);
    if (hash && !hash.startsWith('#')) out.set(hash, allowed);
  }
  return out;
}

/** The hashes of every name-shaped word in `text`: each word, and each run of 2 or 3 words joined by - / . _ */
export function hashesIn(text) {
  const out = new Set();
  for (const run of text.toLowerCase().match(/[a-z0-9]+(?:[-/._][a-z0-9]+)*/g) ?? []) {
    const parts = run.split(/[-/._]/);
    for (let i = 0; i < parts.length; i++) {
      for (let n = 1; n <= 3 && i + n <= parts.length; n++) out.add(sha(parts.slice(i, i + n).join('-')));
    }
  }
  return out;
}

const names = (text, list) => [...hashesIn(text)].filter((h) => list.has(h));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const input = fs.readFileSync(0, 'utf8');
  if (process.argv[2] === '--hash') {
    for (const line of input.split('\n')) {
      const [name, ...allowed] = line.trim().split(/\s+/);
      if (name && !name.startsWith('#')) console.log([sha(name.toLowerCase().replace(/[/._]/g, '-')), ...allowed].join('  '));
    }
  } else if (process.argv[2] === '--drop') {
    const list = readList();
    for (const line of input.split('\n')) if (line && names(line, list).length === 0) console.log(line);
  } else {
    console.error('usage: personal-names.mjs --hash | --drop'); process.exit(2);
  }
}
