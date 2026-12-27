// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Settings, Snapshot } from "../lib/types";

const mockIpc = vi.hoisted(() => ({
  enabled: true,
  snapshot: vi.fn<() => Promise<Snapshot | null>>(),
  settingsGet: vi.fn<() => Promise<Settings | null>>(),
  settingsSave: vi.fn(),
  dailyTotals: vi.fn(),
  appIcon: vi.fn(),
  rules: vi.fn(),
  mcpCommand: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  ipc: mockIpc,
  listenMetrics: vi.fn(async () => () => {}),
  listenEvent: vi.fn(async () => () => {}),
  listenNavigate: vi.fn(async () => () => {}),
}));

import { StoreProvider, fallbackSettings } from "../lib/store";
import { TooltipProvider } from "./ui/tooltip";
import { SettingsPages, openOnLabel } from "./settings";
import { makeT } from "../i18n";

const t = makeT("en");

/**
 * The window's monitoring strip is the eight monitoring tabs; Sound, Bluetooth and Performance
 * are pages of the Tools section. The settings page has to say so, or the user is offered a
 * tab of the strip that the strip does not have.
 */
const MONITOR_TABS = ["Overview", "History", "CPU", "Memory", "Disk", "Network", "GPU", "Battery"];
const TOOL_PAGES = ["Sound", "Bluetooth", "Performance"];

function makeSettings(): Settings {
  return { ...fallbackSettings, language: "en", theme: "dark" };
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
  mockIpc.snapshot.mockResolvedValue(null);
  mockIpc.settingsGet.mockResolvedValue(makeSettings());
  mockIpc.dailyTotals.mockResolvedValue([]);
  mockIpc.appIcon.mockResolvedValue({ status: "unsupported" });
  mockIpc.rules.mockResolvedValue([]);
  mockIpc.mcpCommand.mockResolvedValue("");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the Layout page", () => {
  it("lists the monitoring tabs, and the pages of the Tools section after them", async () => {
    renderWithProviders(<SettingsPages page="layout" setPage={() => {}} />);

    const windowTabs = await screen.findByText("Monitoring tabs and sections");
    const list = windowTabs.parentElement!;

    // Every row of the list: the monitoring tabs first, then the pages of the Tools section.
    const rows = Array.from(list.querySelectorAll(".tab-config > .tray-row"));
    const names = rows.map((row) => row.querySelector(".tray-name")?.textContent);
    expect(names).toEqual([...MONITOR_TABS, ...TOOL_PAGES]);

    // A page of the Tools section cannot be hidden or moved on its own: the monitoring strip
    // has no such tab, so those controls would do nothing. It keeps its sections, which do
    // work.
    for (const page of rows.slice(MONITOR_TABS.length)) {
      const row = page.closest(".tab-config")!;
      expect(row.querySelector('input[type="checkbox"]')).toBeNull();
      expect(row.querySelector(".tray-expand")).not.toBeNull();
      // No move buttons: a page of the Tools section is not in the strip's order.
      expect(page.textContent).not.toContain("↑");
      expect(page.textContent).not.toContain("↓");
    }
  });

  it("keeps a page's sections reachable", async () => {
    renderWithProviders(<SettingsPages page="layout" setPage={() => {}} />);

    const windowTabs = await screen.findByText("Monitoring tabs and sections");
    const list = windowTabs.parentElement!;

    // Every page has sections, and each one has its own list behind an expander.
    const expanders = Array.from(list.querySelectorAll<HTMLElement>(".tab-config .tray-expand"));
    expect(expanders.length).toBeGreaterThanOrEqual(TOOL_PAGES.length);

    // Opening the Sound page's list shows its sections, and they are the Sound page's own.
    const soundRow = Array.from(list.querySelectorAll<HTMLElement>(".tab-config")).find((row) =>
      row.querySelector(".tray-name")?.textContent === "Sound",
    )!;
    fireEvent.click(within(soundRow).getByRole("button", { name: /Sections/i }));
    const sections = await within(soundRow).findAllByText("Output devices");
    expect(sections.length).toBeGreaterThan(0);
  });

  it("names the pages of the Tools section after Tools in the list of pages to open", async () => {
    // The window opens on a page. A page of the Tools section is not one of the monitoring
    // tabs, so the list says where it lives instead of offering it as a monitoring tab.
    expect(openOnLabel("sound", "battery", t)).toBe("Tools · Sound");
    expect(openOnLabel("bluetooth", "battery", t)).toBe("Tools · Bluetooth");
    expect(openOnLabel("perf", "battery", t)).toBe("Tools · Performance");
    expect(openOnLabel("overview", "battery", t)).toBe("Overview");
    expect(openOnLabel("cpu", "battery", t)).toBe("CPU");
    // The power tab is called after the hardware it can show.
    expect(openOnLabel("battery", "thermal", t)).toBe("Temperature and fans");
    expect(openOnLabel("battery", "battery", t)).toBe("Battery");
  });
});
