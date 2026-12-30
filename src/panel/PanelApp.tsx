import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Pin } from "lucide-react";
import { AppMenu, isMenuKey, menuTarget, type AppMenuTarget } from "../components/AppMenu";
import { appHint, appLabel, canQuit, forLists, holdOrder, orderApps, type AppMetric } from "../lib/apps";
import { gpuApps } from "../lib/gpu";
import { usePins } from "../lib/pins";
import { cleanChipName, cpuDisplay, formatBytes, formatPercent, formatRateShort, formatTemp } from "../lib/format";
import { ipc, listenEvent } from "../lib/ipc";
import { AppIcon, QuitDialog, Toaster, useHeldCeiling } from "../components/ui";
import { Hint, TooltipReset } from "../components/ui/tooltip";
import { useStore } from "../lib/store";
import { fitRows, PANEL_MAX_HEIGHT, panelContentHeight, panelNav, panelSeries, panelTabForKey, panelTiles, panelWindowSize, type PanelTab } from "../lib/panel";
import { SPARK_CEILING, sparkPoints, windowPeak } from "../lib/spark";
import { subscribe } from "../lib/subscribe";
import { headline, type MetricKind, type Snapshot } from "../lib/types";

/**
 * The window draws these through `var(--m-*)`; an SVG stroke cannot read a custom property, so
 * the panel repeats them. They are the dark theme's values — the panel sits on a translucent
 * card on both themes, where the lighter set would wash out.
 */
const HUES: Record<MetricKind, string> = {
  cpu: "#3987e5",
  memory: "#9085e9",
  disk: "#c98500",
  network: "#199e70",
  gpu: "#d55181",
  battery: "#2fa83a",
  temperature: "#c98500",
};

/** The fewest rows the busiest-apps list shows, so a measured room of nothing is not an empty card. */
const MIN_APP_ROWS = 3;

/** The panel's one tab panel: the strip chooses what it shows. */
const PANEL_TAB_PANEL = "panel-tab-panel";

/** The id of a tab in the strip, which the panel it belongs to is named by. */
function panelTabId(id: PanelTab): string {
  return `panel-tab-${id}`;
}

