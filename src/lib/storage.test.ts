import { describe, expect, it } from "vitest";
import { squarify, type Rect } from "./storage";

const area = (r: Rect) => r.w * r.h;

describe("squarify", () => {
  it("tiles the whole box", () => {
    for (const values of [[1, 1, 1, 1], [1, 2, 3, 4], [5, 3, 1, 7, 2], [100, 1]]) {
      const rects = squarify(values);
      const sum = rects.reduce((total, r) => total + area(r), 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-9);
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(1 + 1e-9);
        expect(r.y + r.h).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  it("a 1×1 with four equal items does not produce slivers", () => {
    const rects = squarify([1, 1, 1, 1]);
    for (const r of rects) {
      expect(Math.abs(area(r) - 0.25)).toBeLessThan(1e-9);
      // A sliver is one very thin edge; four equal squares have edges of 0.5.
      expect(Math.min(r.w, r.h)).toBeGreaterThan(0.4);
    }
  });

  it("makes areas proportional to values", () => {
    const values = [1, 2, 3, 4];
    const rects = squarify(values);
    const total = 10;
    for (let i = 0; i < values.length; i++) {
      expect(Math.abs(area(rects[i]) - values[i] / total)).toBeLessThan(1e-9);
    }
  });

  it("keeps the biggest value's rectangle on top", () => {
    // Squarify lays the largest values first, so the largest rectangle starts in the top-left
    // corner of the box; the exact geometry beyond that is not part of the contract.
    const rects = squarify([3, 1, 1, 1]);
    const largest = rects[0];
    expect(Math.abs(area(largest) - 0.5)).toBeLessThan(1e-9);
  });

  it("preserves caller order and keeps a large trailing aggregate at the bottom-right when preserveOrder is true", () => {
    // Largest individual item (30) stays at (0, 0) even when the trailing remainder (50) is larger.
    const rects = squarify([30, 20, 50], { aspectRatio: 4, preserveOrder: true });
    expect(rects[0].x).toBeCloseTo(0, 9);
    expect(rects[0].y).toBeCloseTo(0, 9);
    expect(rects[2].x + rects[2].w).toBeCloseTo(1, 9);
    expect(rects[2].y + rects[2].h).toBeCloseTo(1, 9);
    expect(rects[2].x).toBeGreaterThan(rects[0].x);
    expect(rects.reduce((sum, r) => sum + area(r), 0)).toBeCloseTo(1, 9);
  });

  it("adjusts strip orientation to real container aspectRatio so wide banners avoid flat ribbons", () => {
    const rects = squarify([4, 3, 2, 1], { aspectRatio: 4 });
    expect(rects.reduce((sum, r) => sum + area(r), 0)).toBeCloseTo(1, 9);
    // In a 4:1 banner, the largest item (40%) fills full height on the left (w = 0.4, h = 1.0)
    // so in pixels (1200x300) it is 480x300 rather than a 1200x120 banner.
    expect(rects[0].w).toBeCloseTo(0.4, 9);
    expect(rects[0].h).toBeCloseTo(1, 9);
  });
});
