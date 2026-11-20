/// <reference types="vite/client" />
import type { InboxApi } from '../shared/ipc';

declare global {
  interface Window {
    inbox: InboxApi;
  }
}
