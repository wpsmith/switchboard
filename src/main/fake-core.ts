import { EventEmitter } from 'node:events';
import type { InboxApi } from '../shared/ipc';
import type { SendResult, Snapshot, ThreadItem } from '../shared/types';
import { launchPreview } from './launch/command';
import { deepMerge } from './store/repo';

export interface FakeCall {
  method: keyof InboxApi;
  args: unknown[];
}

/**
 * Stands in for Core in e2e tests (SWITCHBOARD_FAKE=<fixture.json>): serves the fixture's Snapshot,
 * plus its optional `threads` keyed by session id, and records every call for the tests to check.
 */
export class FakeCore {
  readonly api: InboxApi;
  readonly calls: FakeCall[] = [];
  private emitter = new EventEmitter();

  constructor(
    private snap: Snapshot,
    threads: Record<string, ThreadItem[]> = {}
  ) {
    const sent = async (): Promise<SendResult> => ({ ok: true, receipt: 'Typed by FakeCore' });
    const nothing = async (): Promise<void> => {};
    const impl: InboxApi = {
      getSnapshot: async () => this.snap,
      getThread: async (id) => threads[id] ?? [],
      send: sent,
      answerOption: sent,
      launch: sent,
      relayNotes: sent,
      relaunchForReview: sent,
      markHandled: nothing,
      reopen: nothing,
      toggleTodo: nothing,
      setTodoDone: nothing,
      saveAnswer: nothing,
      setMuted: nothing,
      endReview: nothing,
      signIn: nothing,
      focusTerminal: nothing,
      searchSaved: async () => [],
      listFolders: async () => [],
      reviewUrl: async () => '',
      previewLaunch: async (form) => launchPreview(form),
      updateSettings: async (patch) => {
        this.snap = { ...this.snap, settings: deepMerge(this.snap.settings, patch) };
        this.emitter.emit('snapshot', this.snap);
      },
      onSnapshot: (cb) => {
        this.emitter.on('snapshot', cb);
        return () => this.emitter.off('snapshot', cb);
      }
    };
    const recorded = { ...impl };
    for (const k of Object.keys(impl) as (keyof InboxApi)[]) {
      if (k === 'onSnapshot') continue;
      const f = impl[k] as (...a: unknown[]) => unknown;
      (recorded as Record<string, unknown>)[k] = (...args: unknown[]) => {
        this.calls.push({ method: k, args });
        return f(...args);
      };
    }
    this.api = recorded;
  }

  static fromFile(json: string): FakeCore {
    const { threads, ...snap } = JSON.parse(json) as Snapshot & { threads?: Record<string, ThreadItem[]> };
    return new FakeCore(snap, threads);
  }
}
