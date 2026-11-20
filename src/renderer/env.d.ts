/// <reference types="vite/client" />
import type { InboxApi, ReviewViewApi } from '../shared/ipc';

declare global {
  interface Window {
    inbox: InboxApi & ReviewViewApi;
  }
}
