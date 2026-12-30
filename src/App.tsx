import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatBytes, formatDuration } from "./lib/format";
import { ipc, listenEvent, listenNavigate } from "./lib/ipc";
import { isMonitor, monitorTabs, sectionFor, SECTIONS, type Section, isTabId, openingTab, readLastTab, shortcutHint, tabForShortcut, writeLastTab } from "./lib/navigation";
import { perfTargetLabel } from "./lib/perf";
import { subscribe } from "./lib/subscribe";
import { TAB_LABEL } from "./i18n";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Button } from "./components/ui/button";
import { Hint } from "./components/ui/tooltip";
import { useStore, type AppSeed } from "./lib/store";
import { powerTabMode, type PerfStatus, type TabId } from "./lib/types";
import { BatteryTab, CpuTab, DiskTab, GpuTab, MemoryTab, NetworkTab, OverviewTab } from "./components/tabs";
import { QuitDialog, Toaster } from "./components/ui";
import { SettingsPages } from "./components/settings";
import { SoundTab } from "./components/sound";
import { BluetoothTab } from "./components/bluetooth";
import { AppDetailSheet } from "./components/app-detail";
import { HistoryTab } from "./components/history";
import { PerfTab } from "./components/perf";
import { ScreenTime } from "./components/ScreenTime";
import { Sidebar, type SidebarMode } from "./components/Sidebar";
import { Copy, LayoutDashboard, Minus, PanelLeft, PanelLeftClose, PanelLeftOpen, Search, Square, X } from "lucide-react";
import { isToolPage, StartupManager, ToolPage, ToolsTab } from "./components/tools";

/** The hue each tab wears in the bar's dot and, when it is on screen, its fill. */
const TAB_TONE: Record<string, string> = {
  overview: "var(--accent)",
  history: "var(--accent)",
  cpu: "var(--m-cpu)",
  memory: "var(--m-memory)",
  disk: "var(--m-disk)",
  network: "var(--m-network)",
  gpu: "var(--m-gpu)",
  battery: "var(--m-battery)",
};

const APP_TABLE_TABS = new Set<string>(["overview", "cpu", "memory", "disk", "network", "gpu"]);

function resolveSearchTab(currentTab: string, visibleIds: readonly string[], onOverlay: boolean): TabId {
  if (!onOverlay && APP_TABLE_TABS.has(currentTab) && visibleIds.includes(currentTab)) {
    return currentTab as TabId;
  }
  if (visibleIds.includes("memory")) return "memory";
  if (visibleIds.includes("overview")) return "overview";
  const first = visibleIds.find((id) => APP_TABLE_TABS.has(id));
  return (first ?? "memory") as TabId;
}

/**
 * `?tab=` lets a probe open the window on a given page; it outranks the setting.
 *
 * The id may name a monitoring tab or a page of the Tools section: those pages used to be
 * tabs of the window's own bar, and a link written back then still opens the page it names.
 * An id this build does not have opens nothing, and the window opens on the overview.
 */
const SIDEBAR_MODE_KEY = "meerkat.sidebarMode";
const COLD_DEST_CONSUMED_KEY = "meerkat.coldDestConsumed";

declare global {
  interface Window {
    __MEERKAT_DEST__?: string;
  }
}

function readSidebarMode(): SidebarMode {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(SIDEBAR_MODE_KEY);
    return raw === "compact" || raw === "hidden" ? raw : "expanded";
  } catch {
    return "expanded";
  }
}

function isCompactViewport(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 940px)").matches
    : false;
}

function nextSidebarMode(mode: SidebarMode, narrow: boolean): SidebarMode {
  if (narrow) return mode === "hidden" ? "expanded" : "hidden";
  return mode === "expanded" ? "compact" : mode === "compact" ? "hidden" : "expanded";
}

function isNavigableDestination(id: string | null | undefined): id is string {
  return isTabId(id) || id === "screen" || isToolPage(id);
}

