import { dict, type Key } from "../i18n/en";
import { isMonitor } from "./navigation";
import type { SectionConfig, Settings, TabConfig, WindowSectionConfig } from "./types";

/**
 * The tabs that are made of sections. The window's "tools" tab is a list of tools rather than
 * cards, so it has none.
 */
const SECTION_TABS = [
  "overview",
  "history",
  "cpu",
  "memory",
  "disk",
  "network",
  "gpu",
  "battery",
  "sound",
  "bluetooth",
  "perf",
] as const;

/** The tab ids that have sections. */
export type SectionTab = (typeof SECTION_TABS)[number];

/** The dictionary's keys that name a section. */
export type SectionLabelKey = Extract<Key, `section.${string}`>;

/** The section ids the dictionary has a name for, in one tab. */
type NamedSectionIds<T extends SectionTab> =
  Extract<SectionLabelKey, `section.${T}.${string}`> extends `section.${T}.${infer I}` ? I : never;

/**
 * The sections each window tab is made of, in their default order. The cards at the top of a
 * tab (the figure and its meter) are what the tab is, not sections, and cannot be hidden.
 *
 * This is the authority. The settings file stores a list per tab, empty by default, and every
 * id in it has to be one of these: that is what keeps a file written by another version from
 * naming a card this build has never drawn. The Rust side keeps the defaults it writes to
 * disk in step with this list, and the test in `src-tauri/src/settings.rs` reads this file to
 * prove the two have not drifted apart.
 *
 * The `satisfies` clause is the other half of that promise: a section may only be listed here
 * if the dictionary has a name for it, so a card can never be drawn without a title.
 */
export const SECTION_TREE = {
  overview: ["charts", "topApps", "worthALook", "runaway", "storage", "byHour"],
  history: ["timeline", "ranking", "events"],
  cpu: ["perCore", "history", "apps"],
  memory: ["apps", "breakdown", "history"],
  disk: ["today", "volumes", "storageMap", "history", "apps"],
  network: ["totals", "adapters", "history", "ports", "connections"],
  gpu: ["adapters", "apps", "history"],
  battery: ["power", "history"],
  sound: ["output", "apps", "input"],
  bluetooth: ["devices"],
  perf: ["setup", "live", "history"],
} as const satisfies { [T in SectionTab]: readonly NamedSectionIds<T>[] };

/** The section ids of one tab, in design order. */
export type SectionId<T extends SectionTab = SectionTab> = (typeof SECTION_TREE)[T][number];

/** Every section id the window can draw. */
export type WindowSectionId = SectionId;

/**
 * The same list, open to any tab id: a settings file can name a tab this build does not have,
 * and the lookup has to answer for it rather than fail.
 */
export const TAB_SECTIONS: Readonly<Record<string, readonly string[]>> = SECTION_TREE;

/** Whether this build has a tab with sections. */
function isSectionTab(tab: string): tab is SectionTab {
  return Object.hasOwn(SECTION_TREE, tab);
}

/** The ids of one tab's sections, in design order; nothing for a tab this build does not have. */
function defaultOrder(tab: string): readonly WindowSectionId[] {
  return isSectionTab(tab) ? SECTION_TREE[tab] : [];
}

/** Whether this build draws a section with this id in this tab. */
function hasSection(tab: string, id: string): id is WindowSectionId {
  return defaultOrder(tab).some((known) => known === id);
}

/**
 * A tab's sections as the window draws them, hidden ones included: the saved list in its saved
 * order, then whatever the saved list does not mention, visible and in default order. An empty
 * saved list therefore means "all of them, as designed", and a list written before a section
 * existed shows the new one rather than losing it. Ids this build does not know are dropped.
 *
 * The ids that come out have been checked against the authority, so they are section ids and
 * not whatever a settings file happened to hold.
 */
