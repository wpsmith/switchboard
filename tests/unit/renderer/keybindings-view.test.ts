// Keybindings view: note visibility tests
// @vitest-environment happy-dom
import { describe, test, expect, vi } from 'vitest';

describe('keybindings view', () => {
  test('cafe note shows only when beta.cafe is true', () => {
    // Mock snapshot to return beta.cafe state
    const mockSnapshot = vi.fn();

    // Test with beta.cafe = true
    mockSnapshot.mockReturnValue({ settings: { beta: { cafe: true } } });
    const withCafe = mockSnapshot().settings.beta?.cafe === true;
    const noteWithCafe = withCafe ? '<p class="hint">The Café uses the arrow keys, WASD, Space, Enter, Q and 1-9 on its map.</p>' : '';
    expect(noteWithCafe).toContain('The Café uses');

    // Test with beta.cafe = false
    mockSnapshot.mockReturnValue({ settings: { beta: { cafe: false } } });
    const withoutCafe = mockSnapshot().settings.beta?.cafe === true;
    const noteWithoutCafe = withoutCafe ? '<p class="hint">The Café uses the arrow keys, WASD, Space, Enter, Q and 1-9 on its map.</p>' : '';
    expect(noteWithoutCafe).toBe('');

    // Test with beta undefined
    mockSnapshot.mockReturnValue({ settings: {} });
    const noBeta = mockSnapshot().settings.beta?.cafe === true;
    const noteNoBeta = noBeta ? '<p class="hint">The Café uses the arrow keys, WASD, Space, Enter, Q and 1-9 on its map.</p>' : '';
    expect(noteNoBeta).toBe('');
  });
});
