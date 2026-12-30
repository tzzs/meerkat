// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { fromUrl } from "./App";
import * as ipcModule from "./lib/ipc";
import { ipc } from "./lib/ipc";
import { fallbackSettings, StoreProvider } from "./lib/store";
import { TooltipProvider } from "./components/ui/tooltip";
import { screenTime } from "./lib/screenTime";
import { Sidebar } from "./components/Sidebar";
import type { Snapshot } from "./lib/types";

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

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    takenAtMs: Date.now(),
    machine: {
      hostname: "TEST-PC",
      osVersion: "Windows 11",
      chipName: "Ryzen 9 7950X",
      physicalCores: 16,
      logicalCores: 32,
      totalMemoryBytes: 32 * 1000 * 1000 * 1000,
      uptimeSeconds: 7200,
    },
    cpu: {
      totalPercent: 34,
      userPercent: 25,
      privilegedPercent: 9,
      corePercents: [30, 38],
      processorQueueLength: 1,
      history: [22, 28, 34],
    },
    memory: {
      totalBytes: 32 * 1000 * 1000 * 1000,
      inUseBytes: 16 * 1000 * 1000 * 1000,
      availableBytes: 16 * 1000 * 1000 * 1000,
      cachedBytes: 4 * 1000 * 1000 * 1000,
      committedBytes: 18 * 1000 * 1000 * 1000,
      commitLimitBytes: 36 * 1000 * 1000 * 1000,
      pagefileTotalBytes: 4 * 1000 * 1000 * 1000,
      pagefileUsedBytes: 512 * 1000 * 1000,
      pagedPoolBytes: 400 * 1000 * 1000,
      nonpagedPoolBytes: 200 * 1000 * 1000,
      pressurePercent: 50,
      history: [45, 48, 50],
    },
    disk: {
      readBytesPerSecond: 0,
      writeBytesPerSecond: 0,
      readBytesToday: 0,
      writeBytesToday: 0,
      volumes: [],
      historyRead: [0],
      historyWrite: [0],
      availability: "ok",
    },
    network: {
      downloadBytesPerSecond: 0,
      uploadBytesPerSecond: 0,
      downloadBytesToday: 0,
      uploadBytesToday: 0,
      adapters: [],
      connections: 0,
      historyDownload: [0],
      historyUpload: [0],
      listening: [],
    },
    gpu: {
      totalPercent: 0,
      adapters: [],
      perProcess: [],
      availability: "ok",
      history: [0],
    },
    battery: {
      hasBattery: false,
      onAcPower: true,
      chargePercent: null,
      isCharging: false,
      isCritical: false,
      remainingSeconds: null,
      powerWatts: null,
      designCapacityWh: null,
      fullChargeCapacityWh: null,
      healthPercent: null,
      cycleCount: null,
      source: "unavailable",
      history: [],
      capacityHistory: [],
    },
    temperature: {
      cpuCelsius: null,
      gpuCelsius: null,
      hottest: null,
      sensors: [],
      availability: "unavailable",
      history: [],
    },
    apps: [
      {
        key: "c:\\dev\\node.exe",
        name: "Node Dev Server",
        exePath: "C:\\dev\\node.exe",
        kind: "app",
        mainPid: 4242,
        processCount: 1,
        cpuPercent: 12,
        memoryBytes: 256 * 1000 * 1000,
        readBytesPerSecond: 0,
        writeBytesPerSecond: 0,
        readBytesTotal: 0,
        writeBytesTotal: 0,
        connections: 0,
        listeningPorts: [],
        oldestStartedAtMs: Date.now() - 60_000,
        windows: [],
        pids: [4242],
        unmeasuredProcesses: 0,
        services: [],
        canQuit: true,
        control: { efficiency: false, priority: null, muteAlerts: false, paused: false },
        project: null,
      },
    ],
    processCount: 1,
    samplerCostMicroseconds: 900,
    ...overrides,
  };
}

function mockMatchMedia(narrow: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: query === "(max-width: 940px)" ? narrow : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
});

