// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { BatteryTab, MemoryTab, OverviewTab } from "./tabs";
import { BluetoothTab } from "./bluetooth";
import { SettingsPages } from "./settings";
import { ScreenTime } from "./ScreenTime";
import { ToolsTab } from "./tools";
import { PanelApp } from "../panel/PanelApp";
import { TooltipProvider } from "./ui/tooltip";
import { fallbackSettings, StoreProvider } from "../lib/store";
import { ipc } from "../lib/ipc";
import { screenTime, type ScreenPrefs, type ScreenReport } from "../lib/screenTime";
import en from "../i18n/en";
import zh from "../i18n/zh-Hans";
import type { HistorySeries, Settings, Snapshot } from "../lib/types";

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
      readBytesPerSecond: 500_000,
      writeBytesPerSecond: 1_200_000,
      readBytesToday: 2_500_000_000,
      writeBytesToday: 4_800_000_000,
      volumes: [
        {
          id: "C:",
          name: "System",
          mountPoint: "C:\\",
          fileSystem: "NTFS",
          totalBytes: 1_000_000_000_000,
          usedBytes: 400_000_000_000,
          freeBytes: 600_000_000_000,
          readBytesPerSecond: 500_000,
          writeBytesPerSecond: 1_200_000,
          isRemovable: false,
          isNetwork: false,
          isSolidState: true,
        },
      ],
      historyRead: [100_000, 500_000],
      historyWrite: [200_000, 1_200_000],
      availability: "ok",
    },
    network: {
      downloadBytesPerSecond: 2_000_000,
      uploadBytesPerSecond: 400_000,
      downloadBytesToday: 8_000_000_000,
      uploadBytesToday: 1_500_000_000,
      adapters: [
        {
          name: "Ethernet",
          isUp: true,
          linkSpeedBitsPerSecond: 1_000_000_000,
          downloadBytesPerSecond: 2_000_000,
          uploadBytesPerSecond: 400_000,
          isLoopback: false,
        },
      ],
      connections: 12,
      historyDownload: [1_000_000, 2_000_000],
      historyUpload: [200_000, 400_000],
      listening: [],
    },
    gpu: {
      totalPercent: 18,
      adapters: [
        {
          index: 0,
          name: "RTX 4070",
          utilizationPercent: 18,
          dedicatedUsedBytes: 2_000_000_000,
          dedicatedTotalBytes: 12_000_000_000,
          sharedUsedBytes: 0,
          temperatureC: 49,
          fanPercent: 30,
          powerWatts: 42,
        },
      ],
      perProcess: [],
      availability: "ok",
      history: [12, 18],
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
      cpuCelsius: 52,
      gpuCelsius: 49,
      hottest: 52,
      sensors: [],
      availability: "ok",
      history: [50, 52],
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
        readBytesPerSecond: 1024,
        writeBytesPerSecond: 2048,
        readBytesTotal: 10_000_000,
        writeBytesTotal: 20_000_000,
        connections: 3,
        listeningPorts: [3000],
        oldestStartedAtMs: Date.now() - 3_600_000,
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
    samplerCostMicroseconds: 1200,
    ...overrides,
  };
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...fallbackSettings,
    language: "en",
    theme: "dark",
    ...overrides,
  };
}

function renderWithStore(ui: ReactNode) {
  return render(
    <StoreProvider>
      <TooltipProvider>{ui}</TooltipProvider>
    </StoreProvider>,
  );
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  }
});

let originalIpcEnabled = false;

