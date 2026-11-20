// IPC contract for Switchboard

import type {
  Snapshot,
  ThreadItem,
  SendResult,
  SavedAnswer,
  Settings,
  LaunchForm,
  MachineId,
  DeepPartial
} from './types';

export interface InboxApi {
  getSnapshot(): Promise<Snapshot>;
  getThread(sessionId: string): Promise<ThreadItem[]>;
  send(sessionId: string, text: string, askId?: string): Promise<SendResult>;
  answerOption(askId: string, optionIndex: number): Promise<SendResult>;
  markHandled(askId: string): Promise<void>;
  reopen(askId: string): Promise<void>;
  toggleTodo(itemId: string): Promise<void>;
  setTodoDone(itemId: string, done: boolean): Promise<void>;
  saveAnswer(askId: string): Promise<void>;
  searchSaved(q: string): Promise<SavedAnswer[]>;
  setMuted(sessionId: string, muted: boolean): Promise<void>;
  updateSettings(patch: DeepPartial<Settings>): Promise<void>;
  previewLaunch(form: LaunchForm): Promise<string>;
  launch(form: LaunchForm): Promise<SendResult>;
  listFolders(machine: MachineId, path: string): Promise<string[]>;
  relayNotes(reviewId: string): Promise<SendResult>;
  relaunchForReview(reviewId: string): Promise<SendResult>;
  endReview(reviewId: string): Promise<void>;
  reviewUrl(reviewId: string): Promise<string>;
  signIn(machine: MachineId, mode: 'run' | 'copy'): Promise<void>;
  focusTerminal(sessionId: string): Promise<void>;
  onSnapshot(cb: (s: Snapshot) => void): () => void;
  /** Main asks the window to open a session, for example from the menu bar or a panel (Ruling 24). */
  onNavigate(cb: (v: NavigateTo) => void): () => void;
}

export interface NavigateTo {
  sessionId: string;
  askId?: string;
  tab?: string;
}

/** What Core serves; onNavigate is sent by main itself (see navigateTo). */
export type CoreApi = Omit<InboxApi, 'onNavigate'>;

/** main -> renderer, carrying a NavigateTo. */
export const NAVIGATE_CHANNEL = 'inbox:navigate';

export const CHANNELS: { [K in keyof CoreApi]: `inbox:${K}` } = {
  getSnapshot: 'inbox:getSnapshot',
  getThread: 'inbox:getThread',
  send: 'inbox:send',
  answerOption: 'inbox:answerOption',
  markHandled: 'inbox:markHandled',
  reopen: 'inbox:reopen',
  toggleTodo: 'inbox:toggleTodo',
  setTodoDone: 'inbox:setTodoDone',
  saveAnswer: 'inbox:saveAnswer',
  searchSaved: 'inbox:searchSaved',
  setMuted: 'inbox:setMuted',
  updateSettings: 'inbox:updateSettings',
  previewLaunch: 'inbox:previewLaunch',
  launch: 'inbox:launch',
  listFolders: 'inbox:listFolders',
  relayNotes: 'inbox:relayNotes',
  relaunchForReview: 'inbox:relaunchForReview',
  endReview: 'inbox:endReview',
  reviewUrl: 'inbox:reviewUrl',
  signIn: 'inbox:signIn',
  focusTerminal: 'inbox:focusTerminal',
  onSnapshot: 'inbox:onSnapshot'
};