export function effectiveSections(
  config: Pick<TabConfig, "sections"> | undefined,
  tab: string,
): WindowSectionConfig[] {
  const known = defaultOrder(tab);
  const seen = new Set<string>();
  const out: WindowSectionConfig[] = [];
  for (const section of config?.sections ?? []) {
    if (!hasSection(tab, section.id)) continue;
    if (seen.has(section.id)) continue;
    seen.add(section.id);
    out.push({ id: section.id, visible: section.visible });
  }
  for (const id of known) if (!seen.has(id)) out.push({ id, visible: true });
  return out;
}

/**
 * The section ids a tab should draw, in the order to draw them. The tabs used to ask "is this
 * one shown?" of a fixed sequence, so a saved order was stored and then ignored.
 */
export function visibleSections(settings: Pick<Settings, "window">, tab: string): WindowSectionId[] {
  const config = settings.window.tabs.find((t) => t.id === tab);
  return effectiveSections(config, tab)
    .filter((section) => section.visible)
    .map((section) => section.id);
}

/**
 * `id` one place earlier or later among the items `movable` accepts; the others stay where they
 * are. The panel's tile list can hold ids that are not metrics, which are never drawn and are
 * not offered for reordering, so a step has to skip over them rather than swap with one.
 */
export function moveWithin<T extends { id: string }>(
  list: readonly T[],
  id: string,
  delta: -1 | 1,
  movable: (item: T) => boolean = () => true,
): T[] {
  const out = [...list];
  const from = out.findIndex((item) => item.id === id);
  if (from === -1) return out;
  for (let to = from + delta; to >= 0 && to < out.length; to += delta) {
    if (!movable(out[to])) continue;
    [out[from], out[to]] = [out[to], out[from]];
    return out;
  }
  return out;
}

/** The settings with one tab's section list replaced; an empty list is "as designed". */
export function withTabSections<S extends Pick<Settings, "window">>(
  settings: S,
  tab: string,
  sections: SectionConfig[],
): S {
  return {
    ...settings,
    window: {
      ...settings.window,
      tabs: settings.window.tabs.map((config) => (config.id === tab ? { ...config, sections } : config)),
    },
  };
}

/**
 * The settings with one monitor moved among the monitoring tabs.
 *
 * The window's bar is the monitoring tabs; the pages of the Tools page keep their slots in the
 * settings file, because that is where their sections are saved. So a monitoring tab swaps
 * with the monitoring tab next to it and the pages of the Tools page stay where they are, and
 * the settings page shows the same order the bar will draw.
 */
export function withTabMoved<S extends Pick<Settings, "window">>(
  settings: S,
  id: string,
  delta: -1 | 1,
): S {
  const tabs = settings.window.tabs;
  const slots: number[] = [];
  for (const [index, tab] of tabs.entries()) if (isMonitor(tab.id)) slots.push(index);
  const group = slots.map((index) => tabs[index]);
  const moved = moveWithin(group, id, delta);
  if (moved.every((tab, index) => tab.id === group[index].id)) return settings;
  const next = [...tabs];
  slots.forEach((slot, index) => {
    next[slot] = moved[index];
  });
  return { ...settings, window: { ...settings.window, tabs: next } };
}

/**
 * The translation key naming a section, or null when this build has no name for it. The key is
 * `section.<tab>.<id>`, and the dictionary is the only place the words live: a key that is not
 * in it is null rather than a string the user would see.
 */
export function sectionLabelKey<T extends SectionTab, I extends SectionId<T>>(
  tab: T,
  id: I,
): SectionLabelKeyOf<T, I>;
export function sectionLabelKey(tab: string, id: string): Key | null;
export function sectionLabelKey(tab: string, id: string): Key | null {
  const key = `section.${tab}.${id}`;
  return isTranslationKey(key) ? key : null;
}

/** The label key of one section, or `never` when the dictionary has no name for it. */
export type SectionLabelKeyOf<T extends SectionTab, I extends SectionId<T>> = Extract<
  SectionLabelKey,
  `section.${T}.${I}`
>;

/** Whether the dictionary has this key: its own keys, not the ones every object has. */
function isTranslationKey(key: string): key is Key {
  return Object.hasOwn(dict, key);
}
