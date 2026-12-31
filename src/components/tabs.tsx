import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  cpuDisplay,
  formatBytes,
  formatDuration,
  formatLinkSpeed,
  formatPercent,
  formatRate,
  formatTemp,
  machineShareDisplay,
  type UnitPrefs,
} from "../lib/format";
import { appLabel, forLists } from "../lib/apps";
import { CPU_AVERAGE_SAMPLES, useCpuAverage } from "../lib/cpu-average";
import {
  busiestAdapter,
  gpuApps,
  GPU_HOT_CELSIUS,
  isIntegrated,
  thermalAdapter,
  vramAdapter,
  vramRatio,
  type GpuAppRow,
} from "../lib/gpu";
import { ipc, listenEvent } from "../lib/ipc";
import { formatHourLabel, iconPathForKey, rankingByHour, type RankingMetric } from "../lib/ranking";
import { buildSeries, formatAxisTime, formatHistoryValue, historyCeiling, historyUnit } from "../lib/series";
import { SPARK_CEILING } from "../lib/spark";
import { visibleSections } from "../lib/sections";
import { squarify } from "../lib/storage";
import { subscribe } from "../lib/subscribe";
import { useStore } from "../lib/store";
import type { AppInfo, DailyTotal, GpuAdapter, HistoryPoint, Insight, MetricKind, RankedApp, RankingRow, RunawayReason, RunawayVerdict, StorageMap, StorageMapProgress } from "../lib/types";
import { capacityTrend, sumDays } from "../lib/totals";
import { portMatches, portRows } from "../lib/ports";
import { useLoaded } from "../lib/use-loaded";
import type { Translate } from "../i18n";
import type { Key } from "../i18n/en";
import { AppTreemap } from "./app-treemap";
import { Button } from "./ui/button";
import { ToggleChip, ToggleGroup } from "./ui/toggle-group";
import {
  AppIcon,
  AppTable,
  AvailabilityNote,
  Card,
  Chart,
  CoreGrid,
  HistoryPlot,
  Meter,
  Pill,
  Sections,
  Stat,
  Tween,
  type AppMetric,
} from "./ui";

export const RANGES: { seconds: number; key: "range.1h" | "range.12h" | "range.24h" | "range.7d" | "range.30d" }[] = [
  { seconds: 3600, key: "range.1h" },
  { seconds: 12 * 3600, key: "range.12h" },
  { seconds: 24 * 3600, key: "range.24h" },
  { seconds: 7 * 86400, key: "range.7d" },
  { seconds: 30 * 86400, key: "range.30d" },
];

export const TONE: Record<MetricKind, string> = {
  cpu: "var(--m-cpu)",
  memory: "var(--m-memory)",
  disk: "var(--m-disk)",
  network: "var(--m-network)",
  gpu: "var(--m-gpu)",
  battery: "var(--m-battery)",
  temperature: "var(--m-temp)",
};

/**
 * Runs `load` now, then every `intervalMs` while the window can be seen, and once more the moment
 * it is shown again. These were bare intervals that kept calling into the backend for a window
 * nobody could see, and left a window that had been hidden for a minute stale until the tick
 * after it came back. `load` is told, through `alive`, whether its answer is still wanted.
 */
function usePolling(load: (alive: () => boolean) => void, intervalMs: number, deps: readonly unknown[]) {
  useEffect(() => {
    let wanted = true;
    const alive = () => wanted;
    const run = () => load(alive);
    run();
    const tick = () => {
      if (document.visibilityState !== "hidden") run();
    };
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      wanted = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
    // `load` is a closure over `deps`: the effect is rebuilt exactly when they change.
  }, deps);
}

/** One answer from history_series, with the moment it arrived: that is the window's right edge. */
interface LoadedSeries {
  /** The request it answers, so an answer for another metric or range is never shown for this one. */
  key: string;
  points: HistoryPoint[];
  bucketSeconds: number;
  atMs: number;
}

/**
 * The record of one metric over one range, refreshed every minute.
 *
 * The previous answer used to stay on screen until the next one arrived, so choosing "last 7
 * days" showed an hour of data under a seven-day label for as long as the call took. An answer
 * is kept with the request it belongs to and handed out only for that request; a refresh of the
 * same request keeps showing the old drawing until the new one replaces it.
 */
export function useSeries(metric: string, rangeSeconds: number): LoadedSeries | null {
  const key = `${metric}@${rangeSeconds}`;
  const [loaded, setLoaded] = useState<LoadedSeries | null>(null);
  usePolling(
    (alive) => {
      void ipc.historySeries(metric, rangeSeconds).then((series) => {
        if (alive()) setLoaded({ key, points: series.points, bucketSeconds: series.bucketSeconds, atMs: Date.now() });
      });
    },
    60_000,
    [metric, rangeSeconds],
  );
  return loaded?.key === key ? loaded : null;
}

/** The hourly record of the busiest apps: it gains one hour an hour, so it is asked for rarely. */
function useRanking(hours: number): RankingRow[] | null {
  const [rows, setRows] = useState<RankingRow[] | null>(null);
  usePolling(
    (alive) => {
      void ipc.historyRanking(hours).then((next) => {
        if (alive()) setRows(next);
      });
    },
    5 * 60_000,
    [hours],
  );
  return rows;
}

export function RangePicker({ value, onChange, tone }: { value: number; onChange: (seconds: number) => void; tone?: string }) {
  const { t } = useStore();
  return (
    <ToggleGroup
      type="single"
      value={String(value)}
      onValueChange={(next) => {
        if (next) onChange(Number(next));
      }}
      aria-label={t("label.range")}
      style={tone ? ({ ["--tone" as string]: tone } as CSSProperties) : undefined}
    >
      {RANGES.map((range) => (
        <ToggleChip key={range.seconds} value={String(range.seconds)}>
          {t(range.key)}
        </ToggleChip>
      ))}
    </ToggleGroup>
  );
}

/**
 * One metric's history: the means as a line, the highest value of each bucket as a lighter band
 * behind it, and the low, average and peak of the window in words.
 *
 * The window is [now - range, now] on a real time axis, so a machine that slept for three hours
 * has three blank hours and "last 7 days" is seven days wide. It takes `units` and `t` as props
 * rather than reading the store: the store changes every second, and a chart that subscribes
 * to it redraws every second for a picture that changes once a minute.
 */
const HistoryChart = memo(function HistoryChart({
  metric,
  range,
  tone,
  units,
  t,
  label,
  chartKey,
  height = 110,
  scale = true,
}: {
  metric: string;
  range: number;
  tone: string;
  units: UnitPrefs;
  t: Translate;
  /** Names the series when a card holds more than one. */
  label?: string;
  /** The dictionary key the plot is read out under, for a card that shows no caption. */
  chartKey?: Key;
  height?: number;
  /** The time labels under the plot; a stack of charts on one axis needs them once. */
  scale?: boolean;
}) {
  const loaded = useSeries(metric, range);
  const built = useMemo(
    () => (loaded ? buildSeries(loaded.points, loaded.atMs - range * 1000, loaded.atMs, loaded.bucketSeconds) : null),
    [loaded, range],
  );
  // Still asking is not the same as nothing recorded, and neither is drawn as a flat line.
  if (!loaded || !built) {
    return (
      <div className="chart-placeholder" style={{ height }}>
        <span>…</span>
      </div>
    );
  }
  if (!built.stats || (metric === "temp" && !built.segments.some((run) => run.length >= 2))) {
    return (
      <div className="chart-placeholder" style={{ height }}>
        <span>{t("state.noData")}</span>
      </div>
    );
  }
  const { min, avg, peak } = built.stats;
  const show = (value: number) => formatHistoryValue(metric, value, units);
  return (
    <div className="history">
      <div className="history-stats">
        {label && (
          <span className="history-label">
            <i className="swatch" style={{ background: tone }} />
            {label}
          </span>
        )}
        <span className="history-figures faint num">
          {t("history.low")} {show(min)} · {t("history.average")} {show(avg)} · {t("label.peak")} {show(peak)}
        </span>
      </div>
      <HistoryPlot
        built={built}
        ceiling={historyCeiling(historyUnit(metric), peak)}
        color={tone}
        height={height}
        label={label}
        name={chartKey}
      />
      {scale && (
        <div className="history-scale faint">
          <span>{formatAxisTime(loaded.atMs - range * 1000, range, units.locale)}</span>
          <span>{t("history.now")}</span>
        </div>
      )}
    </div>
  );
});

/** The history card every tab ends with: the range picker and its series on one time axis. */
function HistoryCard({
  range,
  onRangeChange,
  series,
}: {
  range: number;
  onRangeChange: (seconds: number) => void;
  series: { metric: string; tone: string; label?: string; chartKey?: Key }[];
}) {
  const { units, t } = useStore();
  const stacked = series.length > 1;
  return (
    <Card right={<RangePicker value={range} onChange={onRangeChange} tone={series[0]?.tone} />}>
      <div className="history-stack">
        {series.map((entry, index) => (
          <HistoryChart
            key={entry.metric}
            metric={entry.metric}
            range={range}
            tone={entry.tone}
            units={units}
            t={t}
            label={entry.label}
            chartKey={entry.chartKey}
            height={stacked ? 72 : 110}
            scale={index === series.length - 1}
          />
        ))}
      </div>
    </Card>
  );
}

/**
 * The apps a list may show. Every caller used to pass `hideSystem = false`, which made
 * "Show Windows in lists" a switch connected to nothing; the setting now decides. The order is
 * the table's business (pins first, then its own sort), so none is imposed here.
 */
function useApps(): AppInfo[] {
  const { snapshot, settings } = useStore();
  return useMemo(
    () => forLists(snapshot?.apps ?? [], settings.showSystemAppsInLists),
    [snapshot, settings.showSystemAppsInLists],
  );
}

/**
 * Per-tab UI state that survives leaving the tab.
 *
 * Tabs unmount on purpose: eight tabs each re-rendering on every sample would cost far more
 * than the memory they would save. The price is that anything a tab keeps in useState is gone
 * when you come back, and the range picker is exactly what people notice — choose "last 7
 * days" on CPU, glance at Memory, return, and it is an hour again. This keeps that state in a
 * map keyed by tab and field, which lives exactly as long as the session does.
 */
