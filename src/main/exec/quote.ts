/**
 * Shell quoting utilities for safe command construction.
 */

/**
 * Creates a single-quoted shell literal, preserving leading ~ unquoted.
 * Escapes single quotes using '\'' (close quote, escaped quote, open quote).
 */
export function shq(v: string): string {
  if (v.startsWith('~/')) {
    const rest = v.slice(2);
    return `~/'${rest.replace(/'/g, "'\\''")}'`;
  }
  return `'${v.replace(/'/g, "'\\''")}'`;
}

/** One shell command line: the command word (bare when it's a plain word), then each argument shq-quoted. */
export function shellLine([cmd, ...args]: string[]): string {
  return [/^[\w./-]+$/.test(cmd) ? cmd : shq(cmd), ...args.map(shq)].join(' ');
}

/**
 * Creates a double-quoted string with proper escaping for shell metacharacters.
 * Escapes: backslash, double quote, dollar sign, backtick.
 */
export function dq(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`')}"`;
}

/**
 * Converts a string to lowercase kebab-case slug.
 * Replaces runs of characters other than a-z, 0-9, _, - with a single dash.
 * Collapses consecutive dashes to one. Removes leading dash. Preserves underscores.
 */
export function slug(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-/, '');
}

/**
 * Converts a string to lowercase kebab-case slug, removing trailing dashes.
 * Falls back to 'session' if the result is empty or only dashes.
 */
export function finalSlug(v: string): string {
  const s = slug(v).replace(/-+$/, '');
  return s === '' ? 'session' : s;
}
