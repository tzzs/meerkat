import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowRight } from "lucide-react";
import { layoutCloud } from "../lib/appCloudLayout";
import { duration } from "../lib/screenUsage";
import "../styles/app-cloud.css";

const colors = ["#2369cb", "#7362d3", "#087c73", "#c65531", "#346cb6", "#a73d71", "#317a47"];

// Keep the text and colour stable across view changes and live reordering.
function color(key: string) {
  let hash = 0;
  for (const c of key) hash = (hash * 31 + c.charCodeAt(0)) % colors.length;
  return colors[hash];
}

export function AppMark({ name, app, icon }: { name: string; app: string; icon?: string }) {
  const [failed, setFailed] = useState<string>();
  const letter = Array.from(name.trim())[0]?.toUpperCase() || "?";
  return (
    <span className="st-mark" aria-hidden="true" style={{ "--mark": color(app) } as CSSProperties}>
      {icon && icon !== failed
        ? <img src={icon} alt="" draggable={false} onError={() => setFailed(icon)} />
        : <span className="st-letter" data-initial={letter} />}
    </span>
  );
}

// Include seconds and any recorded fraction in the detail and accessible name.
export function exactUsage(ms: number, zh: boolean) {
  const rest = ms % 60_000;
  const minutes = ms - rest;
  const seconds = rest ? (rest / 1000).toString() + (zh ? " 秒" : "s") : "";
  return [minutes ? duration(minutes, zh) : "", seconds].filter(Boolean).join(" ");
}

type Props = {
  rows: [string, number][];
  labels: Map<string, string>;
  icons: ReadonlyMap<string, string>;
  count: number;
  zh: boolean;
  showAll: () => void;
};

export function AppCloud({ rows, labels, icons, count, zh, showAll }: Props) {
  const group = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
  const [selected, setSelected] = useState<string>();
  useLayoutEffect(() => {
    const node = group.current!;
    const measure = () => setWidth(node.clientWidth || 300);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { circles, height } = useMemo(() => layoutCloud(rows.map(row => row[1]), width), [rows, width]);
  const [key, elapsed] = rows.find(([app]) => selected === app) ?? rows[0];
  const hint = zh ? "使用越久，图标越大" : "Larger icons mean more time";
  return (
    <div className="st-cloud">
      <div className="st-cloud-note">
        <span>{hint}</span>
        {count > rows.length && <span>{zh ? "前 " + rows.length + " 个应用" : "Top " + rows.length + " apps"}</span>}
      </div>
      <div className="st-orbit" ref={group} role="group" aria-label={hint} style={{ height }}>
        {circles.map(({ left, top, size }, i) => {
          const [app, ms] = rows[i];
          const name = labels.get(app) ?? app;
          const detail = name + " · " + exactUsage(ms, zh);
          return (
            <button key={app} type="button" aria-label={detail} title={detail} aria-pressed={key === app}
              style={{ left, top, width: size, height: size, fontSize: size * 0.32, "--mark": color(app) } as CSSProperties}
              onClick={() => setSelected(app)} onFocus={() => setSelected(app)}
              onKeyDown={event => {
                const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
                if (!step) return;
                event.preventDefault();
                const next = (i + step + rows.length) % rows.length;
                group.current?.querySelectorAll("button")[next]?.focus();
              }}>
              <AppMark app={app} name={name} icon={icons.get(app)} />
            </button>
          );
        })}
      </div>
      <div className="st-cloud-detail" role="status" aria-atomic="true">
        <bdi title={key}>{labels.get(key) ?? key}</bdi>
        <strong>{exactUsage(elapsed, zh)}</strong>
      </div>
      <button className="st-cloud-all" type="button" onClick={showAll}>
        {zh ? "查看全部 " + count + " 个应用" : "View all apps (" + count + ")"}
        <ArrowRight size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
