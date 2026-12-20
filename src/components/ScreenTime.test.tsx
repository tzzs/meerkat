// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenReport, ScreenRow } from "../lib/screenTime";
import { ScreenTime } from "./ScreenTime";

const api = vi.hoisted(() => ({
  report: vi.fn<(start: string, end: string) => Promise<ScreenReport>>(),
  configure: vi.fn(),
  status: vi.fn<() => Promise<ScreenReport["prefs"]>>(),
  clear: vi.fn(),
  openExtension: vi.fn(),
  lang: "en",
}));

vi.mock("../lib/screenTime", () => ({ screenTime: api }));
vi.mock("../lib/store", () => ({ useStore: () => ({ lang: api.lang }) }));

const hour = 3_600_000;
const day = "2024-03-31";
const rows: ScreenRow[] = [
  { date: day, hour: 9, app: "chrome.exe", site: "news.example", ms: hour / 2 },
  { date: day, hour: 10, app: "chrome.exe", site: "news.example", ms: hour / 2 },
  { date: day, hour: 11, app: "chrome.exe", site: "docs.example", ms: hour },
  { date: day, hour: 9, app: "editor.exe", site: null, ms: hour / 2 },
];

const settings = { enabled: true, paused: false, sites: true, retentionDays: 730 };
function report(overrides: Partial<ScreenReport> = {}): ScreenReport {
  return {
    prefs: { ...settings }, error: false, registered: true, connected: true,
    startedAt: new Date(2023, 10, 12).getTime(), rows, ...overrides,
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const show = async () => {
  const onBack = vi.fn();
  render(<ScreenTime onBack={onBack} />);
  await screen.findByRole("button", { name: "Data & privacy" });
  return onBack;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2024, 2, 31, 12));
  api.lang = "en";
  api.report.mockResolvedValue(report());
  api.status.mockRejectedValue(new Error("offline"));
  api.configure.mockResolvedValue(undefined);
  api.clear.mockResolvedValue(undefined);
  api.openExtension.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("Screen Time", () => {
  it("never opts in on load and enabling apps does not opt in to browsing", async () => {
    api.report.mockResolvedValue(report({
      startedAt: null, rows: [], registered: false, connected: false,
      prefs: { ...settings, enabled: false, sites: false },
    }));
    const back = await show();
    expect(api.configure).not.toHaveBeenCalled();
    expect(screen.getByText(/No browsing history/)).toBeTruthy();
    expect(screen.queryByText("editor.exe")).toBeNull();
    click("Start recording apps");
    expect(api.configure).toHaveBeenCalledWith({ ...settings, sites: false });
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(2));
    click("Back to tools");
    expect(back).toHaveBeenCalled();
  });

  it("requires separate browser consent and makes disconnected status visible", async () => {
    api.report.mockResolvedValue(report({ prefs: { ...settings, sites: false }, rows: [], registered: false, connected: false }));
    await show();
    click("Data & privacy");
    click("Enable websites");
    expect(api.configure).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("non-private");
    api.report.mockResolvedValue(report({ rows: [], connected: false }));
    click("Enable");
    expect(api.configure).toHaveBeenCalledWith(settings);
    await screen.findByText("Open extension folder");
    click("Open extension folder");
    expect(api.openExtension).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Extension disconnected" })).toBeTruthy();
    expect(screen.getByText(/No domains recorded/)).toBeTruthy();
  });

  it("counts each browser span once, ranks applications and domains, and searches domains independently", async () => {
    await show();
    expect(api.report).toHaveBeenCalledWith(day, "2024-04-01");
    expect(screen.getByText("2h 30m")).toBeTruthy();
    const apps = within(screen.getByRole("region", { name: "Apps" }));
    const sites = within(screen.getByRole("region", { name: "Websites" }));
    expect(apps.getAllByRole("listitem")[0].textContent).toBe("chrome.exe2h80%");
    expect(sites.getByText("news.example").closest("li")?.textContent).toBe("news.example1h40%");
    fireEvent.change(sites.getByRole("searchbox"), { target: { value: "NEWS" } });
    expect(sites.queryByText("docs.example")).toBeNull();
    expect(apps.getByText("editor.exe")).toBeTruthy();
    const selected = button("09:00 · 1h");
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(document.activeElement).toBe(button("10:00 · 30m"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(button("23:00 · No record"));
  });

  it("uses local calendar boundaries across DST, a leap month and adjacent years", async () => {
    api.report.mockResolvedValue(report({ rows: [] }));
    await show();
    fireEvent.click(screen.getByText("Week"));
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2024-03-25", "2024-04-01"));
    fireEvent.click(screen.getByText("Month"));
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2024-03-01", "2024-04-01"));
    click("Previous period");
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2024-02-01", "2024-03-01"));
    click("This month");
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2024-03-01", "2024-04-01"));
    fireEvent.click(screen.getByText("Year"));
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2024-01-01", "2025-01-01"));
    click("Previous period");
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith("2023-01-01", "2024-01-01"));
    click("Next period");
    await waitFor(() => expect(button("Next period").hasAttribute("disabled")).toBe(true));
  });

  it("creates an annual review from available days without filling missing days", async () => {
    await show();
    api.report.mockResolvedValue(report({ rows: [...rows, { ...rows[3], date: "2024-02-29", ms: hour * 3 }] }));
    fireEvent.click(screen.getByText("Year"));
    const recap = await screen.findByRole("region", { name: "Year in review" });
    expect(recap.textContent).toContain("February 29 · 3h");
    expect(recap.textContent).toContain("editor.exe");
    expect(recap.textContent).toContain("docs.example");
    expect(screen.getByText("2 days with records")).toBeTruthy();
    expect(screen.getByText("Per recorded day · 2h 45m")).toBeTruthy();
    expect(screen.getByText("5h 30m")).toBeTruthy();
  });

  it("pauses and resumes without losing the selected scope", async () => {
    await show();
    api.report.mockResolvedValue(report({ prefs: { ...settings, paused: true } }));
    click("Pause");
    expect(api.configure).toHaveBeenCalledWith({ ...settings, paused: true });
    await screen.findByText("Resume");
    expect(screen.getByText("editor.exe")).toBeTruthy();
    click("Resume");
    expect(api.configure).toHaveBeenLastCalledWith(settings);
  });

  it("locks edits through the post-write readback so later edits preserve pause and site consent", async () => {
    await show();
    click("Data & privacy");
    let read!: (value: ScreenReport) => void;
    api.report.mockReturnValueOnce(new Promise(done => { read = done; }));
    click("Pause");
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(2));
    expect(button("Turn off websites").hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("combobox", { name: "Retention" }).hasAttribute("disabled")).toBe(true);
    click("Turn off websites");
    expect(api.configure).toHaveBeenCalledTimes(1);

    const paused = { ...settings, paused: true };
    await act(async () => { read(report({ prefs: paused })); });
    api.report.mockReturnValueOnce(new Promise(done => { read = done; }));
    click("Turn off websites");
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(3));
    expect(api.configure).toHaveBeenLastCalledWith({ ...paused, sites: false });
    expect(button("Resume").hasAttribute("disabled")).toBe(true);
    await act(async () => { read(report({ prefs: { ...paused, sites: false } })); });
    click("Resume");
    expect(api.configure).toHaveBeenLastCalledWith({ ...settings, sites: false });
  });

  it("keeps recording controls available when a year exceeds the report cap and resets to today", async () => {
    await show();
    api.report.mockRejectedValue(new Error("cap"));
    api.status.mockResolvedValue(settings);
    fireEvent.click(screen.getByText("Year"));
    expect((await screen.findByRole("alert")).textContent).toContain("report is unavailable");
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Status unknown").getAttribute("data-live")).toBe("false");
    expect(screen.queryByText("Recording")).toBeNull();
    expect(screen.queryByText("news.example")).toBeNull();
    expect(screen.queryByText("editor.exe")).toBeNull();
    expect(screen.queryByText("Extension connected")).toBeNull();
    api.status.mockResolvedValue({ ...settings, paused: true });
    click("Pause");
    expect(api.configure).toHaveBeenCalledWith({ ...settings, paused: true });
    await screen.findByText("Resume");
    click("Data & privacy");
    click("Clear all records");
    click("Delete");
    expect(api.clear).toHaveBeenCalledWith(false);
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(3));
    expect(screen.queryByText("news.example")).toBeNull();
    api.report.mockResolvedValue(report({ rows: [], prefs: { ...settings, paused: true } }));
    click("Today");
    await screen.findByText("No activity recorded for this period.");
    expect(api.report).toHaveBeenLastCalledWith(day, "2024-04-01");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("news.example")).toBeNull();
  });

  it("never clears until confirmed, then ignores a late response containing old domains", async () => {
    await show();
    click("Data & privacy");
    click("Clear website records");
    expect(screen.getByRole("dialog").textContent).toContain("Browser app totals");
    click("Cancel");
    expect(api.clear).not.toHaveBeenCalled();
    let resolve!: (value: ScreenReport) => void;
    api.report.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fireEvent.click(screen.getByText("Month"));
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(2));
    click("Clear all records");
    expect(api.clear).not.toHaveBeenCalled();
    api.report.mockResolvedValue(report({ rows: [] }));
    click("Delete");
    expect(api.clear).toHaveBeenCalledWith(false);
    await screen.findByText("No activity recorded for this period.");
    await act(async () => { resolve(report()); });
    expect(screen.queryByText("news.example")).toBeNull();
    expect(screen.queryByText("editor.exe")).toBeNull();
    click("Clear website records");
    click("Delete");
    expect(api.clear).toHaveBeenLastCalledWith(true);
  });

  it("requires confirmation before shortening the retention period", async () => {
    await show();
    click("Data & privacy");
    const retention = screen.getByRole("combobox", { name: "Retention" });
    fireEvent.keyDown(retention, { key: "Enter" });
    const choice = await screen.findByRole("option", { name: "30 days" });
    fireEvent.keyDown(choice, { key: "Enter" });
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("30 days");
    expect(api.configure).not.toHaveBeenCalled();
    click("Delete");
    expect(api.configure).toHaveBeenCalledWith({ ...settings, retentionDays: 30 });
  });

  it("offers bounded ranking pages with search across the entire period", async () => {
    api.report.mockResolvedValue(report({
      rows: Array.from({ length: 40 }, (_, i) => ({
        ...rows[0], site: `site${i}.example`, ms: 1000 * (40 - i),
      })),
    }));
    await show();
    const sites = within(screen.getByRole("region", { name: "Websites" }));
    expect(sites.getAllByRole("listitem").length).toBe(6);
    click("Next page · Websites");
    expect(sites.getByText("site6.example")).toBeTruthy();
    expect(sites.queryByText("site0.example")).toBeNull();
    fireEvent.change(sites.getByRole("searchbox"), { target: { value: "site39.example" } });
    expect(sites.getAllByRole("listitem").length).toBe(1);
    expect(sites.getByText("site39.example")).toBeTruthy();
  });

  it("shows a recoverable error rather than treating failure as a measured zero", async () => {
    api.report.mockRejectedValueOnce(new Error("offline"));
    api.report.mockResolvedValue(report({ rows: [{ ...rows[3], ms: 350 }] }));
    render(<ScreenTime onBack={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("unknown");
    click("Retry");
    expect(await screen.findByText("editor.exe")).toBeTruthy();
    expect(screen.getAllByText("<1s").length).toBeGreaterThan(0);
  });

  it("provides localized controls and never reports a connected extension when the host is unavailable", async () => {
    api.lang = "zh-Hans";
    api.report.mockResolvedValue(report({ registered: false, error: true, rows: [] }));
    render(<ScreenTime onBack={() => {}} />);
    expect(await screen.findByText("记录异常")).toBeTruthy();
    expect(button("浏览器连接组件不可用")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "屏幕时间" })).toBeTruthy();
    expect(button("暂停记录")).toBeTruthy();
    expect(button("数据与隐私")).toBeTruthy();
  });
});
