import { describe, expect, it } from "vitest";
import { busiestAdapter, gpuApps, isIntegrated, thermalAdapter, vramAdapter, vramRatio } from "./gpu";
import type { AppInfo, GpuAdapter } from "./types";

// The reference machine: an NVIDIA card with its sensors readable and a small Intel chip
// listed after it. The integrated one reserves 128 MB of system RAM and reports nothing else.
const nvidia = (over: Partial<GpuAdapter> = {}): GpuAdapter => ({
  index: 0,
  name: "NVIDIA GeForce RTX 5060 Ti",
  dedicatedTotalBytes: 16_829_644_800,
  dedicatedUsedBytes: 5_800_000_000,
  sharedUsedBytes: 0,
  temperatureC: 64,
  fanPercent: 42,
  powerWatts: 118.4,
  utilizationPercent: 62.4,
  ...over,
});

const intel = (over: Partial<GpuAdapter> = {}): GpuAdapter => ({
  index: 1,
  name: "Intel(R) Graphics",
  dedicatedTotalBytes: 134_217_728,
  dedicatedUsedBytes: 0,
  sharedUsedBytes: 0,
  temperatureC: null,
  fanPercent: null,
  powerWatts: null,
  utilizationPercent: 6.1,
  ...over,
});

const app = (key: string, pids: number[], over: Partial<AppInfo> = {}): AppInfo =>
  ({
    key,
    name: key.toUpperCase(),
    exePath: `c:\\apps\\${key}.exe`,
    kind: "app",
    pids,
    ...over,
  }) as AppInfo;

const pidLabel = (pid: number) => `pid ${pid}`;

describe("isIntegrated", () => {
  it("calls a reserved slice of system RAM integrated and a card's own pool discrete", () => {
    expect(isIntegrated(intel())).toBe(true);
    expect(isIntegrated(nvidia())).toBe(false);
    // An adapter whose memory DXGI could not measure is unknown, not an integrated chip.
    expect(isIntegrated(nvidia({ dedicatedTotalBytes: null }))).toBe(false);
    expect(isIntegrated(nvidia({ dedicatedTotalBytes: 2_147_483_648 }))).toBe(false);
  });
});

