// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageCalendar } from "./UsageCalendar";

afterEach(cleanup);

const hour = 3_600_000;
const base = {
  start: "2024-02-01",
  today: "2024-02-28",
  days: [["2024-02-28", hour * 4], ["2024-02-01", hour / 2]] as [string, number][],
  zh: false,
};
const cells = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".uc-cell"));
const tabStop = () => cells().filter(button => button.tabIndex === 0);
const focus = (button: HTMLButtonElement) => act(() => { button.focus(); });
function press(key: string) {
  fireEvent.keyDown(document.activeElement!, { key });
  return document.activeElement;
}

describe("UsageCalendar", () => {
  it("uses a Monday-first local calendar, counts leap day and separates future and missing records", () => {
    const open = vi.fn();
    render(<UsageCalendar {...base} period="month" onDay={open} />);
    const buttons = cells();
    expect(buttons).toHaveLength(29);
    expect(buttons[0].style.gridColumn).toBe("4");
    expect(buttons[0].getAttribute("aria-label")).toContain("Feb 1, 2024 · 30m");
    expect(buttons[1].getAttribute("aria-label")).toContain("No record");
    expect(buttons[27].getAttribute("aria-current")).toBe("date");
    expect(buttons[28].getAttribute("aria-label")).toContain("Future");
    fireEvent.click(buttons[1]);
    fireEvent.click(buttons[28]);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(buttons[27]);
    expect(open).toHaveBeenCalledWith(base.today);
  });

  it("keeps fixed two-hour thresholds and ignores out-of-range or future readings", () => {
    const days: [string, number][] = [1, 2 * hour - 1, 2 * hour, 4 * hour, 6 * hour, 8 * hour, 12 * hour]
      .map((ms, i) => ["2024-02-0" + (i + 1), ms]);
    days.push(["2024-02-29", hour], ["2024-01-31", hour]);
    render(<UsageCalendar {...base} days={days} zh period="month" onDay={vi.fn()} />);
    expect(cells().slice(0, 8).map(b => b.dataset.level)).toEqual(["1", "1", "2", "3", "4", "5", "5", "0"]);
    expect(cells()[28].dataset.level).toBe("future");
    expect(cells()[0].getAttribute("aria-label")).toContain("不到 1 秒");
    expect(screen.getByText("≥8 小时")).toBeTruthy();
    fireEvent.mouseEnter(cells()[3]);
    expect(document.querySelector(".uc-heading strong")?.textContent).toContain("4 小时");
  });

  it("roves by day and week in a month and restores the current date when data is empty", () => {
    render(<UsageCalendar {...base} days={[]} period="month" onDay={vi.fn()} />);
    const buttons = cells();
    expect(tabStop()).toEqual([buttons[27]]);
    focus(buttons[27]);
    expect(press("ArrowUp")).toBe(buttons[20]);
    expect(press("ArrowLeft")).toBe(buttons[19]);
    expect(press("ArrowRight")).toBe(buttons[20]);
    expect(press("ArrowDown")).toBe(buttons[27]);
    expect(press("Home")).toBe(buttons[0]);
    expect(press("ArrowUp")).toBe(buttons[0]);
    expect(press("End")).toBe(buttons[28]);
    expect(tabStop()).toEqual([buttons[28]]);
  });

  it("includes every date exactly once, including a leap year spanning 54 partial or full weeks", () => {
    const open = vi.fn();
    const { rerender } = render(<UsageCalendar {...base} period="year" start="2012-01-01" onDay={open} />);
    const buttons = cells();
    expect(buttons).toHaveLength(366);
    expect(new Set(buttons.map(b => b.getAttribute("aria-label"))).size).toBe(366);
    expect(buttons[0].style.gridRow).toBe("8");
    expect(buttons[365].style.gridRow).toBe("2");
    expect(buttons[59].getAttribute("aria-label")).toContain("Feb 29, 2012");
    expect(buttons[365].getAttribute("aria-label")).toContain("Dec 31, 2012");
    rerender(<UsageCalendar {...base} period="year" start="2023-01-01" onDay={open} />);
    expect(cells()).toHaveLength(365);
    expect(cells()[59].getAttribute("aria-label")).toContain("Mar 1, 2023");
  });

  it("moves across wrapped quarters with the keyboard and opens the exact day", () => {
    const open = vi.fn();
    const days: [string, number][] = [["2024-03-31", hour], ["2024-04-01", 3 * hour]];
    render(<UsageCalendar {...base} period="year" start="2024-01-01" today="2024-04-30" days={days} onDay={open} />);
    const buttons = cells();
    expect(buttons[90].parentElement).not.toBe(buttons[91].parentElement);
    expect(tabStop()).toEqual([buttons[91]]);
    focus(buttons[91]);
    expect(press("ArrowUp")).toBe(buttons[90]);
    expect(press("ArrowLeft")).toBe(buttons[83]);
    expect(press("ArrowRight")).toBe(buttons[90]);
    expect(press("ArrowDown")).toBe(buttons[91]);
    expect(tabStop()).toEqual([buttons[91]]);
    fireEvent.click(buttons[91]);
    expect(open).toHaveBeenCalledWith("2024-04-01");
  });
});
