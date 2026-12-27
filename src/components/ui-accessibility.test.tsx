// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Chart, Meter } from "./ui";
import { ToggleChip, ToggleGroup } from "./ui/toggle-group";

// Vitest does not clean up between tests on its own, and one chart left on the page is one
// chart too many for a query that asks for "the" chart.
afterEach(cleanup);

/**
 * The chart's height used to be written into the viewBox and nowhere else, so the stylesheet
 * decided how tall every curve was and the height each caller asked for was ignored.
 */
describe("Chart", () => {
  it("is as tall as it was asked to be", () => {
    const { container } = render(<Chart values={[1, 2, 3]} color="red" height={80} />);
    const chart = container.querySelector<SVGSVGElement>("svg.chart");
    expect(chart?.style.height).toBe("80px");
  });

  it("is as tall as it was asked to be when it has nothing to draw", () => {
    const { container } = render(<Chart values={[]} color="red" height={72} />);
    expect(container.querySelector<SVGSVGElement>("svg.chart")?.style.height).toBe("72px");
  });

  it("says what it shows", () => {
    render(<Chart values={[1, 2, 3]} color="red" label="CPU over the last minute" />);
    expect(screen.getByRole("img", { name: "CPU over the last minute" })).toBeTruthy();
  });

  it("says what it shows when it is drawn as bars", () => {
    render(<Chart values={[1, 2, 3]} color="red" variant="bars" label="Reads per second" />);
    expect(screen.getByRole("img", { name: "Reads per second" })).toBeTruthy();
  });

  it("says what it shows when nothing was named for it", () => {
    render(<Chart values={[1, 2, 3]} color="red" />);
    expect(screen.getByRole("img", { name: "Chart" })).toBeTruthy();
  });
});

describe("Meter", () => {
  it("is a progress bar that says how full it is", () => {
    const { container } = render(<Meter ratio={0.42} color="red" />);
    const meter = container.querySelector('[role="progressbar"]');
    expect(meter?.getAttribute("aria-valuenow")).toBe("42");
    expect(meter?.getAttribute("aria-valuemin")).toBe("0");
    expect(meter?.getAttribute("aria-valuemax")).toBe("100");
  });
});

describe("ToggleGroup", () => {
  it("has a name, so that a radio group is not read out as nothing", () => {
    render(
      <ToggleGroup type="single" value="all">
        <ToggleChip value="all">All</ToggleChip>
        <ToggleChip value="mine">Mine</ToggleChip>
      </ToggleGroup>,
    );
    expect(screen.getByRole("radiogroup", { name: "Options" })).toBeTruthy();
  });

  it("keeps the name the call site gave it", () => {
    render(
      <ToggleGroup type="single" value="all" aria-label="Which ports to show">
        <ToggleChip value="all">All</ToggleChip>
      </ToggleGroup>,
    );
    expect(screen.getByRole("radiogroup", { name: "Which ports to show" })).toBeTruthy();
  });
});
