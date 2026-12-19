import { describe, expect, it } from "vitest";
import {
  ICON_FALLBACK,
  iconTierFor,
  iconView,
  type IconFailure,
} from "./icons";

const FAILURES: IconFailure[] = [
  "permissionDenied",
  "pathMissing",
  "noIconResource",
  "unsupported",
];

describe("iconTierFor", () => {
  it("picks the smallest tier that covers the 22px slot at the device scale", () => {
    expect(iconTierFor(1)).toBe(24);
    expect(iconTierFor(1.25)).toBe(32);
    expect(iconTierFor(1.5)).toBe(48);
    expect(iconTierFor(2)).toBe(48);
    expect(iconTierFor(3)).toBe(48);
    expect(iconTierFor(0.5)).toBe(16);
  });

  it("treats a missing or nonsense ratio as 1", () => {
    expect(iconTierFor(Number.NaN)).toBe(24);
    expect(iconTierFor(0)).toBe(24);
    expect(iconTierFor(-2)).toBe(24);
  });
});

describe("iconView", () => {
  it("is an image only for ok", () => {
    expect(iconView({ status: "ok", dataUrl: "data:image/png;base64,AA" })).toEqual({
      kind: "image",
      src: "data:image/png;base64,AA",
    });
  });

  for (const status of FAILURES) {
    it(`carries the ${status} policy on a monogram`, () => {
      const view = iconView({ status });
      expect(view.kind).toBe("monogram");
      if (view.kind !== "monogram") return;
      expect(view.status).toBe(status);
      expect(view.titleKey).toBe(ICON_FALLBACK[status].titleKey);
      expect(view.badge).toBe(ICON_FALLBACK[status].badge);
    });
  }

  it("gives every failure its own title, and a program without an icon no badge", () => {
    const titles = new Set(FAILURES.map((status) => ICON_FALLBACK[status].titleKey));
    expect(titles.size).toBe(FAILURES.length);
    expect(ICON_FALLBACK.noIconResource.badge).toBeUndefined();
    expect(ICON_FALLBACK.permissionDenied.badge).toBe("lock");
    expect(ICON_FALLBACK.unsupported.badge).toBe("question");
  });

  it("is a pending monogram before an answer arrives", () => {
    expect(iconView(null)).toEqual({ kind: "monogram", status: "pending" });
  });
});
