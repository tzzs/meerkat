import { useEffect, useState } from "react";
import { Activity, Clock3, LayoutGrid, SlidersHorizontal } from "lucide-react";
import { useStore } from "../lib/store";
import { duration } from "../lib/screenUsage";
import { ipc } from "../lib/ipc";
import { screenTime, type ScreenPrefs } from "../lib/screenTime";
import { Hint } from "./ui/tooltip";
import { SECTIONS, type Section } from "../lib/navigation";
import "../styles/sidebar.css";

const entries = {
  monitor: { label: "nav.monitor", icon: Activity },
  screen: { label: "tools.screen.name", icon: Clock3 },
  tools: { label: "tab.tools", icon: LayoutGrid },
  settings: { label: "action.settings", icon: SlidersHorizontal },
} as const;

// Ask only for today's aggregate. Never load app or site history into navigation.
function useToday() {
  const [value, setValue] = useState<{ prefs: ScreenPrefs; ms: number | null }>();
  useEffect(() => {
    if (!ipc.enabled) return;
    const wide = window.matchMedia("(min-width: 941px)");
    let sequence = 0;
    async function refresh() {
      const token = ++sequence;
      if (document.hidden) return;
      try {
        const prefs = await screenTime.status();
        if (token !== sequence) return;
        const ms = prefs.enabled && wide.matches ? await screenTime.today().catch(() => null) : null;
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
  }, []);
  return value;
}

export function Sidebar({ active, onSelect }: { active: Section; onSelect: (next: Section) => void }) {
  const { t, lang } = useStore();
  const value = useToday();
  const ms = value?.ms;
  const elapsed = ms == null ? "—" : duration(ms, lang === "zh-Hans");
  const state = value?.prefs.enabled ? t(value.prefs.paused ? "tools.screen.paused" : "tools.screen.active") : null;
  return (
    <nav className="workspace-nav" aria-label={t("nav.workspace")}>
      <div className="nav-caption">{t("nav.workspace")}</div>
      {SECTIONS.map((section, i) => {
        const { icon: Icon, label } = entries[section];
        const title = t(label);
        const current = section === active;
        const status = section === "screen" && state;
        return (
          <Hint key={section} label={title + (status ? " · " + status : "") + " · Alt+" + (i + 1)}>
            <button type="button" className="nav-entry" data-section={section}
              aria-current={current ? "page" : undefined} aria-label={title}
              aria-description={status || undefined} aria-keyshortcuts={"Alt+" + (i + 1)}
              onClick={() => onSelect(section)}>
              <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
              <span>{title}</span>
              {status && <i aria-hidden="true" className={value?.prefs.paused ? "paused" : ""} />}
            </button>
          </Hint>
        );
      })}
      {state && <div className="nav-today">
        <span>{t("nav.today")}</span>
        <strong>{elapsed}</strong>
        <span>{state}</span>
      </div>}
    </nav>
  );
}
