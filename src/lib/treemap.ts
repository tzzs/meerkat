import { squarify, type Rect } from "./storage";
import type { AppInfo } from "./types";

/** WizTree-style high-density tiling: show up to 80 individual apps directly before folding tiny remainders. */
export const MAX_BOXES = 80;
/** Below this share of the measured total (~0.12%) an app is folded into the bottom-right "other" tail. */
export const MIN_SHARE = 0.0012;

export type TreemapBox =
  | { kind: "app"; value: number; share: number; rect: Rect; app: AppInfo }
  | { kind: "other"; value: number; share: number; rect: Rect; apps: AppInfo[] };

export interface TreemapData {
  boxes: TreemapBox[];
  mappedValue: number;
}

/**
 * WizTree-style treemap of apps sized by whatever `valueOf` measures:
 * - The single largest app always starts at the top-left corner, flowing strictly descending toward
 *   the bottom-right.
 * - Up to `MAX_BOXES` apps clearing `MIN_SHARE` are drawn directly as individual tiles so the map
 *   exposes what is actually using memory/CPU rather than hiding hundreds of apps in one slab.
 * - Any remaining tiny tail is folded into one "other" tile pinned at the bottom-right corner
 *   (`preserveOrder: true`), never hijacking the top-left even when the tail's sum exceeds the
 *   largest single app.
 */
export function treemap(
  apps: readonly AppInfo[],
  valueOf: (app: AppInfo) => number,
  aspectRatio = 1,
): TreemapData {
  // Read through `valueOf` once per app: a comparator would call it O(n log n) times.
  const measured = apps
    .map((app) => ({ app, value: valueOf(app) }))
    .filter((entry) => Number.isFinite(entry.value) && entry.value > 0);
  const mappedValue = measured.reduce((sum, entry) => sum + entry.value, 0);
  if (!(mappedValue > 0)) return { boxes: [], mappedValue: 0 };

  // `sort` is stable, so equal readings keep the order the sampler sent them in.
  const sorted = [...measured].sort((a, b) => b.value - a.value);
  // The list is sorted, so the apps that clear the floor are a prefix: the fold can start
  // where the named ones end.
  const clearing = sorted.filter((entry) => entry.value / mappedValue >= MIN_SHARE).slice(0, MAX_BOXES);
  // A machine where every app is tiny would otherwise draw one anonymous box.
  const named = clearing.length > 0 ? clearing : sorted.slice(0, 1);
  const folded = sorted.slice(named.length);

  const namedValues = named.map((entry) => entry.value);
  const otherValue = folded.reduce((sum, entry) => sum + entry.value, 0);
  const rects = squarify(folded.length > 0 ? [...namedValues, otherValue] : namedValues, {
    aspectRatio,
    preserveOrder: true,
  });

  const boxes: TreemapBox[] = named.map((entry, i) => ({
    kind: "app",
    value: entry.value,
    share: entry.value / mappedValue,
    rect: rects[i],
    app: entry.app,
  }));
  if (folded.length > 0) {
    boxes.push({
      kind: "other",
      value: otherValue,
      share: otherValue / mappedValue,
      rect: rects[named.length],
      apps: folded.map((entry) => entry.app),
    });
  }

  return { boxes, mappedValue };
}
