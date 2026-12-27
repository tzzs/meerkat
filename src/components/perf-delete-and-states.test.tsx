// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import type {
  AppInfo,
  PerfSessionSummary,
  PerfStatus,
  ProcessRow,
  Settings,
  Snapshot,
} from "../lib/types";

const mockIpc = vi.hoisted(() => ({
  enabled: true,
  snapshot: vi.fn(),
  settingsGet: vi.fn(),
  settingsSave: vi.fn(),
  perfStatus: vi.fn(),
  perfSessions: vi.fn(),
  perfSessionsOutcome: vi.fn(),
  perfReportOutcome: vi.fn(),
  perfDelete: vi.fn(),
  perfStart: vi.fn(),
  perfStop: vi.fn(),
  appSeriesOutcome: vi.fn(),
  appProcessesOutcome: vi.fn(),
  appIcon: vi.fn(),
  wslMemory: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  ipc: mockIpc,
  listenMetrics: vi.fn(async () => () => {}),
  listenEvent: vi.fn(async () => () => {}),
  listenNavigate: vi.fn(async () => () => {}),
}));

import { StoreProvider, fallbackSettings, useStore } from "../lib/store";
import { TooltipProvider } from "./ui/tooltip";
import { Toaster } from "./ui";
import { PerfTab } from "./perf";
import { AppDetailSheet } from "./app-detail";

const APP_KEY = "c:\\dev\\node.exe";

const SESSION: PerfSessionSummary = {
  id: "session-1",
  targetName: "Chrome",
  mode: "foreground",
  startedAtMs: Date.now() - 60_000,
  endedAtMs: Date.now(),
  sampleCount: 42,
  verdict: "healthy",
};

const IDLE_STATUS: PerfStatus = {
  active: false,
  sessionId: null,
  targetName: "",
  mode: "foreground",
  currentAppKey: null,
  sampleCount: 0,
  startedAtMs: null,
  latest: null,
};

function makeApp(overrides: Partial<AppInfo> = {}): AppInfo {
  return {
    key: APP_KEY,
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
      historyUpload: [500_000, 1_000_000],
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
  return { ...fallbackSettings, language: "en", theme: "dark", ...overrides };
}

function makeProcess(overrides: Partial<ProcessRow> = {}): ProcessRow {
  return {
    pid: 4242,
    parentPid: null,
    name: "node.exe",
    exePath: "C:\\dev\\node.exe",
    commandLine: ["node", "server.js"],
    cpuPercent: 4,
    memoryBytes: 128 * 1000 * 1000,
    privateBytes: 64 * 1000 * 1000,
    readBytesTotal: 1_000,
    writeBytesTotal: 2_000,
    threads: 9,
    handles: 40,
    startedAtMs: Date.now() - 60_000,
    canQuit: true,
    ...overrides,
  };
}

function renderWithProviders(ui: ReactNode) {
  return render(
    <TooltipProvider>
      <StoreProvider>
        {ui}
        <Toaster />
      </StoreProvider>
    </TooltipProvider>,
  );
}

/** The detail sheet is opened through the store, so the sheet itself has to be driven. */
function DetailHarness({ appKey }: { appKey: string }) {
  const { openDetail } = useStore();
  useEffect(() => {
    openDetail(appKey);
  }, [appKey, openDetail]);
  return <AppDetailSheet />;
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
  mockIpc.snapshot.mockResolvedValue(makeSnapshot());
  mockIpc.settingsGet.mockResolvedValue(makeSettings());
  mockIpc.perfStatus.mockResolvedValue(IDLE_STATUS);
  mockIpc.perfSessions.mockResolvedValue([SESSION]);
  mockIpc.perfSessionsOutcome.mockResolvedValue({ status: "value", value: [SESSION] });
  mockIpc.perfReportOutcome.mockResolvedValue({ status: "value", value: null });
  mockIpc.perfDelete.mockResolvedValue(null);
  mockIpc.perfStart.mockResolvedValue(null);
  mockIpc.perfStop.mockResolvedValue({ ok: true, value: null });
  mockIpc.appSeriesOutcome.mockResolvedValue({ status: "value", value: [] });
  mockIpc.appProcessesOutcome.mockResolvedValue({ status: "value", value: [makeProcess()] });
  mockIpc.appIcon.mockResolvedValue({ status: "unsupported" });
  mockIpc.wslMemory.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the performance tab's destructive action", () => {
  it("asks before it deletes a session, and deletes only once the answer is yes", async () => {
    renderWithProviders(<PerfTab />);

    const deleteButton = await screen.findByRole("button", { name: "Delete session" });
    fireEvent.click(deleteButton);

    // The confirmation is up and nothing has been deleted yet.
    const dialog = await screen.findByRole("dialog", { name: "Delete this session?" });
    expect(within(dialog).getByText("Delete this session?")).toBeTruthy();
    expect(mockIpc.perfDelete).not.toHaveBeenCalled();

    // Cancelling leaves the session where it was.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockIpc.perfDelete).not.toHaveBeenCalled();

    // Asking again and answering yes deletes it.
    fireEvent.click(deleteButton);
    const again = await screen.findByRole("dialog", { name: "Delete this session?" });
    fireEvent.click(within(again).getByRole("button", { name: "Delete this session" }));
    await waitFor(() => expect(mockIpc.perfDelete).toHaveBeenCalledWith("session-1"));
  });

  it("says so when the delete is refused, rather than leaving the row as if it had gone", async () => {
    mockIpc.perfDelete.mockResolvedValue("the file is locked");
    renderWithProviders(<PerfTab />);

    const deleteButton = await screen.findByRole("button", { name: "Delete session" });
    fireEvent.click(deleteButton);
    const dialog = await screen.findByRole("dialog", { name: "Delete this session?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete this session" }));

    const notice = await screen.findByText(/Meerkat could not delete that session/);
    expect(notice.textContent).toContain("the file is locked");
  });
});

