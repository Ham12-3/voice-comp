// App settings. Later milestones add model IDs, hotkeys, limits, and
// persistence; M0 only needs overlay behaviour.

export interface AppConfig {
  overlay: {
    /** How often main samples the real cursor, per second. */
    cursorPollHz: number;
    /** Show a dashed border so you can see where the overlay is. */
    debugBorder: boolean;
  };
}

export const defaultConfig: AppConfig = {
  overlay: {
    cursorPollHz: 60,
    debugBorder: false,
  },
};

export const config: AppConfig = structuredClone(defaultConfig);
