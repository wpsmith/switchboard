// All settings lists every setting (spec 5.4): each leaf of the Settings type in src/shared/types.ts, read with the
// TypeScript compiler, has a registry entry, so it shows on All settings and in settings.json's schema. A new
// setting with no `spec(...)` line in schema.ts fails here. App state, kept in the database, is the only exception.
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { BUILTIN_SETTINGS } from '../../../src/main/config/schema';

/** What the database keeps (store/repo.ts AppState), not settings.json. */
const APP_STATE = ['hooksOffered', 'setupOffered', 'imported', 'homeSeenAt', 'classifier.setupDismissed'];

function settingsLeaves(): string[] {
  const file = path.resolve(import.meta.dirname, '../../../src/shared/types.ts');
  const program = ts.createProgram([file], { strict: true, noEmit: true });
  const checker = program.getTypeChecker();
  const src = program.getSourceFile(file)!;
  let settings: ts.InterfaceDeclaration | undefined;
  src.forEachChild((n) => {
    if (ts.isInterfaceDeclaration(n) && n.name.text === 'Settings') settings = n;
  });
  const out: string[] = [];
  // A nested object type with named properties is walked; a primitive, a union of literals, a list or a
  // Record<string, …> (no named properties) is one setting. Record<NotifyEvent, …> names each event.
  const walk = (type: ts.Type, prefix: string): void => {
    const t = checker.getNonNullableType(type);
    const props = t.isUnion() || t.isLiteral() || checker.isArrayType(t) || !(t.flags & ts.TypeFlags.Object) ? [] : checker.getPropertiesOfType(t);
    if (!props.length) return void out.push(prefix);
    for (const p of props) walk(checker.getTypeOfSymbolAtLocation(p, settings!), prefix ? `${prefix}.${p.name}` : p.name);
  };
  walk(checker.getTypeAtLocation(settings!), '');
  return out.sort();
}

test('every setting in the Settings type has a registry entry, so All settings shows it', () => {
  const leaves = settingsLeaves();
  expect(leaves.length).toBeGreaterThan(30); // the walk found the tree, not one node
  const ids = new Set(BUILTIN_SETTINGS.map((s) => s.id));
  expect(leaves.filter((l) => !ids.has(l) && !APP_STATE.includes(l))).toEqual([]);
}, 30_000); // it builds a TypeScript program: seconds of CPU, more when the whole unit suite shares the cores

test('every registry entry is a setting in the Settings type (no stale entries), and app state stays out', () => {
  const leaves = new Set(settingsLeaves());
  expect(BUILTIN_SETTINGS.map((s) => s.id).filter((id) => !leaves.has(id))).toEqual([]);
  expect(BUILTIN_SETTINGS.map((s) => s.id).filter((id) => APP_STATE.includes(id))).toEqual([]);
});