afterEach(() => {
  delete window.__MEERKAT_DEST__;
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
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

  it("cycles sidebar modes expanded -> compact -> hidden -> expanded, persists in localStorage, and sets aria-hidden", async () => {
    mockMatchMedia(false);
    await open("overview", ["overview", "cpu"]);

    const workspace = find(".workspace");
    const nav = find("nav.workspace-nav");
    const toggle = find(".titlebar-nav-toggle");

    expect(workspace.dataset.sidebar).toBe("expanded");
    expect(nav.hasAttribute("aria-hidden")).toBe(false);
    expect(toggle.getAttribute("aria-label")).toBe("Narrow sidebar");

    fireEvent.click(toggle);
    expect(workspace.dataset.sidebar).toBe("compact");
    expect(localStorage.getItem("meerkat.sidebarMode")).toBe("compact");
    expect(toggle.getAttribute("aria-label")).toBe("Hide sidebar");

    fireEvent.click(toggle);
    expect(workspace.dataset.sidebar).toBe("hidden");
    expect(localStorage.getItem("meerkat.sidebarMode")).toBe("hidden");
    expect(nav.getAttribute("aria-hidden")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Expand sidebar");

    chord("b", "ctrlKey");
    expect(workspace.dataset.sidebar).toBe("expanded");
    expect(localStorage.getItem("meerkat.sidebarMode")).toBe("expanded");
    expect(nav.hasAttribute("aria-hidden")).toBe(false);
  });

  it("restores persisted sidebar mode from localStorage on mount", async () => {
    mockMatchMedia(false);
    localStorage.setItem("meerkat.sidebarMode", "compact");
    await open("overview", ["overview"]);
    expect(find(".workspace").dataset.sidebar).toBe("compact");
  });

  it("skips redundant compact step when toggling sidebar at <= 940px narrow viewports", async () => {
    mockMatchMedia(true);
    await open("overview", ["overview"]);

    const workspace = find(".workspace");
    const toggle = find(".titlebar-nav-toggle");
    expect(workspace.dataset.sidebar).toBe("expanded");
    expect(toggle.getAttribute("aria-label")).toBe("Hide sidebar");

    fireEvent.click(toggle);
    expect(workspace.dataset.sidebar).toBe("hidden");
    expect(toggle.getAttribute("aria-label")).toBe("Expand sidebar");

    chord("b", "ctrlKey");
    expect(workspace.dataset.sidebar).toBe("expanded");
    expect(toggle.getAttribute("aria-label")).toBe("Hide sidebar");
  });

  it("accepts startup in fromUrl, ?dest=startup, and listenNavigate", async () => {
    expect(fromUrl("?tab=startup")).toBe("startup");

    window.history.replaceState(null, "", "/?dest=startup");
    await open("overview", ["overview", "cpu"]);
    await waitFor(() => expect(find("main h1").textContent).toBe("Startup items"));
    expect(find('[data-nav-tool="startup"]').getAttribute("aria-current")).toBe("page");
    expect(window.location.search).toBe("");

    cleanup();
    sessionStorage.clear();

    let emitNavigate!: (destination: string) => void;
    vi.spyOn(ipcModule, "listenNavigate").mockImplementation(async (handler) => {
      emitNavigate = handler;
      return () => {};
    });

    window.history.replaceState(null, "", "/?tab=cpu&dest=startup");
    await open("overview", ["overview", "cpu"]);

    // ?tab=cpu takes precedence for tab, while ?dest=startup is stripped and ?tab=cpu preserved.
    await waitFor(() => expect(window.location.search).toBe("?tab=cpu"));
    expect(selectedTab()).toBe("CPU");

    emitNavigate("startup");
    await waitFor(() => expect(find("main h1").textContent).toBe("Startup items"));
    expect(find('[data-nav-tool="startup"]').getAttribute("aria-current")).toBe("page");
  });

  it("consumes cold-launch window.__MEERKAT_DEST__ once and does not replay on reload", async () => {
    window.history.replaceState(null, "", "/?dest=settings");
    window.__MEERKAT_DEST__ = "settings";

    await open("overview", ["overview"]);
    await waitFor(() => expect(active()).toBe("settings"));
    expect(window.__MEERKAT_DEST__).toBeUndefined();
    expect(window.location.search).toBe("");

    // Simulate ErrorBoundary reload where Tauri initialization_script re-injects window.__MEERKAT_DEST__.
    cleanup();
    window.__MEERKAT_DEST__ = "settings";
    await open("overview", ["overview"]);
    await waitFor(() => expect(active()).toBe("monitor"));
    expect(window.__MEERKAT_DEST__).toBeUndefined();
  });

  it("waits for a non-null snapshot before resolving cold-launch quit:<key> and opens AppDetailSheet for app:<key>", async () => {
    vi.spyOn(ipc, "snapshot").mockResolvedValue(null);
    let pushMetrics!: (snapshot: Snapshot) => void;
    vi.spyOn(ipcModule, "listenMetrics").mockImplementation(async (handler) => {
      pushMetrics = handler;
      return () => {};
    });

    window.history.replaceState(null, "", "/?dest=" + encodeURIComponent("quit:c:\\dev\\node.exe"));
    window.__MEERKAT_DEST__ = "quit:c:\\dev\\node.exe";

    await open("overview", ["overview"]);
    await waitFor(() => expect(pushMetrics).toBeTypeOf("function"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // First sampler tick arrives after window creation -> QuitDialog should now appear.
    pushMetrics(makeSnapshot());
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Node Dev Server"));

    // Subsequent reload must not replay quit:<key>.
    cleanup();
    sessionStorage.setItem("meerkat.coldDestConsumed", "1");
    window.__MEERKAT_DEST__ = "quit:c:\\dev\\node.exe";
    await open("overview", ["overview"]);
    await waitFor(() => expect(pushMetrics).toBeTypeOf("function"));
    pushMetrics(makeSnapshot());
    await new Promise((done) => setTimeout(done, 20));
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Fresh cold-launch with app:<key>.
    cleanup();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/?dest=" + encodeURIComponent("app:c:\\dev\\node.exe"));
    window.__MEERKAT_DEST__ = "app:c:\\dev\\node.exe";
    await open("overview", ["overview"]);
    pushMetrics(makeSnapshot());
    await waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Node Dev Server"));
  });
});
