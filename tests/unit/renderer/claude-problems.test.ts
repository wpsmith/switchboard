import { describe, expect, it } from 'vitest';
import { problemState } from '../../../src/renderer/claude/problems';
import type { Marker } from '../../../src/renderer/claude/monaco';

const err: Marker = { line: 1, column: 20, message: 'String does not match the pattern', severity: 'error' };
const warn: Marker = { line: 1, column: 2, message: 'Deprecated', severity: 'warning' };

describe('problemState', () => {
  it('a trailing comma in a strict file is a syntax error, and Save is off', () => {
    const p = problemState({ strict: true, jsonc: false, text: '{"a":1,}', markers: [] });
    expect(p.syntax).toMatchObject({ line: 1, severity: 'error' });
    expect(p.save).toBe('off');
  });

  it('the same text as JSONC saves', () => {
    const p = problemState({ strict: false, jsonc: true, text: '{"a":1,}', markers: [] });
    expect(p.syntax).toBeNull();
    expect(p.save).toBe('save');
  });

  it('the syntax error comes from its own parse, not the markers', () => {
    expect(problemState({ strict: true, jsonc: false, text: '{"a":1}', markers: [] }).syntax).toBeNull();
    const p = problemState({ strict: true, jsonc: false, text: '{\n  "a": 1\n  "b": 2\n}', markers: [] });
    expect(p.syntax?.line).toBe(3);
  });

  it('a valid text with an error marker saves anyway; warnings alone save', () => {
    const a = problemState({ strict: true, jsonc: false, text: '{"a":1}', markers: [err, warn] });
    expect(a).toMatchObject({ syntax: null, errors: [err], warnings: [warn], save: 'anyway' });
    expect(problemState({ strict: true, jsonc: false, text: '{"a":1}', markers: [warn] }).save).toBe('save');
  });
});
