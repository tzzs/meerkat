import { describe, expect, it } from "vitest";
import { MAX_BOXES, treemap, MIN_SHARE, type TreemapBox } from "./treemap";
import type { AppInfo } from "./types";

const app = (key: string, memoryBytes: number): AppInfo => ({ key, memoryBytes }) as AppInfo;
const cpuApp = (key: string, cpuPercent: number): AppInfo => ({ key, cpuPercent }) as AppInfo;

const area = (rect: { w: number; h: number }) => rect.w * rect.h;
const appBoxes = (boxes: readonly TreemapBox[]) => boxes.filter((box) => box.kind === "app");
const memory = (apps: readonly AppInfo[]) => treemap(apps, (entry) => entry.memoryBytes);

describe("treemap", () => {
  it("draws one box per app, proportional to its share", () => {
    const map = memory([app("a", 40), app("b", 30), app("c", 20), app("d", 10)]);
    expect(map.boxes).toHaveLength(4);
    expect(map.boxes.every((box) => box.kind === "app")).toBe(true);
    expect(map.boxes.reduce((sum, box) => sum + area(box.rect), 0)).toBeCloseTo(1, 12);
    for (const box of map.boxes) {
      expect(area(box.rect)).toBeCloseTo(box.share, 12);
      expect(box.rect.x).toBeGreaterThanOrEqual(0);
      expect(box.rect.y).toBeGreaterThanOrEqual(0);
      expect(box.rect.x + box.rect.w).toBeLessThanOrEqual(1 + 1e-9);
      expect(box.rect.y + box.rect.h).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(map.mappedValue).toBe(100);
  });

  it("names MAX_BOXES apps and folds the rest into one box pinned at the bottom-right", () => {
    const totalApps = MAX_BOXES + 10;
    const map = memory(Array.from({ length: totalApps }, (_, i) => app(`app${i}`, 1000)));
    expect(appBoxes(map.boxes)).toHaveLength(MAX_BOXES);
    const other = map.boxes.find((box) => box.kind === "other");
    expect(other?.kind).toBe("other");
    if (other?.kind !== "other") throw new Error("no other box");
    expect(other.apps).toHaveLength(10);
    expect(other.value).toBe(10 * 1000);
    expect(map.boxes.reduce((sum, box) => sum + box.value, 0)).toBe(map.mappedValue);
    // Largest app starts at top-left; "other" stays at the bottom-right tail.
    expect(map.boxes[0].rect.x).toBeCloseTo(0, 9);
    expect(map.boxes[0].rect.y).toBeCloseTo(0, 9);
    expect(other.rect.x + other.rect.w).toBeCloseTo(1, 9);
    expect(other.rect.y + other.rect.h).toBeCloseTo(1, 9);
  });

  it("folds an app below MIN_SHARE instead of drawing a sliver", () => {
    const small = Math.floor(200_000 * MIN_SHARE) - 1;
    const map = memory([app("big", 200_000), app("small", small)]);
    expect(appBoxes(map.boxes).map((box) => box.app.key)).toEqual(["big"]);
    const other = map.boxes.find((box) => box.kind === "other");
    expect(other?.kind).toBe("other");
    if (other?.kind !== "other") throw new Error("no other box");
    expect(other.apps.map((entry) => entry.key)).toEqual(["small"]);
    expect(other.value).toBe(small);
  });

  it("keeps the folded apps on the other box, so the next level is the same apps", () => {
    const totalApps = MAX_BOXES + 10;
    const apps = Array.from({ length: totalApps }, (_, i) => app(`app${i}`, 1000));
    const map = memory(apps);
    const other = map.boxes.find((box) => box.kind === "other");
    if (other?.kind !== "other") throw new Error("no other box");
    expect(other.apps).toHaveLength(10);
    expect(other.apps.reduce((sum, entry) => sum + entry.memoryBytes, 0)).toBe(other.value);
    const next = memory(other.apps);
    expect(next.mappedValue).toBe(other.value);
    expect(next.boxes.every((box) => box.kind === "app")).toBe(true);
  });

  it("keeps the layout when every reading scales by the same factor", () => {
    const apps = [app("a", 500), app("b", 300), app("c", 150), app("d", 50)];
    const once = memory(apps);
    const ten = memory(apps.map((entry) => ({ ...entry, memoryBytes: entry.memoryBytes * 10 })));
    expect(ten.boxes.map((box) => box.rect)).toEqual(once.boxes.map((box) => box.rect));
  });

  it("returns an empty map when nothing was measured", () => {
    const empty = { boxes: [], mappedValue: 0 };
    expect(memory([])).toEqual(empty);
    expect(memory([app("a", 0), app("b", 0)])).toEqual(empty);
    expect(memory([app("nan", Number.NaN), app("inf", Number.POSITIVE_INFINITY)])).toEqual(empty);
  });

  it("keeps input order for equal apps", () => {
    expect(appBoxes(memory([app("first", 100), app("second", 100)]).boxes).map((box) => box.app.key)).toEqual([
      "first",
      "second",
    ]);
    expect(appBoxes(memory([app("second", 100), app("first", 100)]).boxes).map((box) => box.app.key)).toEqual([
      "second",
      "first",
    ]);
  });

  it("keeps the largest app when every app is below MIN_SHARE", () => {
    const map = memory(Array.from({ length: 1000 }, (_, i) => app(`app${i}`, 1000)));
    expect(appBoxes(map.boxes)).toHaveLength(1);
    expect(appBoxes(map.boxes)[0].app.key).toBe("app0");
    // Even when "other" is 999x larger than app0, app0 still starts at top-left (0, 0).
    expect(appBoxes(map.boxes)[0].rect.x).toBeCloseTo(0, 9);
    expect(appBoxes(map.boxes)[0].rect.y).toBeCloseTo(0, 9);
    const other = map.boxes.find((box) => box.kind === "other");
    expect(other?.kind).toBe("other");
    if (other?.kind !== "other") throw new Error("no other box");
    expect(other.apps).toHaveLength(999);
    expect(other.value).toBe(999_000);
    expect(other.rect.x + other.rect.w).toBeCloseTo(1, 9);
    expect(other.rect.y + other.rect.h).toBeCloseTo(1, 9);
  });

  it("places the single largest app at top-left even when the folded tail exceeds it, and tiles WizTree-style at wide aspect ratios", () => {
    const apps = [
      app("powershell", 3_820_000_000),
      app("webview2", 2_550_000_000),
      app("chrome", 2_170_000_000),
      ...Array.from({ length: 220 }, (_, i) => app(`bg${i}`, 20_000_000)),
    ];
    const map = treemap(apps, (entry) => entry.memoryBytes, 4);
    expect(map.boxes[0].kind).toBe("app");
    if (map.boxes[0].kind === "app") {
      expect(map.boxes[0].app.key).toBe("powershell");
    }
    expect(map.boxes[0].rect.x).toBeCloseTo(0, 9);
    expect(map.boxes[0].rect.y).toBeCloseTo(0, 9);
    const other = map.boxes.find((box) => box.kind === "other");
    expect(other).toBeTruthy();
    if (other) {
      expect(other.rect.x).toBeGreaterThan(0.5);
      expect(other.rect.x + other.rect.w).toBeCloseTo(1, 9);
      expect(other.rect.y + other.rect.h).toBeCloseTo(1, 9);
    }
  });

  it("sizes the same boxes by another metric", () => {
    const apps = [cpuApp("a", 50), cpuApp("b", 30), cpuApp("c", 20), cpuApp("d", 0.1)];
    const map = treemap(apps, (entry) => entry.cpuPercent);
    expect(map.mappedValue).toBeCloseTo(100.1, 12);
    const named = appBoxes(map.boxes);
    expect(named.map((box) => box.app.key)).toEqual(["a", "b", "c"]);
    expect(named.map((box) => box.value)).toEqual([50, 30, 20]);
    for (const box of named) {
      expect(area(box.rect)).toBeCloseTo(box.value / map.mappedValue, 12);
    }
    const other = map.boxes.find((box) => box.kind === "other");
    if (other?.kind !== "other") throw new Error("no other box");
    expect(other.value).toBeCloseTo(0.1, 12);
    expect(other.apps.map((entry) => entry.key)).toEqual(["d"]);
  });
});
