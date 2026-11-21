import { describe, expect, test, vi } from 'vitest';

// Minimal DOM mocks for testing signin-dialog rendering
class MockElement {
  id = '';
  private htmlContent = '';
  private listeners: Map<string, Function> = new Map();
  private elementsById: Map<string, MockElement> = new Map();

  querySelector(selector: string): MockElement | null {
    // Simple id selector
    if (selector.startsWith('#')) {
      const id = selector.slice(1);
      return this.elementsById.get(id) || null;
    }
    return null;
  }

  addEventListener(event: string, handler: Function): void {
    this.listeners.set(event, handler);
  }

  click(): void {
    const handler = this.listeners.get('click');
    if (handler) handler();
  }

  // Parse simple HTML to extract id attributes and create child elements
  set innerHTML(html: string) {
    this.htmlContent = html;
    this.elementsById.clear();

    // Extract button elements with ids
    const runMatch = html.match(/<button[^>]*id="run-signin"/);
    const copyMatch = html.match(/<button[^>]*id="copy-signin"/);

    if (runMatch) {
      const runBtn = new MockElement();
      runBtn.id = 'run-signin';
      this.elementsById.set('run-signin', runBtn);
    }

    if (copyMatch) {
      const copyBtn = new MockElement();
      copyBtn.id = 'copy-signin';
      this.elementsById.set('copy-signin', copyBtn);
    }
  }

  get innerHTML(): string {
    return this.htmlContent;
  }
}

describe('signin-dialog', () => {
  test('dialog renders and "Run it" button calls signIn(machine, "run")', async () => {
    let renderFn: ((root: any, v: any) => void) | null = null;
    const signInMock = vi.fn();

    // Mock router and window.inbox
    vi.doMock('../../../src/renderer/router', () => ({
      registerView: (kind: string, render: (root: any, v: any) => void) => {
        if (kind === 'signin') renderFn = render;
      },
      snapshot: () => ({ machines: [{ id: 'test-machine', awsProfile: 'dev-profile' }] })
    }));

    (global as any).window = { inbox: { signIn: signInMock } };

    // Import signin-dialog which calls registerView
    await import('../../../src/renderer/views/signin-dialog');

    expect(renderFn).toBeTruthy();

    // Render the view
    const root = new MockElement();
    const view = { kind: 'signin' as const, machine: 'test-machine' };
    renderFn!(root, view);

    // Verify buttons exist
    const runButton = root.querySelector('#run-signin');
    const copyButton = root.querySelector('#copy-signin');
    expect(runButton).toBeTruthy();
    expect(copyButton).toBeTruthy();

    // Click "Run it" button
    runButton!.click();
    expect(signInMock).toHaveBeenCalledWith('test-machine', 'run');

    // Click "I'll run it myself" button
    signInMock.mockClear();
    copyButton!.click();
    expect(signInMock).toHaveBeenCalledWith('test-machine', 'copy');
  });
});
