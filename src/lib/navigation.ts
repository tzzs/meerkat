import { TAB_ORDER, type TabConfig } from "./types";

export const SECTIONS = ["monitor", "screen", "tools", "settings"] as const;
export type Section = (typeof SECTIONS)[number];

export const MONITORS = ["overview", "history", "cpu", "memory", "disk", "network", "gpu", "battery"] as const;
export type Monitor = (typeof MONITORS)[number];

export function isMonitor(id: string): id is Monitor {
  return (MONITORS as readonly string[]).includes(id);
}

export function monitorTabs(config: readonly TabConfig[], hidePower: boolean) {
  const visible = config.filter(x => x.visible && isMonitor(x.id) && !(hidePower && x.id === "battery"));
  // Old layouts can have every eligible monitor hidden.
  return visible.length ? visible : [{ id: "overview", visible: true, sections: [] }];
}

export function sectionFor(tab: string, settings: boolean): Section {
  if (settings) return "settings";
  if (tab === "screen") return "screen";
  return isMonitor(tab) ? "monitor" : "tools";
}

/** Where the window remembers the tab it was last left on, for "open on the last tab". */
export const LAST_TAB_KEY = "meerkat.lastTab";

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;

/** localStorage, or nothing: a locked-down profile throws on the mere property access. */
function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readLastTab(from: Reader | null = storage()): string | null {
  try {
    return from?.getItem(LAST_TAB_KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeLastTab(tab: string, to: Writer | null = storage()): void {
  try {
    to?.setItem(LAST_TAB_KEY, tab);
  } catch {
    // Storage full or disabled: the window opens on Overview next time, which is the default.
  }
}

/**
 * Ctrl+1 to Ctrl+8 follow the visible monitoring tabs. The sidebar's own entries are reached
 * with Alt+1 to Alt+4, so the two number ranges never collide.
 */
export const SHORTCUT_TABS = MONITORS.length;

/**
 * The tab a digit key selects, counted along the tabs the bar is showing (a hidden tab takes no
 * number). Null for any key that is not one of the digits, and for a place the bar has no tab in.
 */
export function tabForShortcut(key: string, shown: readonly string[]): string | null {
  return /^[1-8]$/.test(key) ? (shown[Number(key) - 1] ?? null) : null;
}

/** What the tab at this place in the bar says about its shortcut: "Ctrl+3", or nothing past the eighth. */
export function shortcutHint(index: number): string | null {
  return Number.isInteger(index) && index >= 0 && index < SHORTCUT_TABS ? `Ctrl+${index + 1}` : null;
}

export function isTabId(id: string | null | undefined): id is (typeof TAB_ORDER)[number] {
  return typeof id === "string" && (TAB_ORDER as readonly string[]).includes(id);
}

/** Legacy tool visibility settings only applied to the old tab strip. */
export function openingTab(openWindowOn: string, lastTab: string | null, tabs: readonly TabConfig[], hidePower = false): string {
  const wanted = openWindowOn === "last" ? lastTab : openWindowOn;
  if (wanted === "screen" || (isTabId(wanted) && !isMonitor(wanted))) return wanted;
  const shown = monitorTabs(tabs, hidePower).map(x => x.id);
  if (wanted && shown.includes(wanted)) return wanted;
  return shown.includes("overview") ? "overview" : shown[0];
}
