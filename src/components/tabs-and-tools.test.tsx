// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type {
  AppInfo,
  BluetoothDevice,
  DailyTotal,
  Insight,
  Settings,
  Snapshot,
  StartupSnapshot,
} from "../lib/types";

// happy-dom has no layout viewport. Render the requested rows in order.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 47,
    getVirtualItems: () => Array.from({ length: Math.min(12, count) }, (_, index) => ({ index, start: index * 47 })),
    measureElement: () => {},
  }),
}));

const mockIpc = vi.hoisted(() => ({
  enabled: true,
  snapshot: vi.fn<() => Promise<Snapshot | null>>(),
  settingsGet: vi.fn<() => Promise<Settings | null>>(),
  settingsSave: vi.fn(),
  historySeries: vi.fn(),
  historyRanking: vi.fn(),
  appRanking: vi.fn(),
  appRankingToday: vi.fn(),
  appsAt: vi.fn(),
  appSeries: vi.fn(),
  systemEvents: vi.fn(),
  dailyTotals: vi.fn<() => Promise<DailyTotal[]>>(),
  bluetoothDevices: vi.fn<(force?: boolean) => Promise<BluetoothDevice[]>>(),
  startupList: vi.fn(),
  startupSetEnabled: vi.fn(),
  startupDelete: vi.fn(),
  startupRestore: vi.fn(),
  startupReveal: vi.fn(),
  appIcon: vi.fn(),
  insights: vi.fn(),
  dismissInsight: vi.fn(),
  runaway: vi.fn(),
  storageMapScan: vi.fn(),
  storageMapCancel: vi.fn(),
  revealInExplorer: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  ipc: mockIpc,
  listenMetrics: vi.fn(async () => () => {}),
  listenEvent: vi.fn(async () => () => {}),
  listenNavigate: vi.fn(async () => () => {}),
}));

import { listenMetrics } from "../lib/ipc";
import { StoreProvider, fallbackSettings, useStore } from "../lib/store";
import { TooltipProvider } from "./ui/tooltip";
import { BatteryTab, CpuTab, MemoryTab, OverviewTab, DiskTab, NetworkTab } from "./tabs";
import { HistoryTab } from "./history";
import { BluetoothTab } from "./bluetooth";
import { StartupManager } from "./tools";
import { ShareCardButton } from "./share-card";

