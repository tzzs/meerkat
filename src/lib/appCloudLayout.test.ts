import { describe, expect, it } from "vitest";
import { layoutCloud } from "./appCloudLayout";

describe("app cloud geometry", () => {
  it("scales area above the touch floor linearly and gives equal times equal icons", () => {
    const { circles } = layoutCloud([100, 50, 50, 10], 480);
    const area = circles.map(c => c.size ** 2 - 44 ** 2);
    expect(area[0]).toBeCloseTo(2 * area[1]);
    expect(area[1]).toBe(area[2]);
    expect(area[2]).toBeCloseTo(5 * area[3]);
    expect(layoutCloud([], 480).circles).toHaveLength(0);
    expect(layoutCloud([0, 0], 480).circles).toHaveLength(0);
  });

  it("bounds dense, skewed, single and long-tail sets at narrow and wide widths", () => {
    const inputs = [[42], [1e12, 1], Array(8).fill(60), Array.from({ length: 1000 }, (_, i) => 1e9 / (1 + i) ** 3)];
    for (const width of [140, 188, 224, 315, 369, 370, 450, 560, 760]) {
      for (const times of inputs) {
        const { circles, height } = layoutCloud(times, width);
        expect(circles).toHaveLength(Math.min(8, times.length));
        for (const [i, a] of circles.entries()) {
          expect(a.size).toBeGreaterThanOrEqual(44);
          expect(a.size).toBeLessThanOrEqual(i ? circles[i - 1].size : 112);
          expect(a.top).toBeGreaterThanOrEqual(-0.001);
          expect(a.left).toBeGreaterThanOrEqual(-0.001);
          expect(a.left + a.size).toBeLessThanOrEqual(width + 0.001);
          expect(a.top + a.size).toBeLessThanOrEqual(height + 0.001);
          for (const b of circles.slice(0, i)) {
            const dx = a.left + a.size / 2 - b.left - b.size / 2;
            const dy = a.top + a.size / 2 - b.top - b.size / 2;
            expect(Math.hypot(dx, dy)).toBeGreaterThan((a.size + b.size) / 2 + 9.9);
          }
        }
      }
    }
  });
});
