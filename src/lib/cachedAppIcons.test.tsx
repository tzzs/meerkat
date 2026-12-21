// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppIcon } from "../components/ui";
import { ipc } from "./ipc";
import { cacheAppIcon, useCachedAppIcons } from "./cachedAppIcons";
import type { AppIconReply } from "./icons";

vi.mock("./store", () => ({ useStore: () => ({ t: (key: string) => key }) }));

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = { status: "ok", dataUrl: png } as const;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("screen time icon reuse", () => {
  it("subscribes to an existing AppIcon request without initiating its own, and drops decoding failures", async () => {
    let finish!: (reply: AppIconReply) => void;
    const request = vi.spyOn(ipc, "appIcon").mockReturnValue(new Promise(done => { finish = done; }));
    const keys = ["Editor.EXE", "missing.exe", "C:\\Demo\\editor.exe", "https://example.org/editor.exe"];
    const { result } = renderHook(() => useCachedAppIcons(keys));
    expect(result.current.size).toBe(0);
    expect(request).not.toHaveBeenCalled();
    const monitor = render(<AppIcon name="Editor" seed="test" exePath="C:\Demo\editor.exe" />);
    expect(request).toHaveBeenCalledOnce();
    await act(async () => { finish(image); });
    await waitFor(() => expect([...result.current]).toEqual([["Editor.EXE", png]]));
    fireEvent.error(monitor.container.querySelector("img")!);
    expect(result.current.size).toBe(0);
    expect(request).toHaveBeenCalledOnce();
  });

  it("keeps the largest cached tier and refuses ambiguous executable sources", () => {
    cacheAppIcon("large", "C:\\First\\paint.exe", 48, image);
    const { result, rerender } = renderHook((names: string[]) => useCachedAppIcons(names), {
      initialProps: ["paint.exe"],
    });
    act(() => cacheAppIcon("small", "c:\\FIRST\\Paint.exe", 24, { ...image, dataUrl: png.replace("ABCA", "ABDA") }));
    expect(result.current.get("paint.exe")).toBe(png);
    rerender(["notes.exe"]);
    expect(result.current.size).toBe(0);
    rerender(["paint.exe"]);
    expect(result.current.size).toBe(1);
    act(() => cacheAppIcon("other", "D:\\Second\\paint.exe", 48, image));
    expect(result.current.size).toBe(0);
    act(() => cacheAppIcon("first-again", "C:\\First\\paint.exe", 48, image));
    expect(result.current.size).toBe(0);
  });

  it("rejects non-file sources, remote URLs, arbitrary data and failed replies", () => {
    const invalidPaths = [
      "test.exe", "C:test.exe", "\\\\host\\share\\test.exe", "\\\\?\\C:\\test.exe",
      "C:\\..\\test.exe", "C:\\dir\\file:test.exe", "C:\\test.dll", "C:/test.exe",
    ];
    for (const path of invalidPaths) cacheAppIcon(path, path, 24, image);
    for (const dataUrl of ["https://example.org/icon.png", "data:image/svg+xml;base64,AAAA", "data:image/png;base64,AA", png + "?"]) {
      cacheAppIcon(dataUrl, "C:\\unsafe.exe", 24, { status: "ok", dataUrl });
    }
    cacheAppIcon("failure", "C:\\blocked.exe", 24, { status: "permissionDenied" });
    const { result } = renderHook(() => useCachedAppIcons(["test.exe", "test.dll", "unsafe.exe", "blocked.exe"]));
    expect(result.current.size).toBe(0);
  });

  it("bounds the lookup index without evicting conflicts or changing the monitor cache", async () => {
    vi.resetModules();
    const { cacheAppIcon, iconReplies, useCachedAppIcons } = await import("./cachedAppIcons");
    cacheAppIcon("one", "C:\\one\\same.exe", 24, image);
    cacheAppIcon("two", "C:\\two\\same.exe", 24, image);
    cacheAppIcon("early", "C:\\early.exe", 24, image);
    for (let i = 0; i < 1024; i++) cacheAppIcon("key" + i, "C:\\app" + i + ".exe", 24, image);
    cacheAppIcon("late", "C:\\late.exe", 24, image);
    cacheAppIcon("one-again", "C:\\one\\same.exe", 48, image);
    const { result } = renderHook(() => useCachedAppIcons(["same.exe", "early.exe", "late.exe"]));
    expect([...result.current]).toEqual([["early.exe", png]]);
    expect(iconReplies.get("late")).toBe(image);
  });
});