const tabMemory = new Map<string, unknown>();

export function useTabState<T>(tab: string, field: string, initial: T): [T, (next: T) => void] {
  const id = `${tab}.${field}`;
  const [value, setValue] = useState<T>(() => (tabMemory.has(id) ? (tabMemory.get(id) as T) : initial));
  const set = useCallback(
    (next: T) => {
      tabMemory.set(id, next);
      setValue(next);
    },
    [id],
  );
  return [value, set];
}

function useInsights(): { insights: Insight[]; dismiss: (id: string) => void } {
  const [list, setList] = useState<Insight[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => {
      void ipc.insights().then((next) => {
        if (alive) setList(next);
      });
    };
    load();
    const stop = subscribe(() =>
      listenEvent<Insight>("insight", () => {
        if (alive) load();
      }),
    );
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, 15_000);
    const onShow = () => {
      if (document.visibilityState !== "hidden") load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      stop();
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  const dismiss = useCallback((id: string) => {
    setList((prev) => prev.filter((item) => item.id !== id));
    void ipc.dismissInsight(id);
  }, []);
  return { insights: list, dismiss };
}

/**
 * The watchdog's findings: fetched once, refreshed whenever the window is shown again (a hidden
 * window misses the `runaway` events the sampler sends), and updated live by those events.
 */
function useRunaways(): { runaways: RunawayVerdict[]; dismiss: (id: string) => void } {
  const [list, setList] = useState<RunawayVerdict[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void ipc.runaway().then((next) => alive && setList(next));
    load();
    const stop = subscribe(() =>
      listenEvent<RunawayVerdict[]>("runaway", (next) => {
        if (alive) setList(next);
      }),
    );
    const onShow = () => {
      if (document.visibilityState !== "hidden") load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      stop();
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  const dismiss = useCallback((id: string) => {
    setList((prev) => prev.filter((item) => item.id !== id));
    void ipc.dismissRunaway(id);
  }, []);
  return { runaways: list, dismiss };
}

export function OverviewTab({ onOpenTab, search }: { onOpenTab: (tab: string) => void; search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "overview");
  const [range, setRange] = useTabState("overview", "range", 3600);
  const [metric, setMetric] = useTabState<AppMetric>("overview", "metric", "memory");
  const apps = useApps();
  const { insights: rawInsights, dismiss: dismissInsight } = useInsights();
  const insights = rawInsights.filter((i) => !i.resolved);
  const { runaways, dismiss: dismissRunaway } = useRunaways();
  if (!snapshot) return <Missing />;

  const cards: { metric: MetricKind; label: string; value: string; sub: string; open: string; chartKey: Key }[] = [
    {
      metric: "cpu",
      label: t("metric.cpu"),
      chartKey: "chart.cpu",
      value: `${Math.round(snapshot.cpu.totalPercent)}%`,
      sub: `${snapshot.machine.logicalCores} ${t("label.cores")}`,
      open: "cpu",
    },
    {
      metric: "memory",
      label: t("metric.memory"),
      chartKey: "chart.memory",
      value: formatBytes(snapshot.memory.inUseBytes, units),
      sub: `${formatPercent(snapshot.memory.pressurePercent, units.locale)} ${t("label.pressure")}`,
      open: "memory",
    },
    {
      metric: "disk",
      label: t("metric.disk"),
      chartKey: "chart.disk",
      value: formatRate(snapshot.disk.writeBytesPerSecond, units, "storage"),
      sub: `${t("label.read")} ${formatBytes(snapshot.disk.readBytesToday, units)} · ${t("label.write")} ${formatBytes(snapshot.disk.writeBytesToday, units)}`,
      open: "disk",
    },
    {
      metric: "network",
      label: t("metric.network"),
      chartKey: "chart.network",
      value: formatRate(snapshot.network.downloadBytesPerSecond, units, "network"),
      sub: `${t("label.upload")} ${formatRate(snapshot.network.uploadBytesPerSecond, units, "network")}`,
      open: "network",
    },
    {
      metric: "gpu",
      label: t("metric.gpu"),
      chartKey: "chart.gpu",
      value: snapshot.gpu.totalPercent === null ? "—" : `${Math.round(snapshot.gpu.totalPercent)}%`,
      sub: snapshot.gpu.adapters[0]?.name ?? "",
      open: "gpu",
    },
    {
      metric: "battery",
      label: t("metric.battery"),
      chartKey: "chart.battery",
      // A battery that has not reported a charge is a dash, not a confident 0%.
      value:
        snapshot.battery.hasBattery && snapshot.battery.chargePercent !== null
          ? `${Math.round(snapshot.battery.chargePercent)}%`
          : "—",
      sub: snapshot.battery.hasBattery
        ? snapshot.battery.isCharging
          ? t("label.charging")
          : `${t("label.timeRemaining")} ${snapshot.battery.remainingSeconds ? formatDuration(snapshot.battery.remainingSeconds, units.locale, { short: true }) : "—"}`
        : t("battery.noBattery"),
      open: "battery",
    },
    {
      metric: "temperature",
      label: t("temperature.peak"),
      chartKey: "chart.temperature",
      value: snapshot.temperature.hottest !== null ? formatTemp(snapshot.temperature.hottest, units) : "—",
      sub:
        snapshot.temperature.hottest === null
          ? t("state.unavailable")
          : t("temperature.available"),
      open: "battery",
    },
  ];

  return (
    <div className="stack">
      <div className="metric-grid">
        {cards
          .filter((card) => card.metric !== "battery" || snapshot.battery.hasBattery)
          .map((card) => (
          <button
            key={card.metric}
            className={`metric-card ${card.metric}`}
            onClick={() => onOpenTab(card.open)}
            style={{ ["--tone" as string]: TONE[card.metric] }}
          >
            <span className="metric-top">
              <span className="metric-label">
                <span className="metric-dot" aria-hidden="true" />
                <span className="truncate">{card.label}</span>
              </span>
              <span className="metric-value num">{card.value}</span>
            </span>
            <span className="metric-sub">{card.sub}</span>
            <Chart
              values={historyFor(snapshot, card.metric)}
              ceiling={SPARK_CEILING[card.metric]}
              color={TONE[card.metric]}
              variant="line"
              height={30}
              label={t(card.chartKey)}
            />
          </button>
        ))}
      </div>

      <Sections
        order={order}
        parts={{
          charts: (
            <section className="overview-charts" aria-label={t("overview.title")}>
              <header className="overview-charts-head">
                <h3 className="m-0 text-sm font-[650] text-foreground">{t("overview.title")}</h3>
                <RangePicker value={range} onChange={setRange} />
              </header>
              <div className="two-col overview-charts-grid">
                <Card
                  className="chart-card"
                  tone={TONE.cpu}
                  title={t("metric.cpu")}
                  right={
                    <span className="chart-card-reading num">
                      {Math.round(snapshot.cpu.totalPercent)}%
                    </span>
                  }
                >
                  <HistoryChart metric="cpu" range={range} tone={TONE.cpu} units={units} t={t} chartKey="chart.cpu" />
                </Card>
                <Card
                  className="chart-card"
                  tone={TONE.memory}
                  title={t("metric.memory")}
                  right={
                    <span className="chart-card-reading num">
                      {formatBytes(snapshot.memory.inUseBytes, units)}
                    </span>
                  }
                >
                  <HistoryChart metric="memory" range={range} tone={TONE.memory} units={units} t={t} chartKey="chart.memory" />
                </Card>
              </div>
            </section>
          ),
          topApps: (
            <Card title={t("section.overview.topApps")}>
              <AppTable
                mode="overview"
                apps={apps}
                metric={metric}
                onMetricChange={setMetric}
                units={units}
                t={t}
                cap={9}
                seedQuery={search}
              />
            </Card>
          ),
          worthALook: (
            <Card title={t("section.overview.worthALook")} right={<Pill>{insights.length}</Pill>}>
              {/* The list is a log of things that are still true, not a feed of events, and that
                  distinction is the whole reason it confused the user who wrote this comment. */}
              <p className="hint faint">
                {t("overview.worthALookHelp", {
                  seconds: formatDuration(settings.alerts.sustainedSeconds, units.locale, { short: true }),
                })}
              </p>
              {insights.length === 0 ? (
                <p className="empty">{t("overview.worthALookEmpty")}</p>
              ) : (
                <InsightRows insights={insights} onDismiss={dismissInsight} />
              )}
            </Card>
          ),
          runaway: <RunawayCard runaways={runaways} onDismiss={dismissRunaway} />,
          storage: (
            <Card title={t("overview.volumes")}>
              <VolumeList />
            </Card>
          ),
          byHour: <HourlyApps />,
        }}
      />
    </div>
  );
}

function historyFor(snapshot: NonNullable<ReturnType<typeof useStore>["snapshot"]>, metric: MetricKind): number[] {
  switch (metric) {
    case "cpu":
      return snapshot.cpu.history;
    case "memory":
      return snapshot.memory.history;
    case "disk":
      return snapshot.disk.historyRead;
    case "network":
      return snapshot.network.historyDownload;
    case "gpu":
      return snapshot.gpu.history;
    case "battery":
      return snapshot.battery.history;
    case "temperature":
      return snapshot.temperature.history;
  }
}

/** The tab before the first sample passes this list; a fresh `[]` per render would re-fire the average. */
const NO_APPS: readonly AppInfo[] = [];

export function CpuTab({ search }: { search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "cpu");
  const [range, setRange] = useTabState("cpu", "range", 3600);
  const apps = useApps();
  const averages = useCpuAverage(snapshot?.apps ?? NO_APPS);
  if (!snapshot) return <Missing />;
  const totalBusy = snapshot.cpu.userPercent + snapshot.cpu.privilegedPercent;

  return (
    <div className="stack">
      <div className="hero-row">
        <Card className="hero" tone={TONE.cpu} title={t("cpu.title")}>
          <div className="hero-figure">
            <Tween className="huge num" value={snapshot.cpu.totalPercent} format={(n) => formatPercent(n, units.locale)} />
            <span className="faint">{t("label.loadQueue")}: {snapshot.cpu.processorQueueLength ?? "—"}</span>
          </div>
          <Chart values={snapshot.cpu.history} ceiling={100} color={TONE.cpu} height={80} label={t("chart.cpu")} />
        </Card>
        <Card title={t("label.userTime")} tone={TONE.cpu}>
          <div className="split-bar">
            <span style={{ flexGrow: snapshot.cpu.userPercent }} className="split user" />
            <span style={{ flexGrow: snapshot.cpu.privilegedPercent }} className="split sys" />
            <span style={{ flexGrow: Math.max(0, 100 - totalBusy) }} className="split idle" />
          </div>
          <div className="legend">
            <span><i className="swatch user" />{t("label.userTime")} {formatPercent(snapshot.cpu.userPercent, units.locale, 1)}</span>
            <span><i className="swatch sys" />{t("label.privilegedTime")} {formatPercent(snapshot.cpu.privilegedPercent, units.locale, 1)}</span>
          </div>
          <p className="hint faint">{t("cpu.queueHelp")}</p>
        </Card>
      </div>

      <Card title={t("cpuMap.title")} tone={TONE.cpu}>
        <AppTreemap
          apps={snapshot.apps}
          valueOf={(app) => averages.get(app.key) ?? 0}
          label={t("cpuMap.title")}
          tone={TONE.cpu}
          format={(value) => formatPercent(cpuDisplay(value, units), units.locale, value >= 10 ? 0 : 1)}
          caption={(mapped) =>
            t("cpuMap.help", {
              seconds: CPU_AVERAGE_SAMPLES,
              mapped: formatPercent(cpuDisplay(mapped, units), units.locale, 1),
            })
          }
          levelCaption={(count, mapped) =>
            t("cpuMap.levelHelp", {
              count,
              value: formatPercent(cpuDisplay(mapped, units), units.locale, 1),
              seconds: CPU_AVERAGE_SAMPLES,
            })
          }
        />
      </Card>

      <Sections
        order={order}
        parts={{
          perCore: (
            <Card title={`${t("label.perCore")} · ${snapshot.machine.logicalCores}`}>
              <CoreGrid values={snapshot.cpu.corePercents} units={units} />
            </Card>
          ),
          history: (
            <HistoryCard range={range} onRangeChange={setRange} series={[{ metric: "cpu", tone: TONE.cpu, chartKey: "chart.cpu" }]} />
          ),
          apps: (
            <Card title={t("section.cpu.apps")}>
              <AppTable mode="cpu" apps={apps} units={units} t={t} seedQuery={search} />
            </Card>
          ),
        }}
      />
    </div>
  );
}

export function MemoryTab({ search }: { search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "memory");
  const [range, setRange] = useTabState("memory", "range", 3600);
  const apps = useApps();
  if (!snapshot) return <Missing />;
  const m = snapshot.memory;
  const rows: [string, number, number][] = [
    [t("label.inUse"), m.inUseBytes, m.totalBytes],
    [t("label.available"), m.availableBytes, m.totalBytes],
    [t("label.cached"), m.cachedBytes, m.totalBytes],
    [t("label.committed"), m.committedBytes, m.commitLimitBytes],
    [t("label.pagefile"), m.pagefileUsedBytes, m.pagefileTotalBytes],
    [t("label.pagedPool"), m.pagedPoolBytes, m.totalBytes],
    [t("label.nonpagedPool"), m.nonpagedPoolBytes, m.totalBytes],
  ];

  return (
    <div className="stack">
      <div className="hero-row memory-summary">
        <Card className="hero" tone={TONE.memory} title={t("memory.system")}>
          <div className="hero-figure">
            <Tween className="huge num" value={m.inUseBytes} format={(n) => formatBytes(n, units)} />
            <span className="faint">{t("label.ofTotal", { total: formatBytes(m.totalBytes, units) })}</span>
          </div>
          <Meter ratio={m.inUseBytes / Math.max(1, m.totalBytes)} color={TONE.memory} />
          <p className="hint faint">{t("memory.pressureHelp")}</p>
        </Card>
        <Card title={t("label.pressure")} tone={TONE.memory}>
          <div className="hero-figure">
            <Tween className="huge num" style={{ fontSize: 30 }} value={m.pressurePercent} format={(n) => formatPercent(n, units.locale)} />
          </div>
          <Chart values={m.history} ceiling={100} color={TONE.memory} height={72} label={t("chart.memory")} />
          <div className="legend">
            <span>
              {t("label.committed")} {formatPercent((m.committedBytes / Math.max(1, m.commitLimitBytes)) * 100, units.locale)}
            </span>
            <span>
              {formatBytes(m.commitLimitBytes, units)} {t("label.commitLimit")}
            </span>
          </div>
        </Card>
      </div>

      <Card title={t("memoryMap.title")} tone={TONE.memory}>
        <AppTreemap
          apps={snapshot.apps ?? []}
          valueOf={(app) => app.memoryBytes}
          label={t("memoryMap.title")}
          tone={TONE.memory}
          format={(value) => formatBytes(value, units)}
          caption={(mapped) =>
            t("memoryMap.help", {
              mapped: formatBytes(mapped, units),
              inUse: formatBytes(m.inUseBytes, units),
            })
          }
          levelCaption={(count, mapped) =>
            t("memoryMap.levelHelp", { count, value: formatBytes(mapped, units) })
          }
        />
      </Card>

      <Sections
        order={order}
        parts={{
          breakdown: (
            <Card title={t("memory.title")}>
              <div className="breakdown">
                {rows.map(([label, value, limit]) => (
                  <div key={label} className="break-row">
                    <span className="break-label">{label}</span>
                    <Meter ratio={value / Math.max(1, limit)} color={TONE.memory} />
                    <span className="break-value num">{formatBytes(value, units)}</span>
                  </div>
                ))}
              </div>
            </Card>
          ),
          history: (
            <HistoryCard range={range} onRangeChange={setRange} series={[{ metric: "memory", tone: TONE.memory, chartKey: "chart.memory" }]} />
          ),
          apps: (
            <Card title={t("section.memory.apps")}>
              <p className="hint faint mb-3">
                {t("memory.workingSets", {
                  total: formatBytes(apps.reduce((sum, app) => sum + app.memoryBytes, 0), units),
                })}
              </p>
              <AppTable mode="memory" apps={apps} units={units} t={t} seedQuery={search} />
            </Card>
          ),
        }}
      />
    </div>
  );
}

function useDailyTotals(days: number): DailyTotal[] {
  const [rows, setRows] = useState<DailyTotal[]>([]);
  // The store moves once a minute; the live "today" figure fills the gap in between.
  usePolling(
    (alive) => {
      void ipc.dailyTotals(days).then((next) => {
        if (alive()) setRows(next);
      });
    },
    60_000,
    [days],
  );
  return rows;
}

/**
 * Today, the last 7 days and the last 30, from whole days Meerkat counted, with one bar per day.
 * The strings for this have been in the app since the start; the per-day store behind them is
 * what was missing, and without it a restart also used to zero "today".
 */
function TotalsCard({ kind }: { kind: "network" | "disk" }) {
  const { snapshot, units, t } = useStore();
  const rows = useDailyTotals(30);
  if (!snapshot) return null;
  const network = kind === "network";
  const live = network
    ? { download: snapshot.network.downloadBytesToday, upload: snapshot.network.uploadBytesToday }
    : { read: snapshot.disk.readBytesToday, write: snapshot.disk.writeBytesToday };
  const spans: [string, number][] = [
    [t("totals.today"), 1],
    [t("label.thisWeek"), 7],
    [t("label.thisMonth"), 30],
  ];
  const pick = (sums: ReturnType<typeof sumDays>) => (network ? [sums.download, sums.upload] : [sums.read, sums.write]);
  const labels = network ? [t("label.download"), t("label.upload")] : [t("label.read"), t("label.write")];
  const bars = rows.map((row, index) => {
    const isToday = index === rows.length - 1;
    const [a, b] = pick(sumDays([row], 1, isToday ? live : undefined));
    return a + b;
  });
  return (
    <Card title={t(network ? "totals.network" : "totals.disk")}>
      <div className="grid grid-cols-3 gap-3 max-[520px]:grid-cols-1">
        {spans.map(([label, days]) => {
          const [first, second] = pick(sumDays(rows, days, live));
          return (
            <div key={days} className="min-w-0 rounded-md border border-border bg-surface-2 p-3">
              <div className="stat-label">{label}</div>
              <div className="num truncate text-[15px] font-[650]">
                {network ? "↓ " : `${labels[0]} `}
                {formatBytes(first, units)}
              </div>
              <div className="num truncate text-[12px] text-ink-2">
                {network ? "↑ " : `${labels[1]} `}
                {formatBytes(second, units)}
              </div>
            </div>
          );
        })}
      </div>
      {bars.length > 1 && (
        <Chart
          values={bars}
          color={TONE[kind]}
          variant="bars"
          height={48}
          label={t(network ? "chart.networkTotals" : "chart.diskTotals")}
        />
      )}
      {!network && <TopWritersToday />}
      <p className="hint faint">{t("totals.whileRunning")}</p>
    </Card>
  );
}

/**
 * Who wrote today's bytes. On an SSD writes are what wears the drive, and "the disk wrote 40 GB
 * today" only becomes something to act on once it says which programs did it.
 */
function TopWritersToday() {
  const { units, t, openDetail } = useStore();
  const writers = useLoaded(() => ipc.appRankingToday("write"), [], []);
  const shown = writers.filter((app) => app.writeBytes >= 1024 * 1024).slice(0, 5);
  if (shown.length === 0) return null;
  const peak = Math.max(1, ...shown.map((app) => app.writeBytes));
  return (
    <div className="mt-2">
      <h4 className="section-title">{t("totals.topWriters")}</h4>
      <div className="rows">
        {shown.map((app) => (
          <div
            key={app.key}
            className="row clickable"
            role="button"
            tabIndex={0}
            onClick={() => openDetail(app.key, { key: app.key, name: app.name, exePath: app.exePath, kind: app.kind })}
            onKeyDown={(event) =>
              event.key === "Enter" &&
              openDetail(app.key, { key: app.key, name: app.name, exePath: app.exePath, kind: app.kind })
            }
          >
            <AppIcon name={appLabel(app, t)} seed={app.key} exePath={app.exePath || undefined} />
            <div className="row-main">
              <span className="row-name">{appLabel(app, t)}</span>
              <span className="row-sub">{t(`kind.${app.kind}`)}</span>
            </div>
            <div className="row-meter">
              <Meter ratio={app.writeBytes / peak} color={TONE.disk} />
            </div>
            <span className="row-value num">{formatBytes(app.writeBytes, units)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DiskTab({ search }: { search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "disk");
  const [range, setRange] = useTabState("disk", "range", 3600);
  const apps = useApps();
  if (!snapshot) return <Missing />;
  const d = snapshot.disk;

  return (
    <div className="stack">
      <div className="hero-row">
        <Card className="hero" tone={TONE.disk} title={t("disk.title")}>
          <div className="rate-pair">
            <div>
              <span className="rate-label">{t("label.read")}</span>
              <Tween
                className="huge num"
                value={d.readBytesPerSecond}
                ease={false}
                format={(n) => formatRate(n, units, "storage")}
              />
              <Chart values={d.historyRead} color={TONE.disk} height={54} label={t("chart.diskRead")} />
            </div>
            <div>
              <span className="rate-label">{t("label.write")}</span>
              <Tween
                className="huge num"
                value={d.writeBytesPerSecond}
                ease={false}
                format={(n) => formatRate(n, units, "storage")}
              />
              <Chart values={d.historyWrite} color={TONE.disk} variant="bars" height={54} label={t("chart.diskWrite")} />
            </div>
          </div>
        </Card>
        <Card title={t("disk.title")} tone={TONE.disk}>
          <Stat label={t("label.readToday")} value={formatBytes(d.readBytesToday, units)} sub={t("label.sinceMidnight")} />
          <Stat label={t("label.writeToday")} value={formatBytes(d.writeBytesToday, units)} sub={t("label.sinceMidnight")} />
          <p className="hint faint">{t("disk.dailyHelp")}</p>
          <AvailabilityNote state={d.availability} t={t} />
        </Card>
      </div>

      <Sections
        order={order}
        parts={{
          today: <TotalsCard kind="disk" />,
          volumes: (
            <Card title={t("overview.volumes")}>
              <VolumeList />
            </Card>
          ),
          storageMap: (
            <Card title={t("section.disk.storageMap")}>
              <StorageMapCard />
            </Card>
          ),
          history: (
            <HistoryCard
              range={range}
              onRangeChange={setRange}
              series={[
                { metric: "diskRead", tone: TONE.disk, label: t("label.read"), chartKey: "chart.diskRead" },
                { metric: "diskWrite", tone: TONE.disk, label: t("label.write"), chartKey: "chart.diskWrite" },
              ]}
            />
          ),
          apps: (
            <Card title={t("section.disk.apps")}>
              <AppTable mode="disk" apps={apps} units={units} t={t} seedQuery={search} />
            </Card>
          ),
        }}
      />
    </div>
  );
}

export function NetworkTab({ search }: { search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "network");
  const [range, setRange] = useTabState("network", "range", 3600);
  const apps = useApps();
  if (!snapshot) return <Missing />;
  const n = snapshot.network;

  return (
    <div className="stack">
      <div className="hero-row">
        <Card className="hero" tone={TONE.network} title={t("network.title")}>
          <div className="rate-pair">
            <div>
              <span className="rate-label">{t("label.download")}</span>
              {/* A rate is shown as measured, not eased: the value between two one-second
                  samples is a figure that never happened, so easing it manufactures motion
                  out of noise. Pinning the unit to the window peak was tried and rejected —
                  it left a 10 KB/s upload reading as "0.01 MB/s" for as long as an old spike
                  stayed in the window, which trades a twitch for a loss of resolution. */}
              <Tween
                className="huge num"
                value={n.downloadBytesPerSecond}
                ease={false}
                format={(v) => formatRate(v, units, "network")}
              />
              <Chart values={n.historyDownload} color={TONE.network} height={54} label={t("chart.netDownload")} />
            </div>
            <div>
              <span className="rate-label">{t("label.upload")}</span>
              <Tween
                className="huge num"
                value={n.uploadBytesPerSecond}
                ease={false}
                format={(v) => formatRate(v, units, "network")}
              />
              <Chart values={n.historyUpload} color={TONE.network} variant="bars" height={54} label={t("chart.netUpload")} />
            </div>
          </div>
        </Card>
        <Card title={t("network.title")} tone={TONE.network}>
          <Stat label={t("label.downloadToday")} value={formatBytes(n.downloadBytesToday, units)} sub={t("label.sinceMidnight")} />
          <Stat label={t("label.uploadToday")} value={formatBytes(n.uploadBytesToday, units)} sub={t("label.sinceMidnight")} />
          <Stat label={t("label.connections")} value={String(n.connections)} />
        </Card>
      </div>

      <Sections
        order={order}
        parts={{
          totals: <TotalsCard kind="network" />,
          adapters: (
            <Card title={t("overview.adapters")}>
              <div className="breakdown">
                {n.adapters
                  .filter((a) => !a.isLoopback)
                  .map((a) => {
                    // One row per card: state, how fast the link is, and both directions. The
                    // shared break-row grid is three columns built for a meter, and dropping a
                    // status badge into that meter column stretched it into what looked like an
                    // empty progress bar.
                    return (
                      <div key={a.name} className="adapter-row">
                        <span className="break-label" title={a.name}>
                          {a.name}
                        </span>
                        <Pill className="justify-self-start" tone={a.isUp ? "" : "faint"}>{a.isUp ? t("network.linkUp") : t("network.linkDown")}</Pill>
                        <span className="adapter-speed num faint">
                          {a.linkSpeedBitsPerSecond ? formatLinkSpeed(a.linkSpeedBitsPerSecond, units.locale) : "—"}
                        </span>
                        <span className="adapter-rate num">
                          ↓ {formatRate(a.downloadBytesPerSecond, units, "network")}
                        </span>
                        <span className="adapter-rate num">
                          ↑ {formatRate(a.uploadBytesPerSecond, units, "network")}
                        </span>
                      </div>
                    );
                  })}
                {n.adapters.filter((a) => !a.isLoopback).length === 0 && <p className="empty">{t("state.noData")}</p>}
              </div>
            </Card>
          ),
          history: (
            <HistoryCard
              range={range}
              onRangeChange={setRange}
              series={[
                { metric: "download", tone: TONE.network, label: t("label.download"), chartKey: "chart.netDownload" },
                { metric: "upload", tone: TONE.network, label: t("label.upload"), chartKey: "chart.netUpload" },
              ]}
            />
          ),
          ports: <PortsCard />,
          connections: (
            <Card title={t("section.network.connections")} right={<p className="hint faint">{t("network.perAppHelp")}</p>}>
              <AppTable mode="network" apps={apps} units={units} t={t} seedQuery={search} />
            </Card>
          ),
        }}
      />
    </div>
  );
}

/**
 * Who is listening, on which port, reachable from where. The question a developer asks of
 * netstat several times a day ("what is holding 3000?") answered by name, with the project the
 * process is serving and the way to stop it.
 */
function PortsCard() {
  const { snapshot, t, openDetail, requestQuit } = useStore();
  const [query, setQuery] = useState("");
  const [mine, setMine] = useTabState("network", "portsMine", true);
  if (!snapshot) return null;
  const rows = portRows(snapshot.network.listening ?? [], snapshot.apps)
    .filter((row) => !mine || row.app?.canQuit)
    .filter((row) => portMatches(row, query));
  const scope = (row: (typeof rows)[number]) =>
    row.scope === "network" ? t("network.scopeAll") : row.scope === "local" ? t("network.scopeLocal") : row.address;
  return (
    <Card
      title={t("section.network.ports")}
      right={
        <div className="flex items-center gap-2">
          <input
            className="find"
            aria-label={t("network.portsFilter")}
            placeholder={t("network.portsFilter")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
          <ToggleGroup
            type="single"
            aria-label={t("network.portsScope")}
            value={mine ? "mine" : "all"}
            onValueChange={(next) => next && setMine(next === "mine")}
          >
            <ToggleChip value="mine">{t("network.portsMine")}</ToggleChip>
            <ToggleChip value="all">{t("history.allEvents")}</ToggleChip>
          </ToggleGroup>
        </div>
      }
    >
      <p className="hint faint">{t("network.portsHelp")}</p>
      {rows.length === 0 ? (
        <p className="empty faint">{t("network.portsEmpty")}</p>
      ) : (
        <div className="rows">
          {rows.map((row) => {
            const label = row.app ? appLabel(row.app, t) : `pid ${row.pid}`;
            return (
              <div
                key={`${row.port}:${row.pid}`}
                className="port-row clickable"
                role="button"
                tabIndex={0}
                onClick={() => row.app && openDetail(row.app.key)}
                onKeyDown={(event) => event.key === "Enter" && row.app && openDetail(row.app.key)}
              >
                <span className="port-number num">{row.port}</span>
                <Pill
                  className={`port-scope max-w-full justify-self-start ${
                    row.scope === "network"
                      ? "open !text-[color:var(--badge-warn)]"
                      : "!text-[color:var(--ink-secondary)]"
                  }`}
                  tone={row.scope === "network" ? "warn" : "faint"}
                >
                  <span className="truncate">{scope(row)}</span>
                </Pill>
                <AppIcon
                  name={label}
                  seed={row.app?.key ?? String(row.pid)}
                  exePath={row.app?.exePath || undefined}
                  pid={row.app?.mainPid}
                  hwnd={row.app?.windows.find((window) => window.visible)?.hwnd}
                />
                <span className="port-app">
                  <span className="row-name">{label}</span>
                  {row.app?.project && <span className="row-sub">{row.app.project}</span>}
                </span>
                {row.app?.canQuit ? (
                  <button
                    className="row-quit"
                    aria-label={t("action.quitApp")}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (row.app) requestQuit(row.app);
                    }}
                  >
                    ×
                  </button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/**
 * The GPU tab. A graphics card is watched for three things, how busy it is, how much of its
 * memory is taken, and how hot it runs. Those are the three cards at the top, in that order.
 * The rest answers the two questions those raise: which chip did that (a machine with more
 * than one), and who is doing it.
 */
export function GpuTab({ search }: { search?: string }) {
  const { snapshot, settings, units, t } = useStore();
  const order = visibleSections(settings, "gpu");
  const [range, setRange] = useTabState("gpu", "range", 3600);
  if (!snapshot) return <Missing />;
  const g = snapshot.gpu;
  const load = busiestAdapter(g.adapters);
  const vram = vramAdapter(g.adapters);
  const thermal = thermalAdapter(g.adapters);
  // A name on a card is only worth printing when there is more than one chip to tell apart.
  const several = g.adapters.length > 1;
  const rows = gpuApps(g.perProcess, snapshot.apps, (pid) => t("label.pidName", { pid }));

  return (
    <div className="stack">
      <div className="gpu-row">
        <Card className="hero" tone={TONE.gpu} title={t("gpu.title")}>
          <div className="hero-figure">
            <Tween className="huge num" value={g.totalPercent} format={(n) => formatPercent(n, units.locale)} />
            {load && (
              <span className="faint gpu-caption">
                {load.name}
                {several ? ` · ${t("gpu.busiest")}` : ""}
              </span>
            )}
          </div>
          <Chart values={g.history} ceiling={100} color={TONE.gpu} height={80} label={t("chart.gpu")} />
          <AvailabilityNote state={g.availability} t={t} />
        </Card>

        <GpuVramCard
          vram={vram}
          several={several}
          load={load}
          integratedOnly={g.adapters.length > 0 && g.adapters.every(isIntegrated)}
        />

        <GpuThermalCard
          adapter={thermal}
          hasAdapters={g.adapters.length > 0}
          caption={several && thermal !== load ? thermal?.name : undefined}
        />
      </div>

      <Sections
        order={order}
        parts={{
          adapters: <GpuAdapterTable adapters={g.adapters} />,
          apps: <GpuAppsCard rows={rows} search={search} />,
          history: <HistoryCard range={range} onRangeChange={setRange} series={[{ metric: "gpu", tone: TONE.gpu, chartKey: "chart.gpu" }]} />,
        }}
      />
    </div>
  );
}

/**
 * The card's own video memory. An unreported figure is a dash, not 0%: NVIDIA's DXGI counters
 * report zero usage whether the driver read it or not, and NVML is what makes the real number
 * available. A machine with only an integrated chip has no pool of its own to show.
 */
function GpuVramCard({
  vram,
  several,
  load,
  integratedOnly,
}: {
  vram: GpuAdapter | null;
  several: boolean;
  load: GpuAdapter | null;
  integratedOnly: boolean;
}) {
  const { units, t } = useStore();
  if (!vram) {
    return (
      <Card tone={TONE.gpu} title={t("gpu.vram")}>
        <p className="hint faint">{integratedOnly ? t("gpu.integratedVram") : t("state.noData")}</p>
      </Card>
    );
  }
  const used = vram.dedicatedUsedBytes;
  const measured = used !== null;
  const ratio = vramRatio(vram);
  const total = vram.dedicatedTotalBytes ?? 0;
  return (
    <Card tone={TONE.gpu} title={t("gpu.vram")}>
      <div className="hero-figure">
        <Tween className="huge num" style={{ fontSize: 30 }} value={used} format={(n) => formatBytes(n, units)} />
        <span className="faint gpu-caption">{t("label.ofTotal", { total: formatBytes(total, units) })}</span>
      </div>
      {measured && <Meter ratio={ratio} color={TONE.gpu} />}
      <div className="legend">
        <span>{measured ? formatPercent(ratio * 100, units.locale) : "—"}</span>
        {measured && <span>{t("gpu.free", { value: formatBytes(Math.max(0, total - used), units) })}</span>}
        {vram.sharedUsedBytes ? (
          <span>
            {t("label.shared")} {formatBytes(vram.sharedUsedBytes, units)}
          </span>
        ) : null}
      </div>
      {several && vram !== load && <p className="hint faint">{vram.name}</p>}
    </Card>
  );
}

/**
 * Temperature, fan and live power, which only the vendor library reports (NVML, so NVIDIA
 * cards). Silence would read as nothing to see, so a card that reports none of them says why
 * instead of showing three dashes.
 */
function GpuThermalCard({
  adapter,
  hasAdapters,
  caption,
}: {
  adapter: GpuAdapter | null;
  /** Whether there is a chip at all, which is what tells "not reported" from "nothing here". */
  hasAdapters: boolean;
  caption?: string;
}) {
  const { units, t } = useStore();
  const celsius = adapter?.temperatureC ?? null;
  const hot = celsius !== null && celsius >= GPU_HOT_CELSIUS;
  const heatColor = celsius === null ? undefined : hot ? "var(--m-danger)" : TONE.temperature;
  const hasSensor =
    adapter !== null &&
    (adapter.temperatureC !== null || adapter.fanPercent !== null || adapter.powerWatts !== null);
  return (
    <Card tone={TONE.gpu} title={t("metric.temperature")}>
      {!hasSensor ? (
        <p className="hint faint">{hasAdapters ? t("gpu.noSensors") : t("state.noData")}</p>
      ) : (
        <>
          <div className="hero-figure">
            <Tween
              className="huge num"
              style={{ fontSize: 30, color: heatColor }}
              value={celsius}
              format={(n) => formatTemp(n, units)}
            />
            {celsius !== null && <Pill tone={hot ? "danger" : "faint"}>{t(hot ? "gpu.hot" : "gpu.normal")}</Pill>}
          </div>
          {/* The same 0-110 scale the Temperature tab draws its sensors on, so one card's
              bar can be read against the other's. */}
          {celsius !== null && <Meter ratio={celsius / 110} color={heatColor ?? TONE.temperature} />}
          <div className="legend">
            {adapter?.fanPercent !== null && adapter?.fanPercent !== undefined && (
              <span>
                {adapter.fanPercent > 0
                  ? `${t("label.fan")} ${Math.round(adapter.fanPercent)}%`
                  : t("label.fanStopped")}
              </span>
            )}
            {adapter?.powerWatts !== null && adapter?.powerWatts !== undefined && (
              <span>
                {t("label.powerDraw")} {adapter.powerWatts.toFixed(0)} W
              </span>
            )}
          </div>
          {caption && <p className="hint faint">{caption}</p>}
        </>
      )}
    </Card>
  );
}

/**
 * Every chip with its own load, so a hybrid machine's two adapters are readable against each
 * other. One adapter is not a comparison, and the cards above already carry its figures.
 */
function GpuAdapterTable({ adapters }: { adapters: GpuAdapter[] }) {
  const { units, t } = useStore();
  if (adapters.length < 2) return null;
  return (
    <Card title={t("section.gpu.adapters")} tone={TONE.gpu}>
      <div className="overflow-x-auto">
        <div className="breakdown gpu-adapter-table" role="table" aria-label={t("section.gpu.adapters")}>
          <div className="gpu-adapter-row gpu-adapter-head" role="row">
            <span role="columnheader" />
            <span className="stat-label" role="columnheader">{t("gpu.colLoad")}</span>
            <span className="stat-label" role="columnheader">{t("gpu.vram")}</span>
            <span className="stat-label" role="columnheader">{t("gpu.colTemp")}</span>
            <span className="stat-label" role="columnheader">{t("label.fan")}</span>
            <span className="stat-label" role="columnheader">{t("gpu.colPower")}</span>
          </div>
          {adapters.map((adapter) => {
            const hot = adapter.temperatureC !== null && adapter.temperatureC >= GPU_HOT_CELSIUS;
            return (
              <div key={adapter.index} className="gpu-adapter-row" role="row">
                <span className="break-label truncate" title={adapter.name} role="cell">
                  {adapter.name}
                </span>
                <div className="flex items-center gap-2" role="cell">
                  <div className="flex-1">
                    <Meter ratio={(adapter.utilizationPercent ?? 0) / 100} color={TONE.gpu} />
                  </div>
                  <span className="num w-11">
                    {adapter.utilizationPercent === null
                      ? "—"
                      : formatPercent(adapter.utilizationPercent, units.locale)}
                  </span>
                </div>
                <span className="num whitespace-nowrap" role="cell">
                  {isIntegrated(adapter)
                    ? // A reserved slice of system RAM is not a card's memory, and "0 B / 128 MB"
                      // would read as one that is empty.
                      t("gpu.sharedVram")
                    : adapter.dedicatedTotalBytes
                      ? `${adapter.dedicatedUsedBytes === null ? "—" : formatBytes(adapter.dedicatedUsedBytes, units)} / ${formatBytes(adapter.dedicatedTotalBytes, units)}`
                      : "—"}
                </span>
                <span className="num" role="cell" style={hot ? { color: "var(--m-danger)" } : undefined}>
                  {adapter.temperatureC === null ? "—" : formatTemp(adapter.temperatureC, units)}
                </span>
                <span className="num faint" role="cell">
                  {adapter.fanPercent === null ? "—" : `${Math.round(adapter.fanPercent)}%`}
                </span>
                <span className="num faint" role="cell">
                  {adapter.powerWatts === null ? "—" : `${adapter.powerWatts.toFixed(0)} W`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}

/** Who is using the GPU, by application. A row opens the app the way every other list does. */
function GpuAppsCard({ rows, search }: { rows: GpuAppRow[]; search?: string }) {
  const { units, openDetail, t } = useStore();
  const needle = search?.trim().toLowerCase() ?? "";
  const visibleRows = needle
    ? rows.filter((row) => row.name.toLowerCase().includes(needle) || row.exePath.toLowerCase().includes(needle))
    : rows;
  const peak = Math.max(1, ...visibleRows.map((row) => row.percent));
  return (
    <Card title={t("section.gpu.apps")}>
      <div className="rows">
        {visibleRows.slice(0, 12).map((row) => {
          const open = () => {
            if (row.app) openDetail(row.app.key);
          };
          return (
            <div
              key={row.key}
              className={`row ${row.app ? "clickable" : ""}`}
              role={row.app ? "button" : undefined}
              tabIndex={row.app ? 0 : undefined}
              onClick={open}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  open();
                }
              }}
            >
              <AppIcon name={row.name} seed={row.key} exePath={row.exePath || undefined} />
              <div className="row-main">
                <span className="row-name">{row.name}</span>
                {row.processes > 1 && (
                  <span className="row-sub faint">{t("gpu.processes", { count: row.processes })}</span>
                )}
              </div>
              <div className="row-meter">
                <Meter ratio={row.percent / peak} color={TONE.gpu} />
              </div>
              <span className="row-value num">{formatPercent(row.percent, units.locale, 1)}</span>
            </div>
          );
        })}
        {visibleRows.length === 0 && <p className="empty">{t("state.noData")}</p>}
      </div>
    </Card>
  );
}

const LIBRE_STATES = new Set(["off", "connecting", "ready", "empty", "unauthorized", "failed"] as const);
type LibreState = "off" | "connecting" | "ready" | "empty" | "unauthorized" | "failed";

function ThermalReadings() {
  const { snapshot, t, units } = useStore();
  if (!snapshot) return null;
  const temperature = snapshot.temperature ?? null;
  const gpu = snapshot.gpu ?? null;
  const machine = snapshot.machine ?? null;
  const takenAtMs = snapshot.takenAtMs;
  const libre = temperature?.libre ?? null;
  const libreTemps = Array.isArray(libre?.temperatures)
    ? libre.temperatures.filter((s) => Boolean(s) && typeof s === "object")
    : [];
  const libreFans = Array.isArray(libre?.fans)
    ? libre.fans.filter((f) => Boolean(f) && typeof f === "object")
    : [];
  const sensors = Array.isArray(temperature?.sensors)
    ? temperature.sensors.filter((s) => Boolean(s) && typeof s === "object")
    : [];
  const cpu = libreTemps.filter((s) => s.cpu);
  const board = libreTemps.filter((s) => s.board);
  const libreSource = (id?: string | null) => {
    const clean = typeof id === "string" ? id : "";
    const prefix = clean.split("/").slice(0, -2).join("/");
    return prefix ? `LibreHardwareMonitor · ${prefix}` : "LibreHardwareMonitor";
  };
  const rawLibreState = libre?.state;
  const libreState: LibreState =
    rawLibreState == null
      ? "off"
      : LIBRE_STATES.has(rawLibreState as LibreState)
        ? (rawLibreState as LibreState)
        : "failed";
  const status = t(`temperature.libre.${libreState}`);
  const libreTone =
    libreState === "ready"
      ? "accent"
      : libreState === "connecting"
        ? "warn"
        : libreState === "unauthorized" || libreState === "failed"
          ? "danger"
          : "faint";
  const missing = t("temperature.noReading");
  const degrees = (value: number | null | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? formatTemp(value, units) : missing;
  const row = (key: string, name: string, sourceText: string, value: string) => (
    <div key={key} className="flex items-center justify-between gap-3 border-b border-border py-2.5 last:border-b-0">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="text-[13px] font-medium">{name}</div>
        <div className="mt-0.5 text-[11.5px] text-ink-2">{sourceText}</div>
      </div>
      <span className={value === missing ? "shrink-0 text-right text-[11.5px] text-ink-2" : "num shrink-0 text-lg font-semibold"}>{value}</span>
    </div>
  );
  const rawAdapters = Array.isArray(gpu?.adapters)
    ? gpu.adapters.filter((a): a is GpuAdapter => Boolean(a) && typeof a === "object")
    : [];
  const adapterName = (a: GpuAdapter) => (typeof a.name === "string" && a.name.trim() ? a.name : "GPU");
  // The current NVML bridge matches by name. Equal model names cannot identify individual cards.
  const adapters = [...new Map(rawAdapters.map((a) => [adapterName(a), a])).values()];
  const source = (a: GpuAdapter) => {
    const name = adapterName(a);
    return rawAdapters.filter((other) => adapterName(other) === name).length > 1
      ? t("temperature.sameModel")
      : "GPU · NVIDIA NVML";
  };
  const cpuFallbackName = typeof machine?.chipName === "string" && machine.chipName.trim() ? machine.chipName : "CPU";
  const formatTime = (ms: number | null | undefined) =>
    typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toLocaleTimeString(units.locale) : "—";

  return (
    <>
      <Card title={t("metric.temperature")} tone={TONE.temperature}>
        <div>
          {cpu.length > 0
            ? cpu.map((s, index) =>
                row(
                  s.id ? `${s.id}-${index}` : `cpu-libre-${index}`,
                  (typeof s.label === "string" && s.label.trim()) || (typeof s.id === "string" && s.id) || cpuFallbackName,
                  libreSource(s.id),
                  degrees(s.value),
                ),
              )
            : row("cpu-win", cpuFallbackName, "CPU · Windows", degrees(temperature?.cpuCelsius))}
          {board.length > 0
            ? board.map((s, index) =>
                row(
                  s.id ? `${s.id}-${index}` : `board-libre-${index}`,
                  (typeof s.label === "string" && s.label.trim()) || (typeof s.id === "string" && s.id) || t("temperature.motherboard"),
                  t("temperature.motherboard") + " · " + libreSource(s.id),
                  degrees(s.value),
                ),
              )
            : row("board-libre", t("temperature.motherboard"), "LibreHardwareMonitor", missing)}
          {adapters.map((a, index) =>
            row(
              `gpu-${a.index ?? index}-${index}`,
              adapterName(a),
              typeof a.temperatureC === "number" && Number.isFinite(a.temperatureC) ? source(a) : "GPU",
              degrees(a.temperatureC),
            ),
          )}
          {!adapters.some((a) => typeof a.temperatureC === "number" && Number.isFinite(a.temperatureC)) &&
            ((typeof temperature?.gpuCelsius === "number" && Number.isFinite(temperature.gpuCelsius)) || !adapters.length) &&
            row("gpu-win", "GPU", "Windows", degrees(temperature?.gpuCelsius))}
          {sensors.map((sensor, index) => {
            const sensorId = typeof sensor.id === "string" ? sensor.id : "";
            return row(
              `${sensorId || "sensor"}-${index}`,
              (typeof sensor.label === "string" && sensor.label.trim()) || sensorId || t("metric.temperature"),
              sensorId.startsWith("zone:") ? t("temperature.zone") : sensorId ? "Windows · " + sensorId : "Windows",
              degrees(sensor.celsius),
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-[11.5px] font-medium text-ink-2">LibreHardwareMonitor</span>
          <Pill tone={libreTone}>{status}</Pill>
          {typeof libre?.receivedAtMs === "number" && Number.isFinite(libre.receivedAtMs) && (
            <span className="text-[11.5px] text-ink-2">
              {t("temperature.received", {
                time: formatTime(libre.receivedAtMs),
              })}
            </span>
          )}
        </div>
        <p className="hint faint mt-2">
          {t("temperature.sample", {
            time: formatTime(takenAtMs),
          })}
        </p>
      </Card>
      <Card title={t("temperature.fans")}>
        <div>
          {adapters.map((a, index) => {
            const fanValid = typeof a.fanPercent === "number" && Number.isFinite(a.fanPercent);
            return row(
              `fan-${a.index ?? index}-${index}`,
              adapterName(a),
              fanValid ? source(a) : "GPU",
              fanValid ? formatPercent(a.fanPercent as number, units.locale, 0) : missing,
            );
          })}
          {adapters.map((a, index) =>
            Array.isArray(a.fanTargetRpm)
              ? a.fanTargetRpm.map((rpm, i) =>
                  typeof rpm === "number" && Number.isFinite(rpm)
                    ? row(
                        `target-${a.index ?? index}-${index}-${i}`,
                        adapterName(a) + " · " + t("temperature.target", { count: i + 1 }),
                        source(a),
                        `${rpm} RPM`,
                      )
                    : null,
                )
              : null,
          )}
          {libreFans.map((fan, index) =>
            row(
              fan.id ? `${fan.id}-${index}` : `fan-libre-${index}`,
              (typeof fan.label === "string" && fan.label.trim()) || (typeof fan.id === "string" && fan.id) || t("temperature.fans"),
              libreSource(fan.id),
              typeof fan.value === "number" && Number.isFinite(fan.value) ? `${fan.value} RPM` : missing,
            ),
          )}
          {!libreFans.some((fan) => fan.board) && row("board-fan", t("temperature.board"), "LibreHardwareMonitor", missing)}
        </div>
        <p className="hint faint mt-3">{t("temperature.fanHelp")}</p>
      </Card>
    </>
  );
}

export function BatteryTab() {
  const { snapshot, settings, units, t } = useStore();
  const [range, setRange] = useTabState("battery", "range", 3600);
  const order = visibleSections(settings, "battery");
  if (!snapshot) return <Missing />;
  const b = snapshot.battery ?? null;
  const hasBattery = Boolean(b?.hasBattery);

  return (
    <div className="stack">
      {/* On a machine with no battery there is nothing to report here, and the empty card
          would push the temperature panel the user can actually read below the fold. */}
      {hasBattery && b && (
        <div className="hero-row">
          <Card className="hero" tone={TONE.battery} title={t("battery.title")}>
            <div className="hero-figure">
              <Tween
                className="huge num"
                value={typeof b.chargePercent === "number" && Number.isFinite(b.chargePercent) ? b.chargePercent : null}
                format={(n) => formatPercent(n, units.locale)}
              />
              <span className="faint">{b.isCharging ? t("label.charging") : b.onAcPower ? t("label.onAc") : t("label.timeRemaining")}</span>
            </div>
            <Meter
              ratio={typeof b.chargePercent === "number" && Number.isFinite(b.chargePercent) ? b.chargePercent / 100 : 0}
              color={b.isCritical ? "var(--m-danger)" : TONE.battery}
            />
            <div className="legend">
              <span>
                {t("label.timeRemaining")}{" "}
                {typeof b.remainingSeconds === "number" && Number.isFinite(b.remainingSeconds) && b.remainingSeconds > 0
                  ? formatDuration(b.remainingSeconds, units.locale)
                  : "—"}
              </span>
              {typeof b.powerWatts === "number" && Number.isFinite(b.powerWatts) && (
                <span>{t("label.powerDraw")} {b.powerWatts.toFixed(1)} W</span>
              )}
            </div>
          </Card>
          <Card title={t("label.health")} tone={TONE.battery}>
            {typeof b.healthPercent === "number" && Number.isFinite(b.healthPercent) && (
              <Stat label={t("label.health")} value={formatPercent(b.healthPercent, units.locale)} />
            )}
            {typeof b.cycleCount === "number" && Number.isFinite(b.cycleCount) && (
              <Stat label={t("label.cycles")} value={String(b.cycleCount)} />
            )}
            {typeof b.designCapacityWh === "number" && Number.isFinite(b.designCapacityWh) && (
              <Stat label={t("label.designCapacity")} value={`${b.designCapacityWh.toFixed(0)} Wh`} />
            )}
            {typeof b.fullChargeCapacityWh === "number" && Number.isFinite(b.fullChargeCapacityWh) && (
              <Stat label={t("label.fullCharge")} value={`${b.fullChargeCapacityWh.toFixed(0)} Wh`} />
            )}
            <CapacityTrend />
            <AvailabilityNote state={b.source} t={t} />
          </Card>
        </div>
      )}

      <Sections
        order={order}
        parts={{
          power: (
            <ThermalReadings />
          ),
          history: (
            <HistoryCard
              range={range}
              onRangeChange={setRange}
              series={
                hasBattery
                  ? [{ metric: "battery", tone: TONE.battery, chartKey: "chart.batteryTrend" }]
                  : [{ metric: "temp", tone: TONE.temperature, chartKey: "chart.temperature", label: t("temperature.trend") }]
              }
            />
          ),
        }}
      />
    </div>
  );
}

/** The weekly full-charge readings Windows keeps, as a line: how fast this battery is wearing. */
function CapacityTrend() {
  const { snapshot, units, t } = useStore();
  const points = Array.isArray(snapshot?.battery?.capacityHistory) ? snapshot.battery.capacityHistory : [];
  const trend = capacityTrend(points);
  if (!trend) return null;
  return (
    <div className="stat">
      <span className="stat-label">{t("battery.capacityTrend")}</span>
      <Chart
        values={points.filter((p) => p.designWh > 0).map((p) => (p.fullChargeWh / p.designWh) * 100)}
        ceiling={100}
        color={TONE.battery}
        variant="line"
        height={40}
      />
      <span className="stat-sub">
        {t("battery.capacityTrendRange", {
          from: formatPercent(trend.from, units.locale),
          to: formatPercent(trend.to, units.locale),
          weeks: trend.weeks,
        })}
      </span>
    </div>
  );
}

function VolumeList() {
  const { snapshot, units, t } = useStore();
  if (!snapshot) return null;
  return (
    <div className="breakdown">
      {snapshot.disk.volumes.map((volume) => (
        <div key={volume.id} className="volume">
          <div className="volume-head">
            <strong>{volume.mountPoint}</strong>
            <span className="faint">
              {[
                volume.name,
                volume.fileSystem,
                volume.isSolidState ? t("label.ssd") : null,
                volume.isRemovable ? t("label.removable") : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="num volume-value">
              {formatBytes(volume.freeBytes, units)} {t("label.free")}
            </span>
          </div>
          <Meter ratio={volume.usedBytes / Math.max(1, volume.totalBytes)} color={TONE.disk} />
          <div className="legend">
            <span>{formatBytes(volume.usedBytes, units)} / {formatBytes(volume.totalBytes, units)}</span>
            <span>
              {formatRate(volume.readBytesPerSecond, units, "storage")} {formatRate(volume.writeBytesPerSecond, units, "storage")}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

interface StorageMapEntry {
  result: StorageMap | null;
  scanning: boolean;
  failed: boolean;
  progress: StorageMapProgress | null;
}

const EMPTY_STORAGE_MAP: StorageMapEntry = {
  result: null,
  scanning: false,
  failed: false,
  progress: null,
};

/**
 * Per-volume storage map state kept at module level so switching away from Disk and coming back
 * never drops a finished map or an in-flight scan.
 */
const storageMapMemory = new Map<string, StorageMapEntry>();
const storageMapSubscribers = new Set<() => void>();

function readStorageMap(volumeId: string): StorageMapEntry {
  return storageMapMemory.get(volumeId) ?? EMPTY_STORAGE_MAP;
}

function updateStorageMap(volumeId: string, patch: Partial<StorageMapEntry>) {
  const prev = readStorageMap(volumeId);
  storageMapMemory.set(volumeId, { ...prev, ...patch });
  for (const listener of storageMapSubscribers) listener();
}

/**
 * A treemap of what is taking the space on one volume, laid out by `squarify` and drawn as plain
 * absolutely-positioned boxes. The walk is the expensive part and is only started by the button;
 * the boxes themselves never move on their own, so nothing here runs on the sampler's tick.
 */
function StorageMapCard() {
  const { snapshot, units, t, pushToast } = useStore();
  const volumes = snapshot?.disk.volumes ?? [];
  const [volumeId, setVolumeId] = useTabState<string>("disk", "storageMapVolume", volumes[0]?.id ?? "");

  // A drive can be unplugged between visits; fall back to the first volume that is still there.
  const activeId = volumes.some((v) => v.id === volumeId) ? volumeId : volumes[0]?.id ?? "";

  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((n) => n + 1);
    storageMapSubscribers.add(listener);
    return () => {
      storageMapSubscribers.delete(listener);
    };
  }, []);

  const entry = readStorageMap(activeId);
  const { result, scanning, failed, progress } = entry;

  useEffect(() => {
    // Progress arrives by event; re-subscribing on remount keeps an in-flight scan live.
    return subscribe(() =>
      listenEvent<StorageMapProgress>("storage-map-progress", (event) => {
        const current = readStorageMap(event.volumeId);
        if (current.scanning) updateStorageMap(event.volumeId, { progress: event });
      }),
    );
  }, []);

  const rects = useMemo(() => (result ? squarify(result.boxes.map((box) => box.bytes)) : []), [result]);

  if (volumes.length === 0) return <p className="empty">{t("storageMap.empty")}</p>;

  const scan = () => {
    const targetVolume = activeId;
    updateStorageMap(targetVolume, { scanning: true, failed: false, result: null, progress: null });
    void ipc.storageMapScan(targetVolume).then((outcome) => {
      if (outcome.ok && outcome.value) {
        updateStorageMap(targetVolume, { scanning: false, failed: false, result: outcome.value });
      } else {
        updateStorageMap(targetVolume, { scanning: false, failed: true });
      }
    });
  };

  const cancel = () => {
    void ipc.storageMapCancel();
  };

  const openBox = (path: string) => {
    if (!path) return;
    void ipc.revealInExplorer(path).then((error) => {
      if (error) pushToast({ tone: "danger", text: t("detail.revealFailed", { reason: error }) });
    });
  };

  return (
    <div className="storage-map-card">
      {volumes.length > 1 && (
        <ToggleGroup
          type="single"
          value={activeId}
          onValueChange={(next) => {
            if (next) setVolumeId(next);
          }}
          aria-label={t("section.disk.storageMap")}
        >
          {volumes.map((v) => (
            <ToggleChip key={v.id} value={v.id}>
              {v.mountPoint}
            </ToggleChip>
          ))}
        </ToggleGroup>
      )}

      {scanning ? (
        <div className="storage-map-progress">
          <span className="hint faint">
            {t("storageMap.scanning", {
              files: progress?.files ?? 0,
              bytes: formatBytes(progress?.bytes ?? 0, units),
            })}
          </span>
          <Button variant="chip" onClick={cancel}>
            {t("action.cancel")}
          </Button>
        </div>
      ) : failed ? (
        <>
          <p className="empty">{t("storageMap.failed")}</p>
          <Button variant="chip" onClick={scan}>
            {t("storageMap.scan")}
          </Button>
        </>
      ) : result?.cancelled ? (
        <>
          <p className="hint faint">{t("storageMap.cancelled")}</p>
          <Button variant="chip" onClick={scan}>
            {t("storageMap.scan")}
          </Button>
        </>
      ) : result ? (
        <>
          <div className="storage-map">
            {result.boxes.map((box, i) => {
              const rect = rects[i];
              if (!rect || rect.w <= 0 || rect.h <= 0) return null;
              // A nameless box that is neither free nor unreadable is the measured space that
              // was not one of the biggest folders, folded into one region so the map still
              // covers the whole volume.
              const label = box.free
                ? t("label.free")
                : box.unknown
                  ? t("storageMap.other")
                  : box.name || box.path || t("storageMap.rest");
              const kind = box.free ? "free" : box.unknown ? "unknown" : box.name || box.path ? "named" : "rest";
              const canOpen = Boolean(box.path) && !box.free && !box.unknown;
              const sizeText = formatBytes(box.bytes, units);
              const ariaLabel = canOpen ? `${label}, ${sizeText} — ${t("detail.reveal")}` : `${label}, ${sizeText}`;
              return (
                <div
                  key={`${i}:${box.path}:${kind}`}
                  className={`map-box ${kind}${canOpen ? " clickable" : ""}`}
                  role={canOpen ? "button" : undefined}
                  tabIndex={0}
                  aria-label={ariaLabel}
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.w * 100}%`,
                    height: `${rect.h * 100}%`,
                  }}
                  title={`${label} · ${sizeText}`}
                  onClick={canOpen ? () => openBox(box.path) : undefined}
                  onKeyDown={
                    canOpen
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openBox(box.path);
                          }
                        }
                      : undefined
                  }
                >
                  {rect.w > 0.14 && rect.h > 0.14 && (
                    <>
                      <span className="map-box-name">{label}</span>
                      <span className="map-box-size num">{sizeText}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <p className="hint faint">
            {t("storageMap.reconciled", {
              measured: formatBytes(result.measuredBytes, units),
              used: formatBytes(result.usedBytes, units),
              unreadable: formatBytes(Math.max(0, result.usedBytes - result.measuredBytes), units),
            })}
          </p>
          {result.unreadable > 0 && (
            <p className="hint faint">{t("storageMap.unreadableFolders", { count: result.unreadable })}</p>
          )}
          <Button variant="chip" onClick={scan}>
            {t("storageMap.scan")}
          </Button>
        </>
      ) : (
        <>
          <p className="hint faint">{t("storageMap.help")}</p>
          <Button variant="chip" onClick={scan}>
            {t("storageMap.scan")}
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * "4 minutes ago" rather than a timestamp. The list is read to notice what just happened, and
 * working out how stale a line is from an absolute date is arithmetic nobody wants to do while
 * scanning; the exact time is still there on hover.
 */
function ago(atMs: number, t: Translate): string {
  const seconds = Math.max(0, (Date.now() - atMs) / 1000);
  if (seconds < 60) return t("time.justNow");
  if (seconds < 3600) return t("time.minutesAgo", { count: Math.floor(seconds / 60) });
  if (seconds < 86400) return t("time.hoursAgo", { count: Math.floor(seconds / 3600) });
  return t("time.daysAgo", { count: Math.floor(seconds / 86400) });
}

/** One short sentence for why a process was flagged, from the reading the verdict carries. */
function runawayReason(reason: RunawayReason, t: Translate, units: UnitPrefs): string {
  switch (reason.reason) {
    case "cpuSustained":
      return t("runaway.cpuSustained", {
        duration: formatDuration(reason.sustainedSeconds, units.locale, { short: true }),
      });
    case "projectGone":
      return t("runaway.projectGone");
    case "memoryCeiling":
      return t("runaway.memoryCeiling", { value: formatBytes(reason.memoryBytes, units) });
  }
}

/**
 * The runaway list: one row per dev runtime the watchdog has called stuck, naming it and why.
 * A click opens its detail, where the existing quit path takes over — the watchdog itself never
 * ends anything, and a dismiss keeps the app quiet for the rest of the day.
 */
function RunawayCard({
  runaways,
  onDismiss,
}: {
  runaways: RunawayVerdict[];
  onDismiss: (id: string) => void;
}) {
  const { snapshot, t, units, openDetail } = useStore();
  return (
    <Card title={t("section.overview.runaway")} right={runaways.length > 0 ? <Pill tone="danger">{runaways.length}</Pill> : undefined}>
      <p className="hint faint">{t("overview.runawayHelp")}</p>
      {runaways.length === 0 ? (
        <p className="empty">{t("overview.runawayEmpty")}</p>
      ) : (
        <div className="rows">
          {runaways.map((verdict) => {
            const live = snapshot?.apps.find((a) => a.key === verdict.appKey) ?? null;
            const label = live?.name.trim() || verdict.appName.trim() || verdict.appKey;
            const seed = live ? { key: live.key, name: live.name, exePath: live.exePath, kind: live.kind } : undefined;
            return (
              <div
                key={verdict.id}
                className="row clickable"
                role="button"
                tabIndex={0}
                onClick={() => openDetail(verdict.appKey, seed)}
                onKeyDown={(event) => event.key === "Enter" && openDetail(verdict.appKey, seed)}
              >
                <AppIcon
                  name={label}
                  seed={verdict.appKey}
                  exePath={live?.exePath || undefined}
                  pid={live?.mainPid}
                  hwnd={live?.windows.find((window) => window.visible)?.hwnd}
                />
                <div className="row-main">
                  <span className="row-name">{label}</span>
                  <span className="row-sub">{runawayReason(verdict.reason, t, units)}</span>
                </div>
                <button
                  className="row-quit"
                  aria-label={t("action.dismiss")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDismiss(verdict.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

const INSIGHTS_SHOWN = 12;

function InsightRows({
  insights,
  onDismiss,
}: {
  insights: Insight[];
  onDismiss: (id: string) => void;
}) {
  const { snapshot, t, units, settings, openDetail } = useStore();
  const [expanded, setExpanded] = useState(false);
  const a = settings.alerts;
  const shown = expanded ? insights : insights.slice(0, INSIGHTS_SHOWN);
  // A figure that is not a number is a dash: an old record can carry one, and "0%" would be a
  // reading nobody took.
  const share = (percent: number) => {
    const shown = machineShareDisplay(percent, units);
    return shown === null ? "—" : formatPercent(shown, units.locale);
  };
  // Each line states the measurement and the limit it crossed, because "CPU above 388%" read
  // as though 388% were the threshold. The heat rule has no user-set limit, and it names the
  // busiest application rather than the one heating the machine, so that one says so. Memory
  // growth is a change over a stretch of time and says which stretch; it has no sustained
  // "hold" to report, and nothing here claims it is still going.
  const detail = (insight: Insight) => {
    switch (insight.kind) {
      case "highCpu":
        // Measured against the whole machine, shown in the unit the rest of the window uses.
        return t("alert.highCpu", { value: share(insight.value), limit: share(a.cpuPercent) });
      case "growingMemory":
        return t("alert.growingMemory", {
          value: Number.isFinite(insight.value) ? formatBytes(Math.max(0, insight.value), units) : "—",
          duration: formatDuration(insight.sustainedSeconds, units.locale, { short: true }),
        });
      case "heavyDisk":
        return t("alert.heavyDisk", {
          value: formatRate(insight.value, units, "storage"),
          limit: formatRate(a.diskBytesPerSecond, units, "storage"),
        });
      case "heavyNetwork":
        return t("alert.heavyNetwork", {
          value: formatRate(insight.value, units, "network"),
          limit: formatRate(a.networkBytesPerSecond, units, "network"),
        });
      case "heat":
        return t("alert.heat", { value: formatTemp(insight.value, units) });
    }
  };
  const subline = (insight: Insight) =>
    [
      insight.kind === "growingMemory"
        ? null
        : t("alert.for", { duration: formatDuration(insight.sustainedSeconds, units.locale, { short: true }) }),
      t("alert.lastSeen", { when: ago(insight.atMs, t) }),
      insight.kind === "heat" && insight.appName.trim() ? t("alert.busiest", { name: insight.appName }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      <div className="rows insight-rows">
        {shown.map((insight) => {
          const live = snapshot?.apps.find((a) => a.key === insight.appKey) ?? null;
          const seed = live ? { key: live.key, name: live.name, exePath: live.exePath, kind: live.kind } : undefined;
          const appName = insight.appName.trim();
          return (
            <div
              key={insight.id}
              className="row insight-row clickable"
              role="button"
              tabIndex={0}
              onClick={() => openDetail(insight.appKey, seed)}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  openDetail(insight.appKey, seed);
                }
              }}
            >
              <span className={`kind-dot ${insight.kind}`} />
              <div className="row-main">
                <span className="row-name">
                  {insight.kind === "heat" ? (
                    detail(insight)
                  ) : (
                    <>
                      {appName ? (
                        <>
                          <strong>{appName}</strong>{" "}
                        </>
                      ) : null}
                      {detail(insight)}
                    </>
                  )}
                </span>
                <span className="row-sub faint" title={new Date(insight.atMs).toLocaleString(units.locale)}>
                  {subline(insight)}
                </span>
              </div>
              <div className="insight-actions">
                {insight.repeatCount > 1 && (
                  <Pill tone="faint" className="insight-repeat">
                    ×{insight.repeatCount}
                  </Pill>
                )}
                <button
                  type="button"
                  className="row-quit"
                  aria-label={t("action.dismiss")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDismiss(insight.id);
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {insights.length > INSIGHTS_SHOWN && (
        <Button
          variant="chip"
          className="insight-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? t("overview.worthALookLess") : t("overview.worthALookMore", { count: insights.length })}
        </Button>
      )}
    </>
  );
}

/**
 * The spec's "busiest apps by hour": for each of the last 48 hours, the three apps that used
 * the most, by memory or by CPU. It comes from the hourly record rather than from anything live,
 * so it answers "what was eating the machine at 3am", which the table above cannot.
 *
 * Twelve hours are shown and the rest are one click away: forty-eight rows of three apps would
 * push everything below this card off the screen.
 */
const HOURS_SHOWN = 12;

function HourlyApps() {
  const { units, t } = useStore();
  const rows = useRanking(48);
  const [metric, setMetric] = useTabState<RankingMetric>("overview", "hourMetric", "memory");
  const [expanded, setExpanded] = useState(false);
  const hours = useMemo(() => rankingByHour(rows ?? [], metric), [rows, metric]);
  const shown = expanded ? hours : hours.slice(0, HOURS_SHOWN);
  const now = Date.now();

  const value = (app: RankedApp) => {
    if (metric === "memory") return formatBytes(app.value, units);
    const percent = machineShareDisplay(app.value, units);
    return percent === null ? "—" : formatPercent(percent, units.locale, percent < 10 ? 1 : 0);
  };

  return (
    <Card
      title={t("section.overview.byHour")}
      right={
        <ToggleGroup
          type="single"
          value={metric}
          onValueChange={(next) => {
            if (next) setMetric(next as RankingMetric);
          }}
          aria-label={t("overview.byHourMetric")}
        >
          <ToggleChip value="memory">{t("metric.memory")}</ToggleChip>
          <ToggleChip value="cpu">{t("metric.cpu")}</ToggleChip>
        </ToggleGroup>
      }
    >
      <p className="hint faint">{t("overview.byHourHelp")}</p>
      {rows === null ? (
        <p className="empty">…</p>
      ) : hours.length === 0 ? (
        <p className="empty">{t("overview.byHourEmpty")}</p>
      ) : (
        <>
          <div className="hour-list">
            {shown.map((hour) => (
              <div key={hour.hourStartMs} className="hour-row">
                <span className="hour-label num faint">{formatHourLabel(hour.hourStartMs, now, units.locale)}</span>
                <div className="hour-apps">
                  {hour.apps.map((app) => {
                    const label = appLabel(app, t);
                    return (
                      <span key={app.key} className="hour-app" title={label}>
                        <AppIcon name={label} seed={app.key} exePath={iconPathForKey(app.key)} />
                        <span className="hour-app-name">{label}</span>
                        <span className="hour-app-value num faint">{value(app)}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          {hours.length > HOURS_SHOWN && (
            <Button variant="chip" className="hour-more" onClick={() => setExpanded(!expanded)}>
              {expanded ? t("overview.byHourLess") : t("overview.byHourMore", { count: hours.length })}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

function Missing() {
  const { t } = useStore();
  return <p className="empty">{t("state.noData")}</p>;
}