beforeEach(() => {
  originalIpcEnabled = ipc.enabled;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  vi.spyOn(ipc, "snapshot").mockResolvedValue(makeSnapshot());
  vi.spyOn(ipc, "settingsGet").mockResolvedValue(makeSettings());
  vi.spyOn(ipc, "settingsSave").mockResolvedValue({ ok: true, value: makeSettings() });
  vi.spyOn(ipc, "dailyTotals").mockResolvedValue([]);
  vi.spyOn(ipc, "insights").mockResolvedValue([]);
  vi.spyOn(ipc, "runaway").mockResolvedValue([]);
  vi.spyOn(ipc, "historyRanking").mockResolvedValue([]);
  vi.spyOn(ipc, "appIcon").mockResolvedValue({ status: "unsupported" });
  vi.spyOn(ipc, "rules").mockResolvedValue([]);
  vi.spyOn(ipc, "mcpCommand").mockResolvedValue("meerkat mcp");
  vi.spyOn(ipc, "version").mockResolvedValue("0.4.1");
  vi.spyOn(ipc, "setPanelSize").mockImplementation(() => {});
  vi.spyOn(ipc, "setPanelPinned").mockImplementation(() => {});
  vi.spyOn(ipc, "showWindow").mockResolvedValue(undefined);

  const nowMs = Date.now();
  vi.spyOn(ipc, "historySeries").mockImplementation(async (metric, rangeSeconds): Promise<HistorySeries> => ({
    metric,
    bucketSeconds: 60,
    rangeSeconds,
    points: [
      { atMs: nowMs - 120_000, value: 22, secondary: 28 },
      { atMs: nowMs - 60_000, value: 30, secondary: 38 },
    ],
  }));
});

afterEach(() => {
  ipc.enabled = originalIpcEnabled;
  vi.unstubAllGlobals();
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("R2 Sidebar redesign", () => {
  it("groups navigation into Workspace and System, shows live pulse and today cards in footer, and reserves data-section/aria-current for nav entries", async () => {
    ipc.enabled = true;
    const prefs: ScreenPrefs = { enabled: true, paused: false, sites: false, retentionDays: 30 };
    vi.spyOn(screenTime, "status").mockResolvedValue(prefs);
    vi.spyOn(screenTime, "today").mockResolvedValue(5_400_000);
    const onSelect = vi.fn();

    renderWithStore(<Sidebar active="tools" onSelect={onSelect} />);

    // Wait for both live snapshot (.nav-pulse) and screen time status (.nav-today) to settle.
    const pulse = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>(".nav-pulse");
      expect(el).not.toBeNull();
      return el!;
    });
    const today = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>(".nav-today");
      expect(el).not.toBeNull();
      return el!;
    });

    const nav = screen.getByRole("navigation", { name: "Workspace" });
    const captions = Array.from(nav.querySelectorAll(".nav-caption")).map((el) => el.textContent);
    expect(captions).toEqual(["Workspace", "System"]);

    const groups = Array.from(nav.querySelectorAll(".nav-group"));
    expect(groups).toHaveLength(2);
    const workspaceSections = Array.from(groups[0].querySelectorAll<HTMLElement>(".nav-entry")).map((el) => el.dataset.section);
    const systemSections = Array.from(groups[1].querySelectorAll<HTMLElement>(".nav-entry")).map((el) => el.dataset.section);
    expect(workspaceSections).toEqual(["monitor", "screen", "tools"]);
    expect(systemSections).toEqual(["settings"]);

    // Active state must appear only on the active .nav-entry.
    const activeEntries = Array.from(nav.querySelectorAll<HTMLElement>("[aria-current='page']"));
    expect(activeEntries).toHaveLength(1);
    expect(activeEntries[0].dataset.section).toBe("tools");

    // Footer contains both .nav-pulse (with live CPU/Memory values) and .nav-today.
    const footer = nav.querySelector(".nav-footer");
    expect(footer).not.toBeNull();
    expect(footer!.contains(pulse)).toBe(true);
    expect(footer!.contains(today)).toBe(true);
    expect(pulse.textContent).toContain("34%");
    expect(pulse.textContent).toContain("50%");

    // Neither .nav-pulse nor .nav-today may set data-section or aria-current.
    expect(pulse.hasAttribute("data-section")).toBe(false);
    expect(pulse.hasAttribute("aria-current")).toBe(false);
    expect(today.hasAttribute("data-section")).toBe(false);
    expect(today.hasAttribute("aria-current")).toBe(false);

    // Clicking .nav-pulse opens monitor; clicking .nav-today opens screen.
    fireEvent.click(pulse);
    expect(onSelect).toHaveBeenCalledWith("monitor");
    fireEvent.click(today);
    expect(onSelect).toHaveBeenCalledWith("screen");
  });

  it("hides .nav-today when ScreenPrefs.enabled is false while retaining .nav-pulse for live snapshot", async () => {
    ipc.enabled = true;
    vi.spyOn(screenTime, "status").mockResolvedValue({ enabled: false, paused: false, sites: false, retentionDays: 30 });
    const todaySpy = vi.spyOn(screenTime, "today").mockResolvedValue(0);

    renderWithStore(<Sidebar active="monitor" onSelect={() => {}} />);

    await waitFor(() => expect(document.querySelector(".nav-pulse")).not.toBeNull());
    expect(document.querySelector(".nav-today")).toBeNull();
    expect(todaySpy).not.toHaveBeenCalled();
  });
});

