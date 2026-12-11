import { describe, test, expect } from 'vitest';
import { screenDirs, mapKey, nearest } from '../../../src/renderer/cafe/keys';
import { resolveKey } from '../../../src/renderer/keys';
import { DEFAULT_KEYBINDINGS } from '../../../src/main/config/keybindings';

describe('cafe keys', () => {
  // No Testcontainers: pure.
  const map = {} as EventTarget, ctx = { map, typing: false }, d45 = screenDirs(45);
  const k = (code: string, o = {}) => ({ key: '', code, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, target: map, ...o });

  test('at yaw 45 ties go clockwise: up north, right east, down south, left west', () => expect(d45).toEqual({ up: 'north', right: 'east', down: 'south', left: 'west' }));
  test('at yaw 0 the axes are exact', () => expect(screenDirs(0)).toEqual({ up: 'north', right: 'east', down: 'south', left: 'west' }));
  test("at the design's yaw 27 (D2) the nearest grid direction wins", () => expect(screenDirs(27)).toEqual({ up: 'north', right: 'east', down: 'south', left: 'west' }));
  test('arrows and WASD walk through the camera', () => { expect(mapKey(k('ArrowUp'), ctx, d45)).toEqual({ walk: 'north' }); expect(mapKey(k('KeyD'), ctx, d45)).toEqual({ walk: 'east' }); });
  test('Space and Enter talk; Q opens quests', () => { expect(mapKey(k('Space'), ctx, d45)).toEqual({ talk: true }); expect(mapKey(k('KeyQ'), ctx, d45)).toEqual({ quests: true }); });
  test.each(['metaKey', 'ctrlKey', 'altKey'])('%s → null', (m) => expect(mapKey(k('ArrowUp', { [m]: true }), ctx, d45)).toBeNull());
  test('a target other than the map, typing, or composing → null', () => {
    expect(mapKey(k('KeyW', { target: {} }), ctx, d45)).toBeNull();
    expect(mapKey(k('KeyW'), { map, typing: true }, d45)).toBeNull();
    expect(mapKey(k('KeyW', { isComposing: true }), ctx, d45)).toBeNull();
    expect(mapKey(k('Escape'), ctx, d45)).toBeNull();
  });
  test('tie-break picks clockwise direction by quadrant', () => {
    expect(nearest({ x: -1, z: -1 })).toBe('north');  // NW → N
    expect(nearest({ x: 1, z: -1 })).toBe('east');    // NE → E
    expect(nearest({ x: 1, z: 1 })).toBe('south');    // SE → S
    expect(nearest({ x: -1, z: 1 })).toBe('west');    // SW → W
  });
  test('the clash check: no default binding takes a key the game uses', () => {
    // Context from commands.ts:40-51: on the Café map, not typing, no dialogs or palette
    const ctx = { betaCafe: true, agentOpen: false, textInputFocus: false, paletteOpen: false, dialogOpen: false };
    for (const key of ['up', 'down', 'left', 'right', 'w', 'a', 's', 'd', 'space', 'enter', 'q', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
      expect(resolveKey([key], DEFAULT_KEYBINDINGS, ctx)).toBeNull();
  });

  // T4.8: Y opens the You panel only while points are on
  test('Y opens the You panel only while points are on', () => {
    expect(mapKey(k('KeyY'), { ...ctx, points: true }, d45)).toEqual({ you: true });
    expect(mapKey(k('KeyY'), ctx, d45)).toBeNull();
  });

  test('the clash check covers y', () => {
    expect(resolveKey(['y'], DEFAULT_KEYBINDINGS, { betaCafe: true })).toBeNull();
  });
});
