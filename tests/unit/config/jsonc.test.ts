// JSONC (spec 5.4): comments and trailing commas allowed; edits splice the text, keeping comments,
// key order and unknown keys byte for byte.
import { describe, expect, test } from 'vitest';
import { appendToArray, editStringList, parseJsonc, setTopLevelKey } from '../../../src/main/config/jsonc';

function value(text: string): unknown {
  const r = parseJsonc(text);
  expect(r.errors).toEqual([]);
  return r.value;
}

describe('parseJsonc', () => {
  test('comments and trailing commas', () => {
    expect(parseJsonc('// c\n{ "a": 1, /* b */ "b": [1,2,], }')).toEqual({ value: { a: 1, b: [1, 2] }, errors: [] });
  });

  test('a double comma gives one error on line 1', () => {
    const r = parseJsonc('{ "a": 1,, }');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].line).toBe(1);
    expect(r.errors[0].column).toBe(10);
  });

  test('error line counts newlines', () => {
    const r = parseJsonc('{\n  "a": 1\n  "b": 2\n}');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ line: 3, column: 3 });
  });

  test('strings containing // and /* and escaped quotes are not comments', () => {
    expect(value('{ "u": "http://x/*y*/", "q": "a\\"b // c", "e": "\\u0041\\n" }')).toEqual({
      u: 'http://x/*y*/',
      q: 'a"b // c',
      e: 'A\n',
    });
  });

  test('CRLF line endings and a BOM', () => {
    expect(value('\uFEFF{\r\n  // c\r\n  "a": 1,\r\n}\r\n')).toEqual({ a: 1 });
  });

  test('nested values, numbers and literals', () => {
    expect(value('{"o":{"p":[true,false,null,-1.5e2,0]}}')).toEqual({ o: { p: [true, false, null, -150, 0] } });
  });

  test('empty or comment-only text is no value and no error', () => {
    expect(parseJsonc('')).toEqual({ value: undefined, errors: [] });
    expect(parseJsonc('  // nothing yet\n')).toEqual({ value: undefined, errors: [] });
  });

  test('broken input reports an error instead of throwing', () => {
    for (const bad of ['{', '{"a" 1}', '{"a": tru}', '"open', '/* open', '{} x', '[1 2]', '{"a": 01}']) {
      const r = parseJsonc(bad);
      expect(r.errors, bad).toHaveLength(1);
      expect(r.value, bad).toBeUndefined();
    }
  });

  test('very deep nesting is an error, not a stack overflow', () => {
    const r = parseJsonc('['.repeat(100000));
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].message).toBe('Nested too deeply');
    expect(value('['.repeat(200) + ']'.repeat(200))).toBeDefined();
  });

  test('__proto__ is an ordinary key', () => {
    const v = value('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    expect(Object.keys(v)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('setTopLevelKey', () => {
  test('adding a key keeps comments', () => {
    const out = setTopLevelKey('{\n  // keep\n  "a": 1\n}\n', 'b', true);
    expect(value(out)).toEqual({ a: 1, b: true });
    expect(out).toContain('// keep');
    expect(out).toBe('{\n  // keep\n  "a": 1,\n  "b": true\n}\n');
  });

  test('replacing a key keeps its position', () => {
    const out = setTopLevelKey('{\n  "a": 1,\n  "b": 2\n}\n', 'a', 5);
    expect(out).toBe('{\n  "a": 5,\n  "b": 2\n}\n');
    expect(Object.keys(value(out) as object)).toEqual(['a', 'b']);
  });

  test('removing a key keeps the comment', () => {
    const out = setTopLevelKey('{\n  // keep\n  "a": 1\n}\n', 'a', undefined);
    expect(out).toBe('{\n  // keep\n}\n');
    expect(value(out)).toEqual({});
  });

  test('removing the first, middle and last keys', () => {
    const t = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n';
    expect(setTopLevelKey(t, 'a', undefined)).toBe('{\n  "b": 2,\n  "c": 3\n}\n');
    expect(setTopLevelKey(t, 'b', undefined)).toBe('{\n  "a": 1,\n  "c": 3\n}\n');
    expect(setTopLevelKey(t, 'c', undefined)).toBe('{\n  "a": 1,\n  "b": 2\n}\n');
  });

  test('removing a key with a trailing comment keeps the comment', () => {
    const out = setTopLevelKey('{\n  "a": 1, // about a\n  "b": 2\n}\n', 'a', undefined);
    expect(out).toContain('// about a');
    expect(value(out)).toEqual({ b: 2 });
  });

  test('removing a missing key changes nothing', () => {
    const t = '{\n  "a": 1\n}\n';
    expect(setTopLevelKey(t, 'zz', undefined)).toBe(t);
  });

  test('empty text gives a new object', () => {
    expect(setTopLevelKey('', 'b', true)).toBe('{\n  "b": true\n}\n');
    expect(setTopLevelKey('  \n', 'b', true)).toBe('{\n  "b": true\n}\n');
    expect(setTopLevelKey('{}', 'b', true)).toBe('{\n  "b": true\n}');
  });

  test('comment-only text keeps the comment', () => {
    const out = setTopLevelKey('// my settings\n', 'b', true);
    expect(out).toContain('// my settings');
    expect(value(out)).toEqual({ b: true });
  });

  test('an unknown key survives byte for byte', () => {
    const unknown = '"zzz": {"x":1}';
    const out = setTopLevelKey(`{\n  ${unknown},\n  "a": 1\n}\n`, 'a', 2);
    expect(out).toContain(unknown);
    expect(setTopLevelKey(out, 'b', 'new')).toContain(unknown);
    expect(setTopLevelKey(out, 'a', undefined)).toContain(unknown);
  });

  test('uses the file indentation for new keys and nested objects', () => {
    const out = setTopLevelKey('{\n    "a": 1\n}\n', 'o', { x: [1] });
    expect(out).toBe('{\n    "a": 1,\n    "o": {\n        "x": [\n            1\n        ]\n    }\n}\n');
    const tabs = setTopLevelKey('{\n\t"a": 1\n}\n', 'b', 2);
    expect(tabs).toBe('{\n\t"a": 1,\n\t"b": 2\n}\n');
  });

  test('replacing with a nested object indents it under the key', () => {
    const out = setTopLevelKey('{\n  "o": 1,\n  "z": 2\n}\n', 'o', { x: 1 });
    expect(out).toBe('{\n  "o": {\n    "x": 1\n  },\n  "z": 2\n}\n');
  });

  test('adding after a trailing comma or a trailing comment', () => {
    expect(setTopLevelKey('{\n  "a": 1,\n}\n', 'b', 2)).toBe('{\n  "a": 1,\n  "b": 2\n}\n');
    const out = setTopLevelKey('{\n  "a": 1 // note\n}\n', 'b', 2);
    expect(out).toBe('{\n  "a": 1, // note\n  "b": 2\n}\n');
    expect(value(out)).toEqual({ a: 1, b: 2 });
  });

  test('single-line objects stay on one line', () => {
    expect(setTopLevelKey('{ "a": 1 }', 'b', 2)).toBe('{ "a": 1, "b": 2 }');
    expect(setTopLevelKey('{ "a": 1, "b": 2 }', 'a', undefined)).toBe('{ "b": 2 }');
    expect(setTopLevelKey('{ "a": 1, "b": 2 }', 'b', undefined)).toBe('{ "a": 1 }');
  });

  test('CRLF and BOM are kept', () => {
    const out = setTopLevelKey('\uFEFF{\r\n  "a": 1\r\n}\r\n', 'b', 2);
    expect(out).toBe('\uFEFF{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n');
    expect(setTopLevelKey(out, 'a', undefined)).toBe('\uFEFF{\r\n  "b": 2\r\n}\r\n');
  });

  test('keys with // or quotes in them match by decoded value', () => {
    const out = setTopLevelKey('{\n  "a\\"//b": 1\n}\n', 'a"//b', 2);
    expect(value(out)).toEqual({ 'a"//b': 2 });
  });

  test('duplicate keys: set replaces the one in effect, remove removes all', () => {
    const t = '{\n  "a": 1,\n  "a": 2\n}\n';
    expect(value(setTopLevelKey(t, 'a', 3))).toEqual({ a: 3 });
    expect(value(setTopLevelKey(t, 'a', undefined))).toEqual({});
  });

  test('refuses to edit a broken file or a non-object', () => {
    expect(() => setTopLevelKey('{ "a": 1,, }', 'b', 1)).toThrow(/line 1/);
    expect(() => setTopLevelKey('[1]', 'b', 1)).toThrow(/object/);
  });
});

describe('appendToArray', () => {
  test('appends and keeps the comment', () => {
    const out = appendToArray('[\n  // first\n]\n', { key: 'cmd+k' });
    expect(value(out)).toEqual([{ key: 'cmd+k' }]);
    expect(out).toContain('// first');
    expect(out).toBe('[\n  // first\n  {\n    "key": "cmd+k"\n  }\n]\n');
  });

  test('adds a comma after the last element', () => {
    const out = appendToArray('[\n  1\n]\n', 2);
    expect(out).toBe('[\n  1,\n  2\n]\n');
  });

  test('empty text, [] and one-line arrays', () => {
    expect(appendToArray('', 1)).toBe('[\n  1\n]\n');
    expect(appendToArray('[]', 1)).toBe('[\n  1\n]');
    expect(appendToArray('[1, 2,]', 3)).toBe('[1, 2, 3]');
    expect(appendToArray('[1]', 2)).toBe('[1, 2]');
  });

  test('refuses a non-array', () => {
    expect(() => appendToArray('{}', 1)).toThrow(/array/);
  });
});

describe('editStringList', () => {
  const P = ['permissions', 'allow'];

  test('creates the objects and the array along the path', () => {
    expect(JSON.parse(editStringList('{}', P, { add: ['Bash(x)'] }))).toEqual({ permissions: { allow: ['Bash(x)'] } });
    expect(JSON.parse(editStringList('', P, { add: ['Bash(x)'] }))).toEqual({ permissions: { allow: ['Bash(x)'] } });
    const out = editStringList('{\n  "permissions": {\n    "deny": []\n  }\n}\n', P, { add: ['Bash(x)'] });
    expect(out).toBe('{\n  "permissions": {\n    "deny": [],\n    "allow": [\n      "Bash(x)"\n    ]\n  }\n}\n');
  });

  test('keeps the bytes of every other key, and comments', () => {
    const env = '"env": {\n    "A": "1" // why\n  }';
    const out = editStringList(`{\n  ${env},\n  "permissions": {\n    "allow": [\n      "Bash(a)"\n    ]\n  }\n}\n`, P, { add: ['Bash(b)'] });
    expect(out).toContain(env);
    expect(value(out)).toEqual({ env: { A: '1' }, permissions: { allow: ['Bash(a)', 'Bash(b)'] } });
  });

  test('removing the last element leaves an empty list', () => {
    const out = editStringList('{\n  "permissions": {\n    "allow": [\n      "Bash(a)"\n    ]\n  }\n}\n', P, { remove: ['Bash(a)'] });
    expect(JSON.parse(out)).toEqual({ permissions: { allow: [] } });
    expect(out).toContain('"allow": []');
  });

  test('removes every exact match, then adds only what is missing', () => {
    const text = '{ "permissions": { "allow": ["a", "b", "a"] } }';
    expect(JSON.parse(editStringList(text, P, { remove: ['a'], add: ['b', 'c', 'c'] }))).toEqual({ permissions: { allow: ['b', 'c'] } });
    expect(editStringList(text, P, { add: ['b'] })).toBe(text);
  });

  test('keeps four-space indentation', () => {
    const out = editStringList('{\n    "permissions": {\n        "allow": [\n            "a"\n        ]\n    }\n}\n', P, { add: ['b'] });
    expect(out).toBe('{\n    "permissions": {\n        "allow": [\n            "a",\n            "b"\n        ]\n    }\n}\n');
    const fresh = editStringList('{\n    "model": "x"\n}\n', P, { add: ['b'] });
    expect(fresh).toBe('{\n    "model": "x",\n    "permissions": {\n        "allow": [\n            "b"\n        ]\n    }\n}\n');
  });

  test('adding to an empty nested list indents it', () => {
    const out = editStringList('{\n  "permissions": {\n    "allow": []\n  }\n}\n', P, { add: ['a'] });
    expect(out).toBe('{\n  "permissions": {\n    "allow": [\n      "a"\n    ]\n  }\n}\n');
  });

  test('throws on a broken file, an array at the top, or a path through a non-object', () => {
    expect(() => editStringList('[', P, { add: ['a'] })).toThrow();
    expect(() => editStringList('[]', P, { add: ['a'] })).toThrow(/object/);
    expect(() => editStringList('{ "permissions": 1 }', P, { add: ['a'] })).toThrow();
    expect(() => editStringList('{ "permissions": { "allow": {} } }', P, { add: ['a'] })).toThrow();
  });
});
