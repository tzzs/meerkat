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

describe("useScreenAppIcons", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function loadFresh() {
    vi.resetModules();
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const mod = await import("./cachedAppIcons");
    const ipcMod = await import("./ipc");
    return { ...mod, ipc: ipcMod.ipc };
  }

  it("reuses active app icons from monitor sources without calling appIconByName", async () => {
    const { cacheAppIcon, useScreenAppIcons, ipc } = await loadFresh();
    const spy = vi.spyOn(ipc, "appIconByName").mockResolvedValue({ status: "pathMissing" });
    cacheAppIcon("active-1", "C:\\Apps\\ActiveApp.exe", 32, image);

    const { result } = renderHook(() => useScreenAppIcons(["ActiveApp.exe"]));
    expect(result.current.get("ActiveApp.exe")).toBe(png);
    expect(spy).not.toHaveBeenCalled();
  });

  it("resolves closed app icons via ipc.appIconByName", async () => {
    const { useScreenAppIcons, ipc } = await loadFresh();
    const spy = vi.spyOn(ipc, "appIconByName").mockResolvedValue(image);

    const { result } = renderHook(() => useScreenAppIcons(["ClosedApp.exe"]));
    await waitFor(() => expect(result.current.get("ClosedApp.exe")).toBe(png));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("ClosedApp.exe", expect.any(Number));
  });

  it("retries transient pathMissing after the bounded TTL without spin-looping", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { useScreenAppIcons, ipc } = await loadFresh();
    const spy = vi.spyOn(ipc, "appIconByName")
      .mockResolvedValueOnce({ status: "pathMissing" })
      .mockResolvedValueOnce(image);

    const { result, rerender } = renderHook((keys: string[]) => useScreenAppIcons(keys), {
      initialProps: ["StartupApp.exe"],
    });

    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.current.get("StartupApp.exe")).toBeUndefined();

    // Re-rendering within TTL must not trigger a retry.
    rerender(["StartupApp.exe"]);
    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(1);

    // After TTL expires, the next tick/refresh retries and resolves.
    vi.advanceTimersByTime(10_000);
    rerender(["StartupApp.exe"]);
    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.get("StartupApp.exe")).toBe(png);
  });

  it("prevents infinite retry loops on IPC transport rejection and recovers after TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { useScreenAppIcons, ipc } = await loadFresh();
    const spy = vi.spyOn(ipc, "appIconByName")
      .mockRejectedValueOnce(new Error("transport failed"))
      .mockResolvedValueOnce(image);

    const { result, rerender } = renderHook((keys: string[]) => useScreenAppIcons(keys), {
      initialProps: ["BrokenTransport.exe"],
    });

    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.current.get("BrokenTransport.exe")).toBeUndefined();

    rerender(["BrokenTransport.exe"]);
    rerender(["BrokenTransport.exe"]);
    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_000);
    rerender(["BrokenTransport.exe"]);
    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.get("BrokenTransport.exe")).toBe(png);
  });

  it("stores valid resolved PNGs even if the hook unmounts before the promise resolves", async () => {
    const { useScreenAppIcons, ipc } = await loadFresh();
    let resolveReply!: (reply: AppIconReply) => void;
    const spy = vi.spyOn(ipc, "appIconByName").mockReturnValue(new Promise(done => { resolveReply = done; }));

    const first = renderHook(() => useScreenAppIcons(["LateResolve.exe"]));
    expect(spy).toHaveBeenCalledTimes(1);
    first.unmount();

    await act(async () => {
      resolveReply(image);
      await Promise.resolve();
    });

    const second = renderHook(() => useScreenAppIcons(["LateResolve.exe"]));
    expect(second.result.current.get("LateResolve.exe")).toBe(png);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("notifies all remaining subscribers when multiple concurrent icons resolve across separate ticks or after sibling unmount", async () => {
    const { useScreenAppIcons, ipc } = await loadFresh();
    const pending = new Map<string, (reply: AppIconReply) => void>();
    const spy = vi.spyOn(ipc, "appIconByName").mockImplementation((appName: string) =>
      new Promise<AppIconReply>((resolve) => {
        pending.set(appName, resolve);
      }),
    );

    const png2 = png.replace("ABCA", "ABDA");
    const first = renderHook(() => useScreenAppIcons(["First.exe", "Second.exe"]));
    const second = renderHook(() => useScreenAppIcons(["First.exe", "Second.exe"]));
    expect(spy).toHaveBeenCalledTimes(2);

    // Resolve First.exe first (triggers re-render and cleans up Effect #1), then unmount first hook.
    await act(async () => {
      pending.get("First.exe")!(image);
      await Promise.resolve();
    });
    expect(second.result.current.get("First.exe")).toBe(png);
    first.unmount();

    // Resolving Second.exe on a later tick must still notify the remaining mounted subscriber.
    await act(async () => {
      pending.get("Second.exe")!({ status: "ok", dataUrl: png2 });
      await Promise.resolve();
    });
    expect(second.result.current.get("First.exe")).toBe(png);
    expect(second.result.current.get("Second.exe")).toBe(png2);
  });

  it("settles >1024 unique keys in a single pass without an eviction-induced IPC loop", async () => {
    const { useScreenAppIcons, ipc } = await loadFresh();
    const spy = vi.spyOn(ipc, "appIconByName").mockResolvedValue(image);
    const manyKeys = Array.from({ length: 1100 }, (_, i) => `ManyApp-${i}.exe`);

    const { result, rerender } = renderHook((keys: string[]) => useScreenAppIcons(keys), {
      initialProps: manyKeys,
    });

    await waitFor(() => expect(result.current.size).toBe(1100));
    expect(spy).toHaveBeenCalledTimes(1100);

    // Re-rendering with the same >1024 keys must not evict or re-fetch any entries.
    rerender([...manyKeys]);
    await act(async () => { await Promise.resolve(); });
    expect(spy).toHaveBeenCalledTimes(1100);
    expect(result.current.size).toBe(1100);
  });
});
