import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { Key } from "../i18n/en";
import { iconView, type IconFailure } from "../lib/icons";
import { IconFace } from "./icon-face";

const FAILURES: IconFailure[] = [
  "permissionDenied",
  "pathMissing",
  "noIconResource",
  "unsupported",
];

const t = (key: Key) => `title:${key}`;

function face(reply: Parameters<typeof iconView>[0]): string {
  return renderToStaticMarkup(
    <IconFace view={iconView(reply)} name="Command Prompt" seed="cmd" t={t} />,
  );
}

describe("IconFace", () => {
  it("renders the program's own icon only for ok", () => {
    const markup = face({ status: "ok", dataUrl: "data:image/png;base64,AA" });
    expect(markup).toContain("<img");
    expect(markup).toContain('class="app-icon"');
    expect(markup).toContain('src="data:image/png;base64,AA"');
    expect(markup).not.toContain("mono-avatar");
  });

  for (const status of FAILURES) {
    it(`renders a monogram, not an image, for ${status}`, () => {
      const markup = face({ status });
      expect(markup).not.toContain("<img");
      expect(markup).toContain(`data-icon-status="${status}"`);
      expect(markup).toContain(`title:icon.${status}`);
    });
  }

  it("gives every failure a distinct title", () => {
    const seen = new Set<string>();
    for (const status of FAILURES) {
      const markup = face({ status });
      const title = /title="([^"]+)"/.exec(markup)?.[1];
      expect(title, status).toBeTruthy();
      seen.add(title as string);
    }
    expect(seen.size).toBe(FAILURES.length);
  });
});
