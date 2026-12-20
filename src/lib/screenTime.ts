import { invoke } from "@tauri-apps/api/core";

export interface ScreenPrefs {
  enabled: boolean;
  paused: boolean;
  sites: boolean;
  retentionDays: number;
}

export interface ScreenRow {
  /** Day and hour in the local civil time observed during sampling. */
  date: string;
  hour: number;
  app: string;
  displayName?: string | null;
  site: string | null;
  ms: number;
}

export interface ScreenReport {
  prefs: ScreenPrefs;
  rows: ScreenRow[];
  registered: boolean;
  connected: boolean;
  error: boolean;
  startedAt: number | null;
}

// Keep this outside the snapshot, dev mirror, diagnostic report and MCP exports.
// A failed or unavailable native call must never be replaced by demonstration data.
export const screenTime = {
  report: (start: string, end: string) => invoke<ScreenReport>("screen_report", { start, end }),
  configure: async (prefs: ScreenPrefs) => {
    try {
      await invoke<void>("screen_configure", { prefs });
    } finally {
      window.dispatchEvent(new Event("screen-prefs-changed"));
    }
  },
  clear: async (sitesOnly: boolean) => {
    try {
      await invoke<void>("screen_clear", { sitesOnly });
    } finally {
      window.dispatchEvent(new Event("screen-prefs-changed"));
    }
  },
  today: () => invoke<number | null>("screen_today"),
  openExtension: () => invoke<void>("screen_extension"),
  status: () => invoke<ScreenPrefs>("screen_status"),
};
