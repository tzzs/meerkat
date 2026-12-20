import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatBytes, formatDuration } from "./lib/format";
import { ipc, listenEvent, listenNavigate } from "./lib/ipc";
import { isTabId, openingTab, readLastTab, shortcutHint, tabForShortcut, writeLastTab } from "./lib/navigation";
import { perfTargetLabel } from "./lib/perf";
import { subscribe } from "./lib/subscribe";
import { TAB_LABEL } from "./i18n";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Button } from "./components/ui/button";
import { Hint } from "./components/ui/tooltip";
import { useStore } from "./lib/store";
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
import { screenTime, type ScreenPrefs } from "./lib/screenTime";
import { Clock3 } from "lucide-react";
import { StartupManager, ToolsTab } from "./components/tools";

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
  sound: "var(--m-gpu)",
  bluetooth: "var(--m-network)",
  perf: "var(--m-gpu)",
  tools: "var(--accent)",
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

/** `?tab=` lets a probe open the window on a given tab; it outranks the setting. */
function tabFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("tab");
}

export default function App() {
  const { snapshot, settings, settingsLoaded, t, units, connected, pendingQuit, openDetail, requestQuit, pushToast } =
    useStore();
  const [tab, setTab] = useState(() => tabFromUrl() || "overview");
  // Read during the first render, before the effect below can record the tab the window
  // merely started on as if it had been the user's choice.
  const [launchLastTab] = useState(() => readLastTab());
  const openingApplied = useRef(false);
  // The navigate listener is registered once; it reads the newest snapshot through this.
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<null | "general" | "layout" | "about">(null);
  const [toolPage, setToolPage] = useState<null | "startup" | "screen">(null);
  const [screenPrefs, setScreenPrefs] = useState<ScreenPrefs | null>(null);
  useEffect(() => {
    if (!ipc.enabled) return;
    let seq = 0;
    const sync = () => {
      const request = ++seq;
      void screenTime.status().then((prefs) => {
        if (request === seq) setScreenPrefs(prefs);
      }).catch(() => {});
    };
    sync();
    window.addEventListener("screen-prefs-changed", sync);
    return () => { seq++; window.removeEventListener("screen-prefs-changed", sync); };
  }, []);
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
                setToolPage(null);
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
    if (tabFromUrl()) return;
    setTab(openingTab(settings.openWindowOn, launchLastTab, settings.window.tabs));
  }, [settingsLoaded, settings.openWindowOn, settings.window.tabs, launchLastTab]);

  useEffect(() => {
    if (openingApplied.current) writeLastTab(tab);
  }, [tab]);

  useEffect(
    () =>
      subscribe(() =>
        listenNavigate((destination) => {
          setToolPage(null);
          if (destination === "settings") setPage("general");
          // The tray panel's app rows open that app's detail here.
          else if (destination.startsWith("app:")) {
            setPage(null);
            openDetail(destination.slice(4));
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
          } else if (isTabId(destination)) {
            setPage(null);
            setTab(destination);
          }
        }),
      ),
    [openDetail, requestQuit],
  );

  // The tabs the bar shows, in its order: what Ctrl+digit counts along.
  const tabs = settings.window.tabs.filter((x) => x.visible && !(x.id === "battery" && powerMode === "hidden"));
  const shownIds = tabs.map((x) => x.id);
  const shownKey = shownIds.join(" ");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        const target = resolveSearchTab(tabRef.current, shownIds, page !== null || toolPage !== null);
        setPage(null);
        setToolPage(null);
        setTab(target);
        window.setTimeout(() => document.querySelector<HTMLInputElement>(".titlebar .find")?.focus(), 30);
      }
      if (event.key === "Escape") {
        // A dialog, a dropdown or a number box that took Escape for itself has marked it
        // handled, and it should not also drop out of Settings. The quit dialog is one of
        // those, but its request is cleared before the key reaches here, so it is named too.
        if (event.defaultPrevented || pendingQuit) return;
        if (toolPage) {
          setToolPage(null);
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-tool="' + toolPage + '"]')?.focus());
          return;
        }
        if (page) setPage(null);
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key === "0" && shownIds.includes("tools")) {
          event.preventDefault();
          setPage(null);
          setToolPage(null);
          setTab("tools");
          return;
        }
        const target = tabForShortcut(event.key, shownIds);
        if (target) {
          event.preventDefault();
          setPage(null);
          setToolPage(null);
          setTab(target);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shownKey, page, pendingQuit, toolPage]);

  useEffect(() => {
    // Being left on a tab that the hardware just stopped justifying looks like a broken window.
    if (powerMode === "hidden" && tab === "battery") setTab("overview");
  }, [powerMode, tab]);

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

  return (
    <Tabs
      className="shell"
      // Nothing is selected while a Settings page is up; that is what the old
      // aria-selected={!page && ...} meant, and a tab that looks active while it is not
      // on screen is a lie the keyboard will repeat back to you.
      value={page ? "" : tab}
      onValueChange={(next: string) => {
        setPage(null);
        setToolPage(null);
        setTab(next as TabId);
      }}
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
        <span className="brand">
          <span className="brand-dot" />
          Meerkat
        </span>
        <span className="machine" data-tauri-drag-region>
          {summary}
        </span>
        <span className="spacer" data-tauri-drag-region />
        {screenPrefs?.enabled && (
          <Hint label={t(screenPrefs.paused ? "tools.screen.paused" : "tools.screen.active")}>
            <Button variant="tool" aria-label={t(screenPrefs.paused ? "tools.screen.paused" : "tools.screen.active")}
              onClick={() => { setPage(null); setTab("tools"); setToolPage("screen"); }}>
              <Clock3 size={16} aria-hidden />{screenPrefs.paused ? "Ⅱ" : "•"}
            </Button>
          </Hint>
        )}
        {perfTarget && (
          <Hint label={t("perf.recordingBadge", { target: perfTarget })}>
            <button
              type="button"
              className="perf-pill"
              aria-label={t("perf.recordingBadge", { target: perfTarget })}
              onClick={() => {
                setPage(null);
                setToolPage(null);
                setTab("perf");
              }}
            >
              <span className="perf-pill-dot" aria-hidden="true" />
              <span className="perf-pill-label">{t("perf.state.live")}</span>
            </button>
          </Hint>
        )}
        <input
          className="find"
          aria-label={t("action.search")}
          aria-keyshortcuts="Control+F"
          placeholder={`${t("action.search")} (Ctrl+F)`}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            if (e.target.value) {
              const target = resolveSearchTab(tabRef.current, shownIds, page !== null || toolPage !== null);
              setPage(null);
              setToolPage(null);
              setTab(target);
            }
          }}
        />
        <Hint label={t("action.arrange")}>
          <Button
            variant="tool"
            aria-label={t("action.arrange")}
            onClick={() => {
              setToolPage(null);
              setPage(page === "layout" ? null : "layout");
            }}
          >
            ▦
          </Button>
        </Hint>
        <Hint label={t("action.settings")}>
          <Button
            variant="tool"
            aria-label={t("action.settings")}
            onClick={() => {
              setToolPage(null);
              setPage(page === "general" ? null : "general");
            }}
          >
            ⚙
          </Button>
        </Hint>
        {ipc.enabled && (
          <span className="winctls">
            <Hint label={t("action.minimize")}>
              <button className="winctl" onClick={() => void ipc.minimize()} aria-label={t("action.minimize")}>
                ─
              </button>
            </Hint>
            <Hint label={maximized ? t("action.restore") : t("action.maximize")}>
              <button
                className="winctl"
                onClick={() => void ipc.toggleMaximize()}
                aria-label={maximized ? t("action.restore") : t("action.maximize")}
              >
                ▢
              </button>
            </Hint>
            {/* Closing hides the window; Meerkat keeps watching from the tray. The button says
                so rather than implying it ends the program. */}
            <Hint label={t("action.hideToTray")}>
              <button
                className="winctl close"
                onClick={() => void ipc.closeWindow()}
                aria-label={t("action.hideToTray")}
              >
                ✕
              </button>
            </Hint>
          </span>
        )}
      </header>

      <div className="tabbar">
        <TabsList>
          {tabs.map((x, index) => {
            const tone = TAB_TONE[x.id];
            const trigger = (
              <TabsTrigger value={x.id} style={tone ? ({ ["--tone" as string]: tone } as CSSProperties) : undefined}>
                {t(x.id === "battery" && powerMode === "thermal" ? "temperature.title" : TAB_LABEL[x.id] ?? "tab.overview")}
              </TabsTrigger>
            );
            // Ctrl+1 to Ctrl+8 pick the tab at that place in the bar, so the bar says which.
            const hint = x.id === "tools" ? "Ctrl+0" : shortcutHint(index);
            // The tooltip goes on a wrapper, not on the tab: both write `data-state` onto the
            // element they own, and the tooltip's "closed" would replace the tab's "active".
            return hint ? (
              <Hint key={x.id} label={hint}>
                <span className="tab-hint">{trigger}</span>
              </Hint>
            ) : (
              <Fragment key={x.id}>{trigger}</Fragment>
            );
          })}
        </TabsList>
        <span className={`status ${connected ? "live" : "off"}`}>
          {connected ? t("status.live") : t("status.waiting")}
        </span>
      </div>

      <main className="content">
        {page ? (
          <SettingsPages page={page} setPage={setPage} />
        ) : (
          <>
            <TabsContent value="overview">
              <OverviewTab onOpenTab={(next) => setTab(next as TabId)} search={search} />
            </TabsContent>
            <TabsContent value="history">
              <HistoryTab />
            </TabsContent>
            <TabsContent value="cpu">
              <CpuTab search={search} />
            </TabsContent>
            <TabsContent value="memory">
              <MemoryTab search={search} />
            </TabsContent>
            <TabsContent value="disk">
              <DiskTab search={search} />
            </TabsContent>
            <TabsContent value="network">
              <NetworkTab search={search} />
            </TabsContent>
            <TabsContent value="gpu">
              <GpuTab search={search} />
            </TabsContent>
            <TabsContent value="battery">
              <BatteryTab />
            </TabsContent>
            <TabsContent value="sound">
              <SoundTab />
            </TabsContent>
            <TabsContent value="bluetooth">
              <BluetoothTab />
            </TabsContent>
            <TabsContent value="perf">
              <PerfTab />
            </TabsContent>
            <TabsContent value="tools">
              {toolPage === "screen" ? (
                <ScreenTime onBack={() => {
                  setToolPage(null);
                  requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-tool="screen"]')?.focus());
                }} />
              ) : toolPage === "startup" ? (
                <StartupManager onBack={() => {
                  setToolPage(null);
                  requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-tool="startup"]')?.focus());
                }} />
              ) : (
                <ToolsTab
                  onOpenTool={(tool) => {
                    if (tool === "startup" || tool === "screen") setToolPage(tool);
                    else setTab(tool);
                  }}
                />
              )}
            </TabsContent>
          </>
        )}
      </main>

      <footer className="statusbar">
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
