import { useEffect, useState } from "react";
import { Activity, Bluetooth, Clock3, Gauge, LayoutGrid, ShieldCheck, SlidersHorizontal, Volume2 } from "lucide-react";
import { useStore } from "../lib/store";
import { formatPercent } from "../lib/format";
import { duration } from "../lib/screenUsage";
import { ipc } from "../lib/ipc";
import { screenTime, type ScreenPrefs } from "../lib/screenTime";
import { Hint } from "./ui/tooltip";
import { SECTIONS, type Section } from "../lib/navigation";
import type { ToolId } from "./tools";
import type { Key } from "../i18n/en";
import "../styles/sidebar.css";

export type SidebarMode = "expanded" | "compact" | "hidden";

const entries = {
  monitor: { label: "nav.monitor", icon: Activity },
  screen: { label: "tools.screen.name", icon: Clock3 },
  tools: { label: "tab.tools", icon: LayoutGrid },
  settings: { label: "action.settings", icon: SlidersHorizontal },
} as const;

const DIRECT_TOOLS: ReadonlyArray<{ id: ToolId; label: Key; icon: typeof Volume2 }> = [
  { id: "sound", label: "tools.sound.name", icon: Volume2 },
  { id: "bluetooth", label: "tools.bluetooth.name", icon: Bluetooth },
  { id: "perf", label: "tools.perf.name", icon: Gauge },
  { id: "startup", label: "tools.startup.name", icon: ShieldCheck },
];

const WORKSPACE_SECTIONS: readonly Section[] = ["monitor", "screen", "tools"];
const SYSTEM_SECTIONS: readonly Section[] = ["settings"];

// Ask only for today's aggregate. Never load app or site history into navigation.
function useToday(mode: SidebarMode) {
  const [value, setValue] = useState<{ prefs: ScreenPrefs; ms: number | null }>();
  useEffect(() => {
    if (!ipc.enabled || mode === "hidden") return;
    const wide = window.matchMedia("(min-width: 941px)");
    let sequence = 0;
    async function refresh() {
      const token = ++sequence;
      if (document.hidden) return;
      try {
        const prefs = await screenTime.status();
        if (token !== sequence) return;
        const ms =
          prefs.enabled && mode === "expanded" && wide.matches
            ? await screenTime.today().catch(() => null)
            : null;
        if (token === sequence) setValue({ prefs, ms });
      } catch {
        if (token === sequence) setValue(undefined);
      }
    }
    const reset = () => { setValue(undefined); void refresh(); };
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("screen-prefs-changed", reset);
    wide.addEventListener("change", refresh);
    return () => {
      sequence++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("screen-prefs-changed", reset);
      wide.removeEventListener("change", refresh);
    };
  }, [mode]);
  return value;
}