export function PanelApp() {
  const { snapshot, settings, t, units, connected, requestQuit } = useStore();
  const [pinned, setPinned] = useState(false);
  const [tab, setTab] = useState<PanelTab>("top");
  const [tooltipReset, setTooltipReset] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  const [fit, setFit] = useState({ room: 0, rowHeight: 0 });
  const nav = panelNav(snapshot);
  const navKey = nav.join(" ");

  // The digits follow the strip on screen, which changes with the hardware.
  useEffect(() => {
    const strip = navKey.split(" ") as PanelTab[];
    const onKey = (event: KeyboardEvent) => {
      // A dialog that took Escape for itself has already marked it handled; closing the whole
      // panel as well would throw away the answer the dialog was waiting for.
      if (event.key === "Escape" && !event.defaultPrevented) void ipc.hidePanel();
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const target = panelTabForKey(event.key, strip);
      if (target) setTab(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navKey]);

  // Left on a tab the hardware stopped justifying, the panel would show a heading over nothing.
  useEffect(() => {
    if (!navKey.split(" ").includes(tab)) setTab("top");
  }, [navKey, tab]);

  // The window follows the card only when the card's size really changed. This used to run
  // after every snapshot and send the same two numbers across the bridge once a second.
  useEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    let timer = 0;
    const measure = () => {
      timer = 0;
      const style = getComputedStyle(node);
      const px = (value: string) => Number.parseFloat(value) || 0;
      const natural = panelContentHeight(
        [".panel-head", ".panel-metrics", ".panel-apps", ".panel-tabs"].map(
          (selector) => node.querySelector<HTMLElement>(selector)?.scrollHeight ?? 0,
        ),
      );
      const size = panelWindowSize({
        scrollWidth: node.scrollWidth,
        scrollHeight: natural,
        borderX: node.offsetWidth - node.clientWidth,
        borderY: node.offsetHeight - node.clientHeight,
        marginX: px(style.marginLeft) + px(style.marginRight),
        marginY: px(style.marginTop) + px(style.marginBottom),
      });
      const last = lastSize.current;
      if (!(last && last.width === size.width && last.height === size.height)) {
        lastSize.current = size;
        ipc.setPanelSize(size.width, size.height);
      }

      // The row count only matters on the overview tab, where the list exists; the chrome around
      // it is the rest of the card, measured so the room is whatever the screen leaves for rows.
      const list = listRef.current;
      if (list) {
        const row = list.querySelector<HTMLElement>(".panel-app");
        const rowHeight = row ? row.offsetHeight : 0;
        const chrome =
          (node.querySelector<HTMLElement>(".panel-head")?.offsetHeight ?? 0) +
          (node.querySelector<HTMLElement>(".panel-metrics")?.offsetHeight ?? 0) +
          (node.querySelector<HTMLElement>(".panel-tabs")?.offsetHeight ?? 0);
        const listStyle = getComputedStyle(list);
        const listInset =
          px(listStyle.paddingTop) + px(listStyle.paddingBottom) + px(listStyle.borderTopWidth);
        const marginY = px(style.marginTop) + px(style.marginBottom);
        const room = Math.min(PANEL_MAX_HEIGHT, window.screen.availHeight) - marginY - chrome - listInset;
        setFit((prev) => (prev.room === room && prev.rowHeight === rowHeight ? prev : { room, rowHeight }));
      }
    };
    // A tab switch or a row appearing is a burst of layout changes; it settles into one resize.
    const schedule = () => {
      if (!timer) timer = window.setTimeout(measure, 50);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  // The panel is hidden, never unmounted, so whatever tooltip was up when it lost focus would
  // otherwise greet the next opening. Close them on the way out and again on the way in.
  useEffect(() => {
    const reset = () => {
      setTooltipReset((n) => n + 1);
      // A hidden window gets no pointerleave, so the held order would outlive the visit.
      pointerInside.current = false;
      setHeld(null);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") reset();
    };
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", onVisibility);
    const stop = subscribe(() => listenEvent("panel-shown", reset));
    return () => {
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, []);

  // The same rules as the window's lists: the setting decides whether Windows' own processes
  // appear, pins come first, and the order holds while the pointer is over the rows so the ×
  // does not slide to another app between two samples.
  const [pins, togglePin] = usePins();
  const [held, setHeld] = useState<string[] | null>(null);
  const [menu, setMenu] = useState<AppMenuTarget | null>(null);
  const pointerInside = useRef(false);
  const listApps = useMemo(
    () => forLists(snapshot?.apps ?? [], settings.showSystemAppsInLists),
    [snapshot, settings.showSystemAppsInLists],
  );
  const appMetric: AppMetric =
    tab === "cpu" ? "cpu" : tab === "disk" ? "disk" : tab === "network" ? "connections" : "memory";
  const ordered = useMemo(() => orderApps(listApps, pins, appMetric), [listApps, pins, appMetric]);
  const latest = useRef(ordered);
  latest.current = ordered;
  const apps = useMemo(() => {
    const heldRows = holdOrder(ordered, held);
    if (tab !== "top") return heldRows.slice(0, 4);
    const max = heldRows.slice(0, 6);
    return max.slice(0, fitRows(fit.room, fit.rowHeight, max.length, MIN_APP_ROWS));
  }, [ordered, held, fit, tab]);
  const topGpuApps = useMemo(
    () =>
      tab === "gpu" && snapshot
        ? gpuApps(snapshot.gpu.perProcess, listApps, (pid) => t("label.pidName", { pid })).slice(0, 4)
        : [],
    [tab, snapshot, listApps, t],
  );
  const closeMenu = useCallback(() => {
    setMenu(null);
    if (!pointerInside.current) setHeld(null);
  }, []);
  // A pin or tab change is the user's own doing: refresh the held order at once.
  const pinsKey = pins.join("\u000a");
  useEffect(() => {
    setHeld((current) => (current ? latest.current.map((a) => a.key) : null));
  }, [pinsKey, tab]);

  const tiles = snapshot ? panelTiles(settings.panel.tiles, snapshot) : [];
  const shown: MetricKind[] = tab === "top" ? tiles : [tab];
  const chip = snapshot ? cleanChipName(snapshot.machine.chipName) : "";
  // A tab strip is read out by its name, so the strip has one.
  const tabsLabel = t("panel.tabs");

  return (
    <TooltipReset.Provider value={tooltipReset}>
    <div className="panel" ref={bodyRef}>
      <header className="panel-head">
        <span className="brand">
          <span className="brand-dot" />
          Meerkat
        </span>
        <span className="panel-machine">
          {snapshot ? (
            <>
              {/* The whole name, marks stripped, cut by the box rather than by a word count. */}
              <Hint label={chip}>
                <span className="panel-chip">{chip}</span>
              </Hint>
              <span className="panel-total num">{formatBytes(snapshot.machine.totalMemoryBytes, units)}</span>
            </>
          ) : (
            t("state.noData")
          )}
        </span>
        <Hint label={t("panel.pin")}>
          <button
            className={`icon-btn ${pinned ? "on" : ""}`}
            aria-label={t("panel.pin")}
            aria-pressed={pinned}
            onClick={() => {
              const next = !pinned;
              setPinned(next);
              ipc.setPanelPinned(next);
            }}
          >
            <Pin size={13} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </Hint>
        <Hint label={t("panel.openWindow")}>
          <button className="icon-btn" aria-label={t("panel.openWindow")} onClick={() => void ipc.showWindow()}>
            <Maximize2 size={13} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </Hint>
      </header>

      {/* The tab strip's content: the tiles and the rows below belong to the tab that is
          chosen, so they are one panel that the chosen tab names. The flex settings are the
          card's own (the metrics keep their height, the rows give up theirs), so wrapping them
          costs the panel nothing. */}
      <div
        role="tabpanel"
        id={PANEL_TAB_PANEL}
        aria-labelledby={panelTabId(tab)}
        className="flex min-h-0 grow shrink basis-auto flex-col"
      >
        <div className={`panel-metrics ${settings.panel.layout}`}>
          {snapshot &&
            shown.map((metric) =>
              settings.panel.layout === "list" ? (
                <ListRow key={metric} metric={metric} snapshot={snapshot} t={t} units={units} />
              ) : (
                <Tile key={metric} metric={metric} snapshot={snapshot} t={t} units={units} />
              ),
            )}
        </div>

        {(tab === "top" || tab === "cpu" || tab === "memory" || tab === "disk" || tab === "network") && (
          <div
            className="panel-apps"
            ref={listRef}
            onPointerEnter={() => {
              pointerInside.current = true;
              setHeld((current) => current ?? latest.current.map((a) => a.key));
            }}
            onPointerLeave={() => {
              pointerInside.current = false;
              if (!menu) setHeld(null);
            }}
          >
            {apps.map((app) => {
              const label = appLabel(app, t);
              const primaryFigure =
                tab === "disk"
                  ? formatRateShort(app.readBytesPerSecond + app.writeBytesPerSecond, units, "storage")
                  : tab === "network"
                    ? String(app.connections)
                    : formatBytes(app.memoryBytes, units);
              const secondaryFigure =
                tab === "disk" || tab === "network"
                  ? ""
                  : formatPercent(cpuDisplay(app.cpuPercent, units), units.locale);
              return (
                <Hint key={app.key} className="max-w-[320px] whitespace-pre-line break-all" label={appHint(app, t)}>
                  <div
                    className={`panel-app clickable ${pins.includes(app.key) ? "pinned" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => void ipc.showWindow(`app:${app.key}`)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setMenu(menuTarget(app, label, event.currentTarget, event));
                    }}
                    onKeyDown={(event) => {
                      if (isMenuKey(event)) {
                        event.preventDefault();
                        setMenu(menuTarget(app, label, event.currentTarget));
                      } else if (event.key === "Enter" || event.key === " ") {
                        // Space opens the app as well as Enter: a row that says it is a button
                        // has to behave like one, and Space is the key a button answers to.
                        event.preventDefault();
                        void ipc.showWindow(`app:${app.key}`);
                      }
                    }}
                  >
                    <AppIcon
                      name={label}
                      seed={app.key}
                      exePath={app.exePath || undefined}
                      pid={app.mainPid}
                      hwnd={app.windows.find((window) => window.visible)?.hwnd}
                    />
                    <span className="panel-app-name">{label}</span>
                    <span className="panel-app-mem num">{primaryFigure}</span>
                    <span className="panel-app-cpu num">{secondaryFigure}</span>
                    {canQuit(app) ? (
                      <Hint label={t("action.quitApp")}>
                        <button
                          className="row-quit"
                          tabIndex={-1}
                          aria-label={t("action.quitApp")}
                          onClick={(event) => {
                            event.stopPropagation();
                            requestQuit(app);
                          }}
                        >
                          ×
                        </button>
                      </Hint>
                    ) : (
                      // Holds the column so the figures stay aligned with the rows that have a ×.
                      <span aria-hidden />
                    )}
                  </div>
                </Hint>
              );
            })}
            {apps.length === 0 && <p className="empty faint">{connected ? "" : t("state.noData")}</p>}
            {tab !== "top" && (
              <button
                type="button"
                className="panel-open-tab"
                onClick={() => void ipc.showWindow(tab)}
              >
                {t("panel.openTab", { name: t(`metric.${tab}`) })}
              </button>
            )}
          </div>
        )}
        {tab === "gpu" && (
          <div className="panel-apps">
            {topGpuApps.map((row) => (
              <div
                key={row.key}
                className={`panel-app ${row.app ? "clickable" : ""}`}
                role={row.app ? "button" : undefined}
                tabIndex={row.app ? 0 : undefined}
                onClick={() => row.app && void ipc.showWindow(`app:${row.app.key}`)}
                onKeyDown={(event) => {
                  if (row.app && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    void ipc.showWindow(`app:${row.app.key}`);
                  }
                }}
              >
                <AppIcon name={row.name} seed={row.key} exePath={row.exePath || undefined} />
                <span className="panel-app-name">{row.name}</span>
                <span className="panel-app-mem num" />
                <span className="panel-app-cpu num">{formatPercent(row.percent, units.locale, 1)}</span>
                <span aria-hidden />
              </div>
            ))}
            {topGpuApps.length === 0 && <p className="empty faint">{t("state.noData")}</p>}
            <button type="button" className="panel-open-tab" onClick={() => void ipc.showWindow("gpu")}>
              {t("panel.openTab", { name: t("metric.gpu") })}
            </button>
          </div>
        )}
        {(tab === "battery" || tab === "temperature") && (
          <div className="panel-apps">
            <button type="button" className="panel-open-tab" onClick={() => void ipc.showWindow("battery")}>
              {t("panel.openTab", { name: t(`metric.${tab}`) })}
            </button>
          </div>
        )}
      </div>
      {menu && (
        <AppMenu
          target={menu}
          pinned={pins.includes(menu.app.key)}
          onTogglePin={togglePin}
          onClose={closeMenu}
        />
      )}

      <nav className="panel-tabs" role="tablist" aria-label={tabsLabel}>
        {nav.map((id) => (
          <button
            key={id}
            role="tab"
            id={panelTabId(id)}
            aria-controls={PANEL_TAB_PANEL}
            aria-selected={tab === id}
            className={tab === id ? "on" : ""}
            onClick={() => setTab(id)}
          >
            {id === "top" ? t("tab.overview") : t(`metric.${id}`)}
          </button>
        ))}
      </nav>
      <QuitDialog />
      <Toaster />
    </div>
    </TooltipReset.Provider>
  );
}

/**
 * The last minute of one metric. Percentages sit on a fixed 0–100 scale, where an idle machine
 * draws a line near the floor; rates scale to what the minute held, with a ceiling that only
 * comes down after a few calm samples so the line does not bounce.
 */
function Spark({ metric, snapshot, height, className, strokeWidth }: {
  metric: MetricKind;
  snapshot: Snapshot;
  height: number;
  className: string;
  strokeWidth: number;
}) {
  const values = panelSeries(metric, snapshot);
  const held = useHeldCeiling(windowPeak(values));
  const ceiling = SPARK_CEILING[metric] ?? held;
  return (
    <svg className={className} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none">
      <polyline
        points={sparkPoints(values, 100, height, ceiling)}
        fill="none"
        stroke={HUES[metric]}
        strokeWidth={strokeWidth}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Tile({
  metric,
  snapshot,
  t,
  units,
}: {
  metric: MetricKind;
  snapshot: Snapshot;
  t: ReturnType<typeof useStore>["t"];
  units: ReturnType<typeof useStore>["units"];
}) {
  const destination = metric === "temperature" ? "battery" : metric;
  return (
    <div
      className="tile clickable"
      role="button"
      tabIndex={0}
      aria-label={t("panel.openTab", { name: t(`metric.${metric}`) })}
      style={{ ["--hue" as string]: HUES[metric] }}
      onClick={() => void ipc.showWindow(destination)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void ipc.showWindow(destination);
        }
      }}
    >
      <span className="tile-label">{t(`metric.${metric}`)}</span>
      <span className="tile-value num">{textFor(metric, snapshot, units)}</span>
      <Spark metric={metric} snapshot={snapshot} height={22} className="tile-spark" strokeWidth={1.2} />
    </div>
  );
}

function ListRow({
  metric,
  snapshot,
  t,
  units,
}: {
  metric: MetricKind;
  snapshot: Snapshot;
  t: ReturnType<typeof useStore>["t"];
  units: ReturnType<typeof useStore>["units"];
}) {
  const destination = metric === "temperature" ? "battery" : metric;
  return (
    <div
      className="list-row clickable"
      role="button"
      tabIndex={0}
      aria-label={t("panel.openTab", { name: t(`metric.${metric}`) })}
      style={{ ["--hue" as string]: HUES[metric] }}
      onClick={() => void ipc.showWindow(destination)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void ipc.showWindow(destination);
        }
      }}
    >
      <span className="list-label">{t(`metric.${metric}`)}</span>
      <span className="list-value num">{textFor(metric, snapshot, units)}</span>
      <Spark metric={metric} snapshot={snapshot} height={14} className="list-spark" strokeWidth={1} />
    </div>
  );
}

/** A reading the hardware did not give is a dash, never a zero that looks measured. */
function textFor(metric: MetricKind, snapshot: Snapshot, units: ReturnType<typeof useStore>["units"]): string {
  switch (metric) {
    case "cpu":
      return formatPercent(snapshot.cpu.totalPercent, units.locale);
    case "memory":
      return snapshot.memory.totalBytes
        ? `${formatPercent(headline("memory", snapshot), units.locale)} · ${formatBytes(snapshot.memory.inUseBytes, units)}`
        : "—";
    case "disk":
      return `↓${formatRateShort(snapshot.disk.readBytesPerSecond, units, "storage")} ↑${formatRateShort(snapshot.disk.writeBytesPerSecond, units, "storage")}`;
    case "network":
      return `↓${formatRateShort(snapshot.network.downloadBytesPerSecond, units, "network")} ↑${formatRateShort(snapshot.network.uploadBytesPerSecond, units, "network")}`;
    case "gpu":
      return snapshot.gpu.totalPercent === null ? "—" : formatPercent(snapshot.gpu.totalPercent, units.locale);
    case "battery":
      return snapshot.battery.hasBattery && snapshot.battery.chargePercent !== null
        ? formatPercent(snapshot.battery.chargePercent, units.locale)
        : "—";
    case "temperature":
      return snapshot.temperature.hottest !== null ? formatTemp(snapshot.temperature.hottest, units) : "—";
  }
}
