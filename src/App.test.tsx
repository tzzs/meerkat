// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { ipc } from "./lib/ipc";
import { fallbackSettings, StoreProvider } from "./lib/store";
import { TooltipProvider } from "./components/ui/tooltip";
import { screenTime } from "./lib/screenTime";
import { Sidebar } from "./components/Sidebar";

vi.mock("./components/ScreenTime", () => ({ ScreenTime: () => <h1>Screen Time</h1> }));
vi.mock("./components/bluetooth", () => ({ BluetoothTab: () => <h1>Bluetooth</h1> }));

const find = (query: string) => document.querySelector<HTMLElement>(query)!;
const active = () => find(".nav-entry[aria-current=page]")?.dataset.section;
const selectedTab = () => find('[role="tab"][aria-selected="true"]')?.textContent;
const chord = (key: string, modifier = "altKey") => fireEvent.keyDown(window, { key, [modifier]: true });

async function open(openWindowOn: string, visible: string[]) {
  const tabs = visible.map(id => ({ id, visible: true, sections: [] }));
  const settings = vi.spyOn(ipc, "settingsGet").mockResolvedValue({
    ...fallbackSettings, language: "en", openWindowOn, window: { ...fallbackSettings.window, tabs },
  });
  render(<StoreProvider><TooltipProvider><App /></TooltipProvider></StoreProvider>);
  await waitFor(() => expect(settings).toHaveBeenCalled());
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("workspace", () => {
  it("honors startup targets with a hidden Overview, switches via keyboard and restores the last monitor", async () => {
    await open("screen", ["memory", "sound", "cpu", "tools"]);
    await waitFor(() => expect(active()).toBe("screen"));
    expect(document.querySelector("[role=tablist]")).toBeNull();
    chord("1");
    expect(document.querySelectorAll(".tabbar [role=tab]")).toHaveLength(2);
    expect(selectedTab()).toBe("Memory");
    chord("2", "ctrlKey");
    expect(selectedTab()).toBe("CPU");
    chord("2");
    expect(active()).toBe("screen");
    chord("3");
    expect(active()).toBe("tools");
    expect(document.querySelector(".tabbar")).toBeNull();
    fireEvent.click(find("[data-tool=bluetooth]"));
    expect(find("main h1").textContent).toBe("Bluetooth");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(find("[data-tool=bluetooth]")));
    chord("1");
    expect(selectedTab()).toBe("CPU");
    chord("4");
    expect(active()).toBe("settings");
    expect(document.querySelector(".tabbar")).toBeNull();
    const layout = find(".settings-nav button:nth-child(2)");
    layout.focus();
    fireEvent.click(layout);
    expect(document.activeElement).toBe(layout);
    expect(layout.getAttribute("aria-current")).toBe("page");
    chord("0", "ctrlKey");
    expect(active()).toBe("tools");
  });

  it("opens hidden memory for search without changing shortcut order or saved visibility", async () => {
    await open("history", ["history", "tools"]);
    await waitFor(() => expect(document.querySelectorAll(".tabbar [role=tab]")).toHaveLength(1));
    chord("f", "ctrlKey");
    await waitFor(() => expect(document.activeElement).toBe(find(".titlebar .find")));
    expect(selectedTab()).toBe("Memory");
    expect(find('[role="tab"][aria-selected="true"]').hasAttribute("aria-keyshortcuts")).toBe(false);
    chord("1", "ctrlKey");
    expect(document.querySelectorAll(".tabbar [role=tab]")).toHaveLength(1);
    expect(selectedTab()).toBe("History");
  });

  it("discards stale sidebar totals after privacy changes and never requests the ranking", async () => {
    const prefs = { enabled: true, paused: false, sites: false, retentionDays: 30 };
    const status = vi.spyOn(screenTime, "status").mockResolvedValue(prefs);
    const report = vi.spyOn(screenTime, "report");
    let resolve!: (value: number) => void;
    const today = vi.spyOn(screenTime, "today").mockReturnValue(new Promise(done => { resolve = done; }));
    const enabled = ipc.enabled;
    ipc.enabled = true;
    try {
      render(<StoreProvider><TooltipProvider><Sidebar active="tools" onSelect={() => {}} /></TooltipProvider></StoreProvider>);
      await waitFor(() => expect(today).toHaveBeenCalledOnce());
      status.mockResolvedValue({ ...prefs, enabled: false });
      fireEvent(window, new Event("screen-prefs-changed"));
      await waitFor(() => expect(find(".nav-today")).toBeNull());
      resolve(3_600_000);
      await new Promise(done => setTimeout(done, 1));
      expect(today).toHaveBeenCalledOnce();
      expect(report).not.toHaveBeenCalled();
      expect(find(".nav-today")).toBeNull();
    } finally {
      ipc.enabled = enabled;
    }
  });
});
