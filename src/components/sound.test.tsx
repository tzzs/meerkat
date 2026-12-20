// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { makeT } from "../i18n";
import { ipc } from "../lib/ipc";
import type { AudioState } from "../lib/types";
import { TooltipProvider } from "./ui/tooltip";
import { SoundTab } from "./sound";

vi.mock("../lib/ipc", () => ({
  ipc: { audioState: vi.fn(), audioSetVolume: vi.fn(async () => null), audioSetEndpoint: vi.fn(async () => null) },
}));
vi.mock("../lib/store", () => ({ useStore: () => store }));
const store = { t: makeT("en"), settings: { window: { tabs: [] } }, snapshot: null };
const endpoint = { id: "out", friendlyName: "Speakers", volume: 0, muted: false, peak: 0,
  controlsAvailable: true, isDefault: true };
const session = { id: 1, pid: 7, displayName: "Player", volume: 0.4, muted: true, peak: 0.2,
  controlsAvailable: true, active: true, role: "render" as const };
const audio: AudioState = {
  outputEndpoints: [{ ...endpoint, id: "usb", friendlyName: "Headphones", isDefault: false }, endpoint],
  inputEndpoints: [{ ...endpoint, id: "mic", friendlyName: "Mic", controlsAvailable: false, peak: null }],
  render: [{ ...session, id: 2, active: false, displayName: "Idle" }, session],
  capture: [{ ...session, role: "capture", displayName: "Recorder" }],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("orders defaults and active sessions first and keeps mute independent of zero", async () => {
  vi.mocked(ipc.audioState).mockResolvedValue(audio);
  render(<TooltipProvider><SoundTab /></TooltipProvider>);
  const slider = await screen.findByRole("slider", { name: "Speakers · Volume" });
  expect(screen.getAllByRole("slider")[0]).toBe(slider);
  expect(slider.getAttribute("aria-valuenow")).toBe("0");
  expect(screen.getByRole("button", { name: "Mute · Speakers" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(ipc.audioSetEndpoint).toHaveBeenCalledWith("out", 0.01, false);
  expect(screen.getAllByRole("slider")[2].getAttribute("aria-label")).toBe("Player · Volume");
  fireEvent.click(screen.getByRole("button", { name: "Unmute · Player" }));
  expect(ipc.audioSetVolume).toHaveBeenCalledWith("render", 1, 7, 0.4, false);
  expect(screen.getByRole("slider", { name: "Idle · Volume" })).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Speakers Peak" }).getAttribute("aria-valuenow")).toBe("0");
  for (const name of ["Mic", "Recorder"]) {
    const row = within(screen.getByText(name).closest<HTMLElement>(".mix-row")!);
    expect(row.queryByRole("slider")).toBeNull();
    expect(row.queryByRole("button")).toBeNull();
    expect(row.queryByRole("meter")).toBeNull();
  }
});

it("follows an external device switch and only adjusts supported input gain", async () => {
  vi.mocked(ipc.audioState).mockResolvedValueOnce(audio).mockResolvedValue({
    ...audio, outputEndpoints: audio.outputEndpoints.map((e) => ({ ...e, isDefault: !e.isDefault })),
    inputEndpoints: [{ ...audio.inputEndpoints[0], controlsAvailable: true }],
  });
  render(<TooltipProvider><SoundTab /></TooltipProvider>);
  const mic = await screen.findByRole("slider", { name: "Mic · Input gain" });
  expect(screen.getAllByRole("slider")[0].getAttribute("aria-label")).toBe("Headphones · Volume");
  expect(ipc.audioSetEndpoint).not.toHaveBeenCalled();
  fireEvent.keyDown(mic, { key: "ArrowRight" });
  expect(ipc.audioSetEndpoint).toHaveBeenCalledWith("mic", 0.01, false);
});