export function Sidebar({
  active,
  onSelect,
  activeTool = null,
  onSelectTool,
  mode = "expanded",
}: {
  active: Section;
  onSelect: (next: Section) => void;
  activeTool?: ToolId | null;
  onSelectTool?: (tool: ToolId) => void;
  mode?: SidebarMode;
}) {
  const { snapshot, units, t, lang } = useStore();
  const value = useToday(mode);
  const ms = value?.ms;
  const elapsed = ms == null ? "—" : duration(ms, lang === "zh-Hans");
  const paused = Boolean(value?.prefs.paused);
  const state = value?.prefs.enabled ? t(paused ? "tools.screen.paused" : "tools.screen.active") : null;

  const cpuPct = snapshot ? Math.min(100, Math.max(0, snapshot.cpu.totalPercent)) : null;
  const memPct =
    snapshot && snapshot.memory.totalBytes > 0
      ? Math.min(100, Math.max(0, (snapshot.memory.inUseBytes / snapshot.memory.totalBytes) * 100))
      : null;

  const renderEntry = (section: Section) => {
    const { icon: Icon, label } = entries[section];
    const title = t(label);
    const current = section === active && !(section === "tools" && activeTool !== null && Boolean(onSelectTool));
    const status = section === "screen" && state;
    const shortcutIndex = SECTIONS.indexOf(section) + 1;
    return (
      <Hint key={section} label={title + (status ? " · " + status : "") + " · Alt+" + shortcutIndex}>
        <button
          type="button"
          className="nav-entry"
          data-section={section}
          aria-current={current ? "page" : undefined}
          aria-label={title}
          aria-description={status || undefined}
          aria-keyshortcuts={"Alt+" + shortcutIndex}
          onClick={() => onSelect(section)}
        >
          <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
          <span className="nav-entry-label">{title}</span>
          {status && <i aria-hidden="true" className={paused ? "paused" : ""} />}
        </button>
      </Hint>
    );
  };

  return (
    <nav className="workspace-nav" aria-label={t("nav.workspace")} aria-hidden={mode === "hidden" || undefined}>
      <div className="nav-group">
        <div className="nav-caption">{t("nav.workspace")}</div>
        {WORKSPACE_SECTIONS.map((section) => (
          <div key={section} className="nav-item-wrap">
            {renderEntry(section)}
            {section === "tools" && onSelectTool && (
              <div className="nav-sublist" role="group" aria-label={t("tab.tools")}>
                {DIRECT_TOOLS.map(({ id, label, icon: ToolIcon }) => {
                  const title = t(label);
                  const current = active === "tools" && activeTool === id;
                  return (
                    <Hint key={id} label={title}>
                      <button
                        type="button"
                        className="nav-subentry"
                        data-nav-tool={id}
                        aria-current={current ? "page" : undefined}
                        aria-label={title}
                        onClick={() => onSelectTool(id)}
                      >
                        <ToolIcon size={15} strokeWidth={1.8} aria-hidden="true" />
                        <span className="nav-entry-label">{title}</span>
                      </button>
                    </Hint>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="nav-group nav-group-system">
        <div className="nav-caption">{t("nav.system")}</div>
        {SYSTEM_SECTIONS.map(renderEntry)}
      </div>

      {(snapshot || state) && (
        <div className="nav-footer">
          {snapshot && cpuPct !== null && memPct !== null && (
            <button
              type="button"
              className="nav-pulse"
              aria-label={`${t("nav.livePulse")} · ${t("metric.cpu")} ${formatPercent(cpuPct, units.locale, 0)} · ${t("metric.memory")} ${formatPercent(memPct, units.locale, 0)}`}
              onClick={() => onSelect("monitor")}
            >
              <div className="nav-pulse-head">
                <span className="nav-pulse-title">{t("nav.livePulse")}</span>
                <span className="nav-pulse-dot" aria-hidden="true" />
              </div>
              <div className="nav-pulse-rows">
                <div className="nav-pulse-row">
                  <span className="nav-pulse-label">{t("metric.cpu")}</span>
                  <span className="nav-pulse-val num">{formatPercent(cpuPct, units.locale, 0)}</span>
                  <span className="nav-pulse-track" aria-hidden="true">
                    <span
                      className="nav-pulse-fill"
                      style={{ width: `${cpuPct}%`, background: "var(--m-cpu)" }}
                    />
                  </span>
                </div>
                <div className="nav-pulse-row">
                  <span className="nav-pulse-label">{t("metric.memory")}</span>
                  <span className="nav-pulse-val num">{formatPercent(memPct, units.locale, 0)}</span>
                  <span className="nav-pulse-track" aria-hidden="true">
                    <span
                      className="nav-pulse-fill"
                      style={{ width: `${memPct}%`, background: "var(--m-memory)" }}
                    />
                  </span>
                </div>
              </div>
            </button>
          )}

          {state && (
            <button
              type="button"
              className="nav-today"
              aria-label={t("nav.openScreenTime")}
              onClick={() => onSelect("screen")}
            >
              <span className="nav-today-caption">{t("nav.today")}</span>
              <strong className="num">{elapsed}</strong>
              <span className={paused ? "nav-today-pill paused" : "nav-today-pill"}>
                <i aria-hidden="true" />
                <span>{state}</span>
              </span>
            </button>
          )}
        </div>
      )}
    </nav>
  );
}