describe("a read that has not answered yet", () => {
  it("is a loading state, not an empty table", async () => {
    mockIpc.perfSessionsOutcome.mockImplementation(() => new Promise(() => {}));
    renderWithProviders(<PerfTab />);

    await screen.findByText("Loading…");
    expect(screen.queryByText("No session has been recorded yet.")).toBeNull();
  });

  it("is an error, not an empty table, when the read is refused", async () => {
    mockIpc.perfSessionsOutcome.mockResolvedValue({ status: "error", error: "the disk is full" });
    renderWithProviders(<PerfTab />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("the disk is full");
    expect(screen.queryByText("No session has been recorded yet.")).toBeNull();
  });

  it("is an error, not an empty table, when there is no backend to ask", async () => {
    mockIpc.perfSessionsOutcome.mockResolvedValue({ status: "disconnected" });
    renderWithProviders(<PerfTab />);

    await screen.findByText("Meerkat's backend is not answering.");
    expect(screen.queryByText("No session has been recorded yet.")).toBeNull();
  });
});

describe("the process list of the app detail sheet", () => {
  it("shows the end-process control instead of one that is invisible but still takes clicks", async () => {
    renderWithProviders(<DetailHarness appKey={APP_KEY} />);

    const endButton = (await screen.findByRole("button", { name: "End process 4242" })) as HTMLButtonElement;
    // `.row-quit` hides itself until the row it sits in is hovered, and this row is not a
    // `.row`, so the control was drawn at zero opacity while still taking clicks.
    expect(endButton.className).not.toContain("row-quit");
    expect(endButton.className).not.toContain("opacity-0");
    // A real button, with the shared focus ring: the keyboard reaches it and it says so.
    expect(endButton.tagName).toBe("BUTTON");
    expect(endButton.disabled).toBe(false);
    expect(endButton.className).toContain("focus-visible:ring-2");

    fireEvent.click(endButton);
    // The sheet is a dialog too, so the confirmation is picked out by its name.
    await screen.findByRole("dialog", { name: "End process node.exe (4242)?" });
  });
});