function readRawDestination(search: string = window.location.search): { dest: string | null; fromQuery: boolean } {
  const queryDest = new URLSearchParams(search).get("dest");
  const injected =
    typeof window !== "undefined" && typeof window.__MEERKAT_DEST__ === "string"
      ? window.__MEERKAT_DEST__
      : null;
  if (injected) return { dest: injected, fromQuery: queryDest !== null };
  return { dest: queryDest, fromQuery: queryDest !== null };
}

function isColdDestConsumed(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(COLD_DEST_CONSUMED_KEY) === "1";
  } catch {
    return false;
  }
}

function readColdDestination(search: string = window.location.search): string | null {
  const { dest, fromQuery } = readRawDestination(search);
  if (!dest) return null;
  // Tauri's initialization_script re-runs on reload after ?dest= has already been cleared.
  if (!fromQuery && isColdDestConsumed()) return null;
  return dest;
}

function fallbackSeedForKey(key: string): AppSeed {
  const leaf = key.split(/[\\/]/).filter(Boolean).pop() ?? key;
  const name = leaf.replace(/\.exe$/i, "") || key;
  return {
    key,
    name,
    exePath: /[\\/]/.test(key) ? key : "",
    kind: "app",
  };
}

export function fromUrl(search: string = window.location.search): string | null {
  const requested = new URLSearchParams(search).get("tab");
  return isNavigableDestination(requested) ? requested : null;
}

