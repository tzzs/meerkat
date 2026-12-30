// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenReport, ScreenRow } from "../lib/screenTime";
import { ScreenTime } from "./ScreenTime";
import { exactUsage } from "./AppCloud";
import { UsageCalendar } from "./UsageCalendar";
import { cacheAppIcon } from "../lib/cachedAppIcons";
import { ipc } from "../lib/ipc";
import { duration } from "../lib/screenUsage";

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
  render(<ScreenTime />);
  await screen.findByRole("button", { name: "Data & privacy" });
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
  it("reuses a matching local PNG across both views and falls back on decode failure", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    api.report.mockResolvedValue(report({ rows: [
      { ...rows[3], app: "local-editor.exe", displayName: "Local Editor", ms: 119999 },
    ] }));
    await show();
    expect(document.querySelector(".st-apps .st-letter")).toBeTruthy();
    act(() => cacheAppIcon("local", "C:\\Demo\\Local-Editor.exe", 32, { status: "ok", dataUrl: png }));
    expect(document.querySelector(".st-apps img")?.getAttribute("src")).toBe(png);
    expect(document.querySelector(".st-apps strong")?.textContent).toBe("1m 59s");
    click("App cloud");
    const mark = button("Local Editor · 1m 59s");
    expect(mark.querySelector("img")?.getAttribute("src")).toBe(png);
    fireEvent.error(mark.querySelector("img")!);
    expect(mark.querySelector(".st-letter")?.getAttribute("data-initial")).toBe("L");
    expect(mark.querySelector("img")).toBeNull();
  });

  it("defaults to an icon ranking and keeps website ranking and queries independent of cloud selection", async () => {
    await show();
    const apps = within(screen.getByRole("region", { name: "Apps" }));
    const sites = within(screen.getByRole("region", { name: "Websites" }));
    expect(button("Ranking").getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll(".st-apps .st-letter")).toHaveLength(2);
    expect(document.querySelector(".st-domains .st-mark")).toBeNull();
    const search = sites.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "news" } });
    click("App cloud");
    expect(apps.queryByRole("list")).toBeNull();
    const chrome = button("Google Chrome · 2h");
    const editor = button("Editor · 30m");
    expect(parseFloat(chrome.style.width)).toBeGreaterThan(parseFloat(editor.style.width));
    fireEvent.click(editor);
    expect(apps.getByRole("status").textContent).toBe("Editor30m");
    fireEvent.keyDown(editor, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(chrome);
    expect(apps.getByRole("status").textContent).toBe("Google Chrome2h");
    expect(sites.getByRole("searchbox")).toBe(search);
    expect(sites.getAllByRole("listitem")).toHaveLength(1);
    expect(api.report).toHaveBeenCalledOnce();
    expect(api.configure).not.toHaveBeenCalled();
  });

  it("limits the cloud to eight apps, distinguishes duplicates, and restores the complete searchable ranking", async () => {
    const long = "Project ".repeat(32) + "Editor";
    api.report.mockResolvedValue(report({
      rows: Array.from({ length: 250 }, (_, i) => ({
        date: day, hour: 10, site: null, app: "demo" + i + ".exe", ms: 250000 - i * 1000,
        displayName: i < 2 ? "Studio" : i === 2 ? long : "App " + i,
      })),
    }));
    await show();
    const apps = within(screen.getByRole("region", { name: "Apps" }));
    fireEvent.change(apps.getByRole("searchbox"), { target: { value: "demo249.exe" } });
    click("App cloud");
    expect(document.querySelectorAll(".st-orbit button")).toHaveLength(8);
    expect(button("Studio (demo0.exe) · 4m 10s")).toBeTruthy();
    click("Studio (demo1.exe) · 4m 9s");
    expect(apps.getByRole("status").textContent).toBe("Studio (demo1.exe)4m 9s");
    click(long + " · 4m 8s");
    expect(apps.getByRole("status").textContent).toBe(long + "4m 8s");
    click("View all apps (250)");
    await waitFor(() => expect(document.activeElement).toBe(apps.getByRole("searchbox")));
    expect(apps.getAllByRole("listitem")).toHaveLength(6);
    expect(apps.getByText("1–6 / 250")).toBeTruthy();
    fireEvent.change(apps.getByRole("searchbox"), { target: { value: "demo249.exe" } });
    expect(apps.getByText("App 249")).toBeTruthy();
    expect(apps.getByText("1s")).toBeTruthy();
  });

  it("refreshes the cloud across day, week, month and year without stale selection or invented empty values", async () => {
    await show();
    click("App cloud");
    click("Editor · 30m");
    for (const [i, period] of ["Week", "Month", "Year", "Day"].entries()) {
      api.report.mockResolvedValue(report({ rows: [{ ...rows[3], displayName: period + " app", ms: (i + 1) * 1000 + 250 }] }));
      fireEvent.click(screen.getByText(period));
      const name = period + " app · " + (i + 1) + "s";
      expect((await screen.findByRole("button", { name })).getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelectorAll(".st-orbit button")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Editor · 30m" })).toBeNull();
    }
    api.report.mockResolvedValue(report({ rows: [{ ...rows[3], ms: 0 }] }));
    fireEvent.click(screen.getByText("Month"));
    await waitFor(() => expect(document.querySelector(".st-main")?.getAttribute("aria-busy")).toBe("false"));
    expect(screen.getByText("No app activity recorded.")).toBeTruthy();
    expect(document.querySelector(".st-orbit")).toBeNull();
    expect(document.querySelector(".st-apps .st-mark")).toBeNull();
    click("Ranking");
    expect(screen.getByRole("searchbox", { name: "Search apps" })).toBeTruthy();
  });

  it("removes the previous chart and calendar across repeated range changes", async () => {
    await show();
    for (const [label, count] of [["Year", 366], ["Month", 31], ["Day", 0], ["Month", 31], ["Year", 366]] as const) {
      fireEvent.click(screen.getByText(label));
      await waitFor(() => expect(document.querySelectorAll(".uc-cell")).toHaveLength(count));
      expect(document.querySelectorAll(".st-hero")).toHaveLength(1);
      expect(document.querySelector(".st-hero-" + label.toLowerCase())).toBeTruthy();
    }
  });

  it("never opts in on load and enabling apps does not opt in to browsing", async () => {
    api.report.mockResolvedValue(report({
      startedAt: null, rows: [], registered: false, connected: false,
      prefs: { ...settings, enabled: false, sites: false },
    }));
    await show();
    expect(api.configure).not.toHaveBeenCalled();
    expect(screen.getByText(/No browsing history/)).toBeTruthy();
    expect(screen.queryByText("Editor")).toBeNull();
    click("Start recording apps");
    expect(api.configure).toHaveBeenCalledWith({ ...settings, sites: false });
    await waitFor(() => expect(api.report).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Back to tools")).toBeNull();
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
    expect(apps.getAllByRole("listitem")[0].textContent).toBe("Google Chrome2h80%");
    expect(sites.getByText("news.example").closest("li")?.textContent).toBe("news.example1h40%");
    fireEvent.change(sites.getByRole("searchbox"), { target: { value: "NEWS" } });
    expect(sites.queryByText("docs.example")).toBeNull();
    expect(apps.getByText("Editor")).toBeTruthy();
    const selected = button("09:00 · 1h");
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(document.activeElement).toBe(button("10:00 · 30m"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(button("23:00 · No record"));
  });

  it("keeps executable keys searchable and distinguishes apps with the same Windows display name", async () => {
    api.report.mockResolvedValue(report({ rows: [
      { ...rows[0], displayName: "Custom Chromium" },
      { ...rows[3], displayName: "Text Studio" },
      { ...rows[3], app: "second.exe", displayName: "Text Studio" },
    ] }));
    await show();
    const apps = within(screen.getByRole("region", { name: "Apps" }));
    expect(apps.getByText("Text Studio (editor.exe)")).toBeTruthy();
    expect(apps.getByText("Text Studio (second.exe)")).toBeTruthy();
    for (const value of ["CHROME.exe", "custom chromium"]) {
      fireEvent.change(apps.getByRole("searchbox"), { target: { value } });
      expect(apps.getAllByRole("listitem")).toHaveLength(1);
      expect(apps.getByText("Custom Chromium").title).toBe("chrome.exe");
    }
  });

  it("opens a calendar day and restores the exact month, date and focus", async () => {
    await show();
    fireEvent.click(screen.getByText("Month"));
    const cell = await screen.findByRole("button", { name: /Mar 31, 2024.*2h 30m/ });
    fireEvent.click(cell);
    expect(await screen.findByText("Back to month")).toBeTruthy();
    await waitFor(() => expect(api.report).toHaveBeenLastCalledWith(day, "2024-04-01"));
    click("Back to month");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-day")).toBe("30"));
    expect(api.report).toHaveBeenLastCalledWith("2024-03-01", "2024-04-01");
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
    expect(recap.textContent).toContain("Editor");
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
    expect(screen.getByText("Editor")).toBeTruthy();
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
    expect(screen.queryByText("Editor")).toBeNull();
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
    expect(screen.queryByText("Editor")).toBeNull();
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
    render(<ScreenTime />);
    expect((await screen.findByRole("alert")).textContent).toContain("unknown");
    click("Retry");
    expect(await screen.findByText("Editor")).toBeTruthy();
    expect(screen.getAllByText("<1s").length).toBeGreaterThan(0);
  });

  it("provides localized controls and never reports a connected extension when the host is unavailable", async () => {
    api.lang = "zh-Hans";
    api.report.mockResolvedValue(report({ registered: false, error: true, rows: [] }));
    render(<ScreenTime />);
    expect(await screen.findByText("记录异常")).toBeTruthy();
    expect(button("浏览器连接组件不可用")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "屏幕时间" })).toBeTruthy();
    expect(button("暂停记录")).toBeTruthy();
    expect(button("数据与隐私")).toBeTruthy();
  });

  it("formats duration and exactUsage cleanly without fractional millisecond decimals or NaN", () => {
    expect(duration(0, false)).toBe("0s");
    expect(duration(0, true)).toBe("0 秒");
    expect(duration(-500, false)).toBe("0s");
    expect(duration(NaN, false)).toBe("0s");
    expect(duration(Infinity, true)).toBe("0 秒");
    expect(duration(0.5, false)).toBe("<1s");
    expect(duration(999.9, true)).toBe("不到 1 秒");
    expect(duration(59999, false)).toBe("59s");
    expect(duration(3605123, false)).toBe("1h");
    expect(duration(3605123, true)).toBe("1 小时");

    expect(exactUsage(0, false)).toBe("0s");
    expect(exactUsage(0, true)).toBe("0 秒");
    expect(exactUsage(-100, true)).toBe("0 秒");
    expect(exactUsage(NaN, false)).toBe("0s");
    expect(exactUsage(Infinity, false)).toBe("0s");
    expect(exactUsage(0.5, false)).toBe("<1s");
    expect(exactUsage(999.9, true)).toBe("不到 1 秒");
    expect(exactUsage(59999, false)).toBe("59s");
    expect(exactUsage(3605123, false)).toBe("1h 5s");
    expect(exactUsage(3605123, true)).toBe("1 小时 5 秒");
  });

  it("renders closed-app icons via appIconByName, falls back on decode error, and omits fractional decimals", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const prevEnabled = ipc.enabled;
    ipc.enabled = true;
    const iconSpy = vi.spyOn(ipc, "appIconByName").mockResolvedValue({ status: "ok", dataUrl: png });

    try {
      api.report.mockResolvedValue(report({
        rows: [
          { date: day, hour: 9, app: "closed-app.exe", displayName: "Closed App", site: null, ms: 3605123 },
          { date: day, hour: 10, app: "tiny-app.exe", displayName: "Tiny App", site: "sub.example", ms: 350.75 },
        ],
      }));
      await show();

      await waitFor(() => expect(iconSpy).toHaveBeenCalledWith("closed-app.exe", expect.any(Number)));
      await waitFor(() => {
        const img = document.querySelector(".st-apps img");
        expect(img?.getAttribute("src")).toBe(png);
      });

      const appsRegion = screen.getByRole("region", { name: "Apps" });
      const apps = within(appsRegion);
      expect(apps.getByText("1h 5s")).toBeTruthy();
      expect(apps.getByText("<1s")).toBeTruthy();
      expect(appsRegion.textContent).not.toMatch(/\d+\.\d+/);
      expect(document.body.textContent).not.toMatch(/\d+\.\d+/);

      // Simulate image decode error on Ranking AppMark -> monogram fallback
      const firstImg = document.querySelector(".st-apps img")!;
      fireEvent.error(firstImg);
      expect(document.querySelector(".st-apps .st-letter")?.getAttribute("data-initial")).toBe("C");

      click("App cloud");
      expect(button("Closed App · 1h 5s")).toBeTruthy();
      expect(button("Tiny App · <1s")).toBeTruthy();
    } finally {
      ipc.enabled = prevEnabled;
      iconSpy.mockRestore();
    }
  });

  it("guards NaN, Infinity, and negative durations in UsageCalendar without emitting NaN attributes or warnings", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const badDays: [string, number][] = [
      ["2024-03-01", NaN],
      ["2024-03-02", Infinity],
      ["2024-03-03", -500],
      ["2024-03-04", 0],
    ];

    const enView = render(
      <UsageCalendar period="month" start="2024-03-01" today="2024-03-31" days={badDays} zh={false} onDay={() => {}} />,
    );
    for (const dayIdx of ["0", "1", "2", "3"]) {
      const cell = enView.container.querySelector(`[data-day="${dayIdx}"]`);
      expect(cell?.getAttribute("data-level")).toBe("0");
      expect(cell?.getAttribute("aria-label")).toContain("No record");
      expect(cell?.getAttribute("aria-disabled")).toBe("true");
    }
    expect(enView.container.innerHTML).not.toContain("NaN");
    enView.unmount();

    const zhView = render(
      <UsageCalendar period="month" start="2024-03-01" today="2024-03-31" days={badDays} zh={true} onDay={() => {}} />,
    );
    for (const dayIdx of ["0", "1", "2", "3"]) {
      const cell = zhView.container.querySelector(`[data-day="${dayIdx}"]`);
      expect(cell?.getAttribute("data-level")).toBe("0");
      expect(cell?.getAttribute("aria-label")).toContain("无记录");
    }
    expect(zhView.container.innerHTML).not.toContain("NaN");
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