describe("busiestAdapter", () => {
  it("names the chip doing the work, not the first one listed", () => {
    // A hybrid laptop lists the integrated chip first and works on the discrete one.
    expect(busiestAdapter([intel(), nvidia()])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
    expect(busiestAdapter([nvidia({ utilizationPercent: 4 }), intel({ utilizationPercent: 88 })])?.name).toBe(
      "Intel(R) Graphics",
    );
  });

  it("has no opinion when nothing could be measured", () => {
    expect(busiestAdapter([])).toBeNull();
    expect(busiestAdapter([intel({ utilizationPercent: null }), nvidia({ utilizationPercent: null })])).toBeNull();
  });

  it("still finds the one chip that answered when the other did not", () => {
    expect(busiestAdapter([intel({ utilizationPercent: null }), nvidia()])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
  });
});

describe("vramAdapter", () => {
  it("shows the card's own memory, not the integrated chip's reserved slice", () => {
    expect(vramAdapter([intel(), nvidia()])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
    expect(vramAdapter([nvidia({ dedicatedTotalBytes: 8_000_000_000 }), intel({ dedicatedTotalBytes: 536_870_912 })]))
      .toMatchObject({ name: "NVIDIA GeForce RTX 5060 Ti" });
  });

  it("picks the biggest pool when a machine has two cards", () => {
    const small = nvidia({ name: "NVIDIA GeForce GTX 1050", dedicatedTotalBytes: 4_294_967_296 });
    expect(vramAdapter([small, nvidia()])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
  });

  it("has nothing to show on a machine that only has an integrated chip", () => {
    expect(vramAdapter([intel()])).toBeNull();
    expect(vramAdapter([])).toBeNull();
  });

  it("has nothing to show when the memory sizes are unknown", () => {
    expect(vramAdapter([nvidia({ dedicatedTotalBytes: null }), intel({ dedicatedTotalBytes: null })])).toBeNull();
  });
});

describe("thermalAdapter", () => {
  it("prefers the busiest chip's sensor", () => {
    const cool = nvidia({ temperatureC: 40 });
    expect(thermalAdapter([intel(), cool])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
  });

  it("falls back to whichever chip reports one", () => {
    // Encoding on the integrated chip: it is the busiest, but the sensor is on the card.
    const encoding = intel({ utilizationPercent: 70, temperatureC: null });
    expect(thermalAdapter([encoding, nvidia()])?.name).toBe("NVIDIA GeForce RTX 5060 Ti");
  });

  it("keeps a fan or power reading even when temperature is unavailable", () => {
    const card = nvidia({ temperatureC: null, fanPercent: 31, powerWatts: 44.2 });
    expect(thermalAdapter([intel(), card])).toBe(card);
  });

  it("is null when no vendor library answered", () => {
    expect(thermalAdapter([intel()])).toBeNull();
    expect(thermalAdapter([])).toBeNull();
    expect(thermalAdapter([nvidia({ temperatureC: null, fanPercent: null, powerWatts: null })])).toBeNull();
  });
});

describe("vramRatio", () => {
  it("is the share of the card's own memory in use", () => {
    expect(vramRatio(nvidia())).toBeCloseTo(0.3446, 3);
    expect(vramRatio(nvidia({ dedicatedUsedBytes: 0 }))).toBe(0);
  });

  it("is zero rather than a guess when the figure was not measured", () => {
    expect(vramRatio(nvidia({ dedicatedUsedBytes: null }))).toBe(0);
    expect(vramRatio(nvidia({ dedicatedTotalBytes: null }))).toBe(0);
    expect(vramRatio(null)).toBe(0);
  });

  it("never reports more than the card has", () => {
    expect(vramRatio(nvidia({ dedicatedUsedBytes: 30_000_000_000 }))).toBe(1);
  });
});

describe("gpuApps", () => {
  it("sums an app's processes into one row, busiest first", () => {
    const apps = [app("chrome", [10, 11, 12]), app("game", [20])];
    const rows = gpuApps(
      [
        { pid: 10, percent: 8.2 },
        { pid: 11, percent: 4.1 },
        { pid: 20, percent: 9.5 },
        { pid: 12, percent: 1.0 },
      ],
      apps,
      pidLabel,
    );
    expect(rows.map((row) => [row.key, Number(row.percent.toFixed(1)), row.processes])).toEqual([
      ["chrome", 13.3, 3],
      ["game", 9.5, 1],
    ]);
  });

  // Each process's figure is a share of one whole GPU, so a sum past 100 is a rounding
  // artefact of two counters sampled a moment apart, not a machine at 130%.
  it("caps an app at one whole GPU", () => {
    const rows = gpuApps(
      [
        { pid: 10, percent: 70 },
        { pid: 11, percent: 60 },
      ],
      [app("game", [10, 11])],
      pidLabel,
    );
    expect(rows[0].percent).toBe(100);
  });

  it("keeps a process no app claims, under its pid", () => {
    const rows = gpuApps([{ pid: 4242, percent: 3.0 }], [app("game", [20])], pidLabel);
    expect(rows).toEqual([
      { key: "pid:4242", name: "pid 4242", exePath: "", app: null, percent: 3.0, processes: 1 },
    ]);
  });

  it("gives the row the app itself, so the window can open its details", () => {
    const chrome = app("chrome", [10], { name: "Google Chrome" });
    expect(gpuApps([{ pid: 10, percent: 2 }], [chrome], pidLabel)[0].app).toBe(chrome);
  });

  it("breaks a tie by name, so two samples of an idle machine list the same apps", () => {
    const rows = gpuApps(
      [
        { pid: 2, percent: 1 },
        { pid: 1, percent: 1 },
      ],
      [app("beta", [1]), app("alpha", [2])],
      pidLabel,
    );
    expect(rows.map((row) => row.key)).toEqual(["alpha", "beta"]);
  });

  it("is empty when nothing is using the GPU", () => {
    expect(gpuApps([], [app("chrome", [10])], pidLabel)).toEqual([]);
  });
});
