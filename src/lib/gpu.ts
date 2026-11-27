import type { AppInfo, GpuAdapter, GpuProcess } from "./types";

/**
 * Above this, a "dedicated" figure is a card's own pool of video memory. An integrated chip
 * reserves a few hundred megabytes of system RAM at most (the Intel chip on the reference
 * machine reserves 128 MB); a discrete card has gigabytes. An unknown size is not evidence of
 * an integrated chip.
 */
const OWN_POOL_MIN_BYTES = 1024 * 1024 * 1024;

/**
 * The temperature the performance report calls hot (`GPU_HOT` in `perf.rs`), so the window and
 * the report do not disagree about the same card.
 */
export const GPU_HOT_CELSIUS = 83;

/** Whether the adapter's memory is a known, small slice of system RAM rather than a card's VRAM. */
export function isIntegrated(adapter: GpuAdapter): boolean {
  const total = adapter.dedicatedTotalBytes;
  return total !== null && total > 0 && total < OWN_POOL_MIN_BYTES;
}

/**
 * The adapter the headline belongs to. The backend's headline is the busiest adapter's load
 * (see `metrics/gpu.rs`), not the first one listed: on every hybrid laptop the first one is the
 * integrated chip, which is usually the idle one.
 */
export function busiestAdapter(adapters: readonly GpuAdapter[]): GpuAdapter | null {
  let best: GpuAdapter | null = null;
  for (const adapter of adapters) {
    if (adapter.utilizationPercent === null) continue;
    if (best === null || adapter.utilizationPercent > (best.utilizationPercent ?? 0)) best = adapter;
  }
  return best;
}

/**
 * The adapter whose video memory is the figure worth showing: the biggest pool of its own. Null
 * on a machine with only integrated chips, where there is no video memory to report.
 */
export function vramAdapter(adapters: readonly GpuAdapter[]): GpuAdapter | null {
  let best: GpuAdapter | null = null;
  for (const adapter of adapters) {
    if (!adapter.dedicatedTotalBytes || isIntegrated(adapter)) continue;
    if (best === null || adapter.dedicatedTotalBytes > (best.dedicatedTotalBytes ?? 0)) best = adapter;
  }
  return best;
}

/**
 * The adapter that reports a sensor, which is the one the vendor library covers. The busiest
 * one when it has a sensor, else whichever does: a hybrid machine that is encoding on the
 * integrated chip still has a reading worth seeing, on the discrete one. A temperature can be
 * unavailable while fan or power answers, so any of the three keeps the card alive.
 */
export function thermalAdapter(adapters: readonly GpuAdapter[]): GpuAdapter | null {
  const hasSensor = (adapter: GpuAdapter) =>
    adapter.temperatureC !== null || adapter.fanPercent !== null || adapter.powerWatts !== null;
  const busiest = busiestAdapter(adapters);
  if (busiest && hasSensor(busiest)) return busiest;
  return adapters.find(hasSensor) ?? null;
}

/** How much of the adapter's own memory is in use, 0 when that cannot be measured. */
export function vramRatio(adapter: GpuAdapter | null): number {
  const total = adapter?.dedicatedTotalBytes ?? 0;
  const used = adapter?.dedicatedUsedBytes;
  if (total <= 0 || used === null || used === undefined) return 0;
  return Math.min(1, Math.max(0, used / total));
}

/** One app's share of the GPU, summed over its processes. */
export interface GpuAppRow {
  key: string;
  name: string;
  exePath: string;
  /** The app itself, or null for a process nothing names (a service, a driver helper). */
  app: AppInfo | null;
  percent: number;
  /** How many of the app's processes were using the GPU. */
  processes: number;
}

/**
 * The GPU's processes grouped by the app they belong to, busiest first.
 *
 * The engine counters report one row per process, and an app is usually several of them (a
 * browser, a game launcher, its overlay). A list of pids answers "which process" when the
 * question is "which application". A process no app claims keeps its own row rather than being
 * dropped, since system processes do use the GPU.
 *
 * A sum is capped at 100: each process's figure is already a share of one whole GPU, so two
 * processes of one app at 60% are not a claim of 120%.
 */
export function gpuApps(
  perProcess: readonly GpuProcess[],
  apps: readonly AppInfo[],
  pidLabel: (pid: number) => string,
): GpuAppRow[] {
  const byPid = new Map<number, AppInfo>();
  for (const app of apps) for (const pid of app.pids) byPid.set(pid, app);

  const rows = new Map<string, GpuAppRow>();
  for (const row of perProcess) {
    const app = byPid.get(row.pid) ?? null;
    const key = app?.key ?? `pid:${row.pid}`;
    const found = rows.get(key);
    if (found) {
      found.percent = Math.min(100, found.percent + row.percent);
      found.processes += 1;
    } else {
      rows.set(key, {
        key,
        name: app?.name ?? pidLabel(row.pid),
        exePath: app?.exePath ?? "",
        app,
        percent: row.percent,
        processes: 1,
      });
    }
  }
  return [...rows.values()].sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name));
}