function makeApp(overrides: Partial<AppInfo> = {}): AppInfo {
  return {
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
    project: "E:\\workspaces\\Pulse",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const app = makeApp();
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
      totalPercent: 24,
      userPercent: 18,
      privilegedPercent: 6,
      corePercents: [20, 28],
      processorQueueLength: 1,
      history: [20, 22, 24],
    },
    memory: {
      totalBytes: 32 * 1000 * 1000 * 1000,
      inUseBytes: 12 * 1000 * 1000 * 1000,
      availableBytes: 20 * 1000 * 1000 * 1000,
      cachedBytes: 4 * 1000 * 1000 * 1000,
      committedBytes: 14 * 1000 * 1000 * 1000,
      commitLimitBytes: 36 * 1000 * 1000 * 1000,
      pagefileTotalBytes: 4 * 1000 * 1000 * 1000,
      pagefileUsedBytes: 512 * 1000 * 1000,
      pagedPoolBytes: 400 * 1000 * 1000,
      nonpagedPoolBytes: 200 * 1000 * 1000,
      pressurePercent: 38,
      history: [36, 37, 38],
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
      listening: [{ port: 3000, address: "127.0.0.1", pid: app.mainPid, appKey: app.key }],
    },
    gpu: {
      totalPercent: 15,
      adapters: [],
      perProcess: [],
      availability: "ok",
      history: [12, 15],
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
      gpuCelsius: 48,
      hottest: 52,
      sensors: [],
      availability: "ok",
      history: [50, 52],
    },
    apps: [app],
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

function renderWithProviders(ui: ReactNode) {
  return render(
    <TooltipProvider>
      <StoreProvider>{ui}</StoreProvider>
    </TooltipProvider>,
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

beforeEach(() => {
  vi.clearAllMocks();
  const now = Date.now();
  const totals: DailyTotal[] = Array.from({ length: 10 }, (_, i) => ({
    dayStartMs: now - (9 - i) * 86_400_000,
    readBytes: 1_000_000_000,
    writeBytes: 2_000_000_000,
    downloadBytes: 3_000_000_000,
    uploadBytes: 500_000_000,
  }));

  mockIpc.snapshot.mockResolvedValue(makeSnapshot());
  mockIpc.settingsGet.mockResolvedValue(makeSettings());
  mockIpc.historySeries.mockResolvedValue({ metric: "cpu", bucketSeconds: 60, rangeSeconds: 3600, points: [] });
  mockIpc.historyRanking.mockResolvedValue([]);
  mockIpc.appRanking.mockResolvedValue([]);
  mockIpc.appRankingToday.mockResolvedValue([]);
  mockIpc.appsAt.mockResolvedValue([]);
  mockIpc.appSeries.mockResolvedValue([]);
  mockIpc.systemEvents.mockResolvedValue([]);
  mockIpc.dailyTotals.mockResolvedValue(totals);
  mockIpc.bluetoothDevices.mockResolvedValue([]);
  mockIpc.appIcon.mockResolvedValue({ status: "unsupported" });
  mockIpc.insights.mockResolvedValue([]);
  mockIpc.runaway.mockResolvedValue([]);
  mockIpc.startupList.mockResolvedValue({
    ok: true,
    value: { items: [], backups: [], warnings: [] } satisfies StartupSnapshot,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Page rankings", () => {
  it("keeps sorting and units tied to the page across switches and searches", async () => {
    const apps = [
      makeApp({ key: "a", name: "Alpha", cpuPercent: 80 }),
      makeApp({ key: "b", name: "Beta", memoryBytes: 4_330_000_000 }),
      makeApp({ key: "c", name: "Gamma", writeBytesPerSecond: 8_000_000, readBytesPerSecond: 1_000_000 }),
      makeApp({ key: "d", name: "Delta", connections: 42 }),
    ];
    mockIpc.snapshot.mockResolvedValue(makeSnapshot({ apps }));
    mockIpc.settingsGet.mockResolvedValue(makeSettings({ cpuScale: "perCore" }));
    const view = (tab: ReactNode) => <TooltipProvider><StoreProvider>{tab}</StoreProvider></TooltipProvider>;
    const { container, rerender } = render(view(<OverviewTab onOpenTab={() => {}} />));
    const table = () => container.querySelector<HTMLElement>(".app-table")!;
    await waitFor(() => expect(table()?.querySelectorAll("button[data-state]").length).toBe(4));
    fireEvent.click(table().querySelectorAll("button[data-state]")[2]);
    expect(table().querySelector(".row-name")?.textContent).toBe("Gamma");
    for (const [Tab, name, value] of [
      [MemoryTab, "Beta", "4.33 GB"],
      [NetworkTab, "Delta", "42"],
      [DiskTab, "Gamma", "9.00 MB/s"],
      [CpuTab, "Alpha", "80%"],
      [MemoryTab, "Beta", "4.33 GB"],
    ] as const) {
      rerender(view(<Tab />));
      expect(table().querySelector("[role=group]")).toBeNull();
      expect(table().querySelector(".row-name")?.textContent).toBe(name);
      expect(table().querySelector(".row-value")?.textContent?.replace(/\s/g, " ")).toBe(value);
      fireEvent.change(within(table()).getByRole("textbox"), { target: { value: "alpha" } });
      expect(table().querySelectorAll(".row-name")).toHaveLength(1);
      expect(table().querySelector(".row-name")?.textContent).toBe("Alpha");
    }
  });

  it("keeps the largest working set visible even when the 244 smaller apps total 10.2 GB", async () => {
    const sizes = [4330, 2240, 1840, 1800, 1700, 1650, 1550, 1490];
    const apps = sizes.map((size, i) => makeApp({ key: String(i), name: "Top " + i, memoryBytes: size * 1e6 }));
    for (let i = 0; i < 244; i++) {
      apps.unshift(makeApp({ key: "tail" + i, name: "Tail " + i, memoryBytes: (i < 196 ? 42 : 41) * 1e6 }));
    }
    const snapshot = makeSnapshot({ apps });
    snapshot.memory.inUseBytes = 21.1e9;
    mockIpc.snapshot.mockResolvedValue(snapshot);
    const { container } = renderWithProviders(<MemoryTab />);
    const more = await screen.findByRole("button", { name: "Show 244 more apps" });
    const rows = () => container.querySelectorAll(".row-name");
    expect(rows()).toHaveLength(8);
    expect(rows()[0].textContent).toBe("Top 0");
    expect(screen.getByText(/App working sets total 26.8 GB/)).toBeTruthy();
    more.focus();
    fireEvent.click(more);
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(rows()[8].textContent).toBe("Tail 195");
    const search = screen.getByRole("textbox");
    fireEvent.change(search, { target: { value: "Tail 19" } });
    expect(rows()[0].textContent).toBe("Tail 195");
    fireEvent.change(search, { target: { value: "absent" } });
    expect(rows()).toHaveLength(0);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Show top 8 only" }));
    expect(rows()).toHaveLength(8);
  });
});

describe("Thermal readings", () => {
  it.each([null, 61])("keeps GPU targets and missing values distinct with CPU %s", async (cpuCelsius) => {
    const sample = makeSnapshot();
    sample.temperature = { cpuCelsius, gpuCelsius: 50, hottest: cpuCelsius ?? 50, availability: "partial", sensors: [], history: [] };
    const adapter = { index: 0, name: "Card A", temperatureC: 50, fanPercent: 0, powerWatts: null,
      dedicatedTotalBytes: null, dedicatedUsedBytes: null, sharedUsedBytes: null, utilizationPercent: null };
    sample.gpu.adapters = [adapter, { ...adapter, name: "Card B", index: 1, temperatureC: 44, fanPercent: null }];
    mockIpc.snapshot.mockResolvedValue(sample);
    renderWithProviders(<BatteryTab />);
    expect(await screen.findByText("50°C")).toBeTruthy();
    expect(screen.getByText("44°C")).toBeTruthy();
    expect(screen.getAllByText("Card A")).toHaveLength(2);
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.getAllByText("No reading")).toHaveLength(cpuCelsius ? 3 : 4);
    expect(Boolean(screen.queryByText("61°C"))).toBe(cpuCelsius !== null);
    expect(screen.queryByText("Hottest")).toBeNull();
  });

  it("separates CPU package, board sensors, stopped fans and NVML targets", async () => {
    const sample = makeSnapshot();
    const cpu = { id: "/intelcpu/0/temperature/12", label: "CPU Package", value: 49, board: false, cpu: true };
    const board = { id: "/lpc/demo/0/temperature/1", label: "Board sensor", value: 36, board: true, cpu: false };
    sample.temperature.libre = {
      state: "ready", receivedAtMs: Date.now(), temperatures: [cpu, board],
      fans: [{ ...board, id: "/lpc/demo/0/fan/1", label: "Fan #1", value: 0 }],
    };
    sample.gpu.adapters = [{ index: 0, name: "Card A", temperatureC: 50, fanPercent: 25,
      fanTargetRpm: [null, 805], powerWatts: null, dedicatedTotalBytes: null, dedicatedUsedBytes: null,
      sharedUsedBytes: null, utilizationPercent: null }];
    mockIpc.snapshot.mockResolvedValue(sample);
    renderWithProviders(<BatteryTab />);
    await screen.findByText("CPU Package");
    expect(screen.getByText("49°C")).toBeTruthy();
    expect(screen.getByText("36°C")).toBeTruthy();
    expect(screen.getByText("0 RPM")).toBeTruthy();
    expect(screen.getByText("805 RPM")).toBeTruthy();
    expect(screen.getByText(/Fan 2 target/)).toBeTruthy();
    expect(screen.queryByText(/Fan 1 target/)).toBeNull();
  });

  it("does not invent readings or a trend across isolated buckets", async () => {
    const sample = makeSnapshot();
    sample.temperature = { cpuCelsius: null, gpuCelsius: null, hottest: null, availability: "unavailable", sensors: [], history: [] };
    mockIpc.snapshot.mockResolvedValue(sample);
    mockIpc.historySeries.mockResolvedValue({ metric: "temp", bucketSeconds: 60, rangeSeconds: 3600,
      points: [10, 1].map((minutes) => ({ atMs: Date.now() - minutes * 60000, value: 50, secondary: null })) });
    renderWithProviders(<BatteryTab />);
    await screen.findByText("Motherboard and case fans");
    await waitFor(() => expect(mockIpc.historySeries).toHaveBeenCalled());
    expect(screen.queryByText(/Highest available temperature/)).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
  });

  it("renders desktop thermal mode with temp history when hasBattery is false", async () => {
    const now = Date.now();
    const sample = makeSnapshot({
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
    });
    sample.temperature = {
      cpuCelsius: 58,
      gpuCelsius: 46,
      hottest: 58,
      availability: "ok",
      sensors: [],
      history: [56, 58],
    };
    mockIpc.snapshot.mockResolvedValue(sample);
    mockIpc.historySeries.mockResolvedValue({
      metric: "temp",
      bucketSeconds: 60,
      rangeSeconds: 3600,
      points: [
        { atMs: now - 120_000, value: 54, secondary: 56 },
        { atMs: now - 60_000, value: 58, secondary: 60 },
      ],
    });

    renderWithProviders(<BatteryTab />);

    expect(await screen.findByText("58°C")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Battery" })).toBeNull();
    await waitFor(() => expect(mockIpc.historySeries).toHaveBeenCalledWith("temp", 3600));
    expect(await screen.findByText("Highest available temperature · source can change")).toBeTruthy();
    expect(screen.getByText(/Low 54°C · Average 56°C · Peak 60°C/)).toBeTruthy();
  });

  it("renders laptop battery and thermal mode together with battery history", async () => {
    const now = Date.now();
    const sample = makeSnapshot({
      battery: {
        hasBattery: true,
        onAcPower: false,
        chargePercent: 78,
        isCharging: false,
        isCritical: false,
        remainingSeconds: 5400,
        powerWatts: 18.4,
        designCapacityWh: 60,
        fullChargeCapacityWh: 55,
        healthPercent: 92,
        cycleCount: 145,
        source: "ok",
        history: [80, 79, 78],
        capacityHistory: [],
      },
    });
    mockIpc.snapshot.mockResolvedValue(sample);
    mockIpc.historySeries.mockResolvedValue({
      metric: "battery",
      bucketSeconds: 60,
      rangeSeconds: 3600,
      points: [
        { atMs: now - 120_000, value: 80, secondary: null },
        { atMs: now - 60_000, value: 78, secondary: null },
      ],
    });

    renderWithProviders(<BatteryTab />);

    expect(await screen.findByRole("heading", { name: "Battery" })).toBeTruthy();
    expect(screen.getByText("78%")).toBeTruthy();
    expect(screen.getByText("Drawing 18.4 W")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
    expect(screen.getByText("145")).toBeTruthy();
    expect(screen.getByText("60 Wh")).toBeTruthy();
    expect(screen.getByText("55 Wh")).toBeTruthy();
    expect(screen.getByText("52°C")).toBeTruthy();
    await waitFor(() => expect(mockIpc.historySeries).toHaveBeenCalledWith("battery", 3600));
  });

  it("renders GPU fanTargetRpm and libre.fans rows and hides board-fan fallback when board fan exists", async () => {
    const sample = makeSnapshot();
    sample.temperature = {
      cpuCelsius: null,
      gpuCelsius: null,
      hottest: 60,
      availability: "ok",
      sensors: [],
      history: [],
      libre: {
        state: "ready",
        receivedAtMs: Date.now(),
        temperatures: [
          { id: "/amdcpu/0/temperature/2", label: "CPU (Tctl/Tdie)", value: 60, cpu: true, board: false },
        ],
        fans: [
          { id: "/lpc/nct6798d/fan/0", label: "Chassis Fan #1", value: 1120, cpu: false, board: true },
          { id: "/lpc/nct6798d/fan/1", label: "AIO Pump", value: 2450, cpu: false, board: true },
        ],
      },
    };
    sample.gpu.adapters = [
      {
        index: 0,
        name: "RTX 4080",
        temperatureC: 48,
        fanPercent: 35,
        fanTargetRpm: [950, 1200],
        powerWatts: 55,
        dedicatedTotalBytes: 16e9,
        dedicatedUsedBytes: 2e9,
        sharedUsedBytes: 0,
        utilizationPercent: 10,
      },
    ];
    mockIpc.snapshot.mockResolvedValue(sample);

    renderWithProviders(<BatteryTab />);

    expect(await screen.findByText("Chassis Fan #1")).toBeTruthy();
    expect(screen.getByText("1120 RPM")).toBeTruthy();
    expect(screen.getByText("AIO Pump")).toBeTruthy();
    expect(screen.getByText("2450 RPM")).toBeTruthy();
    expect(screen.getByText("RTX 4080 · Fan 1 target")).toBeTruthy();
    expect(screen.getByText("950 RPM")).toBeTruthy();
    expect(screen.getByText("RTX 4080 · Fan 2 target")).toBeTruthy();
    expect(screen.getByText("1200 RPM")).toBeTruthy();
    expect(screen.queryByText("Motherboard and case fans")).toBeNull();
  });

  it("handles NaN, non-finite, nullish, and malformed thermal payloads without crashing or printing NaN/Invalid Date", async () => {
    const sample = makeSnapshot({
      takenAtMs: Number.NaN,
      temperature: {
        cpuCelsius: Number.NaN,
        gpuCelsius: Number.POSITIVE_INFINITY,
        hottest: Number.NaN,
        availability: "partial",
        sensors: [
          null as unknown as Snapshot["temperature"]["sensors"][number],
          { id: undefined as unknown as string, label: "", celsius: Number.NaN },
        ],
        history: [],
        libre: {
          state: "ready",
          receivedAtMs: Number.NaN,
          temperatures: [
            { id: undefined as unknown as string, label: undefined as unknown as string, value: Number.NaN, cpu: true, board: false },
            { id: "", label: "", value: 41, cpu: false, board: true },
          ],
          fans: [
            { id: undefined as unknown as string, label: undefined as unknown as string, value: Number.NaN, cpu: false, board: false },
          ],
        },
      },
      gpu: {
        totalPercent: null,
        adapters: [
          null as unknown as Snapshot["gpu"]["adapters"][number],
          {
            index: 0,
            name: undefined as unknown as string,
            temperatureC: Number.NaN,
            fanPercent: Number.POSITIVE_INFINITY,
            fanTargetRpm: "bad" as unknown as (number | null)[],
            powerWatts: null,
            dedicatedTotalBytes: null,
            dedicatedUsedBytes: null,
            sharedUsedBytes: null,
            utilizationPercent: null,
          },
          {
            index: 1,
            name: "Card X",
            temperatureC: 51,
            fanPercent: 40,
            fanTargetRpm: [Number.NaN, 900],
            powerWatts: null,
            dedicatedTotalBytes: null,
            dedicatedUsedBytes: null,
            sharedUsedBytes: null,
            utilizationPercent: null,
          },
        ],
        perProcess: [],
        availability: "ok",
        history: [],
      },
    });
    mockIpc.snapshot.mockResolvedValue(sample);

    const { container, unmount } = renderWithProviders(<BatteryTab />);

    expect(await screen.findAllByText("Card X")).toHaveLength(2);
    expect(screen.getByText("51°C")).toBeTruthy();
    expect(screen.getByText("41°C")).toBeTruthy();
    expect(screen.getByText("40%")).toBeTruthy();
    expect(screen.getByText("900 RPM")).toBeTruthy();
    expect(container.textContent).not.toContain("NaN");
    expect(container.textContent).not.toContain("Infinity");
    expect(container.textContent).not.toContain("Invalid Date");
    expect(container.textContent).not.toContain("null RPM");

    unmount();

    // Null temperature and gpu objects must also not throw.
    const nullThermal = makeSnapshot();
    (nullThermal as unknown as { temperature: unknown; gpu: unknown }).temperature = null;
    (nullThermal as unknown as { temperature: unknown; gpu: unknown }).gpu = null;
    mockIpc.snapshot.mockResolvedValue(nullThermal);

    renderWithProviders(<BatteryTab />);
    expect(await screen.findByText("Ryzen 9 7950X")).toBeTruthy();
  });

  it("maps unknown libre.state values to the failed fallback instead of an unknown i18n key", async () => {
    const sample = makeSnapshot();
    sample.temperature = {
      cpuCelsius: 50,
      gpuCelsius: 45,
      hottest: 50,
      availability: "ok",
      sensors: [],
      history: [],
      libre: {
        state: "unexpected_state" as NonNullable<Snapshot["temperature"]["libre"]>["state"],
        receivedAtMs: null,
        temperatures: [],
        fans: [],
      },
    };
    mockIpc.snapshot.mockResolvedValue(sample);

    renderWithProviders(<BatteryTab />);

    expect(await screen.findByText("Local provider unavailable or invalid")).toBeTruthy();
    expect(screen.queryByText(/temperature\.libre\./)).toBeNull();
  });
});

function DetailProbe() {
  const { detailKey, detailSeed } = useStore();
  return (
    <div data-testid="detail-probe">
      {detailKey ?? ""}|{detailSeed ? `${detailSeed.key}:${detailSeed.name}:${detailSeed.exePath}:${detailSeed.kind}` : ""}
    </div>
  );
}

describe("MemoryTab AppTreemap behavior", () => {
  it("clicking an app box invokes openDetail with expected key and seed", async () => {
    const apps = [
      makeApp({ key: "c:\\apps\\alpha.exe", name: "Alpha App", exePath: "C:\\apps\\alpha.exe", kind: "app", memoryBytes: 2_000_000_000 }),
      makeApp({ key: "c:\\apps\\beta.exe", name: "Beta App", exePath: "C:\\apps\\beta.exe", kind: "background", memoryBytes: 1_000_000_000 }),
    ];
    mockIpc.snapshot.mockResolvedValue(makeSnapshot({ apps }));

    renderWithProviders(
      <>
        <MemoryTab />
        <DetailProbe />
      </>,
    );

    const map = await screen.findByRole("group", { name: "Memory map" });
    const alphaBox = within(map).getByRole("button", { name: /Alpha App/ });
    fireEvent.click(alphaBox);

    expect(screen.getByTestId("detail-probe").textContent).toBe(
      "c:\\apps\\alpha.exe|c:\\apps\\alpha.exe:Alpha App:C:\\apps\\alpha.exe:app",
    );
  });

  it("groups >80 or tiny apps into Everything else at the tail, supports click/double-click/Enter/Space drill-down, updates hover inspector, and returns via Back", async () => {
    const apps: AppInfo[] = Array.from({ length: 82 }, (_, i) =>
      makeApp({
        key: `c:\\apps\\app-${i}.exe`,
        name: `App ${String(i).padStart(2, "0")}`,
        exePath: `C:\\apps\\app-${i}.exe`,
        memoryBytes: i < 80 ? (100 - i) * 100_000_000 : 1_000_000_000,
      }),
    );
    // Add an app well below MIN_SHARE (0.12%) of the top-level total (~484 GB) that clears MIN_SHARE inside the drilled level.
    apps.push(
      makeApp({
        key: "c:\\apps\\tiny.exe",
        name: "Tiny Daemon",
        exePath: "C:\\apps\\tiny.exe",
        memoryBytes: 20_000_000,
      }),
    );
    mockIpc.snapshot.mockResolvedValue(makeSnapshot({ apps }));

    renderWithProviders(
      <>
        <MemoryTab />
        <DetailProbe />
      </>,
    );

    const map = await screen.findByRole("group", { name: "Memory map" });
    // 80 named app boxes + 1 "Everything else" box.
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(80);
    const otherBox = () => map.querySelector<HTMLElement>(".treemap-box.other")!;
    expect(otherBox()).not.toBeNull();
    expect(otherBox().getAttribute("aria-label")).toContain("Everything else");
    expect(otherBox().getAttribute("aria-label")).toContain("3 apps");

    // Hovering updates the live inspector bar.
    fireEvent.pointerEnter(otherBox());
    expect(document.querySelector(".app-map-inspector")?.textContent).toContain("Everything else");

    // 1. Single-click drills into "Everything else".
    fireEvent.click(otherBox());
    expect(await screen.findByRole("button", { name: "Back" })).toBeTruthy();
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(3);
    expect(within(map).getByRole("button", { name: /Tiny Daemon/ })).toBeTruthy();

    // Clicking a folded app box opens its detail sheet.
    fireEvent.click(within(map).getByRole("button", { name: /Tiny Daemon/ }));
    expect(screen.getByTestId("detail-probe").textContent).toContain("c:\\apps\\tiny.exe");

    // Back returns to top-level view.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(80);

    // 2. Double-click drills down, then Back returns.
    fireEvent.doubleClick(otherBox());
    expect(await screen.findByRole("button", { name: "Back" })).toBeTruthy();
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    // 3. Enter drills down, then Back returns.
    fireEvent.keyDown(otherBox(), { key: "Enter" });
    expect(await screen.findByRole("button", { name: "Back" })).toBeTruthy();
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    // 4. Space drills down, then Back returns.
    fireEvent.keyDown(otherBox(), { key: " " });
    expect(await screen.findByRole("button", { name: "Back" })).toBeTruthy();
    expect(map.querySelectorAll("button.treemap-box")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("renders treemap.empty fallback when apps list is empty or all apps have zero memory", async () => {
    mockIpc.snapshot.mockResolvedValue(makeSnapshot({ apps: [] }));
    const emptyView = renderWithProviders(<MemoryTab />);
    expect(await screen.findByText("Nothing measured yet.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Memory map" })).toBeNull();
    emptyView.unmount();

    mockIpc.snapshot.mockResolvedValue(
      makeSnapshot({
        apps: [
          makeApp({ key: "z1", name: "Zero One", memoryBytes: 0 }),
          makeApp({ key: "z2", name: "Zero Two", memoryBytes: 0 }),
        ],
      }),
    );
    renderWithProviders(<MemoryTab />);
    expect(await screen.findByText("Nothing measured yet.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Memory map" })).toBeNull();
  });

  it("holds treemap layout stable while pointer hovers across live snapshot updates and updates on pointer leave", async () => {
    let pushMetrics: ((snapshot: Snapshot) => void) | null = null;
    vi.mocked(listenMetrics).mockImplementationOnce(async (cb) => {
      pushMetrics = cb;
      return () => {
        pushMetrics = null;
      };
    });

    const t0 = Date.now();
    const initialApps = [
      makeApp({ key: "a", name: "Alpha", memoryBytes: 4_000_000_000 }),
      makeApp({ key: "b", name: "Beta", memoryBytes: 1_000_000_000 }),
    ];
    mockIpc.snapshot.mockResolvedValue(makeSnapshot({ takenAtMs: t0, apps: initialApps }));

    const { container } = renderWithProviders(<MemoryTab />);
    const map = await screen.findByRole("group", { name: "Memory map" });
    const card = container.querySelector<HTMLElement>(".app-map-card")!;
    expect(card).not.toBeNull();
    await waitFor(() => expect(pushMetrics).not.toBeNull());

    const alphaBefore = within(map).getByRole("button", { name: /Alpha/ });
    expect(alphaBefore.style.width).toBe("80%");
    expect(alphaBefore.getAttribute("aria-label")).toContain("4.00\u00a0GB");

    // Hover over the treemap card to freeze layout.
    fireEvent.pointerEnter(card);

    // Push a live snapshot update that reverses Alpha and Beta memory sizes.
    act(() => {
      pushMetrics!(
        makeSnapshot({
          takenAtMs: t0 + 1000,
          apps: [
            makeApp({ key: "a", name: "Alpha", memoryBytes: 1_000_000_000 }),
            makeApp({ key: "b", name: "Beta", memoryBytes: 9_000_000_000 }),
          ],
        }),
      );
    });

    // While hovered, Alpha keeps its held 80% / 4.00 GB layout.
    const alphaHeld = within(map).getByRole("button", { name: /Alpha/ });
    expect(alphaHeld.style.width).toBe("80%");
    expect(alphaHeld.getAttribute("aria-label")).toContain("4.00\u00a0GB");

    // Pointer leaves: treemap releases hold and reflects the latest snapshot.
    fireEvent.pointerLeave(card);

    await waitFor(() => {
      const betaAfter = within(map).getByRole("button", { name: /Beta/ });
      expect(betaAfter.style.width).toBe("90%");
      expect(betaAfter.getAttribute("aria-label")).toContain("9.00\u00a0GB");
    });
  });
});

describe("Tabs and Tools component integration", () => {
  it("DiskTab renders TotalsCard (today) and NetworkTab renders PortsCard and TotalsCard (7d/30d)", async () => {
    const diskView = renderWithProviders(<DiskTab />);

    const diskTotalsHeading = await screen.findByRole("heading", { name: "Data read and written" });
    const diskTotalsCard = diskTotalsHeading.closest("section");
    expect(diskTotalsCard).toBeTruthy();
    expect(within(diskTotalsCard!).getByText("Today")).toBeTruthy();
    expect(within(diskTotalsCard!).getByText("Last 7 days")).toBeTruthy();
    expect(within(diskTotalsCard!).getByText("Last 30 days")).toBeTruthy();

    diskView.unmount();

    renderWithProviders(<NetworkTab />);

    const portsHeading = await screen.findByRole("heading", { name: "Listening ports" });
    const portsCard = portsHeading.closest("section");
    expect(portsCard).toBeTruthy();
    expect(within(portsCard!).getByText("3000")).toBeTruthy();
    expect(within(portsCard!).getByText("Node Dev Server")).toBeTruthy();

    const netTotalsHeading = screen.getByRole("heading", { name: "Data transferred" });
    const netTotalsCard = netTotalsHeading.closest("section");
    expect(netTotalsCard).toBeTruthy();
    expect(within(netTotalsCard!).getByText("Today")).toBeTruthy();
    expect(within(netTotalsCard!).getByText("Last 7 days")).toBeTruthy();
    expect(within(netTotalsCard!).getByText("Last 30 days")).toBeTruthy();
  });

  it("HistoryTab renders cards in the exact order specified by settings.window.tabs", async () => {
    const reordered = makeSettings({
      window: {
        tabs: fallbackSettings.window.tabs.map((tab) =>
          tab.id === "history"
            ? {
                ...tab,
                sections: [
                  { id: "events", visible: true },
                  { id: "timeline", visible: true },
                  { id: "ranking", visible: true },
                ],
              }
            : tab,
        ),
      },
    });
    mockIpc.settingsGet.mockResolvedValue(reordered);

    renderWithProviders(<HistoryTab />);

    const eventsHeading = await screen.findByRole("heading", { name: "System events" });
    const timelineHeading = await screen.findByRole("heading", { name: "What this machine has been doing" });

    await waitFor(() => {
      const relation = eventsHeading.compareDocumentPosition(timelineHeading);
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  it("BluetoothTab shows loading copy while pending and renders Refresh button + devices once resolved", async () => {
    let resolveDevices!: (devices: BluetoothDevice[]) => void;
    mockIpc.bluetoothDevices.mockImplementation(
      () =>
        new Promise<BluetoothDevice[]>((resolve) => {
          resolveDevices = resolve;
        }),
    );

    renderWithProviders(<BluetoothTab />);

    expect(screen.getByText("Reading the devices…")).toBeTruthy();
    const refreshButton = screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement;
    expect(refreshButton.disabled).toBe(true);

    resolveDevices([
      {
        id: "bt-1",
        name: "MX Master 3S",
        kind: "le",
        connected: true,
        battery: { state: "percent", percent: 82 },
      },
      {
        id: "bt-2",
        name: "WH-1000XM5",
        kind: "classic",
        connected: true,
        battery: { state: "noService" },
      },
    ]);

    expect(await screen.findByText("MX Master 3S")).toBeTruthy();
    expect(screen.getByText("82%")).toBeTruthy();
    expect(screen.getByText("WH-1000XM5")).toBeTruthy();
    expect(screen.queryByText("Reading the devices…")).toBeNull();
    expect(refreshButton.disabled).toBe(false);
  });

  it("StartupManager renders Radix Select comboboxes with 0 native select elements", async () => {
    const startupSnapshot: StartupSnapshot = {
      items: [
        {
          id: "run:meerkat",
          revision: "rev-1",
          name: "Meerkat",
          command: "C:\\Program Files\\Meerkat\\meerkat.exe",
          arguments: "--tray",
          source: "userRun",
          location: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
          enabled: true,
          modifiedAtMs: Date.now() - 60_000,
          modifiedTimeKind: "registryKey",
          filePath: "C:\\Program Files\\Meerkat\\meerkat.exe",
          revealPath: "C:\\Program Files\\Meerkat\\meerkat.exe",
          risks: [],
          canToggle: true,
          canDelete: true,
          protected: false,
        },
      ],
      backups: [],
      warnings: [],
    };
    mockIpc.startupList.mockResolvedValue({ ok: true, value: startupSnapshot });

    const { container } = renderWithProviders(<StartupManager onBack={() => {}} />);

    expect(await screen.findByText("Meerkat")).toBeTruthy();
    expect(container.querySelectorAll("select")).toHaveLength(0);
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });

  it("keeps protected entries read only and confirms switches through readback", async () => {
    const item: StartupSnapshot["items"][number] = {
      id: "demo", revision: "rev", name: "Demo", command: "demo.exe --tray", arguments: "--tray",
      location: "HKCU Run", enabled: true, source: "userRun", modifiedAtMs: null,
      modifiedTimeKind: "unknown", filePath: null, revealPath: null, risks: [], protected: false,
      canToggle: true, canDelete: true,
    };
    const snapshot = (enabled: boolean) => ({ ok: true, value: { warnings: [], backups: [], items: [
      { ...item, enabled }, { ...item, id: "self", name: "Self", protected: true },
      { ...item, id: "shared", name: "Shared", accessDenied: true, source: "machineRun32" },
    ] } });
    mockIpc.startupList.mockResolvedValue(snapshot(true));
    mockIpc.startupSetEnabled.mockResolvedValueOnce("cancelled").mockResolvedValueOnce(null)
      .mockResolvedValueOnce("accessDenied");
    const back = vi.fn();
    renderWithProviders(<StartupManager onBack={back} />);
    const toggle = await screen.findByRole("switch", { name: "Disable Demo" });
    expect(screen.getAllByRole("columnheader")).toHaveLength(4);
    expect(screen.getByText("3 items")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Disable Self" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("switch", { name: "Disable Shared" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText(/administrator approval/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details · Shared" }));
    expect(screen.getByText(/installed for all users in Program Files/)).toBeTruthy();
    expect(screen.getByText(/allowlist.*startup approval record/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Details · Shared" }));
    expect(screen.queryByText("demo.exe --tray")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details · Demo" }));
    expect(screen.getByText("demo.exe --tray")).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(mockIpc.startupList).toHaveBeenCalledTimes(1);
    mockIpc.startupList.mockResolvedValue(snapshot(false));
    fireEvent.click(toggle);
    expect(mockIpc.startupSetEnabled).toHaveBeenCalledWith("demo", false, "rev");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(toggle);
    expect((await screen.findByRole("alert")).closest("tr")).toBe(toggle.closest("tr"));
    expect(toggle.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to tools" }));
    expect(back).toHaveBeenCalledOnce();
  });

  it.each(["machineRun32", "machineRun64"] as const)("describes single-use consent for %s and waits for readback", async (source) => {
    const item: StartupSnapshot["items"][number] = {
      id: "machine", revision: "rev-1", name: "Example", command: "example.exe", arguments: "",
      location: "HKLM Run", enabled: true, source, modifiedAtMs: null, modifiedTimeKind: "registryKey",
      filePath: null, revealPath: null, risks: ["affectsAllUsers"], protected: false,
      canToggle: true, canDelete: false, requiresElevation: true, accessDenied: false,
    };
    const snapshot = (enabled: boolean) => ({
      ok: true, value: { items: [{ ...item, enabled }], warnings: [], backups: [{
        id: "backup", itemId: "prior", name: "Earlier app", source, command: null, location: "HKLM",
        createdAtMs: 100, operation: "delete" as const, restored: false,
      }] },
    });
    mockIpc.startupList.mockResolvedValue(snapshot(true));
    mockIpc.startupSetEnabled.mockResolvedValueOnce("cancelled").mockResolvedValueOnce(null);
    renderWithProviders(<StartupManager onBack={() => {}} />);
    const toggle = await screen.findByRole("switch", {
      name: "Disable Example", description: /All users.*administrator approval for this change only/,
    });
    expect(screen.getByText("All-users backups are read-only.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(toggle.closest("tr")?.querySelector("svg.lucide-shield[aria-hidden]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Details · Example" }));
    expect(screen.queryByRole("button", { name: "Delete Example" })).toBeNull();
    expect(mockIpc.startupSetEnabled).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(mockIpc.startupSetEnabled).toHaveBeenCalledWith("machine", false, "rev-1");
    expect(mockIpc.startupList).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();

    let finishRead!: (result: ReturnType<typeof snapshot>) => void;
    mockIpc.startupList.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    fireEvent.click(toggle);
    await waitFor(() => expect(mockIpc.startupList).toHaveBeenCalledTimes(2));
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    finishRead(snapshot(false));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(mockIpc.startupSetEnabled).toHaveBeenCalledTimes(2);
  });

  it("ShareCardButton mounts and renders its canvas cleanly", async () => {
    const fillRect = vi.fn();
    const fillText = vi.fn();
    const fill = vi.fn();
    const beginPath = vi.fn();
    const moveTo = vi.fn();
    const arcTo = vi.fn();
    const closePath = vi.fn();
    const measureText = vi.fn((text: string) => ({ width: text.length * 10 }));

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      type: string,
    ) {
      if (type !== "2d") return null;
      return {
        canvas: this,
        fillStyle: "",
        font: "",
        textBaseline: "alphabetic",
        fillRect,
        fillText,
        fill,
        beginPath,
        moveTo,
        arcTo,
        closePath,
        measureText,
      } as unknown as CanvasRenderingContext2D;
    });

    renderWithProviders(<ShareCardButton />);

    const canvas = screen.getByRole("img", {
      name: "A card of this machine’s current CPU, memory, disk and network figures",
    }) as HTMLCanvasElement;
    const saveButton = screen.getByRole("button", { name: "Save share card" }) as HTMLButtonElement;

    await waitFor(() => {
      expect(saveButton.disabled).toBe(false);
    });

    expect(canvas.width).toBe(1200);
    expect(canvas.height).toBe(630);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 1200, 630);
    expect(fillText).toHaveBeenCalledWith("Meerkat", 64, 128);
  });
});

function makeInsight(overrides: Partial<Insight> = {}): Insight {
  return {
    id: "insight-1",
    atMs: Date.now() - 60_000,
    kind: "heavyDisk",
    appKey: "c:\\games\\deltaforce.exe",
    appName: "DeltaForce",
    value: 60_300_000,
    sustainedSeconds: 30,
    repeatCount: 1,
    dayKey: "2026-12-31",
    resolved: false,
    ...overrides,
  };
}

describe("Worth a look (InsightRows)", () => {
  it("keeps 3 direct children per .insight-row with .insight-actions containing repeat badge and dismiss button, and dismisses without triggering row detail", async () => {
    mockIpc.insights.mockResolvedValue([
      makeInsight({ id: "ins-repeat", appName: "DeltaForce", repeatCount: 6 }),
      makeInsight({ id: "ins-single", appKey: "c:\\apps\\indexer.exe", appName: "Indexer", repeatCount: 1 }),
    ]);

    const { container } = renderWithProviders(
      <>
        <OverviewTab onOpenTab={() => {}} />
        <DetailProbe />
      </>,
    );

    await waitFor(() => expect(container.querySelectorAll(".insight-row")).toHaveLength(2));
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".insight-row"));

    const [repeatRow, singleRow] = rows;
    expect(repeatRow.children).toHaveLength(3);
    expect(repeatRow.children[0].classList.contains("kind-dot")).toBe(true);
    expect(repeatRow.children[1].classList.contains("row-main")).toBe(true);
    const repeatActions = repeatRow.children[2] as HTMLElement;
    expect(repeatActions.classList.contains("insight-actions")).toBe(true);

    const badge = repeatActions.querySelector<HTMLElement>(".insight-repeat");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("×6");

    const quitButton = repeatActions.querySelector<HTMLButtonElement>("button.row-quit");
    expect(quitButton).not.toBeNull();
    expect(quitButton?.getAttribute("type")).toBe("button");

    expect(singleRow.children).toHaveLength(3);
    const singleActions = singleRow.children[2] as HTMLElement;
    expect(singleActions.classList.contains("insight-actions")).toBe(true);
    expect(singleActions.querySelector(".insight-repeat")).toBeNull();
    expect(singleActions.querySelector("button.row-quit")?.getAttribute("type")).toBe("button");

    fireEvent.click(quitButton!);
    expect(mockIpc.dismissInsight).toHaveBeenCalledTimes(1);
    expect(mockIpc.dismissInsight).toHaveBeenCalledWith("ins-repeat");
    expect(screen.getByTestId("detail-probe").textContent).toBe("|");
    expect(container.querySelectorAll(".insight-row")).toHaveLength(1);
  });

  it("activates detail on direct Enter or Space (with preventDefault) on .insight-row and ignores nested button.row-quit keydown", async () => {
    mockIpc.insights.mockResolvedValue([
      makeInsight({
        id: "ins-kbd-1",
        appKey: "c:\\dev\\node.exe",
        appName: "Node Dev Server",
        repeatCount: 3,
      }),
      makeInsight({
        id: "ins-kbd-2",
        appKey: "c:\\apps\\other.exe",
        appName: "Other App",
        repeatCount: 1,
      }),
    ]);

    const { container } = renderWithProviders(
      <>
        <OverviewTab onOpenTab={() => {}} />
        <DetailProbe />
      </>,
    );

    await waitFor(() => expect(container.querySelectorAll(".insight-row")).toHaveLength(2));
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".insight-row"));
    const firstQuit = rows[0].querySelector<HTMLButtonElement>("button.row-quit")!;

    fireEvent.keyDown(firstQuit, { key: "Enter" });
    fireEvent.keyDown(firstQuit, { key: " " });
    expect(screen.getByTestId("detail-probe").textContent).toBe("|");

    const spaceAllowed = fireEvent.keyDown(rows[0], { key: " " });
    expect(spaceAllowed).toBe(false);
    expect(screen.getByTestId("detail-probe").textContent).toContain("c:\\dev\\node.exe");

    fireEvent.keyDown(rows[1], { key: "Enter" });
    expect(screen.getByTestId("detail-probe").textContent).toContain("c:\\apps\\other.exe");
  });

  it("renders empty or whitespace appName cleanly without an empty <strong> or stray leading space", async () => {
    mockIpc.insights.mockResolvedValue([
      makeInsight({ id: "ins-empty", kind: "highCpu", appKey: "pid:5764", appName: "", value: 25 }),
      makeInsight({ id: "ins-blank", kind: "highCpu", appKey: "pid:5765", appName: "   ", value: 30 }),
    ]);

    const { container } = renderWithProviders(<OverviewTab onOpenTab={() => {}} />);

    await waitFor(() => expect(container.querySelectorAll(".insight-row")).toHaveLength(2));
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".insight-row"));

    for (const row of rows) {
      const nameEl = row.querySelector<HTMLElement>(".row-name");
      expect(nameEl).not.toBeNull();
      expect(nameEl?.querySelector("strong")).toBeNull();
      const text = nameEl?.textContent ?? "";
      expect(text).toBe(text.trimStart());
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it("progressively discloses insights beyond 12 while keeping total count in header pill and hiding toggle at <= 12", async () => {
    const makeBatch = (count: number, resolvedCount = 0) => [
      ...Array.from({ length: count }, (_, i) =>
        makeInsight({
          id: `ins-${i}`,
          appKey: `c:\\apps\\app-${i}.exe`,
          appName: `App ${i}`,
          repeatCount: i % 2 === 0 ? 4 : 1,
        }),
      ),
      ...Array.from({ length: resolvedCount }, (_, i) =>
        makeInsight({
          id: `ins-resolved-${i}`,
          appKey: `c:\\apps\\resolved-${i}.exe`,
          appName: `Resolved ${i}`,
          resolved: true,
        }),
      ),
    ];

    mockIpc.insights.mockResolvedValue(makeBatch(12));
    const smallView = renderWithProviders(<OverviewTab onOpenTab={() => {}} />);

    await waitFor(() => expect(smallView.container.querySelectorAll(".insight-row")).toHaveLength(12));
    const smallCard = screen.getByRole("heading", { name: "Worth a look" }).closest("section")!;
    expect(within(smallCard).getByText("12")).toBeTruthy();
    expect(smallCard.querySelector(".insight-more")).toBeNull();
    smallView.unmount();

    mockIpc.insights.mockResolvedValue(makeBatch(15, 2));
    const largeView = renderWithProviders(<OverviewTab onOpenTab={() => {}} />);

    await waitFor(() => expect(largeView.container.querySelectorAll(".insight-row")).toHaveLength(12));
    const largeCard = screen.getByRole("heading", { name: "Worth a look" }).closest("section")!;
    expect(within(largeCard).getByText("15")).toBeTruthy();

    const toggle = largeCard.querySelector<HTMLButtonElement>("button.insight-more")!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Show all 15");

    fireEvent.click(toggle);
    expect(largeView.container.querySelectorAll(".insight-row")).toHaveLength(15);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Show fewer");

    fireEvent.click(toggle);
    expect(largeView.container.querySelectorAll(".insight-row")).toHaveLength(12);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Show all 15");
  });
});