describe("R3 Overview chart isolation", () => {
  it("renders interactive metric-card buttons in .metric-grid and two isolated .chart-card containers in .overview-charts", async () => {
    const onOpenTab = vi.fn();
    renderWithStore(<OverviewTab onOpenTab={onOpenTab} />);

    const metricGrid = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".metric-grid");
      expect(el).not.toBeNull();
      return el!;
    });

    const metricCards = Array.from(metricGrid.querySelectorAll<HTMLButtonElement>("button.metric-card"));
    // Snapshot has no battery, so 6 metric cards (cpu, memory, disk, network, gpu, temperature).
    expect(metricCards.length).toBe(6);
    fireEvent.click(metricCards[0]);
    expect(onOpenTab).toHaveBeenCalledWith("cpu");
    fireEvent.click(metricCards[1]);
    expect(onOpenTab).toHaveBeenCalledWith("memory");

    const overviewCharts = document.querySelector<HTMLElement>(".overview-charts");
    expect(overviewCharts).not.toBeNull();
    const chartCards = Array.from(overviewCharts!.querySelectorAll<HTMLElement>(".chart-card"));
    expect(chartCards).toHaveLength(2);
    expect(within(chartCards[0]).getByText("CPU")).toBeTruthy();
    expect(within(chartCards[0]).getByText("34%")).toBeTruthy();
    expect(within(chartCards[1]).getByText("Memory")).toBeTruthy();
    expect(within(chartCards[1]).getByText("16.0 GB")).toBeTruthy();

    // Ensure both charts actually render their series summaries independently.
    await waitFor(() => {
      expect(chartCards[0].querySelector(".history-stats")).not.toBeNull();
      expect(chartCards[1].querySelector(".history-stats")).not.toBeNull();
    });
  });
});

