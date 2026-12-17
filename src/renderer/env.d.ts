import type { BuddyApi } from '../shared/ipc';

declare global {
  interface Window {
    buddy: BuddyApi;
  }
}

export {};