export default function App() {
  const {
    snapshot,
    settings,
    settingsLoaded,
    t,
    units,
    connected,
    pendingQuit,
    detailKey,
    openDetail,
    requestQuit,
    pushToast,
  } = useStore();
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(() => readSidebarMode());
  const [narrowViewport, setNarrowViewport] = useState<boolean>(() => isCompactViewport());
  const [coldDest] = useState<string | null>(() => readColdDestination());
  const [tab, setTab] = useState<string>(() => {
    const direct = fromUrl();
    if (direct) return direct;
    return coldDest && isNavigableDestination(coldDest) ? coldDest : "overview";
  });
  // Read during the first render, before the effect below can record the tab the window
  // merely started on as if it had been the user's choice.
  const [launchLastTab] = useState(() => readLastTab());
  const openingApplied = useRef(false);
  // The navigate listener is registered once; it reads the newest snapshot through this.
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<null | "general" | "layout" | "about">(() =>
    coldDest === "settings" ? "general" : null,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 940px)");
    const sync = () => setNarrowViewport(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const cycleSidebarMode = () => {
    setSidebarMode((prev) => {
      const next = nextSidebarMode(prev, isCompactViewport());
      try {
        localStorage.setItem(SIDEBAR_MODE_KEY, next);
      } catch {
        // Ignore storage quota or restricted profiles.
      }
      return next;
    });
  };
  const lastMonitor = useRef("overview");
  const section = sectionFor(tab, page !== null);
  const toolsDetail = section === "tools" && tab !== "tools";
  const backToTools = () => {
    setTab("tools");
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-tool="' + tab + '"]')?.focus());
  };
  const [maximized, setMaximized] = useState(false);
  const [perfStatus, setPerfStatus] = useState<PerfStatus | null>(null);
  const wasPerfActive = useRef<boolean | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const pageRef = useRef(page);
  pageRef.current = page;

  // Global perf-status listener so Ctrl+Alt+P shows a live recording badge from any tab
  // and notifies when a session finishes while away from the Performance tab.
  useEffect(() => {
    let alive = true;
    void ipc.perfStatus().then((initial) => {
      if (!alive) return;
      wasPerfActive.current = initial.active;
      setPerfStatus(initial);
    });
    const stop = subscribe(() =>
      listenEvent<PerfStatus>("perf-status", (next) => {
        if (!alive) return;
        const previous = wasPerfActive.current;
        wasPerfActive.current = next.active;
        setPerfStatus(next);
        if (!next.active && previous === true && (tabRef.current !== "perf" || pageRef.current !== null)) {
          pushToast({
            tone: "ok",
            text: t("perf.saved"),
            action: {
              label: t("perf.report.open"),
              run: () => {
                setPage(null);
                setTab("perf");
              },
            },
          });
        }
      }),
    );
    return () => {
      alive = false;
      stop();
    };
  }, [pushToast, t]);

  // The window has no frame, so its own buttons have to show the real state.
  useEffect(() => {
    if (!ipc.enabled) return;
    let alive = true;
    const sync = () => void ipc.isMaximized().then((value) => alive && setMaximized(value));
    sync();
    window.addEventListener("resize", sync);
    return () => {
      alive = false;
      window.removeEventListener("resize", sync);
    };
  }, []);

  // A desktop has no battery; the power tab keeps its temperature content and is called
  // Temperature instead, and only vanishes when there is neither.
  const powerMode = powerTabMode(snapshot);

  // "Open window on" used to be read in the initial state, i.e. before the settings had loaded,
  // so it was always the fallback's Overview and the setting did nothing. It is applied once,
  // when the real settings first arrive.
  useEffect(() => {
    if (openingApplied.current || !settingsLoaded) return;
    openingApplied.current = true;
    if (fromUrl() || coldDest) return;
    setTab(openingTab(settings.openWindowOn, launchLastTab, settings.window.tabs, powerMode === "hidden"));
  }, [settingsLoaded, settings.openWindowOn, settings.window.tabs, launchLastTab, powerMode, coldDest]);

  // Consume cold-launch destination once and scrub ?dest= / window.__MEERKAT_DEST__ so reload
  // does not replay actions while preserving ?tab=.
  useEffect(() => {
    if (typeof window !== "undefined") {
      if ("__MEERKAT_DEST__" in window) {
        delete window.__MEERKAT_DEST__;
      }
      const params = new URLSearchParams(window.location.search);
      if (params.has("dest")) {
        params.delete("dest");
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
        try {
          window.history.replaceState(window.history.state, "", nextUrl);
        } catch {
          // Ignore restricted history environments.
        }
      }
    }
    if (!coldDest) return;
    try {
      sessionStorage.setItem(COLD_DEST_CONSUMED_KEY, "1");
    } catch {
      // Ignore restricted storage contexts.
    }
  }, [coldDest]);

  // Apply cold-launch destinations (app:..., quit:...) passed when the main window is recreated
  // on demand, waiting for a non-null snapshot before resolving quit:<key> or enriching app:<key>.
  const coldAppOpened = useRef(false);
  const coldAppSeeded = useRef(false);
  const coldQuitHandled = useRef(false);
  useEffect(() => {
    if (!coldDest) return;
    if (coldDest.startsWith("app:")) {
      const key = coldDest.slice(4);
      if (!coldAppOpened.current) {
        coldAppOpened.current = true;
        const found = snapshot?.apps.find((a) => a.key === key);
        if (found) coldAppSeeded.current = true;
        openDetail(key, found ?? fallbackSeedForKey(key));
      } else if (!coldAppSeeded.current && snapshot && detailKey === key) {
        const found = snapshot.apps.find((a) => a.key === key);
        if (found) {
          coldAppSeeded.current = true;
          openDetail(key, found);
        }
      }
    } else if (coldDest.startsWith("quit:") && !coldQuitHandled.current) {
      if (!snapshot) return;
      coldQuitHandled.current = true;
      const key = coldDest.slice(5);
      const found = snapshot.apps.find((a) => a.key === key);
      if (found) requestQuit(found);
    }
  }, [coldDest, snapshot, detailKey, openDetail, requestQuit]);

  useEffect(() => {
    if (openingApplied.current) writeLastTab(tab === "startup" ? "tools" : tab);
    if (isMonitor(tab)) lastMonitor.current = tab;
  }, [tab]);

  useEffect(
    () =>
      subscribe(() =>
        listenNavigate((destination) => {
          if (destination === "settings") setPage("general");
          // The tray panel's app rows open that app's detail here.
          else if (destination.startsWith("app:")) {
            const key = destination.slice(4);
            const found = latest.current?.apps.find((a) => a.key === key);
            setPage(null);
            openDetail(key, found ?? fallbackSeedForKey(key));
          }
          // An AI assistant asked to quit an app (mcp.rs); the user answers the usual confirmation.
          else if (destination.startsWith("quit:")) {
            const key = destination.slice(5);
            const app = latest.current?.apps.find((a) => a.key === key);
            if (app) {
              requestQuit(app);
            } else {
              // Hidden windows miss live ticks, so pull a fresh snapshot before giving up.
              void ipc.snapshot().then((fresh) => {
                const found = fresh?.apps.find((a) => a.key === key);
                if (found) requestQuit(found);
              });
            }
          } else if (isNavigableDestination(destination)) {
            setPage(null);
            setTab(destination);
          }
        }),
      ),
    [openDetail, requestQuit],
  );

  const tabs = monitorTabs(settings.window.tabs, powerMode === "hidden");
  const shownIds = tabs.map((x) => x.id);
  const shownKey = shownIds.join(" ");
  const firstMonitor = shownIds.includes("overview") ? "overview" : shownIds[0];
  // Tray links, overview cards and search can explicitly open a hidden monitor.
  // Show it while selected, without changing saved ordering or shortcut numbers.
  const transient = isMonitor(tab) && !shownIds.includes(tab) && !(tab === "battery" && powerMode === "hidden");
  const renderedIds = transient ? [...shownIds, tab] : shownIds;
  const selectSection = (next: Section) => {
    if (next === "settings") {
      setPage("general");
      return;
    }
    setPage(null);
    setTab(next === "monitor" ? (shownIds.includes(lastMonitor.current) ? lastMonitor.current : firstMonitor) : next);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || pendingQuit || document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        const next = SECTIONS[Number(event.key) - 1];
        selectSection(next);
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-section="' + next + '"]')?.focus());
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        cycleSidebarMode();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        const target = resolveSearchTab(tabRef.current, shownIds, section !== "monitor");
        setPage(null);
        setTab(target);
        window.setTimeout(() => document.querySelector<HTMLInputElement>(".titlebar .find")?.focus(), 30);
      }
      if (event.key === "Escape") {
        if (toolsDetail) {
          backToTools();
          return;
        }
        if (page) setPage(null);
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key === "0") {
          event.preventDefault();
          setPage(null);
          setTab("tools");
          return;
        }
        const target = tabForShortcut(event.key, shownIds);
        if (target) {
          event.preventDefault();
          setPage(null);
          setTab(target);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shownKey, page, pendingQuit, tab]);

  const previousIds = useRef<string[]>([]);
  useEffect(() => {
    if (!settingsLoaded) return;
    const previous = previousIds.current;
    previousIds.current = shownIds;
    setTab(current => previous.includes(current) && !shownIds.includes(current) ? firstMonitor : current);
  }, [shownKey, settingsLoaded, firstMonitor]);

  useEffect(() => {
    if (tab === "battery" && powerMode === "hidden") setTab(firstMonitor);
  }, [tab, powerMode, firstMonitor]);

  const uptime = snapshot ? formatDuration(snapshot.machine.uptimeSeconds, units.locale, { short: true }) : "—";

  const summary = useMemo(() => {
    if (!snapshot) return "";
    const m = snapshot.machine;
    return [
      m.chipName,
      `${m.physicalCores ?? "?"}/${m.logicalCores}`,
      formatBytes(m.totalMemoryBytes, units),
      t("machine.up", { duration: uptime }),
    ]
      .filter(Boolean)
      .join("  ·  ");
  }, [snapshot, units, uptime, t]);

  const perfTarget = perfStatus?.active
    ? perfTargetLabel(
        { mode: perfStatus.mode, name: perfStatus.targetName },
        t(perfStatus.mode === "app" ? "perf.mode.app" : "perf.mode.foreground"),
      )
    : null;

  const effectiveSidebarMode = narrowViewport && sidebarMode === "expanded" ? "compact" : sidebarMode;
  const sidebarToggleKey =
    effectiveSidebarMode === "expanded"
      ? "nav.sidebar.compact"
      : effectiveSidebarMode === "compact"
        ? "nav.sidebar.hide"
        : "nav.sidebar.expand";

  return (
    <Tabs
      className="shell"
      value={section === "monitor" ? tab : ""}
      onValueChange={setTab}
    >
      <header
        className="titlebar"
        data-tauri-drag-region
        onDoubleClick={(event) => {
          // Only the draggable strip maximises; a double click in the search box is a
          // person selecting a word.
          if ((event.target as HTMLElement).hasAttribute("data-tauri-drag-region")) {
            void ipc.toggleMaximize();
          }
        }}
      >
        <Hint label={t(sidebarToggleKey) + " · Ctrl+B"}>
          <Button
            variant="tool"
            className="titlebar-nav-toggle"
            aria-label={t(sidebarToggleKey)}
            aria-keyshortcuts="Control+B"
            onClick={cycleSidebarMode}
          >
            {effectiveSidebarMode === "expanded" ? (
              <PanelLeftClose size={15} strokeWidth={1.8} aria-hidden="true" />
            ) : effectiveSidebarMode === "compact" ? (
              <PanelLeft size={15} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <PanelLeftOpen size={15} strokeWidth={1.8} aria-hidden="true" />
            )}
          </Button>
        </Hint>
        <span className="brand">
          <span className="brand-dot" />
          Meerkat
        </span>
        <span className="machine" data-tauri-drag-region>
          {summary}
        </span>
        <span className="spacer" data-tauri-drag-region />
        {perfTarget && (
          <Hint label={t("perf.recordingBadge", { target: perfTarget })}>
            <button
              type="button"
              className="perf-pill"
              aria-label={t("perf.recordingBadge", { target: perfTarget })}
              onClick={() => {
                setPage(null);
                setTab("perf");
              }}
            >
              <span className="perf-pill-dot" aria-hidden="true" />
              <span className="perf-pill-label">{t("perf.state.live")}</span>
            </button>
          </Hint>
        )}
        <div className="titlebar-search">
          <Search size={14} strokeWidth={1.8} className="titlebar-search-icon" aria-hidden="true" />
          <input
            className="find"
            aria-label={t("action.search")}
            aria-keyshortcuts="Control+F"
            placeholder={t("action.search")}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              if (e.target.value) {
                const target = resolveSearchTab(tabRef.current, shownIds, section !== "monitor");
                setPage(null);
                setTab(target);
              }
            }}
          />
          <kbd className="titlebar-kbd" aria-hidden="true">Ctrl+F</kbd>
        </div>
        <Hint label={t("action.arrange")}>
          <Button
            variant="tool"
            className="titlebar-arrange"
            aria-label={t("action.arrange")}
            aria-pressed={page === "layout"}
            onClick={() => {
              setPage(page === "layout" ? null : "layout");
            }}
          >
            <LayoutDashboard size={16} aria-hidden="true" />
          </Button>
        </Hint>
        {ipc.enabled && (
          <span className="winctls">
            <Hint label={t("action.minimize")}>
              <button
                type="button"
                className="winctl"
                onClick={() => void ipc.minimize()}
                aria-label={t("action.minimize")}
              >
                <Minus size={14} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </Hint>
            <Hint label={maximized ? t("action.restore") : t("action.maximize")}>
              <button
                type="button"
                className="winctl"
                onClick={() => void ipc.toggleMaximize()}
                aria-label={maximized ? t("action.restore") : t("action.maximize")}
              >
                {maximized ? (
                  <Copy size={12} strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <Square size={12} strokeWidth={1.8} aria-hidden="true" />
                )}
              </button>
            </Hint>
            {/* Closing hides the window; Meerkat keeps watching from the tray. The button says
                so rather than implying it ends the program. */}
            <Hint label={t("action.hideToTray")}>
              <button
                type="button"
                className="winctl close"
                onClick={() => void ipc.closeWindow()}
                aria-label={t("action.hideToTray")}
              >
                <X size={14} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </Hint>
          </span>
        )}
      </header>

      <div className="workspace" data-sidebar={sidebarMode}>
        <Sidebar
          active={section}
          onSelect={selectSection}
          activeTool={isToolPage(tab) ? tab : null}
          onSelectTool={(tool) => {
            setPage(null);
            setTab(tool);
          }}
          mode={sidebarMode}
        />
        <div className="workspace-body">
          {section === "monitor" && (
            <div className="tabbar">
              <TabsList aria-label={t("nav.monitor")}>
                {renderedIds.map((id, index) => (
                  <Hint key={id} label={index < shownIds.length ? shortcutHint(index) : null}>
                    <span className="tab-hint">
                      <TabsTrigger value={id} aria-keyshortcuts={index < shownIds.length ? "Control+" + (index + 1) : undefined}
                        style={{ "--tone": TAB_TONE[id] } as CSSProperties}>
                        {t(id === "battery" && powerMode === "thermal" ? "temperature.title" : TAB_LABEL[id])}
                      </TabsTrigger>
                    </span>
                  </Hint>
                ))}
              </TabsList>
            </div>
          )}
          <main className="content" key={page ? "settings" : tab}>
            {page ? (
              <SettingsPages page={page} setPage={setPage} />
            ) : tab === "screen" ? (
              <ScreenTime />
            ) : tab === "startup" ? (
              <StartupManager onBack={backToTools} />
            ) : tab === "tools" ? (
              <ToolsTab onOpenTool={setTab} />
            ) : toolsDetail ? (
              <>
                {tab === "sound" && (
                  <ToolPage title={t("tools.sound.name")} subtitle={t("tools.sound.description")} onBack={backToTools}>
                    <SoundTab />
                  </ToolPage>
                )}
                {tab === "bluetooth" && (
                  <ToolPage
                    title={t("tools.bluetooth.name")}
                    subtitle={t("tools.bluetooth.description")}
                    onBack={backToTools}
                  >
                    <BluetoothTab />
                  </ToolPage>
                )}
                {tab === "perf" && (
                  <ToolPage title={t("tools.perf.name")} subtitle={t("tools.perf.description")} onBack={backToTools}>
                    <PerfTab />
                  </ToolPage>
                )}
              </>
            ) : (
              <>
                <TabsContent value="overview">
                  <OverviewTab onOpenTab={setTab} search={search} />
                </TabsContent>
                <TabsContent value="history"><HistoryTab /></TabsContent>
                <TabsContent value="cpu"><CpuTab search={search} /></TabsContent>
                <TabsContent value="memory"><MemoryTab search={search} /></TabsContent>
                <TabsContent value="disk"><DiskTab search={search} /></TabsContent>
                <TabsContent value="network"><NetworkTab search={search} /></TabsContent>
                <TabsContent value="gpu"><GpuTab search={search} /></TabsContent>
                <TabsContent value="battery"><BatteryTab /></TabsContent>
              </>
            )}
          </main>
        </div>
      </div>

      <footer className="statusbar">
        <span className={`status ${connected ? "live" : "off"}`}>
          {connected ? t("status.live") : t("status.waiting")}
        </span>
        <span className="faint">
          {snapshot
            ? `${snapshot.apps.length} ${t("label.apps").toLowerCase()} · ${snapshot.processCount} ${t("label.processes").toLowerCase()}`
            : ""}
        </span>
        <span className="spacer" />
        <span className="faint num">
          {snapshot ? t("status.samplerCost", { ms: (snapshot.samplerCostMicroseconds / 1000).toFixed(1) }) : ""}
        </span>
      </footer>
      <AppDetailSheet />
      <QuitDialog />
      <Toaster />
    </Tabs>
  );
}