describe("R1 Settings, ScreenTime, Tools, and Panel contracts", () => {
  it("groups SettingsPages categories into .settings-card containers, uses Switch for MCP, and keeps Monitoring tabs in one card on Layout", async () => {
    renderWithStore(<SettingsPages page="general" setPage={() => {}} />);

    await screen.findByText("Units you choose");
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".settings-card"));
    expect(cards.length).toBeGreaterThanOrEqual(5);

    const mcpHeading = screen.getByText("AI assistants (MCP)");
    const mcpCard = mcpHeading.closest<HTMLElement>(".settings-card")!;
    expect(mcpCard).not.toBeNull();
    expect(within(mcpCard).getByRole("switch")).toBeTruthy();

    cleanup();

    renderWithStore(<SettingsPages page="layout" setPage={() => {}} />);
    const windowTabs = await screen.findByText("Monitoring tabs and sections");
    const tabsCard = windowTabs.closest<HTMLElement>(".settings-card");
    expect(tabsCard).not.toBeNull();
    expect(tabsCard!.querySelectorAll(".tab-config").length).toBeGreaterThanOrEqual(11);
  });

  it("renders ToolsTab launcher cards as interactive .tool-card buttons that open each tool", async () => {
    const onOpenTool = vi.fn();
    renderWithStore(<ToolsTab onOpenTool={onOpenTool} />);

    const cards = Array.from(document.querySelectorAll<HTMLButtonElement>(".tools-grid button.tool-card"));
    expect(cards.map((c) => c.dataset.tool)).toEqual(["sound", "bluetooth", "perf", "startup"]);

    // Title and subtitle must be wrapped in a div inside the flex .tools-heading so they stack vertically.
    const heading = document.querySelector<HTMLElement>("header.tools-heading");
    expect(heading).not.toBeNull();
    const wrapper = heading!.querySelector(":scope > div");
    expect(wrapper).not.toBeNull();
    expect(wrapper!.querySelector("h1")?.textContent).toBe("Tools");
    expect(wrapper!.querySelector("p")?.textContent).toBeTruthy();

    fireEvent.click(cards[0]);
    fireEvent.click(cards[3]);
    expect(onOpenTool).toHaveBeenNthCalledWith(1, "sound");
    expect(onOpenTool).toHaveBeenNthCalledWith(2, "startup");
  });

  it("isolates ScreenTime Apps and Websites rankings into separate .st-rank cards", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const report: ScreenReport = {
      prefs: { enabled: true, paused: false, sites: true, retentionDays: 30 },
      error: false,
      registered: true,
      connected: true,
      startedAt: Date.now() - 86_400_000,
      rows: [
        { date: day, hour: 10, app: "chrome.exe", site: "example.com", ms: 1_800_000 },
        { date: day, hour: 10, app: "code.exe", site: null, ms: 900_000 },
      ],
    };
    vi.spyOn(screenTime, "report").mockResolvedValue(report);

    renderWithStore(<ScreenTime />);

    const appsRegion = await screen.findByRole("region", { name: "Apps" });
    const sitesRegion = await screen.findByRole("region", { name: "Websites" });

    expect(appsRegion.classList.contains("st-rank")).toBe(true);
    expect(sitesRegion.classList.contains("st-rank")).toBe(true);
    expect(appsRegion).not.toBe(sitesRegion);
    expect(appsRegion.contains(sitesRegion)).toBe(false);
    expect(sitesRegion.contains(appsRegion)).toBe(false);
  });

  it("renders PanelApp header buttons with SVG icons and without legacy Unicode glyphs", async () => {
    renderWithStore(<PanelApp />);

    const pinBtn = await screen.findByRole("button", { name: "Keep open" });
    const openBtn = screen.getByRole("button", { name: "Open window" });

    expect(pinBtn.querySelector("svg")).not.toBeNull();
    expect(openBtn.querySelector("svg")).not.toBeNull();
    expect(pinBtn.textContent).not.toContain("◎");
    expect(openBtn.textContent).not.toContain("⤢");
  });

  it("renders PanelApp list layout rows interactively and opens the target tab on click", async () => {
    vi.spyOn(ipc, "settingsGet").mockResolvedValue(
      makeSettings({
        panel: { ...fallbackSettings.panel, layout: "list" },
      }),
    );

    renderWithStore(<PanelApp />);

    const cpuRowBtn = await screen.findByRole("button", { name: "Open CPU in window" });
    expect(cpuRowBtn.classList.contains("list-row")).toBe(true);
    expect(cpuRowBtn.textContent).toContain("34%");

    fireEvent.click(cpuRowBtn);
    expect(ipc.showWindow).toHaveBeenCalledWith("cpu");
  });

  it("renders BluetoothTab device rows with status pills, battery levels, and low-battery warnings", async () => {
    vi.spyOn(ipc, "bluetoothDevices").mockResolvedValue([
      {
        id: "bt-1",
        name: "MX Master 3",
        kind: "le",
        connected: true,
        battery: { state: "percent", percent: 15 },
      },
      {
        id: "bt-2",
        name: "Headphones",
        kind: "classic",
        connected: false,
        battery: { state: "noService" },
      },
    ]);

    renderWithStore(<BluetoothTab />);

    expect(await screen.findByText("MX Master 3")).toBeTruthy();
    expect(screen.getByText("15%")).toBeTruthy();
    expect(screen.getByText("connected")).toBeTruthy();
    expect(screen.getByText("paired, not connected")).toBeTruthy();
    expect(document.querySelectorAll(".bt-row")).toHaveLength(2);
  });

  it("renders ThermalReadings sensor rows and LibreHardwareMonitor status in BatteryTab", async () => {
    vi.spyOn(ipc, "snapshot").mockResolvedValue(
      makeSnapshot({
        temperature: {
          cpuCelsius: 55,
          gpuCelsius: 49,
          hottest: 55,
          sensors: [],
          availability: "ok",
          history: [50, 55],
          libre: {
            state: "ready",
            receivedAtMs: Date.now(),
            temperatures: [
              { id: "/cpu/0/temp/0", label: "CPU Package", value: 55, cpu: true, board: false },
            ],
            fans: [],
          },
        },
      }),
    );

    renderWithStore(<BatteryTab />);

    expect(await screen.findByText("CPU Package")).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
  });

  it("handles malformed sensor entries in ThermalReadings without crashing", async () => {
    vi.spyOn(ipc, "snapshot").mockResolvedValue(
      makeSnapshot({
        temperature: {
          cpuCelsius: 48,
          gpuCelsius: 44,
          hottest: 48,
          sensors: [{ id: undefined as unknown as string, label: "Fallback Sensor", celsius: 41 }],
          availability: "ok",
          history: [45, 48],
        },
      }),
    );

    renderWithStore(<BatteryTab />);
    expect(await screen.findByText("Fallback Sensor")).toBeTruthy();
  });

  it("renders restored Memory treemap distribution chart in MemoryTab", async () => {
    renderWithStore(<MemoryTab />);
    const map = await screen.findByRole("group", { name: "Memory map" });
    expect(map.querySelectorAll(".treemap-box").length).toBeGreaterThan(0);
  });

  it("renders direct tool navigation entries in Sidebar when onSelectTool is provided", async () => {
    const onSelectTool = vi.fn();
    renderWithStore(<Sidebar active="tools" activeTool="sound" onSelect={() => {}} onSelectTool={onSelectTool} />);

    const soundBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-nav-tool="sound"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(soundBtn.getAttribute("aria-current")).toBe("page");
    const btBtn = document.querySelector<HTMLButtonElement>('[data-nav-tool="bluetooth"]')!;
    fireEvent.click(btBtn);
    expect(onSelectTool).toHaveBeenCalledWith("bluetooth");
  });

  it("sets aria-hidden and skips screenTime.status() polling when Sidebar mode is hidden", async () => {
    ipc.enabled = true;
    const statusSpy = vi
      .spyOn(screenTime, "status")
      .mockResolvedValue({ enabled: true, paused: false, sites: false, retentionDays: 30 });
    const todaySpy = vi.spyOn(screenTime, "today").mockResolvedValue(120_000);

    const { rerender } = renderWithStore(<Sidebar active="monitor" onSelect={() => {}} mode="hidden" />);
    const nav = document.querySelector<HTMLElement>("nav.workspace-nav")!;
    expect(nav.getAttribute("aria-hidden")).toBe("true");
    await new Promise((done) => setTimeout(done, 20));
    expect(statusSpy).not.toHaveBeenCalled();
    expect(todaySpy).not.toHaveBeenCalled();

    rerender(
      <StoreProvider>
        <TooltipProvider>
          <Sidebar active="monitor" onSelect={() => {}} mode="expanded" />
        </TooltipProvider>
      </StoreProvider>,
    );
    await waitFor(() => expect(statusSpy).toHaveBeenCalled());
    expect(nav.hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps en and zh-Hans i18n keys 100% symmetric including sidebar navigation keys", () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const key of [
      "nav.workspace",
      "nav.system",
      "nav.monitor",
      "nav.livePulse",
      "nav.openScreenTime",
      "nav.today",
      "nav.back",
      "nav.sidebar.compact",
      "nav.sidebar.hide",
      "nav.sidebar.expand",
    ] as const) {
      expect(en[key].trim()).not.toBe("");
      expect(zh[key].trim()).not.toBe("");
    }
  });
});
