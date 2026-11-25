// Tool names inside permissions.allow, deny and ask (spec 5.3, plan Task 8): where the cursor is, and the names the
// schema's rule pattern lists. Pure: no DOM; monaco.ts registers the provider.

type Frame = { t: 'o'; key: string | null; expectKey: boolean } | { t: 'a' };
const LISTS = ['allow', 'deny', 'ask'] as const;

/**
 * The list when `offset` is inside a string that is an element of the top-level `permissions.<list>` array, else null.
 * Tolerant of the half-typed text an editor holds: an unclosed string runs to the end.
 */
export function ruleListAt(text: string, offset: number): 'allow' | 'deny' | 'ask' | null {
  const stack: Frame[] = [];
  for (let i = 0; i < text.length && i < offset; i++) {
    const c = text[i];
    const top = stack.at(-1);
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (offset > i && offset <= j) {
        // Inside this string: an element of permissions.<list>, directly under the top-level object?
        const [root, perms, arr] = stack;
        if (stack.length !== 3 || root.t !== 'o' || root.key !== 'permissions' || perms.t !== 'o' || arr.t !== 'a') return null;
        return (LISTS as readonly string[]).includes(perms.key ?? '') ? (perms.key as (typeof LISTS)[number]) : null;
      }
      if (top?.t === 'o' && top.expectKey) top.key = text.slice(i + 1, j); // keys here are plain words: no unescaping
      i = j;
    } else if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    else if (c === '/' && text[i + 1] === '*') i = text.indexOf('*/', i + 2) < 0 ? text.length : text.indexOf('*/', i + 2) + 1;
    else if (c === '{') stack.push({ t: 'o', key: null, expectKey: true });
    else if (c === '[') stack.push({ t: 'a' });
    else if (c === '}' || c === ']') stack.pop();
    else if (top?.t === 'o' && c === ':') top.expectKey = false;
    else if (top?.t === 'o' && c === ',') [top.expectKey, top.key] = [true, null];
  }
  return null;
}

/** The tool names in the rule pattern's first group of plain names, in order, then `mcp__`. */
export function toolNames(pattern: string): string[] {
  const m = /\(((?:\w+\|)+\w+)\)/.exec(pattern);
  const names = m ? m[1].split('|') : [];
  return [...names.filter((n) => n !== 'mcp__'), 'mcp__'];
}

/** Whether the pattern takes a `(specifier)` after the names: `name(` is offered too. */
export const allowsSpecifier = (pattern: string): boolean => /\((?:\w+\|)+\w+\)\(\\\(/.test(pattern);
