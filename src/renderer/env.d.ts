/// <reference types="vite/client" />
import type { ClaudeFilesApi, InboxApi, ReviewViewApi } from '../shared/ipc';

declare global {
  interface Window {
    inbox: InboxApi & ReviewViewApi & ClaudeFilesApi;
  }
}
