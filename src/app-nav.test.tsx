// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { fromUrl } from "./App";
import { openingTab } from "./lib/navigation";
import type { TabConfig } from "./lib/types";

/**
 * The Tools section took Sound, Bluetooth and Performance in, so a link to one of them names
 * a page of the Tools section now — and a link that was written before the section existed
 * still opens the page it names.
 */
describe("where the window opens", () => {
  it("opens an old link to a page of the Tools section", () => {
    expect(fromUrl("?tab=sound")).toBe("sound");
    expect(fromUrl("?tab=bluetooth")).toBe("bluetooth");
    expect(fromUrl("?tab=perf")).toBe("perf");
  });

  it("opens the Tools section itself", () => {
    expect(fromUrl("?tab=tools")).toBe("tools");
  });

  it("opens a monitoring tab", () => {
    expect(fromUrl("?tab=cpu")).toBe("cpu");
  });

  it("opens Screen Time, which is a section of its own", () => {
    expect(fromUrl("?tab=screen")).toBe("screen");
  });

  it("opens nothing for a page that is not there", () => {
    expect(fromUrl("?tab=nonsense")).toBeNull();
  });

  it("opens nothing when the link says nothing", () => {
    expect(fromUrl("")).toBeNull();
  });
});

/**
 * What the window remembers: the page it was left on. The plain name of a tool is what an
 * older version wrote, and it still has to open.
 */
describe("what the window remembers", () => {
  const tabs: TabConfig[] = [
    "overview", "history", "cpu", "memory", "disk", "network", "gpu", "battery",
  ].map((id) => ({ id, visible: true, sections: [] }));

  it("remembers the page of the Tools section it was left on", () => {
    expect(openingTab("last", "sound", tabs)).toBe("sound");
    expect(openingTab("last", "bluetooth", tabs)).toBe("bluetooth");
    expect(openingTab("last", "perf", tabs)).toBe("perf");
  });

  it("remembers a monitoring tab as it is", () => {
    expect(openingTab("last", "cpu", tabs)).toBe("cpu");
  });

  it("opens the overview when nothing was remembered", () => {
    expect(openingTab("last", null, tabs)).toBe("overview");
  });
});
